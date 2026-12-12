/**
 * End to end against a real Calibre content server (see compose.dev.yaml): `pnpm test`.
 * Fixture books are generated with Calibre itself; titles are unique per run so the shared library never matches old runs.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { serve } from "@hono/node-server";
import { unzipSync, strFromU8, zipSync } from "fflate";
import { run } from "../src/server/exec.ts";
import { loadConfig } from "../src/server/config.ts";
import { createApp } from "../src/server/http.ts";
import { createIntake } from "../src/server/intake.ts";
import { sqliteJobStore, type Job } from "../src/server/jobs.ts";
import { calibredbLibrary } from "../src/server/library.ts";

const config = loadConfig();
const runId = Math.random().toString(36).slice(2, 8);
let base: string;
let fixtures: string;
let close: () => void;

before(async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "aic-"));
  fixtures = join(dataDir, "fixtures");
  await mkdir(join(dataDir, "jobs"), { recursive: true });
  await mkdir(fixtures);
  const jobs = sqliteJobStore(join(dataDir, "app.db"));
  const intake = createIntake({ jobs, library: calibredbLibrary(config.calibre), dataDir, fetchMetadata: false });
  const server = serve({ fetch: createApp(intake, jobs, "dist/web").fetch, port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  close = () => server.close();
});
after(() => close());

describe("text books", () => {
  test("an EPUB lands as-is, then its normalised EPUB replaces it and the original is kept", async () => {
    const title = `Epub Book ${runId}`;
    const file = await textBook(title, "epub");
    const job = await waitFor(await drop(file), "review");
    assert.equal(job.kind, "text");
    assert.deepEqual(await formats(job.bookId!), ["EPUB"]);

    await post(`/api/jobs/${job.id}/approve`);
    await waitFor(job, "done");
    assert.deepEqual(await formats(job.bookId!), ["EPUB", "ORIGINAL_EPUB"]);
  });

  test("a MOBI is kept as the original and gains an EPUB on approval", async () => {
    const file = await textBook(`Mobi Book ${runId}`, "mobi");
    const job = await waitFor(await drop(file), "review");
    assert.deepEqual(await formats(job.bookId!), ["MOBI"]);

    const candidate = unzipSync(new Uint8Array(await (await fetch(`${base}/api/jobs/${job.id}/candidate`)).arrayBuffer()));
    assert.ok(Object.keys(candidate).some((name) => name.endsWith(".opf")), "candidate is an EPUB");

    await post(`/api/jobs/${job.id}/approve`);
    await waitFor(job, "done");
    assert.deepEqual(await formats(job.bookId!), ["EPUB", "MOBI"]);
  });

  test("a work already in the library as EPUB is skipped", async () => {
    const title = `Twice Book ${runId}`;
    const first = await waitFor(await drop(await textBook(title, "epub")), "review");
    await post(`/api/jobs/${first.id}/approve`);
    await waitFor(first, "done");

    const second = await waitFor(await drop(await textBook(title, "azw3")), "skipped");
    assert.equal(second.bookId, first.bookId);
  });

  test("a Reject leaves only the original", async () => {
    const job = await waitFor(await drop(await textBook(`Rejected Book ${runId}`, "docx")), "review");
    await post(`/api/jobs/${job.id}/reject`);
    assert.deepEqual(await formats(job.bookId!), ["DOCX"]);
  });
});

describe("comics", () => {
  test("a CB7 manga becomes a CBZ original and a right-to-left EPUB with untouched pages", async () => {
    const pages = [png(600, 900, 40), png(600, 900, 120), png(1200, 900, 200)];
    const dir = join(fixtures, "manga");
    await mkdir(dir, { recursive: true });
    await Promise.all(pages.map((data, i) => writeFile(join(dir, `page${i + 1}.png`), data)));
    await writeFile(join(dir, "ComicInfo.xml"), `<ComicInfo><Title>Manga ${runId}</Title><Writer>Mangaka</Writer><Manga>YesAndRightToLeft</Manga></ComicInfo>`);
    const archive = join(fixtures, `manga-${runId}.cb7`);
    await run("bsdtar", ["--format", "7zip", "-cf", archive, "-C", dir, "."]);

    const job = await waitFor(await drop(archive), "review");
    assert.equal(job.kind, "comic");
    assert.equal(job.format, "CBZ");
    assert.equal(job.direction, "rtl");
    assert.deepEqual(await formats(job.bookId!), ["CBZ"]);

    const epub = unzipSync(new Uint8Array(await (await fetch(`${base}/api/jobs/${job.id}/candidate`)).arrayBuffer()));
    const opf = strFromU8(epub["OEBPS/content.opf"]!);
    assert.match(opf, /page-progression-direction="rtl"/);
    assert.match(opf, /pre-paginated/);
    const images = Object.keys(epub).filter((name) => name.startsWith("OEBPS/images/")).sort();
    assert.deepEqual(images.map((name) => Buffer.from(epub[name]!)), pages, "pages are byte-identical, in order");

    await post(`/api/jobs/${job.id}/approve`, { direction: "ltr" });
    await waitFor(job, "done");
    assert.deepEqual(await formats(job.bookId!), ["CBZ", "EPUB"]);
  });

  test("an image-only PDF is treated as a comic", async () => {
    const cbz = join(fixtures, `scan-${runId}.cbz`);
    await writeFile(cbz, zipSync({ "1.png": png(500, 700, 60), "2.png": png(500, 700, 160) }));
    const pdf = join(fixtures, `Scanned ${runId}.pdf`);
    await run("ebook-convert", [cbz, pdf, "--title", `Scanned ${runId}`]);

    const job = await waitFor(await drop(pdf), "review");
    assert.equal(job.kind, "comic");
    assert.equal(((await (await fetch(`${base}/api/jobs/${job.id}/pages`)).json()) as { count: number }).count, 2);
  });
});

describe("refusals", () => {
  test("a DRM-locked EPUB fails without touching the library", async () => {
    const file = await textBook(`Locked Book ${runId}`, "epub");
    const entries = unzipSync(await readFile(file));
    entries["META-INF/encryption.xml"] = new TextEncoder().encode(
      `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>`,
    );
    await writeFile(file, zipSync(entries));

    const job = await waitFor(await drop(file), "failed");
    assert.match(job.error!, /DRM/);
    assert.equal(job.bookId, null);
  });

  test("a file that is not an ebook is refused at the door", async () => {
    const file = join(fixtures, "notes.exe");
    await writeFile(file, "MZ");
    const form = new FormData();
    form.append("files", new File([await readFile(file)], "notes.exe"));
    const response = await fetch(`${base}/api/drops`, { method: "POST", body: form });
    assert.equal(response.status, 415);
  });
});

async function textBook(title: string, format: string): Promise<string> {
  const html = join(fixtures, `${title}.html`);
  await writeFile(
    html,
    `<html><head><title>${title}</title></head><body>${[1, 2, 3]
      .map((n) => `<h1>Chapter ${n}</h1>${"<p>The quick brown fox jumps over the lazy dog. </p>".repeat(40)}`)
      .join("")}</body></html>`,
  );
  const out = join(fixtures, `${title}.${format}`);
  await run("ebook-convert", [html, out, "--title", title, "--authors", "Test Author", "--language", "en"]);
  return out;
}

async function drop(path: string): Promise<Job> {
  const form = new FormData();
  form.append("files", new File([await readFile(path)], path.split("/").pop()!));
  const response = await fetch(`${base}/api/drops`, { method: "POST", body: form });
  assert.equal(response.status, 202, await response.clone().text());
  return ((await response.json()) as { jobs: Job[] }).jobs[0]!;
}

async function post(path: string, body?: unknown): Promise<void> {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  assert.ok(response.ok, await response.text());
}

async function waitFor(job: Job, status: Job["status"]): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const current = ((await (await fetch(`${base}/api/jobs`)).json()) as Job[]).find((j) => j.id === job.id)!;
    if (current.status === status) return current;
    if (["failed", "skipped", "done", "rejected"].includes(current.status) && current.status !== status) {
      assert.fail(`job ended ${current.status}: ${current.error ?? ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`job never reached ${status}`);
}

async function formats(bookId: number): Promise<string[]> {
  const { url, username, password } = config.calibre;
  const auth = username ? ["--username", username, "--password", password ?? ""] : [];
  const out = await run("calibredb", ["--with-library", url, ...auth, "list", "--fields", "formats", "--for-machine", "--search", `id:${bookId}`]);
  const [book] = JSON.parse(out) as { formats?: string[] }[];
  return (book?.formats ?? []).map((path) => path.split(".").pop()!.toUpperCase()).sort();
}

/** A solid grey PNG, so each page is distinct and its bytes are known. */
function png(width: number, height: number, shade: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(0, 9); // greyscale
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

function crc32(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

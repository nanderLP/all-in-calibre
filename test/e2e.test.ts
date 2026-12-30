/**
 * End to end against a real Calibre content server (see compose.dev.yaml): `pnpm test`.
 * Fixture books are generated with Calibre itself; titles are unique per run so the shared library never matches old runs.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import type { BookDetails, CatalogueBook } from "../src/server/catalogue.ts";
import { contentServerCatalogue } from "../src/server/catalogue.ts";
import { contentServer } from "../src/server/contentServer.ts";
import { serve } from "@hono/node-server";
import { unzipSync, strFromU8, zipSync } from "fflate";
import { run } from "../src/server/exec.ts";
import { loadConfig, type Config } from "../src/server/config.ts";
import { createApp, type ShortcutSetup } from "../src/server/http.ts";
import { createIntake } from "../src/server/intake.ts";
import { sqliteJobStore, type Job } from "../src/server/jobs.ts";
import { calibredbLibrary } from "../src/server/library.ts";
import { passkeyAuth } from "../src/server/auth.ts";
import { sqliteReaderStore, type CrossPointAccount } from "../src/server/readers.ts";
import type { Reading } from "../src/server/reading.ts";
import { Browser, PasskeyDevice } from "./passkeyDevice.ts";

const config = loadConfig();
const runId = Math.random().toString(36).slice(2, 8);
let base: string;
let fixtures: string;
const closers: (() => void)[] = [];
/** Passkeys belong to this address, whichever port a test's app gets. */
const publicUrl = "https://books.example.com";
const browsers = new Map<string, Browser>();
/** As the Reader who signed in to that app. */
const fetch = (url: string, init?: RequestInit): Promise<Response> => {
  const { origin, pathname, search } = new URL(url);
  const browser = browsers.get(origin);
  return browser ? browser.fetch(pathname + search, init) : globalThis.fetch(url, init);
};

before(async () => {
  fixtures = await mkdtemp(join(tmpdir(), "aic-fixtures-"));
  base = await startApp();
});
after(() => closers.forEach((close) => close()));

interface AppOptions extends Partial<Pick<Config, "calibre" | "normaliseEpubs">> {
  crosspoint?: ({ url: string } & CrossPointAccount) | null;
}

/** The whole app on a free port, with its own jobs and one Reader who is signed in. Returns its base URL. */
async function startApp({ calibre = config.calibre, crosspoint = null, normaliseEpubs = false }: AppOptions = {}): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "aic-"));
  await mkdir(join(dataDir, "jobs"));
  const jobs = sqliteJobStore(join(dataDir, "app.db"));
  const intake = createIntake({ jobs, library: calibredbLibrary(calibre), dataDir, fetchMetadata: false, normaliseEpubs });
  const catalogue = contentServerCatalogue(contentServer(calibre));
  const readers = sqliteReaderStore(join(dataDir, "readers.db"));
  const reader = readers.create("Reader");
  if (crosspoint) readers.connect(reader.id, crosspoint);
  const auth = passkeyAuth(readers, publicUrl);
  const app = createApp({ intake, jobs, catalogue, readers, auth, publicUrl, crosspoint: crosspoint && { url: crosspoint.url, publicUrl: crosspoint.url }, webDir: "dist/web" });
  const server = serve({ fetch: app.fetch, port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  closers.push(() => server.close());
  const url = `http://localhost:${(server.address() as { port: number }).port}`;
  const browser = new Browser(url, publicUrl);
  assert.equal((await browser.acceptInvite(readers.invite(reader.id), new PasskeyDevice(publicUrl))).status, 204);
  browsers.set(url, browser);
  return url;
}

describe("text books", () => {
  test("an EPUB goes into the library untouched, without a Review", async () => {
    const job = await waitFor(await drop(await textBook(`Epub Book ${runId}`, "epub")), "done");
    assert.deepEqual(await formats(job.bookId!), ["EPUB"]);
  });

  test("a book shared from an iPhone, with nothing but an upload key, goes into the library", async () => {
    const { url, key } = (await (await fetch(`${base}/api/me/drop-key`, { method: "POST" })).json()) as ShortcutSetup;
    const title = `Shared Book ${runId}`;
    const body = new FormData();
    body.append("file", new File([await readFile(await textBook(title, "azw3"))], `${title}.azw3`));
    const response = await globalThis.fetch(base + new URL(url).pathname, { method: "POST", headers: { authorization: `Bearer ${key}` }, body });
    assert.deepEqual([response.status, await response.text()], [202, `${title}.azw3 is on its way to the library.`]);
    const job = (await get<Job[]>("/api/jobs")).find(({ fileName }) => fileName === `${title}.azw3`)!;
    assert.deepEqual(await formats((await waitFor(job, "review")).bookId!), ["AZW3"]);
  });

  test("with NORMALISE_EPUBS, an EPUB lands as-is, then its normalised EPUB replaces it and the original is kept", async () => {
    const app = await startApp({ normaliseEpubs: true });
    const job = await waitFor(await drop(await textBook(`Normalised Book ${runId}`, "epub"), app), "review", app);
    assert.equal(job.kind, "text");
    assert.deepEqual(await formats(job.bookId!), ["EPUB"]);

    await post(`/api/jobs/${job.id}/approve`, undefined, app);
    await waitFor(job, "done", app);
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
    const first = await waitFor(await drop(await textBook(title, "epub")), "done");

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

describe("browsing the library", () => {
  const title = `L'Été & Co ${runId}`;
  const older = `Older Book ${runId}`;
  let id: number;

  before(async () => {
    await waitFor(await drop(await textBook(older, "epub")), "done");
    const file = await textBook(title, "epub", ["--series", `Saga ${runId}`, "--series-index", "2", "--tags", `Tag${runId},Fiction`, "--comments", "<p>First.</p><p>Second.</p>"]);
    id = (await waitFor(await drop(file), "done")).bookId!;
  });

  test("lists Library Books, newest first", async () => {
    const books = await get<CatalogueBook[]>("/api/books");
    const book = books.find((b) => b.id === id)!;
    assert.deepEqual({ ...book, added: "" }, {
      id, title, authors: ["Test Author"], formats: ["EPUB"], locked: false, series: { name: `Saga ${runId}`, index: 2 }, tags: ["Fiction", `Tag${runId}`], added: "",
    });
    assert.ok(books.findIndex((b) => b.id === id) < books.findIndex((b) => b.title === older));
    assert.deepEqual(books.map((b) => b.added), books.map((b) => b.added).sort().reverse());
  });

  test("finds books by words from title, author, series and tags, ignoring accents and case", async () => {
    const find = async (query: string) => (await get<CatalogueBook[]>(`/api/books?q=${encodeURIComponent(query)}`)).map((b) => b.id);
    for (const query of [`ete ${runId}`, `"L'ÉTÉ & Co ${runId}"`, `saga ${runId}`, `tag${runId}`, `${runId} test auth ete`]) {
      assert.deepEqual(await find(query), [id], query);
    }
    assert.deepEqual(await find(`nowhere${runId}`), []);
    assert.deepEqual(await find(`") or id:>0 or ("`), [], "search syntax is not interpreted");
    assert.deepEqual(await find("&!"), []);
  });

  test("gives a book's details", async () => {
    const book = await get<BookDetails>(`/api/books/${id}`);
    assert.equal(book.title, title);
    assert.match(book.description!, /First\..*Second\./s);
    assert.deepEqual(book.files.map((f) => f.format), ["EPUB"]);
    assert.ok(book.files[0]!.size > 0);
  });

  test("passes on covers, and nothing Calibre sets for its own login", async () => {
    for (const path of ["cover", "cover?size=small"]) {
      const response = await fetch(`${base}/api/books/${id}/${path}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type")!, /^image\//);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.ok((await response.arrayBuffer()).byteLength > 1000);

      const again = await fetch(`${base}/api/books/${id}/${path}`, { headers: { "if-none-match": response.headers.get("etag")! } });
      assert.equal(again.status, 304);
    }
  });

  test("downloads a format, whole or in part", async () => {
    const response = await fetch(`${base}/api/books/${id}/files/epub`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-disposition")!, /^attachment; .*\.epub/);
    const file = new Uint8Array(await response.arrayBuffer());
    assert.equal(file.byteLength, Number(response.headers.get("content-length")));
    assert.ok(Object.keys(unzipSync(file)).includes("META-INF/container.xml"));

    const part = await fetch(`${base}/api/books/${id}/files/EPUB`, { headers: { range: "bytes=0-1" } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), "PK");
  });

  test("answers 404 for books, formats and ids that do not exist", async () => {
    for (const path of ["999999", "999999/cover", "999999/files/EPUB", `${id}/files/PDF`, `${id}/files/EPUB%2F..`, "0", "-1", "1e3", "abc", `${id}%2F..%2F1`]) {
      assert.equal((await fetch(`${base}/api/books/${path}`)).status, 404, path);
    }
  });

  test("says so when Calibre is unreachable or refuses the login, and keeps imports available", async () => {
    const { url, username } = config.calibre;
    for (const [calibre, message] of [
      [{ url: "http://localhost:59999/#library", username, password: "secret-word" }, /can't be reached/],
      [{ url, username, password: "secret-word" }, /refused the login/],
      [{ ...config.calibre, url: url.replace(/#.*/, "#elsewhere") }, /library id/],
    ] as const) {
      const app = await startApp({ calibre });
      for (const path of ["", "/1", "/1/cover", "/1/files/EPUB"]) {
        const response = await fetch(`${app}/api/books${path}`);
        const body = await response.text();
        assert.equal(response.status, 502, path);
        assert.match((JSON.parse(body) as { error: string }).error, message);
        assert.doesNotMatch(body, /secret-word/);
      }
      assert.equal((await fetch(`${app}/api/jobs`)).status, 200);
    }
  });

  test("works with a content server that uses basic auth", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aic-basic-"));
    const users = join(dir, "users.sqlite");
    await run("calibredb", ["--library-path", join(dir, "library"), "add", "--empty", "--title", "Basic", "--authors", "Someone"]);
    await run("calibre-server", ["--userdb", users, "--manage-users", "--", "add", "reader", "pässword:1"]);
    const server = spawn("calibre-server", ["--port", "8099", "--enable-auth", "--auth-mode", "basic", "--userdb", users, join(dir, "library")], { stdio: "ignore" });
    closers.push(() => server.kill());
    for (let i = 0; i < 100 && !(await fetch("http://localhost:8099").catch(() => null)); i++) await new Promise((resolve) => setTimeout(resolve, 200));

    const app = await startApp({ calibre: { url: "http://localhost:8099/#library", username: "reader", password: "pässword:1" } });
    const books = await get<CatalogueBook[]>("/api/books", app);
    assert.deepEqual(books.map((b) => b.title), ["Basic"]);
    assert.equal((await fetch(`${app}/api/books/${books[0]!.id}/cover`)).status, 200);
  });
});

describe("reading on the e-reader", () => {
  const account = { url: config.crosspoint!.url, username: `test-${runId}`, password: "secret-word" };
  const mine = `Synced Book ${runId}`;
  const DAY = 86_400;
  const noon = Math.floor(Date.now() / 1000 / DAY) * DAY - DAY / 2; // yesterday, 12:00 UTC
  const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
  let app: string;
  let id: number;

  before(async () => {
    app = await startApp({ crosspoint: account });
    id = (await waitFor(await drop(await textBook(mine, "epub"), app), "done", app)).bookId!;

    await sync("POST", "/users/create", { username: account.username, password: md5(account.password) });
    const read = (document: string, percentage: number, timestamp: number, metadata: object) =>
      sync("PUT", "/api/v1/progress", { document, progress: "/body", percentage, timestamp, device: "CrossPoint", device_id: "A1", metadata });
    const [first, second, other] = ["a", "b", "c"].map((letter) => letter.repeat(32)) as [string, string, string];
    // The same book as two files, e.g. before and after its EPUB was replaced; the second synced without a title.
    await read(first, 0, noon - 3 * DAY, { title: mine.toUpperCase(), authors: "Author, Test" });
    await sync("PUT", `/api/v1/documents/${first}/info`, { page_count: 200 });
    await read(first, 0.1, noon - 2 * DAY, {});
    await read(second, 0.1, noon - DAY, { filename: `${mine} - Test Author.epub` });
    await sync("PUT", `/api/v1/documents/${second}/info`, { page_count: 200 });
    await read(second, 0.25, noon, {});
    await read(other, 1, noon - 5 * DAY, { title: `Borrowed ${runId}`, authors: "Somebody Else" });
    await sync("PUT", `/api/v1/clippings/${second}`, { items: [clipping("A line to keep.", noon, "Chapter 2", "Why?")] });
  });

  test("lists progress, days and highlights per book, matched to the library", async () => {
    const reading = await get<Reading>("/api/reading?tz=0", app);
    assert.equal(reading.streak, 4);
    assert.deepEqual(reading.books.map((book) => [book.title, book.bookId, book.finished]), [
      [mine, id, false],
      [`Borrowed ${runId}`, null, true],
    ]);

    const [book] = reading.books;
    assert.equal(book!.progress, 0.25);
    assert.deepEqual([book!.startedOn, book!.lastReadOn, book!.finishedOn], [day(noon - 3 * DAY), day(noon), null]);
    assert.deepEqual(book!.days.map(({ day, pages, to }) => [day, pages, to]), [
      [day(noon - 3 * DAY), 0, 0],
      [day(noon - 2 * DAY), 20, 0.1],
      [day(noon - DAY), 0, 0.1],
      [day(noon), 30, 0.25],
    ]);
    assert.deepEqual(book!.highlights.map(({ id: _, ...highlight }) => highlight), [
      { day: day(noon), chapter: "Chapter 2", text: "A line to keep.", note: "Why?" },
    ]);
  });

  test("counts days where the reader is", async () => {
    const [book] = (await get<Reading>("/api/reading?tz=-780", app)).books; // UTC+13: noon is tomorrow
    assert.equal(book!.lastReadOn, day(noon + DAY));
    assert.equal(book!.days.at(-1)!.day, day(noon + DAY));
    assert.equal(book!.highlights[0]!.day, day(noon + DAY));
    for (const tz of ["abc", "1.5", "9999"]) assert.equal((await fetch(`${app}/api/reading?tz=${tz}`)).status, 400, tz);
  });

  test("still shows reading when Calibre is unreachable", async () => {
    const alone = await startApp({ crosspoint: account, calibre: { url: "http://localhost:59999/#library" } });
    const { books } = await get<Reading>("/api/reading", alone);
    assert.deepEqual(books.map((book) => book.bookId), [null, null, null]);
  });

  test("is null when CrossPoint Sync isn't set up", async () => {
    assert.equal(await get("/api/reading", await startApp({ crosspoint: null })), null);
  });

  test("says so when CrossPoint Sync is unreachable or refuses the login, and keeps the library available", async () => {
    for (const [crosspoint, message] of [
      [{ ...account, url: "http://localhost:59999" }, /can't be reached/],
      [{ ...account, password: "wrong-word" }, /refused the login/],
    ] as const) {
      const broken = await startApp({ crosspoint });
      const response = await fetch(`${broken}/api/reading`);
      const body = await response.text();
      assert.equal(response.status, 502);
      assert.match((JSON.parse(body) as { error: string }).error, message);
      assert.doesNotMatch(body, /(secret|wrong)-word/);
      assert.equal((await fetch(`${broken}/api/books`)).status, 200);
    }
  });

  async function sync(method: string, path: string, body: object): Promise<void> {
    const response = await fetch(`${account.url}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-auth-user": account.username, "x-auth-key": md5(account.password) },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, await response.text());
  }

  function clipping(text: string, created_at: number, chapter: string, note: string) {
    const id = createHash("sha256").update(`${created_at}${text}`).digest("hex").slice(0, 16);
    return { id, spine: 1, start_page: 1, end_page: 1, pages: 9, start_word: 1, end_word: 2, words: 2, chapter, text, note, created_at, deleted: 0 };
  }
});

const md5 = (text: string) => createHash("md5").update(text).digest("hex");

describe("locked books", () => {
  const title = `Locked Book ${runId}`;
  const library = () => get<CatalogueBook[]>("/api/books");

  async function lockedEpub(title: string): Promise<string> {
    const file = await textBook(title, "epub");
    const entries = unzipSync(await readFile(file));
    entries["META-INF/encryption.xml"] = new TextEncoder().encode(
      `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>`,
    );
    for (const name of Object.keys(entries).filter((name) => name.endsWith(".html"))) entries[name] = randomBytes(entries[name]!.length);
    await writeFile(file, zipSync(entries));
    return file;
  }

  test("a locked EPUB is kept byte for byte and marked, and dropping it again changes nothing", async () => {
    const file = await lockedEpub(title);
    const job = await waitFor(await drop(file), "done");
    assert.match(job.error!, /DRM/);
    const book = (await library()).find((book) => book.id === job.bookId)!;
    assert.deepEqual([book.title, book.authors, book.formats, book.locked, book.tags], [title, ["Test Author"], ["EPUB"], true, ["DRM"]]);

    const kept = unzipSync(new Uint8Array(await (await fetch(`${base}/api/books/${book.id}/files/EPUB`)).arrayBuffer()));
    const dropped = unzipSync(await readFile(file));
    const chapter = Object.keys(dropped).find((name) => name.endsWith(".html"))!;
    assert.deepEqual(Buffer.from(kept[chapter]!), Buffer.from(dropped[chapter]!));
    assert.ok("META-INF/encryption.xml" in kept);

    assert.equal((await waitFor(await drop(file), "skipped")).bookId, book.id);
  });

  test("a readable copy of the same work becomes its own book, and a locked one is then skipped", async () => {
    const locked = (await library()).find((book) => book.title === title)!;
    const open = await waitFor(await drop(await textBook(title, "epub")), "done");
    assert.notEqual(open.bookId, locked.id);
    assert.equal((await library()).find((book) => book.id === open.bookId)!.locked, false);
    assert.equal((await waitFor(await drop(await lockedEpub(title)), "skipped")).bookId, open.bookId);
  });

  test("a locked MOBI and a PDF behind a password are kept too", async () => {
    const mobi = await textBook(`Locked Mobi ${runId}`, "mobi");
    const data = await readFile(mobi);
    data.writeUInt16BE(2, data.readUInt32BE(78) + 12); // the encryption field of the first record
    await writeFile(mobi, data);
    // No tool here encrypts PDFs; password hashes that match nothing lock one just as well.
    const pdf = join(dirname(mobi), `Locked Pdf ${runId}.pdf`);
    const hash = "5a".repeat(32);
    await writeFile(pdf, `%PDF-1.4
1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj
2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj
3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>\nendobj
4 0 obj\n<</Filter/Standard/V 1/R 2/P -4/O<${hash}>/U<${hash}>>>\nendobj
trailer\n<</Root 1 0 R/Encrypt 4 0 R/ID[<${hash}><${hash}>]/Size 5>>\n%%EOF\n`);
    for (const [file, format] of [[mobi, "MOBI"], [pdf, "PDF"]] as const) {
      const job = await waitFor(await drop(file), "done");
      const book = (await library()).find((book) => book.id === job.bookId)!;
      assert.deepEqual([book.formats, book.locked], [[format], true], format);
    }
  });

  test("a locked KFX is kept, alone or with its parts in a KFX-ZIP", async () => {
    const drmion = Buffer.concat([Buffer.from("\xeaDRMION\xee", "latin1"), randomBytes(64)]);
    for (const [ext, content] of [["kfx", drmion], ["kfx-zip", zipSync({ "book.azw": drmion, voucher: randomBytes(16) })]] as const) {
      const file = join(fixtures, `Locked ${ext} ${runId}.${ext}`);
      await writeFile(file, content);
      const job = await waitFor(await drop(file), "done");
      const book = (await library()).find((book) => book.id === job.bookId)!;
      assert.equal(book.locked, true, ext);
      assert.match(book.formats.join(), /^KFX(-ZIP)?$/, ext); // the KFX Input plugin, if installed, packs a KFX into a KFX-ZIP
    }
  });
});

describe("refusals", () => {
  test("the page around a book only runs the app's own scripts", async () => {
    for (const path of ["/", "/index.html", "/any/other/page"]) {
      const policy = (await fetch(base + path)).headers.get("content-security-policy") ?? "";
      assert.match(policy, /(^|; )script-src 'self'(;|$)/, path);
    }
  });

  test("the app can be installed, and every file it keeps exists", async () => {
    const manifest = (await (await fetch(`${base}/manifest.webmanifest`)).json()) as { icons: { src: string }[] };
    const worker = await fetch(`${base}/sw.js`);
    assert.match(worker.headers.get("content-type") ?? "", /javascript/);
    const kept: string[] = JSON.parse(/const FILES = (\[.*\]);/.exec(await worker.text())![1]!);
    assert.ok(kept.some((file) => file.endsWith(".js")));
    for (const file of [...kept, ...manifest.icons.map((icon) => icon.src)]) {
      const response = await fetch(base + file);
      await response.body?.cancel();
      assert.equal(response.status, 200, file);
      // A missing file is answered with the page itself.
      if (file !== "/") assert.doesNotMatch(response.headers.get("content-type") ?? "", /text\/html/, file);
    }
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

async function textBook(title: string, format: string, options: string[] = []): Promise<string> {
  const html = join(fixtures, `${title}.html`);
  await writeFile(
    html,
    `<html><head><title>${title}</title></head><body>${[1, 2, 3]
      .map((n) => `<h1>Chapter ${n}</h1>${"<p>The quick brown fox jumps over the lazy dog. </p>".repeat(40)}`)
      .join("")}</body></html>`,
  );
  const out = join(fixtures, `${title}.${format}`);
  await run("ebook-convert", [html, out, "--title", title, "--authors", "Test Author", "--language", "en", ...options]);
  return out;
}

async function drop(path: string, app = base): Promise<Job> {
  const form = new FormData();
  form.append("files", new File([await readFile(path)], path.split("/").pop()!));
  const response = await fetch(`${app}/api/drops`, { method: "POST", body: form });
  assert.equal(response.status, 202, await response.clone().text());
  return ((await response.json()) as { jobs: Job[] }).jobs[0]!;
}

async function get<T>(path: string, app = base): Promise<T> {
  const response = await fetch(`${app}${path}`);
  assert.ok(response.ok, await response.clone().text());
  return (await response.json()) as T;
}

async function post(path: string, body?: unknown, app = base): Promise<void> {
  const response = await fetch(`${app}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  assert.ok(response.ok, await response.text());
}

async function waitFor(job: Job, status: Job["status"], app = base): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const current = ((await (await fetch(`${app}/api/jobs`)).json()) as Job[]).find((j) => j.id === job.id)!;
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

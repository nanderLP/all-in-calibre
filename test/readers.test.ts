/** Who gets in, and what they see of each other. Needs neither Calibre nor CrossPoint Sync: both are stood in for. */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { passkeyAuth } from "../src/server/auth.ts";
import type { Catalogue, CatalogueBook } from "../src/server/catalogue.ts";
import { createApp, type EReaderSetup, type Me, type ShortcutSetup } from "../src/server/http.ts";
import { IntakeError, type Intake } from "../src/server/intake.ts";
import { sqliteJobStore, type Job } from "../src/server/jobs.ts";
import { formatOf } from "../src/server/inspect.ts";
import { sqliteReaderStore, type Reader, type ReaderStore } from "../src/server/readers.ts";
import type { Reading } from "../src/server/reading.ts";
import type { ReaderProgress } from "../src/server/together.ts";
import { Browser, PasskeyDevice } from "./passkeyDevice.ts";

const ORIGIN = "https://books.example.com";
const book: CatalogueBook = { id: 7, title: "Dune", authors: ["Frank Herbert"], formats: ["EPUB"], locked: false, series: null, tags: [], added: "2026-01-01T00:00:00Z" };
const catalogue: Catalogue = { list: async () => [book], book: async () => null, cover: async () => null, file: async () => null };

let dataDir: string;
let readers: ReaderStore;
let base: string;
let dropped: string[] = [];
let sync: { url: string; server: Server };
const closers: (() => void)[] = [];

before(async () => {
  sync = await fakeCrossPoint({ anna: { password: "anna-sync", percentage: 0.4 }, ben: { password: "ben-sync", percentage: 0.8 } });
});
beforeEach(async () => {
  dropped = [];
  dataDir = await mkdtemp(join(tmpdir(), "aic-readers-"));
  await writeFile(join(dataDir, "index.html"), "The page");
  readers = sqliteReaderStore(join(dataDir, "readers.db"));
  const app = createApp({
    intake: { drop: async (file: File) => drop(file) } as Intake,
    jobs: sqliteJobStore(join(dataDir, "app.db")),
    catalogue,
    readers,
    auth: passkeyAuth(readers, ORIGIN),
    crosspoint: { url: sync.url, publicUrl: "https://sync.example.com" },
    publicUrl: ORIGIN,
    webDir: dataDir,
  });
  const server = serve({ fetch: app.fetch, port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  closers.push(() => server.close());
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(() => closers.forEach((close) => close()));

function drop({ name }: File): Job {
  if (!formatOf(name)) throw new IntakeError(`${name} is not an ebook format Calibre can read.`, 415);
  dropped.push(name);
  return { id: name, fileName: name } as Job;
}

const browser = () => new Browser(base, ORIGIN);
/** Someone with an account who is signed in. */
async function member(name: string): Promise<{ reader: Reader; device: PasskeyDevice; at: Browser }> {
  const reader = readers.create(name);
  const [device, at] = [new PasskeyDevice(ORIGIN), browser()];
  const response = await at.acceptInvite(readers.invite(reader.id), device);
  assert.equal(response.status, 204, await response.text());
  return { reader, device, at };
}
const json = async <T>(response: Response) => (assert.ok(response.ok, await response.clone().text()), (await response.json()) as T);

describe("without a session", () => {
  test("nothing but signing in answers", async () => {
    const closed = [
      ["GET", "/api/me"], ["GET", "/api/me/ereader"], ["PUT", "/api/me/name"], ["PUT", "/api/me/sync"], ["POST", "/api/me/passkeys"], ["POST", "/api/me/passkeys/options"],
      ["DELETE", "/api/me/passkeys/x"], ["POST", "/api/me/drop-key"], ["DELETE", "/api/me/drop-key"], ["POST", "/api/share"], ["GET", "/api/books"], ["GET", "/api/books/7"], ["GET", "/api/books/7/cover"], ["GET", "/api/books/7/files/EPUB"], ["GET", "/api/reading"],
      ["GET", "/api/readers"], ["GET", "/api/jobs"], ["GET", "/api/jobs/x/original"], ["GET", "/api/events"], ["POST", "/api/drops"], ["POST", "/api/jobs/approve"],
      ["DELETE", "/api/jobs/x"], ["GET", "/api/nothing"], ["GET", "/api/auth/nothing"], ["GET", "/%61pi/books"], ["GET", "/api/%62ooks"], ["GET", "/api/auth/../books"], ["GET", "/api/auth/%2e%2e/books"], ["GET", "/api/auth/..%2fbooks"],
    ] as const;
    for (const [method, path] of closed) {
      const response = await browser().send(method, path, method === "GET" ? undefined : {});
      assert.equal(response.status, 401, `${method} ${path}`);
    }
    for (const path of ["//api/books", "/API/books", "/api//books"]) {
      const text = await (await browser().fetch(path)).text();
      assert.doesNotMatch(text, /Dune/, path);
    }
    assert.equal((await browser().fetch("/")).status, 200, "the page itself holds nothing private");
  });

  test("a made-up cookie doesn't help", async () => {
    const at = browser();
    for (const cookie of ["__Host-session=abc", "__Host-session=", "session=abc", "__Host-session=' OR 1=1 --"]) {
      at.cookie = cookie;
      assert.equal((await at.fetch("/api/me")).status, 401, cookie);
    }
  });
});

describe("invites and passkeys", () => {
  test("an invite makes a passkey, which signs in on its own from then on", async () => {
    const { reader, device, at } = await member("Anna");
    const me = await json<Me>(await at.fetch("/api/me"));
    assert.deepEqual([me.id, me.name, me.passkeys.length, me.syncUsername], [reader.id, "Anna", 1, null]);

    const elsewhere = browser();
    const response = await elsewhere.signIn(device);
    assert.equal(response.status, 204);
    const cookie = response.headers.get("set-cookie")!;
    for (const part of [/^__Host-session=/, /HttpOnly/i, /Secure/i, /SameSite=Strict/i, /Path=\//i]) assert.match(cookie, part);
    assert.equal((await json<Me>(await elsewhere.fetch("/api/me"))).name, "Anna");
  });

  test("an invite works once, and not after it ran out", async (t) => {
    const reader = readers.create("Anna");
    const invite = readers.invite(reader.id);
    assert.equal((await browser().acceptInvite(invite, new PasskeyDevice(ORIGIN))).status, 204);
    assert.equal((await browser().acceptInvite(invite, new PasskeyDevice(ORIGIN))).status, 401);
    assert.equal((await browser().acceptInvite("made-up", new PasskeyDevice(ORIGIN))).status, 401);

    const late = readers.invite(reader.id);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 8 * 86_400_000 });
    assert.equal(readers.invited(late), undefined);
    assert.equal(readers.redeem(late), false);
  });

  test("two devices racing for one invite: only one gets in", async () => {
    const invite = readers.invite(readers.create("Anna").id);
    const race = await Promise.all([1, 2, 3].map(() => browser().acceptInvite(invite, new PasskeyDevice(ORIGIN))));
    assert.deepEqual(race.map((response) => response.status).sort(), [204, 401, 401]);
  });

  test("refuses unknown passkeys, wrong keys, other sites and devices that didn't check who it is", async () => {
    const { device } = await member("Anna");
    assert.equal((await browser().signIn(new PasskeyDevice(ORIGIN))).status, 401, "unknown");

    const forged = new PasskeyDevice(ORIGIN);
    Object.assign(forged, { id: device.id });
    assert.equal((await browser().signIn(forged)).status, 401, "another key under a known id");

    device.verifies = false;
    assert.equal((await browser().signIn(device)).status, 401, "not verified");
    device.verifies = true;
    Object.assign(device, { origin: "https://books.example.org" });
    assert.equal((await browser().signIn(device)).status, 401, "phishing site");
  });

  test("an answer counts once, and only for what was asked", async () => {
    const { device, at } = await member("Anna");
    const options = await json<{ challenge: string; rpId: string }>(await browser().send("POST", "/api/auth/login/options"));
    const response = device.get(options);
    assert.equal((await browser().send("POST", "/api/auth/login", { response })).status, 204);
    assert.equal((await browser().send("POST", "/api/auth/login", { response })).status, 401, "replayed");
    assert.equal((await browser().send("POST", "/api/auth/login", { response: device.get({ ...options, challenge: "bWFkZS11cA" }) })).status, 401, "made-up challenge");

    // A passkey asked for by one Reader can't be added by another.
    const ben = await member("Ben");
    const forAnna = await json<{ challenge: string; rp: { id: string } }>(await at.send("POST", "/api/me/passkeys/options"));
    assert.equal((await ben.at.send("POST", "/api/me/passkeys", { response: new PasskeyDevice(ORIGIN).create(forAnna) })).status, 401);
    for (const nonsense of [{}, { response: null }, { response: { id: 1 } }, null, []]) {
      assert.equal((await browser().send("POST", "/api/auth/login", nonsense)).status, 400, JSON.stringify(nonsense));
    }
  });

  test("a Reader adds and removes their own passkeys, but keeps at least one", async () => {
    const { device, at } = await member("Anna");
    const { at: ben } = await member("Ben");
    const [first] = (await json<Me>(await at.fetch("/api/me"))).passkeys;
    assert.equal((await at.send("DELETE", `/api/me/passkeys/${first!.id}`)).status, 409, "the only one");

    const second = new PasskeyDevice(ORIGIN);
    const options = await json<Parameters<PasskeyDevice["create"]>[0]>(await at.send("POST", "/api/me/passkeys/options"));
    assert.equal((await json<Me>(await at.send("POST", "/api/me/passkeys", { response: second.create(options) }))).passkeys.length, 2);

    const spare = await json<Parameters<PasskeyDevice["create"]>[0]>(await ben.send("POST", "/api/me/passkeys/options"));
    await json(await ben.send("POST", "/api/me/passkeys", { response: new PasskeyDevice(ORIGIN).create(spare) }));
    await json(await ben.send("DELETE", `/api/me/passkeys/${first!.id}`));
    assert.equal(readers.passkeys(readers.named("anna")!.id).length, 2, "not someone else's to remove");

    const onSecond = browser();
    assert.equal((await onSecond.signIn(second)).status, 204);
    await json(await onSecond.send("DELETE", `/api/me/passkeys/${first!.id}`));
    assert.equal((await at.fetch("/api/me")).status, 401, "the removed passkey's session is over");
    assert.equal((await browser().signIn(device)).status, 401);
    assert.equal((await onSecond.fetch("/api/me")).status, 200);
  });

  test("signing out ends the session, not just the cookie", async () => {
    const { at } = await member("Anna");
    const { cookie } = at;
    assert.equal((await at.send("POST", "/api/auth/logout")).status, 204);
    at.cookie = cookie;
    assert.equal((await at.fetch("/api/me")).status, 401);
  });

  test("changes are only taken from the app's own page", async () => {
    const { at } = await member("Anna");
    for (const origin of ["https://evil.example", "https://other.example.com", "null", ""]) {
      assert.equal((await at.fetch("/api/me/name", { method: "PUT", body: '{"name":"Eve"}', headers: { origin } })).status, 403, origin);
    }
    assert.equal((await at.fetch("/api/me")).headers.get("access-control-allow-origin"), null);
  });

  test("a removed Reader is out at once", async () => {
    const { reader, device, at } = await member("Anna");
    readers.remove(reader.id);
    assert.equal((await at.fetch("/api/books")).status, 401);
    assert.equal((await browser().signIn(device)).status, 401);
  });
});

describe("sharing from an iPhone", () => {
  const share = (key: string | null, files: Record<string, File | string>, init: RequestInit = {}) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(files)) form.append(name, value);
    // Like a Shortcut: no cookie, no origin.
    return fetch(`${base}/api/share`, { method: "POST", body: form, headers: key === null ? {} : { authorization: `Bearer ${key}` }, ...init });
  };
  const makeKey = async (at: Browser) => (await json<ShortcutSetup>(await at.send("POST", "/api/me/drop-key"))).key;
  const epub = (name = "Dune.epub") => new File(["PK\x03\x04" + "\0".repeat(26) + "mimetypeapplication/epub+zip"], name);

  test("an upload key hands in files", async () => {
    const { at } = await member("Anna");
    assert.equal((await json<Me>(await at.fetch("/api/me"))).dropKey, null);
    const made = await at.send("POST", "/api/me/drop-key");
    assert.equal(made.headers.get("cache-control"), "no-store");
    const { url, key } = await json<ShortcutSetup>(made);
    assert.equal(url, `${ORIGIN}/api/share`);

    const response = await share(key, { file: epub() });
    assert.deepEqual([response.status, await response.text()], [202, "Dune.epub is on its way to the library."]);
    const two = await share(key, { file: epub("A.epub"), other: epub("B.azw3") });
    assert.equal(await two.text(), "2 books are on their way to the library.");
    assert.deepEqual(dropped, ["Dune.epub", "A.epub", "B.azw3"]);

    const text = await (await at.fetch("/api/me")).text();
    assert.ok((JSON.parse(text) as Me).dropKey!.lastUsedAt);
    assert.ok(!text.includes(key), "shown only once");
  });

  test("a file without its extension is recognised, and anything else is explained", async () => {
    const key = await makeKey((await member("Anna")).at);
    await share(key, { a: epub("Dune"), b: new File(["%PDF-1.7 x"], "Paper"), c: new File(["\0".repeat(60) + "BOOKMOBI"], "Emma") });
    assert.deepEqual(dropped, ["Dune.epub", "Paper.pdf", "Emma.mobi"]);

    const photo = await share(key, { file: new File(["x"], "photo.jpg") });
    assert.equal(photo.status, 415);
    assert.match(await photo.text(), /photo\.jpg is not an ebook/);
    for (const files of [{}, { file: "just text" }, { file: new File([], "empty.epub") }]) assert.equal((await share(key, files as Record<string, File>)).status, 400);
    assert.equal((await share(key, {}, { body: "raw", headers: { authorization: `Bearer ${key}` } })).status, 400);
    assert.equal(dropped.length, 3);
  });

  test("the key opens nothing else, and nothing else opens the share address", async () => {
    const { at } = await member("Anna");
    const key = await makeKey(at);
    for (const path of ["/api/me", "/api/books", "/api/jobs", "/api/events", "/api/readers", "/api/reading", "/api/share"]) {
      const response = await fetch(base + path, { headers: { authorization: `Bearer ${key}`, cookie: `__Host-session=${key}` } });
      assert.equal(response.status, 401, path);
    }
    const asDrop = await fetch(`${base}/api/drops`, { method: "POST", headers: { authorization: `Bearer ${key}`, origin: ORIGIN }, body: new FormData() });
    assert.equal(asDrop.status, 401);

    const session = at.cookie.split("=")[1]!;
    for (const wrong of [null, "", "made-up", session]) assert.equal((await share(wrong, { file: epub() })).status, 401, String(wrong));
    assert.equal((await share(null, { file: epub() }, { headers: { cookie: at.cookie, origin: ORIGIN } })).status, 401, "a session");
    assert.equal(dropped.length, 0);
  });

  test("a new key replaces the old one, and it ends when removed or when its Reader goes", async () => {
    const [anna, ben] = [await member("Anna"), await member("Ben")];
    const [first, bens] = [await makeKey(anna.at), await makeKey(ben.at)];
    const second = await makeKey(anna.at);
    const works = async (key: string) => (await share(key, { file: epub() })).status === 202;
    assert.deepEqual([await works(first), await works(second), await works(bens)], [false, true, true]);
    assert.equal((await json<Me>(await anna.at.send("DELETE", "/api/me/drop-key"))).dropKey, null);
    assert.deepEqual([await works(second), await works(bens)], [false, true]);
    readers.remove(ben.reader.id);
    assert.equal(await works(bens), false);
  });
});

describe("what is shared", () => {
  const connect = (at: Browser, username: string, password: string) => at.send("PUT", "/api/me/sync", { username, password });

  test("the Library is everyone's, reading is each Reader's own, and progress is shown without Highlights", async () => {
    const [anna, ben] = [await member("Anna"), await member("Ben")];
    await json(await connect(anna.at, "anna", "anna-sync"));
    await json(await connect(ben.at, "ben", "ben-sync"));

    for (const { at } of [anna, ben]) assert.deepEqual(await json(await at.fetch("/api/books")), [book]);
    const own = async (at: Browser) => (await json<Reading>(await at.fetch("/api/reading"))).books.map(({ bookId, progress, highlights }) => [bookId, progress, highlights[0]?.text]);
    assert.deepEqual(await own(anna.at), [[7, 0.4, "Secret of anna"]]);
    assert.deepEqual(await own(ben.at), [[7, 0.8, "Secret of ben"]]);

    const response = await anna.at.fetch("/api/readers");
    const text = await response.clone().text();
    assert.doesNotMatch(text, /Secret|highlight|-sync|document|device/i);
    const everyone = await json<ReaderProgress[]>(response);
    assert.deepEqual(everyone.map(({ name, reading }) => [name, reading?.books[0]?.title, reading?.books[0]?.progress, reading?.streak]), [
      ["Anna", "Dune", 0.4, 2],
      ["Ben", "Dune", 0.8, 2],
    ]);
    assert.deepEqual(everyone[0]!.reading!.days, [{ day: "2026-12-20", pages: 12 }]);
  });

  test("one Reader without an e-reader, or with a login that broke, doesn't hide the others", async () => {
    const [anna, ben] = [await member("Anna"), await member("Ben")];
    await member("Cleo");
    await json(await connect(anna.at, "anna", "anna-sync"));
    readers.connect(ben.reader.id, { username: "ben", password: "changed" });
    const everyone = await json<ReaderProgress[]>(await anna.at.fetch("/api/readers"));
    assert.deepEqual(everyone.map(({ name, reading, error }) => [name, !!reading, !!error]), [["Anna", true, false], ["Ben", false, true], ["Cleo", false, false]]);
    assert.equal((await ben.at.fetch("/api/reading")).status, 502);
  });

  test("a sync login is checked before it is kept, and only its owner sees it", async () => {
    const [anna, ben] = [await member("Anna"), await member("Ben")];
    assert.equal((await connect(anna.at, "anna", "wrong")).status, 400);
    assert.equal((await connect(anna.at, "an\nna", "x")).status, 400);
    assert.equal((await connect(anna.at, "", "")).status, 400);
    assert.equal((await anna.at.fetch("/api/me/ereader")).status, 404);

    const text = await (await connect(anna.at, "anna", "anna-sync")).text();
    assert.equal((JSON.parse(text) as Me).syncUsername, "anna");
    assert.doesNotMatch(text, /anna-sync/);
    assert.deepEqual(await json<EReaderSetup>(await anna.at.fetch("/api/me/ereader")), {
      syncUrl: "https://sync.example.com", opdsUrl: "https://sync.example.com/opds", username: "anna", password: "anna-sync",
    });
    assert.equal((await ben.at.fetch("/api/me/ereader")).status, 404);
  });

  test("a name can be changed, but not to someone else's", async () => {
    const { at } = await member("Anna");
    await member("Ben");
    assert.equal((await json<Me>(await at.send("PUT", "/api/me/name", { name: " anna " }))).name, "anna");
    assert.equal((await at.send("PUT", "/api/me/name", { name: "BEN" })).status, 409);
    for (const name of ["", "  ", "x".repeat(41), undefined]) assert.equal((await at.send("PUT", "/api/me/name", { name })).status, 400);
  });
});

describe("the command line tool", () => {
  const cli = (args: string[], env = {}) =>
    promisify(execFile)(process.execPath, ["src/server/cli.ts", ...args], {
      env: { PATH: process.env.PATH, DATA_DIR: dataDir, PUBLIC_URL: ORIGIN, CALIBRE_URL: "http://localhost:1/#x", CROSSPOINT_URL: sync.url, ...env },
    });

  test("invites, lists and removes Readers while the app runs", async () => {
    const { stdout } = await cli(["invite", "Anna", "Lena"], { SYNC_USERNAME: "anna", SYNC_PASSWORD: "anna-sync" });
    const invite = /^https:\/\/books\.example\.com\/#\/invite\/([\w-]{43})\n$/.exec(stdout)![1]!;
    const at = browser();
    assert.equal((await at.acceptInvite(invite, new PasskeyDevice(ORIGIN))).status, 204);
    assert.equal((await json<Reading>(await at.fetch("/api/reading"))).books.length, 1);

    // For a Reader there is, it is a way to another passkey.
    const again = /invite\/([\w-]+)/.exec((await cli(["invite", "anna lena"])).stdout)![1]!;
    assert.equal((await browser().acceptInvite(again, new PasskeyDevice(ORIGIN))).status, 204);
    assert.equal((await cli(["list"])).stdout, "Anna Lena: passkeys 2, CrossPoint Sync anna\n");

    await cli(["remove", "Anna Lena"]);
    assert.equal((await at.fetch("/api/me")).status, 401);
    await assert.rejects(cli(["invite", "Ben"], { SYNC_USERNAME: "ben", SYNC_PASSWORD: "wrong" }), /refused the login/);
    assert.equal((await cli(["list"])).stdout, "", "a refused login leaves no Reader behind");
    await assert.rejects(cli(["remove", "Nobody"]));
    await assert.rejects(cli([]), /Usage/);
  });

  test("keeps the logins readable for the app only", async () => {
    assert.equal((await stat(join(dataDir, "readers.db"))).mode & 0o077, 0);
  });
});

/** Answers like CrossPoint Sync for accounts that each read one book. */
async function fakeCrossPoint(accounts: Record<string, { password: string; percentage: number }>): Promise<typeof sync> {
  const at = Date.parse("2026-12-20T12:00:00Z") / 1000;
  const server = createServer((request, response) => {
    const name = String(request.headers["x-auth-user"]);
    const account = accounts[name];
    const answer = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!account || request.headers["x-auth-key"] !== createHash("md5").update(account.password).digest("hex")) return answer(401, {});
    const document = `document-of-${name}`;
    const path = new URL(request.url!, "http://x").pathname;
    const { percentage } = account;
    const bodies: Record<string, unknown> = {
      "/api/v1/progress": { items: [{ document, title: "Dune", author: "Frank Herbert", filename: null, percentage, device: "X4", timestamp: at }], next: null },
      "/api/v1/stats/activity": {
        books: [{ document, started_at: at, last_at: at, percentage, finished_at: null }],
        days: [{ day: "2026-12-20", books: [{ document, pages: 12, from: 0, to: percentage }] }],
      },
      "/api/v1/stats/overview": { current_streak: 2, longest_streak: 5, finished_this_year: 1 },
      "/api/v1/clippings": { items: [{ document, id: "1", chapter: null, text: `Secret of ${name}`, note: null, created_at: at }] },
    };
    return path in bodies ? answer(200, bodies[path]) : answer(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  closers.push(() => server.close());
  return { server, url: `http://localhost:${(server.address() as { port: number }).port}` };
}

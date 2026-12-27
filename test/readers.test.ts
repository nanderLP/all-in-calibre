/** Who gets in, and what they see of each other. Needs neither Calibre nor CrossPoint Sync: both are stood in for. */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { atprotoLogin } from "../src/server/atproto.ts";
import { accountAuth } from "../src/server/auth.ts";
import type { Catalogue, CatalogueBook } from "../src/server/catalogue.ts";
import { createApp, type EReaderSetup, type Me, type ShortcutSetup } from "../src/server/http.ts";
import { IntakeError, type Intake } from "../src/server/intake.ts";
import { sqliteJobStore, type Job } from "../src/server/jobs.ts";
import { formatOf } from "../src/server/inspect.ts";
import { sqliteReaderStore, type Reader, type ReaderStore } from "../src/server/readers.ts";
import type { Reading } from "../src/server/reading.ts";
import type { ReaderProgress } from "../src/server/together.ts";
import { fakeAtproto, type FakeAtproto } from "./atproto.ts";
import { Browser } from "./browser.ts";

const ORIGIN = "https://books.example.com";
const book: CatalogueBook = { id: 7, title: "Dune", authors: ["Frank Herbert"], formats: ["EPUB"], locked: false, series: null, tags: [], added: "2026-01-01T00:00:00Z" };
const catalogue: Catalogue = { list: async () => [book], book: async () => null, cover: async () => null, file: async () => null };

let dataDir: string;
let readers: ReaderStore;
let base: string;
let atproto: FakeAtproto;
let dropped: string[] = [];
let sync: { url: string; server: Server };
const closers: (() => void)[] = [];

before(async () => {
  sync = await fakeCrossPoint({ anna: { password: "anna-sync", percentage: 0.4 }, ben: { password: "ben-sync", percentage: 0.8 } });
});
beforeEach(async () => {
  dropped = [];
  const network = await fakeAtproto();
  atproto = network;
  closers.push(() => network.close());
  dataDir = await mkdtemp(join(tmpdir(), "aic-readers-"));
  await writeFile(join(dataDir, "index.html"), "The page");
  readers = sqliteReaderStore(join(dataDir, "readers.db"));
  const app = createApp({
    intake: { drop: async (file: File) => drop(file) } as Intake,
    jobs: sqliteJobStore(join(dataDir, "app.db")),
    catalogue,
    readers,
    auth: accountAuth(readers, atprotoLogin(ORIGIN, atproto.network)),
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
/** Someone who was added and is signed in. */
async function member(name: string): Promise<{ reader: Reader; handle: string; at: Browser }> {
  const [reader, handle, at] = [readers.create(name), `${name.toLowerCase().replace(" ", "-")}.test`, browser()];
  readers.link(reader.id, { did: atproto.account(handle), handle });
  assert.equal((await atproto.signIn(at, handle)).headers.get("location"), "/");
  return { reader, handle, at };
}
const json = async <T>(response: Response) => (assert.ok(response.ok, await response.clone().text()), (await response.json()) as T);

describe("without a session", () => {
  test("nothing but signing in answers", async () => {
    const closed = [
      ["GET", "/api/me"], ["GET", "/api/me/ereader"], ["PUT", "/api/me/name"], ["PUT", "/api/me/sync"], ["POST", "/api/me/drop-key"], ["DELETE", "/api/me/drop-key"], ["POST", "/api/share"], ["GET", "/api/books"], ["GET", "/api/books/7"], ["GET", "/api/books/7/cover"], ["GET", "/api/books/7/files/EPUB"], ["GET", "/api/reading"],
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
      assert.equal((await at.fetch("/api/me", { headers: { cookie } })).status, 401, cookie);
    }
  });
});

describe("signing in with an account", () => {
  test("someone who was added signs in, and the app keeps nothing of their account", async () => {
    const { reader, handle } = await member("Anna");
    assert.equal(atproto.revoked, 1, "the tokens are given back");
    const at = browser();
    const response = await atproto.signIn(at, `@${handle}`);
    assert.deepEqual([response.status, response.headers.get("location")], [303, "/"]);
    const cookie = response.headers.getSetCookie().find((set) => set.startsWith("__Host-session="))!;
    for (const part of [/HttpOnly/i, /Secure/i, /SameSite=Strict/i, /Path=\//i]) assert.match(cookie, part);
    assert.deepEqual([...at.cookies.keys()], ["__Host-session"], "nothing left of the sign-in");
    const me = await json<Me>(await at.fetch("/api/me"));
    assert.deepEqual([me.id, me.name, me.account, me.syncUsername], [reader.id, "Anna", readers.get(reader.id)!.account, null]);
  });

  test("an account that wasn't added is refused, before its server is asked anything", async () => {
    atproto.account("eve.test");
    const at = browser();
    const response = await atproto.signIn(at, "eve.test");
    assert.equal(response.status, 403);
    assert.match(((await response.json()) as { error: string }).error, /eve\.test can't use this library/);
    assert.ok(!atproto.asked.some((path) => path.startsWith("/.well-known/oauth")));
    assert.equal((await at.fetch("/api/me")).status, 401);
  });

  test("the account that comes back counts, not the one that was named", async () => {
    const { handle } = await member("Anna");
    const ben = await member("Ben");
    atproto.account("eve.test");
    const eve = browser();
    assert.equal((await atproto.signIn(eve, handle, { as: "eve.test" })).headers.get("location"), "/#/sign-in/not-added");
    assert.equal((await eve.fetch("/api/me")).status, 401);
    const other = browser();
    await atproto.signIn(other, handle, { as: ben.handle });
    assert.equal((await json<Me>(await other.fetch("/api/me"))).name, "Ben");
  });

  test("a server can't speak for an account that lives elsewhere", async () => {
    const { handle } = await member("Anna");
    atproto.tokensFor = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    readers.link(readers.create("Cleo").id, { did: atproto.tokensFor, handle: null });
    const at = browser();
    assert.equal((await atproto.signIn(at, handle)).headers.get("location"), "/#/sign-in/failed");
    assert.equal((await at.fetch("/api/me")).status, 401);
  });

  test("a sign-in ends in the browser it began in, and only once", async () => {
    const { handle } = await member("Anna");
    const [mine, theirs] = [browser(), browser()];
    assert.equal((await atproto.signIn(mine, handle, { returnIn: theirs })).headers.get("location"), "/#/sign-in/failed");
    for (const at of [mine, theirs]) assert.equal((await at.fetch("/api/me")).status, 401);
    for (const query of ["", "?code=x", "?state=x&code=x", "?error=access_denied"]) {
      assert.match((await browser().fetch(`/oauth/callback${query}`)).headers.get("location")!, /^\/#\/sign-in\/(failed|cancelled)$/, query);
    }
  });

  test("changing one's mind is said as such", async () => {
    const { handle } = await member("Anna");
    assert.equal((await atproto.signIn(browser(), handle, { deny: true })).headers.get("location"), "/#/sign-in/cancelled");
  });

  test("what isn't a handle, or can't be found, is explained", async () => {
    for (const handle of ["", "anna", "https://localhost/", "a@b.example", "did:key:abc", "nobody.test", undefined]) {
      const response = await browser().send("POST", "/api/auth/login", { handle });
      assert.equal(response.status, 400, String(handle));
    }
    assert.equal((await browser().send("POST", "/api/auth/login", [])).status, 400);
  });

  test("a new handle changes nothing but what is shown", async () => {
    const { reader, at } = await member("Anna");
    readers.link(reader.id, { ...readers.get(reader.id)!.account!, handle: "anna.example" });
    assert.equal((await json<Me>(await at.fetch("/api/me"))).account.handle, "anna.example");
  });

  test("linking another account ends the sessions of the one before", async () => {
    const { reader, handle, at } = await member("Anna");
    const did = atproto.account("new.test");
    readers.link(reader.id, { did, handle: "new.test" });
    assert.equal((await at.fetch("/api/me")).status, 401);
    assert.equal((await atproto.signIn(browser(), handle)).status, 403);
    assert.equal((await atproto.signIn(at, "new.test")).headers.get("location"), "/");
  });

  test("asks for nothing but who it is", async () => {
    const metadata = await json<Record<string, unknown>>(await fetch(`${base}/oauth/client-metadata.json`));
    assert.deepEqual([metadata.client_id, metadata.redirect_uris, metadata.scope], [`${ORIGIN}/oauth/client-metadata.json`, [`${ORIGIN}/oauth/callback`], "atproto"]);
  });

  test("signing out ends the session, not just the cookie", async () => {
    const { at } = await member("Anna");
    const cookies = [...at.cookies];
    assert.equal((await at.send("POST", "/api/auth/logout")).status, 204);
    assert.equal(at.cookies.size, 0);
    for (const [name, value] of cookies) at.cookies.set(name, value);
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
    const { reader, handle, at } = await member("Anna");
    readers.remove(reader.id);
    assert.equal((await at.fetch("/api/books")).status, 401);
    assert.equal((await atproto.signIn(browser(), handle)).status, 403);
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

    const session = at.cookies.get("__Host-session")!;
    for (const wrong of [null, "", "made-up", session]) assert.equal((await share(wrong, { file: epub() })).status, 401, String(wrong));
    assert.equal((await share(null, { file: epub() }, { headers: { cookie: `__Host-session=${session}`, origin: ORIGIN } })).status, 401, "a session");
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

  // It looks accounts up on the public network, so adding one isn't tried here.
  test("lists and removes Readers while the app runs", async () => {
    const { reader, at } = await member("Anna Lena");
    readers.create("Ben");
    assert.equal((await cli(["list"])).stdout, `Anna Lena: anna-lena.test (${readers.get(reader.id)!.account!.did}), CrossPoint Sync not connected\nBen: no account, can't sign in, CrossPoint Sync not connected\n`);
    await cli(["remove", "Anna Lena"]);
    assert.equal((await at.fetch("/api/me")).status, 401);
    await assert.rejects(cli(["remove", "Nobody"]));
    await assert.rejects(cli(["add", "Cleo"]), /Usage/);
    await assert.rejects(cli(["add", "Cleo", "cleo"]), /Enter your full handle/);
    assert.equal(readers.named("Cleo"), undefined);
    await assert.rejects(cli([]), /Usage/);
  });

  test("opens a database from the time of passkeys, and leaves that version a way back", async () => {
    const path = join(dataDir, "old.db");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE readers (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, syncUsername TEXT, syncPassword TEXT, createdAt TEXT NOT NULL);
      CREATE TABLE passkeys (id TEXT PRIMARY KEY, readerId TEXT NOT NULL REFERENCES readers ON DELETE CASCADE);
      INSERT INTO readers VALUES ('1', 'Anna', 'anna', 'anna-sync', '2026-01-01');
      INSERT INTO passkeys VALUES ('p', '1');`);
    for (const _ of [1, 2]) {
      const store = sqliteReaderStore(path);
      assert.deepEqual(store.list().map(({ name, crosspoint }) => [name, crosspoint?.username]), [["Anna", "anna"]]);
    }
    const store = sqliteReaderStore(path);
    assert.equal(store.get("1")!.account, null);
    store.link("1", { did: "did:plc:x", handle: null });
    assert.equal(store.session(store.startSession("1"))!.name, "Anna");
    assert.equal(old.prepare("SELECT count(*) AS n FROM passkeys").get()!.n, 1);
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

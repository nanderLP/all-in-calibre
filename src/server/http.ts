import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import { AuthError, type Auth } from "./auth.ts";
import type { Catalogue } from "./catalogue.ts";
import type { Config } from "./config.ts";
import { ContentServerError } from "./contentServer.ts";
import { IntakeError, type Intake } from "./intake.ts";
import type { JobStore } from "./jobs.ts";
import type { ReadingDirection } from "./comic.ts";
import { formatOf, sniffExtension } from "./inspect.ts";
import { SESSION_DAYS, type DropKey, type Reader, type ReaderStore } from "./readers.ts";
import { checkCrossPoint, CrossPointError, CrossPointLoginError, crossPointReading } from "./reading.ts";
import { progressOf } from "./together.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".epub": "application/epub+zip",
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * Keeps scripts inside books from running: the reader shows a book's pages in this app's origin (docs/adr/0009).
 * Books bring their own styles, fonts and pictures, as blobs and data URLs; nothing is loaded from other servers.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' blob: data:",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  "connect-src 'self' blob: data:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join("; ");

interface Parts {
  intake: Intake;
  jobs: JobStore;
  catalogue: Catalogue;
  readers: ReaderStore;
  auth: Auth;
  /** Null when CrossPoint Sync isn't set up. */
  crosspoint: Config["crosspoint"];
  publicUrl: string;
  webDir: string;
}

/** What the browser may know about who is signed in. */
export interface Me {
  id: string;
  name: string;
  passkeys: { id: string; label: string; createdAt: string; lastUsedAt: string | null }[];
  /** The sync login's name, null when no e-reader is connected. */
  syncUsername: string | null;
  /** Whether there is a CrossPoint Sync server to connect to. */
  canSync: boolean;
  dropKey: DropKey | null;
}

/** What to type into the iPhone Shortcut. */
export interface ShortcutSetup {
  url: string;
  key: string;
}

/** What to type into the e-reader. */
export interface EReaderSetup {
  syncUrl: string;
  opdsUrl: string;
  username: string;
  password: string;
}

class BadRequest extends Error {}

/** Shared files are held in memory while they arrive. */
const SHARE_LIMIT = 500 * 1024 * 1024;

type Env = { Variables: { reader: Reader } };

export function createApp({ intake, jobs, catalogue, readers, auth, crosspoint, publicUrl, webDir }: Parts): Hono<Env> {
  const app = new Hono<Env>();
  const { origin, protocol } = new URL(publicUrl);
  const secure = protocol === "https:";
  // The prefix makes browsers refuse a cookie of this name from any other subdomain.
  const SESSION = secure ? "__Host-session" : "session";

  const startSession = (c: Context, token: string) =>
    setCookie(c, SESSION, token, { path: "/", httpOnly: true, secure, sameSite: "Strict", maxAge: SESSION_DAYS * 86_400 });
  const signedIn = (c: Context) => {
    const token = getCookie(c, SESSION);
    return token ? readers.session(token) : undefined;
  };
  const readingOf = async ({ crosspoint: account }: Reader, tz: number) =>
    crosspoint && account ? crossPointReading(crosspoint.url, account, catalogue)(tz) : null;

  app.onError((error, c) => {
    if (error instanceof IntakeError || error instanceof AuthError) return c.json({ error: error.message }, error.status);
    if (error instanceof BadRequest) return c.json({ error: error.message }, 400);
    if (error instanceof ContentServerError || error instanceof CrossPointError) return c.json({ error: error.message }, 502);
    console.error(error);
    return c.json({ error: "Something went wrong." }, 500);
  });

  app.use("*", async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "no-referrer");
    if (secure) c.header("strict-transport-security", "max-age=31536000");
  });

  /** Hands in every file, and says which ones aren't ebooks. */
  async function dropAll(files: File[]) {
    const accepted = [];
    const rejected = [];
    for (const file of files) {
      try {
        accepted.push(await intake.drop(await withExtension(file)));
      } catch (error) {
        if (!(error instanceof IntakeError)) throw error;
        rejected.push({ fileName: file.name, error: error.message });
      }
    }
    return { jobs: accepted, rejected };
  }

  /*
   * For the iPhone Shortcut, which can't use a passkey (docs/adr/0014). The Drop Key only counts here, and here nothing else does.
   * It isn't sent by a browser on its own like a cookie, so any origin will do. The Shortcut shows the answer as it is: plain text.
   */
  app.post(
    "/api/share",
    async (c, next) => {
      const key = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header("authorization") ?? "")?.[1];
      if (!key || !readers.useDropKey(key)) return c.text("This upload key doesn't work. Make a new one under Account and put it into the Shortcut.", 401);
      await next();
    },
    bodyLimit({ maxSize: SHARE_LIMIT, onError: (c) => c.text("This file is too large to share. Open the app and import it there.", 413) }),
    async (c) => {
      const form = await c.req.parseBody({ all: true });
      const files = Object.values(form).flat().filter((value): value is File => value instanceof File && value.size > 0);
      if (files.length === 0) return c.text("No file arrived. In the Shortcut, set Request Body to Form and add a File field that holds the Shortcut Input.", 400);
      const { jobs, rejected } = await dropAll(files);
      const lines = rejected.map(({ error }) => error);
      if (jobs.length > 0) lines.unshift(jobs.length === 1 ? `${jobs[0]!.fileName} is on its way to the library.` : `${jobs.length} books are on their way to the library.`);
      return c.text(lines.join("\n"), jobs.length ? 202 : 415);
    },
  );

  // Changes only come from this app's own pages, not from another page the browser has open.
  app.use("/api/*", async (c, next) => {
    if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("origin") !== origin) return c.json({ error: `Open the app at ${origin}.` }, 403);
    await next();
  });

  /* Open to everyone: signing in. */

  const small = bodyLimit({ maxSize: 64 * 1024 });
  app.use("/api/auth/*", small);
  app.post("/api/auth/login/options", async (c) => c.json(await auth.loginOptions()));
  app.post("/api/auth/login", async (c) => {
    startSession(c, await auth.login((await body<{ response: AuthenticationResponseJSON }>(c)).response));
    return c.body(null, 204);
  });
  app.post("/api/auth/invite/options", async (c) => c.json(await auth.inviteOptions(String((await body<{ invite: string }>(c)).invite))));
  app.post("/api/auth/invite", async (c) => {
    const { invite, response } = await body<{ invite: string; response: RegistrationResponseJSON }>(c);
    startSession(c, await auth.acceptInvite(String(invite), response, deviceLabel(c)));
    return c.body(null, 204);
  });
  app.post("/api/auth/logout", (c) => {
    const token = getCookie(c, SESSION);
    if (token) readers.endSession(token);
    deleteCookie(c, SESSION, { path: "/", secure });
    return c.body(null, 204);
  });

  /* Everything below needs a session. */

  app.use("/api/*", async (c, next) => {
    const reader = signedIn(c);
    if (!reader) return c.json({ error: "Sign in first." }, 401);
    c.set("reader", reader);
    await next();
  });

  app.use("/api/me/*", small);
  const me = (id: string): Me => {
    const { name, crosspoint: account } = readers.get(id)!;
    const passkeys = readers.passkeys(id).map(({ id, label, createdAt, lastUsedAt }) => ({ id, label, createdAt, lastUsedAt }));
    return { id, name, passkeys, syncUsername: account?.username ?? null, canSync: crosspoint !== null, dropKey: readers.dropKey(id) ?? null };
  };
  app.get("/api/me", (c) => {
    const token = getCookie(c, SESSION)!;
    readers.extendSession(token);
    startSession(c, token);
    return c.json(me(c.var.reader.id));
  });
  app.put("/api/me/name", async (c) => {
    const name = String((await body<{ name: string }>(c)).name ?? "").trim();
    if (!name || name.length > 40) return c.json({ error: "A name has 1 to 40 characters." }, 400);
    const taken = readers.named(name);
    if (taken && taken.id !== c.var.reader.id) return c.json({ error: "Someone else here has this name." }, 409);
    readers.rename(c.var.reader.id, name);
    return c.json(me(c.var.reader.id));
  });
  app.post("/api/me/passkeys/options", async (c) => c.json(await auth.passkeyOptions(c.var.reader)));
  app.post("/api/me/passkeys", async (c) => {
    await auth.addPasskey(c.var.reader, (await body<{ response: RegistrationResponseJSON }>(c)).response, deviceLabel(c));
    return c.json(me(c.var.reader.id));
  });
  app.delete("/api/me/passkeys/:id", (c) => {
    const { id } = c.var.reader;
    if (readers.passkeys(id).length < 2) return c.json({ error: "This is your only passkey. Add another one before you remove it." }, 409);
    readers.removePasskey(id, c.req.param("id"));
    return c.json(me(id));
  });
  app.put("/api/me/sync", async (c) => {
    if (!crosspoint) return c.json({ error: "This app has no CrossPoint Sync server." }, 409);
    const { username, password } = await body<{ username: string; password: string }>(c);
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) return c.json({ error: "Enter the username and the password." }, 400);
    // A header can't hold it, and no CrossPoint username has it.
    if (!/^[\x21-\x7e]+$/.test(username)) return c.json({ error: "This username can't be right." }, 400);
    try {
      await checkCrossPoint(crosspoint.url, { username, password });
    } catch (error) {
      if (error instanceof CrossPointLoginError) return c.json({ error: "CrossPoint Sync doesn't know this username and password." }, 400);
      throw error;
    }
    readers.connect(c.var.reader.id, { username, password });
    return c.json(me(c.var.reader.id));
  });
  app.get("/api/me/ereader", (c) => {
    const account = c.var.reader.crosspoint;
    if (!crosspoint || !account) return c.json({ error: "No e-reader is connected." }, 404);
    c.header("cache-control", "no-store");
    return c.json({ syncUrl: crosspoint.publicUrl, opdsUrl: `${crosspoint.publicUrl}/opds`, ...account } satisfies EReaderSetup);
  });

  app.post("/api/me/drop-key", (c) => {
    c.header("cache-control", "no-store");
    return c.json({ url: `${origin}/api/share`, key: readers.makeDropKey(c.var.reader.id) } satisfies ShortcutSetup);
  });
  app.delete("/api/me/drop-key", (c) => {
    readers.removeDropKey(c.var.reader.id);
    return c.json(me(c.var.reader.id));
  });

  app.post("/api/drops", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const files = [form.files ?? form.file].flat().filter((value): value is File => value instanceof File);
    if (files.length === 0) throw new IntakeError("Send one or more files in the multipart field `files`.", 400);
    const result = await dropAll(files);
    return c.json(result, result.jobs.length ? 202 : 415);
  });

  app.get("/api/jobs", (c) => c.json(jobs.list()));

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const unsubscribe = jobs.onChange((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
      stream.onAbort(unsubscribe);
      while (!stream.aborted && signedIn(c)) {
        await stream.writeSSE({ event: "ping", data: "" });
        await stream.sleep(25_000);
      }
    }),
  );

  app.post("/api/jobs/approve", async (c) => {
    const { ids } = await body<{ ids: string[] }>(c);
    return c.json(ids.map((id) => intake.approve(id)));
  });

  app.post("/api/jobs/:id/approve", async (c) => {
    const { direction } = await c.req.json<{ direction?: ReadingDirection }>().catch(() => ({}) as { direction?: ReadingDirection });
    return c.json(intake.approve(c.req.param("id"), direction === "ltr" || direction === "rtl" ? direction : undefined));
  });

  app.post("/api/jobs/:id/reject", (c) => c.json(intake.reject(c.req.param("id"))));
  app.post("/api/jobs/:id/retry", (c) => c.json(intake.retry(c.req.param("id"))));
  app.delete("/api/jobs/:id", (c) => {
    intake.dismiss(c.req.param("id"));
    return c.body(null, 204);
  });

  app.get("/api/jobs/:id/original", async (c) => sendFile((await intake.files(c.req.param("id"))).original));
  app.get("/api/jobs/:id/candidate", async (c) => sendFile((await intake.files(c.req.param("id"))).candidate));
  app.get("/api/jobs/:id/cover", async (c) => sendFile((await intake.files(c.req.param("id"))).cover));
  app.get("/api/jobs/:id/pages", async (c) => c.json({ count: (await intake.files(c.req.param("id"))).pages.length }));
  app.get("/api/jobs/:id/pages/:n", async (c) => {
    const { pages } = await intake.files(c.req.param("id"));
    return sendFile(pages[Number(c.req.param("n")) - 1]);
  });

  app.get("/api/books", async (c) => c.json(await catalogue.list(c.req.query("q"))));

  app.get("/api/books/:id", async (c) => {
    const id = bookId(c);
    const book = id && (await catalogue.book(id));
    return book ? c.json(book) : noSuchBook(c);
  });

  app.get("/api/books/:id/cover", async (c) => {
    const id = bookId(c);
    const cover = id && (await catalogue.cover(id, c.req.query("size") === "small" ? "small" : "full", conditions(c)));
    return cover ? relay(cover) : noSuchBook(c);
  });

  app.get("/api/books/:id/files/:format", async (c) => {
    const id = bookId(c);
    const format = c.req.param("format").toUpperCase();
    if (!/^[A-Z0-9_]{1,20}$/.test(format)) return c.json({ error: "No such format." }, 404);
    const file = id && (await catalogue.file(id, format, conditions(c)));
    return file ? relay(file) : c.json({ error: "The library has no such file." }, 404);
  });

  app.get("/api/reading", async (c) => c.json(await readingOf(c.var.reader, timezone(c))));
  app.get("/api/readers", async (c) => {
    const tz = timezone(c);
    return c.json(await progressOf(readers.list(), (reader) => readingOf(reader, tz)));
  });

  app.all("/api/*", (c) => c.json({ error: "No such endpoint." }, 404));

  // The service worker takes what is shared to the installed app (docs/adr/0015). It only gets here when there is none.
  app.post("/share", (c) => c.redirect("/#/import/lost", 303));

  app.use("/*", async (c, next) => {
    await next();
    c.header("content-security-policy", CONTENT_SECURITY_POLICY);
  });
  app.use("/*", serveStatic({ root: webDir }));
  app.get("*", serveStatic({ root: webDir, path: "index.html" }));
  return app;
}

/** Some iPhone apps share a book under its bare title. */
async function withExtension(file: File): Promise<File> {
  if (formatOf(file.name)) return file;
  const extension = sniffExtension(Buffer.from(await file.slice(0, 128).arrayBuffer()));
  return extension ? new File([file], `${file.name}${extension}`) : file;
}

async function body<T extends object>(c: Context): Promise<T> {
  const value: unknown = await c.req.json().catch(() => null);
  if (typeof value !== "object" || value === null) throw new BadRequest("Send a JSON object.");
  return value as T;
}

/** The browser's `Date#getTimezoneOffset()`, from `?tz=`. */
function timezone(c: Context): number {
  const tz = Number(c.req.query("tz") ?? 0);
  if (!Number.isInteger(tz) || Math.abs(tz) > 14 * 60) throw new BadRequest("`tz` is an offset in minutes, as Date#getTimezoneOffset() gives it.");
  return tz;
}

function deviceLabel(c: Context): string {
  const agent = c.req.header("user-agent") ?? "";
  return /iPhone|iPad|Android|Windows|Macintosh|CrOS|Linux/.exec(agent)?.[0].replace("Macintosh", "Mac").replace("CrOS", "Chromebook") ?? "Passkey";
}

/** The Library Book id in the path, or null when it cannot be one. */
function bookId(c: Context): number | null {
  const id = c.req.param("id") ?? "";
  return /^[1-9]\d{0,8}$/.test(id) ? Number(id) : null;
}

const noSuchBook = (c: Context) => c.json({ error: "This book isn't in the library." }, 404);

/** Request headers Calibre may act on: caching, and resuming a download. */
function conditions(c: Context): Record<string, string> {
  const names = ["if-none-match", "if-modified-since", "range", "if-range"];
  return Object.fromEntries(names.flatMap((name) => (c.req.header(name) ? [[name, c.req.header(name)!]] : [])));
}

/** Passes on a file from Calibre as it streams in. Headers are picked by name: Calibre's own include a login cookie. */
function relay(upstream: Response): Response {
  const headers = new Headers({ "cache-control": "private, no-cache", "x-content-type-options": "nosniff" });
  for (const name of ["content-type", "content-length", "content-range", "content-disposition", "accept-ranges", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function sendFile(path: string | undefined): Promise<Response> {
  if (!path) return Response.json({ error: "Not available." }, { status: 404 });
  const { size } = await stat(path);
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
    headers: {
      "content-type": CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
      "content-length": String(size),
      "cache-control": "no-store",
    },
  });
}

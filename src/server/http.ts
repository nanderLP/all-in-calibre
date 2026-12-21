import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Catalogue } from "./catalogue.ts";
import { ContentServerError } from "./contentServer.ts";
import { IntakeError, type Intake } from "./intake.ts";
import type { JobStore } from "./jobs.ts";
import type { ReadingDirection } from "./comic.ts";
import { CrossPointError, type ReadReading } from "./reading.ts";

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
].join("; ");

interface Parts {
  intake: Intake;
  jobs: JobStore;
  catalogue: Catalogue;
  /** Null when CrossPoint Sync isn't set up. */
  reading: ReadReading | null;
  webDir: string;
}

export function createApp({ intake, jobs, catalogue, reading, webDir }: Parts): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof IntakeError) return c.json({ error: error.message }, error.status);
    if (error instanceof ContentServerError || error instanceof CrossPointError) return c.json({ error: error.message }, 502);
    console.error(error);
    return c.json({ error: "Something went wrong." }, 500);
  });

  app.post("/api/drops", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const files = [body.files ?? body.file].flat().filter((value): value is File => value instanceof File);
    if (files.length === 0) throw new IntakeError("Send one or more files in the multipart field `files`.", 400);

    const accepted = [];
    const rejected = [];
    for (const file of files) {
      try {
        accepted.push(await intake.drop(file));
      } catch (error) {
        if (!(error instanceof IntakeError)) throw error;
        rejected.push({ fileName: file.name, error: error.message });
      }
    }
    return c.json({ jobs: accepted, rejected }, accepted.length ? 202 : 415);
  });

  app.get("/api/jobs", (c) => c.json(jobs.list()));

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const unsubscribe = jobs.onChange((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
      stream.onAbort(unsubscribe);
      while (!stream.aborted) {
        await stream.writeSSE({ event: "ping", data: "" });
        await stream.sleep(25_000);
      }
    }),
  );

  app.post("/api/jobs/approve", async (c) => {
    const { ids } = await c.req.json<{ ids: string[] }>();
    return c.json(ids.map((id) => intake.approve(id)));
  });

  app.post("/api/jobs/:id/approve", async (c) => {
    const body = await c.req.json<{ direction?: ReadingDirection }>().catch(() => ({}) as { direction?: ReadingDirection });
    const direction = body.direction === "ltr" || body.direction === "rtl" ? body.direction : undefined;
    return c.json(intake.approve(c.req.param("id"), direction));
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

  app.get("/api/reading", async (c) => {
    const tz = Number(c.req.query("tz") ?? 0);
    if (!Number.isInteger(tz) || Math.abs(tz) > 14 * 60) return c.json({ error: "`tz` is an offset in minutes, as Date#getTimezoneOffset() gives it." }, 400);
    return c.json(reading && (await reading(tz)));
  });

  app.all("/api/*", (c) => c.json({ error: "No such endpoint." }, 404));

  app.use("/*", async (c, next) => {
    await next();
    c.header("content-security-policy", CONTENT_SECURITY_POLICY);
  });
  app.use("/*", serveStatic({ root: webDir }));
  app.get("*", serveStatic({ root: webDir, path: "index.html" }));
  return app;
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

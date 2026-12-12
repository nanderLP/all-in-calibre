import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { serveStatic } from "@hono/node-server/serve-static";
import { IntakeError, type Intake } from "./intake.ts";
import type { JobStore } from "./jobs.ts";
import type { ReadingDirection } from "./comic.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".epub": "application/epub+zip",
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export function createApp(intake: Intake, jobs: JobStore, webDir: string): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof IntakeError) return c.json({ error: error.message }, error.status);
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

  app.use("/*", serveStatic({ root: webDir }));
  app.get("*", serveStatic({ root: webDir, path: "index.html" }));
  return app;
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

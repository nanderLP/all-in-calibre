import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { applyImportPlugins, convertToEpub, readMetadata, stampMetadata, type Metadata } from "./calibre.ts";
import { buildComicEpub, extractPages, guessDirection, packCbz, pageImages, type ReadingDirection } from "./comic.ts";
import { formatOf, inspect } from "./inspect.ts";
import type { Job, JobStore } from "./jobs.ts";
import type { Library, LibraryBook } from "./library.ts";

export class IntakeError extends Error {
  readonly status: 400 | 404 | 409 | 415;

  constructor(message: string, status: IntakeError["status"]) {
    super(message);
    this.status = status;
  }
}

export interface Intake {
  /** Accepts a dropped file and queues its Job. */
  drop(file: File): Promise<Job>;
  /** Adds the Candidate to the Library Book, optionally rebuilding a Comic in another Reading Direction first. */
  approve(id: string, direction?: ReadingDirection): Job;
  reject(id: string): Job;
  retry(id: string): Job;
  /** Forgets a finished Job. */
  dismiss(id: string): void;
  /** Re-queues work interrupted by a restart. */
  resume(): void;
  /** Files for the Review: the Original, the Candidate and (for Comics) the Original's page images. */
  files(id: string): Promise<{ original?: string; candidate?: string; cover?: string; pages: string[] }>;
}

interface Deps {
  jobs: JobStore;
  library: Library;
  dataDir: string;
  fetchMetadata: boolean;
  normaliseEpubs: boolean;
}

const FINISHED = new Set(["done", "rejected", "skipped", "failed"]);

export function createIntake({ jobs, library, dataDir, fetchMetadata, normaliseEpubs }: Deps): Intake {
  const jobDir = (id: string) => join(dataDir, "jobs", id);
  const paths = (id: string) => {
    const dir = jobDir(id);
    return {
      dir,
      // The Original keeps its dropped name: Calibre falls back to it for the title.
      original: join(dir, "original"),
      work: join(dir, "work"),
      pages: join(dir, "pages"),
      candidate: join(dir, "candidate.epub"),
    };
  };

  // One Job touches Calibre at a time: conversions are heavy and calibredb writes should not interleave.
  let queue = Promise.resolve();
  const enqueue = (id: string, task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => {
      jobs.update(id, { status: "failed", step: null, error: error instanceof Error ? error.message : String(error) });
    });
  };
  const step = (id: string, step: string) => jobs.update(id, { status: "processing", step, error: null });

  async function findOriginal(id: string): Promise<string> {
    const dir = paths(id).original;
    const [name] = existsSync(dir) ? await readdir(dir) : [];
    if (!name) throw new Error("The dropped file is gone; drop it again.");
    return join(dir, name);
  }

  async function process(id: string): Promise<void> {
    const { work, pages, candidate } = paths(id);
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    let original = await findOriginal(id);

    step(id, "Running import plugins");
    const unlocked = await applyImportPlugins(original, work);
    if (unlocked !== original) {
      const replacement = join(paths(id).original, `${stem(original)}${extname(unlocked)}`);
      await rm(original);
      await copyFile(unlocked, replacement);
      original = replacement;
    }

    step(id, "Inspecting");
    let format = formatOf(original)!;
    const inspection = await inspect(original, format);

    let declaredDirection: ReadingDirection | undefined;
    if (inspection.kind === "comic") {
      step(id, "Extracting pages");
      const extracted = await extractPages(original, format, pages);
      declaredDirection = extracted.declaredDirection;
      if (format !== "CBZ" && format !== "PDF") {
        const cbz = join(paths(id).original, `${stem(original)}.cbz`);
        await packCbz(pages, cbz);
        await rm(original);
        original = cbz;
        format = "CBZ";
      }
    }
    jobs.update(id, { format, kind: inspection.kind });

    step(id, fetchMetadata ? "Looking up metadata" : "Reading metadata");
    const metadata = await readMetadata(original, format, work, fetchMetadata, inspection.locked);
    await writeFile(join(work, "metadata.json"), JSON.stringify(metadata));
    const { title, authors, isbn } = metadata.identity;
    jobs.update(id, { title, authors });

    step(id, "Checking the library");
    const found = await library.findMatch({ title, authors, isbn: isbn ?? undefined });
    if (inspection.locked) return keepLocked(id, original, format, metadata, found);
    // A file that can be read doesn't go into a Locked Book: the two would be mixed up.
    const match = found?.locked ? null : found;
    if (match?.formats.includes("EPUB")) {
      jobs.update(id, { status: "skipped", step: null, bookId: match.id, error: "Already in the library as EPUB." });
      await rm(jobDir(id), { recursive: true, force: true });
      return;
    }

    step(id, "Adding the original to the library");
    let bookId: number;
    if (match) {
      bookId = match.id;
      if (!match.formats.includes(format)) await library.addFormat(bookId, original);
    } else {
      bookId = await library.addBook(original, metadata.opf, metadata.cover);
    }
    jobs.update(id, { bookId });

    if (format === "EPUB" && !normaliseEpubs) {
      jobs.update(id, { status: "done", step: null });
      await rm(jobDir(id), { recursive: true, force: true });
      return;
    }

    step(id, "Building the candidate EPUB");
    if (inspection.kind === "comic") {
      const direction = guessDirection(metadata.identity.language, metadata.identity.tags, declaredDirection);
      await buildComic(id, metadata, direction);
    } else if (inspection.fixedLayout) {
      // Already paginated by its publisher: reflowing would wreck it, so only the metadata changes.
      await copyFile(original, candidate);
      await stampMetadata(candidate, metadata);
    } else {
      await convertToEpub(original, candidate, metadata);
    }
    jobs.update(id, { status: "review", step: null });
  }

  /** Nothing can be made from a Locked Book, so its Original is all there is. */
  async function keepLocked(id: string, original: string, format: string, metadata: Metadata, match: LibraryBook | null): Promise<void> {
    if (match && (!match.locked || match.formats.includes(format))) {
      jobs.update(id, { status: "skipped", step: null, bookId: match.id, error: "Already in the library." });
    } else {
      step(id, "Adding the original to the library");
      if (match) await library.addFormat(match.id, original);
      const bookId = match?.id ?? (await library.addBook(original, metadata.opf, metadata.cover));
      jobs.update(id, { status: "done", step: null, bookId, error: "Locked by DRM: kept as it is." });
    }
    await rm(jobDir(id), { recursive: true, force: true });
  }

  async function buildComic(id: string, metadata: Metadata, direction: ReadingDirection): Promise<void> {
    const { pages, candidate } = paths(id);
    const { title, authors, language } = metadata.identity;
    await buildComicEpub(await pageImages(pages), candidate, { id, title, authors, language: language ?? "und", direction });
    await stampMetadata(candidate, { ...metadata, cover: undefined }); // page one is the cover
    jobs.update(id, { direction });
  }

  async function finishApproval(id: string, direction?: ReadingDirection): Promise<void> {
    const job = jobs.get(id)!;
    const { work, candidate } = paths(id);
    if (job.kind === "comic" && direction && direction !== job.direction) {
      jobs.update(id, { step: "Rebuilding in the other reading direction" });
      const metadata = JSON.parse(await readFile(join(work, "metadata.json"), "utf8")) as Metadata;
      await buildComic(id, metadata, direction);
    }
    jobs.update(id, { step: "Adding the EPUB to the library" });
    if (job.format === "EPUB") {
      const keep = join(work, "book.original_epub");
      await copyFile(await findOriginal(id), keep);
      await library.addFormat(job.bookId!, keep);
    }
    await library.addFormat(job.bookId!, candidate);
    jobs.update(id, { status: "done", step: null });
    await rm(jobDir(id), { recursive: true, force: true });
  }

  function require(id: string, ...statuses: Job["status"][]): Job {
    const job = jobs.get(id);
    if (!job) throw new IntakeError("No such job.", 404);
    if (!statuses.includes(job.status)) throw new IntakeError(`The job is ${job.status}.`, 409);
    return job;
  }

  return {
    async drop(file) {
      const format = formatOf(file.name);
      if (!format) throw new IntakeError(`${file.name} is not an ebook format Calibre can read.`, 415);
      const id = randomUUID();
      const dir = paths(id).original;
      await mkdir(dir, { recursive: true });
      const name = basename(file.name).replace(/\.kepub\.epub$/i, ".epub");
      const ext = extname(name);
      await pipeline(Readable.fromWeb(file.stream() as never), createWriteStream(join(dir, `${stem(name)}${ext.toLowerCase()}`)));
      const job = jobs.create(id, file.name);
      enqueue(id, () => process(id));
      return job;
    },

    approve(id, direction) {
      require(id, "review");
      const job = jobs.update(id, { status: "approving", step: "Waiting its turn" });
      enqueue(id, () => finishApproval(id, direction));
      return job;
    },

    reject(id) {
      require(id, "review");
      const job = jobs.update(id, { status: "rejected", step: null });
      void rm(jobDir(id), { recursive: true, force: true });
      return job;
    },

    retry(id) {
      require(id, "failed");
      const job = jobs.update(id, { status: "queued", step: null, error: null });
      enqueue(id, () => process(id));
      return job;
    },

    dismiss(id) {
      const job = jobs.get(id);
      if (!job) throw new IntakeError("No such job.", 404);
      if (!FINISHED.has(job.status)) throw new IntakeError(`The job is ${job.status}.`, 409);
      jobs.remove(id);
      void rm(jobDir(id), { recursive: true, force: true });
    },

    resume() {
      for (const job of jobs.list()) {
        if (job.status === "queued" || job.status === "processing") enqueue(job.id, () => process(job.id));
        if (job.status === "approving") enqueue(job.id, () => finishApproval(job.id));
      }
    },

    async files(id) {
      const { dir, candidate, pages, work } = paths(id);
      if (!existsSync(dir)) return { pages: [] };
      const cover = join(work, "cover.jpg");
      return {
        original: await findOriginal(id).catch(() => undefined),
        candidate: existsSync(candidate) ? candidate : undefined,
        cover: existsSync(cover) ? cover : undefined,
        pages: existsSync(pages) ? await pageImages(pages) : [],
      };
    },
  };
}

function stem(path: string): string {
  return basename(path, extname(path)).replace(/[^\p{L}\p{N} ._()&,'-]+/gu, "_") || "book";
}

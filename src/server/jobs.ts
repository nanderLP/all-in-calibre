import { DatabaseSync } from "node:sqlite";
import type { Kind } from "./inspect.ts";
import type { ReadingDirection } from "./comic.ts";

export type JobStatus =
  | "queued" // waiting its turn
  | "processing" // see `step`
  | "review" // Candidate waits for Approve or Reject
  | "approving" // Approve accepted, writing to the Library
  | "done"
  | "rejected"
  | "skipped" // the Library already had an EPUB of this work
  | "failed";

export interface Job {
  id: string;
  fileName: string;
  status: JobStatus;
  step: string | null;
  error: string | null;
  /** Format of the Original as kept (CBR/CB7 become CBZ). */
  format: string | null;
  kind: Kind | null;
  title: string | null;
  authors: string[];
  bookId: number | null;
  direction: ReadingDirection | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobStore {
  create(id: string, fileName: string): Job;
  update(id: string, patch: Partial<Omit<Job, "id" | "createdAt" | "updatedAt">>): Job;
  get(id: string): Job | undefined;
  list(): Job[];
  remove(id: string): void;
  onChange(listener: (job: Job | { id: string; removed: true }) => void): () => void;
}

const COLUMNS = ["fileName", "status", "step", "error", "format", "kind", "title", "authors", "bookId", "direction"] as const;

export function sqliteJobStore(path: string): JobStore {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, fileName TEXT NOT NULL, status TEXT NOT NULL, step TEXT, error TEXT,
    format TEXT, kind TEXT, title TEXT, authors TEXT NOT NULL DEFAULT '[]', bookId INTEGER, direction TEXT,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`);

  const listeners = new Set<Parameters<JobStore["onChange"]>[0]>();
  const emit = (event: Job | { id: string; removed: true }) => listeners.forEach((listener) => listener(event));
  const toJob = (row: Record<string, unknown>) => ({ ...row, authors: JSON.parse(row.authors as string) }) as Job;

  const store: JobStore = {
    create(id, fileName) {
      const now = new Date().toISOString();
      db.prepare("INSERT INTO jobs (id, fileName, status, createdAt, updatedAt) VALUES (?, ?, 'queued', ?, ?)").run(id, fileName, now, now);
      const job = store.get(id)!;
      emit(job);
      return job;
    },
    update(id, patch) {
      const keys = COLUMNS.filter((key) => key in patch);
      const values = keys.map((key) => (key === "authors" ? JSON.stringify(patch.authors) : (patch[key] ?? null)));
      db.prepare(`UPDATE jobs SET ${[...keys.map((k) => `${k} = ?`), "updatedAt = ?"].join(", ")} WHERE id = ?`).run(
        ...(values as (string | number | null)[]),
        new Date().toISOString(),
        id,
      );
      const job = store.get(id)!;
      emit(job);
      return job;
    },
    get(id) {
      const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
      return row ? toJob(row) : undefined;
    },
    list() {
      return db.prepare("SELECT * FROM jobs ORDER BY createdAt DESC").all().map(toJob);
    },
    remove(id) {
      db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
      emit({ id, removed: true });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

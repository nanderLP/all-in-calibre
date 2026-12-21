import type { Job } from "../server/jobs.ts";
import type { ReadingDirection } from "../server/comic.ts";
import type { BookDetails, CatalogueBook } from "../server/catalogue.ts";
import type { BookReading, Highlight, Reading, ReadingDay } from "../server/reading.ts";

export type { BookDetails, BookReading, CatalogueBook, Highlight, Job, Reading, ReadingDay, ReadingDirection };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `${response.status} ${response.statusText}`);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

const post = <T>(path: string, body?: unknown) =>
  call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });

export const api = {
  books: () => call<CatalogueBook[]>("/api/books"),
  book: (id: number) => call<BookDetails>(`/api/books/${id}`),
  /** Null when CrossPoint Sync isn't set up. */
  reading: () => call<Reading | null>(`/api/reading?tz=${new Date().getTimezoneOffset()}`),
  jobs: () => call<Job[]>("/api/jobs"),
  drop(files: File[]) {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return call<{ jobs: Job[]; rejected: { fileName: string; error: string }[] }>("/api/drops", { method: "POST", body: form }).catch(
      (error: Error) => ({ jobs: [], rejected: files.map((file) => ({ fileName: file.name, error: error.message })) }),
    );
  },
  approve: (id: string, direction?: ReadingDirection) => post<Job>(`/api/jobs/${id}/approve`, { direction }),
  approveAll: (ids: string[]) => post<Job[]>("/api/jobs/approve", { ids }),
  reject: (id: string) => post<Job>(`/api/jobs/${id}/reject`),
  retry: (id: string) => post<Job>(`/api/jobs/${id}/retry`),
  dismiss: (id: string) => call<void>(`/api/jobs/${id}`, { method: "DELETE" }),
  pageCount: (id: string) => call<{ count: number }>(`/api/jobs/${id}/pages`).then((r) => r.count),
  url: {
    original: (id: string) => `/api/jobs/${id}/original`,
    candidate: (id: string) => `/api/jobs/${id}/candidate`,
    cover: (id: string) => `/api/jobs/${id}/cover`,
    bookCover: (id: number) => `/api/books/${id}/cover?size=small`,
    bookFile: (id: number, format: string) => `/api/books/${id}/files/${format}`,
    page: (id: string, n: number) => `/api/jobs/${id}/pages/${n}`,
  },
};

/** The server says something at least every 25 seconds. */
const SILENCE_MS = 40_000;
const CONNECT_MS = 5000;

/** Live job list: the initial fetch, then every change the server streams. Tells when the server is lost, and when it is back. */
export function subscribe(
  onJobs: (update: (jobs: Map<string, Job>) => Map<string, Job>) => void,
  onConnection: (connected: boolean) => void,
): () => void {
  let source: EventSource | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const lost = () => {
    source?.close();
    clearTimeout(timer);
    if (closed) return;
    onConnection(false);
    timer = setTimeout(connect, 2000);
  };
  const expect = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(lost, ms);
  };
  const connect = () => {
    source = new EventSource("/api/events");
    expect(CONNECT_MS);
    source.onopen = () => {
      expect(SILENCE_MS);
      onConnection(true);
      void api.jobs().then((jobs) => onJobs(() => new Map(jobs.map((job) => [job.id, job]))), () => {});
    };
    source.addEventListener("ping", () => expect(SILENCE_MS));
    source.onmessage = (message) => {
      expect(SILENCE_MS);
      const event = JSON.parse(message.data as string) as Job | { id: string; removed: true };
      onJobs((jobs) => {
        const next = new Map(jobs);
        if ("removed" in event) next.delete(event.id);
        else next.set(event.id, event);
        return next;
      });
    };
    source.onerror = lost;
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    source?.close();
  };
}

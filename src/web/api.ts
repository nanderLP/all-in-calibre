import { startAuthentication, startRegistration, WebAuthnError } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { EReaderSetup, Me, ShortcutSetup } from "../server/http.ts";
import type { Job } from "../server/jobs.ts";
import type { ReadingDirection } from "../server/comic.ts";
import type { BookDetails, CatalogueBook } from "../server/catalogue.ts";
import type { BookReading, Highlight, Reading, ReadingDay } from "../server/reading.ts";
import type { ReaderProgress, SharedReading } from "../server/together.ts";

export type { BookDetails, BookReading, CatalogueBook, EReaderSetup, Highlight, Job, Me, ReaderProgress, Reading, ReadingDay, ReadingDirection, SharedReading, ShortcutSetup };

/** Sent to the window when the session is over, whichever request found out. */
export const SIGNED_OUT = "signed-out";
export class SignedOutError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string; rejected?: unknown } | null;
    // Drops none of which were taken: the answer says why, file by file.
    if (body?.rejected) return body as T;
    if (response.status === 401 && !path.startsWith("/api/auth/")) {
      dispatchEvent(new Event(SIGNED_OUT));
      throw new SignedOutError(body?.error);
    }
    throw new Error(body?.error ?? `${response.status} ${response.statusText}`);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

const send = <T>(method: "POST" | "PUT", path: string, body?: unknown) =>
  call<T>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const post = <T>(path: string, body?: unknown) => send<T>("POST", path, body);
const timezone = () => new Date().getTimezoneOffset();

/** Runs the browser's own passkey dialog, with errors a person can act on. */
async function ask<T>(dialog: () => Promise<T>): Promise<T> {
  try {
    return await dialog();
  } catch (error) {
    if (error instanceof WebAuthnError && error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") throw new Error("This device already has your passkey.");
    if (error instanceof Error && error.name === "NotAllowedError") throw new Error("No passkey was used. Try again when you're ready.");
    if (!("PublicKeyCredential" in window)) throw new Error("This browser can't use passkeys here. Open the page over HTTPS in a current browser.");
    throw error;
  }
}

export const api = {
  me: () => call<Me>("/api/me"),
  async signIn() {
    const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>("/api/auth/login/options");
    const response = await ask(() => startAuthentication({ optionsJSON }));
    await post<void>("/api/auth/login", { response });
  },
  signOut: () => post<void>("/api/auth/logout"),
  invite: (invite: string) => post<{ name: string; options: PublicKeyCredentialCreationOptionsJSON }>("/api/auth/invite/options", { invite }),
  async acceptInvite(invite: string) {
    const { options } = await api.invite(invite);
    const response = await ask(() => startRegistration({ optionsJSON: options }));
    await post<void>("/api/auth/invite", { invite, response });
  },
  async addPasskey() {
    const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>("/api/me/passkeys/options");
    const response = await ask(() => startRegistration({ optionsJSON }));
    return post<Me>("/api/me/passkeys", { response });
  },
  removePasskey: (id: string) => call<Me>(`/api/me/passkeys/${id}`, { method: "DELETE" }),
  rename: (name: string) => send<Me>("PUT", "/api/me/name", { name }),
  connectSync: (username: string, password: string) => send<Me>("PUT", "/api/me/sync", { username, password }),
  eReader: () => call<EReaderSetup>("/api/me/ereader"),
  /** Replaces the Drop Key there was. The key is never shown again. */
  makeDropKey: () => post<ShortcutSetup>("/api/me/drop-key"),
  removeDropKey: () => call<Me>("/api/me/drop-key", { method: "DELETE" }),
  /** How far everyone is. */
  readers: () => call<ReaderProgress[]>(`/api/readers?tz=${timezone()}`),
  books: () => call<CatalogueBook[]>("/api/books"),
  book: (id: number) => call<BookDetails>(`/api/books/${id}`),
  /** Null when no e-reader is connected. */
  reading: () => call<Reading | null>(`/api/reading?tz=${timezone()}`),
  jobs: () => call<Job[]>("/api/jobs"),
  /** Fails when the server didn't get to look at the files. */
  handIn(files: File[]) {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return call<{ jobs: Job[]; rejected: { fileName: string; error: string }[] }>("/api/drops", { method: "POST", body: form });
  },
  drop: (files: File[]) =>
    api.handIn(files).catch((error: Error) => ({ jobs: [], rejected: files.map((file) => ({ fileName: file.name, error: error.message })) })),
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
    // An event stream doesn't tell a lost server from a session that is over.
    void api.me().catch(() => {});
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

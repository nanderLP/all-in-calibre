import { createHash } from "node:crypto";
import type { Catalogue, CatalogueBook } from "./catalogue.ts";
import { ContentServerError } from "./contentServer.ts";
import { sameWork } from "./library.ts";
import type { CrossPointAccount } from "./readers.ts";

/** CrossPoint Sync could not be reached, refused the login or gave an answer the app cannot use. */
export class CrossPointError extends Error {}
export class CrossPointLoginError extends CrossPointError {}

/** A Reading Day of one book. `from` and `to` are the furthest position before and after, 0 to 1. */
export interface ReadingDay {
  day: string;
  /** An estimate by CrossPoint: progress times the length of the printed book. 0 when it doesn't know the length. */
  pages: number;
  from: number;
  to: number;
}

export interface Highlight {
  id: string;
  day: string;
  chapter: string | null;
  text: string;
  note: string | null;
}

/** What the e-reader knows about one book. Days are calendar days (YYYY-MM-DD) where the reader is. */
export interface BookReading {
  /** CrossPoint's key for the book: a hash of its file. */
  document: string;
  /** The Library Book this is, or null when the Library has none by this title and author. */
  bookId: number | null;
  title: string;
  authors: string[];
  progress: number;
  device: string | null;
  finished: boolean;
  startedOn: string;
  lastReadOn: string;
  /** Null as long as it isn't finished, or when the day isn't known. */
  finishedOn: string | null;
  days: ReadingDay[];
  highlights: Highlight[];
}

export interface Reading {
  /** Days read in a row, up to today or yesterday. */
  streak: number;
  longestStreak: number;
  finishedThisYear: number;
  /** Last read first. */
  books: BookReading[];
}

/** Everything read on the e-reader, matched to the Library. `tz` is the browser's `Date#getTimezoneOffset()`. */
export type ReadReading = (tz: number) => Promise<Reading>;

interface ProgressItem {
  document: string;
  title: string | null;
  author: string | null;
  filename: string | null;
  percentage: number | null;
  device: string | null;
  timestamp: number;
}

interface Activity {
  books: { document: string; started_at: number; last_at: number; percentage: number; finished_at: number | null; completed?: boolean }[];
  days: { day: string; books: { document: string; pages: number; from: number; to: number }[] }[];
}

interface Clipping {
  document: string;
  id: string;
  chapter: string | null;
  text: string;
  note: string | null;
  created_at: number;
}

const TIMEOUT_MS = 15_000;

type Get = <T>(path: string, query?: Record<string, string>) => Promise<T>;

function crossPoint(url: string, { username, password }: CrossPointAccount): Get {
  const prefix = `${url.replace(/\/+$/, "")}/api/v1`;
  const headers = { "x-auth-user": username, "x-auth-key": createHash("md5").update(password).digest("hex") };

  return async <T>(path: string, query: Record<string, string> = {}): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`${prefix}${path}?${new URLSearchParams(query)}`, { headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      console.error(`CrossPoint Sync: ${error instanceof Error ? (error.cause ?? error) : error}`);
      throw new CrossPointError("CrossPoint Sync can't be reached.");
    }
    if (response.status === 401) throw new CrossPointLoginError("CrossPoint Sync refused the login. Enter it again under Account.");
    if (!response.ok) throw new CrossPointError(`CrossPoint Sync answered with status ${response.status}.`);
    return (await response.json().catch(() => {
      throw new CrossPointError("CrossPoint Sync gave an answer that could not be read.");
    })) as T;
  };
}

/** Throws a CrossPointLoginError when the server doesn't take the login. */
export async function checkCrossPoint(url: string, account: CrossPointAccount): Promise<void> {
  await crossPoint(url, account)("/progress", { limit: "1" });
}

export function crossPointReading(url: string, account: CrossPointAccount, catalogue: Catalogue): ReadReading {
  const get = crossPoint(url, account);

  async function progress(): Promise<ProgressItem[]> {
    const items: ProgressItem[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: ProgressItem[]; next: string | null } = await get("/progress", {
        limit: "500",
        include_history: "1",
        ...(cursor && { cursor }),
      });
      items.push(...page.items);
      cursor = page.next;
    } while (cursor);
    return items;
  }

  // Reading is worth showing while Calibre is down; the books then just have no covers.
  const library = () =>
    catalogue.list().catch((error) => {
      if (error instanceof ContentServerError) return [];
      throw error;
    });

  return async (tz) => {
    const zone = { tz: String(tz) };
    const [items, activity, overview, clippings, books] = await Promise.all([
      progress(),
      get<Activity>("/stats/activity", zone),
      get<{ current_streak: number; longest_streak: number; finished_this_year: number }>("/stats/overview", { ...zone, days: "1" }),
      get<{ items: Clipping[] }>("/clippings"),
      library(),
    ]);
    const dayOf = (seconds: number) => new Date((seconds - tz * 60) * 1000).toISOString().slice(0, 10);

    const readings = items.map((item): BookReading => {
      const known = activity.books.find((book) => book.document === item.document);
      const match = books.find((book) => identities(item).some((identity) => sameWork(book, identity)));
      return {
        document: item.document,
        bookId: match?.id ?? null,
        ...naming(item, match),
        progress: item.percentage ?? known?.percentage ?? 0,
        device: item.device,
        finished: known ? (known.completed ?? known.finished_at !== null) : false,
        startedOn: dayOf(known?.started_at ?? item.timestamp),
        lastReadOn: dayOf(known?.last_at ?? item.timestamp),
        finishedOn: known?.finished_at ? dayOf(known.finished_at) : null,
        days: activity.days.flatMap(({ day, books }) =>
          books.filter((book) => book.document === item.document).map(({ pages, from, to }) => ({ day, pages, from, to })),
        ),
        highlights: clippings.items
          .filter((clip) => clip.document === item.document)
          .map(({ id, chapter, text, note, created_at }) => ({ id, day: dayOf(created_at), chapter: chapter || null, text, note: note || null }))
          .reverse(),
      };
    });

    return {
      streak: overview.current_streak,
      longestStreak: overview.longest_streak,
      finishedThisYear: overview.finished_this_year,
      books: mergeCopies(readings).sort((a, b) => b.lastReadOn.localeCompare(a.lastReadOn)),
    };
  };
}

/**
 * Who a synced book may be. CrossPoint has one author string, "A, B" as well as "Last, First", so both the
 * whole and its parts count. A book synced without metadata only has its file name, usually "Title - Author".
 */
function identities({ title, author, filename }: ProgressItem): { title: string; authors: string[] }[] {
  const people = (text: string) => [text, ...text.split(/\s*[,;&]\s*|\s+and\s+/)].filter(Boolean);
  const found = title && author ? [{ title, authors: people(author) }] : [];
  const stem = fileStem(filename);
  const cut = stem.lastIndexOf(" - ");
  if (cut > 0) {
    const [left, right] = [stem.slice(0, cut), stem.slice(cut + 3)];
    found.push({ title: left, authors: people(right) }, { title: right, authors: people(left) });
  }
  return found;
}

function naming(item: ProgressItem, match: CatalogueBook | undefined): { title: string; authors: string[] } {
  if (match) return { title: match.title, authors: match.authors };
  return { title: item.title || fileStem(item.filename) || "Untitled book", authors: item.author ? [item.author] : [] };
}

const fileStem = (filename: string | null) => (filename ?? "").replace(/^.*\//, "").replace(/\.[a-z0-9]{2,5}$/i, "");

/** A replaced file has a new hash, so one Library Book can be several documents. The one read last says where the reader is. */
function mergeCopies(readings: BookReading[]): BookReading[] {
  const merged: BookReading[] = [];
  for (const reading of readings) {
    const index = reading.bookId === null ? -1 : merged.findIndex((other) => other.bookId === reading.bookId);
    if (index < 0) {
      merged.push(reading);
      continue;
    }
    const other = merged[index]!;
    const [latest, earlier] = reading.lastReadOn > other.lastReadOn ? [reading, other] : [other, reading];
    const days = new Map(earlier.days.map((day) => [day.day, day]));
    for (const day of latest.days) {
      const same = days.get(day.day);
      days.set(day.day, same ? { ...day, pages: same.pages + day.pages, from: Math.min(same.from, day.from), to: Math.max(same.to, day.to) } : day);
    }
    merged[index] = {
      ...latest,
      startedOn: earlier.startedOn < latest.startedOn ? earlier.startedOn : latest.startedOn,
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      highlights: [...earlier.highlights, ...latest.highlights].sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
  return merged;
}

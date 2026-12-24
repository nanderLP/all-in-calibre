import type { Reader } from "./readers.ts";
import { CrossPointError, type BookReading, type Reading } from "./reading.ts";

/** What Readers see of each other: how far they are in which book, and how much they read. Never their Highlights. */
export interface SharedReading {
  streak: number;
  finishedThisYear: number;
  /** All pages read per Reading Day, oldest first. */
  days: { day: string; pages: number }[];
  /** Last read first. */
  books: Pick<BookReading, (typeof SHARED)[number]>[];
}

export interface ReaderProgress {
  id: string;
  name: string;
  /** Null without an e-reader, or when `error` says why it can't be shown. */
  reading: SharedReading | null;
  error: string | null;
}

/** Named one by one, so that whatever BookReading gains stays private until it is added here. */
const SHARED = ["bookId", "title", "authors", "progress", "finished", "startedOn", "lastReadOn", "finishedOn"] as const;

function share({ streak, finishedThisYear, books }: Reading): SharedReading {
  const pages = new Map<string, number>();
  for (const { day, pages: read } of books.flatMap((book) => book.days)) pages.set(day, (pages.get(day) ?? 0) + read);
  return {
    streak,
    finishedThisYear,
    days: [...pages].map(([day, pages]) => ({ day, pages })).sort((a, b) => a.day.localeCompare(b.day)),
    books: books.map((book) => Object.fromEntries(SHARED.map((key) => [key, book[key]])) as SharedReading["books"][number]),
  };
}

/** One Reader's trouble with CrossPoint Sync must not hide the others. */
export function progressOf(readers: Reader[], read: (reader: Reader) => Promise<Reading | null>): Promise<ReaderProgress[]> {
  return Promise.all(
    readers.map(async (reader) => {
      const { id, name } = reader;
      try {
        const reading = await read(reader);
        return { id, name, reading: reading && share(reading), error: null };
      } catch (error) {
        if (!(error instanceof CrossPointError)) throw error;
        return { id, name, reading: null, error: error.message };
      }
    }),
  );
}

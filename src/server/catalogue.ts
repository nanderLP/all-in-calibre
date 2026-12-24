import { ContentServerError, type ContentServer } from "./contentServer.ts";
import { LOCKED_TAG, type LibraryBook } from "./library.ts";

/** A Library Book as the Library view shows it. */
export interface CatalogueBook extends LibraryBook {
  series: { name: string; index: number } | null;
  tags: string[];
  /** When it was added to the Library, ISO 8601. */
  added: string;
}

export interface BookDetails extends CatalogueBook {
  /** Calibre's comments field: HTML from the book's publisher or an online lookup, so never trust it as markup. */
  description: string | null;
  files: { format: string; size: number }[];
}

/** Reading the Library, for browsing. Writes go through `Library`. */
export interface Catalogue {
  /** Library Books, newest first; with a query, those with every word in their title, authors, series or tags. */
  list(query?: string): Promise<CatalogueBook[]>;
  book(id: number): Promise<BookDetails | null>;
  /** A cover or file, still streaming; null when the Library has none. `headers` are passed to Calibre. */
  cover(id: number, size: "small" | "full", headers?: Record<string, string>): Promise<Response | null>;
  file(id: number, format: string, headers?: Record<string, string>): Promise<Response | null>;
}

interface CalibreBook {
  title: string;
  authors: string[];
  series: string | null;
  series_index: number | null;
  tags: string[];
  timestamp: string;
  comments: string | null;
  formats: string[];
  format_metadata: Record<string, { size: number }>;
}

const SEARCH_PAGE = 1000;
const BOOKS_PAGE = 100; // ids travel in the URL

export function contentServerCatalogue(server: ContentServer): Catalogue {
  const books = (ids: number[]) =>
    server.json<Record<string, CalibreBook | null>>("/ajax/books", { ids: ids.join(","), category_urls: "false" });

  async function searchIds(query: string): Promise<number[]> {
    const ids: number[] = [];
    for (;;) {
      const page = await server.json<{ total_num: number; book_ids: number[] }>("/ajax/search", {
        query,
        sort: "timestamp",
        sort_order: "desc",
        num: String(SEARCH_PAGE),
        offset: String(ids.length),
      });
      ids.push(...page.book_ids);
      if (page.book_ids.length === 0 || ids.length >= page.total_num) return ids;
    }
  }

  const stream = async (path: string, options: Parameters<ContentServer["get"]>[1]) => {
    const response = await server.get(path, options);
    if (response.ok || response.status === 304 || response.status === 416) return response;
    await response.body?.cancel();
    if (response.status === 404) return null;
    throw new ContentServerError(`Calibre answered with status ${response.status}.`);
  };

  return {
    async list(query = "") {
      const search = searchExpression(query);
      if (search === null) return [];
      const ids = await searchIds(search);
      const found: CatalogueBook[] = [];
      for (let start = 0; start < ids.length; start += BOOKS_PAGE) {
        const page = ids.slice(start, start + BOOKS_PAGE);
        const byId = await books(page);
        for (const id of page) {
          const book = byId[id];
          if (book) found.push(summary(id, book)); // else removed since the search
        }
      }
      return found;
    },

    async book(id) {
      const book = (await books([id]))[id];
      if (!book) return null;
      const files = book.formats.map((format) => ({ format: format.toUpperCase(), size: book.format_metadata[format]?.size ?? 0 }));
      return { ...summary(id, book), description: book.comments, files };
    },

    cover: (id, size, headers) =>
      size === "small" ? stream(`/get/thumb/${id}`, { query: { sz: "400x600" }, headers }) : stream(`/get/cover/${id}`, { headers }),
    file: (id, format, headers) => stream(`/get/${format}/${id}`, { headers }),
  };
}

function summary(id: number, book: CalibreBook): CatalogueBook {
  return {
    id,
    title: book.title,
    authors: book.authors,
    formats: book.formats.map((format) => format.toUpperCase()).sort(),
    locked: book.tags.includes(LOCKED_TAG),
    series: book.series ? { name: book.series, index: book.series_index ?? 1 } : null,
    tags: [...book.tags].sort((a, b) => a.localeCompare(b)),
    added: book.timestamp,
  };
}

/**
 * Turns what the reader typed into a Calibre search. Only letters and digits get through, each word quoted,
 * so no part of it can act as search syntax. Null when there is nothing to search for in what was typed.
 */
function searchExpression(query: string): string | null {
  if (!query.trim()) return "";
  const words = query.match(/[\p{L}\p{M}\p{N}]+/gu);
  if (!words) return null;
  return words.map((word) => `(${["title", "authors", "series", "tags"].map((field) => `${field}:"${word}"`).join(" or ")})`).join(" and ");
}

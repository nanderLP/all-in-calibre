import { run } from "./exec.ts";
import type { Config } from "./config.ts";

export interface LibraryBook {
  id: number;
  title: string;
  authors: string[];
  formats: string[];
  /** A Locked Book: only the shop's own apps and devices can open its files. */
  locked: boolean;
}

/** How the Library remembers a Locked Book. A tag, so Calibre and the OPDS catalogue show it too. */
export const LOCKED_TAG = "DRM";

export interface BookIdentity {
  title: string;
  authors: string[];
  isbn?: string;
}

/** The reader's Calibre library. Formats are named by file extension (e.g. `.original_epub` → ORIGINAL_EPUB). */
export interface Library {
  /**
   * The Library Book this identity refers to, judged by ISBN first, then title and authors.
   * One that can be read comes before a Locked Book of the same work.
   */
  findMatch(identity: BookIdentity): Promise<LibraryBook | null>;
  /** Creates a Library Book from a file, then applies the metadata (OPF) and cover. Returns its id. */
  addBook(file: string, opf: string, cover?: string): Promise<number>;
  /** Adds or replaces one format of a Library Book. */
  addFormat(bookId: number, file: string): Promise<void>;
}

export function calibredbLibrary(calibre: Config["calibre"]): Library {
  const connection = ["--with-library", calibre.url];
  if (calibre.username) connection.push("--username", calibre.username, "--password", calibre.password ?? "");
  const calibredb = (...args: string[]) => run("calibredb", [...connection, ...args], 5 * 60_000);

  async function search(query: string): Promise<LibraryBook[]> {
    const out = await calibredb("list", "--fields", "title,authors,formats,tags", "--for-machine", "--search", query);
    const rows = JSON.parse(out || "[]") as { id: number; title: string; authors: string; formats?: string[]; tags?: string[] }[];
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      authors: row.authors.split(" & ").map((a) => a.trim()),
      formats: (row.formats ?? []).map((path) => path.split(".").pop()!.toUpperCase()),
      locked: row.tags?.includes(LOCKED_TAG) ?? false,
    }));
  }

  return {
    async findMatch(identity) {
      const byIsbn = identity.isbn ? await search(`identifiers:"=isbn:${quote(identity.isbn)}"`) : [];
      const open = byIsbn.find((book) => !book.locked);
      if (open) return open;
      const byTitle = (await search(`title:"=${quote(identity.title)}"`)).filter((book) => sameWork(book, identity));
      return byTitle.find((book) => !book.locked) ?? byIsbn[0] ?? byTitle[0] ?? null;
    },

    async addBook(file, opf, cover) {
      const out = await calibredb("add", "--duplicates", ...(cover ? ["--cover", cover] : []), file);
      const id = Number(/Added book ids: (\d+)/.exec(out)?.[1]);
      if (!id) throw new Error(`calibredb add did not report a book id: ${out}`);
      await calibredb("set_metadata", String(id), opf);
      return id;
    },

    async addFormat(bookId, file) {
      await calibredb("add_format", String(bookId), file);
    },
  };
}

/** Same title and at least one author in common, ignoring case, punctuation and name order. */
export function sameWork(a: BookIdentity, b: BookIdentity): boolean {
  if (normalise(a.title) !== normalise(b.title)) return false;
  const authors = new Set(a.authors.map(authorKey));
  return b.authors.some((author) => authors.has(authorKey(author)));
}

function normalise(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** "Herbert, Frank" and "Frank Herbert" share a key. */
function authorKey(author: string): string {
  return normalise(author).split(" ").sort().join(" ");
}

function quote(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

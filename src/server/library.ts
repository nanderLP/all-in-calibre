import { run } from "./exec.ts";
import type { Config } from "./config.ts";

export interface LibraryBook {
  id: number;
  title: string;
  authors: string[];
  formats: string[];
}

export interface BookIdentity {
  title: string;
  authors: string[];
  isbn?: string;
}

/** The reader's Calibre library. Formats are named by file extension (e.g. `.original_epub` → ORIGINAL_EPUB). */
export interface Library {
  /** The Library Book this identity refers to, judged by ISBN first, then title and authors. */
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
    const out = await calibredb("list", "--fields", "title,authors,formats", "--for-machine", "--search", query);
    const rows = JSON.parse(out || "[]") as { id: number; title: string; authors: string; formats?: string[] }[];
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      authors: row.authors.split(" & ").map((a) => a.trim()),
      formats: (row.formats ?? []).map((path) => path.split(".").pop()!.toUpperCase()),
    }));
  }

  return {
    async findMatch(identity) {
      if (identity.isbn) {
        const [byIsbn] = await search(`identifiers:"=isbn:${quote(identity.isbn)}"`);
        if (byIsbn) return byIsbn;
      }
      const candidates = await search(`title:"=${quote(identity.title)}"`);
      return candidates.find((book) => sameWork(book, identity)) ?? null;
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

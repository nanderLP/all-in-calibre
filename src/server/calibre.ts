import { existsSync } from "node:fs";
import { copyFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { run, ToolError } from "./exec.ts";
import { LOCKED_TAG } from "./library.ts";

/** The Calibre command-line tools, used on local files. */

const helper = fileURLToPath(new URL("./calibre_helper.py", import.meta.url));

export interface Identity {
  title: string;
  authors: string[];
  isbn: string | null;
  language: string | null;
  tags: string[];
}

export interface Metadata {
  identity: Identity;
  opf: string;
  cover?: string;
}

async function python<T>(...args: string[]): Promise<T> {
  const out = await run("calibre-debug", ["-e", helper, ...args]);
  const json = out.trim().split("\n").reverse().find((line) => line.startsWith("{"));
  if (!json) throw new ToolError("calibre-debug", out);
  return JSON.parse(json) as T;
}

/** Runs the reader's installed Calibre file type plugins on a file; returns the file, or a new one in `workDir`. */
export async function applyImportPlugins(file: string, workDir: string): Promise<string> {
  return (await python<{ path: string }>("plugins", file, workDir)).path;
}

/**
 * The book's metadata: its own, with gaps filled from an online lookup when `lookup` is set.
 * The file's own title, authors and cover win over the lookup's. A Locked Book gets the tag that says so.
 */
export async function readMetadata(file: string, format: string, workDir: string, lookup: boolean, locked: boolean): Promise<Metadata> {
  const opf = join(workDir, "metadata.opf");
  const ownCover = join(workDir, "cover.jpg");
  const read = await python<Identity & { hasCover: boolean }>("read", file, format.toLowerCase(), opf, ownCover, ...(locked ? [LOCKED_TAG] : []));
  let identity: Identity = read;
  let cover = read.hasCover ? ownCover : undefined;

  if (lookup) {
    const fetched = await fetchMetadata(identity, workDir);
    if (fetched) {
      identity = await python<Identity>("merge", opf, fetched.opf, opf);
      if (!cover && fetched.cover) {
        await copyFile(fetched.cover, ownCover);
        cover = ownCover;
      }
    }
  }
  return { identity: pick(identity), opf, cover };
}

async function fetchMetadata(identity: Identity, workDir: string): Promise<{ opf: string; cover?: string } | null> {
  // A title alone (often just the file name) matches the wrong book too easily: require an ISBN, or title and author.
  const known = (value: string | undefined) => !!value && value !== "Unknown";
  const hasTitleAndAuthor = known(identity.title) && known(identity.authors[0]);
  if (!identity.isbn && !hasTitleAndAuthor) return null;

  const args = ["--opf", "--timeout", "45"];
  if (identity.isbn) args.push("--isbn", identity.isbn);
  if (hasTitleAndAuthor) args.push("--title", identity.title, "--authors", identity.authors.join(" & "));

  const opf = join(workDir, "fetched.opf");
  const cover = join(workDir, "fetched-cover.jpg");
  try {
    const out = await run("fetch-ebook-metadata", [...args, "--cover", cover], 3 * 60_000);
    const start = out.indexOf("<?xml");
    if (start < 0) return null;
    await writeFile(opf, out.slice(start));
    return { opf, cover: existsSync(cover) ? cover : undefined };
  } catch {
    return null; // A failed lookup is not a failed Drop: the file's own metadata stands.
  }
}

function pick({ title, authors, isbn, language, tags }: Identity): Identity {
  return { title, authors, isbn, language, tags };
}

/** Normalisation of a Text Book: a full-quality EPUB 3 with the given metadata and cover. */
export async function convertToEpub(input: string, output: string, metadata: Metadata): Promise<void> {
  await run("ebook-convert", [
    input,
    output,
    "--epub-version", "3",
    "--output-profile", "default",
    "--read-metadata-from-opf", metadata.opf,
    ...(metadata.cover ? ["--cover", metadata.cover] : []),
    "--preserve-cover-aspect-ratio",
    "--pretty-print",
  ]);
}

/** Writes metadata (and cover) into an existing book file in place. */
export async function stampMetadata(file: string, metadata: Metadata): Promise<void> {
  await run("ebook-meta", [file, "--from-opf", metadata.opf, ...(metadata.cover ? ["--cover", metadata.cover] : [])]);
}

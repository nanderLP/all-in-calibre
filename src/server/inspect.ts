import { open, readFile } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { run } from "./exec.ts";

export type Kind = "text" | "comic";

export interface Inspection {
  /** Calibre's name for the format, upper case (EPUB, MOBI, CBZ…). */
  format: string;
  kind: Kind;
  locked: boolean;
  /** For EPUBs that are already fixed-layout: their pages must not be reflowed. */
  fixedLayout: boolean;
}

const TEXT_FORMATS = new Set([
  "AZW", "AZW3", "AZW4", "CHM", "DJVU", "DOCX", "EPUB", "FB2", "FBZ", "HTML", "HTMLZ", "KEPUB", "KFX", "KFX-ZIP", "LIT", "LRF",
  "MOBI", "ODT", "PDB", "PDF", "PML", "PRC", "RB", "RTF", "SNB", "TCR", "TXT", "TXTZ",
]);
const COMIC_FORMATS = new Set(["CBZ", "CBR", "CB7", "CBC"]);
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

export function formatOf(fileName: string): string | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".kepub.epub")) return "EPUB";
  const format = extname(lower).slice(1).toUpperCase();
  if (TEXT_FORMATS.has(format) || COMIC_FORMATS.has(format)) return format === "KEPUB" ? "EPUB" : format;
  return null;
}

/** The extension of the common formats, judged by a file's first 128 bytes. */
export function sniffExtension(start: Buffer): string | null {
  const text = start.toString("latin1");
  if (text.startsWith("%PDF-")) return ".pdf";
  if (text.startsWith("PK") && text.includes("application/epub+zip")) return ".epub";
  // Calibre reads AZW3 under this name too.
  if (text.slice(60, 68) === "BOOKMOBI") return ".mobi";
  return null;
}

export async function inspect(file: string, format: string): Promise<Inspection> {
  const result: Inspection = { format, kind: COMIC_FORMATS.has(format) ? "comic" : "text", locked: false, fixedLayout: false };

  if (format === "EPUB") {
    const entries = unzipSync(await readFile(file), {
      filter: (entry) => /^META-INF\/(encryption|rights)\.xml$/.test(entry.name) || entry.name.endsWith(".opf"),
    });
    result.locked = "META-INF/rights.xml" in entries || encryptsContent(entries["META-INF/encryption.xml"]);
    result.fixedLayout = Object.entries(entries).some(
      ([name, data]) => name.endsWith(".opf") && /rendition:layout["']?[^>]*>\s*pre-paginated/.test(strFromU8(data)),
    );
  } else if (["MOBI", "AZW", "AZW3", "PRC", "PDB"].includes(format)) {
    result.locked = await mobiIsEncrypted(file);
  } else if (format === "KFX" || format === "KFX-ZIP") {
    result.locked = await kfxIsEncrypted(file);
  } else if (format === "PDF") {
    const pdf = await inspectPdf(file);
    result.locked = pdf.locked;
    if (pdf.imageOnly) result.kind = "comic";
  }
  return result;
}

function encryptsContent(encryptionXml: Uint8Array | undefined): boolean {
  if (!encryptionXml) return false;
  const algorithms = [...strFromU8(encryptionXml).matchAll(/Algorithm=["']([^"']+)["']/g)].map((m) => m[1]!);
  return algorithms.some((algorithm) => !FONT_OBFUSCATION.has(algorithm));
}

/** Reads the encryption field of the MOBI header in the first PDB record. */
async function mobiIsEncrypted(file: string): Promise<boolean> {
  const handle = await open(file);
  try {
    const header = Buffer.alloc(82);
    await handle.read(header, 0, 82, 0);
    const record0 = header.readUInt32BE(78);
    const encryption = Buffer.alloc(2);
    await handle.read(encryption, 0, 2, record0 + 12);
    return encryption.readUInt16BE(0) !== 0;
  } finally {
    await handle.close();
  }
}

/** A locked KFX file, or one inside a KFX-ZIP, starts with its own signature. */
async function kfxIsEncrypted(file: string): Promise<boolean> {
  const data = await readFile(file);
  if (data.toString("latin1", 0, 2) !== "PK") return isDrmIon(data);
  return Object.values(unzipSync(data)).some(isDrmIon);
}

const DRMION = Buffer.from("\xeaDRMION\xee", "latin1");
const isDrmIon = (data: Uint8Array): boolean => DRMION.equals(data.subarray(0, DRMION.length));

async function inspectPdf(file: string): Promise<{ locked: boolean; imageOnly: boolean }> {
  try {
    const info = await run("pdfinfo", [file]);
    if (/^Encrypted:\s+yes/m.test(info)) await run("pdftotext", ["-l", "1", file, "-"]);
  } catch (error) {
    return { locked: /password|security handler|encrypt/i.test(String(error)), imageOnly: false };
  }
  const fonts = (await run("pdffonts", [file])).trim().split("\n").slice(2);
  if (fonts.length > 0) return { locked: false, imageOnly: false };
  const images = (await run("pdfimages", ["-list", file])).trim().split("\n").slice(2);
  return { locked: false, imageOnly: images.length > 0 };
}

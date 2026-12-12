import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { zipSync, type Zippable } from "fflate";
import { run } from "./exec.ts";

export type ReadingDirection = "ltr" | "rtl";

const IMAGE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface ComicPages {
  /** Page images in reading order, untouched. */
  pages: string[];
  /** What the archive's ComicInfo.xml says about Reading Direction, if anything. */
  declaredDirection?: ReadingDirection;
}

/** Extracts a Comic's page images, byte for byte, into `dir`. */
export async function extractPages(original: string, format: string, dir: string): Promise<ComicPages> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  if (format === "PDF") {
    const perPage = await imagesPerPage(original);
    // One image per page: lift the embedded images out (JPEGs as-is, the rest as lossless PNG).
    // Anything else (overlays, strips): render whole pages losslessly instead.
    if (perPage.every((count) => count === 1)) await run("pdfimages", ["-j", "-png", original, join(dir, "p")]);
    else await run("pdftoppm", ["-r", "300", "-png", original, join(dir, "p")]);
    return { pages: await pageImages(dir) };
  }

  await run("bsdtar", ["-xf", original, "-C", dir]);
  const comicInfo = await findFile(dir, "comicinfo.xml");
  const declaredDirection = comicInfo ? directionFromComicInfo(await readFile(comicInfo, "utf8")) : undefined;
  return { pages: await pageImages(dir), declaredDirection };
}

/** Packs an extracted archive directory into a CBZ (stored, not recompressed). */
export async function packCbz(dir: string, output: string): Promise<void> {
  const files: Zippable = {};
  for (const file of await walk(dir)) files[relative(dir, file)] = [await readFile(file), { level: 0 }];
  await writeFile(output, zipSync(files));
}

export interface ComicEpubInfo {
  id: string;
  title: string;
  authors: string[];
  language: string;
  direction: ReadingDirection;
}

/** A fixed-layout EPUB 3 with one page per image; the images are embedded untouched. */
export async function buildComicEpub(pages: string[], output: string, info: ComicEpubInfo): Promise<void> {
  const images = await Promise.all(
    pages.map(async (page, i) => {
      const data = await readFile(page);
      const ext = extname(page).toLowerCase();
      const name = `p${String(i + 1).padStart(4, "0")}`;
      return { name, file: `images/${name}${ext}`, type: IMAGE_TYPES[ext]!, data, size: imageSize(data) };
    }),
  );
  if (images.length === 0) throw new Error("The comic contains no page images.");
  const { width, height } = images[0]!.size;

  const files: Zippable = {
    mimetype: [new TextEncoder().encode("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": text(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    "OEBPS/content.opf": text(opf(images, info, width, height)),
    "OEBPS/nav.xhtml": text(nav(info)),
    "OEBPS/toc.ncx": text(ncx(info)),
  };
  for (const image of images) {
    files[`OEBPS/${image.file}`] = [image.data, { level: 0 }];
    files[`OEBPS/${image.name}.xhtml`] = text(page(image.file, image.size, info));
  }
  await writeFile(output, zipSync(files, { level: 6 }));
}

/** Manga, or anything in Japanese, reads right to left unless the archive says otherwise. */
export function guessDirection(language: string | null, tags: string[], declared?: ReadingDirection): ReadingDirection {
  if (declared) return declared;
  if (language && /^(ja|jpn)/i.test(language)) return "rtl";
  return tags.some((tag) => /manga/i.test(tag)) ? "rtl" : "ltr";
}

function directionFromComicInfo(xml: string): ReadingDirection | undefined {
  const manga = /<Manga>\s*([^<]+?)\s*<\/Manga>/i.exec(xml)?.[1];
  if (manga === "YesAndRightToLeft") return "rtl";
  if (manga === "No") return "ltr";
  return undefined;
}

async function imagesPerPage(pdf: string): Promise<number[]> {
  const rows = (await run("pdfimages", ["-list", pdf])).trim().split("\n").slice(2);
  const counts = new Map<number, number>();
  for (const row of rows) {
    const [pageNumber, , type] = row.trim().split(/\s+/);
    if (type !== "image") continue; // masks and soft-masks are not pages
    counts.set(Number(pageNumber), (counts.get(Number(pageNumber)) ?? 0) + 1);
  }
  const pageCount = Number(/^Pages:\s+(\d+)/m.exec(await run("pdfinfo", [pdf]))?.[1] ?? 0);
  return Array.from({ length: pageCount }, (_, i) => counts.get(i + 1) ?? 0);
}

/** The page images in an extracted Comic, in reading order. */
export async function pageImages(dir: string): Promise<string[]> {
  const files = (await walk(dir)).filter((file) => !file.includes("__MACOSX") && !basename(file).startsWith("."));
  const unsupported = files.find((file) => /\.(bmp|tiff?|avif|jxl|jp2|heic)$/i.test(file));
  if (unsupported) throw new Error(`Page ${basename(unsupported)} is in a format EPUB cannot embed without re-encoding.`);
  return files
    .filter((file) => extname(file).toLowerCase() in IMAGE_TYPES)
    .sort((a, b) => relative(dir, a).localeCompare(relative(dir, b), undefined, { numeric: true, sensitivity: "base" }));
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function findFile(dir: string, lowerName: string): Promise<string | undefined> {
  return (await walk(dir)).find((file) => basename(file).toLowerCase() === lowerName);
}

function text(content: string): Uint8Array {
  return new TextEncoder().encode(content);
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

type Image = { name: string; file: string; type: string; size: Size };

function opf(images: Image[], info: ComicEpubInfo, width: number, height: number): string {
  const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" prefix="rendition: http://www.idpf.org/vocab/rendition/#">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:${info.id}</dc:identifier>
    <dc:title>${escape(info.title)}</dc:title>
${info.authors.map((author) => `    <dc:creator>${escape(author)}</dc:creator>`).join("\n")}
    <dc:language>${escape(info.language)}</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:spread">none</meta>
    <meta name="original-resolution" content="${width}x${height}"/>
    <meta name="cover" content="${images[0]!.name}-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
${images
  .map(
    (image, i) =>
      `    <item id="${image.name}-img" href="${image.file}" media-type="${image.type}"${i === 0 ? ' properties="cover-image"' : ""}/>\n` +
      `    <item id="${image.name}" href="${image.name}.xhtml" media-type="application/xhtml+xml"/>`,
  )
  .join("\n")}
  </manifest>
  <spine toc="ncx" page-progression-direction="${info.direction}">
${images.map((image) => `    <itemref idref="${image.name}"/>`).join("\n")}
  </spine>
</package>`;
}

function page(file: string, { width, height }: Size, info: ComicEpubInfo): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escape(info.language)}">
<head>
  <title>${escape(info.title)}</title>
  <meta name="viewport" content="width=${width}, height=${height}"/>
  <style>html,body{margin:0;padding:0;width:${width}px;height:${height}px}img{display:block;width:100%;height:100%}</style>
</head>
<body><img src="${file}" alt=""/></body>
</html>`;
}

function nav(info: ComicEpubInfo): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${escape(info.title)}</title></head>
<body><nav epub:type="toc"><ol><li><a href="p0001.xhtml">${escape(info.title)}</a></li></ol></nav></body>
</html>`;
}

function ncx(info: ComicEpubInfo): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:${info.id}"/></head>
  <docTitle><text>${escape(info.title)}</text></docTitle>
  <navMap><navPoint id="start" playOrder="1"><navLabel><text>${escape(info.title)}</text></navLabel><content src="p0001.xhtml"/></navPoint></navMap>
</ncx>`;
}

interface Size {
  width: number;
  height: number;
}

/** Pixel size read from a JPEG, PNG, GIF or WebP header. */
export function imageSize(data: Uint8Array): Size {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === 0x89 && data[1] === 0x50) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (data[0] === 0x47 && data[1] === 0x49) return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (data[0] === 0x52 && data[8] === 0x57) {
    const chunk = String.fromCharCode(...data.subarray(12, 16));
    if (chunk === "VP8X") return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(27, true) & 0xffffff) };
    if (chunk === "VP8L") {
      const bits = view.getUint32(21, true);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset < data.length) {
      if (data[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = data[offset + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      offset += 2 + view.getUint16(offset + 2);
    }
  }
  throw new Error("Unrecognised page image format.");
}

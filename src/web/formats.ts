/** The formats the browser can show, best first. */
const READABLE = ["EPUB", "AZW3", "MOBI", "AZW", "PRC"] as const;
export type ReadableFormat = (typeof READABLE)[number];
export const readableFormat = (formats: (string | null)[]): ReadableFormat | undefined => READABLE.find((format) => formats.includes(format));
/** What the browser can show of a Library Book: nothing of a Locked Book. */
export const readableIn = (book: { formats: string[]; locked: boolean }) => (book.locked ? undefined : readableFormat(book.formats));

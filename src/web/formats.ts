/** The formats the browser can show, best first. */
const READABLE = ["EPUB", "AZW3", "MOBI", "AZW", "PRC"] as const;
export type ReadableFormat = (typeof READABLE)[number];
export const readableFormat = (formats: (string | null)[]): ReadableFormat | undefined => READABLE.find((format) => formats.includes(format));

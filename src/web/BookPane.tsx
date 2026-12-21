import { forwardRef, lazy, Suspense } from "react";
import { EpubPane } from "./EpubPane.tsx";
import type { ReadableFormat } from "./formats.ts";
const KindlePane = lazy(() => import("./KindlePane.tsx").then((module) => ({ default: module.KindlePane })));

/** What the app around a book can do with it, whichever format it is in. */
export interface BookPaneHandle {
  next(): void;
  prev(): void;
  /** Jumps to a fraction (0 to 1) of the book. */
  seek(fraction: number): void;
}

export interface BookPaneProps {
  url: string;
  /** Where to open the book: a position `onProgress` gave earlier for the same file format. */
  start?: string;
  /** Text size in percent of the book's own. */
  textSize?: number;
  /** Called on every page turn, once the length of the book is known. */
  onProgress?: (fraction: number, position: string) => void;
  /** Arrow keys and swipes inside the book, which the page around it can't see. */
  onTurn?: (towards: "left" | "right") => void;
  /** Tells which way the book's pages turn, once it is open. */
  onDirection?: (direction: "ltr" | "rtl") => void;
}

/** Shows a text book the way a reader would, one page at a time. */
export const BookPane = forwardRef<BookPaneHandle, BookPaneProps & { format: ReadableFormat }>(function BookPane({ format, ...props }, ref) {
  return format === "EPUB" ? (
    <EpubPane ref={ref} {...props} />
  ) : (
    <Suspense>
      <KindlePane ref={ref} {...props} />
    </Suspense>
  );
});

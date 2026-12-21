import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import ePub, { type Book, type Rendition } from "epubjs";

export interface EpubPaneHandle {
  next(): void;
  prev(): void;
  /** Jumps to a fraction (0 to 1) of the book. */
  seek(fraction: number): void;
}

interface Props {
  url: string;
  /** For fixed-layout books: show this page (1-based spine position). */
  page?: number;
  direction?: "ltr" | "rtl";
  /** Where to open the book: a position `onProgress` gave earlier. */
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

const SWIPE_PX = 40;

interface Location {
  start: { percentage: number; index: number; cfi: string };
}

const isFixedLayout = (book: Book) => book.packaging?.metadata.layout === "pre-paginated";
const spineLength = (book: Book) => (book.spine as unknown as { length: number }).length;

/** Renders an EPUB the way a reader would, paginated. */
export const EpubPane = forwardRef<EpubPaneHandle, Props>(function EpubPane({ url, page, direction, start, textSize, onProgress, onTurn, onDirection }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const rendition = useRef<Rendition | null>(null);
  const book = useRef<Book | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const progress = useRef(onProgress);
  progress.current = onProgress;
  const turn = useRef(onTurn);
  turn.current = onTurn;
  // epub.js answers with positions in a half-measured book while it is still measuring.
  const measured = useRef(false);
  const size = useRef(textSize);
  size.current = textSize;

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    measured.current = false;
    void (async () => {
      try {
        const data = await (await fetch(url)).arrayBuffer();
        if (cancelled || !host.current) return;
        const opened = ePub(data);
        book.current = opened;
        const view = opened.renderTo(host.current, { width: "100%", height: "100%", spread: "none", flow: "paginated" });
        rendition.current = view;
        await opened.ready;
        if (cancelled) return;
        const fixed = isFixedLayout(opened);
        onDirection?.((opened.packaging.metadata as { direction?: string }).direction === "rtl" ? "rtl" : "ltr");
        view.on("relocated", ({ start }: Location) => {
          if (fixed) progress.current?.(start.index / Math.max(1, spineLength(opened) - 1), start.cfi);
          else if (measured.current) progress.current?.(start.percentage, start.cfi);
        });
        view.on("keydown", ({ key }: KeyboardEvent) => {
          if (key === "ArrowLeft" || key === "ArrowRight") turn.current?.(key === "ArrowLeft" ? "left" : "right");
        });
        let touch: Touch | undefined;
        view.on("touchstart", (event: TouchEvent) => (touch = event.touches.length === 1 ? event.touches[0] : undefined));
        view.on("touchend", (event: TouchEvent) => {
          const end = event.changedTouches[0];
          if (!touch || !end) return;
          const [x, y] = [end.screenX - touch.screenX, end.screenY - touch.screenY];
          if (Math.abs(x) > SWIPE_PX && Math.abs(x) > 2 * Math.abs(y)) turn.current?.(x > 0 ? "left" : "right");
        });
        if (size.current) view.themes.fontSize(`${size.current}%`);
        await view.display(page ? opened.spine.get(page - 1)?.href : start);
        if (cancelled) return;
        setState("ready");
        if (!page && !fixed) {
          await opened.locations.generate(1200);
          if (cancelled) return;
          measured.current = true;
          view.reportLocation();
        }
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
      rendition.current?.destroy();
      book.current?.destroy();
      rendition.current = null;
      book.current = null;
    };
    // The book is reopened only when its file (or reading direction) changes; `page` is followed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, direction]);

  useEffect(() => {
    if (state !== "ready" || !page || !book.current) return;
    const href = book.current.spine.get(page - 1)?.href;
    if (href) void rendition.current?.display(href);
  }, [page, state]);

  useEffect(() => {
    if (state === "ready" && textSize) rendition.current?.themes.fontSize(`${textSize}%`);
  }, [textSize, state]);

  useImperativeHandle(ref, () => ({
    next: () => void rendition.current?.next(),
    prev: () => void rendition.current?.prev(),
    seek(fraction) {
      const opened = book.current;
      if (opened && isFixedLayout(opened)) {
        const href = opened.spine.get(Math.round(fraction * (spineLength(opened) - 1)))?.href;
        if (href) void rendition.current?.display(href);
        return;
      }
      if (opened && measured.current) void rendition.current?.display(opened.locations.cfiFromPercentage(fraction));
    },
  }));

  return (
    <div className="epub">
      <div ref={host} className="epub__host" />
      {state === "loading" && <p className="epub__state">Opening the EPUB</p>}
      {state === "error" && <p className="epub__state">This EPUB could not be opened in the browser.</p>}
    </div>
  );
});

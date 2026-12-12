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
  onProgress?: (fraction: number) => void;
}

/** Renders an EPUB the way a reader would, paginated. */
export const EpubPane = forwardRef<EpubPaneHandle, Props>(function EpubPane({ url, page, direction, onProgress }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const rendition = useRef<Rendition | null>(null);
  const book = useRef<Book | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const progress = useRef(onProgress);
  progress.current = onProgress;

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    void (async () => {
      try {
        const data = await (await fetch(url)).arrayBuffer();
        if (cancelled || !host.current) return;
        const opened = ePub(data);
        book.current = opened;
        const view = opened.renderTo(host.current, { width: "100%", height: "100%", spread: "none", flow: "paginated" });
        rendition.current = view;
        view.on("relocated", (location: { start: { percentage: number } }) => progress.current?.(location.start.percentage));
        await view.display(page ? opened.spine.get(page - 1)?.href : undefined);
        if (!page) void opened.locations.generate(1200);
        if (!cancelled) setState("ready");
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

  useImperativeHandle(ref, () => ({
    next: () => void rendition.current?.next(),
    prev: () => void rendition.current?.prev(),
    seek(fraction) {
      const locations = book.current?.locations;
      if (!locations || locations.length() === 0) return;
      void rendition.current?.display(locations.cfiFromPercentage(fraction));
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

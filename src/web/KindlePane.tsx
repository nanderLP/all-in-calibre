import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { unzlibSync } from "fflate";
import { MOBI } from "foliate-js/mobi.js";
import { View } from "foliate-js/view.js";
import type { BookPaneHandle, BookPaneProps } from "./BookPane.tsx";

const textSizeCss = (percent: number) => `html { font-size: ${percent}% !important; }`;

/**
 * Shows AZW3 and MOBI files. foliate-js gives a book's pages this app's origin and lets them run scripts;
 * the Content-Security-Policy in http.ts is what stops a book's own scripts (docs/adr/0009).
 */
export const KindlePane = forwardRef<BookPaneHandle, BookPaneProps>(function KindlePane({ url, start, textSize, onProgress, onTurn, onDirection }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<View | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const callbacks = useRef({ onProgress, onTurn, onDirection });
  callbacks.current = { onProgress, onTurn, onDirection };

  useEffect(() => {
    let cancelled = false;
    const opened = document.createElement("foliate-view") as View;
    setState("loading");
    void (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(response.statusText);
        const book = await new MOBI({ unzlib: unzlibSync }).open(await response.blob());
        if (cancelled || !host.current) return;
        opened.addEventListener("relocate", (event) => {
          const { fraction, cfi } = (event as CustomEvent<{ fraction?: number; cfi: string }>).detail;
          if (fraction !== undefined) callbacks.current.onProgress?.(fraction, cfi);
        });
        opened.addEventListener("load", (event) => {
          (event as CustomEvent<{ doc: Document }>).detail.doc.addEventListener("keydown", ({ key }) => {
            if (key === "ArrowLeft" || key === "ArrowRight") callbacks.current.onTurn?.(key === "ArrowLeft" ? "left" : "right");
          });
        });
        opened.addEventListener("external-link", (event) => {
          event.preventDefault();
          const { href } = (event as CustomEvent<{ href: string }>).detail;
          if (/^https?:/i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
        });
        host.current.append(opened);
        await opened.open(book);
        if (cancelled) return;
        view.current = opened;
        opened.renderer.setAttribute("max-column-count", "1");
        opened.renderer.setAttribute("margin", "16px");
        callbacks.current.onDirection?.(book.dir === "rtl" ? "rtl" : "ltr");
        await opened.init({ lastLocation: start });
        if (!cancelled) setState("ready");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
      view.current = null;
      opened.close();
      opened.remove();
    };
    // `start` only says where to open the book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    if (state === "ready" && textSize) view.current?.renderer.setStyles?.(textSizeCss(textSize));
  }, [textSize, state]);

  useImperativeHandle(ref, () => ({
    next: () => void view.current?.next(),
    prev: () => void view.current?.prev(),
    seek: (fraction) => void view.current?.goToFraction(fraction),
  }));

  return (
    <div className="epub">
      <div ref={host} className="epub__host" />
      {state === "loading" && <p className="epub__state">Opening the book</p>}
      {state === "error" && <p className="epub__state">This book could not be opened in the browser.</p>}
    </div>
  );
});

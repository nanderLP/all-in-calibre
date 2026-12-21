import { useCallback, useRef, useState } from "react";
import { api, type BookReading, type CatalogueBook } from "./api.ts";
import { dayOf } from "./dates.ts";
import { EpubPane, type EpubPaneHandle } from "./EpubPane.tsx";
import { Close, percent } from "./parts.tsx";
import { useArrowKeys } from "./Review.tsx";

interface Place {
  position: string;
  fraction: number;
  /** When, ISO 8601. */
  at: string;
}

const SIZE_KEY = "reader:text-size";
const placeKey = (id: number) => `reader:place:${id}`;

function lastPlace(id: number): Place | null {
  try {
    return JSON.parse(localStorage.getItem(placeKey(id)) ?? "null") as Place | null;
  } catch {
    return null;
  }
}

/**
 * Reads a Library Book's EPUB. The place is kept in this browser only: the e-reader's own place is offered,
 * never changed (docs/adr/0008).
 */
export function Reader({ id, book, reading }: { id: number; book: CatalogueBook | undefined; reading: BookReading | undefined }) {
  const pane = useRef<EpubPaneHandle>(null);
  const [place] = useState(() => lastPlace(id));
  const [fraction, setFraction] = useState<number | null>(null);
  const [answered, setAnswered] = useState(false);
  const [textSize, setTextSize] = useState(() => Number(localStorage.getItem(SIZE_KEY)) || 100);
  const [rightToLeft, setRightToLeft] = useState(false);

  const turn = (towards: "left" | "right") => ((towards === "right") === rightToLeft ? pane.current?.prev() : pane.current?.next());
  useArrowKeys((key) => turn(key === "ArrowLeft" ? "left" : "right"));
  const onProgress = useCallback(
    (fraction: number, position: string) => {
      setFraction(fraction);
      localStorage.setItem(placeKey(id), JSON.stringify({ position, fraction, at: new Date().toISOString() } satisfies Place));
    },
    [id],
  );
  const resize = (by: number) => {
    const next = Math.min(200, Math.max(70, textSize + by));
    setTextSize(next);
    localStorage.setItem(SIZE_KEY, String(next));
  };

  const elsewhere =
    !answered && fraction !== null && reading && !reading.finished && Math.abs(reading.progress - fraction) >= 0.01 && (!place || reading.lastReadOn >= dayOf(place.at))
      ? reading
      : null;

  return (
    <div className="reader">
      <header className="reader__bar">
        <Close label="Close the book" href={`#/book/${id}`} />
        <p className="reader__title">{book?.title}</p>
        <div className="reader__tools">
          <button className="icon-btn" aria-label="Smaller text" onClick={() => resize(-10)}>
            A−
          </button>
          <button className="icon-btn" aria-label="Larger text" onClick={() => resize(10)}>
            A+
          </button>
        </div>
      </header>
      {/* Always takes its line, so the page below keeps its size and place. */}
      <p className="note reader__offer">
        {elsewhere && (
          <>
            {elsewhere.device ?? "Your e-reader"} is at {percent(elsewhere.progress)}
            <button className="link" onClick={() => (pane.current?.seek(elsewhere.progress), setAnswered(true))}>
              Go there
            </button>
            <button className="link" onClick={() => setAnswered(true)}>
              Stay here
            </button>
          </>
        )}
      </p>
      <div className="reader__page">
        <EpubPane
          ref={pane}
          url={api.url.bookFile(id, "EPUB")}
          start={place?.position}
          textSize={textSize}
          onProgress={onProgress}
          onTurn={turn}
          onDirection={(direction) => setRightToLeft(direction === "rtl")}
        />
      </div>
      <footer className="reader__foot" dir={rightToLeft ? "rtl" : "ltr"}>
        <button className="btn btn--secondary" onClick={() => pane.current?.prev()}>
          Previous
        </button>
        <label className="seek">
          <span className="sr-only">Position in the book</span>
          <input
            type="range"
            min={0}
            max={1000}
            disabled={fraction === null}
            value={Math.round((fraction ?? place?.fraction ?? 0) * 1000)}
            onChange={(event) => {
              const value = Number(event.target.value) / 1000;
              setFraction(value);
              pane.current?.seek(value);
            }}
          />
          <span className="mono">{percent(fraction ?? place?.fraction ?? 0)}</span>
        </label>
        <button className="btn btn--secondary" onClick={() => pane.current?.next()}>
          Next
        </button>
      </footer>
    </div>
  );
}

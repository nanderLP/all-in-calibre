import { useCallback, useRef, useState } from "react";
import { api, type BookReading, type CatalogueBook } from "./api.ts";
import { dayOf } from "./dates.ts";
import type { ReadableFormat } from "./formats.ts";
import { BookPane, type BookPaneHandle } from "./BookPane.tsx";
import { Close, percent } from "./parts.tsx";
import { useArrowKeys } from "./Review.tsx";

interface Place {
  /** A position only means something in the format it was made in. */
  format: ReadableFormat;
  position: string;
  fraction: number;
  /** When, ISO 8601. */
  at: string;
}

const SIZE_KEY = "reader:text-size";
const placeKey = (owner: string, id: number) => `reader:place:${owner}:${id}`;

function lastPlace(key: string): Place | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as Place | null;
  } catch {
    return null;
  }
}

interface Props {
  /** Whose place it is: more than one Reader may use this browser. */
  owner: string;
  id: number;
  format: ReadableFormat;
  book: CatalogueBook | undefined;
  reading: BookReading | undefined;
}

/**
 * Reads a Library Book. The place is kept in this browser only: the e-reader's own place is offered,
 * never changed (docs/adr/0008).
 */
export function Reader({ owner, id, format: best, book, reading }: Props) {
  const key = placeKey(owner, id);
  const pane = useRef<BookPaneHandle>(null);
  // An EPUB that arrives while the book is open must not take its place mid-page.
  const [format] = useState(best);
  const [place] = useState(() => lastPlace(key));
  const [fraction, setFraction] = useState<number | null>(null);
  const [answered, setAnswered] = useState(false);
  const [textSize, setTextSize] = useState(() => Number(localStorage.getItem(SIZE_KEY)) || 100);
  const [rightToLeft, setRightToLeft] = useState(false);

  const turn = (towards: "left" | "right") => ((towards === "right") === rightToLeft ? pane.current?.prev() : pane.current?.next());
  useArrowKeys((key) => turn(key === "ArrowLeft" ? "left" : "right"));
  // A place kept in another format is found again by how far it was.
  const elsewhereInBook = useRef(place && place.format !== format ? place.fraction : null);
  const onProgress = useCallback(
    (fraction: number, position: string) => {
      if (elsewhereInBook.current !== null) {
        const there = elsewhereInBook.current;
        elsewhereInBook.current = null;
        return pane.current?.seek(there);
      }
      setFraction(fraction);
      localStorage.setItem(key, JSON.stringify({ format, position, fraction, at: new Date().toISOString() } satisfies Place));
    },
    [key, format],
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
        <BookPane
          ref={pane}
          format={format}
          url={api.url.bookFile(id, format)}
          start={place?.format === format ? place.position : undefined}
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

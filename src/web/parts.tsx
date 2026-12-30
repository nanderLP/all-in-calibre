import { useEffect, useState } from "react";
import { api, type BookReading, type CatalogueBook, type Highlight, type Job } from "./api.ts";
import { formatDay, type Day } from "./dates.ts";

export const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const sum = (days: { pages: number }[]) => days.reduce((total, day) => total + day.pages, 0);

export interface Named {
  bookId: number | null;
  title: string;
  authors: string[];
}
export const named = (book: CatalogueBook): Named => ({ bookId: book.id, title: book.title, authors: book.authors });

/** Always the whole cover. A book without one, or outside the Library, gets its title instead. */
export function Cover({ book, flag }: { book: Named; flag?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="cover">
      {book.bookId !== null && !failed ? (
        <img src={api.url.bookCover(book.bookId)} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <span className="cover__none" aria-hidden="true">
          <span>{book.title}</span>
        </span>
      )}
      {flag && <span className="cover__flag">{flag}</span>}
    </span>
  );
}

/** The title, linked when the Library has the book. */
export function BookTitle({ book }: { book: Named }) {
  return book.bookId === null ? <>{book.title}</> : <a className="link" href={`#/book/${book.bookId}`}>{book.title}</a>;
}

export function Meter({ reading }: { reading: Pick<BookReading, "finished" | "progress"> }) {
  return (
    <span className={`meter ${reading.finished ? "meter--full" : ""}`} role="img" aria-label={reading.finished ? "Finished" : `${percent(reading.progress)} read`}>
      <i style={{ width: percent(reading.finished ? 1 : reading.progress) }} />
    </span>
  );
}

export function Bars({ days, height }: { days: { day: Day; pages: number }[]; height: number }) {
  const top = Math.max(30, ...days.map((day) => day.pages));
  return (
    <div className="bars" style={{ height }}>
      {days.map(({ day, pages }) => {
        const label = `${formatDay(day, { weekday: "short", day: "numeric", month: "short" })}: ${pages ? count(pages, "page") : "no pages"}`;
        return (
          <button key={day} className="bar" data-tip={label} aria-label={label}>
            <i style={{ height: pages ? Math.max(4, (pages / top) * height) : 2 }} className={pages ? "" : "bar__none"} />
          </button>
        );
      })}
    </div>
  );
}

export function Quote({ highlight }: { highlight: Highlight }) {
  return (
    <blockquote>
      <p>{highlight.text}</p>
      {highlight.note && <p className="quote__note">{highlight.note}</p>}
      {highlight.chapter && <footer>{highlight.chapter}</footer>}
    </blockquote>
  );
}

/** A small pill: the book has a Candidate waiting. */
export function ReviewNote({ job }: { job: Job | undefined }) {
  if (job?.status === "approving") return <p className="pill">Adding the EPUB…</p>;
  if (job?.status !== "review") return null;
  return (
    <p className="pill">
      EPUB ready
      <a href={`#/review/${job.id}`}>Compare</a>
      <button onClick={() => void api.approve(job.id)}>Approve</button>
    </p>
  );
}

export function Close(props: { label: string; href?: string; onClick?: () => void }) {
  const icon = (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
  return props.href ? (
    <a className="icon-btn" href={props.href} aria-label={props.label}>{icon}</a>
  ) : (
    <button className="icon-btn" onClick={props.onClick} aria-label={props.label}>{icon}</button>
  );
}

/** One tooltip for everything with `data-tip`: on hover, focus and tap. */
export function Tooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null;
      if (!target) return setTip(null);
      const box = target.getBoundingClientRect();
      setTip({ text: target.dataset.tip!, x: Math.min(Math.max(box.left + box.width / 2, 150), innerWidth - 150), y: box.top });
    };
    const events = ["pointerover", "focusin", "click", "scroll"];
    for (const event of events) document.addEventListener(event, show, { passive: true });
    return () => events.forEach((event) => document.removeEventListener(event, show));
  }, []);
  return tip && <div className="tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>;
}

/** Something a button does: runs once at a time and keeps what went wrong until the next try. */
export function useAction<A extends unknown[]>(action: (...args: A) => Promise<unknown>): [run: (...args: A) => void, busy: boolean, error: string | undefined] {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = (...args: A) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    action(...args)
      .catch((error: Error) => setError(error.message))
      .finally(() => setBusy(false));
  };
  return [run, busy, error];
}

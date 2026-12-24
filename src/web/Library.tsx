import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Loaded } from "./App.tsx";
import { readableIn } from "./formats.ts";
import { api, type BookDetails, type BookReading, type CatalogueBook, type Job } from "./api.ts";
import { dayOf, monthName, today } from "./dates.ts";
import { ReadingSummary } from "./Reading.tsx";
import { Close, count, Cover, Meter, named, ReviewNote } from "./parts.tsx";
import { useTint } from "./tint.ts";

type Facet = "series" | "tag" | "format" | "author";
type Order = "added" | "title" | "author";
export interface Filters {
  text: string;
  order: Order;
  picked: Partial<Record<Facet, string>>;
}
export const NO_FILTERS: Filters = { text: "", order: "added", picked: {} };

const FACETS: { facet: Facet; label: string; of: (book: CatalogueBook) => string[] }[] = [
  { facet: "series", label: "Series", of: (book) => (book.series ? [book.series.name] : []) },
  { facet: "tag", label: "Tag", of: (book) => book.tags },
  { facet: "format", label: "Format", of: (book) => book.formats },
  { facet: "author", label: "Author", of: (book) => book.authors },
];

interface Props {
  books: Loaded<CatalogueBook[]>;
  readings: Map<number, BookReading>;
  readingError: string | undefined;
  jobOf: Map<number, Job>;
  /** Jobs whose book isn't in the Library yet. */
  arriving: Job[];
  openId: number | null;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  onChoose: () => void;
  onRetry: () => void;
}

/** Every Library Book, grouped by the order it's in. Details open in place, under the row of the book. */
export function Library({ books, readings, readingError, jobOf, arriving, openId, filters, onFilters, onChoose, onRetry }: Props) {
  const { text, order, picked } = filters;
  const all = books.data;
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.matches("input, select, textarea");
      if (event.key === "/" && !typing) {
        event.preventDefault();
        field.current?.focus();
      }
      if (event.key === "Escape" && openId !== null) location.hash = "#/library";
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [openId]);

  if (!all) {
    return books.error ? <Unreachable error={books.error} onRetry={onRetry} /> : <Skeleton />;
  }
  if (all.length === 0 && arriving.length === 0) {
    return (
      <div className="wrap state">
        <h2>No books yet</h2>
        <p>Drop an ebook anywhere on this page and it goes into your library.</p>
        <button className="btn btn--primary" onClick={onChoose}>
          Choose files
        </button>
      </div>
    );
  }

  const filtered = text.trim() !== "" || Object.keys(picked).length > 0;
  const shown = all.filter((book) => matches(book, filters)).sort(ORDERS[order].compare);
  // A book opened by its URL shows even when a filter would hide it.
  const opened = openId === null ? undefined : all.find((book) => book.id === openId);
  if (opened && !shown.includes(opened)) shown.unshift(opened);
  // The unfiltered shelf starts with this month, where new books arrive.
  const receiving = order === "added" && !filtered;
  const groups: { heading: string; books: CatalogueBook[] }[] = receiving ? [{ heading: monthName(today()), books: [] }] : [];
  for (const book of shown) {
    const heading = ORDERS[order].heading(book);
    const group = groups.find((group) => group.heading === heading);
    if (group) group.books.push(book);
    else groups.push({ heading, books: [book] });
  }

  const pick = (facet: Facet, value: string | null) => {
    const { [facet]: _, ...rest } = picked;
    onFilters({ ...filters, text: "", picked: value === null ? rest : { ...rest, [facet]: value } });
  };
  /** From a book's details: show everything that shares this. */
  const showAll = (facet: Facet, value: string) => {
    onFilters({ ...filters, text: "", picked: { [facet]: value } });
    location.hash = "#/library";
    scrollTo(0, 0);
  };

  return (
    <div className="wrap library">
      <div className="find">
        <div className="find__box">
          {FACETS.filter(({ facet }) => picked[facet]).map(({ facet, label }) => (
            <button key={facet} className="token" onClick={() => pick(facet, null)} aria-label={`Remove ${label} ${picked[facet]}`}>
              {picked[facet]} <span aria-hidden="true">×</span>
            </button>
          ))}
          <label className="sr-only" htmlFor="find">
            Find a book by title, author, series or tag
          </label>
          <input
            id="find"
            ref={field}
            type="search"
            placeholder="Find a book"
            autoComplete="off"
            value={text}
            onChange={(event) => onFilters({ ...filters, text: event.target.value })}
            onKeyDown={(event) => {
              const last = FACETS.findLast(({ facet }) => picked[facet]);
              if (event.key === "Backspace" && text === "" && last) pick(last.facet, null);
            }}
          />
        </div>
        <ul className="chips">
          {suggestions(all, filters).map(({ facet, label, value }) => (
            <li key={facet + value}>
              <button
                className="chip"
                onClick={() => {
                  pick(facet, value);
                  field.current?.focus({ preventScroll: true });
                }}
              >
                {text && <span className="muted">{label}</span>} {value}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {books.error && <p className="hint">{books.error} This is what was here before.</p>}
      {readingError && <p className="hint">{readingError} Reading progress is missing for now; your library works as usual.</p>}
      <div className="order" role="group" aria-label="Order">
        {(["added", "title", "author"] as const).map((value) => (
          <button key={value} aria-pressed={order === value} onClick={() => onFilters({ ...filters, order: value })}>
            {ORDERS[value].label}
          </button>
        ))}
      </div>
      {openId !== null && !opened && (
        <p className="hint">
          This book isn't in the library. It may have been removed in Calibre. <a className="link" href="#/library">Close</a>
        </p>
      )}
      {shown.length === 0 && filtered ? (
        <div className="state">
          <h2>No books match</h2>
          <p>Try fewer words, or remove a filter.</p>
          <button className="btn btn--secondary" onClick={() => onFilters({ ...NO_FILTERS, order })}>
            Show all books
          </button>
        </div>
      ) : (
        groups.map(({ heading, books }, index) => (
          <section className="group" key={heading}>
            <h2>
              {heading} <small>{count(books.length, "book")}</small>
            </h2>
            <div className="grid">
              {index === 0 && receiving && (
                <>
                  <button className="book add" onClick={onChoose}>
                    <span className="cover">
                      <span className="placeholder">
                        <svg viewBox="0 0 32 32" aria-hidden="true">
                          <path d="M16 6v20M6 16h20" />
                        </svg>
                      </span>
                    </span>
                    <b>Add books</b>
                    <small>Choose files</small>
                  </button>
                  {arriving.map((job) => (
                    <div className="book" key={job.id}>
                      <span className="cover">
                        <span className="placeholder">
                          <span className="spinner" aria-hidden="true" />
                          {job.step ?? "Waiting its turn"}
                        </span>
                      </span>
                      <b>{job.title ?? job.fileName}</b>
                    </div>
                  ))}
                </>
              )}
              {books.map((book) => (
                <Fragment key={book.id}>
                  <a className={`book ${book.id === openId ? "book--open" : ""}`} href={book.id === openId ? "#/library" : `#/book/${book.id}`} aria-expanded={book.id === openId}>
                    <Cover book={named(book)} flag={jobOf.get(book.id)?.status === "review" ? "Review" : book.locked ? "DRM" : undefined} />
                    {readings.has(book.id) && <Meter reading={readings.get(book.id)!} />}
                    <b>{book.title}</b>
                    <small>{book.authors.join(", ")}</small>
                  </a>
                  {book.id === openId && <Details book={book} reading={readings.get(book.id)} job={jobOf.get(book.id)} onShowAll={showAll} />}
                </Fragment>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function Details({ book, reading, job, onShowAll }: { book: CatalogueBook; reading: BookReading | undefined; job: Job | undefined; onShowAll: (facet: Facet, value: string) => void }) {
  const [details, setDetails] = useState<Loaded<BookDetails>>({});
  const [pointer, setPointer] = useState(0);
  const element = useRef<HTMLElement>(null);
  const tint = useTint(book.id);
  const formats = book.formats.join();

  useEffect(() => {
    let stale = false;
    api.book(book.id).then(
      (data) => !stale && setDetails({ data }),
      (error: Error) => !stale && setDetails({ error: error.message }),
    );
    return () => void (stale = true);
  }, [book.id, formats]);

  // The little arrow points at the cover, which moves when the window does.
  useLayoutEffect(() => {
    const cover = element.current?.previousElementSibling as HTMLElement | null;
    if (!cover) return;
    const place = () => setPointer(cover.offsetLeft - element.current!.offsetLeft + cover.offsetWidth / 2);
    const observer = new ResizeObserver(place);
    observer.observe(cover.parentElement!);
    place();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const cover = element.current?.previousElementSibling;
    const box = element.current?.getBoundingClientRect();
    if (cover && box && (box.bottom > innerHeight || cover.getBoundingClientRect().top < 80)) cover.scrollIntoView({ block: "start" });
  }, []);

  const link = (facet: Facet, value: string) => (
    <button className="link" onClick={() => onShowAll(facet, value)}>
      {value}
    </button>
  );
  return (
    <article className="details" ref={element} style={{ "--tint": tint.wash, "--pointer": `${pointer}px` } as React.CSSProperties} aria-label={book.title}>
      <Close label="Close details" href="#/library" />
      <div className="details__book">
        <div>
          <h1>{book.title}</h1>
          <p>
            {book.authors.map((author, index) => (
              <Fragment key={author}>
                {index > 0 && ", "}
                {link("author", author)}
              </Fragment>
            ))}
          </p>
          {book.series && (
            <p className="muted">
              Book {book.series.index} in {link("series", book.series.name)}
            </p>
          )}
          <ReviewNote job={job} />
        </div>
        {book.locked && <p className="hint hint--locked">Locked by DRM. Download it and open it with the shop's own app, or on an e-reader signed in to your account there.</p>}
        {readableIn(book) && (
          <a className="btn btn--primary" href={`#/read/${book.id}`}>
            {reading && !reading.finished ? "Continue reading" : "Read"}
          </a>
        )}
        <Description html={details.data?.description} loading={!details.data && !details.error} />
        {book.tags.length > 0 && (
          <ul className="chips chips--wrap" aria-label="Tags">
            {book.tags.map((tag) => (
              <li key={tag}>
                <button className="chip" onClick={() => onShowAll("tag", tag)}>
                  {tag}
                </button>
              </li>
            ))}
          </ul>
        )}
        {details.error && <p className="hint">{details.error}</p>}
        <ul className="files">
          {(details.data?.files ?? book.formats.map((format) => ({ format, size: 0 }))).map(({ format, size }) => (
            <li key={format}>
              <span className="mono">{format}</span>
              <span className="muted">{size > 0 && fileSize(size)}</span>
              <a className="link" href={api.url.bookFile(book.id, format)} download aria-label={`Download ${format}`}>
                Download
              </a>
            </li>
          ))}
        </ul>
      </div>
      <ReadingSummary reading={reading} />
    </article>
  );
}

const LONG = 420;

function Description({ html, loading }: { html: string | null | undefined; loading: boolean }) {
  const [open, setOpen] = useState(false);
  if (loading) return <p className="muted">Loading the description…</p>;
  const paragraphs = html ? plainText(html) : [];
  if (paragraphs.length === 0) return <p className="muted">No description.</p>;
  const long = paragraphs.join("").length > LONG;
  return (
    <div className="description">
      <div className={long && !open ? "description__short" : ""}>
        {paragraphs.map((paragraph, index) => (
          <p key={index}>{paragraph}</p>
        ))}
      </div>
      {long && (
        <button className="link" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** Descriptions come from publishers and online lookups, so their markup is read for its text and never shown. */
function plainText(html: string): string[] {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  body.querySelectorAll("script, style").forEach((element) => element.remove());
  body.querySelectorAll("p, div, br, li, h1, h2, h3, h4, blockquote").forEach((element) => element.before("\n"));
  return (body.textContent ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
}

function Unreachable({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="wrap state" role="alert">
      <h2>Your library can't be shown</h2>
      <p>{error} This page keeps trying.</p>
      <button className="btn btn--secondary" onClick={onRetry}>
        Try again now
      </button>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="wrap library" aria-busy="true" aria-label="Loading your library">
      <div className="grid skeleton">
        {Array.from({ length: 12 }, (_, index) => (
          <div key={index} />
        ))}
      </div>
    </div>
  );
}

const compareText = new Intl.Collator("en", { sensitivity: "base", numeric: true }).compare;
const sortTitle = (book: CatalogueBook) => book.title.replace(/^(the|an?) /i, "");
const surname = (book: CatalogueBook) => (book.authors[0] ?? "").split(" ").pop()!;

const ORDERS: Record<Order, { label: string; heading: (book: CatalogueBook) => string; compare: (a: CatalogueBook, b: CatalogueBook) => number }> = {
  added: { label: "Newest", heading: (book) => monthName(dayOf(book.added)), compare: (a, b) => b.added.localeCompare(a.added) || b.id - a.id },
  title: {
    label: "Title",
    heading: (book) => {
      const letter = fold(sortTitle(book)).charAt(0).toUpperCase();
      return /\p{L}/u.test(letter) ? letter : "#";
    },
    compare: (a, b) => compareText(sortTitle(a), sortTitle(b)),
  },
  author: {
    label: "Author",
    heading: (book) => book.authors[0] ?? "Unknown",
    compare: (a, b) =>
      compareText(surname(a), surname(b)) ||
      compareText(a.authors[0] ?? "", b.authors[0] ?? "") ||
      compareText(a.series?.name ?? "", b.series?.name ?? "") ||
      (a.series?.index ?? 0) - (b.series?.index ?? 0) ||
      compareText(sortTitle(a), sortTitle(b)),
  },
};

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

function matches(book: CatalogueBook, { text, picked }: Filters): boolean {
  if (FACETS.some(({ facet, of }) => picked[facet] && !of(book).includes(picked[facet]))) return false;
  const content = fold([book.title, ...book.authors, book.series?.name ?? "", ...book.tags].join(" "));
  return fold(text).split(/\s+/).every((word) => content.includes(word));
}

/** Filters to pick: those that fit what was typed, else the ones most books share. */
function suggestions(books: CatalogueBook[], { text, picked }: Filters) {
  const open = FACETS.filter(({ facet }) => !picked[facet]);
  const ranked = open.map(({ facet, label, of }) => {
    const uses = new Map<string, number>();
    for (const value of books.flatMap(of)) uses.set(value, (uses.get(value) ?? 0) + 1);
    return [...uses].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).map(([value]) => ({ facet, label, value }));
  });
  if (text.trim()) return ranked.flat().filter(({ value }) => fold(value).includes(fold(text.trim()))).slice(0, 8);
  const most: Record<Facet, number> = { series: 2, tag: 4, format: 3, author: 0 };
  return ranked.flatMap((values) => values.slice(0, values[0] && most[values[0].facet]));
}

const fileSize = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

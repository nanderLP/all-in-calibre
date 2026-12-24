import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Loaded } from "./App.tsx";
import type { BookReading, CatalogueBook, Job, Reading, ReadingDay } from "./api.ts";
import { addDays, addMonths, dayName, dayOf, daysBetween, formatDay, monthName, today, weekday, type Day } from "./dates.ts";
import { readableIn } from "./formats.ts";
import { Bars, BookTitle, count, Cover, Meter, named, percent, Quote, ReviewNote, sum, type Named } from "./parts.tsx";
import { useTint } from "./tint.ts";

interface Props {
  /** Whether there is a CrossPoint Sync server to connect to. */
  canSync: boolean;
  reading: Loaded<Reading | null>;
  books: CatalogueBook[];
  jobOf: Map<number, Job>;
  onRetry: () => void;
}

export function ReadingPage({ canSync, reading: { data: reading, error }, books, jobOf, onRetry }: Props) {
  if (reading === null) {
    return (
      <div className="wrap state">
        <h2>Connect your e-reader</h2>
        {canSync ? (
          <>
            <p>This page shows what you read, day by day. It comes from your e-reader, through CrossPoint Sync.</p>
            <a className="btn btn--primary" href="#/account">
              Connect
            </a>
          </>
        ) : (
          <p>
            This page shows what you read, day by day, from CrossPoint Sync. Set <code>CROSSPOINT_URL</code> for this app and restart it.
          </p>
        )}
      </div>
    );
  }
  if (!reading) {
    if (!error) return <div className="wrap state muted" aria-busy="true">Loading your reading…</div>;
    return (
      <div className="wrap state" role="alert">
        <h2>Your reading can't be shown</h2>
        <p>{error} This page keeps trying.</p>
        <button className="btn btn--secondary" onClick={onRetry}>
          Try again now
        </button>
      </div>
    );
  }
  if (reading.books.length === 0) {
    return (
      <div className="wrap state">
        <h2>Nothing read yet</h2>
        <p>Once your e-reader syncs with CrossPoint Sync, the books you read show up here.</p>
      </div>
    );
  }

  const current = reading.books.find((book) => !book.finished);
  return (
    <div className="wrap reading">
      {error && <p className="hint">{error} This is what was here before.</p>}
      {current && <NowReading book={current} reading={reading} canRead={books.some((book) => book.id === current.bookId && readableIn(book))} />}
      <Days reading={reading.books} books={books} jobOf={jobOf} />
    </div>
  );
}

function NowReading({ book, reading, canRead }: { book: BookReading; reading: Reading; canRead: boolean }) {
  const { wash } = useTint(book.bookId);
  const days = lastDays(reading.books, 14);
  const last = dayName(book.lastReadOn);
  return (
    <section className="now" style={{ background: wash }} aria-label="Reading now">
      <Cover book={book} />
      <div className="now__book">
        <h1>
          <BookTitle book={book} />
        </h1>
        <p className="muted">
          {percent(book.progress)}, {last === "Today" || last === "Yesterday" ? last.toLowerCase() : `last on ${formatDay(book.lastReadOn)}`}
        </p>
        <Meter reading={book} />
      </div>
      {canRead && (
        <a className="btn btn--primary" href={`#/read/${book.bookId}`}>
          Continue
        </a>
      )}
      <div className="now__pace">
        <p>
          <strong>{reading.streak > 0 ? `${count(reading.streak, "day")} in a row` : "No streak right now"}</strong>
          <span className="muted">{count(sum(days.slice(-7)), "page")} in 7 days</span>
        </p>
        <Bars days={days} height={36} />
      </div>
    </section>
  );
}

/** What a book's details say about reading it. */
export function ReadingSummary({ reading }: { reading: BookReading | undefined }) {
  if (!reading) return <div className="details__reading" />;
  const { startedOn, lastReadOn, days, highlights } = reading;
  const span = Math.min(60, daysBetween(startedOn, lastReadOn) + 1);
  const pages = new Map(days.map((day) => [day.day, day.pages]));
  const perDay = Array.from({ length: span }, (_, index) => addDays(lastReadOn, index - span + 1)).map((day) => ({ day, pages: pages.get(day) ?? 0 }));
  return (
    <div className="details__reading">
      <h2>{reading.finished ? "Finished" : `${percent(reading.progress)} read`}</h2>
      <Meter reading={reading} />
      <p className="muted">
        Started {formatDay(startedOn)}
        {reading.finishedOn && `, finished ${formatDay(reading.finishedOn)}`}, read on {count(days.length, "day")}
      </p>
      {sum(perDay) > 0 && <Bars days={perDay} height={48} />}
      {highlights.length > 0 && (
        <>
          <h2>Highlights</h2>
          {highlights.map((highlight) => (
            <Quote key={highlight.id} highlight={highlight} />
          ))}
        </>
      )}
    </div>
  );
}

/** The calendar with the timeline beside it, and the horizon below. Picking a day narrows the timeline to it. */
function Days({ reading, books, jobOf }: { reading: BookReading[]; books: CatalogueBook[]; jobOf: Map<number, Job> }) {
  const byDay = useMemo(() => pagesByDay(reading), [reading]);
  const read = useMemo(() => [...byDay.keys()].sort(), [byDay]);
  const [month, setMonth] = useState<Day>(() => monthOf(read.at(-1) ?? today()));
  const [picked, setPicked] = useState<Day | null>(null);
  const show = (month: Day) => (setMonth(month), setPicked(null));

  return (
    <>
      <div className="days">
        <Calendar
          reading={reading}
          byDay={byDay}
          added={new Set(books.map((book) => dayOf(book.added)))}
          month={month}
          first={monthOf(read[0] ?? today())}
          onMonth={show}
          picked={picked}
          onPick={(day) => setPicked(day === picked ? null : day)}
        />
        <div className="days__side">
          <FadingScroll>
            {picked ? (
              <>
                <button className="link small" onClick={() => setPicked(null)}>
                  Show all days
                </button>
                <DayEntry day={picked} reading={reading} books={books} jobOf={jobOf} />
              </>
            ) : (
              <Timeline key={month} until={addDays(addMonths(month, 1), -1)} read={read} reading={reading} books={books} jobOf={jobOf} />
            )}
          </FadingScroll>
        </div>
      </div>
      <Horizon reading={reading} month={month} onMonth={show} />
    </>
  );
}

/** Scrolls without a scrollbar, and fades at each edge that has more behind it. */
function FadingScroll({ children }: { children: ReactNode }) {
  const view = useRef<HTMLDivElement>(null);
  const fade = () => {
    const { scrollTop, scrollHeight, clientHeight, style } = view.current!;
    style.setProperty("--above", `${Math.max(0, scrollTop)}px`);
    style.setProperty("--below", `${Math.max(0, scrollHeight - clientHeight - scrollTop)}px`);
  };
  useLayoutEffect(() => {
    const observer = new ResizeObserver(fade);
    observer.observe(view.current!);
    observer.observe(view.current!.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="fading" ref={view} onScroll={fade}>
      <div>{children}</div>
    </div>
  );
}

const monthOf = (day: Day): Day => `${day.slice(0, 7)}-01`;
type DayRead = ReadingDay & { book: BookReading };

/* Calendar: each book is a ribbon across the days it was read. */

interface Run {
  book: BookReading;
  line: number;
  column: number;
  length: number;
  named: boolean;
}

interface CalendarProps {
  reading: BookReading[];
  byDay: Map<Day, DayRead[]>;
  /** Days on which a book was added to the Library. */
  added: Set<Day>;
  month: Day;
  /** The earliest month with reading in it. */
  first: Day;
  onMonth: (month: Day) => void;
  picked: Day | null;
  onPick: (day: Day) => void;
}

function Calendar({ reading, byDay, added, month, first, onMonth, picked, onPick }: CalendarProps) {
  const now = today();
  const length = daysBetween(month, addMonths(month, 1));
  const read = Array.from({ length }, (_, index) => addDays(month, index)).filter((day) => byDay.has(day));
  const start = addDays(month, -weekday(month));
  const weeks = Array.from({ length: Math.ceil((weekday(month) + length) / 7) }, (_, week) => addDays(start, week * 7));

  return (
    <div>
      <div className="calendar__head">
        <h2>{monthName(month)}</h2>
        <button className="icon-btn" aria-label="Previous month" disabled={month <= first} onClick={() => onMonth(addMonths(month, -1))}>
          <Chevron />
        </button>
        <button className="icon-btn" aria-label="Next month" disabled={addMonths(month, 1) > now} onClick={() => onMonth(addMonths(month, 1))}>
          <Chevron right />
        </button>
        <p className="muted">
          {count(read.reduce((total, day) => total + sum(byDay.get(day)!), 0), "page")}
          <span className="wide"> on {count(read.length, "day")}</span>
        </p>
      </div>
      <div className="weekdays" aria-hidden="true">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
      {weeks.map((monday) => {
        const week = Array.from({ length: 7 }, (_, index) => addDays(monday, index)).map((day) => (monthOf(day) === month ? day : null));
        const runs = weekRuns(reading, week);
        return (
          <div className="week" key={monday} style={{ "--lines": Math.max(1, ...runs.map((run) => run.line)) } as React.CSSProperties}>
            {week.map((day, index) => {
              if (!day) return null;
              const entries = byDay.get(day) ?? [];
              const pages = sum(entries);
              return (
                <button
                  key={day}
                  className={`day ${day === now ? "day--today" : ""}`}
                  style={{ gridColumn: index + 1 }}
                  aria-pressed={day === picked}
                  disabled={entries.length === 0 && !added.has(day)}
                  onClick={() => onPick(day)}
                  aria-label={`${formatDay(day)}: ${entries.length ? entries.map((entry) => `${entry.book.title}, ${count(entry.pages, "page")}`).join("; ") : "no reading"}`}
                >
                  <span className="day__number">{Number(day.slice(8))}</span>
                  {entries.some(({ book }) => book.highlights.some((highlight) => highlight.day === day)) && <i className="dot" />}
                  {pages > 0 && (
                    <small>
                      {pages}
                      <span className="wide"> pages</span>
                    </small>
                  )}
                </button>
              );
            })}
            {runs.map((run) => (
              <Ribbon key={`${run.book.document}-${run.column}`} run={run} />
            ))}
          </div>
        );
      })}
      {reading.some((book) => book.highlights.some((highlight) => monthOf(highlight.day) === month)) && (
        <p className="key muted">
          <i className="dot" /> highlight
        </p>
      )}
    </div>
  );
}

const Chevron = ({ right }: { right?: boolean }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d={right ? "M6 3l5 5-5 5" : "M10 3L5 8l5 5"} />
  </svg>
);

function Ribbon({ run: { book, line, column, length, named } }: { run: Run }) {
  const { ribbon } = useTint(book.bookId);
  return (
    <span className="ribbon" aria-hidden="true" style={{ background: ribbon, gridColumn: `${column} / span ${length}`, gridRow: line + 1 }}>
      {named && book.title}
    </span>
  );
}

/** Days in a row per book. A book keeps its line all week, and its longest run carries the title. */
function weekRuns(reading: BookReading[], week: (Day | null)[]): Run[] {
  let line = 0;
  return reading.flatMap((book) => {
    const read = new Set(book.days.map((day) => day.day));
    const runs: Run[] = [];
    week.forEach((day, index) => {
      if (!day || !read.has(day)) return;
      const last = runs.at(-1);
      if (last && last.column + last.length === index + 1) last.length++;
      else runs.push({ book, line: line + 1, column: index + 1, length: 1, named: false });
    });
    if (runs.length === 0) return [];
    line++;
    runs.reduce((longest, run) => (run.length > longest.length ? run : longest)).named = true;
    return runs;
  });
}

/* Timeline: every day as an entry, with what was read, highlighted, finished and added. */

/** On a phone the timeline sits above the horizon, so it starts short. */
const daysShown = () => (matchMedia("(max-width: 820px)").matches ? 3 : 7);

interface TimelineProps {
  /** The latest day to show. */
  until: Day;
  read: Day[];
  reading: BookReading[];
  books: CatalogueBook[];
  jobOf: Map<number, Job>;
}

function Timeline({ until, read, reading, books, jobOf }: TimelineProps) {
  const [shown, setShown] = useState(daysShown);
  const days = [...new Set([...read, ...books.map((book) => dayOf(book.added))])].filter((day) => day <= until).sort().reverse();
  return (
    <>
      {days.slice(0, shown).map((day) => (
        <DayEntry key={day} day={day} reading={reading} books={books} jobOf={jobOf} />
      ))}
      {days.length > shown && (
        <button className="btn btn--secondary" onClick={() => setShown(shown + 14)}>
          Show earlier days
        </button>
      )}
    </>
  );
}

function DayEntry({ day, reading, books, jobOf }: { day: Day; reading: BookReading[]; books: CatalogueBook[]; jobOf: Map<number, Job> }) {
  const added = books.filter((book) => dayOf(book.added) === day);
  return (
    <section className="entry">
      <h2>{dayName(day)}</h2>
      <ul>
        {reading.map((book) => {
          const read = book.days.find((entry) => entry.day === day);
          const highlights = book.highlights.filter((highlight) => highlight.day === day);
          if (!read && highlights.length === 0) return null;
          return (
            <Event key={book.document} book={book}>
              <p>
                {book.finishedOn === day ? "Finished " : book.startedOn === day ? "Started " : "Read "}
                <BookTitle book={book} />
                {book.finishedOn === day && ` after ${count(daysBetween(book.startedOn, day) + 1, "day")}`}
              </p>
              {read && <Progress read={read} />}
              {highlights.map((highlight) => (
                <Quote key={highlight.id} highlight={highlight} />
              ))}
            </Event>
          );
        })}
        {added.map((book) => (
          <Event key={book.id} book={named(book)}>
            <p>
              Added <BookTitle book={named(book)} />
            </p>
            <ReviewNote job={jobOf.get(book.id)} />
          </Event>
        ))}
      </ul>
    </section>
  );
}

const Event = ({ book, children }: { book: Named; children: React.ReactNode }) => (
  <li className="event">
    <Cover book={book} />
    <div>{children}</div>
  </li>
);

function Progress({ read: { pages, from, to } }: { read: ReadingDay }) {
  return (
    <>
      <span className="range" aria-hidden="true">
        <i className="range__before" style={{ width: percent(from) }} />
        <i style={{ left: percent(from), width: `max(4px, ${(to - from) * 100}%)` }} />
      </span>
      <p className="small muted">
        {pages > 0 && `${count(pages, "page")}, `}
        {percent(to)} read
      </p>
    </>
  );
}

/* Horizon: all reading on one long axis that scrolls back in time. */

const SPANS = [[31, "Month"], [92, "3 months"], [365, "Year"]] as const;
/** What a book's cover and title need under its bar, in pixels. */
const LABEL_PX = 170;
/** Below this many pixels a day there is only room for the cover. */
const TITLES_FROM = 1.5;
/** A book put aside for longer than this continues as a new stretch. */
const PAUSE_DAYS = 21;

interface Stretch {
  book: BookReading;
  days: ReadingDay[];
  from: Day;
  to: Day;
  row: number;
}

function Horizon({ reading, month, onMonth }: { reading: BookReading[]; month: Day; onMonth: (month: Day) => void }) {
  const [span, setSpan] = useState<number>(92);
  const [width, setWidth] = useState(0);
  const view = useRef<HTMLDivElement>(null);
  /** The day at the right edge stays there when the scale changes. */
  const edge = useRef(0);

  const end = addDays(today(), 1);
  const first = reading.flatMap((book) => book.days.map((day) => day.day)).sort()[0] ?? today();
  const start = [monthOf(first), addDays(end, -span)].sort()[0]!;
  const scale = width / span;
  const x = (day: Day) => daysBetween(start, day) * scale;
  const label = scale < TITLES_FROM ? 34 : LABEL_PX;
  const stretches = useMemo(() => pack(reading, label / (scale || 1)), [reading, label, scale]);
  // The title of a book just started reaches past today.
  const total = Math.max(x(end), ...(scale ? stretches.map((stretch) => x(stretch.from) + label) : []));
  const top = Math.max(30, ...stretches.flatMap((stretch) => stretch.days.map((day) => day.pages)));
  const months: Day[] = [];
  for (let day = monthOf(start); day < end; day = addMonths(day, 1)) months.push(day);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (view.current) view.current.scrollLeft = total - width - edge.current * scale;
  }, [total, width, scale]);
  const move = (by: number) => view.current?.scrollBy({ left: by * width * 0.8, behavior: "smooth" });

  return (
    <section className="horizon" aria-labelledby="horizon">
      <div className="horizon__head">
        <h2 id="horizon">All your reading</h2>
        <button className="icon-btn" aria-label="Earlier" onClick={() => move(-1)}>
          <Chevron />
        </button>
        <button className="icon-btn" aria-label="Later" onClick={() => move(1)}>
          <Chevron right />
        </button>
        <div className="segmented" role="group" aria-label="Time in view">
          {SPANS.map(([days, label]) => (
            <button key={days} aria-pressed={span === days} onClick={() => setSpan(days)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        className="horizon__view"
        ref={view}
        tabIndex={0}
        role="region"
        aria-label="All your reading, scrolls sideways"
        onScroll={({ currentTarget }) => {
          const past = total - width - currentTarget.scrollLeft;
          if (scale) edge.current = past < 2 ? 0 : past / scale; // browsers round the scroll position
        }}
      >
        <div className="horizon__axis" style={{ width: total, "--rows": Math.max(1, ...stretches.map((stretch) => stretch.row + 1)) } as React.CSSProperties}>
          {months.map((day) => {
            const left = Math.max(0, x(day));
            const room = Math.min(Math.max(total, x(end)), x(addMonths(day, 1))) - left;
            return (
              <button key={day} className="horizon__month" style={{ left, width: room }} aria-pressed={day === month} onClick={() => onMonth(day)} aria-label={`Show ${monthName(day)} in the calendar`}>
                <span>
                  {room >= 24 && formatDay(day, { month: room > 90 ? "long" : room > 45 ? "short" : "narrow" })}
                  {room > 90 && (day.slice(5, 7) === "01" || day === months[0]) && ` ${day.slice(0, 4)}`}
                </span>
              </button>
            );
          })}
          {width > 0 && stretches.map((stretch) => <Bar key={`${stretch.book.document}-${stretch.from}`} stretch={stretch} x={x} scale={scale} top={top} titled={scale >= TITLES_FROM} />)}
        </div>
      </div>
    </section>
  );
}

function Bar({ stretch: { book, days, from, to, row }, x, scale, top, titled }: { stretch: Stretch; x: (day: Day) => number; scale: number; top: number; titled: boolean }) {
  const { ribbon, strong } = useTint(book.bookId);
  const width = (daysBetween(from, to) + 1) * scale;
  const ended = book.finishedOn !== null && book.finishedOn >= from && book.finishedOn <= to;
  const pages = sum(days);
  const tip = `${from === to ? formatDay(from) : `${formatDay(from)} to ${formatDay(to)}`}${pages ? `: ${count(pages, "page")} on ${count(days.length, "day")}` : ""}`;
  const content = (
    <>
      <span className="stretch__bar" style={{ width, background: ribbon }} data-tip={tip}>
        {days.map((day) => (
          <i key={day.day} style={{ left: daysBetween(from, day.day) * scale, width: Math.max(1, scale - (scale > 5 ? 2 : 0)), height: `${Math.max(12, (day.pages / top) * 100)}%`, background: strong }} />
        ))}
      </span>
      <span className="stretch__label" style={titled ? { width: Math.max(LABEL_PX - 14, width) } : undefined}>
        <Cover book={book} />
        {titled && <span>
          <b>{book.title}</b>
          <small>{ended ? `Finished ${formatDay(book.finishedOn!)}` : `${percent(days.at(-1)!.to)} read`}</small>
        </span>}
      </span>
    </>
  );
  const place = { left: x(from), "--row": row } as React.CSSProperties;
  return book.bookId === null ? (
    <div className="stretch" style={place}>{content}</div>
  ) : (
    <a className="stretch" style={place} href={`#/book/${book.bookId}`} aria-label={`${book.title}, ${tip}`}>{content}</a>
  );
}

/** Splits books into stretches of reading and gives each the first row with room for its bar and label. */
function pack(reading: BookReading[], labelDays: number): Stretch[] {
  const stretches: Stretch[] = [];
  for (const book of reading) {
    let current: Stretch | undefined;
    for (const day of book.days) {
      if (!current || daysBetween(current.to, day.day) > PAUSE_DAYS) stretches.push((current = { book, days: [], from: day.day, to: day.day, row: 0 }));
      current.days.push(day);
      current.to = day.day;
    }
  }
  const free: Day[] = [];
  for (const stretch of stretches.sort((a, b) => a.from.localeCompare(b.from))) {
    const row = free.findIndex((day) => day <= stretch.from);
    stretch.row = row < 0 ? free.length : row;
    free[stretch.row] = addDays(stretch.from, Math.ceil(Math.max(daysBetween(stretch.from, stretch.to) + 1, labelDays)));
  }
  return stretches;
}

function pagesByDay(reading: BookReading[]): Map<Day, DayRead[]> {
  const days = new Map<Day, DayRead[]>();
  for (const book of reading) for (const day of book.days) days.set(day.day, [...(days.get(day.day) ?? []), { ...day, book }]);
  return days;
}

function lastDays(reading: BookReading[], n: number): { day: Day; pages: number }[] {
  const byDay = pagesByDay(reading);
  return Array.from({ length: n }, (_, index) => addDays(today(), index - n + 1)).map((day) => ({ day, pages: sum(byDay.get(day) ?? []) }));
}

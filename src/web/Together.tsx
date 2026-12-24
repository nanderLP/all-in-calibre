import type { Loaded } from "./App.tsx";
import type { Me, ReaderProgress, SharedReading } from "./api.ts";
import { addDays, dayName, formatDay, today, type Day } from "./dates.ts";
import { Bars, BookTitle, count, Cover, Meter, percent, sum } from "./parts.tsx";
import { useTint } from "./tint.ts";

type SharedBook = SharedReading["books"][number];

const BOOKS_SHOWN = 4;
const FINISHED_SHOWN = 3;

/** How far everyone is, side by side. Highlights stay out of it (docs/adr/0012). */
export function Together({ readers: { data: readers, error }, me, onRetry }: { readers: Loaded<ReaderProgress[]>; me: Me; onRetry: () => void }) {
  if (!readers) {
    if (!error) return <div className="wrap state muted" aria-busy="true">Loading everyone's progress…</div>;
    return (
      <div className="wrap state" role="alert">
        <h2>The progress can't be shown</h2>
        <p>{error} This page keeps trying.</p>
        <button className="btn btn--secondary" onClick={onRetry}>
          Try again now
        </button>
      </div>
    );
  }
  const others = readers.filter((reader) => reader.id !== me.id);
  const mine = readers.filter((reader) => reader.id === me.id);
  const both = sharedBooks([...mine, ...others]);
  return (
    <div className="wrap together">
      {error && <p className="hint">{error} This is what was here before.</p>}
      {both.length > 0 && (
        <section aria-labelledby="both">
          <h2 id="both">In the same book</h2>
          <ul className="both">
            {both.map((copies) => (
              <InBoth key={copies[0]!.book.bookId} copies={copies} me={me} />
            ))}
          </ul>
        </section>
      )}
      <div className="people">
        {[...mine, ...others].map((reader) => (
          <Person key={reader.id} reader={reader} isMe={reader.id === me.id} />
        ))}
      </div>
    </div>
  );
}

interface Copy {
  reader: ReaderProgress;
  book: SharedBook;
}

/** Library Books more than one Reader has started and at least one is still in, last read first. */
function sharedBooks(readers: ReaderProgress[]): Copy[][] {
  const copies = new Map<number, Copy[]>();
  for (const reader of readers) {
    for (const book of reader.reading?.books ?? []) {
      if (book.bookId !== null) copies.set(book.bookId, [...(copies.get(book.bookId) ?? []), { reader, book }]);
    }
  }
  const last = (copies: Copy[]) => copies.map(({ book }) => book.lastReadOn).sort().at(-1)!;
  return [...copies.values()].filter((copies) => copies.length > 1 && copies.some(({ book }) => !book.finished)).sort((a, b) => last(b).localeCompare(last(a)));
}

function InBoth({ copies, me }: { copies: Copy[]; me: Me }) {
  const { book } = copies[0]!;
  const { wash } = useTint(book.bookId);
  return (
    <li className="both__book" style={{ background: wash }}>
      <Cover book={book} />
      <div>
        <h3>
          <BookTitle book={book} />
        </h3>
        <dl>
          {copies.map(({ reader, book }) => (
            <div key={reader.id}>
              <dt>{reader.id === me.id ? "You" : reader.name}</dt>
              <dd>
                <Meter reading={book} />
                <span>{book.finished ? "Finished" : percent(book.progress)}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </li>
  );
}

function Person({ reader: { name, reading, error }, isMe }: { reader: ReaderProgress; isMe: boolean }) {
  const now = reading?.books.filter((book) => !book.finished) ?? [];
  const finished = reading?.books.filter((book) => book.finished) ?? [];
  const days = reading && lastDays(reading.days, 14);
  return (
    <section className="person" aria-label={isMe ? "You" : name}>
      <h2>
        {name}
        {isMe && <small> (you)</small>}
      </h2>
      {error && <p className="muted">{isMe ? error : "Their progress can't be loaded right now."}</p>}
      {!error && !reading && <p className="muted">{isMe ? <a className="link" href="#/account">Connect your e-reader</a> : "No e-reader connected yet."}</p>}
      {reading && days && (
        <>
          <p className="person__pace">
            <strong>{reading.streak > 0 ? `${count(reading.streak, "day")} in a row` : "No streak right now"}</strong>
            <span className="muted">{count(sum(days.slice(-7)), "page")} in 7 days</span>
          </p>
          <Bars days={days} height={48} />
          {now.length === 0 && <p className="muted">No book on the go.</p>}
          <ul>
            {now.slice(0, BOOKS_SHOWN).map((book, index) => (
              <li className="event" key={book.bookId ?? `${book.title}-${index}`}>
                <Cover book={book} />
                <div>
                  <h3>
                    <BookTitle book={book} />
                  </h3>
                  <Meter reading={book} />
                  <p className="small muted">
                    {percent(book.progress)}, {lastRead(book.lastReadOn)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          {finished.length > 0 && (
            <>
              <h3 className="person__done">Finished{reading.finishedThisYear > 0 && <span className="muted"> {reading.finishedThisYear} this year</span>}</h3>
              <ul className="person__finished">
                {finished.slice(0, FINISHED_SHOWN).map((book, index) => (
                  <li key={book.bookId ?? `${book.title}-${index}`}>
                    <span>
                      <BookTitle book={book} />
                    </span>
                    <span className="muted">{formatDay(book.finishedOn ?? book.lastReadOn)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

function lastRead(day: Day): string {
  const name = dayName(day);
  return name === "Today" || name === "Yesterday" ? name.toLowerCase() : `last on ${formatDay(day)}`;
}

function lastDays(read: { day: Day; pages: number }[], n: number): { day: Day; pages: number }[] {
  const pages = new Map(read.map(({ day, pages }) => [day, pages]));
  return Array.from({ length: n }, (_, index) => addDays(today(), index - n + 1)).map((day) => ({ day, pages: pages.get(day) ?? 0 }));
}

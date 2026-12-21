import { useEffect, useRef, useState } from "react";
import { api, type Job, type ReadingDirection } from "./api.ts";
import { BookPane, type BookPaneHandle } from "./BookPane.tsx";
import { EpubPane } from "./EpubPane.tsx";
import { readableFormat } from "./formats.ts";

/** Side-by-side Review of one Candidate against its Original. */
export function Review({ job, next }: { job: Job; next?: Job }) {
  const afterVerdict = () => (location.hash = next ? `#/review/${next.id}` : "#/import");
  const [direction, setDirection] = useState<ReadingDirection>(job.direction ?? "ltr");
  const [busy, setBusy] = useState(false);

  const verdict = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      afterVerdict();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="review">
      <div className="wrap review__bar">
        <div className="review__title">
          <a className="link" href="#/import">
            Back to import
          </a>
          <h1>{job.title ?? job.fileName}</h1>
          <p className="muted">{job.authors.join(", ")}</p>
        </div>
        <div className="review__actions">
          {job.kind === "comic" && (
            <div className="segmented" role="radiogroup" aria-label="Reading direction">
              {(["ltr", "rtl"] as const).map((value) => (
                <button key={value} role="radio" aria-checked={direction === value} onClick={() => setDirection(value)}>
                  {value === "ltr" ? "Left to right" : "Right to left (manga)"}
                </button>
              ))}
            </div>
          )}
          <button className="btn btn--secondary" disabled={busy} onClick={() => void verdict(() => api.reject(job.id))}>
            Reject EPUB
          </button>
          <button className="btn btn--primary" disabled={busy} onClick={() => void verdict(() => api.approve(job.id, direction))}>
            Approve EPUB
          </button>
        </div>
      </div>
      {job.kind === "comic" ? <ComicComparison job={job} direction={direction} /> : <TextComparison job={job} />}
    </div>
  );
}

function ComicComparison({ job, direction }: { job: Job; direction: ReadingDirection }) {
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);

  useEffect(() => void api.pageCount(job.id).then(setCount), [job.id]);

  const go = (delta: number) => setPage((current) => Math.min(Math.max(1, current + delta), Math.max(count, 1)));
  useArrowKeys((key) => go((key === "ArrowRight") === (direction === "ltr") ? 1 : -1));

  return (
    <>
      <div className="wrap panes">
        <Pane label="Original" format={job.format}>
          <img className="page-image" src={api.url.page(job.id, page)} alt={`Original page ${page}`} />
        </Pane>
        <Pane label="Candidate" format="EPUB">
          {direction !== job.direction && (
            <p className="pane__note">
              Approving rebuilds this EPUB to read {direction === "rtl" ? "right to left" : "left to right"}.
            </p>
          )}
          <EpubPane url={api.url.candidate(job.id)} page={page} />
        </Pane>
      </div>
      <div className="wrap pager" dir={direction}>
        <button className="btn btn--secondary" onClick={() => go(-1)} disabled={page <= 1}>
          Previous page
        </button>
        <span className="mono" dir="ltr">
          {page} / {count || "…"}
        </span>
        <button className="btn btn--secondary" onClick={() => go(1)} disabled={page >= count}>
          Next page
        </button>
      </div>
    </>
  );
}

function TextComparison({ job }: { job: Job }) {
  const original = useRef<BookPaneHandle>(null);
  const candidate = useRef<BookPaneHandle>(null);
  const readable = readableFormat([job.format]);
  const [fraction, setFraction] = useState(0);

  useArrowKeys((key) => {
    const pane = candidate.current;
    if (key === "ArrowRight") {
      pane?.next();
      original.current?.next();
    } else {
      pane?.prev();
      original.current?.prev();
    }
  });

  return (
    <>
      <div className="wrap panes">
        <Pane label="Original" format={job.format}>
          {readable ? (
            <BookPane ref={original} format={readable} url={api.url.original(job.id)} />
          ) : job.format === "PDF" ? (
            <iframe className="pdf" src={api.url.original(job.id)} title="Original PDF" />
          ) : (
            <div className="unviewable">
              <img src={api.url.cover(job.id)} alt="" onError={(event) => (event.currentTarget.hidden = true)} />
              <p>
                {job.format} files cannot be shown here. Page through the candidate on the right and check the text,
                pictures and chapters read as they should.
              </p>
              <a className="link" href={api.url.original(job.id)} download={job.fileName}>
                Download the original
              </a>
            </div>
          )}
        </Pane>
        <Pane label="Candidate" format="EPUB">
          <EpubPane ref={candidate} url={api.url.candidate(job.id)} onProgress={setFraction} />
        </Pane>
      </div>
      <div className="wrap pager">
        <button className="btn btn--secondary" onClick={() => (candidate.current?.prev(), original.current?.prev())}>
          Previous page
        </button>
        <label className="seek">
          <span className="sr-only">Position in the book</span>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(fraction * 1000)}
            onChange={(event) => {
              const value = Number(event.target.value) / 1000;
              setFraction(value);
              candidate.current?.seek(value);
              original.current?.seek(value);
            }}
          />
          <span className="mono">{Math.round(fraction * 100)}%</span>
        </label>
        <button className="btn btn--secondary" onClick={() => (candidate.current?.next(), original.current?.next())}>
          Next page
        </button>
      </div>
    </>
  );
}

function Pane({ label, format, children }: { label: string; format: string | null; children: React.ReactNode }) {
  return (
    <section className="pane" aria-label={label}>
      <p className="pane__label">
        {label} <span className="mono muted">{format}</span>
      </p>
      <div className="pane__body">{children}</div>
    </section>
  );
}

export function useArrowKeys(onKey: (key: "ArrowLeft" | "ArrowRight") => void) {
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") handler.current(event.key);
    };
    addEventListener("keydown", listener);
    return () => removeEventListener("keydown", listener);
  }, []);
}

import { useEffect, useRef, useState } from "react";
import { api, type Job } from "./api.ts";

const ACCEPT = ".epub,.kepub,.mobi,.azw,.azw3,.azw4,.prc,.pdb,.pdf,.docx,.odt,.rtf,.txt,.txtz,.fb2,.fbz,.htmlz,.html,.lit,.lrf,.djvu,.chm,.cbz,.cbr,.cb7,.cbc";
const WORKING = new Set(["queued", "processing", "approving"]);

export function Home({ jobs }: { jobs: Job[] }) {
  const review = jobs.filter((job) => job.status === "review");
  const working = jobs.filter((job) => WORKING.has(job.status));
  const finished = jobs.filter((job) => !WORKING.has(job.status) && job.status !== "review");

  return (
    <div className="wrap stack">
      <DropZone />
      {review.length > 0 && (
        <section className="block" aria-labelledby="review-heading">
          <div className="block__head">
            <h2 id="review-heading">
              Ready for review <span className="muted">{review.length}</span>
            </h2>
            <button className="btn btn--primary" onClick={() => void api.approveAll(review.map((job) => job.id))}>
              Approve all {review.length}
            </button>
          </div>
          <ul className="rows">
            {review.map((job) => (
              <Row key={job.id} job={job}>
                <a className="btn btn--secondary" href={`#/review/${job.id}`}>
                  Compare
                </a>
                <button className="btn btn--secondary" onClick={() => void api.reject(job.id)}>
                  Reject
                </button>
                <button className="btn btn--primary" onClick={() => void api.approve(job.id)}>
                  Approve
                </button>
              </Row>
            ))}
          </ul>
        </section>
      )}
      {working.length > 0 && (
        <section className="block" aria-labelledby="working-heading">
          <div className="block__head">
            <h2 id="working-heading">
              Working <span className="muted">{working.length}</span>
            </h2>
          </div>
          <ul className="rows">
            {working.map((job) => (
              <Row key={job.id} job={job} />
            ))}
          </ul>
        </section>
      )}
      {finished.length > 0 && (
        <section className="block" aria-labelledby="history-heading">
          <div className="block__head">
            <h2 id="history-heading">History</h2>
            <button className="btn btn--secondary" onClick={() => finished.forEach((job) => void api.dismiss(job.id))}>
              Clear history
            </button>
          </div>
          <ul className="rows">
            {finished.map((job) => (
              <Row key={job.id} job={job}>
                {job.status === "failed" && (
                  <button className="btn btn--secondary" onClick={() => void api.retry(job.id)}>
                    Try again
                  </button>
                )}
                <button className="icon-btn" aria-label={`Remove ${job.title ?? job.fileName} from history`} onClick={() => void api.dismiss(job.id)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              </Row>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DropZone() {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState<{ fileName: string; error: string }[]>([]);

  const send = async (files: File[]) => {
    if (files.length === 0) return;
    const result = await api.drop(files);
    setRejected(result.rejected);
  };

  // The whole window takes drops, so a book can land anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      depth++;
      setOver(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const over = (event: DragEvent) => event.preventDefault();
    const drop = (event: DragEvent) => {
      event.preventDefault();
      depth = 0;
      setOver(false);
      void send([...(event.dataTransfer?.files ?? [])]);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  return (
    <section className={`drop ${over ? "drop--over" : ""}`} aria-labelledby="drop-heading">
      <div className="drop__body">
        <h1 id="drop-heading">Add ebooks to your Calibre library</h1>
        <p className="lead measure">
          Drop EPUB, MOBI, AZW3, PDF, DOCX or comic archives anywhere on this page. The original goes into Calibre straight
          away; a clean EPUB follows once you approve it.
        </p>
        <div className="btn-row">
          <button className="btn btn--primary" onClick={() => input.current?.click()}>
            Choose files
          </button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(event) => {
            void send([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        {rejected.length > 0 && (
          <ul className="notice" role="alert">
            {rejected.map((item) => (
              <li key={item.fileName}>
                <span className="mono">{item.fileName}</span>: {item.error}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="drop__formats mono" aria-hidden="true">
        {["EPUB", "MOBI", "AZW3", "PDF", "DOCX", "FB2", "CBZ", "CBR"].map((format) => (
          <span key={format}>{format}</span>
        ))}
      </div>
    </section>
  );
}

function Row({ job, children }: { job: Job; children?: React.ReactNode }) {
  const [coverFailed, setCoverFailed] = useState(false);
  const live = job.status === "review" || WORKING.has(job.status);
  return (
    <li className={`row row--${job.status}`}>
      <div className="row__cover">
        {live && job.title && !coverFailed ? (
          <img src={`/api/jobs/${job.id}/cover`} alt="" loading="lazy" onError={() => setCoverFailed(true)} />
        ) : (
          <span className="mono">{job.format ?? extension(job.fileName)}</span>
        )}
      </div>
      <div className="row__text">
        <p className="row__title">{job.title ?? job.fileName}</p>
        <p className="row__meta">
          {job.authors.length > 0 && <span>{job.authors.join(", ")}</span>}
          {job.format && (
            <span className="mono">
              {job.format} → EPUB{job.kind === "comic" ? " · comic" : ""}
            </span>
          )}
        </p>
        <p className={`row__status status--${job.status}`}>
          {WORKING.has(job.status) && <span className="spinner" aria-hidden="true" />}
          {statusText(job)}
        </p>
      </div>
      {children && <div className="row__actions">{children}</div>}
    </li>
  );
}

function statusText(job: Job): string {
  switch (job.status) {
    case "queued":
      return "Waiting its turn";
    case "processing":
    case "approving":
      return job.step ?? "Working";
    case "review":
      return "Original is in the library. EPUB waits for your approval.";
    case "done":
      return "EPUB added to the library";
    case "rejected":
      return "EPUB discarded. The original stays in the library.";
    case "skipped":
      return job.error ?? "Already in the library";
    case "failed":
      return job.error ?? "Failed";
  }
}

function extension(fileName: string): string {
  return fileName.split(".").pop()?.toUpperCase() ?? "";
}

import { useState, type ReactNode } from "react";
import { api, type Job } from "./api.ts";
import { addDays, dayOf, formatDay, today } from "./dates.ts";
import { Close, count } from "./parts.tsx";

export const ACCEPT = ".epub,.kepub,.mobi,.azw,.azw3,.azw4,.kfx,.kfx-zip,.prc,.pdb,.pdf,.docx,.odt,.rtf,.txt,.txtz,.fb2,.fbz,.htmlz,.html,.lit,.lrf,.djvu,.chm,.cbz,.cbr,.cb7,.cbc";
const WORKING = new Set(["queued", "processing", "approving"]);
export const isWorking = (job: Job) => WORKING.has(job.status);

/** What needs a decision comes first and largest; everything else is a small tile below. */
export function Import({ jobs, onChoose }: { jobs: Job[]; onChoose: () => void }) {
  const review = jobs.filter((job) => job.status === "review");
  const failed = jobs.filter((job) => job.status === "failed");
  const working = jobs.filter(isWorking);
  const past = jobs.filter((job) => job.status === "done" || job.status === "rejected" || job.status === "skipped");

  return (
    <div className="wrap import">
      {review.length > 0 && (
        <section className="review-first" aria-labelledby="review-heading">
          <div className="review-first__head">
            <h1 id="review-heading">{count(review.length, "book")} to review</h1>
            {review.length > 1 && (
              <button className="btn btn--secondary" onClick={() => void api.approveAll(review.map((job) => job.id))}>
                Approve all
              </button>
            )}
          </div>
          <ul className="candidates">
            {review.map((job) => (
              <li className="candidate" key={job.id}>
                <a className="candidate__cover" href={`#/review/${job.id}`} tabIndex={-1} aria-hidden="true">
                  <JobCover job={job} />
                </a>
                <div className="candidate__text">
                  <h2>{nameOf(job)}</h2>
                  <p className="muted">{job.authors.join(", ")}</p>
                  <div className="candidate__actions">
                    <button className="btn btn--primary" onClick={() => void api.approve(job.id)}>
                      Approve
                    </button>
                    <a className="btn btn--secondary" href={`#/review/${job.id}`}>
                      Compare
                    </a>
                    <button className="quiet" onClick={() => void api.reject(job.id)}>
                      Reject
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="drop" aria-label="Add books">
        <p className="drop__title">
          Drop books anywhere, or{" "}
          <button className="link" onClick={onChoose}>
            choose files
          </button>
        </p>
        <p className="small muted">EPUB, MOBI, AZW3, PDF, DOCX, FB2, CBZ, CBR and more</p>
      </section>
      {failed.length + working.length + past.length > 0 && (
        <section aria-labelledby="recent-heading">
          <div className="recent__head">
            <h2 id="recent-heading">Recent</h2>
            {past.length > 0 && (
              <button className="link small" onClick={() => past.forEach((job) => void api.dismiss(job.id))}>
                Clear
              </button>
            )}
          </div>
          <ul className="tiles">
            {failed.map((job) => (
              <Tile key={job.id} job={job}>
                <span className="bad">{job.error ?? "Something went wrong"}</span>
                <button className="link" onClick={() => void api.retry(job.id)}>
                  Try again
                </button>
              </Tile>
            ))}
            {working.map((job) => (
              <Tile key={job.id} job={job}>
                {job.status === "queued" ? "Waiting its turn" : (job.step ?? "Working")}
              </Tile>
            ))}
            {past.map((job) => (
              <Tile key={job.id} job={job}>
                {outcome(job)}
              </Tile>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Tile({ job, children }: { job: Job; children: ReactNode }) {
  return (
    <li className="tile">
      <div className="tile__cover">
        <JobCover job={job} />
        {isWorking(job) ? (
          <span className="spinner" aria-hidden="true" />
        ) : (
          <Close label={`Remove ${nameOf(job)}`} onClick={() => void api.dismiss(job.id)} />
        )}
      </div>
      <p className="tile__title">{job.bookId === null ? nameOf(job) : <a href={`#/book/${job.bookId}`}>{nameOf(job)}</a>}</p>
      <p className="tile__note">{children}</p>
    </li>
  );
}

function JobCover({ job }: { job: Job }) {
  const [failed, setFailed] = useState(false);
  const cover = job.bookId !== null ? api.url.bookCover(job.bookId) : isWorking(job) && job.title ? api.url.cover(job.id) : null;
  return cover && !failed ? (
    <img key={cover} src={cover} alt="" loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <span className="job-format mono">{job.format ?? extension(job.fileName)}</span>
  );
}

const nameOf = (job: Job) => job.title ?? job.fileName;

function outcome(job: Job): string {
  if (job.status === "skipped") return "Already in your library";
  const added = `${job.status === "rejected" ? "EPUB rejected" : "Added"} ${when(job.updatedAt)}`;
  return job.status === "done" && job.error ? `${added}, locked by DRM` : added;
}

/** "at 14:05", "yesterday" or "on 9 Dec". */
function when(moment: string): string {
  const day = dayOf(moment);
  if (day === today()) return `at ${new Date(moment).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return day === addDays(today(), -1) ? "yesterday" : `on ${formatDay(day)}`;
}

function extension(fileName: string): string {
  return fileName.split(".").pop()?.toUpperCase() ?? "";
}

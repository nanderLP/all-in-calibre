import { lazy, Suspense, useEffect, useState } from "react";
import { subscribe, type Job } from "./api.ts";
import { Home } from "./Home.tsx";
const Review = lazy(() => import("./Review.tsx").then((module) => ({ default: module.Review })));

function reviewIdFromHash(): string | null {
  return /^#\/review\/(.+)$/.exec(location.hash)?.[1] ?? null;
}

export function App() {
  const [jobs, setJobs] = useState<Map<string, Job>>(new Map());
  const [reviewId, setReviewId] = useState(reviewIdFromHash);

  useEffect(() => subscribe(setJobs), []);
  useEffect(() => {
    const onHash = () => setReviewId(reviewIdFromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const all = [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const reviewing = reviewId ? jobs.get(reviewId) : undefined;
  const awaiting = all.filter((job) => job.status === "review");

  return (
    <>
      <header className="nav">
        <div className="wrap nav__row">
          <a className="wordmark" href="#/">
            <span className="mark" aria-hidden="true" />
            all-in-calibre
          </a>
          {awaiting.length > 0 && !reviewing && (
            <a className="link" href={`#/review/${awaiting[awaiting.length - 1]!.id}`}>
              {awaiting.length} to review
            </a>
          )}
        </div>
      </header>
      <main id="top">
        {reviewing?.status === "review" ? (
          <Suspense>
            <Review job={reviewing} next={awaiting.find((job) => job.id !== reviewing.id)} />
          </Suspense>
        ) : (
          <Home jobs={all} />
        )}
      </main>
    </>
  );
}

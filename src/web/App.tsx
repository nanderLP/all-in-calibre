import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Account } from "./Account.tsx";
import { api, subscribe, type BookReading, type CatalogueBook, type Job, type Me, type ReaderProgress, type Reading } from "./api.ts";
import { Import, ACCEPT, isWorking } from "./Import.tsx";
import { Library, NO_FILTERS, type Filters } from "./Library.tsx";
import { readableIn } from "./formats.ts";
import { ReadingPage } from "./Reading.tsx";
import { Close, count, Tooltip } from "./parts.tsx";
import { sharedFiles } from "./shared.ts";
import { Together } from "./Together.tsx";

const Review = lazy(() => import("./Review.tsx").then((module) => ({ default: module.Review })));
const Reader = lazy(() => import("./Reader.tsx").then((module) => ({ default: module.Reader })));

/** Something fetched: undefined while loading; after a failure, `error` says why and `data` is what was there before. */
export interface Loaded<T> {
  data?: T;
  error?: string;
}

const RETRY_MS = 5000;

/** `#/` is the start page: Reading, or the Library as long as no e-reader is connected. */
const PAGES = ["reading", "together", "library", "import", "account"] as const;
type Route = { view: "start" | (typeof PAGES)[number] } | { view: "book" | "read"; id: number } | { view: "review"; id: string };

function routeFromHash(): Route {
  const [view, id] = location.hash.replace(/^#\//, "").split("/");
  if ((view === "book" || view === "read") && /^\d+$/.test(id ?? "")) return { view, id: Number(id) };
  if (view === "review" && id) return { view, id };
  return { view: PAGES.find((page) => page === view) ?? "start" };
}

export function App({ me, onMe, onSignOut }: { me: Me; onMe: (me: Me) => void; onSignOut: () => void }) {
  const [route, setRoute] = useState(routeFromHash);
  const [jobs, setJobs] = useState<Map<string, Job>>();
  const [books, reloadBooks] = useLoaded<CatalogueBook[]>(api.books);
  const [reading, reloadReading] = useLoaded<Reading | null>(api.reading);
  const [readers, reloadReaders] = useLoaded<ReaderProgress[]>(api.readers);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const { toasts, toast, dismiss } = useToasts();
  const input = useRef<HTMLInputElement>(null);

  const [connected, setConnected] = useState(true);

  useEffect(() => subscribe((update) => setJobs((current) => update(current ?? new Map())), setConnected), []);
  const wasConnected = useRef(true);
  useEffect(() => {
    if (connected && !wasConnected.current) void Promise.all([reloadBooks(), reloadReading(), reloadReaders()]);
    wasConnected.current = connected;
  }, [connected, reloadBooks, reloadReading, reloadReaders]);
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  // A Job changes the Library when its book arrives and when its EPUB is added.
  const libraryState = [...(jobs?.values() ?? [])].map((job) => `${job.id}:${job.bookId}:${job.status === "done"}`).sort().join();
  const seen = useRef<string>(undefined);
  useEffect(() => {
    if (!jobs) return;
    if (seen.current !== undefined && seen.current !== libraryState) void reloadBooks().then(() => Promise.all([reloadReading(), reloadReaders()]));
    seen.current = libraryState;
  }, [jobs, libraryState, reloadBooks, reloadReading, reloadReaders]);
  const account = `${me.name} ${me.syncUsername}`;
  const wasAccount = useRef(account);
  useEffect(() => {
    if (wasAccount.current !== account) void Promise.all([reloadReading(), reloadReaders()]);
    wasAccount.current = account;
  }, [account, reloadReading, reloadReaders]);
  // The e-reader syncs while this page is in the background.
  useEffect(() => {
    const onShow = () => document.visibilityState === "visible" && void Promise.all([reloadBooks(), reloadReading(), reloadReaders()]);
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [reloadBooks, reloadReading, reloadReaders]);

  const all = useMemo(() => [...(jobs?.values() ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [jobs]);
  const awaiting = all.filter((job) => job.status === "review");

  const before = useRef<Map<string, Job>>(undefined);
  useEffect(() => {
    if (jobs && before.current) {
      for (const job of jobs.values()) {
        const was = before.current.get(job.id)?.status;
        if (!was || was === job.status) continue;
        const name = job.title ?? job.fileName;
        if (job.status === "review") toast({ text: `${name} is ready for review`, link: ["Compare", `#/review/${job.id}`] });
        if (job.status === "done") toast({ text: `${name} is in the library${job.error ? ", locked by DRM" : ""}`, link: ["Open", `#/book/${job.bookId}`] });
        if (job.status === "skipped") toast({ text: `${name} was already in the library`, link: ["Open", `#/book/${job.bookId}`] });
        if (job.status === "failed") toast({ text: `${name} failed: ${job.error}`, bad: true });
      }
    }
    before.current = jobs;
  }, [jobs, toast]);

  const send = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      // The Import view shows them arrive.
      if (!location.hash.startsWith("#/import")) toast({ text: files.length === 1 ? `Importing ${files[0]!.name}` : `Importing ${files.length} files`, link: ["Show", "#/import"] });
      const { rejected } = await api.drop(files);
      for (const { fileName, error } of rejected) toast({ text: `${fileName}: ${error}`, bad: true });
    },
    [toast],
  );
  // Sharing to the installed app loads the page anew. After signing in, this runs then.
  useEffect(() => {
    void (async () => {
      if (location.hash === "#/import/lost") {
        history.replaceState(null, "", "#/import");
        toast({ text: "The shared file didn't get here. Choose it on this page instead.", bad: true });
      }
      for (const { file, forget } of await sharedFiles()) {
        toast({ text: `Importing ${file.name}` });
        try {
          const { rejected } = await api.handIn([file]);
          await forget();
          for (const { fileName, error } of rejected) toast({ text: `${fileName}: ${error}`, bad: true });
        } catch {
          toast({ text: `${file.name} couldn't be sent. Open this page again to retry.`, bad: true });
        }
      }
    })().catch(console.error);
  }, [toast]);
  const choose = () => input.current?.click();

  const readings = useMemo(() => new Map(reading.data?.books.flatMap((book) => (book.bookId === null ? [] : [[book.bookId, book]])) ?? []) as Map<number, BookReading>, [reading.data]);
  const jobOf = useMemo(() => new Map([...all].reverse().flatMap((job) => (job.bookId !== null && (job.status === "review" || job.status === "approving") ? [[job.bookId, job]] : []))) as Map<number, Job>, [all]);

  const view = route.view === "start" ? (reading.data === null ? "library" : "reading") : route.view;
  const tab = { reading: "reading", together: "together", account: "account", library: "library", book: "library", read: "library", import: "import", review: "import" }[view];
  useScroll(view);
  const reviewing = route.view === "review" ? jobs?.get(route.id) : undefined;
  const over = useDropAnywhere(view !== "read" && reviewing?.status !== "review", send);

  let page;
  if (route.view === "read") {
    const book = books.data?.find((book) => book.id === route.id);
    const format = book ? readableIn(book) : books.data || books.error ? "EPUB" : undefined;
    page = !format ? (
      book && (
        <div className="wrap state">
          <h2>{book.title} can't be read here</h2>
          <p>{book.locked ? "It is locked by DRM." : "The browser can't show any of its files."}</p>
          <a className="btn btn--secondary" href={`#/book/${book.id}`}>
            Back to the book
          </a>
        </div>
      )
    ) : (
      <Suspense>
        <Reader key={route.id} owner={me.id} id={route.id} format={format} book={book} reading={readings.get(route.id)} />
      </Suspense>
    );
  } else if (reviewing?.status === "review") {
    page = (
      <Suspense>
        <Review key={reviewing.id} job={reviewing} next={awaiting.find((job) => job.id !== reviewing.id)} />
      </Suspense>
    );
  } else if (view === "import" || view === "review") {
    page = <Import jobs={all} onChoose={choose} />;
  } else if (view === "reading") {
    page = <ReadingPage canSync={me.canSync} reading={reading} books={books.data ?? []} jobOf={jobOf} onRetry={reloadReading} />;
  } else if (view === "together") {
    page = <Together readers={readers} me={me} onRetry={reloadReaders} />;
  } else if (view === "account") {
    page = <Account me={me} onMe={onMe} onSignOut={onSignOut} />;
  } else {
    page = (
      <Library
        books={books}
        readings={readings}
        readingError={reading.error}
        jobOf={jobOf}
        arriving={all.filter((job) => isWorking(job) && job.bookId === null)}
        openId={route.view === "book" ? route.id : null}
        filters={filters}
        onFilters={setFilters}
        onChoose={choose}
        onRetry={reloadBooks}
      />
    );
  }

  return (
    <>
      {view !== "read" && (
        <header className="nav">
          <div className="wrap nav__row">
            <a className="wordmark" href="#/" aria-label="all-in-calibre, start page">
              <span className="mark" aria-hidden="true" />
              <span className="wordmark__name">all-in-calibre</span>
            </a>
            <nav className="tabs" aria-label="Main">
              {(["reading", "together", "library", "import"] as const).map((name) => (
                <a key={name} className="tab" href={`#/${name}`} aria-current={tab === name ? "page" : undefined}>
                  {{ reading: "Reading", together: "Together", library: "Library", import: "Import" }[name]}
                  {name === "import" && awaiting.length > 0 && (
                    <span className="badge" aria-label={`${awaiting.length} waiting for review`}>
                      {awaiting.length}
                    </span>
                  )}
                </a>
              ))}
            </nav>
            <a className="account-link" href="#/account" aria-label={`Account of ${me.name}`} aria-current={tab === "account" ? "page" : undefined}>
              <span aria-hidden="true">{[...me.name][0]!.toUpperCase()}</span>
            </a>
          </div>
        </header>
      )}
      {!connected && view !== "read" && (
        <p className="offline" role="status">
          Your server can't be reached. {books.data ? "This is what it had last time." : "Trying again."}
        </p>
      )}
      <main>{page}</main>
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
      {over && (
        <div className="drop-over">
          <p>Drop to import</p>
        </div>
      )}
      <div className="toasts" role="status">
        {toasts.map((item) => (
          <div key={item.key} className={`toast ${item.bad ? "toast--bad" : ""}`}>
            <span>{item.text}</span>
            {item.link && <a href={item.link[1]}>{item.link[0]}</a>}
            {item.bad && <Close label="Dismiss" onClick={() => dismiss(item.key)} />}
          </div>
        ))}
      </div>
      <Tooltip />
      <p className="sr-only" role="status">{awaiting.length > 0 && `${count(awaiting.length, "book")} waiting for review`}</p>
    </>
  );
}

/** Loads once, again on demand, and every few seconds as long as it fails. */
function useLoaded<T>(load: () => Promise<T>): [Loaded<T>, () => Promise<void>] {
  const [state, setState] = useState<Loaded<T>>({});
  const reload = useCallback(
    () => load().then((data) => setState({ data }), (error: Error) => setState(({ data }) => ({ data, error: error.message }))),
    [load],
  );
  useEffect(() => void reload(), [reload]);
  useEffect(() => {
    if (!state.error) return;
    const timer = setTimeout(() => void reload(), RETRY_MS);
    return () => clearTimeout(timer);
  }, [state, reload]);
  return [state, reload];
}

interface Toast {
  key: number;
  text: string;
  link?: [label: string, href: string];
  /** Stays until dismissed. */
  bad?: boolean;
}

function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const dismiss = useCallback((key: number) => setToasts((current) => current.filter((item) => item.key !== key)), []);
  const toast = useCallback(
    (item: Omit<Toast, "key">) => {
      const key = next.current++;
      setToasts((current) => [...current.slice(-3), { ...item, key }]);
      if (!item.bad) setTimeout(() => dismiss(key), 6000);
    },
    [dismiss],
  );
  return { toasts, toast, dismiss };
}

/** Reading, Library and Import take Drops anywhere in the window. Returns whether files are being held over it. */
function useDropAnywhere(accepting: boolean, send: (files: File[]) => Promise<void>): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
    const enter = (event: DragEvent) => {
      if (!accepting || !hasFiles(event)) return;
      depth++;
      setOver(true);
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    // Also where Drops aren't taken: the browser would leave the app and open the file.
    const hold = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (!accepting) event.dataTransfer!.dropEffect = "none";
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      if (accepting) void send([...(event.dataTransfer?.files ?? [])]);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", hold);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", hold);
      removeEventListener("drop", drop);
    };
  }, [accepting, send]);
  return over;
}

/** Views start at the top, but the Library keeps its place while a book opens and closes in it, and an open book scrolls to itself. */
function useScroll(view: string): void {
  const place = view === "book" ? "library" : view;
  const last = useRef(place);
  useEffect(() => {
    if (last.current !== place && view !== "book") scrollTo(0, 0);
    last.current = place;
  }, [place, view]);
}

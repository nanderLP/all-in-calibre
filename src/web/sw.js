/**
 * Keeps the app usable when the server can't be reached (docs/adr/0010). The server always goes first: what
 * is kept here only answers when it doesn't. vite.config.ts fills in VERSION and FILES.
 */
const VERSION = "__VERSION__";
const FILES = __FILES__;

const APP = `app-${VERSION}`;
const DATA = "data";
const BOOKS = "books";
/** Files from the share sheet, until shared.ts has handed them in. */
const SHARED = "shared";
/** Books kept for reading, the last opened ones. */
const BOOKS_KEPT = 10;
/** A tailnet that is switched off doesn't refuse a connection, it stays silent. */
const PATIENCE_MS = 4000;
/** After one silence, kept answers go out at once for a while, or until the server is heard again. */
const SILENT_MS = 30_000;
let silentUntil = 0;

self.addEventListener("install", (event) => event.waitUntil(caches.open(APP).then((cache) => cache.addAll(FILES))));

self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (![APP, DATA, BOOKS, SHARED].includes(name)) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method === "POST" && origin === location.origin && pathname === "/share") return event.respondWith(takeShared(request));
  if (request.method !== "GET" || origin !== location.origin || request.headers.has("range")) return;

  if (/^\/api\/(me|readers|books|reading|books\/\d+|books\/\d+\/cover)$/.test(pathname)) event.respondWith(serverFirst(event, DATA));
  // Only what the reader opens: a download is a navigation, and may be of any size.
  else if (/^\/api\/books\/\d+\/files\/\w+$/.test(pathname) && request.mode !== "navigate") event.respondWith(serverFirst(event, BOOKS));
  // Signing in takes the server a while, and only it can answer.
  else if (pathname.startsWith("/api/") || pathname.startsWith("/oauth/")) return;
  else if (request.mode === "navigate") event.respondWith(serverFirst(event, APP, "/"));
  else if (pathname.startsWith("/assets/")) event.respondWith(caches.match(request, { cacheName: APP }).then((kept) => kept ?? fetch(request)));
  // Such as a picture missing from a book, which must not hold up the page it is on.
  else event.respondWith(caches.match(request, { cacheName: APP }).then((kept) => kept ?? fetch(request, { signal: AbortSignal.timeout(PATIENCE_MS) })));
});

/**
 * Something shared to the installed app arrives as a form (docs/adr/0015). The page hands the files in, because
 * it knows who is signed in and can ask them to.
 */
async function takeShared(request) {
  let kept = 0;
  try {
    const files = (await request.formData()).getAll("files").filter((value) => value instanceof File && value.size > 0);
    const cache = await caches.open(SHARED);
    for (const file of files) {
      await cache.put(`/share/${crypto.randomUUID()}`, new Response(file, { headers: { "x-name": encodeURIComponent(file.name), "x-shared-at": String(Date.now()) } }));
      kept++;
    }
  } catch (error) {
    // The device may be full.
    console.error(error);
  }
  return Response.redirect(kept ? "/#/import" : "/#/import/lost", 303);
}

/** The server's answer, or the kept one (`as`) when there is no answer in time. */
async function serverFirst(event, cacheName, as = event.request) {
  const cache = await caches.open(cacheName);
  const answer = fetch(event.request).then((response) => {
    silentUntil = 0;
    // The app's own files are kept as one set, at install.
    if (response.status === 200 && cacheName !== APP) event.waitUntil(keep(cache, cacheName, event.request, response.clone()));
    return response;
  });
  const kept = await cache.match(as);
  if (!kept) return answer;
  const quiet = answer.catch(() => kept);
  if (Date.now() < silentUntil) return kept;
  let timer;
  const silence = new Promise((resolve) => {
    timer = setTimeout(() => {
      silentUntil = Date.now() + SILENT_MS;
      resolve(kept);
    }, PATIENCE_MS);
  });
  return Promise.race([quiet, silence]).finally(() => clearTimeout(timer));
}

async function keep(cache, cacheName, request, response) {
  try {
    if (cacheName !== BOOKS) return await cache.put(request, response);
    await cache.delete(request);
    await cache.put(request, response);
    const books = await cache.keys();
    for (const old of books.slice(0, -BOOKS_KEPT)) await cache.delete(old);
  } catch {
    // The connection broke halfway, or the device is full: the app works without the copy.
  }
}

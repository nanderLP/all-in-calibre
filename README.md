# all-in-calibre

One page for your books: what you read on your e-reader, everything in your Calibre library, and a place to drop new files.

- **Reading** is the start page. It shows the book you're in and your streak, a calendar with a timeline of each day beside it, and all your reading on one long axis that scrolls back in time. The data comes from [CrossPoint Sync](https://github.com/crosspoint-reader/crosspoint-sync); without it the app starts on the library.
- **Library** shows every book with its cover, newest first or by title or author. Search, filter by series, tag, format or author, open a book for its details and downloads, or read it in the browser (EPUB, AZW3 or MOBI). The browser keeps its own place and offers to go to your e-reader's.
- **Import** lists what you dropped and what waits for review. You can drop files anywhere on these three pages.

## Import

Drop any ebook file and it lands in your library: the original straight away, and a clean, full-quality EPUB once you approve it in a side-by-side review.

- **EPUBs** go in as they are, without a review. Set `NORMALISE_EPUBS=true` to have them cleaned up and reviewed too.
- **Text books** (MOBI, AZW3, PDF, DOCX, FB2, …) become EPUB 3 through Calibre's converter, keeping fonts and images at full resolution.
- **Comics and manga** (CBZ, CBR, CB7, image-only PDFs) become fixed-layout EPUBs built from the original page images, byte for byte, in the right reading direction. CBR and CB7 are repacked losslessly into CBZ, which is kept as the original.
- **Metadata** comes from the file (including `ComicInfo.xml`), with gaps filled from an online lookup.
- **Duplicates**: a book already in the library as EPUB is skipped; one that is there in another format gains the new format.
- **DRM-locked files** are refused, unless a Calibre plugin you installed unlocks them.

## Run it

You need a Calibre content server started with `--enable-auth` and a user that may write. A server without auth accepts writes only from localhost (see `docs/adr/0002`).

```sh
# on the Calibre machine: add a write user, then serve with auth
calibre-server --manage-users -- add all-in-calibre <password>
calibre-server --enable-auth <library-folder>
```

```sh
CALIBRE_URL='http://calibre.your-tailnet.ts.net:8080/#Calibre_Library' \
CALIBRE_USERNAME=all-in-calibre CALIBRE_PASSWORD=<password> \
docker compose up -d --build
```

The image gets the latest Calibre when it is built. Docker caches that, so to update Calibre rebuild with `docker compose build --pull --no-cache`.

The app listens on port 3000 with no login of its own: keep it on your tailnet.

| Variable | Default | |
|---|---|---|
| `CALIBRE_URL` | (required) | Content server URL; after `#` comes the library id (its folder name, spaces as `_`). |
| `CALIBRE_USERNAME`, `CALIBRE_PASSWORD` | | The write user. |
| `FETCH_METADATA` | `true` | Look up missing metadata and covers online. |
| `NORMALISE_EPUBS` | `false` | Build a clean EPUB from dropped EPUBs too, and ask for a review. |
| `CROSSPOINT_URL` | | Your CrossPoint Sync server, e.g. `http://crosspoint:8080`. Leave empty to go without the reading view. |
| `CROSSPOINT_USERNAME`, `CROSSPOINT_PASSWORD` | | Your CrossPoint Sync account. The app only reads from it. |

Volumes: `/data` holds jobs and files waiting for review; `/config` is Calibre's config folder. Install Calibre plugins into it with `docker compose exec app calibre-customize -a <plugin.zip>`; file type plugins run on every drop.

### Install it on a phone or computer

Browsers only install the app fully over HTTPS. On the machine that runs it, Tailscale can provide that inside your tailnet (HTTPS certificates must be turned on for the tailnet):

```sh
tailscale serve --bg 3000
```

Open the `https://` address it prints, then choose "Install app", or on an iPhone Share and "Add to Home Screen". The installed app also opens when the server can't be reached, with the library as it was and the last ten books you opened in the reader (`docs/adr/0010`).

## API

The web UI uses this API; so can scripts and phone shortcuts.

| | |
|---|---|
| `POST /api/drops` | Multipart, one or more files in field `files`. `202 {jobs, rejected}`. |
| `GET /api/jobs` | All jobs, newest first. |
| `GET /api/events` | Server-sent events: each changed job, or `{id, removed: true}`. |
| `POST /api/jobs/:id/approve` | Optional body `{"direction": "ltr" \| "rtl"}` for comics. |
| `POST /api/jobs/approve` | Bulk: `{"ids": [...]}`. |
| `POST /api/jobs/:id/reject` | Keep only the original. |
| `POST /api/jobs/:id/retry` | Re-run a failed job. |
| `DELETE /api/jobs/:id` | Remove a finished job from the history. |
| `GET /api/jobs/:id/{original,candidate,cover,pages/:n}` | Files for the review. |
| `GET /api/books?q=` | Library books, newest first. With `q`, those with every word in their title, authors, series or tags. |
| `GET /api/books/:id` | One book, with its description (HTML from outside, don't trust it) and files. |
| `GET /api/books/:id/cover?size=small` | The cover; leave out `size` for the full one. |
| `GET /api/books/:id/files/:format` | Download a format, e.g. `EPUB`. |
| `GET /api/reading?tz=` | Progress, reading days and highlights per book. `tz` is `Date#getTimezoneOffset()`. `null` without CrossPoint Sync. |

When Calibre or CrossPoint Sync can't be reached or refuses the login, their endpoints answer `502 {error}`.

```sh
curl -F files=@book.mobi http://localhost:3000/api/drops
```

## Develop

```sh
pnpm install
pnpm dev        # app on :3000 plus a throwaway calibre-server on :8080 (user writer/writer) and CrossPoint Sync
pnpm dev:web    # Vite with hot reload on :5173, proxying /api to :3000
pnpm test       # end to end against the throwaway servers
pnpm typecheck
```

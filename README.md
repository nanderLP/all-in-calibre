# all-in-calibre

One page for the books of a household: what each of you reads on your e-reader, everything in your shared Calibre library, and a place to drop new files. Everyone signs in with their atproto account, for example a Bluesky one.

- **Reading** is the start page. It shows the book you're in and your streak, a calendar with a timeline of each day beside it, and all your reading on one long axis that scrolls back in time. The data comes from [CrossPoint Sync](https://github.com/crosspoint-reader/crosspoint-sync); without it the app starts on the library.
- **Together** shows how far everyone is: what they are reading, their streak and pages, and the books you are in at the same time. Highlights and notes stay private.
- **Library** shows every book with its cover, newest first or by title or author. Search, filter by series, tag, format or author, open a book for its details and downloads, or read it in the browser (EPUB, AZW3 or MOBI). The browser keeps its own place and offers to go to your e-reader's.
- **Import** lists what you dropped and what waits for review. You can drop files anywhere on these pages.

## Import

Drop any ebook file and it lands in your library: the original straight away, and a clean, full-quality EPUB once you approve it in a side-by-side review.

- **EPUBs** go in as they are, without a review. Set `NORMALISE_EPUBS=true` to have them cleaned up and reviewed too.
- **Text books** (MOBI, AZW3, PDF, DOCX, FB2, …) become EPUB 3 through Calibre's converter, keeping fonts and images at full resolution.
- **Comics and manga** (CBZ, CBR, CB7, image-only PDFs) become fixed-layout EPUBs built from the original page images, byte for byte, in the right reading direction. CBR and CB7 are repacked losslessly into CBZ, which is kept as the original.
- **Metadata** comes from the file (including `ComicInfo.xml`), with gaps filled from an online lookup.
- **Duplicates**: a book already in the library as EPUB is skipped; one that is there in another format gains the new format.
- **DRM-locked files** are kept as they are and marked. The app doesn't remove the lock, so they can't be converted or read in the browser; download them to open them with the shop's own app or on an e-reader signed in to your account there.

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
PUBLIC_URL=https://books.example.com \
docker compose up -d --build
```

The image gets the latest Calibre when it is built. Docker caches that, so to update Calibre rebuild with `docker compose build --pull --no-cache`.

The app listens on port 3000. Put a reverse proxy with HTTPS in front of it: signing in needs `PUBLIC_URL` to be that HTTPS address, reachable from the internet, because the servers of people's accounts read `/oauth/client-metadata.json` from it. On your own machine, `http://127.0.0.1:3000` works too (not `localhost`).

### Let people in

There is no sign-up. Add each person, yourself first, with the handle of their atproto account:

```sh
docker compose exec app node src/server/cli.ts add Anna anna.bsky.social
docker compose exec app node src/server/cli.ts list
docker compose exec app node src/server/cli.ts remove Anna
```

The app keeps the account's permanent id, so a new handle changes nothing. `add` for someone who is already there gives them another account and ends their sessions. People from the time of passkeys need this once (`docs/adr/0016`). With `SYNC_USERNAME` and `SYNC_PASSWORD` set (`exec -e ...`) it also connects their CrossPoint Sync login; otherwise they enter it under Account.

E-readers don't sign in here. They sync and download books (OPDS) through CrossPoint Sync, with each person's own login there.

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | (required) | The address you open the app at. `compose.yaml` sets `http://127.0.0.1:3000`. |
| `CALIBRE_URL` | (required) | Content server URL; after `#` comes the library id (its folder name, spaces as `_`). |
| `CALIBRE_USERNAME`, `CALIBRE_PASSWORD` | | The write user. |
| `FETCH_METADATA` | `true` | Look up missing metadata and covers online. |
| `NORMALISE_EPUBS` | `false` | Build a clean EPUB from dropped EPUBs too, and ask for a review. |
| `CROSSPOINT_URL` | | Your CrossPoint Sync server, e.g. `http://crosspoint:8080`. Leave empty to go without the reading view. |
| `CROSSPOINT_PUBLIC_URL` | `CROSSPOINT_URL` | Its address for the e-readers, shown under Account. |

Volumes: `/data` holds jobs, files waiting for review, and who can sign in along with their sync logins (`readers.db`), so keep backups of it private; `/config` is Calibre's config folder. Install Calibre plugins into it with `docker compose exec app calibre-customize -a <plugin.zip>`; file type plugins run on every drop.

### Install it on a phone or computer

Open the app over HTTPS, then choose "Install app", or on an iPhone Share and "Add to Home Screen". The installed app also opens when the server can't be reached, with the library as it was and the last ten books you opened in the reader (`docs/adr/0010`).

### Share books from Android

Install the app with Chrome, then share an ebook file from another app and pick "Books". If you aren't signed in, the file waits on the phone until you are (`docs/adr/0015`). An app installed before this existed gets it when Chrome updates it, or straight away when you install it again.

### Share books from an iPhone

iPhones don't let web apps into the share sheet, but a Shortcut can hand files to this one. Under Account, "Make an upload key" shows the steps (`docs/adr/0014`). A shared file can be up to 500 MB.

## API

`POST /api/share` takes files from anything that can't sign in, such as an iPhone Shortcut: multipart, with the header `Authorization: Bearer <upload key>`. It answers in plain text. Each person makes their own key under Account; it opens nothing else.

The web UI uses the rest of this API. Every other request needs the session cookie of a Reader who signed in, and changes must come from `PUBLIC_URL` (the `Origin` header).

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
| `GET /api/reading?tz=` | Progress, reading days and highlights per book. `tz` is `Date#getTimezoneOffset()`. `null` without an e-reader. |
| `GET /api/readers?tz=` | Everyone's progress, without highlights. |
| `GET /api/me` | Who is signed in, and with which account. |

When Calibre or CrossPoint Sync can't be reached or refuses the login, their endpoints answer `502 {error}`.

## Develop

```sh
pnpm install
pnpm dev        # app on :3000 plus a throwaway calibre-server on :8080 (user writer/writer) and CrossPoint Sync
pnpm dev:web    # Vite with hot reload on :5173, proxying /api to :3000
pnpm test       # end to end against the throwaway servers
pnpm typecheck
```

To get into `pnpm dev`: `docker compose -f compose.yaml -f compose.dev.yaml exec app node src/server/cli.ts add me <your handle>`, then open http://127.0.0.1:3000.

# all-in-calibre

Drop any ebook file onto a web page and it lands in your Calibre library: the original straight away, and a clean, full-quality EPUB once you approve it in a side-by-side review.

- **Text books** (EPUB, MOBI, AZW3, PDF, DOCX, FB2, …) become EPUB 3 through Calibre's converter, keeping fonts and images at full resolution.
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

The app listens on port 3000 with no login of its own: keep it on your tailnet.

| Variable | Default | |
|---|---|---|
| `CALIBRE_URL` | (required) | Content server URL; after `#` comes the library id (its folder name, spaces as `_`). |
| `CALIBRE_USERNAME`, `CALIBRE_PASSWORD` | | The write user. |
| `FETCH_METADATA` | `true` | Look up missing metadata and covers online. |

Volumes: `/data` holds jobs and files waiting for review; `/config` is Calibre's config folder. Install Calibre plugins into it with `docker compose exec app calibre-customize -a <plugin.zip>`; file type plugins run on every drop.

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

```sh
curl -F files=@book.mobi http://localhost:3000/api/drops
```

## Develop

```sh
pnpm install
pnpm dev        # app on :3000 plus a throwaway calibre-server on :8080 (user writer/writer)
pnpm dev:web    # Vite with hot reload on :5173, proxying /api to :3000
pnpm test       # end to end against the throwaway server
pnpm typecheck
```

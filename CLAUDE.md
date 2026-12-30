# all-in-calibre

Domain language: `GLOSSARY.md`. Decisions and their reasons: `docs/adr/`. Read both before changing behaviour.

## Gotchas

- Node runs the server's TypeScript directly (type stripping): erasable syntax only, relative imports end in `.ts`. `pnpm typecheck` checks server and web.
- Calibre is not on the host. Anything calling Calibre runs in Docker: `pnpm dev` (app + a throwaway calibre-server on :3000/:8080 + a throwaway CrossPoint Sync), `pnpm test` (end to end against those servers).
- Calibre runs as the non-root `node` user: its metadata lookup embeds Chromium, which refuses to run as root.
- `fetch-ebook-metadata` hangs when started from inside `calibre-debug`, so `calibre.ts` runs the lookup and `calibre_helper.py` only reads and merges metadata.
- Every `/api` route needs a session except those above the "needs a session" line in `http.ts`: signing in, and `/api/share`, which takes a Drop Key (`docs/adr/0014`); `test/readers.test.ts` lists them. It runs on the host without Docker: `node --test test/readers.test.ts`.
- What Readers see of each other is picked field by field in `together.ts` (`docs/adr/0012`).
- A Content-Security-Policy in `http.ts` keeps scripts inside books from running (`docs/adr/0009`). `pnpm dev:web` doesn't send it.
- Calibre ignores `ComicInfo.xml`; `calibre_helper.py` reads it for CBZs.

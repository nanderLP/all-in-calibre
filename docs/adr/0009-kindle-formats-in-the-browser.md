# Kindle books are shown with foliate-js, under a Content-Security-Policy

AZW3 and MOBI files open in the browser: next to their Candidate in a Review, and in the reader for Library Books that have no EPUB. A Review could only show the cover of such an Original before, which left nothing to compare. [foliate-js](https://github.com/johnfactotum/foliate-js) reads and renders them; EPUBs stay with epub.js.

Books can contain scripts, and foliate-js cannot contain them: it shows a book's pages in this app's own origin, in a frame that has to allow scripts because of a WebKit bug. Such a script would act as the Reader who is signed in: it could approve, reject and import, and read their sync login. The server therefore sends a Content-Security-Policy with every page that allows only the app's own script files. Scripts and event handlers in a book do not run, and a book cannot load anything from other servers.

## Consequences

The policy must stay in place for as long as foliate-js is used: never add `'unsafe-inline'`, `blob:` or `data:` to `script-src`. Inline scripts in `index.html` do not run either.

`pnpm dev:web` serves the web app through Vite, which does not send the policy. Open only trusted books there.

foliate-js promises no stable interface. The few parts in use are typed in `src/web/foliate.d.ts`.

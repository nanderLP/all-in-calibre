# The app is the central books page

The app started as an import tool next to Calibre's own web page. It now also shows the Library, what the reader read on their e-reader, and the books themselves, because that was spread over three pages that didn't know about each other. Reading is the start page; the Library and Import are the other two views. Editing and deleting Library Books stays in Calibre's own UI, which covers them.

The browser only talks to this app. The app talks to Calibre and CrossPoint Sync with the logins it holds, and passes covers and files on as they stream in, so no login reaches the browser.

## Consequences

Library reads for browsing go through the content server's JSON API (`/ajax/*`, `/get/*`), as starting `calibredb` for every request takes seconds. This replaces the "all reads" part of [0002](0002-calibredb-against-content-server.md); writes and the search for a Match stay with `calibredb`. The JSON API has no stability promise, so the end-to-end tests check it against a real server.

The whole Library is loaded at once and searched in the browser. That is right for a personal library; one with many thousands of books would need paging.

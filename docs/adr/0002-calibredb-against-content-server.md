# Talk to the Library through calibredb against the content server

All Library reads and writes go through `calibredb --with-library <content-server-url>`, shipped in the image. The only HTTP write path into a Calibre content server is its undocumented `/cdb/*` endpoints; calibredb is the client Calibre maintains for them, and the image needs Calibre anyway for `ebook-convert`. Mounting the library directory was rejected because the content server writes to it concurrently.

## Consequences

A content server without authentication is read-only to every client except localhost (`--enable-local-write` covers only loopback), so the server needs `--enable-auth` and a user with write access, given to the app as `CALIBRE_USERNAME`/`CALIBRE_PASSWORD`.

# The app can be installed, and keeps a copy for when the server is away

all-in-calibre is a web app that can be installed on a phone or computer. A service worker (`src/web/sw.js`) keeps the app itself, the last list of Library Books, the reading data, covers that were shown, and the last ten books opened in the reader. Reading on the way, with the tailnet switched off, is when a phone needs them.

The server always goes first. The copy only answers when the server fails, or stays silent for four seconds: a tailnet that is off doesn't refuse connections, it never answers. After one silence the copy answers at once for half a minute. The page says when the server can't be reached.

Drops, Jobs and Reviews need the server and are never kept.

## Consequences

Browsers only allow service workers over HTTPS and on localhost. Over plain HTTP the app works as before, without the copy.

Whoever can use the browser profile can open the kept books, as long as the Reader is signed in. Signing out removes the copy, and so does a session the server no longer accepts; without the server the app can't tell that a session is over.

`pnpm dev:web` has no service worker.

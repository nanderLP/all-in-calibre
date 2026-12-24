# CrossPoint Sync is only read

_Each Reader has their own login there since [0011](0011-passkeys-and-invites.md)._

Reading Progress, Reading Days and Highlights come from the reader's CrossPoint Sync server, and the app never writes to it. The e-reader is where most reading happens, and a place sent from the browser could move it to the wrong page: the two measure a book differently, and an exact position needs the e-reader's own format. So the browser keeps its own place, and offers to go to the e-reader's.

## Consequences

CrossPoint knows a book by a hash of its file, which changes whenever Calibre rewrites the file. Books are matched to the Library by title and author instead, as for a Match; a book synced without a title is matched by its file name. A book read under another title than the Library's shows up without a cover.

Pages are CrossPoint's estimate: progress times the length of the printed book.

# Locked Books are kept, and marked

A Drop locked by DRM used to fail. It now goes into the Library as it is, so the Library holds everything the Readers bought. The app does not remove the lock. That leaves nothing to convert, review or show in the browser, so a Locked Book only offers its download.

It carries the tag `DRM` in Calibre. A tag needs no storage of our own, and it also shows in Calibre and in the OPDS catalogue, where a Reader would otherwise download a book their e-reader can't open.

## Consequences

A Library Book is locked as a whole. When a readable file of the same work is dropped later, it becomes a Library Book of its own beside the Locked Book, which can then be deleted in Calibre. The other way round, a locked file of a work that is already there to read is skipped.

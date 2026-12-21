# all-in-calibre

The reader's page for their books: what they read, the Calibre library they own, and the way new ebook files get into it as clean, readable EPUBs.

## Intake

**Drop**:
One file handed to the app by the reader, through the web UI or the API.
_Avoid_: upload, import, submission

**Job**:
The record of one Drop's journey from arrival to its final outcome.
_Avoid_: task, process

**Original**:
The file as the reader dropped it (or, for comics, its lossless CBZ repack). Always kept.
_Avoid_: source file, input

## Books

**Text Book**:
A book whose content is reflowable text (EPUB, MOBI, AZW3, DOCX, text PDF…).
_Avoid_: novel, document

**Comic**:
A book whose content is a sequence of page images (CBZ, CBR, CB7, image-only PDF). Manga is a Comic.
_Avoid_: graphic novel, image book

**Reading Direction**:
Whether a Comic's pages turn left-to-right or right-to-left.
_Avoid_: page progression, RTL mode

**Locked Book**:
A Drop whose content is protected by DRM and cannot be read.
_Avoid_: encrypted book, protected file

## Library

**Library**:
The reader's Calibre library, reached through its content server.
_Avoid_: calibre, database, collection

**Library Book**:
One entry in the Library, which may hold several formats of the same work.
_Avoid_: record, entry, title

**Match**:
An existing Library Book that a Drop is judged to be the same work as.
_Avoid_: duplicate, collision

## Review

**Candidate**:
The normalised EPUB built from an Original, waiting for the reader's verdict.
_Avoid_: preview, draft, converted file

**Normalisation**:
Turning an Original into a Candidate without lowering its quality: structure, styles, metadata, cover and contents cleaned; fonts and images kept.
_Avoid_: optimisation, compression, conversion (when meaning the whole step)

**Review**:
The reader comparing a Candidate against its Original and approving or rejecting it.
_Avoid_: check, QA, verification

**Approve**:
The verdict that adds the Candidate as the EPUB of the Library Book.

**Reject**:
The verdict that discards the Candidate and leaves the Library Book with only its Original.

## Reading

**Reading Progress**:
How far into a book the e-reader is, as a share of the whole.
_Avoid_: position (that is an exact spot in a file), percentage

**Reading Day**:
A calendar day, where the reader is, on which the e-reader synced a book. It has the pages read that day.
_Avoid_: session, activity

**Highlight**:
A passage the reader marked on the e-reader, with an optional note.
_Avoid_: clipping, annotation, quote

**Streak**:
Reading Days in a row, up to today or yesterday.

# Files only: the app never fetches books

The app accepts ebook files and nothing else. ISBN, title and URL lookups were considered and dropped: without a source for the actual file they only produce empty "wanted" entries, and sourcing files from shadow libraries is out of scope. Metadata enrichment of a dropped file is still done.

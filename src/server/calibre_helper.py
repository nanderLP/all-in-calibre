"""Bits of Calibre that have no CLI. Run with: calibre-debug -e calibre_helper.py <command> ..."""

import json
import os
import re
import shutil
import sys
import zipfile
from xml.etree import ElementTree

from calibre.customize.ui import run_plugins_on_import
from calibre.ebooks.metadata import authors_to_string
from calibre.ebooks.metadata.meta import get_metadata, metadata_from_filename
from calibre.ebooks.metadata.opf2 import OPF, metadata_to_opf

UNKNOWN = {"unknown", ""}


def plugins(path, out_dir):
    """Runs the reader's installed file type plugins (if any) on a file; prints the resulting path."""
    result = run_plugins_on_import(path) or path
    if result != path:
        # Calibre deletes its temporary files when this process ends.
        result = shutil.copy(result, os.path.join(out_dir, "plugins" + os.path.splitext(result)[1]))
    print(json.dumps({"path": result}))


def read(path, fmt, out_opf, out_cover, locked_tag=None):
    """Writes the file's own metadata as OPF (and its cover, if it has one); prints its identity."""
    try:
        with open(path, "rb") as f:
            mi = get_metadata(f, fmt)
    except Exception:
        if not locked_tag:
            raise
        mi = metadata_from_filename(os.path.basename(path))  # The lock can cover the metadata too.
    if locked_tag:
        mi.tags = sorted(set(mi.tags or []) | {locked_tag})
    if fmt == "cbz":
        apply_comic_info(mi, path)
    has_cover = bool(mi.cover_data and mi.cover_data[1])
    if has_cover:
        with open(out_cover, "wb") as f:
            f.write(mi.cover_data[1])
    write(mi, out_opf, has_cover)


def merge_opf(own_opf, fetched_opf, out_opf):
    """Fills the gaps in our own OPF from a fetched one; prints the merged identity."""
    mi = OPF(own_opf).to_book_metadata()
    merge(mi, OPF(fetched_opf).to_book_metadata())
    write(mi, out_opf, None)


def write(mi, out_opf, has_cover):
    mi.languages = [l for l in (mi.languages or []) if l not in ("C", "und")]
    with open(out_opf, "wb") as f:
        f.write(metadata_to_opf(mi))
    print(json.dumps({
        "title": mi.title,
        "authors": list(mi.authors or []),
        "isbn": mi.isbn or None,
        "language": (mi.languages or [None])[0],
        "tags": list(mi.tags or []),
        "hasCover": has_cover,
    }))


def apply_comic_info(mi, path):
    """Reads the ComicInfo.xml that manga and comic tools embed in CBZs; Calibre ignores it."""
    with zipfile.ZipFile(path) as archive:
        name = next((n for n in archive.namelist() if n.lower().rsplit("/", 1)[-1] == "comicinfo.xml"), None)
        if not name:
            return
        root = ElementTree.fromstring(archive.read(name))
    info = {child.tag: (child.text or "").strip() for child in root}
    series, number = info.get("Series"), info.get("Number")
    title = info.get("Title") or (f"{series} {number}" if series and number else series)
    if title:
        mi.title = title
    writers = [w.strip() for w in re.split(r"[,;]", info.get("Writer", "")) if w.strip()]
    if writers:
        mi.authors = writers
    if series:
        mi.series = series
        try:
            mi.series_index = float(number)
        except (TypeError, ValueError):
            pass
    if info.get("LanguageISO"):
        from calibre.utils.localization import canonicalize_lang
        lang = canonicalize_lang(info["LanguageISO"])
        if lang:
            mi.languages = [lang]
    if info.get("Summary"):
        mi.comments = info["Summary"]
    if info.get("Publisher"):
        mi.publisher = info["Publisher"]
    tags = [t.strip() for t in re.split(r"[,;]", f'{info.get("Genre", "")},{info.get("Tags", "")}') if t.strip()]
    if info.get("Manga", "").startswith("Yes"):
        tags.append("Manga")
    if tags:
        mi.tags = sorted(set(mi.tags or []) | set(tags))


def merge(mi, fetched):
    """The file's own metadata wins; the lookup only fills what the file leaves empty."""
    if not mi.title or mi.title.lower() in UNKNOWN:
        mi.title = fetched.title
    if not mi.authors or authors_to_string(mi.authors).lower() in UNKNOWN:
        mi.authors = fetched.authors
    for field in ("publisher", "pubdate", "comments", "series", "series_index", "rating"):
        if mi.is_null(field) and not fetched.is_null(field):
            mi.set(field, fetched.get(field))
    if fetched.tags:
        mi.tags = sorted(set(mi.tags or []) | set(fetched.tags))
    if fetched.languages and not mi.languages:
        mi.languages = fetched.languages
    ids = dict(fetched.get_identifiers())
    ids.update(mi.get_identifiers())
    mi.set_identifiers(ids)


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    {"plugins": plugins, "read": read, "merge": merge_opf}[command](*args)

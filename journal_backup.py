"""Portable snapshots of the saved journal, including image data and relationships."""
import json
import re
import sqlite3
import uuid
from contextlib import closing
from urllib.parse import urlsplit


# Parent tables come first so foreign keys stay enabled throughout a restore.
TABLES = ("settings", "entries", "drafts", "media", "bookmarks", "draft_media")
RECORD_ID = re.compile(r"[0-9a-f]{32}")


class InvalidBackup(ValueError):
    pass


class JournalChanged(ValueError):
    pass


def generation(db):
    row = db.execute("SELECT key FROM settings WHERE key GLOB 'restore:*'").fetchone()
    return row[0] if row else "initial"


def check_generation(db, expected):
    if generation(db) != expected:
        raise JournalChanged("This journal was restored in another tab. Reload before saving changes.")


def export_backup(db, destination):
    # SQLite makes a consistent snapshot and omits unused pages from deleted notes.
    db.execute("VACUUM INTO ?", (str(destination),))


def schema(db):
    return [tuple(row) for row in db.execute(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name"
    )]


def validate_file(source, live):
    source.execute("PRAGMA trusted_schema=OFF")
    if schema(source) != schema(live):
        raise InvalidBackup("Choose a Fieldnotes database compatible with this version of the app.")
    tables = {row[0] for row in source.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")}
    if tables != set(TABLES):
        raise InvalidBackup("This backup contains an unsupported set of tables.")
    if source.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        raise InvalidBackup("The backup failed SQLite’s integrity check.")
    if source.execute("PRAGMA foreign_key_check").fetchone():
        raise InvalidBackup("The backup contains a broken link between records.")
    if not source.execute("SELECT 1 FROM settings WHERE key='initialized'").fetchone():
        raise InvalidBackup("The file does not contain an initialized Fieldnotes journal.")


def validate_record(table, row):
    # Imported values also have to be safe for the same views that display app-created records.
    for key in row.keys():
        value = row[key]
        if value is None and table == "media" and key == "entry_id":
            continue
        if key == "id" or key.endswith("_id"):
            valid = isinstance(value, str) and RECORD_ID.fullmatch(value)
        elif key == "version":
            valid = isinstance(value, int) and value >= 1
        elif key == "done":
            valid = isinstance(value, int) and value in (0, 1)
        elif key == "data":
            valid = isinstance(value, bytes) and len(value) <= 8 * 1024 * 1024
        else:
            valid = isinstance(value, str)
        if not valid:
            raise InvalidBackup(f"The backup contains an invalid {table} record.")
    if table == "entries":
        subjects = json.loads(row["subjects"])
        if not isinstance(subjects, list) or not all(isinstance(s, str) for s in subjects):
            raise InvalidBackup("The backup contains invalid journal subjects.")
        if row["kind"] not in ("entry", "jot") or row["priority"] not in ("", "A", "B", "C"):
            raise InvalidBackup("The backup contains an invalid journal entry.")
        if row["source"]:
            link = urlsplit(row["source"])
            if link.scheme not in ("http", "https") or not link.netloc:
                raise InvalidBackup("The backup contains an invalid source link.")
    if table == "drafts" and row["kind"] not in ("Case study", "Walkthrough"):
        raise InvalidBackup("The backup contains an unknown draft format.")
    if table == "media" and row["ext"] not in ("png", "jpg", "gif", "webp"):
        raise InvalidBackup("The backup contains an unknown image format.")


def records(source, table):
    try:
        for row in source.execute(f"SELECT * FROM {table} ORDER BY rowid"):
            validate_record(table, row)
            yield tuple(row)
    except InvalidBackup:
        raise
    except (sqlite3.DatabaseError, ValueError, RecursionError) as error:
        raise InvalidBackup("The backup contains an unreadable record.") from error


def restore_backup(live, path, expected_generation):
    # Never execute uploaded schema in the live journal. Keep its schema, IDs, and media order.
    uri = path.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as source:
        source.row_factory = sqlite3.Row
        try:
            validate_file(source, live)
        except sqlite3.DatabaseError as error:
            raise InvalidBackup("The file is damaged or is not a Fieldnotes backup.") from error
        with live:
            live.execute("BEGIN IMMEDIATE")
            check_generation(live, expected_generation)
            for table in reversed(TABLES):
                live.execute(f"DELETE FROM {table}")
            for table in TABLES:
                columns = list(live.execute(f"PRAGMA table_info({table})"))
                placeholders = ", ".join("?" for _ in columns)
                live.executemany(f"INSERT INTO {table} VALUES ({placeholders})", records(source, table))
            live.execute("DELETE FROM settings WHERE key GLOB 'restore:*'")
            live.execute("INSERT INTO settings VALUES (?)", ("restore:" + uuid.uuid4().hex,))

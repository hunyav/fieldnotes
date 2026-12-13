"""Fieldnotes, a loopback-only personal project journal."""
import argparse
import base64
import binascii
import errno
import io
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import uuid
import zipfile
from contextlib import closing
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import journal_backup

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
IMAGE_TYPES = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp", "gif": "image/gif"}
MEDIA_URL = re.compile(r"/media/([a-f0-9]{32})(?![a-zA-Z0-9])")
MAX_REQUEST = 32 * 1024 * 1024
SCHEMA = """
CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL,
    project TEXT NOT NULL, subjects TEXT NOT NULL, source TEXT NOT NULL,
    priority TEXT NOT NULL, step TEXT NOT NULL, target TEXT NOT NULL, effort TEXT NOT NULL,
    done INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, entry_id TEXT REFERENCES entries(id) ON DELETE SET NULL,
    name TEXT NOT NULL, ext TEXT NOT NULL, data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS media_entry ON media(entry_id);
CREATE TABLE IF NOT EXISTS draft_media (
    draft_id TEXT REFERENCES drafts(id) ON DELETE CASCADE,
    media_id TEXT REFERENCES media(id), PRIMARY KEY(draft_id, media_id)
);
CREATE TABLE IF NOT EXISTS bookmarks (
    project TEXT PRIMARY KEY, entry_id TEXT UNIQUE NOT NULL REFERENCES entries(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY);
"""


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def uid():
    return uuid.uuid4().hex


def string(data, key, limit=100000):
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit:
        raise Problem(400, f"Check the length and format of {key}.")
    return value.strip()


def connect(path):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def initialize(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(path)) as db, db:
        db.executescript(SCHEMA)
        if db.execute("INSERT OR IGNORE INTO settings VALUES ('initialized')").rowcount:
            save_entry(db, None, {
                "title": "Where I left off", "project": "Getting started", "kind": "entry",
                "step": "Choose a project to revisit", "priority": "B",
                "body": "Which project would I like to pick up again? Write down the last thing I tried and a small next step.",
            })


def check_version(db, table, record_id, data):
    row = db.execute(f"SELECT version FROM {table} WHERE id=?", (record_id,)).fetchone()
    if row is None:
        raise Problem(404, "This item could not be found.")
    if row["version"] != data.get("version"):
        raise Problem(409, "A newer version was saved in another tab. Copy your changes, then reload before editing again.")


def write_record(db, table, record_id, data, fields):
    fields["updated"] = now()
    if record_id:
        check_version(db, table, record_id, data)
        assignments = ", ".join(f"{k}=?" for k in fields)
        db.execute(f"UPDATE {table} SET {assignments}, version=version+1 WHERE id=?", (*fields.values(), record_id))
    else:
        record_id = uid()
        fields.update(id=record_id, created=fields["updated"], version=1)
        columns = ", ".join(fields)
        placeholders = ", ".join("?" for _ in fields)
        db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(fields.values()))
    return record_id


def store_image(db, record_id, item):
    if not isinstance(item, dict):
        raise Problem(400, "Invalid image.")
    try:
        raw = base64.b64decode(string(item, "data", 12 * 1024 * 1024), validate=True)
    except (ValueError, binascii.Error):
        raise Problem(400, "The image data could not be read.") from None
    if len(raw) > 8 * 1024 * 1024:
        raise Problem(400, "Each image must be 8 MB or smaller.")
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = "png"
    elif raw.startswith(b"\xff\xd8\xff"):
        ext = "jpg"
    elif raw[:6] in (b"GIF87a", b"GIF89a"):
        ext = "gif"
    elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        ext = "webp"
    else:
        raise Problem(400, "Choose a PNG, JPEG, GIF, or WebP image.")
    db.execute("INSERT INTO media VALUES (?,?,?,?,?)", (uid(), record_id, string(item, "name", 255) or "Image", ext, raw))


def cleanup_media(db):
    db.execute("DELETE FROM media WHERE entry_id IS NULL AND id NOT IN (SELECT media_id FROM draft_media)")


def save_entry(db, record_id, data):
    fields = {k: string(data, k, limit) for k, limit in (
        ("title", 200), ("body", 100000), ("project", 100), ("source", 2048), ("kind", 10),
        ("priority", 1), ("step", 200), ("target", 10), ("effort", 60))}
    subjects = data.get("subjects", [])
    if (not isinstance(subjects, list) or len(subjects) > 30
            or any(not isinstance(s, str) or len(s) > 100 for s in subjects)):
        raise Problem(400, "Use up to 30 short subject names.")
    fields["subjects"] = json.dumps(list(dict.fromkeys(s.strip() for s in subjects if s.strip())))
    if fields["kind"] not in ("jot", "entry") or fields["priority"] not in ("", "A", "B", "C"):
        raise Problem(400, "Choose a valid entry type and priority.")
    if fields["source"]:
        source = urlsplit(fields["source"])
        if source.scheme not in ("https", "http") or not source.netloc:
            raise Problem(400, "Source links must start with http:// or https:// and include a host.")
    if fields["priority"]:
        if not fields["step"]:
            raise Problem(400, "Give the dashboard a short next step.")
        if fields["priority"] == "A" and not fields["target"]:
            raise Problem(400, "A hard deadline needs a date.")
    else:
        fields.update(step="", target="", effort="")
    if fields["target"]:
        try:
            fields["target"] = date.fromisoformat(fields["target"]).isoformat()
        except ValueError:
            raise Problem(400, "Choose a valid calendar date.") from None
    fields["done"] = int(bool(data.get("done")) and bool(fields["priority"]))
    additions, removals = data.get("images", []), data.get("remove_images", [])
    if not isinstance(additions, list) or not isinstance(removals, list) or any(not isinstance(x, str) for x in removals):
        raise Problem(400, "Invalid image list.")
    record_id = write_record(db, "entries", record_id, data, fields)
    db.executemany("UPDATE media SET entry_id=NULL WHERE id=? AND entry_id=?", ((i, record_id) for i in removals))
    for image in additions:
        store_image(db, record_id, image)
    total = db.execute("SELECT count(*) FROM media WHERE entry_id=?", (record_id,)).fetchone()[0]
    if total > 12:
        raise Problem(400, "Use up to 12 images per entry.")
    if not any((fields["title"], fields["body"], fields["source"], fields["step"], total)):
        raise Problem(400, "Add a thought, link, or image first.")
    db.execute("DELETE FROM bookmarks WHERE entry_id=? AND project<>?", (record_id, fields["project"]))
    if data.get("bookmark_action") == "pin" and fields["project"]:
        db.execute("INSERT OR REPLACE INTO bookmarks VALUES (?, ?)", (fields["project"], record_id))
    elif data.get("bookmark_action") == "unpin":
        db.execute("DELETE FROM bookmarks WHERE entry_id=?", (record_id,))
    cleanup_media(db)
    return record_id


def save_draft(db, record_id, data):
    fields = {k: string(data, k, limit) for k, limit in (("title", 200), ("body", 500000), ("kind", 20))}
    if not fields["title"] or fields["kind"] not in ("Case study", "Walkthrough"):
        raise Problem(400, "Choose a draft format and give it a title.")
    record_id = write_record(db, "drafts", record_id, data, fields)
    db.execute("DELETE FROM draft_media WHERE draft_id=?", (record_id,))
    for image_id in set(MEDIA_URL.findall(fields["body"])):
        db.execute("INSERT INTO draft_media SELECT ?, id FROM media WHERE id=?", (record_id, image_id))
    cleanup_media(db)
    return record_id


def state(db):
    entries = {}
    for row in db.execute("""SELECT e.*, b.entry_id IS NOT NULL AS pinned FROM entries e
                             LEFT JOIN bookmarks b ON e.id=b.entry_id ORDER BY e.created DESC"""):
        entry = dict(row)
        entry.update(subjects=json.loads(entry["subjects"]), images=[])
        entries[entry["id"]] = entry
    for image in db.execute("SELECT id, entry_id, name FROM media WHERE entry_id IS NOT NULL ORDER BY rowid"):
        entries[image["entry_id"]]["images"].append({"id": image["id"], "name": image["name"]})
    return {"entries": list(entries.values()), "drafts": [dict(r) for r in db.execute("SELECT * FROM drafts ORDER BY updated DESC")],
            "generation": journal_backup.generation(db)}


def export_draft(db, record_id):
    draft = db.execute("SELECT * FROM drafts WHERE id=?", (record_id,)).fetchone()
    if draft is None:
        raise Problem(404, "Draft not found.")
    buffer = io.BytesIO()
    paths = {}
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        images = db.execute("SELECT m.* FROM media m JOIN draft_media d ON m.id=d.media_id WHERE d.draft_id=?", (record_id,))
        for img in images:
            path = f"images/{img['id']}.{img['ext']}"
            paths[img["id"]] = path
            archive.writestr(path, img["data"])
        body = MEDIA_URL.sub(lambda m: paths.get(m[1], m[0]), draft["body"])
        archive.writestr("draft.md", f"# {draft['title']}\n\n{body}\n")
    return buffer.getvalue()


class JournalHandler(BaseHTTPRequestHandler):
    def response_headers(self, status, size, content_type, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()

    def reply(self, status, data, content_type="application/json", filename=None):
        if isinstance(data, dict):
            data = json.dumps(data).encode()
        self.response_headers(status, len(data), content_type, filename)
        self.wfile.write(data)

    def handle_backup(self, db):
        with tempfile.TemporaryDirectory(dir=self.server.db_path.parent, prefix=".backup-") as folder:
            path = Path(folder) / "journal.sqlite3"
            if self.command == "GET":
                journal_backup.export_backup(db, path)
                stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d_%H%M%SZ")
                with path.open("rb") as snapshot:
                    self.response_headers(200, path.stat().st_size, "application/octet-stream",
                                          f"fieldnotes-{stamp}.sqlite3")
                    shutil.copyfileobj(snapshot, self.wfile, length=1024 * 1024)
                return
            if self.command != "POST":
                raise Problem(405, "Use GET to download or POST to restore a backup.")
            if self.headers.get("Content-Type") != "application/octet-stream":
                raise Problem(415, "Upload a full Fieldnotes backup file.")
            size = int(self.headers.get("Content-Length", 0))
            if size < 100 or self.rfile.read(16) != b"SQLite format 3\x00":
                raise Problem(400, "Choose a Fieldnotes SQLite backup file.")
            if size > shutil.disk_usage(folder).free:
                raise Problem(507, "The server needs more free disk space to restore this backup.")
            with path.open("wb") as upload:
                upload.write(b"SQLite format 3\x00")
                remaining = size - 16
                while remaining:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise Problem(400, "The upload ended early. Select the file and try again.")
                    upload.write(chunk)
                    remaining -= len(chunk)
            journal_backup.restore_backup(db, path, self.headers.get("X-Fieldnotes-Generation", "initial"))
            self.reply(200, {"restored": True})

    def dispatch(self):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        if host not in {f"localhost:{port}", f"127.0.0.1:{port}"}:
            raise Problem(403, "Use the loopback address displayed by Fieldnotes.")
        if self.headers.get("Origin") not in (None, f"http://{host}"):
            raise Problem(403, "Open Fieldnotes to make changes.")
        path = urlsplit(self.path).path
        with closing(connect(self.server.db_path)) as db, db:
            if path == "/api/backup":
                return self.handle_backup(db)
            if self.command == "GET":
                assets = {"/": ("index.html", "text/html; charset=utf-8"), "/app.css": ("app.css", "text/css"),
                          "/app.js": ("app.js", "text/javascript"), "/favicon.svg": ("favicon.svg", "image/svg+xml")}
                if path in assets:
                    name, mime = assets[path]
                    return self.reply(200, (STATIC / name).read_bytes(), mime)
                if path == "/api/state":
                    db.execute("BEGIN")
                    return self.reply(200, state(db))
                match = re.fullmatch(r"/media/([0-9a-f]{32})", path)
                if match:
                    row = db.execute("SELECT ext, data FROM media WHERE id=?", (match[1],)).fetchone()
                    if row:
                        return self.reply(200, row["data"], IMAGE_TYPES[row["ext"]])
                match = re.fullmatch(r"/export/([0-9a-f]{32})", path)
                if match:
                    db.execute("BEGIN")
                    return self.reply(200, export_draft(db, match[1]), "application/zip", "fieldnotes-draft.zip")
            else:
                match = re.fullmatch(r"/api/(entries|drafts)(?:/([0-9a-f]{32}))?", path)
                if match:
                    table, record_id = match.groups()
                    if (self.command == "POST") != (record_id is None):
                        raise Problem(405, "Unsupported action.")
                    if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
                        raise Problem(415, "Use JSON for changes.")
                    length = int(self.headers.get("Content-Length", 0))
                    if not 0 < length <= MAX_REQUEST:
                        raise Problem(413, "Save fewer images together (up to 24 MB per save).")
                    data = json.loads(self.rfile.read(length))
                    if not isinstance(data, dict):
                        raise Problem(400, "A JSON object is required.")
                    db.execute("BEGIN IMMEDIATE")
                    journal_backup.check_generation(db, self.headers.get("X-Fieldnotes-Generation", "initial"))
                    if self.command == "DELETE":
                        check_version(db, table, record_id, data)
                        db.execute(f"DELETE FROM {table} WHERE id=?", (record_id,))
                        cleanup_media(db)
                    else:
                        save = save_entry if table == "entries" else save_draft
                        record_id = save(db, record_id, data)
                    db.commit()
                    return self.reply(200, {"id": record_id})
            raise Problem(404, "Page not found.")

    def handle_request(self):
        try:
            self.dispatch()
        except Problem as error:
            self.reply(error.status, {"error": str(error)})
        except journal_backup.InvalidBackup as error:
            self.reply(400, {"error": str(error)})
        except journal_backup.JournalChanged as error:
            self.reply(409, {"error": str(error)})
        except (ValueError, UnicodeError):
            self.reply(400, {"error": "The submitted data could not be read."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except OSError as error:
            if error.errno != errno.ENOSPC:
                raise
            self.reply(507, {"error": "The server needs more free disk space for this operation."})
        except sqlite3.Error as error:
            print(f"Database error: {error}", file=sys.stderr)
            self.reply(503, {"error": "The journal could not access its database. Try again."})

    do_GET = do_POST = do_PUT = do_DELETE = handle_request


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8878)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    args = parser.parse_args()
    path = args.data_dir / "fieldnotes.sqlite3"
    initialize(path)
    with ThreadingHTTPServer(("127.0.0.1", args.port), JournalHandler) as server:
        server.db_path = path
        print(f"Fieldnotes is ready at http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()

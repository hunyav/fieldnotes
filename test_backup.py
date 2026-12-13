import base64
import io
import sqlite3
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path

import journal_backup
import server


def contents(db):
    """All persisted data, independent of the local tab invalidation token."""
    result = {}
    for table in journal_backup.TABLES:
        rows = [tuple(r) for r in db.execute(f"SELECT * FROM {table} ORDER BY rowid")]
        if table == "settings":
            rows = [r for r in rows if not r[0].startswith("restore:")]
        result[table] = rows
    return result


class FullBackupTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "live.sqlite3"
        self.backup = self.path.with_name("backup.sqlite3")
        server.initialize(self.path)
        self.live = server.connect(self.path)
        self.addCleanup(self.live.close)

    def test_round_trip_to_another_installation(self):
        image = {"name": "workflow.gif", "data": base64.b64encode(b"GIF89a-test").decode()}
        with self.live:
            entry = server.save_entry(self.live, None, {
                "title": "Decision", "body": "Résumé", "kind": "entry", "project": "Example",
                "subjects": ["Learning", "Design"], "source": "https://example.org/notes",
                "step": "Review", "priority": "A", "target": "2027-02-11", "done": True,
                "effort": "15 minutes", "bookmark_action": "pin", "images": [image, image],
            })
            jot = server.save_entry(self.live, None, {"kind": "jot", "body": "One thought", "images": [image]})
            img = self.live.execute("SELECT id FROM media WHERE entry_id=?", (jot,)).fetchone()[0]
            draft = server.save_draft(self.live, None, {
                "title": "Guide", "kind": "Walkthrough", "body": f"![Workflow](/media/{img})",
            })
            self.live.execute("UPDATE media SET entry_id=NULL WHERE id=?", (img,))
            self.live.execute("UPDATE entries SET version=7 WHERE id=?", (entry,))
            self.live.execute("INSERT INTO settings VALUES ('example-preference')")
        expected = contents(self.live)
        journal_backup.export_backup(self.live, self.backup)
        new_path = self.path.with_name("new-install.sqlite3")
        server.initialize(new_path)
        with closing(server.connect(new_path)) as other:
            journal_backup.restore_backup(other, self.backup, "initial")
        server.initialize(new_path)  # An ordinary restart must not recreate the starter note.
        with closing(server.connect(new_path)) as other:
            self.assertEqual(contents(other), expected)
            with zipfile.ZipFile(io.BytesIO(server.export_draft(other, draft))) as z:
                self.assertEqual(z.read(f"images/{img}.gif"), b"GIF89a-test")
            generation = journal_backup.generation(other)
            self.assertNotEqual(generation, "initial")
            with self.assertRaises(journal_backup.JournalChanged):
                journal_backup.restore_backup(other, self.backup, "initial")
            journal_backup.restore_backup(other, self.backup, generation)
            self.assertEqual(contents(other), expected)

    def test_invalid_files_leave_live_journal_intact(self):
        expected = contents(self.live)
        self.backup.write_bytes(b"SQLite format 3\x00" + bytes(200))
        with self.assertRaises(journal_backup.InvalidBackup):
            journal_backup.restore_backup(self.live, self.backup, "initial")
        self.backup.unlink()
        journal_backup.export_backup(self.live, self.backup)
        with closing(sqlite3.connect(self.backup)) as other, other:
            other.execute("CREATE TABLE unrelated (value TEXT)")
        with self.assertRaises(journal_backup.InvalidBackup):
            journal_backup.restore_backup(self.live, self.backup, "initial")
        self.assertEqual(contents(self.live), expected)
        self.assertEqual(journal_backup.generation(self.live), "initial")

    def test_bad_record_rolls_back_partial_restore(self):
        expected = contents(self.live)
        journal_backup.export_backup(self.live, self.backup)
        with closing(sqlite3.connect(self.backup)) as other, other:
            other.execute("UPDATE entries SET subjects='42'")
        with self.assertRaises(journal_backup.InvalidBackup):
            journal_backup.restore_backup(self.live, self.backup, "initial")
        self.assertEqual(contents(self.live), expected)
        self.assertEqual(journal_backup.generation(self.live), "initial")

    def test_snapshot_includes_committed_wal_changes_only(self):
        self.live.execute("PRAGMA journal_mode=WAL")
        with self.live:
            server.save_entry(self.live, None, {"kind": "jot", "body": "Committed"})
        expected = contents(self.live)
        with closing(server.connect(self.path)) as writer, writer:
            server.save_entry(writer, None, {"kind": "jot", "body": "Still writing"})
            journal_backup.export_backup(self.live, self.backup)
        with closing(server.connect(self.backup)) as snapshot:
            self.assertEqual(contents(snapshot), expected)

    def test_empty_notebook_survives_restore_and_restart(self):
        with self.live:
            self.live.execute("DELETE FROM entries")
        journal_backup.export_backup(self.live, self.backup)
        with self.live:
            server.save_entry(self.live, None, {"kind": "jot", "body": "Temporary"})
        journal_backup.restore_backup(self.live, self.backup, "initial")
        server.initialize(self.path)
        self.assertEqual(server.state(self.live)["entries"], [])

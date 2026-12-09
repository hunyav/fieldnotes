import base64
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

import server


class JournalPersistenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "fieldnotes.sqlite3"
        server.initialize(self.path)
        self.db = server.connect(self.path)
        self.addCleanup(self.db.close)

    def entry(self, record_id=None, **changes):
        data = {"kind": "entry", "body": "Observation", **changes}
        with self.db:
            return server.save_entry(self.db, record_id, data)

    def test_conflicting_edit_cannot_overwrite_or_remove_image(self):
        image = {"name": "figure.gif", "data": base64.b64encode(b"GIF89a-test").decode()}
        note = self.entry(images=[image])
        image_id = self.db.execute("SELECT id FROM media WHERE entry_id=?", (note,)).fetchone()[0]
        self.entry(note, version=1, body="Latest observation")
        with self.assertRaises(server.Problem) as problem:
            self.entry(note, version=1, remove_images=[image_id])
        self.assertEqual(problem.exception.status, 409)
        row = self.db.execute("SELECT body FROM entries WHERE id=?", (note,)).fetchone()
        self.assertEqual(row[0], "Latest observation")
        self.assertEqual(self.db.execute("SELECT count(*) FROM media").fetchone()[0], 1)

    def test_draft_keeps_exportable_image_after_source_deletion(self):
        image = {"name": "figure.gif", "data": base64.b64encode(b"GIF89a-test").decode()}
        note = self.entry(images=[image])
        image_id = self.db.execute("SELECT id FROM media WHERE entry_id=?", (note,)).fetchone()[0]
        with self.db:
            draft = server.save_draft(self.db, None, {
                "kind": "Walkthrough", "title": "Guide", "body": f"![Figure](/media/{image_id})",
            })
            self.db.execute("DELETE FROM entries WHERE id=?", (note,))
            server.cleanup_media(self.db)
        with zipfile.ZipFile(io.BytesIO(server.export_draft(self.db, draft))) as archive:
            self.assertEqual(archive.read(f"images/{image_id}.gif"), b"GIF89a-test")
            self.assertIn(f"(images/{image_id}.gif)", archive.read("draft.md").decode())
        with self.db:
            self.db.execute("DELETE FROM drafts WHERE id=?", (draft,))
            server.cleanup_media(self.db)
        self.assertEqual(self.db.execute("SELECT count(*) FROM media").fetchone()[0], 0)

    def test_bookmark_replacement_and_project_change(self):
        first = self.entry(project="Example project", bookmark_action="pin")
        second = self.entry(project="Example project", bookmark_action="pin")
        pins = {n["id"] for n in server.state(self.db)["entries"] if n["pinned"]}
        self.assertEqual(pins, {second})
        self.entry(second, version=1, project="Elsewhere")
        self.assertFalse(any(n["pinned"] for n in server.state(self.db)["entries"]))
        self.assertNotEqual(first, second)

    def test_seed_does_not_reappear_and_invalid_save_rolls_back(self):
        with self.db:
            self.db.execute("DELETE FROM entries")
        server.initialize(self.path)
        with self.assertRaises(server.Problem):
            self.entry(images=[{"name": "broken.png", "data": ""}])
        with self.assertRaises(server.Problem):
            self.entry(priority="A", step="Review")
        self.assertEqual(server.state(self.db)["entries"], [])


if __name__ == "__main__":
    unittest.main()

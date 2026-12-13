# Fieldnotes

Fieldnotes is a single-user project journal. Run it with Python 3.10 or newer. The application, fonts, and data are served locally. It uses the Python standard library and SQLite.

## Open the journal

From this directory, run:

```sh
python3 server.py
```

Open [Fieldnotes](http://127.0.0.1:8878/). Keep the process running while you use the journal. To stop it, press Ctrl+C in its terminal. Use the same command to reopen it after a restart.

## Capture and revisit

- The scratch pad accepts text, links, and pasted or uploaded PNG, JPEG, GIF, and WebP images. Save with the button or Ctrl+Enter (Command+Enter on macOS). Unsubmitted text stays in the same browser. Save a jot to keep its images.
- Use **New entry** for longer notes. Projects and comma-separated subjects are optional. Open a jot and choose **Edit** to add context or move it from the scratch pad into the journal.
- Give an entry a next step to put it on the dashboard. A requires a deadline. B shows up to three choices with today's revisits first, followed by earlier revisits and then undated options. Future B items appear under **View all** until their date. C shows one change-of-pace option. Completing a step preserves the entry. To reopen it, edit the note and clear **Step completed**.
- Filter the journal by project or subject to read a timeline. Use **Pick up here next time** on a project note to pin it above that project’s timeline. **Copy link** on an entry gives you an address for the Kanban board’s **Source link** field. The board shortcut uses your local board on port 8765.
- Choose **Collect into a draft** on a note or **New draft** in Drafts. Select entries, choose Case study or Walkthrough, then edit and reorder the Markdown. **Export Markdown + images** saves your edits and downloads a ZIP with the manuscript and its referenced images. Extract the ZIP before opening the Markdown.

New journals include one editable starter entry, **Where I left off**.

## Back up or move

Open **Backups → Download full backup** to save a dated SQLite file to your device while Fieldnotes is running. It includes every saved entry and jot, projects and subjects, dashboard priorities and dates, bookmarks, drafts, and image files. Save any unfinished edits or scratch text first. Keep a copy outside the machine hosting Fieldnotes.

To recover on another machine, start Fieldnotes there and open **Backups**. Choose the downloaded file, select **Restore journal**, and confirm the replacement. You can download the current journal first. The app checks the backup and restores all records in one transaction. Entries keep their IDs, dates, and links to images. Reload other open tabs after a restore.

The live database is `data/fieldnotes.sqlite3` next to `server.py`. An offline copy of that file from a compatible Fieldnotes version can also be imported. Full backups contain your private journal data in an unencrypted file.

A future droplet installation can use this application and the same data directory. For private access, run it on the droplet's loopback interface and forward its port over SSH:

```sh
ssh -N -L 8878:127.0.0.1:8878 user@your-droplet
```

Stop the local instance before forwarding the same port. Open the same loopback URL to keep existing Kanban links working. The server is single-user and loopback-only. Public domain access would require authentication and HTTPS.

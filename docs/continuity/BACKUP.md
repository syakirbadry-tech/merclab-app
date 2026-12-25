# Backup and recovery

## Make a backup from the iPhone

1. DMS → Settings → System & backup → **Make full backup**.
2. Keep the screen open until it shows **Complete and checked**.
3. Tap **Download ZIP**, then save it in Files → iCloud Drive (a private folder).

**INCOMPLETE** means at least one file could not be saved. The list says which.
Try again; do not treat that ZIP as your backup. **Backup failed** means there
is nothing to download.

The ZIP stays on the server for 30 minutes, and a server restart removes it.
Make it again if that happens.

## What is in the ZIP

| Path | Content |
| --- | --- |
| `manifest.json` | Status, time, schema version (1), app version, record counts per table, and for every file: table, record, field, size, SHA-256 |
| `manifest.sha256` | Checksum of the manifest |
| `records/<table>.json` | Every record of every table the app knows (`server/airtable.js` → `TABLES`) |
| `files/<table>/<record id>/…` | Every uploaded file: supplier receipts and invoices, expense bills, payment slips, car and job photos, WhatsApp inbox files, Merc HUB files, DuitNow QR |
| `documents/` | Printable copies of estimates, invoices, receipts and credit notes, made from the records |

The app has no separate "before" and "after" label. Condition and job photos are
saved against their car or job, exactly as they are stored.

**Left out on purpose:** the server's private push key. After a restore, turn
phone alerts on again. Passwords and API keys are not in the database, so they
are not in the backup.

## What "Complete" means

Every attachment listed in the records was downloaded, at the size the database
reports, and the finished ZIP was read back and every checksum matched.

It does not prove that:
- a table added in Airtable by hand, and unknown to the app, is included;
- records edited while the backup ran are consistent with each other;
- a file deleted from the database earlier can be recovered.

Document copies are a convenience. One that cannot be made (for example an
invoice with no repair date) is listed under `documentsSkipped`; its record is
still saved.

## Check a ZIP

`cd dms && npm run backup:verify -- /path/to/backup.zip` (cloud session or any
computer with Node). **Never commit a backup: this repository is public.**

## Airtable limits that matter

- Attachment links expire (about two hours). The backup downloads each table's
  files right after reading it, and asks for a fresh link if one fails.
- The API allows 5 requests a second per base, and a monthly number of calls per
  workspace (reported as 1,000 on Free and 100,000 on Team). One backup uses
  about 20–30 calls plus one per 100 records.
- Attachment storage per base is reported as 1 GB on Free and 20 GB on Team.
- File downloads go to Airtable's file host and are not API calls.

These figures come from search summaries, not from a page read directly. Check
your plan in Airtable → Workspace settings.

## Restore

**There is no tool that restores into Airtable, and restoring has never been
tried against Airtable.** `server/restore.js` proves the data can be rebuilt
(records, files and links under new ids) in a synthetic test database, and it
refuses any other target. Until an Airtable restore is built and tried on an
empty test base, recovery means: Airtable's own snapshots and record history
first; this ZIP as the readable copy of everything.

## Proposal: automatic encrypted off-site backup (not set up)

Needs your approval, because it adds a service and a stored credential.

1. A weekly **Render Cron Job** runs the backup code with a **read-only**
   Airtable token.
2. It encrypts the ZIP with a **public key**. The private key is kept only by
   you (password manager and a printed copy), so the host cannot read old
   backups. Without that key the backups are unreadable.
3. It uploads to a **private Backblaze B2 bucket** with object lock or a
   write-only key, keeping 8 weekly and 12 monthly copies.
4. It reports to a monitor, so a missed or incomplete run is noticed.

Do not use GitHub Actions artifacts or this repository: the repository is public.

### Cost estimate

Assumptions, not measurements: the app shrinks photos to 1600 px (about
0.3 MB each); 60 jobs a month with 10 photos and documents each, so about
2 GB of new files a year. The first real backup shows your actual size.

| Item | Listed price (verify before buying) | Estimate |
| --- | --- | --- |
| Render Cron Job | from US$1 a month | US$1 a month |
| B2 storage | first 10 GB free, then about US$7 per TB a month | 20 copies of 2 GB = 40 GB, about US$0.20 a month |
| Total | | **about US$1–2 a month** |

Free alternative with more work: once a week, make the backup on the iPhone and
save it to iCloud Drive (set a reminder). That is not automatic and not
encrypted by you beyond what iCloud provides.

## The old laptop backup

`npm run backup` still works on a computer, but the nightly Windows task stops
whenever the laptop is off.

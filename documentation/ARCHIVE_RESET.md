# Archive, reset and restore (Phase 13A)

No examination data is cleared until a complete, checked copy is in Google Drive.

## 1. Make an archive (organisation administrator → Archive)

Allowed when nobody is writing the examination. The archive folder (`archives/<ORG>/<EXAM> <date>`), owned by the
platform account and shared with nobody, receives:

| Part | Kept as |
|---|---|
| Answers, attempts, results, ranks, shortlists, selections, holds | copy of the Exam spreadsheet |
| Activity events, timings, integrity indicators | copy of the Activity spreadsheet |
| Sittings, registrations, certificates and approvals, interviews, files list, papers list, evaluator roles, emails, batches, failures, groups, group messages | `records.json` (exact cell values) |
| Certificate PDFs, paper packages, documents, question papers | copies of the files, in `files/` |
| Public verification rows of the exam's certificates | `records.json` |
| Every table for reading | `readable-csv.zip` |
| Row counts and SHA-256 checksums, code version | `manifest.json` |

Then every copy is read back and compared with the live data. Only a perfect match shows **✓ Verified**.
The screen lists the archive's files for download.

## 2. Request a reset (organisation administrator)

Possible only for a verified archive, and only if nothing in the examination changed since (otherwise make a new
archive). The request waits for the platform administrator.

## 3. Approve (platform administrator → Archives & resets)

1. **Email me a code** – a one-time code valid for 10 minutes.
2. Type the **organisation code** and the **code**, press **Approve and reset**. The person who requested
   cannot approve.

The archive is checked once more, then:
- the live Exam and Activity files and the examination's files move into the archive folder (`live-files`);
- the examination's rows leave the live Core and Comms files;
- the examination is marked **Archived** and disappears from the working screens.

What stays: students, teachers, users, settings, templates, signatories, the question bank and papers, the audit
trail, and the public verification index – **certificate QR codes keep working**. A rejected request changes nothing.

## 4. Restore in place (platform administrator)

**Restore in place** brings an archived examination back under its original IDs, only when it has no live data.
Files are copied back and re-linked, and every checksum is compared again. The result says *Every checksum matches*
or lists the differences. The public-check log keeps growing after an archive, so it is copied but not compared.

**Acceptance drill** (do this on a test examination before an organisation's first live examination): archive,
reset, confirm a QR code still verifies, restore in place, and confirm "Every checksum matches".

## Not yet built

- Restore as a separate read-only copy under a new examination ID (use the archive's files and CSVs instead).
- Organisation-wide and full-platform reset (the examination reset covers clearing one examination at a time).
- Very large examinations may need more than one Apps Script run to archive; the current version archives in one
  run (about six minutes at most).

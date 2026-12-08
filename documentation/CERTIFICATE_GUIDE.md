# Certificates

## Before the first batch (organisation administrator, once)

1. **Certificates → Designs and signatories → Create ready-made participation design** and **award design.**
   Each is a Google Slides file, A4 landscape, in the organisation's `certificates/templates` folder.
   "Open in Slides" to change colours, fonts, borders and wording. Keep:
   - the placeholders you want printed (all are listed below; `{{StudentName}}` and `{{CertificateNo}}` are required);
   - the image boxes: shapes whose alt-text title is `LOGO`, `QR` (required), `SIGNATURE_1`, `SIGNATURE_2`,
     `SIGNATURE_3`. An image fills its box; a box with no image is removed.

   After editing, press **I edited it**: the design is checked and new certificates record the new version.
   You can also design your own presentation and give its link ("Use my design").
2. **Signatories:** name, designation, organisation, the levels they sign (organisation and/or district), the
   order, and a PNG or JPEG of the signature (under 1 MB). Up to three authorised signatories per level appear.
   A certificate keeps the signatories it was made with, so a later change of office-bearer never changes an
   issued certificate. The organisation logo (Profile) is placed in the `LOGO` box.

Placeholders: `{{OrganizationName}} {{CertificateTitle}} {{StudentName}} {{Class}} {{SchoolName}} {{MandalName}}
{{DistrictName}} {{Place}} {{ExaminationName}} {{ExaminationNameTe}} {{ExaminationLevel}} {{AwardText}}
{{CertificateNo}} {{IssueDate}} {{Signatory1Name}} {{Signatory1Designation}}` … up to Signatory3.
`{{Place}}` is school, mandal and district joined with commas, leaving out any that are missing.

## Issuing (after results are published)

1. **Certificates → Batches → Prepare participation certificates** (every student with a published result)
   or **Prepare award certificates** (from the approved final selection: First, Second, Third, Merit, Special;
   organisation or district level). Withheld and cancelled results are left out. A district administrator
   prepares for their own district only.
2. **View specimen:** the first certificate of the batch, marked SPECIMEN – NOT VALID, not stored.
3. **Approve** (or reject with a reason). Approval gives each certificate its permanent number:
   `{ORGCODE}-{ORG|DST}-{EXAMCODE}-{000001}`. The sequence never resets or repeats.
4. **Generate PDFs.** Each press makes the next 15 and continues until done (a few seconds each). PDFs are stored
   as confidential files in `certificates/{exam code}/organisation` or `/district`. If some fail (for example a
   design was deleted), fix the cause and press **Try again**.

Each certificate has a QR code made inside the platform (no outside service). It holds a link with a random
token; only the token's SHA-256 hash is kept, in the permanent verification index, so QR checks keep working
after an examination is archived or reset. The public verification page comes in Phase 11.

## Downloading

- Staff: **Find and download** — one PDF, or tick up to 50 for a ZIP. Each person sees only their own area.
- Students: **My certificates** — their own issued certificates.

## Checking a certificate (anyone)

The QR code opens the platform's public page (web app address followed by `?page=verify`). Anyone can also
open that page and type the certificate number. The page shows only: certificate number, student name,
examination, level, award, organisation, date of issue and status. It never shows the registration number,
school, marks or rank.

| Status shown | Meaning |
|---|---|
| ✓ Valid | Issued and in force |
| Under verification | The student's result is withheld; it returns to Valid if cleared |
| ✗ Revoked | Withdrawn by the organisation (the reason is kept privately) |
| Superseded by a corrected certificate | A corrected copy with a new number replaced it |

Repeated checks are limited (30 an hour for one number) to stop guessing.

## Revoke and reissue (organisation administrator)

In **Find and download**, choose status **All**, press **History** on a certificate:
- **Reissue corrected copy** — first correct the student's details, then reissue. A new number is given, the
  PDF is made again, and the old number shows *Superseded*. Both are linked in the history.
- **Revoke** — with a reason. The public page shows *Revoked*; downloads stop. This cannot be undone.
- History also shows how many times the certificate was checked publicly.

Withheld results: certificates are suspended automatically, restored when the hold is cleared, revoked when
the result is cancelled. Batches not yet issued for that student are rejected.

## Speed and limits

Rendering reuses one working presentation per press, so a batch does not create hundreds of presentations
(personal Google accounts may create about 250 a day). Expect a few seconds per certificate; test with your own
design before a large batch. If the account's daily limits are reached, continue the next day; nothing is lost.

## After updating to v0.10.0

The update enables the Google Slides advanced service. On the first run Apps Script asks for permission to
manage presentations; accept it. Run `upgradeAllFiles()` once.

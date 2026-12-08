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

## Speed and limits

Rendering reuses one working presentation per press, so a batch does not create hundreds of presentations
(personal Google accounts may create about 250 a day). Expect a few seconds per certificate; test with your own
design before a large batch. If the account's daily limits are reached, continue the next day; nothing is lost.

## After updating to v0.10.0

The update enables the Google Slides advanced service. On the first run Apps Script asks for permission to
manage presentations; accept it. Run `upgradeAllFiles()` once.

# Talent Test Management Platform

A multi-organisation platform for talent tests and mock tests, built on Google Apps Script, Google Sheets,
Google Drive and GitHub. Any organisation (subject forums, teachers' associations, school managements,
Gurukul societies, or any other) gets its own branding, data, question papers, results, certificates and backups.

The full design is in the Phase 1 architecture document. This repository is built one phase at a time.

## Status

| Phase | Content | State |
| --- | --- | --- |
| 1 | Architecture, schema, module interfaces | Approved |
| 2 | Database and backend core: schema, setup, guarded database layer, login, sessions, permissions, audit, jobs, nightly backup | Approved (v0.2.0) |
| 3 | Administration: organisation registration (presets + Other), approval, automatic setup, activation links, profile and logo, users and roles, districts/mandals/schools import, exam title rules | Approved (v0.3.0) |
| 4 | Registration: students with guide teacher and phone numbers, registration numbers, duplicate review, CSV import, verification, corrections, PIN slips | Approved (v0.4.0) |
| 5 | Question bank (typed, numeric and image questions, expected time, safe HTML, maths preview), two-person answer keys, paper upload (PDF/DOCX/DOC/JPG/PNG, Word converted to PDF, versions, protected viewer), PDF cutter with automatic question detection, paper readiness check | Approved (v0.5.0) |
| 6 | Examination engine: talent and mock tests with their own Drive folder and files, sittings with a paper per class, registration and preparation, live control (new entry ON/OFF separate from running sessions, pause with time given back, close, district switches, extra time, submit remaining), one question per screen with colour palette, server clock, answers kept in the browser and saved in batches, mock score and answers after submit, Chrome-only option, activity events recorded. Sized for about 500 students at once (see deployment/LOAD.md) | Approved (v0.6.0) |
| 7 | Activity tracking: processing of exam-page events into per-question screen time, answer changes, moves, browser and network events; indicators for review (rule set R1, including same-school comparisons); individual activity report with charts, timeline, print and CSV; integrity dashboard; committee entries with documents; expected vs actual time with suggestions for the question bank. See documentation/ACTIVITY_TRACKING.md | Approved (v0.7.0) |
| 8 | Results runs after every sitting closes and keys are confirmed; scores with negative marking, topic and section scores; ranks per class at organisation, district, mandal and school level with ordered tie-break rules and recorded traces; approval and publication; merit lists with print and CSV; withheld results (one administrator's approval), student explanation, decision; shortlist with additional candidates and registration for the next stage; student My results and response sheet. See documentation/RESULTS.md | Approved (v0.8.0) |
| 9 | Interviews (optional): criteria and weights, panels of administrators and committee members, slots for approved shortlisted candidates, printable evaluation sheets, attendance, independent marking, combined result; final selection with First / Second / Third / Merit / Special awards per class for the organisation or each district, from the interview or the published results. See documentation/INTERVIEWS.md | Approved (v0.9.0) |
| 10 | Certificates: Google Slides designs (ready-made or own, checked placeholders and image boxes, versions), signatories by level with signature images, participation and award batches, specimen preview, approval with permanent numbers, PDF generation with QR codes made inside the platform, permanent verification index, downloads (one PDF or ZIP), My certificates. See documentation/CERTIFICATE_GUIDE.md | Approved (v0.10.0) |
| 11 | Certificate verification: public page (`?page=verify`) reached by the QR code or by typing the number, showing only eight public fields and Valid / Under verification / Revoked / Superseded; limits on repeated checks; revoke with a private reason; corrected reissue with a new number linked to the old one; automatic suspension while a result is withheld, restored when cleared and revoked when cancelled; history of public checks. See documentation/CERTIFICATE_GUIDE.md | Approved (v0.11.0) |
| 12 | Student communication: English and Telugu templates with checked placeholders and live preview; emails for registration, examination, results and certificates (link or PDF attached) to the student's or parent's address; prepare → preview → confirm → send in small batches within the daily Gmail limit; never sent twice; checked again just before sending; pause, resume, cancel, retry, resend; WhatsApp groups with assisted sharing (copy, open group, share link, "shared by hand"); dashboard and each student's history. See documentation/COMMUNICATION_GUIDE.md | Approved (v0.12.0) |
| 13 | Reports, print and export: one catalogue of 14 reports with area rules, preview, print, PDF, Excel (.xlsx) and CSV, buttons on the main screens, audited exports. Archive and reset of an examination: complete verified archive in Drive (spreadsheet copies, records, files, CSVs, manifest with checksums), reset requested by the organisation and approved by the platform administrator with the organisation code and an emailed code, QR codes keep working, restore in place with checksum comparison. See documentation/PRINT_EXPORT_GUIDE.md and documentation/ARCHIVE_RESET.md | **This version (v0.13.0)** |
| 14 | Analytics dashboards, performance and load testing, security review, production deployment | Next |

## Layout

```
src/                      pushed to Apps Script by clasp
  appsscript.json
  backend/                .gs files (SchemaData.gs and SeedData.gs are generated)
  frontend/               HTML, CSS and JavaScript
database/
  schema.src.js           single source of truth for every sheet
  schema.json             generated
  seed/                   roles, permissions, organisation presets
tools/
  build-schema.js         generates schema.json, SchemaData.gs, SeedData.gs, DATABASE_SCHEMA.md
  branding-lint.js        fails if src/ names an organisation, subject or academic year
tests/
  harness.js              in-memory fakes of the Apps Script services
  unit/                   Jest tests
deployment/               clasp project files, DEPLOY.md, ROLLBACK.md
database/samples/         CSV templates (geography and student import)
DATABASE_SCHEMA.md        generated field-level dictionary
SECURITY.md               how access is controlled
```

## Working on the code

```
npm install
npm test            # builds the schema, runs the branding lint and all tests
npm run push:dev    # pushes to the development Apps Script project (see deployment/DEPLOY.md)
```

Change the database only in `database/schema.src.js`, then run `npm run build:schema`.
Never put real student data in this repository.

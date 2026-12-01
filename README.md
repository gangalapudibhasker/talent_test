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
| 4 | Registration: students with guide teacher and phone numbers, registration numbers, duplicate review, CSV import, verification, corrections, PIN slips | **This version (v0.4.0)** |
| 5 | Question bank and question paper upload (PDF cut into one question per screen) | Next |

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

# Security model (Phase 2)

## Deployment
- The web app runs as the deploying account and is open to anyone with the link, because most students
  have no Google account. All protection is inside the application.
- The spreadsheets and Drive folders are owned by the deploying account and shared with nobody.
  Staff never edit sheets directly.
- Turn on 2-step verification and a recovery phone for the deploying account before any live exam.

## Entry points
- The browser may call only `doGet` and `api`. Every other top-level function either refuses to run
  outside the editor (`setupPlatform`, `upgradeAllFiles`, `devSeedSampleData` check that the signed-in
  user is the script owner) or checks it was started by its own trigger (`masterTick`).
- `api(action, payload, token)` accepts only actions listed in `Router.gs`. Each action declares a
  permission code; unknown actions, including names like `constructor`, are refused.

## Sign-in
- Students: organisation code + registration number + PIN. Staff: organisation code + email + password.
  Platform administrators: email + password. Email one-time codes can be required per user.
- PINs and passwords are stored as salted, iterated SHA-256 hashes. Wrong details always give the same
  message. Five failures lock the account for 15 minutes; logins are also rate-limited per account.
- Sessions are random 256-bit tokens. The server keeps the session in CacheService under the token's hash,
  with a sliding expiry (staff 2 hours, students 5 hours, platform 1 hour).

## Organisation isolation
- The organisation comes from the session, never from the request.
- `Db.forOrg(orgId)` filters every read by `org_id`, stamps every insert, and refuses to write or update
  another organisation's rows (`ORG_DENIED`). Each organisation also has its own Core and Comms files.
- Platform administrators have no permission to read organisation data.

## Integrity
- Optimistic locking (`row_version`) prevents silent overwrites. Log sheets are append-only.
- Writes accept a `clientRequestId`; a repeat returns the first result instead of writing again.
- Every write, login and denial is audited. Audit failures never block the user; they are retried.
- Unexpected errors return a reference number, never internal details.

## Phase 3 additions
- New staff never receive a password by email. They get a one-time activation link (stored only as a hash,
  valid 72 hours) and choose their own password. Password resets use the same mechanism.
- Delegation: an organisation administrator may appoint any organisation role; a district administrator may
  appoint mandal coordinators, school coordinators, guide teachers and evaluators in their own district only.
  Scopes are checked against the master geography. The last active organisation administrator cannot be removed.
- Organisation registration is public but rate-limited; a request does nothing until the platform administrator
  approves it. Look-alike names (including abbreviations) are flagged as possible duplicates.
- Uploaded logos are checked for PNG/JPEG signatures and size. Logos are the only files served without sign-in.
- Organisation setup is a recorded checklist; an organisation stays PROVISIONING (no sign-in possible) until every step succeeds.

## Phase 4 additions
- Students are registered only inside the caller's scope (school, mandal, district or whole organisation).
- PINs are generated on the server, shown once on the PIN slip and stored only as salted hashes. Issuing new
  slips replaces the old PINs at once.
- Guardian and student mobile numbers, and dates of birth, are shown in full only to roles holding
  STUDENT.CONTACT.VIEW_FULL; guide teachers see masked numbers for their own students only.
- Likely duplicates (same name, date of birth and school) are held for review rather than silently refused.
- Registration numbers come from a per-organisation sequence issued under the script lock. The database lock
  is re-entrant within one execution, and the test harness fails on any nested real lock.

## Phase 5 additions
- Question text, options, explanations and paper instructions pass an allow-list HTML sanitiser on the server:
  scripts, styles, frames, event handlers, links and inline images are removed; only simple formatting and tables remain.
- Uploaded papers and images are checked by their first bytes (PDF, DOCX, DOC, PNG, JPEG), not only by name or type.
  Papers are limited to 10 MB and images to 2 MB.
- Question papers and question images are stored in the organisation's own Drive folders as CONFIDENTIAL and are
  never shared by link. Paper files are served only to holders of PAPER.VIEW_BEFORE_EXAM (organisation administrators).
- Answer keys are stored apart from questions and never returned with them. A key must be confirmed by a different
  person from the one who set it; changing the key or the options clears the confirmation.
- Replacing a paper keeps every earlier version.
- The PDF cutter runs in the administrator's browser; PDF.js and KaTeX are loaded from public CDNs (cdnjs, jsDelivr)
  only on administrator screens. The PDF itself never leaves the platform except to the administrator's own browser.

## Phase 6 additions
- The server owns the clock: a student's deadline is computed on the server from the start time, duration,
  pauses, extra time and the latest finish time. The browser only displays it.
- A student can write only their own attempt (checked on every save against the session), and only in their
  own organisation. Opening the test again gives a new session key (stored as a hash); the older page is refused,
  so one test cannot run on two devices at once.
- Answer keys never reach the browser before submission. The frozen paper package contains no key. For mock
  tests set to show the score, the correct answers and explanations are returned only after submission.
- Answers are checked against the question (allowed options, one answer for single-choice, numbers only for
  numeric). A save older than one already received is ignored. Saves arriving after the deadline plus a short
  grace period are refused and the attempt is submitted.
- Only the organisation administrator can change switches for everyone or close a sitting; a district
  administrator can change only their own district. Every change is logged with its reason and the number of
  students affected. A closed sitting cannot be reopened.
- Copy, paste and the context menu are blocked on the exam screen, and leaving the page, switching apps,
  leaving full screen and resizing are recorded. These are deterrents and evidence for review, not proof of
  malpractice; no student is penalised automatically.
- "Chrome only" is checked in the browser and reported to the server; it can be bypassed by a determined
  student and is a deterrent, not a guarantee.

## Phase 7 additions
- Activity reports, the integrity list and time analysis are limited by role scope: a district administrator
  sees only their district, an examination committee member only their assigned examination, and other
  organisations nothing.
- Indicators never change a result or a student's state. Decisions are recorded only by people with
  INTEGRITY.DECIDE; reviewers without it can record observations and recommendations only.
- Committee documents are checked by their first bytes (PDF, PNG, JPEG), limited to 5 MB, stored as confidential
  files in the examination's folder and served only to people who may see that attempt.
- CSV downloads guard against spreadsheet formula injection (cells starting with = + - @ are prefixed).

## Phase 8 additions
- Results are computed only when every sitting is closed and every answer key in the frozen papers is confirmed.
- Only the organisation administrator computes, approves and publishes for the whole examination; drafts are
  visible only to those who compute results. Coordinators and committee members see published merit lists
  within their scope; students only their own result, after publication.
- Withholding needs one approval (organisation administrator, or district administrator for their district);
  committee members can only propose. Decisions belong to the organisation administrator. A withheld student
  sees a neutral notice with no evidence and nothing about any other student. Student explanation files are
  checked by content (PDF/PNG/JPEG, 5 MB) and stored as confidential.
- Runs are never overwritten; each keeps its rules and a checksum of the ranks.

## Phase 9 additions
- Only organisation administrators and committee members assigned to the examination can sit on a panel. A
  member marks only the candidates of their own panels and never sees another member's marks; marks lock when the
  selection is approved.
- Interview setup, schedules, the combined result and final selection belong to the organisation administrator.
  Withheld and cancelled results never receive an award.
- `upgradeAllFiles()` adds new role permissions from the seed but never changes or re-enables existing rows.

## Phase 10 additions
- Nothing is rendered before a batch is approved. Numbers are given under the lock and never reused.
- Certificate PDFs and signature images are confidential Drive files, never shared by link; downloads go through
  the platform with scope checks (students: their own only).
- The QR code is generated inside Apps Script; no certificate data goes to an outside service. The token is
  random (128 bits); only its SHA-256 hash is stored. The public index holds only the eight public fields.
- Only the organisation administrator manages designs and signatories. Uploaded signatures are checked by
  content (PNG/JPEG, under 1 MB).
- The QR library is the MIT-licensed qrcode-generator by Kazuhiko Arase (src/backend/QrCode.gs, header kept).

## Phase 11 additions
- The public page is rendered on the server (`?page=verify`); it shows only the eight public fields from the
  platform verification index and never the registration number, school, marks, rank or the private reason.
- The page accepts the random QR token (only its hash is looked up) or a certificate number. Checks are limited
  (300 a minute overall, 30 an hour for the same number) and each is logged.
- All text is escaped by the template. Revoke and reissue need CERT.REVOKE (organisation administrator), a
  reason, and are recorded; a revoked or superseded certificate cannot be downloaded.
- Withholding a result suspends its certificates at once; nothing is deleted, so clearing restores them.

## Phase 12 additions
- Each email is built for one student from that student's records only; the recipient is the student's or the
  parent's address on file. Previews in the screen mask the address.
- Group messages may use only common placeholders (checked when the template is saved and again when the
  message is prepared), so no name, mark, rank or certificate goes to a group.
- Emails never contain the PIN. Certificate PDFs are attached from Drive only when chosen; links point to the
  login page and the public verification page, never to a shared Drive file.
- Template text is escaped when turned into HTML; only https links are made clickable.
- Batches belong to an area: a district administrator prepares, sees and sends only within their district.
- Dedupe keys stop repeated sending; sending runs under the script lock; an interrupted send is marked Unknown
  and never repeated automatically. Daily quota minus a reserve is respected.
- No WhatsApp API is called; sharing is done by an administrator and recorded as such.

## Phase 13 additions
- Every export needs EXPORT.RUN and the report's own permission; rows follow the caller's area; parents' contact
  details need EXPORT.CONTACTS; every export is audited. CSV cells that could start a formula are neutralised.
- Archives live in a folder owned by the platform account and shared with nobody; downloads from an archive go
  through the platform and only for files listed in that archive's manifest, for its own organisation.
- A reset needs a verified archive, no change since the archive, a request by the organisation administrator and
  approval by a different person, the platform administrator, who types the organisation code and a one-time
  emailed code (stored only as a hash, valid 10 minutes). The archive is re-verified before anything is cleared.
- Reset never touches the platform file, the verification index, students, users or the audit trail.
- Restore in place refuses to run if any live data exists for that examination.

## Tested
See `tests/unit/`: 181 tests (including a simulated-browser run of the main screens) cover login, lockout, OTP, session expiry, logout, organisation isolation
(reads, writes, updates, API), scope rules, permission denials, input validation, idempotency, rate limits,
optimistic locking, backup and the trigger guard.

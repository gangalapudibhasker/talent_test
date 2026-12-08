/**
 * Examination archive, reset and restore (Phase 13A).
 *
 *   archive  (organisation administrator)  Makes a complete copy of one examination in its own Drive folder:
 *            copies of the Exam and Activity spreadsheets, the examination's rows from the organisation's
 *            Core and Comms files (records.json, exact cell values), copies of its uploaded files
 *            (certificates, documents, papers, packages), its public verification rows, readable CSVs in a
 *            ZIP, and manifest.json with row counts and SHA-256 checksums. It then re-reads every copy and
 *            compares it with the live data; only a perfect match marks the archive VERIFIED.
 *   reset    Requested by the organisation administrator, approved by the platform administrator, who types
 *            the organisation code and a one-time code sent to their email. It runs only if the archive is
 *            verified and nothing in that examination changed since. The live Exam and Activity files and the
 *            examination's files move into the archive folder, its rows leave the live Core and Comms files,
 *            and the examination is marked ARCHIVED. Students, teachers, settings, the audit trail and the
 *            public verification index stay, so QR codes keep working.
 *   restore  (platform administrator)  Brings an archived examination back under its original IDs when it
 *            has no live data, re-links files to their new Drive copies and compares every checksum again.
 *
 * Archive folders are owned by the platform account and shared with nobody.
 */
var Archives = (function () {
  // Core and Comms tables that hold rows of one examination. purge: removed from live files by a reset.
  // how: 'exam' = exam_id column; otherwise a function(row, ctx) deciding membership.
  var SCOPE = [
    { name: 'EXAM_DISTRICTS', how: 'exam', purge: true },
    { name: 'EXAMINATION_STAGES', how: 'exam', purge: true },
    { name: 'STAGE_PAPERS', how: 'exam', purge: true },
    { name: 'EXAM_CONTROLS', how: 'exam', purge: true },
    { name: 'EXAM_CONTROL_LOG', how: function (r, x) { return !!x.controls[r.control_id]; }, purge: true },
    { name: 'REGISTRATIONS', how: 'exam', purge: true },
    { name: 'CERTIFICATE_REGISTRY', how: 'exam', purge: true },
    { name: 'CERTIFICATE_APPROVALS', how: 'exam', purge: true },
    // Public checks keep arriving after an archive (QR codes stay valid), so this log is copied but never cleared or compared.
    { name: 'CERTIFICATE_VERIFICATION_LOGS', how: function (r, x) { return !!x.certs[r.certificate_id]; }, purge: false, growing: true },
    { name: 'INTERVIEW_PANELS', how: 'exam', purge: true },
    { name: 'INTERVIEW_SCHEDULES', how: 'exam', purge: true },
    { name: 'INTERVIEW_EVALUATIONS', how: 'exam', purge: true },
    { name: 'SERIES_PROGRESS', how: 'exam', purge: true },
    { name: 'FILE_REGISTRY', how: function (r, x) { return !!x.files[r.file_id]; }, purge: true },
    { name: 'USER_ROLES', how: 'exam', purge: false },
    { name: 'QUESTION_PAPERS', how: 'exam', purge: false },
    { name: 'NOTIFICATION_BATCHES', how: function (r, x) { return !!x.batches[r.batch_id]; }, purge: true },
    { name: 'EMAIL_QUEUE', how: function (r, x) { return !!x.batches[r.batch_id]; }, purge: true },
    { name: 'NOTIFICATION_LOGS', how: 'exam', purge: true },
    { name: 'EMAIL_FAILURES', how: function (r, x) { return !!x.notes[r.notification_id]; }, purge: true },
    { name: 'WHATSLINK_GROUPS', how: 'exam', purge: true },
    { name: 'WHATSLINK_COMMUNICATION_LOGS', how: function (r, x) { return !!x.groups[r.group_id]; }, purge: true }
  ];
  // FILE_REGISTRY columns that change when files are copied back; left out of that table's checksum.
  var RELINKED = { FILE_REGISTRY: ['drive_file_id'] };

  function code() { return Config.get('CODE_VERSION'); }

  // ------------------------------------------------------------------ checksums
  function canon(v) {
    if (v instanceof Date) return v.toISOString();
    return v === null || v === undefined ? '' : v;
  }
  function trimRows(values) {
    var out = values.map(function (r) { return r.map(canon); });
    while (out.length && out[out.length - 1].every(function (c) { return c === ''; })) out.pop();
    return out;
  }
  function checksumRows(header, rows, skip) {
    var drop = (skip || []).map(function (c) { return header.indexOf(c); }).filter(function (i) { return i !== -1; });
    var clean = rows.map(function (r) { return r.map(canon).map(function (c, i) { return drop.indexOf(i) === -1 ? c : ''; }); });
    clean.sort(function (a, b) { return String(a[0]).localeCompare(String(b[0])); });
    return Utils.sha256Hex(JSON.stringify(clean));
  }
  /** Every sheet of a spreadsheet: data rows (excluding the header) and a checksum. */
  function sheetSums(spreadsheetId) {
    var out = {};
    SpreadsheetApp.openById(spreadsheetId).getSheets().forEach(function (sh) {
      var last = sh.getLastRow(), cols = Math.max(sh.getLastColumn(), 1);
      var values = last ? trimRows(sh.getRange(1, 1, last, cols).getValues()) : [];
      out[sh.getName()] = { rows: Math.max(0, values.length - 1), checksum: Utils.sha256Hex(JSON.stringify(values)) };
    });
    return out;
  }
  function bytesSum(driveId) {
    try { return Utils.sha256Hex(DriveApp.getFileById(driveId).getBlob().getBytes().join(',')); } catch (e) { return ''; }
  }

  // ------------------------------------------------------------------ what belongs to an examination
  function scopeCtx(d, examId) {
    var x = { examId: examId, controls: {}, certs: {}, files: {}, batches: {}, notes: {}, groups: {} };
    d.table('EXAM_CONTROLS').find({ exam_id: examId }).forEach(function (r) { x.controls[r.control_id] = true; });
    d.table('CERTIFICATE_REGISTRY').find({ exam_id: examId }).forEach(function (r) { x.certs[r.certificate_id] = true; if (r.pdf_file_id) x.files[r.pdf_file_id] = true; });
    d.table('STAGE_PAPERS').find({ exam_id: examId }).forEach(function (r) { if (r.package_file_id) x.files[r.package_file_id] = true; });
    d.table('FILE_REGISTRY').find({ exam_id: examId }).forEach(function (r) { x.files[r.file_id] = true; });
    d.table('NOTIFICATION_BATCHES').find(function (b) { return !!b.filter && b.filter.examId === examId; }).forEach(function (b) { x.batches[b.batch_id] = true; });
    d.table('NOTIFICATION_LOGS').find({ exam_id: examId }).forEach(function (r) { x.notes[r.notification_id] = true; });
    d.table('WHATSLINK_GROUPS').find({ exam_id: examId }).forEach(function (r) { x.groups[r.group_id] = true; });
    // Paper files are kept live (the library stays); copies go into the archive.
    x.paperFiles = {};
    d.table('QUESTION_PAPERS').find({ exam_id: examId }).forEach(function (p) {
      ['file_id', 'original_file_id', 'pdf_file_id'].forEach(function (k) { if (p[k] && !x.files[p[k]]) x.paperFiles[p[k]] = true; });
    });
    return x;
  }
  function member(def, x) {
    if (def.how === 'exam') return function (r) { return r.exam_id === x.examId; };
    return function (r) { return def.how(r, x); };
  }
  function liveRecords(d, x) {
    var out = {};
    SCOPE.forEach(function (def) { out[def.name] = d.table(def.name).rawRows(member(def, x)); });
    return out;
  }
  function recordSums(records) {
    var out = {};
    Object.keys(records).forEach(function (n) { out[n] = { rows: records[n].rows.length, checksum: checksumRows(records[n].header, records[n].rows, RELINKED[n]) }; });
    return out;
  }

  function csvOf(header, rows) {
    var esc = function (v) { v = String(canon(v)); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return '﻿' + [header].concat(rows).map(function (r) { return r.map(esc).join(','); }).join('\r\n');
  }

  function folderFor(org, exam) {
    var root = DriveApp.getFolderById(Config.rootFolderId());
    var child = function (parent, name) { var it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); };
    var orgFolder = child(child(root, 'archives'), org.org_code);
    return orgFolder.createFolder(exam.exam_code + ' ' + Utilities.formatDate(new Date(), Config.get('TIME_ZONE'), 'yyyy-MM-dd') + ' ' + Utils.randomDigits(4));
  }

  function ensureNotLive(d, exam) {
    if (!exam.exam_file_id) return;
    var ex = Db.examFiles(exam.org_id, exam.exam_file_id, exam.activity_file_id);
    var now = Date.now();
    var live = ex.table('EXAM_ATTEMPTS').find(function (a) { return a.state === 'IN_PROGRESS' && a.deadline_at && new Date(a.deadline_at).getTime() > now; });
    if (live.length) throw new AppError('EXAM_LIVE', live.length + ' students are still writing this examination. Archive after the sitting closes.');
  }

  // ------------------------------------------------------------------ archive
  function create(session, examId) {
    var d = Db.forOrg(session.orgId);
    var exam = d.table('EXAMINATIONS').get(examId);
    if (!exam) throw new AppError('NOT_FOUND', 'Examination not found');
    if (exam.status === 'ARCHIVED') throw new AppError('INVALID_STATE', 'This examination is already archived and reset');
    if (!exam.exam_file_id) throw new AppError('INVALID_STATE', 'This examination has no data files');
    ensureNotLive(d, exam);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var folder = folderFor(org, exam);
    var x = scopeCtx(d, examId);
    var records = liveRecords(d, x);
    var vi = Db.platform().table('VERIFICATION_INDEX').rawRows(function (r) { return !!x.certs[r.certificate_id]; });
    var examRow = d.table('EXAMINATIONS').rawRows({ exam_id: examId });

    var examCopy = DriveApp.getFileById(exam.exam_file_id).makeCopy(org.org_code + ' ' + exam.exam_code + ' Exam (archive)', folder);
    var actCopy = DriveApp.getFileById(exam.activity_file_id).makeCopy(org.org_code + ' ' + exam.exam_code + ' Activity (archive)', folder);
    var filesFolder = folder.createFolder('files');
    var files = [];
    var reg = d.table('FILE_REGISTRY');
    var copyFile = function (fileId, purge) {
      var f = reg.get(fileId);
      if (!f) return;
      var copy;
      try { copy = DriveApp.getFileById(f.drive_file_id).makeCopy(f.file_id + ' ' + (f.purpose || 'file'), filesFolder); } catch (e) {
        files.push({ fileId: f.file_id, purpose: f.purpose, originalDriveId: f.drive_file_id, copyDriveId: '', checksum: '', purge: purge, missing: true });
        return;
      }
      files.push({ fileId: f.file_id, purpose: f.purpose, mime: f.mime_type || '', originalDriveId: f.drive_file_id, copyDriveId: copy.getId(),
        checksum: bytesSum(f.drive_file_id), purge: purge });
    };
    Object.keys(x.files).forEach(function (id) { copyFile(id, true); });
    Object.keys(x.paperFiles).forEach(function (id) { copyFile(id, false); });

    var json = JSON.stringify({ records: records, verificationIndex: vi, examRow: examRow });
    var recordsFile = folder.createFile(Utilities.newBlob(json, 'application/json', 'records.json'));
    var csvBlobs = Object.keys(records).filter(function (n) { return records[n].rows.length; })
      .map(function (n) { return Utilities.newBlob(csvOf(records[n].header, records[n].rows), 'text/csv', 'organisation/' + n + '.csv'); });
    [['exam', examCopy.getId()], ['activity', actCopy.getId()]].forEach(function (p) {
      SpreadsheetApp.openById(p[1]).getSheets().forEach(function (sh) {
        var last = sh.getLastRow();
        if (last < 2) return;
        var v = sh.getRange(1, 1, last, Math.max(sh.getLastColumn(), 1)).getValues();
        csvBlobs.push(Utilities.newBlob(csvOf(v[0], v.slice(1)), 'text/csv', p[0] + '/' + sh.getName() + '.csv'));
      });
    });
    var readable = csvBlobs.length ? folder.createFile(Utilities.zip(csvBlobs, 'readable-csv.zip')) : null;

    var manifest = {
      format: 1, codeVersion: code(), createdAt: Utils.nowIso(), createdBy: session.userId, orgId: org.org_id, orgCode: org.org_code,
      examId: examId, examCode: exam.exam_code, title: Titles.effective(exam, org),
      spreadsheets: {
        EXAM: { originalId: exam.exam_file_id, copyId: examCopy.getId(), sheets: sheetSums(exam.exam_file_id) },
        ACTIVITY: { originalId: exam.activity_file_id, copyId: actCopy.getId(), sheets: sheetSums(exam.activity_file_id) }
      },
      examFolderId: exam.drive_folder_id || '',
      records: { fileId: recordsFile.getId(), tables: recordSums(records), verificationIndex: recordSums({ VERIFICATION_INDEX: vi }).VERIFICATION_INDEX },
      purgeTables: SCOPE.filter(function (s) { return s.purge; }).map(function (s) { return s.name; }),
      files: files, readableZipId: readable ? readable.getId() : ''
    };
    var manifestFile = folder.createFile(Utilities.newBlob(JSON.stringify(manifest, null, 1), 'application/json', 'manifest.json'));
    var check = verifyCopies(manifest);
    var counts = {};
    Object.keys(manifest.records.tables).forEach(function (n) { counts[n] = manifest.records.tables[n].rows; });
    ['EXAM', 'ACTIVITY'].forEach(function (k) { Object.keys(manifest.spreadsheets[k].sheets).forEach(function (n) { counts[n] = manifest.spreadsheets[k].sheets[n].rows; }); });
    var a = Db.platform().table('ARCHIVES').insert({ org_id: org.org_id, scope: 'EXAM', exam_id: examId, folder_id: folder.getId(), manifest_file_id: manifestFile.getId(),
      row_counts: counts, checksums: { problems: check.problems }, verified: check.ok, verified_at: check.ok ? Utils.nowIso() : '' }, session.userId);
    Audit.write(session, 'ARCHIVE_EXAM', 'ARCHIVES', a.archive_id, check.ok ? 'VERIFIED' : 'NOT_VERIFIED', { examId: examId, problems: check.problems.slice(0, 20) });
    return view(a, exam, org);
  }

  /** Re-reads every copy in the archive and compares it with the manifest. */
  function verifyCopies(m) {
    var problems = [];
    ['EXAM', 'ACTIVITY'].forEach(function (k) {
      var want = m.spreadsheets[k].sheets, got = sheetSums(m.spreadsheets[k].copyId);
      Object.keys(want).forEach(function (n) { if (!got[n] || got[n].checksum !== want[n].checksum) problems.push(k + ' copy: sheet ' + n + ' differs'); });
    });
    var saved = JSON.parse(DriveApp.getFileById(m.records.fileId).getBlob().getDataAsString());
    var sums = recordSums(saved.records);
    Object.keys(m.records.tables).forEach(function (n) { if (!sums[n] || sums[n].checksum !== m.records.tables[n].checksum) problems.push('records.json: ' + n + ' differs'); });
    if (recordSums({ V: saved.verificationIndex }).V.checksum !== m.records.verificationIndex.checksum) problems.push('records.json: verification index differs');
    m.files.forEach(function (f) {
      if (f.missing) problems.push('File ' + f.fileId + ' could not be copied');
      else if (f.checksum && bytesSum(f.copyDriveId) !== f.checksum) problems.push('File ' + f.fileId + ' copy differs');
    });
    return { ok: !problems.length, problems: problems };
  }

  function manifestOf(a) { return JSON.parse(DriveApp.getFileById(a.manifest_file_id).getBlob().getDataAsString()); }

  /** What changed in the live examination since the archive was made (empty list = nothing). */
  function liveChanges(orgId, m) {
    var d = Db.forOrg(orgId);
    var exam = d.table('EXAMINATIONS').get(m.examId);
    var changes = [];
    if (!exam || exam.status === 'ARCHIVED') return ['The examination is no longer live'];
    ['EXAM', 'ACTIVITY'].forEach(function (k) {
      var id = k === 'EXAM' ? exam.exam_file_id : exam.activity_file_id;
      var got = sheetSums(id), want = m.spreadsheets[k].sheets;
      Object.keys(want).forEach(function (n) { if (!got[n] || got[n].checksum !== want[n].checksum) changes.push(n); });
    });
    var sums = recordSums(liveRecords(d, scopeCtx(d, m.examId)));
    var growing = {};
    SCOPE.forEach(function (s) { if (s.growing) growing[s.name] = true; });
    Object.keys(m.records.tables).forEach(function (n) { if (!growing[n] && sums[n].checksum !== m.records.tables[n].checksum) changes.push(n); });
    return changes;
  }

  function view(a, exam, org) {
    return { archiveId: a.archive_id, examId: a.exam_id, examCode: exam ? exam.exam_code : '', title: exam ? Titles.effective(exam, org) : '',
      createdAt: a.created_at, verified: a.verified === true, verifiedAt: a.verified_at || null, problems: (a.checksums || {}).problems || [],
      rowCounts: a.row_counts || {}, resetId: a.reset_id || '', examStatus: exam ? exam.status : '' };
  }

  function list(session) {
    var d = Db.forOrg(session.orgId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var exams = {};
    d.table('EXAMINATIONS').find().forEach(function (e) { exams[e.exam_id] = e; });
    var resets = {};
    Db.platform().table('RESET_REQUESTS').find({ org_id: session.orgId }).forEach(function (r) { resets[r.archive_id] = r; });
    return {
      archives: Db.platform().table('ARCHIVES').find({ org_id: session.orgId }).reverse().map(function (a) {
        var v = view(a, exams[a.exam_id], org);
        var r = resets[a.archive_id];
        v.reset = r ? { resetId: r.reset_id, state: r.executed_at ? 'DONE' : r.outcome === 'REJECTED' ? 'REJECTED' : 'REQUESTED', requestedAt: r.requested_at, executedAt: r.executed_at || null } : null;
        return v;
      }),
      exams: Object.keys(exams).map(function (k) { return exams[k]; }).filter(function (e) { return e.status !== 'INACTIVE'; })
        .map(function (e) { return { examId: e.exam_id, examCode: e.exam_code, title: Titles.effective(e, org), archived: e.status === 'ARCHIVED' }; })
    };
  }

  function archiveOf(orgId, archiveId) {
    var a = Db.platform().table('ARCHIVES').get(archiveId);
    if (!a || a.org_id !== orgId) throw new AppError('NOT_FOUND', 'Archive not found');
    return a;
  }

  /** Readable files of an archive: the CSV ZIP, the manifest and the certificate PDFs. */
  function files(session, archiveId) {
    var m = manifestOf(archiveOf(session.orgId, archiveId));
    var out = [{ driveId: m.readableZipId, name: 'All tables (CSV, ZIP)' }, { driveId: Db.platform().table('ARCHIVES').get(archiveId).manifest_file_id, name: 'manifest.json' }];
    m.files.filter(function (f) { return f.copyDriveId; }).forEach(function (f) { out.push({ driveId: f.copyDriveId, name: f.purpose + ' ' + f.fileId }); });
    return { examCode: m.examCode, title: m.title, codeVersion: m.codeVersion, files: out.filter(function (f) { return f.driveId; }) };
  }

  function download(session, archiveId, driveId) {
    var listed = files(session, archiveId).files.filter(function (f) { return f.driveId === driveId; })[0];
    if (!listed) throw new AppError('NOT_FOUND', 'This file is not part of the archive');
    var blob = DriveApp.getFileById(driveId).getBlob();
    return { fileName: blob.getName(), mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
  }

  // ------------------------------------------------------------------ reset
  function requestReset(session, archiveId) {
    var a = archiveOf(session.orgId, archiveId);
    if (!a.verified) throw new AppError('NOT_VERIFIED', 'Reset needs a verified archive. Make the archive again.');
    var t = Db.platform().table('RESET_REQUESTS');
    if (t.findOne(function (r) { return r.archive_id === archiveId && !r.executed_at && r.outcome !== 'REJECTED'; })) throw new AppError('INVALID_STATE', 'A reset is already requested for this archive');
    var changes = liveChanges(session.orgId, manifestOf(a));
    if (changes.length) throw new AppError('CHANGED_SINCE_ARCHIVE', 'The examination changed after the archive was made (' + changes.slice(0, 5).join(', ') + '). Make a new archive first.');
    var r = t.insert({ org_id: session.orgId, scope: 'EXAM', exam_id: a.exam_id, archive_id: archiveId, requested_by: session.userId, requested_at: Utils.nowIso(), outcome: 'REQUESTED' }, session.userId);
    Audit.write(session, 'RESET_REQUEST', 'RESET_REQUESTS', r.reset_id, 'OK', { examId: a.exam_id });
    return { resetId: r.reset_id };
  }

  /** Platform administrator: open reset requests across organisations. */
  function pending() {
    var orgs = {};
    Db.platform().table('ORGANIZATIONS').find().forEach(function (o) { orgs[o.org_id] = o; });
    var archives = {};
    Db.platform().table('ARCHIVES').find().forEach(function (a) { archives[a.archive_id] = a; });
    return Db.platform().table('RESET_REQUESTS').find(function (r) { return !r.executed_at && r.outcome === 'REQUESTED'; }).map(function (r) {
      var a = archives[r.archive_id] || {}, o = orgs[r.org_id] || {};
      return { resetId: r.reset_id, orgCode: o.org_code, orgName: o.full_name, scope: r.scope, examId: r.exam_id, archiveId: r.archive_id,
        verified: a.verified === true, rowCounts: a.row_counts || {}, requestedAt: r.requested_at };
    });
  }

  function codeKey(resetId, userId) { return 'resetcode:' + resetId + ':' + userId; }

  function sendCode(session, resetId) {
    var r = Db.platform().table('RESET_REQUESTS').get(resetId);
    if (!r || r.executed_at || r.outcome !== 'REQUESTED') throw new AppError('NOT_FOUND', 'Open reset request not found');
    var me = Db.platform().table('PLATFORM_USERS').get(session.userId);
    var codeValue = Utils.randomDigits(6);
    CacheService.getScriptCache().put(codeKey(resetId, session.userId), Utils.sha256Hex(codeValue), Config.get('RESET_CODE_MINUTES') * 60);
    var sent = Mailer.send(me.email, 'Reset confirmation code', 'Your one-time code to approve reset ' + resetId + ' is ' + codeValue +
      '. It is valid for ' + Config.get('RESET_CODE_MINUTES') + ' minutes. If you did not ask for it, ignore this email.');
    if (!sent.sent) throw new AppError('CODE_NOT_SENT', 'The code could not be emailed (' + sent.reason + '). Try again later.');
    return { sent: true, minutes: Config.get('RESET_CODE_MINUTES') };
  }

  function reject(session, resetId, reason) {
    var t = Db.platform().table('RESET_REQUESTS');
    var r = t.get(resetId);
    if (!r || r.executed_at || r.outcome !== 'REQUESTED') throw new AppError('NOT_FOUND', 'Open reset request not found');
    t.update(resetId, { outcome: 'REJECTED', approved_by: session.userId, approved_at: Utils.nowIso(), confirmation_text: String(reason || '').substring(0, 300) }, session.userId);
    Audit.write(session, 'RESET_REJECT', 'RESET_REQUESTS', resetId, 'OK', null);
    return { rejected: true };
  }

  /** Approves and runs the reset. The approver types the organisation code and the emailed one-time code. */
  function approve(session, resetId, orgCodeTyped, oneTimeCode) {
    var t = Db.platform().table('RESET_REQUESTS');
    var r = t.get(resetId);
    if (!r || r.executed_at || r.outcome !== 'REQUESTED') throw new AppError('NOT_FOUND', 'Open reset request not found');
    if (r.requested_by === session.userId) throw new AppError('SAME_PERSON', 'The person who requested a reset cannot approve it');
    var org = Db.platform().table('ORGANIZATIONS').get(r.org_id);
    if (String(orgCodeTyped || '').trim().toUpperCase() !== String(org.org_code).toUpperCase()) throw new AppError('CONFIRMATION_MISMATCH', 'Type the organisation code exactly');
    var cache = CacheService.getScriptCache(), key = codeKey(resetId, session.userId);
    var want = cache.get(key);
    if (!want || !Utils.safeEqual(want, Utils.sha256Hex(String(oneTimeCode || '').trim()))) throw new AppError('CODE_INVALID', 'The one-time code is wrong or has expired');
    cache.remove(key);
    var a = Db.platform().table('ARCHIVES').get(r.archive_id);
    var m = manifestOf(a);
    var check = verifyCopies(m);
    if (!a.verified || !check.ok) throw new AppError('NOT_VERIFIED', 'The archive no longer verifies: ' + check.problems.slice(0, 3).join('; '));
    var changes = liveChanges(r.org_id, m);
    if (changes.length) throw new AppError('CHANGED_SINCE_ARCHIVE', 'The examination changed after the archive was made (' + changes.slice(0, 5).join(', ') + '). Ask for a new archive.');

    var removed = Db.withLock(function () {
      var d = Db.forOrg(r.org_id);
      var exam = d.table('EXAMINATIONS').get(m.examId);
      var folder = DriveApp.getFolderById(a.folder_id);
      var liveFolder = folder.createFolder('live-files');
      if (exam.drive_folder_id) { try { DriveApp.getFolderById(exam.drive_folder_id).moveTo(liveFolder); } catch (e) { /* already moved */ } }
      [exam.exam_file_id, exam.activity_file_id].forEach(function (id) { try { DriveApp.getFileById(id).moveTo(liveFolder); } catch (e) { /* inside the moved folder */ } });
      m.files.filter(function (f) { return f.purge; }).forEach(function (f) { try { DriveApp.getFileById(f.originalDriveId).moveTo(liveFolder); } catch (e) { /* already gone */ } });
      var x = scopeCtx(d, m.examId);
      var counts = {};
      SCOPE.filter(function (s) { return s.purge; }).forEach(function (def) { counts[def.name] = d.table(def.name).purge(member(def, x)); });
      d.table('EXAMINATIONS').update(m.examId, { status: 'ARCHIVED', exam_file_id: '', activity_file_id: '', drive_folder_id: '' }, session.userId);
      t.update(resetId, { approved_by: session.userId, approved_at: Utils.nowIso(), confirmation_text: org.org_code, executed_at: Utils.nowIso(), outcome: 'DONE' }, session.userId);
      Db.platform().table('ARCHIVES').update(a.archive_id, { reset_id: resetId }, session.userId);
      return counts;
    });
    Audit.write(session, 'RESET_EXAM', 'RESET_REQUESTS', resetId, 'DONE', { orgId: r.org_id, examId: m.examId, removed: removed });
    try {
      Db.forOrg(r.org_id).table('AUDIT_LOGS').appendRaw({ at: Utils.nowIso(), user_id: session.userId, user_type: 'PLATFORM', action: 'RESET_EXAM', entity: 'EXAMINATIONS',
        entity_id: m.examId, result: 'DONE', detail: { resetId: resetId, archiveId: a.archive_id, removed: removed } }, session.userId);
    } catch (e) { /* the platform audit already holds it */ }
    return { done: true, removed: removed };
  }

  // ------------------------------------------------------------------ restore
  /** Platform administrator: restore an archived examination in place, under its original IDs. */
  function restore(session, archiveId) {
    var a = Db.platform().table('ARCHIVES').get(archiveId);
    if (!a) throw new AppError('NOT_FOUND', 'Archive not found');
    var m = manifestOf(a);
    var d = Db.forOrg(a.org_id);
    var exam = d.table('EXAMINATIONS').get(m.examId);
    if (!exam || exam.status !== 'ARCHIVED') throw new AppError('INVALID_STATE', 'Restore in place needs an examination that was reset');
    var x = scopeCtx(d, m.examId);
    var occupied = SCOPE.filter(function (s) { return s.purge && d.table(s.name).find(member(s, x)).length; }).map(function (s) { return s.name; });
    if (occupied.length) throw new AppError('NOT_EMPTY', 'Live data exists for this examination (' + occupied.join(', ') + '); restore would overwrite it');
    var check = verifyCopies(m);
    if (!check.ok) throw new AppError('NOT_VERIFIED', 'The archive does not verify: ' + check.problems.slice(0, 3).join('; '));
    var org = Db.platform().table('ORGANIZATIONS').get(a.org_id);
    var saved = JSON.parse(DriveApp.getFileById(m.records.fileId).getBlob().getDataAsString());

    var root = DriveApp.getFolderById(org.drive_root_folder_id);
    var it = root.getFoldersByName('exams');
    var examsFolder = it.hasNext() ? it.next() : root.createFolder('exams');
    var folder = examsFolder.createFolder(m.examCode + ' (restored)');
    var examFile = DriveApp.getFileById(m.spreadsheets.EXAM.copyId).makeCopy(org.org_code + ' ' + m.examCode + ' Exam', folder).getId();
    var actFile = DriveApp.getFileById(m.spreadsheets.ACTIVITY.copyId).makeCopy(org.org_code + ' ' + m.examCode + ' Activity', folder).getId();
    var newIds = {};
    m.files.filter(function (f) { return f.purge && f.copyDriveId; }).forEach(function (f) {
      newIds[f.fileId] = DriveApp.getFileById(f.copyDriveId).makeCopy(f.fileId + ' ' + (f.purpose || 'file'), folder).getId();
    });
    var restored = Db.withLock(function () {
      var counts = {};
      m.purgeTables.forEach(function (n) {
        var rec = saved.records[n];
        if (!rec || !rec.rows.length) { counts[n] = 0; return; }
        var rows = rec.rows;
        if (n === 'FILE_REGISTRY') {
          var iId = rec.header.indexOf('file_id'), iDrive = rec.header.indexOf('drive_file_id');
          rows = rows.map(function (r) { var c = r.slice(); if (newIds[c[iId]]) c[iDrive] = newIds[c[iId]]; return c; });
        }
        counts[n] = d.table(n).restoreRaw(rec.header, rows);
      });
      d.table('EXAMINATIONS').update(m.examId, { status: 'ACTIVE', exam_file_id: examFile, activity_file_id: actFile, drive_folder_id: folder.getId() }, session.userId);
      return counts;
    });
    Db.reset();
    // Compare everything again with the manifest.
    var problems = [];
    [['EXAM', examFile], ['ACTIVITY', actFile]].forEach(function (p) {
      var got = sheetSums(p[1]), want = m.spreadsheets[p[0]].sheets;
      Object.keys(want).forEach(function (n) { if (!got[n] || got[n].checksum !== want[n].checksum) problems.push(p[0] + ': ' + n); });
    });
    var d2 = Db.forOrg(a.org_id);
    var sums = recordSums(liveRecords(d2, scopeCtx(d2, m.examId)));
    m.purgeTables.forEach(function (n) { if (sums[n].checksum !== m.records.tables[n].checksum) problems.push(n); });
    Object.keys(newIds).forEach(function (id) {
      var f = m.files.filter(function (x) { return x.fileId === id; })[0];
      if (f.checksum && bytesSum(newIds[id]) !== f.checksum) problems.push('File ' + id);
    });
    Audit.write(session, 'RESTORE_EXAM', 'ARCHIVES', archiveId, problems.length ? 'MISMATCH' : 'IDENTICAL', { orgId: a.org_id, examId: m.examId, restored: restored, problems: problems });
    return { restored: restored, identical: !problems.length, problems: problems, codeVersionThen: m.codeVersion, codeVersionNow: code() };
  }

  function platformList() {
    var orgs = {};
    Db.platform().table('ORGANIZATIONS').find().forEach(function (o) { orgs[o.org_id] = o; });
    return Db.platform().table('ARCHIVES').find().reverse().slice(0, 200).map(function (a) {
      return { archiveId: a.archive_id, orgCode: (orgs[a.org_id] || {}).org_code, examId: a.exam_id, createdAt: a.created_at, verified: a.verified === true, resetId: a.reset_id || '' };
    });
  }

  return { create: create, list: list, files: files, download: download, requestReset: requestReset, pending: pending, sendCode: sendCode,
    approve: approve, reject: reject, restore: restore, platformList: platformList, verifyCopies: verifyCopies, manifestOf: manifestOf };
})();

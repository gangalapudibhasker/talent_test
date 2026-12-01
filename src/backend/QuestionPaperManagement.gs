/**
 * Question papers (architecture: "Question papers, evaluation and ranking" and
 * "Each organisation's own question PDF, one question per screen").
 *
 *   upload    PDF, DOCX, DOC, JPG or PNG; the file's first bytes must match its type. DOC/DOCX are converted
 *             to PDF for viewing (Drive advanced service); the original is kept. Stored in the organisation's
 *             confidential question-papers folder, never shared by link.
 *   replace   a new version; the previous one is kept and marked SUPERSEDED.
 *   view      the paper file, only for holders of PAPER.VIEW_BEFORE_EXAM (organisation administrators).
 *   cut       questions cut from the PDF in the browser are saved as IMAGE_MCQ questions in the organisation's
 *             bank and listed in order in PAPER_QUESTIONS. Saving again with replace=true starts the cut afresh.
 *   readiness every question has an expected time and a confirmed key; counts and marks add up.
 *
 * Delivery modes: ONLINE_ITEMS (typed bank questions), PDF_VIEW (questions cut from the uploaded PDF),
 * PRINT_ONLY (paper printed for an offline exam).
 */
var Papers = (function () {
  var MAX_BYTES = 10 * 1024 * 1024;
  var CUT_BATCH_MAX = 10;
  var TYPES = {
    'application/pdf': { magic: [0x25, 0x50, 0x44, 0x46], kind: 'PDF' },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { magic: [0x50, 0x4B, 0x03, 0x04], kind: 'DOCX' },
    'application/msword': { magic: [0xD0, 0xCF, 0x11, 0xE0], kind: 'DOC' },
    'image/png': { magic: [0x89, 0x50, 0x4E, 0x47], kind: 'IMAGE' },
    'image/jpeg': { magic: [0xFF, 0xD8, 0xFF], kind: 'IMAGE' }
  };
  var MODES = ['ONLINE_ITEMS', 'PDF_VIEW', 'PRINT_ONLY'];

  function num(v, field, min, max, required) {
    if (v === undefined || v === null || v === '') {
      if (required) throw new AppError('VALIDATION_FAILED', field + ' is required');
      return null;
    }
    var n = Number(v);
    if (isNaN(n) || n < min || n > max || Math.floor(n) !== n) throw new AppError('VALIDATION_FAILED', field + ' must be a whole number from ' + min + ' to ' + max);
    return n;
  }

  function cleanMeta(meta) {
    var mode = String(meta.delivery_mode || 'PDF_VIEW').toUpperCase();
    if (MODES.indexOf(mode) === -1) throw new AppError('VALIDATION_FAILED', 'Delivery mode must be ONLINE_ITEMS, PDF_VIEW or PRINT_ONLY');
    var title = Sanitize.text(meta.title, 150);
    if (title.length < 3) throw new AppError('VALIDATION_FAILED', 'Paper title is required');
    return {
      title: title, class: Sanitize.text(meta.class, 10), subject: Sanitize.text(meta.subject, 80), language: Sanitize.text(meta.language || 'en', 10),
      district_scope: Sanitize.text(meta.district_scope, 200), max_marks: num(meta.max_marks, 'Maximum marks', 1, 1000, true),
      total_questions: num(meta.total_questions, 'Total questions', 1, 500, true), duration_min: num(meta.duration_min, 'Duration (minutes)', 1, 600, true),
      instructions_html: Sanitize.html(meta.instructions_html, 20000), delivery_mode: mode,
      exam_id: Sanitize.text(meta.exam_id, 20), stage_id: Sanitize.text(meta.stage_id, 20)
    };
  }

  function checkFile(file) {
    if (!file || typeof file.base64 !== 'string' || !file.mimeType) throw new AppError('VALIDATION_FAILED', 'Choose a file to upload');
    var t = TYPES[file.mimeType];
    if (!t) throw new AppError('VALIDATION_FAILED', 'Only PDF, DOCX, DOC, JPG and PNG files are accepted');
    var bytes = Utilities.base64Decode(file.base64);
    if (bytes.length > MAX_BYTES) throw new AppError('VALIDATION_FAILED', 'The file must be smaller than 10 MB');
    for (var i = 0; i < t.magic.length; i++) {
      if (((bytes[i] + 256) % 256) !== t.magic[i]) throw new AppError('VALIDATION_FAILED', 'The file content does not match its type (' + t.kind + ')');
    }
    return { bytes: bytes, kind: t.kind };
  }

  /** Word files are converted to Google Docs and exported as PDF; the temporary Google Doc is removed. */
  function convertToPdf(blob, folder, name) {
    var meta = { name: name + ' (conversion)', mimeType: 'application/vnd.google-apps.document', parents: [folder.getId()] };
    var gdoc = Drive.Files.create(meta, blob);
    var pdf = DriveApp.getFileById(gdoc.id).getAs('application/pdf');
    pdf.setName(name + '.pdf');
    var pdfFile = folder.createFile(pdf);
    DriveApp.getFileById(gdoc.id).setTrashed(true);
    return pdfFile;
  }

  function store(session, db, file, checked, title) {
    var folder = DriveApp.getFolderById(db.org.drive_folders['question-papers']);
    var name = title.replace(/[^\w\s.-]/g, '').substring(0, 60) + ' ' + Utils.newId('V');
    var blob = Utilities.newBlob(checked.bytes, file.mimeType, file.fileName || name);
    var original = folder.createFile(blob);
    var reg = function (driveId, mime, size, purpose) {
      return db.table('FILE_REGISTRY').insert({ drive_file_id: driveId, purpose: purpose, owner_module: 'QUESTION_PAPERS', mime_type: mime,
        size_bytes: size, version: 1, checksum: Utils.sha256Hex(file.base64), access_class: 'CONFIDENTIAL' }, session.userId).file_id;
    };
    var out = { original_file_id: reg(original.getId(), file.mimeType, checked.bytes.length, 'PAPER_ORIGINAL'), pdf_file_id: '' };
    if (checked.kind === 'PDF') out.pdf_file_id = out.original_file_id;
    else if (checked.kind === 'DOCX' || checked.kind === 'DOC') {
      var pdf = convertToPdf(blob, folder, name);
      out.pdf_file_id = reg(pdf.getId(), 'application/pdf', pdf.getBlob().getBytes().length, 'PAPER_PDF');
    }
    out.file_id = out.pdf_file_id || out.original_file_id;
    return out;
  }

  function summary(p) {
    return { paperId: p.paper_id, title: p.title, class: p.class, subject: p.subject, language: p.language, maxMarks: p.max_marks,
      totalQuestions: p.total_questions, durationMin: p.duration_min, deliveryMode: p.delivery_mode, version: p.paper_version,
      versionGroupId: p.version_group_id, fileName: p.file_name, mimeType: p.mime_type, sizeBytes: p.size_bytes, cutState: p.cut_state,
      status: p.status, uploadedAt: p.created_at, hasPdf: !!p.pdf_file_id, examId: p.exam_id || null, stageId: p.stage_id || null };
  }

  function upload(session, meta, file) {
    var db = Db.forOrg(session.orgId);
    var m = cleanMeta(meta || {});
    var checked = checkFile(file);
    var files = store(session, db, file, checked, m.title);
    var row = db.table('QUESTION_PAPERS').insert(Object.assign(m, files, {
      paper_version: 1, version_group_id: Utils.newId('PVG'), file_name: Sanitize.text(file.fileName || '', 150), mime_type: file.mimeType,
      size_bytes: checked.bytes.length, checksum: Utils.sha256Hex(file.base64), cut_state: m.delivery_mode === 'PDF_VIEW' ? 'NOT_CUT' : ''
    }), session.userId);
    return summary(row);
  }

  function replace(session, paperId, meta, file) {
    var db = Db.forOrg(session.orgId);
    var old = db.table('QUESTION_PAPERS').get(paperId);
    if (!old || old.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Only the current version of a paper can be replaced');
    var base = {};
    ['title', 'class', 'subject', 'language', 'district_scope', 'max_marks', 'total_questions', 'duration_min', 'instructions_html',
      'delivery_mode', 'exam_id', 'stage_id'].forEach(function (f) { base[f] = old[f]; });
    var m = cleanMeta(Object.assign(base, meta || {}));
    var checked = checkFile(file);
    var files = store(session, db, file, checked, m.title);
    var row = db.table('QUESTION_PAPERS').insert(Object.assign(m, files, {
      paper_version: (Number(old.paper_version) || 1) + 1, version_group_id: old.version_group_id, supersedes_paper_id: old.paper_id,
      file_name: Sanitize.text(file.fileName || '', 150), mime_type: file.mimeType, size_bytes: checked.bytes.length,
      checksum: Utils.sha256Hex(file.base64), cut_state: m.delivery_mode === 'PDF_VIEW' ? 'NOT_CUT' : ''
    }), session.userId);
    db.table('QUESTION_PAPERS').update(old.paper_id, { status: 'SUPERSEDED' }, session.userId);
    return summary(row);
  }

  function list(session, includeSuperseded) {
    return Db.forOrg(session.orgId).table('QUESTION_PAPERS')
      .find(function (p) { return includeSuperseded ? p.status !== 'INACTIVE' : p.status === 'ACTIVE'; })
      .map(summary).reverse();
  }

  function versions(session, versionGroupId) {
    return Db.forOrg(session.orgId).table('QUESTION_PAPERS').find({ version_group_id: versionGroupId })
      .sort(function (a, b) { return a.paper_version - b.paper_version; }).map(summary);
  }

  /** The paper file for viewing, printing or cutting. Organisation administrators only (checked by the router). */
  function view(session, paperId, wantOriginal) {
    var db = Db.forOrg(session.orgId);
    var p = db.table('QUESTION_PAPERS').get(paperId);
    if (!p) throw new AppError('NOT_FOUND', 'Paper not found');
    var reg = db.table('FILE_REGISTRY').get(wantOriginal ? p.original_file_id : (p.pdf_file_id || p.original_file_id));
    if (!reg) throw new AppError('NOT_FOUND', 'Paper file not found');
    var blob = DriveApp.getFileById(reg.drive_file_id).getBlob();
    return { mimeType: reg.mime_type, fileName: p.file_name, base64: Utilities.base64Encode(blob.getBytes()) };
  }

  // ------------------------------------------------------------ cutting a PDF into questions
  function saveCut(session, paperId, batch, startOver) {
    if (!Array.isArray(batch) || !batch.length || batch.length > CUT_BATCH_MAX) {
      throw new AppError('VALIDATION_FAILED', 'Send between 1 and ' + CUT_BATCH_MAX + ' questions at a time');
    }
    var db = Db.forOrg(session.orgId);
    var p = db.table('QUESTION_PAPERS').get(paperId);
    if (!p || p.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Paper not found');
    if (p.delivery_mode !== 'PDF_VIEW') throw new AppError('INVALID_STATE', 'Only PDF_VIEW papers are cut into questions');
    var pq = db.table('PAPER_QUESTIONS');
    if (startOver) {
      pq.find({ paper_id: paperId, status: 'ACTIVE' }).forEach(function (r) {
        pq.update(r.paper_question_id, { status: 'INACTIVE' }, session.userId);
        db.table('QUESTION_BANK').update(r.question_id, { status: 'INACTIVE' }, session.userId);
      });
    }
    var used = {};
    pq.find({ paper_id: paperId, status: 'ACTIVE' }).forEach(function (r) { used[r.question_no] = true; });
    var saved = [];
    batch.forEach(function (item, i) {
      var label = 'Question ' + (item.question_no || '?');
      var no = num(item.question_no, label + ': number', 1, 500, true);
      if (used[no]) throw new AppError('VALIDATION_FAILED', label + ' is already in this paper');
      used[no] = true;
      var box = item.box || {};
      var created = Questions.create(session, {
        question_type: 'IMAGE_MCQ', image: item.image, options_count: item.options_count || 4, marks: item.marks,
        negative_marks: item.negative_marks || 0, expected_time_sec: item.expected_time_sec, subject: p.subject, class: p.class,
        language: p.language, topic: item.topic || '', key: item.correct_option ? { correct_option_labels: [item.correct_option], explanation_html: item.explanation_html || '' } : null
      }, { source_paper_id: paperId, source_page: num(item.page, label + ': page', 1, 1000, true),
        source_box: { x: Number(box.x) || 0, y: Number(box.y) || 0, w: Number(box.w) || 0, h: Number(box.h) || 0 } });
      pq.insert({ paper_id: paperId, question_id: created.questionId, question_no: no, section: Sanitize.text(item.section, 40), marks: created.marks }, session.userId);
      saved.push({ questionNo: no, questionId: created.questionId, keyState: created.keyState });
    });
    var count = pq.count({ paper_id: paperId, status: 'ACTIVE' });
    db.table('QUESTION_PAPERS').update(paperId, { cut_state: count >= p.total_questions ? 'CUT' : 'PARTLY_CUT' }, session.userId);
    return { saved: saved, questionsInPaper: count };
  }

  /** For ONLINE_ITEMS papers: the ordered list of bank questions. Replaces the previous list. */
  function setQuestions(session, paperId, items) {
    var db = Db.forOrg(session.orgId);
    var p = db.table('QUESTION_PAPERS').get(paperId);
    if (!p || p.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Paper not found');
    if (p.delivery_mode !== 'ONLINE_ITEMS') throw new AppError('INVALID_STATE', 'Only ONLINE_ITEMS papers take bank questions');
    if (!Array.isArray(items) || !items.length || items.length > 500) throw new AppError('VALIDATION_FAILED', 'Give between 1 and 500 questions');
    var seen = {};
    var rows = items.map(function (it, i) {
      var q = db.table('QUESTION_BANK').get(it.question_id);
      if (!q || q.status !== 'ACTIVE') throw new AppError('VALIDATION_FAILED', 'Question ' + (i + 1) + ' is not in the bank');
      if (seen[it.question_id]) throw new AppError('VALIDATION_FAILED', 'A question appears twice');
      seen[it.question_id] = true;
      return { paper_id: paperId, question_id: it.question_id, question_no: i + 1, section: Sanitize.text(it.section, 40),
        marks: it.marks !== undefined && it.marks !== '' ? Number(it.marks) : q.marks };
    });
    var pq = db.table('PAPER_QUESTIONS');
    pq.find({ paper_id: paperId, status: 'ACTIVE' }).forEach(function (r) { pq.update(r.paper_question_id, { status: 'INACTIVE' }, session.userId); });
    pq.insertMany(rows, session.userId);
    return { questionsInPaper: rows.length };
  }

  function questions(session, paperId) {
    var db = Db.forOrg(session.orgId);
    if (!db.table('QUESTION_PAPERS').get(paperId)) throw new AppError('NOT_FOUND', 'Paper not found');
    return db.table('PAPER_QUESTIONS').find({ paper_id: paperId, status: 'ACTIVE' })
      .sort(function (a, b) { return a.question_no - b.question_no; })
      .map(function (r) {
        var q = Questions.get(session, r.question_id);
        return { questionNo: r.question_no, section: r.section, marks: r.marks, questionId: q.questionId, type: q.type,
          expectedTimeSec: q.expectedTimeSec, keyState: q.keyState, hasImage: !!q.imageFileId, imageFileId: q.imageFileId,
          sourcePage: q.sourcePage, preview: String(q.stemHtml || '').replace(/<[^>]*>/g, ' ').substring(0, 100) };
      });
  }

  /** Can this paper be used in a live exam? Problems block; warnings are shown. */
  function readiness(session, paperId) {
    var db = Db.forOrg(session.orgId);
    var p = db.table('QUESTION_PAPERS').get(paperId);
    if (!p) throw new AppError('NOT_FOUND', 'Paper not found');
    var problems = [], warnings = [];
    if (p.status !== 'ACTIVE') problems.push('This version has been replaced; use the current version');
    if (p.delivery_mode === 'PRINT_ONLY') return { ready: problems.length === 0, problems: problems, warnings: ['Printed paper: marks are imported after the exam'] };
    var qs = questions(session, paperId);
    if (!qs.length) problems.push('The paper has no questions yet');
    if (qs.length && qs.length !== p.total_questions) problems.push('The paper says ' + p.total_questions + ' questions but has ' + qs.length);
    var missingTime = qs.filter(function (q) { return !q.expectedTimeSec; }).map(function (q) { return q.questionNo; });
    var noKey = qs.filter(function (q) { return q.keyState === 'MISSING'; }).map(function (q) { return q.questionNo; });
    var unconfirmed = qs.filter(function (q) { return q.keyState === 'WAITING_CONFIRMATION'; }).map(function (q) { return q.questionNo; });
    if (missingTime.length) problems.push('Expected time missing for questions ' + missingTime.join(', '));
    if (noKey.length) problems.push('Answer key missing for questions ' + noKey.join(', '));
    if (unconfirmed.length) problems.push('Answer key not yet confirmed by a second person for questions ' + unconfirmed.join(', '));
    var marks = qs.reduce(function (s, q) { return s + (Number(q.marks) || 0); }, 0);
    if (qs.length && marks !== Number(p.max_marks)) warnings.push('Question marks add up to ' + marks + ', but the paper says ' + p.max_marks);
    var expected = qs.reduce(function (s, q) { return s + (Number(q.expectedTimeSec) || 0); }, 0);
    if (expected > p.duration_min * 60) warnings.push('Expected times add up to ' + Math.round(expected / 60) + ' minutes, more than the ' + p.duration_min + '-minute duration');
    return { ready: problems.length === 0, problems: problems, warnings: warnings };
  }

  return { upload: upload, replace: replace, list: list, versions: versions, view: view, saveCut: saveCut, setQuestions: setQuestions,
    questions: questions, readiness: readiness, MAX_BYTES: MAX_BYTES };
})();

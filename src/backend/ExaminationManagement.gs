/**
 * Examinations: titles, creation, sittings, papers per class, student registration and preparation.
 *
 * Titles (architecture: "Creating an examination: dynamic title"):
 *
 *   English: {Organisation full name} Talent Test {Academic year}
 *   Telugu:  {Telugu name} టాలెంట్ టెస్ట్ {Academic year}     (only if the organisation has a Telugu name)
 *   Hindi:   {Hindi name} प्रतिभा परीक्षा {Academic year}      (only if the organisation has a Hindi name)
 *
 * The academic year is always entered per exam; it is never stored in code or presets.
 */
var Titles = (function () {
  var SUFFIX = { en: 'Talent Test', te: 'టాలెంట్ టెస్ట్', hi: 'प्रतिभा परीक्षा' };

  /** Accepts "YYYY-YY" or "YYYY–YY" where YY is the next year; returns it with an en dash. */
  function normalizeAcademicYear(value) {
    var m = /^\s*(\d{4})\s*[-–\/]\s*(\d{2})\s*$/.exec(String(value || ''));
    if (!m) throw new AppError('VALIDATION_FAILED', 'Academic year must look like YYYY–YY');
    var first = Number(m[1]);
    if ((first + 1) % 100 !== Number(m[2])) throw new AppError('VALIDATION_FAILED', 'The second year must follow the first');
    return m[1] + '–' + m[2];
  }

  function generate(org, academicYear) {
    var year = normalizeAcademicYear(academicYear);
    return {
      en: org.full_name + ' ' + SUFFIX.en + ' ' + year,
      te: org.full_name_te ? org.full_name_te + ' ' + SUFFIX.te + ' ' + year : '',
      hi: org.full_name_hi ? org.full_name_hi + ' ' + SUFFIX.hi + ' ' + year : '',
      academicYear: year
    };
  }

  /**
   * The title to use: an administrator's own wording if they edited it, otherwise the generated one.
   * Once the exam is published (title_locked_at set), the stored final title is returned unchanged.
   */
  function effective(exam, org) {
    if (exam.title_locked_at && exam.title_final) return exam.title_final;
    if (exam.title_custom) return exam.title_custom;
    return generate(org, exam.academic_year).en;
  }

  return { generate: generate, effective: effective, normalizeAcademicYear: normalizeAcademicYear };
})();

/**
 * Examinations of one organisation. An examination is a talent test or a mock test. Each has its own
 * Drive folder holding its Exam file (attempts, answers, results) and Activity file (exam-page events),
 * so it can be backed up, archived and reset on its own.
 */
var Exams = (function () {
  var KINDS = ['TALENT', 'MOCK'];
  var SECURITY = ['STANDARD', 'CHROME_ONLY'];

  function db(session) { return Db.forOrg(session.orgId); }
  function org(session) { return Db.platform().table('ORGANIZATIONS').get(session.orgId); }

  function classesOf(value) {
    var list = (Array.isArray(value) ? value : String(value || '').split(',')).map(function (c) { return String(c).trim(); }).filter(Boolean);
    list.forEach(function (c) { if (!/^(?:[1-9]|1[0-2])$/.test(c)) throw new AppError('VALIDATION_FAILED', 'Classes must be from 1 to 12'); });
    if (!list.length) throw new AppError('VALIDATION_FAILED', 'Choose at least one class');
    return list.filter(function (c, i) { return list.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
  }

  function view(e, o) {
    return {
      examId: e.exam_id, examCode: e.exam_code, kind: e.exam_kind, academicYear: e.academic_year, subject: e.subject,
      classes: String(e.classes || '').split(',').filter(Boolean), title: Titles.effective(e, o), titleGenerated: e.title_generated,
      titleCustom: e.title_custom, titleTe: e.title_te, securityLevel: e.security_level, showScoreAfterSubmit: !!e.show_score_after_submit,
      instructionsHtml: e.instructions_html, published: !!e.published_at, publishedAt: e.published_at || null, rowVersion: e.row_version,
      resultsPublishedAt: e.results_published_at || null, sheetsReleasedAt: e.sheets_released_at || null,
      status: e.status
    };
  }

  function nextCode(table, kind) {
    var prefix = kind === 'MOCK' ? 'M' : 'T';
    var n = table.find(function (e) { return String(e.exam_code).indexOf(prefix + '-') === 0; }).length + 1;
    return prefix + '-' + ('000' + n).slice(-4);
  }

  function cleanInput(input, existing) {
    var out = {};
    if (!existing || input.exam_kind !== undefined) {
      var kind = String(input.exam_kind || '').toUpperCase();
      if (KINDS.indexOf(kind) === -1) throw new AppError('VALIDATION_FAILED', 'Choose talent test or mock test');
      out.exam_kind = kind;
    }
    if (!existing || input.academic_year !== undefined) out.academic_year = Titles.normalizeAcademicYear(input.academic_year);
    if (input.classes !== undefined || !existing) out.classes = classesOf(input.classes).join(',');
    if (input.subject !== undefined) out.subject = Sanitize.text(input.subject, 80);
    if (input.title_custom !== undefined) out.title_custom = Sanitize.text(input.title_custom, 200);
    if (input.title_te !== undefined) out.title_te = Sanitize.text(input.title_te, 200);
    if (input.security_level !== undefined || !existing) {
      var sec = String(input.security_level || 'STANDARD').toUpperCase();
      if (SECURITY.indexOf(sec) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown security level');
      out.security_level = sec;
    }
    if (input.show_score_after_submit !== undefined) out.show_score_after_submit = !!input.show_score_after_submit;
    if (input.instructions_html !== undefined) out.instructions_html = Sanitize.html(input.instructions_html, 20000);
    return out;
  }

  /** Creates the examination, its Drive folder and its two spreadsheets. */
  function create(session, input) {
    var d = db(session), o = org(session);
    var data = cleanInput(input || {}, null);
    if (data.show_score_after_submit === undefined) data.show_score_after_submit = data.exam_kind === 'MOCK';
    var titles = Titles.generate(o, data.academic_year);
    data.title_generated = titles.en;
    if (!data.title_te) data.title_te = titles.te;
    var table = d.table('EXAMINATIONS');
    var exam = Db.withLock(function () {
      data.exam_code = nextCode(table, data.exam_kind);
      return table.insert(data, session.userId);
    });
    var root = DriveApp.getFolderById(o.drive_root_folder_id);
    var examsIt = root.getFoldersByName('exams');
    var examsFolder = examsIt.hasNext() ? examsIt.next() : root.createFolder('exams');
    var folder = examsFolder.createFolder(exam.exam_code);
    var examFile = Schema.createFile('EXAM', o.org_code + ' ' + exam.exam_code + ' Exam', folder);
    var activityFile = Schema.createFile('ACTIVITY', o.org_code + ' ' + exam.exam_code + ' Activity', folder);
    var saved = table.update(exam.exam_id, { drive_folder_id: folder.getId(), exam_file_id: examFile, activity_file_id: activityFile }, session.userId);
    return view(saved, o);
  }

  function list(session) {
    var o = org(session);
    return db(session).table('EXAMINATIONS').find(function (e) { return e.status !== 'INACTIVE' && e.status !== 'ARCHIVED'; })
      .map(function (e) { return view(e, o); }).reverse();
  }

  function require_(session, examId) {
    var e = db(session).table('EXAMINATIONS').get(examId);
    if (!e || e.status === 'INACTIVE') throw new AppError('NOT_FOUND', 'Examination not found');
    if (e.status === 'ARCHIVED') throw new AppError('ARCHIVED', 'This examination is archived. Its records are in the archive.');
    return e;
  }

  function update(session, examId, input, rowVersion) {
    var e = require_(session, examId);
    var data = cleanInput(input || {}, e);
    if (e.published_at && (data.title_custom !== undefined || data.academic_year !== undefined || data.exam_kind !== undefined)) {
      throw new AppError('INVALID_STATE', 'The title, year and kind cannot change after the examination is published');
    }
    if (data.academic_year) data.title_generated = Titles.generate(org(session), data.academic_year).en;
    if (data.classes) {
      var used = db(session).table('STAGE_PAPERS').find({ exam_id: examId, status: 'ACTIVE' }).map(function (r) { return r.class; });
      var dropped = used.filter(function (c) { return data.classes.split(',').indexOf(c) === -1; });
      if (dropped.length) throw new AppError('INVALID_STATE', 'Class ' + dropped[0] + ' already has a paper; remove the paper first');
    }
    return view(db(session).table('EXAMINATIONS').update(examId, data, session.userId, rowVersion), org(session));
  }

  /** Locks the title. Needs every class of every sitting to have a paper. */
  function publish(session, examId) {
    var e = require_(session, examId);
    if (e.published_at) return view(e, org(session));
    var d = db(session);
    var sittings = d.table('EXAMINATION_STAGES').find({ exam_id: examId, status: 'ACTIVE' });
    if (!sittings.length) throw new AppError('INVALID_STATE', 'Add a sitting first');
    var papers = d.table('STAGE_PAPERS').find({ exam_id: examId, status: 'ACTIVE' });
    var classes = String(e.classes).split(',');
    sittings.forEach(function (st) {
      classes.forEach(function (c) {
        if (!papers.some(function (p) { return p.stage_id === st.stage_id && p.class === c; })) {
          throw new AppError('INVALID_STATE', (st.title || 'Sitting') + ': class ' + c + ' has no paper yet');
        }
      });
    });
    var o = org(session);
    var now = Utils.nowIso();
    return view(d.table('EXAMINATIONS').update(examId, { title_final: Titles.effective(e, o), title_locked_at: now, title_locked_by: session.userId,
      published_at: now, published_by: session.userId }, session.userId), o);
  }

  return { create: create, list: list, get: function (s, id) { return view(require_(s, id), org(s)); }, update: update, publish: publish,
    require: require_, view: view, KINDS: KINDS };
})();

/**
 * Sittings (stages of type SITTING): when a group of students writes, for how long, and with which paper per class.
 * A sitting is created with its live control switched to "entry OFF", so no student can begin until an
 * administrator switches entry ON (see ExamControl.gs).
 */
var Sittings = (function () {
  var LATE_RULES = ['FULL_TIME', 'END_BY_CLOSE'];

  function db(session) { return Db.forOrg(session.orgId); }

  function view(st, papers) {
    return { stageId: st.stage_id, examId: st.exam_id, title: st.title, order: st.stage_order, durationMin: st.duration_min,
      lateStartRule: (st.entry_rule && st.entry_rule.lateStart) || 'FULL_TIME', state: st.state, preparedAt: st.prepared_at || null,
      preparedCount: st.prepared_count || 0, closedAt: st.closed_at || null, rowVersion: st.row_version,
      papers: (papers || []).filter(function (p) { return p.stage_id === st.stage_id; })
        .map(function (p) { return { class: p.class, paperId: p.paper_id, questionCount: p.question_count, frozenAt: p.frozen_at || null }; }) };
  }

  function clean(input) {
    var title = Sanitize.text(input.title, 120);
    if (!title) throw new AppError('VALIDATION_FAILED', 'Give the sitting a name, for example "Main sitting"');
    var dur = Number(input.duration_min);
    if (!(dur >= 5 && dur <= 600) || Math.floor(dur) !== dur) throw new AppError('VALIDATION_FAILED', 'Duration must be 5 to 600 minutes');
    var late = String(input.late_start_rule || 'FULL_TIME').toUpperCase();
    if (LATE_RULES.indexOf(late) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown late-start rule');
    return { title: title, duration_min: dur, entry_rule: { lateStart: late } };
  }

  function create(session, examId, input) {
    Exams.require(session, examId);
    var d = db(session);
    var table = d.table('EXAMINATION_STAGES');
    var data = clean(input || {});
    var st = Db.withLock(function () {
      data.exam_id = examId;
      data.stage_type = 'SITTING';
      data.stage_order = table.find({ exam_id: examId }).length + 1;
      data.scope_level = 'ORG';
      data.enabled = true;
      data.state = 'DRAFT';
      return table.insert(data, session.userId);
    });
    ExamControl.createFor(session, st);
    return view(st, []);
  }

  function require_(session, stageId) {
    var st = db(session).table('EXAMINATION_STAGES').get(stageId);
    if (!st || st.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Sitting not found');
    return st;
  }

  function started(session, st) {
    var exam = Db.forOrg(session.orgId).exam(st.exam_id);
    return exam.table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === st.stage_id && a.state !== 'NOT_STARTED'; }).length > 0;
  }

  function update(session, stageId, input, rowVersion) {
    var st = require_(session, stageId);
    if (st.state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed');
    var data = clean(Object.assign({ title: st.title, duration_min: st.duration_min, late_start_rule: (st.entry_rule || {}).lateStart }, input || {}));
    if (data.duration_min !== st.duration_min && started(session, st)) {
      throw new AppError('INVALID_STATE', 'Students have already started; give extra time to individual students instead');
    }
    return view(db(session).table('EXAMINATION_STAGES').update(stageId, data, session.userId, rowVersion), db(session).table('STAGE_PAPERS').find({ status: 'ACTIVE' }));
  }

  /** Chooses the paper a class writes in this sitting. The paper must pass its readiness check. */
  function setPaper(session, stageId, cls, paperId) {
    var st = require_(session, stageId);
    var exam = Exams.require(session, st.exam_id);
    cls = String(cls);
    if (String(exam.classes).split(',').indexOf(cls) === -1) throw new AppError('VALIDATION_FAILED', 'Class ' + cls + ' is not part of this examination');
    if (started(session, st)) throw new AppError('INVALID_STATE', 'Students have already started this sitting; the paper cannot change');
    var d = db(session);
    var paper = d.table('QUESTION_PAPERS').get(paperId);
    if (!paper || paper.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Paper not found');
    if (String(paper.class) !== cls) throw new AppError('VALIDATION_FAILED', 'This paper is for class ' + paper.class);
    if (paper.delivery_mode === 'PRINT_ONLY') throw new AppError('VALIDATION_FAILED', 'A printed paper cannot be used in an online sitting');
    var ready = Papers.readiness(session, paperId);
    if (!ready.ready) throw new AppError('PAPER_NOT_READY', 'This paper is not ready: ' + ready.problems.join('; '));
    var table = d.table('STAGE_PAPERS');
    var existing = table.findOne({ stage_id: stageId, class: cls, status: 'ACTIVE' });
    var count = d.table('PAPER_QUESTIONS').count({ paper_id: paperId, status: 'ACTIVE' });
    if (existing) {
      if (existing.paper_id === paperId) return { class: cls, paperId: paperId, questionCount: existing.question_count };
      table.update(existing.stage_paper_id, { status: 'INACTIVE' }, session.userId);
    }
    table.insert({ exam_id: st.exam_id, stage_id: stageId, class: cls, paper_id: paperId, question_count: count }, session.userId);
    if (st.state === 'PREPARED') d.table('EXAMINATION_STAGES').update(stageId, { state: 'DRAFT' }, session.userId);
    return { class: cls, paperId: paperId, questionCount: count };
  }

  function list(session, examId) {
    Exams.require(session, examId);
    var d = db(session);
    var papers = d.table('STAGE_PAPERS').find({ exam_id: examId, status: 'ACTIVE' });
    return d.table('EXAMINATION_STAGES').find({ exam_id: examId, status: 'ACTIVE' })
      .sort(function (a, b) { return a.stage_order - b.stage_order; }).map(function (st) { return view(st, papers); });
  }

  return { create: create, update: update, setPaper: setPaper, list: list, require: require_, view: view };
})();

/**
 * Registering students for a sitting, and preparing the sitting: the questions are frozen into one package
 * per class, and every registered student receives an attempt record with its own block of answer rows,
 * so that during the exam each student writes only to rows nobody else touches.
 */
var SittingRegistration = (function () {
  function db(session) { return Db.forOrg(session.orgId); }

  /** Registers every verified, active student of the exam's classes within the caller's scope. */
  function addEligible(session, stageId, filter) {
    var st = Sittings.require(session, stageId);
    if (st.state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed');
    var exam = Exams.require(session, st.exam_id);
    filter = filter || {};
    var classes = String(exam.classes).split(',');
    if (filter.classes && filter.classes.length) classes = classes.filter(function (c) { return filter.classes.map(String).indexOf(c) !== -1; });
    var d = db(session);
    var regs = d.table('REGISTRATIONS');
    var already = {};
    regs.find({ stage_id: stageId, status: 'ACTIVE' }).forEach(function (r) { already[r.student_id] = true; });
    var inScope = Authz.scopeFilter(session);
    var skippedUnverified = 0;
    var rows = d.table('STUDENTS').find(function (s) {
      if (s.status !== 'ACTIVE' || already[s.student_id] || classes.indexOf(String(s.class)) === -1) return false;
      if (filter.schoolId && s.school_id !== filter.schoolId) return false;
      if (filter.districtId && s.district_id !== filter.districtId) return false;
      if (!inScope(s)) return false;
      if (s.eligibility_status !== 'VERIFIED') { skippedUnverified++; return false; }
      return true;
    }).map(function (s) {
      return { exam_id: st.exam_id, stage_id: stageId, student_id: s.student_id, district_id: s.district_id, mandal_id: s.mandal_id,
        school_id: s.school_id, verified_by: session.userId, verified_at: Utils.nowIso(), eligibility: 'ELIGIBLE' };
    });
    regs.insertMany(rows, session.userId);
    if (rows.length && st.state === 'PREPARED') d.table('EXAMINATION_STAGES').update(stageId, { state: 'DRAFT' }, session.userId);
    return { registered: rows.length, alreadyRegistered: Object.keys(already).length, skippedUnverified: skippedUnverified };
  }

  function summary(session, stageId) {
    var st = Sittings.require(session, stageId);
    var inScope = Authz.scopeFilter(session);
    var d = db(session);
    var students = {};
    d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    var regs = d.table('REGISTRATIONS').find(function (r) { return r.stage_id === stageId && r.status === 'ACTIVE' && inScope(r); });
    var attempts = {};
    Db.forOrg(session.orgId).exam(st.exam_id).table('EXAM_ATTEMPTS').find({ stage_id: stageId }).forEach(function (a) { attempts[a.student_id] = a; });
    var byClass = {};
    var notPrepared = 0;
    regs.forEach(function (r) {
      var c = (students[r.student_id] || {}).class || '?';
      byClass[c] = (byClass[c] || 0) + 1;
      if (!attempts[r.student_id]) notPrepared++;
    });
    return { registered: regs.length, byClass: byClass, notPrepared: notPrepared };
  }

  /**
   * Prepares the next batch. Call repeatedly until `remaining` is 0. Safe to call again after adding students
   * or after an interruption: students who already have an attempt are skipped.
   */
  function prepare(session, stageId) {
    var st = Sittings.require(session, stageId);
    if (st.state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed');
    var d = db(session);
    var examDb = d.exam(st.exam_id);
    var stagePapers = d.table('STAGE_PAPERS').find({ stage_id: stageId, status: 'ACTIVE' });
    var exam = Exams.require(session, st.exam_id);
    var missing = String(exam.classes).split(',').filter(function (c) { return !stagePapers.some(function (p) { return p.class === c; }); });
    if (missing.length) throw new AppError('INVALID_STATE', 'Class ' + missing[0] + ' has no paper in this sitting yet');

    // 1. freeze a package per class (once; a changed paper choice creates a new STAGE_PAPERS row without a package)
    var packages = {};
    stagePapers.forEach(function (sp) {
      if (!sp.package_file_id) sp = ExamPackages.freeze(session, st, sp);
      else sp.questionIds = ExamPackages.meta(session.orgId, sp.stage_paper_id).map(function (q) { return q.qid; });
      packages[sp.class] = sp;
    });

    // 2. attempts for registered students who have none
    var students = {};
    d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    var attemptsTable = examDb.table('EXAM_ATTEMPTS');
    var have = {};
    attemptsTable.find({ stage_id: stageId }).forEach(function (a) { have[a.student_id] = true; });
    var pending = d.table('REGISTRATIONS').find(function (r) { return r.stage_id === stageId && r.status === 'ACTIVE' && !have[r.student_id]; });
    var batch = pending.slice(0, Config.get('EXAM_PREPARE_BATCH'));
    var responses = [], attempts = [];
    batch.forEach(function (r) {
      var s = students[r.student_id];
      var sp = s && packages[String(s.class)];
      if (!sp) return;
      var attemptId = Utils.newId('ATT');
      attempts.push({ attempt_id: attemptId, exam_id: st.exam_id, stage_id: stageId, student_id: r.student_id, paper_id: sp.paper_id,
        stage_paper_id: sp.stage_paper_id, class: String(s.class), district_id: s.district_id, mandal_id: s.mandal_id, school_id: s.school_id,
        question_count: sp.question_count, answered_count: 0, paused_ms_total: 0, session_count: 0, state: 'NOT_STARTED',
        _offset: responses.length });
      for (var n = 1; n <= sp.question_count; n++) {
        responses.push({ response_id: attemptId + ':' + n, attempt_id: attemptId, student_id: r.student_id, exam_id: st.exam_id, stage_id: stageId,
          question_id: sp.questionIds[n - 1], answer_status: 'NOT_VISITED', response_version: 0, is_final: false });
      }
    });
    if (attempts.length) {
      Db.withLock(function () {
        var inserted = examDb.table('STUDENT_RESPONSES').insertMany(responses, session.userId, { skipDuplicateCheck: true });
        attempts.forEach(function (a) { a.response_block_start = inserted.firstRow + a._offset; delete a._offset; });
        attemptsTable.insertMany(attempts, session.userId);
      });
    }
    var remaining = pending.length - batch.length;
    var patch = { prepared_count: Object.keys(have).length + attempts.length };
    if (!remaining) { patch.state = 'PREPARED'; patch.prepared_at = Utils.nowIso(); }
    d.table('EXAMINATION_STAGES').update(stageId, patch, session.userId);
    return { prepared: attempts.length, remaining: remaining, total: patch.prepared_count };
  }

  return { addEligible: addEligible, summary: summary, prepare: prepare };
})();


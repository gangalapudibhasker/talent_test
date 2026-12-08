/**
 * The student's examination: list of tests, start or resume, the paper, saving, submitting.
 *
 * The server owns the clock. A student's deadline is worked out on the server from the moment the attempt
 * began, the sitting's duration, any pause of the sitting, any extra time given, and the latest finish time.
 * The browser only shows a countdown from the server's answer and is corrected on every save.
 *
 * Each attempt keeps a small "core" record in the cache: where its rows are, its deadline inputs and the
 * current session key. Starting again on another device gives a new session key; the older page is told
 * that it has been replaced and stops saving. So one student cannot run the exam on two devices at once.
 */
var ExamEngine = (function () {

  function coreKey(attemptId) { return 'atc:' + attemptId; }
  function cache() { return CacheService.getScriptCache(); }
  function putCore(core) { cache().put(coreKey(core.attemptId), JSON.stringify(core), Config.get('EXAM_CACHE_SECONDS')); }
  function forgetCore(attemptId) { cache().remove(coreKey(attemptId)); }

  /** Rebuilds the core of an attempt from the sheets. */
  function buildCore(orgId, examId, attemptId) {
    var d = Db.forOrg(orgId);
    var exam = d.table('EXAMINATIONS').get(examId);
    if (!exam) throw new AppError('NOT_FOUND', 'Examination not found');
    var ex = Db.examFiles(orgId, exam.exam_file_id, exam.activity_file_id);
    var found = ex.table('EXAM_ATTEMPTS').findWithRow({ attempt_id: attemptId })[0];
    if (!found) throw new AppError('NOT_FOUND', 'Attempt not found');
    var extra = ex.table('ATTEMPT_ADJUSTMENTS').find({ attempt_id: attemptId, kind: 'EXTRA_TIME' })
      .reduce(function (s, x) { return s + (Number(x.amount_ms) || 0); }, 0);
    var core = {
      orgId: orgId, attemptId: attemptId, examId: examId, stageId: found.stage_id, studentId: found.student_id, districtId: found.district_id,
      examFileId: exam.exam_file_id, activityFileId: exam.activity_file_id, row: found.__row, blockStart: found.response_block_start,
      count: found.question_count, spId: found.stage_paper_id, startedAt: found.started_at || null, state: found.state,
      sessionNo: found.session_count || 0, sessionKeyHash: found.session_key_hash || '', extraMs: extra,
      showScore: !!exam.show_score_after_submit, kind: exam.exam_kind, submittedAt: found.submitted_at || null
    };
    putCore(core);
    return core;
  }

  function getCore(session, examId, attemptId) {
    var raw = cache().get(coreKey(attemptId));
    var core = raw ? JSON.parse(raw) : null;
    if (!core) core = buildCore(session.orgId, examId, attemptId);
    if (core.orgId !== session.orgId || core.studentId !== session.userId) throw new AppError('SCOPE_DENIED', 'This is not your attempt');
    return core;
  }

  // ------------------------------------------------------------ clock
  function overlap(fromMs, toMs, startMs) { return Math.max(0, toMs - Math.max(fromMs, startMs)); }

  /** Milliseconds since epoch at which the attempt ends (before the save grace period). */
  function deadlineMs(core, ctl, nowMs) {
    var start = new Date(core.startedAt).getTime();
    var pauses = (ctl.pauseLog || []).slice();
    if (ctl.pausedAt) pauses.push({ from: ctl.pausedAt, to: new Date(nowMs).toISOString() });
    var paused = pauses.reduce(function (s, p) { return s + overlap(new Date(p.from).getTime(), new Date(p.to).getTime(), start); }, 0);
    var dur = (Number(ctl.durationMin) || 0) * 60000;
    var end = start + dur + paused + (core.extraMs || 0);
    var cap = ctl.latestFinishAt ? new Date(ctl.latestFinishAt).getTime()
      : (ctl.lateStart === 'END_BY_CLOSE' && ctl.opensAt ? new Date(ctl.opensAt).getTime() + dur : null);
    if (cap) end = Math.min(end, cap + paused + (core.extraMs || 0));
    return end;
  }

  function status(core, ctl, nowMs) {
    var out = { state: core.state, serverNow: new Date(nowMs).toISOString(), paused: ctl.session === 'PAUSED', closed: ctl.session === 'CLOSED',
      entry: ctl.entry };
    if (core.startedAt && core.state !== 'SUBMITTED') out.deadline = new Date(deadlineMs(core, ctl, nowMs)).toISOString();
    return out;
  }

  // ------------------------------------------------------------ student list
  function myTests(session) {
    var d = Db.forOrg(session.orgId);
    var regs = d.table('REGISTRATIONS').find({ student_id: session.userId, status: 'ACTIVE' });
    if (!regs.length) return [];
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var stages = {}, exams = {};
    d.table('EXAMINATION_STAGES').find({ status: 'ACTIVE' }).forEach(function (s) { stages[s.stage_id] = s; });
    d.table('EXAMINATIONS').find().forEach(function (e) { exams[e.exam_id] = e; });
    var districtId = ((session.roles || [])[0] || {}).district_id;
    return regs.map(function (r) {
      var st = stages[r.stage_id], e = st && exams[st.exam_id];
      if (!st || !e || !e.published_at || !e.exam_file_id) return null;
      var a = Db.examFiles(session.orgId, e.exam_file_id, e.activity_file_id).table('EXAM_ATTEMPTS').findOne({ stage_id: st.stage_id, student_id: session.userId });
      var ctl = ExamControl.effective(session.orgId, st.stage_id, districtId);
      var state;
      if (a && a.state === 'SUBMITTED') state = 'SUBMITTED';
      else if (ctl.session === 'CLOSED' || st.state === 'CLOSED') state = 'CLOSED';
      else if (a && a.state === 'IN_PROGRESS') state = 'IN_PROGRESS';
      else if (ctl.entry !== 'ON') state = 'NOT_OPEN';
      else state = a ? 'OPEN' : 'NOT_PREPARED';
      var item = { examId: e.exam_id, stageId: st.stage_id, title: Titles.effective(e, org), titleTe: e.title_te || '', sitting: st.title,
        kind: e.exam_kind, durationMin: st.duration_min, questionCount: a ? a.question_count : null, state: state, paused: ctl.session === 'PAUSED',
        securityLevel: e.security_level, instructionsHtml: e.instructions_html || '', attemptId: a ? a.attempt_id : null };
      if (state === 'SUBMITTED' && e.show_score_after_submit && a.result_summary) item.result = a.result_summary;
      return item;
    }).filter(Boolean);
  }

  // ------------------------------------------------------------ start / resume
  /**
   * client: { isChrome, browser, uaHash }. Starts the attempt (entry must be ON) or resumes it
   * (allowed while sessions are RUNNING or PAUSED, even after entry is OFF).
   */
  function start(session, stageId, client) {
    client = client || {};
    var d = Db.forOrg(session.orgId);
    if (!d.table('REGISTRATIONS').findOne({ stage_id: stageId, student_id: session.userId, status: 'ACTIVE' })) {
      throw new AppError('NOT_REGISTERED', 'You are not registered for this test');
    }
    var st = d.table('EXAMINATION_STAGES').get(stageId);
    var exam = d.table('EXAMINATIONS').get(st.exam_id);
    if (!exam.published_at) throw new AppError('NOT_OPEN', 'This test has not opened yet');
    if (exam.security_level === 'CHROME_ONLY' && !client.isChrome) {
      throw new AppError('CHROME_REQUIRED', 'This test opens only in the Google Chrome browser. Open the same link in Chrome.');
    }
    var ex = Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id);
    var found = ex.table('EXAM_ATTEMPTS').findWithRow({ stage_id: stageId, student_id: session.userId })[0];
    if (!found) throw new AppError('NOT_PREPARED', 'Your test paper is not ready yet. Please tell your teacher or coordinator.');
    var ctl = ExamControl.effective(session.orgId, stageId, found.district_id);
    if (found.state === 'SUBMITTED') throw new AppError('ALREADY_SUBMITTED', 'You have already submitted this test');
    if (ctl.session === 'CLOSED') throw new AppError('CLOSED', 'This test has closed');
    var now = Utils.nowIso();
    var resumed = found.state === 'IN_PROGRESS';
    if (!resumed) {
      if (ctl.entry !== 'ON') throw new AppError('ENTRY_CLOSED', 'Entry to this test is closed now');
      found.state = 'IN_PROGRESS';
      found.started_at = now;
    }
    found.session_count = (Number(found.session_count) || 0) + 1;
    found.browser = Sanitize.text(client.browser, 80);
    var core = buildCore(session.orgId, exam.exam_id, found.attempt_id);
    var sessionKey = Utils.randomToken();
    found.session_key_hash = Utils.sha256Hex(sessionKey);
    core.state = found.state; core.startedAt = found.started_at; core.sessionNo = found.session_count;
    core.sessionKeyHash = found.session_key_hash;
    if (!resumed) found.deadline_at = new Date(deadlineMs(core, ctl, Date.now())).toISOString();
    ex.table('EXAM_ATTEMPTS').writeAt(found.__row, [found], [found.attempt_id], session.userId);
    putCore(core);
    Activity.session(core, resumed ? 'RESUME' : 'START', client.uaHash, session.userId);
    var res = status(core, ctl, Date.now());
    res.attemptId = core.attemptId;
    res.examId = core.examId;
    res.sessionKey = sessionKey;
    res.resumed = resumed;
    res.questionCount = core.count;
    res.saveIntervalSec = Config.get('EXAM_SAVE_INTERVAL_SEC');
    res.saved = Answers.current(core);
    return res;
  }

  function checkSession(core, sessionKey) {
    if (!core.sessionKeyHash || typeof sessionKey !== 'string' || !Utils.safeEqual(core.sessionKeyHash, Utils.sha256Hex(sessionKey))) {
      throw new AppError('SESSION_REPLACED', 'This test was opened again on another page or device. Continue there, or press Start again here.');
    }
  }

  /** The frozen paper (questions, options, images; never the answer key), as JSON text. */
  function paper(session, examId, attemptId, sessionKey) {
    var core = getCore(session, examId, attemptId);
    checkSession(core, sessionKey);
    if (core.state !== 'IN_PROGRESS') throw new AppError('INVALID_STATE', 'This attempt is not in progress');
    return ExamPackages.json(session.orgId, core.spId);
  }

  // ------------------------------------------------------------ save / submit
  function finalize(core, submitType, actor) {
    if (core.state === 'SUBMITTED') return null;
    var meta = ExamPackages.meta(core.orgId, core.spId);
    var answered = Answers.writeFinal(core, actor);
    var t = Db.examFiles(core.orgId, core.examFileId, core.activityFileId).table('EXAM_ATTEMPTS');
    var row = t.readAt(core.row, 1)[0];
    if (row.attempt_id !== core.attemptId) throw new AppError('DB_LOCATOR_STALE', 'Attempt row moved');
    if (row.state === 'SUBMITTED') { core.state = 'SUBMITTED'; putCore(core); return row.result_summary || null; }
    var summary = null;
    if (core.showScore) {
      var s = Scoring.score(core.orgId, meta, Answers.current(core).answers, false);
      summary = { correct: s.correct, incorrect: s.incorrect, unanswered: s.unanswered, score: s.score, maxScore: s.maxScore };
    }
    var now = Utils.nowIso();
    row.state = 'SUBMITTED'; row.submitted_at = now; row.submit_type = submitType; row.answered_count = answered;
    row.last_saved_at = now; if (summary) row.result_summary = summary;
    t.writeAt(core.row, [row], [core.attemptId], actor);
    core.state = 'SUBMITTED'; core.submittedAt = now;
    putCore(core);
    return summary;
  }

  function saveInternal(session, examId, attemptId, payload, isSubmit) {
    var core = getCore(session, examId, attemptId);
    checkSession(core, payload.sessionKey);
    var nowMs = Date.now();
    var ctl = ExamControl.effective(session.orgId, core.stageId, core.districtId);
    if (core.state === 'SUBMITTED') return status(core, ctl, nowMs);
    if (core.state !== 'IN_PROGRESS') throw new AppError('INVALID_STATE', 'Start the test first');
    var end = deadlineMs(core, ctl, nowMs);
    var grace = Config.get('EXAM_SAVE_GRACE_SEC') * 1000;
    var meta = ExamPackages.meta(session.orgId, core.spId);
    var changed = 0;
    if (nowMs <= end + grace) changed = Answers.apply(core, meta, payload.seq, payload.answers, session.userId);
    Activity.record(core, payload.seq, payload.events, session.userId);
    var res;
    var summary = null;
    if (isSubmit) summary = finalize(core, 'STUDENT', session.userId);
    else if (ctl.session === 'CLOSED') summary = finalize(core, 'CLOSED_BY_ADMIN', session.userId);
    else if (nowMs > end) summary = finalize(core, 'TIME_UP', session.userId);
    res = status(core, ctl, nowMs);
    res.changed = changed;
    res.savedSeq = Number(payload.seq) || 0;
    if (core.state === 'SUBMITTED' && core.showScore) {
      var s = Scoring.score(session.orgId, meta, Answers.current(core).answers, true);
      res.result = summary || { correct: s.correct, incorrect: s.incorrect, unanswered: s.unanswered, score: s.score, maxScore: s.maxScore };
      res.review = s.review;
    }
    return res;
  }

  function save(session, examId, attemptId, payload) { return saveInternal(session, examId, attemptId, payload || {}, false); }
  function submit(session, examId, attemptId, payload) { return saveInternal(session, examId, attemptId, payload || {}, true); }

  /**
   * Submits, with what was saved, every attempt of a sitting that can no longer continue: its time is over
   * (plus the grace period) or its sessions are closed. Call repeatedly until `remaining` is 0.
   */
  function finalizeBatch(session, stageId, districtId) {
    var st = Sittings.require(session, stageId);
    var ex = Db.forOrg(session.orgId).exam(st.exam_id);
    var inScope = Authz.scopeFilter(session);
    var nowMs = Date.now();
    var grace = Config.get('EXAM_SAVE_GRACE_SEC') * 1000;
    var candidates = ex.table('EXAM_ATTEMPTS').find(function (a) {
      return a.stage_id === stageId && a.state === 'IN_PROGRESS' && inScope(a) && (!districtId || a.district_id === districtId);
    });
    var due = [], stillWriting = 0;
    candidates.forEach(function (a) {
      var ctl = ExamControl.effective(session.orgId, stageId, a.district_id);
      var raw = cache().get(coreKey(a.attempt_id));
      var core = raw ? JSON.parse(raw) : buildCore(session.orgId, st.exam_id, a.attempt_id);
      if (ctl.session === 'CLOSED') due.push({ core: core, type: 'CLOSED_BY_ADMIN' });
      else if (nowMs > deadlineMs(core, ctl, nowMs) + grace) due.push({ core: core, type: 'TIME_UP' });
      else stillWriting++;
    });
    var batch = due.slice(0, Config.get('EXAM_FINALIZE_BATCH'));
    batch.forEach(function (x) { finalize(x.core, x.type, session.userId); });
    return { submitted: batch.length, remaining: due.length - batch.length, stillWriting: stillWriting };
  }

  return { myTests: myTests, start: start, paper: paper, save: save, submit: submit, finalizeBatch: finalizeBatch, forgetCore: forgetCore,
    refreshCore: buildCore,
    deadlineMs: deadlineMs };
})();

/**
 * Withheld results (Phase 8). Decision of the user: one approval is enough.
 *
 *   The organisation administrator, or a district administrator for their own district, withholds a result in one
 *   step (WITHHELD). An examination committee member may propose it instead (PROPOSED); any one of those
 *   administrators then approves (WITHHELD) or rejects (REJECTED) the proposal.
 *   The student may send an explanation within the review period. The organisation administrator records the
 *   final decision: CLEARED (everything is released) or CANCELLED (the result stays cancelled unless reopened).
 *
 * While WITHHELD or CANCELLED, the student sees only a neutral notice: no marks, rank or response sheet. The merit
 * list leaves them unranked, and a results run computed while any hold is open is marked provisional. Every step
 * is recorded here and in the audit log. No indicator or rule ever withholds a result by itself.
 */
var ResultHolds = (function () {
  var REASONS = ['IDENTICAL_ANSWERS', 'IMPERSONATION', 'DEVICE_MISUSE', 'OUTSIDE_HELP', 'OTHER'];

  function ctx(session, examId) {
    var exam = Exams.require(session, examId);
    return { d: Db.forOrg(session.orgId), exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id) };
  }

  function attemptOf(session, c, attemptId) {
    var a = c.ex.table('EXAM_ATTEMPTS').get(attemptId);
    if (!a) throw new AppError('NOT_FOUND', 'Attempt not found');
    Authz.requireRecord(session, a);
    if (a.state !== 'SUBMITTED') throw new AppError('INVALID_STATE', 'Only a submitted attempt can be withheld');
    return a;
  }

  function openHold(c, attemptId) {
    return c.ex.table('RESULT_HOLDS').find({ attempt_id: attemptId }).filter(function (h) { return ['PROPOSED', 'WITHHELD', 'CANCELLED'].indexOf(h.state) !== -1; })[0] || null;
  }

  function clean(input) {
    var reason = String(input.reasonCategory || '').toUpperCase();
    if (REASONS.indexOf(reason) === -1) throw new AppError('VALIDATION_FAILED', 'Choose a reason');
    var remarks = Sanitize.text(input.remarks, 2000);
    if (remarks.length < 10) throw new AppError('VALIDATION_FAILED', 'Write the reasons (at least 10 characters)');
    var days = input.reviewPeriodDays === undefined || input.reviewPeriodDays === '' ? Config.get('HOLD_REVIEW_DAYS') : Number(input.reviewPeriodDays);
    if (!(days >= 1 && days <= 60) || Math.floor(days) !== days) throw new AppError('VALIDATION_FAILED', 'Review period must be 1 to 60 days');
    var flags = Array.isArray(input.flagIds) ? input.flagIds.map(String).slice(0, 50).join(',') : '';
    return { reason_category: reason, remarks: remarks, review_period_days: days, integrity_flag_ids: flags };
  }

  function view(h, n) {
    var s = (n && n.student[h.student_id]) || {};
    return { holdId: h.hold_id, examId: h.exam_id, attemptId: h.attempt_id, studentId: h.student_id, name: s.name || '', registrationNumber: s.registration_number || '',
      reason: h.reason_category, remarks: h.remarks, state: h.state, proposedBy: h.proposed_by, proposedAt: h.proposed_at, approvedBy: h.approved_by || '',
      approvedAt: h.approved_at || null, reviewDays: h.review_period_days, notifiedAt: h.notified_at || null, explanation: h.explanation_text || '',
      explainedAt: h.explained_at || null, explanationFiles: h.explanation_file_ids ? String(h.explanation_file_ids).split(',') : [],
      recommendation: h.committee_recommendation || '', decidedBy: h.decided_by || '', decidedAt: h.decided_at || null, decisionRemarks: h.decision_remarks || '' };
  }

  /** Withholds the result at once (one approval). Approves an open proposal for the same attempt if there is one. */
  function withhold(session, examId, attemptId, input) {
    var c = ctx(session, examId);
    var a = attemptOf(session, c, attemptId);
    var data = clean(input || {});
    var now = Utils.nowIso();
    var t = c.ex.table('RESULT_HOLDS');
    var cur = openHold(c, attemptId);
    if (cur && cur.state !== 'PROPOSED') throw new AppError('INVALID_STATE', 'This result is already ' + cur.state.toLowerCase());
    var saved = cur ? t.update(cur.hold_id, Object.assign(data, { state: 'WITHHELD', approved_by: session.userId, approved_at: now }), session.userId) :
      t.insert(Object.assign(data, { exam_id: examId, stage_id: a.stage_id, attempt_id: attemptId, student_id: a.student_id, district_id: a.district_id,
        proposed_by: session.userId, proposed_at: now, approved_by: session.userId, approved_at: now, state: 'WITHHELD' }), session.userId);
    CertificateVerification.onHold(session.orgId, examId, a.student_id, 'WITHHELD', session.userId);
    return view(saved);
  }

  /** A committee member proposes withholding; an administrator then approves or rejects. */
  function propose(session, examId, attemptId, input) {
    var c = ctx(session, examId);
    var a = attemptOf(session, c, attemptId);
    if (openHold(c, attemptId)) throw new AppError('INVALID_STATE', 'There is already an open withholding for this result');
    var data = clean(input || {});
    return view(c.ex.table('RESULT_HOLDS').insert(Object.assign(data, { exam_id: examId, stage_id: a.stage_id, attempt_id: attemptId, student_id: a.student_id,
      district_id: a.district_id, proposed_by: session.userId, proposed_at: Utils.nowIso(), state: 'PROPOSED' }), session.userId));
  }

  function load(session, c, holdId) {
    var h = c.ex.table('RESULT_HOLDS').get(holdId);
    if (!h) throw new AppError('NOT_FOUND', 'Not found');
    Authz.requireRecord(session, h);
    return h;
  }

  function approve(session, examId, holdId) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    if (h.state !== 'PROPOSED') throw new AppError('INVALID_STATE', 'Only a proposal can be approved');
    var saved = c.ex.table('RESULT_HOLDS').update(holdId, { state: 'WITHHELD', approved_by: session.userId, approved_at: Utils.nowIso() }, session.userId);
    CertificateVerification.onHold(session.orgId, examId, h.student_id, 'WITHHELD', session.userId);
    return view(saved);
  }

  function reject(session, examId, holdId, remarks) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    if (h.state !== 'PROPOSED') throw new AppError('INVALID_STATE', 'Only a proposal can be rejected');
    remarks = Sanitize.text(remarks, 2000);
    if (remarks.length < 5) throw new AppError('VALIDATION_FAILED', 'Give a reason for rejecting');
    return view(c.ex.table('RESULT_HOLDS').update(holdId, { state: 'REJECTED', decided_by: session.userId, decided_at: Utils.nowIso(), decision_remarks: remarks }, session.userId));
  }

  /** The organisation administrator's final decision: CLEARED or CANCELLED. Reopen turns CANCELLED back to WITHHELD. */
  function decide(session, examId, holdId, decision, remarks) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    decision = String(decision || '').toUpperCase();
    remarks = Sanitize.text(remarks, 2000);
    if (remarks.length < 5) throw new AppError('VALIDATION_FAILED', 'Write the reasons for the decision');
    var patch;
    if (decision === 'REOPEN') {
      if (h.state !== 'CANCELLED') throw new AppError('INVALID_STATE', 'Only a cancelled result can be reopened');
      patch = { state: 'WITHHELD', decision_remarks: 'Reopened: ' + remarks, decided_by: session.userId, decided_at: Utils.nowIso() };
    } else {
      if (['CLEARED', 'CANCELLED'].indexOf(decision) === -1) throw new AppError('VALIDATION_FAILED', 'Decision must be cleared or cancelled');
      if (h.state !== 'WITHHELD') throw new AppError('INVALID_STATE', 'Only a withheld result can be decided');
      var rec = c.ex.table('INTEGRITY_REVIEWS').find({ attempt_id: h.attempt_id }).filter(function (r) { return r.recommendation; }).pop();
      patch = { state: decision, decided_by: session.userId, decided_at: Utils.nowIso(), decision_remarks: remarks, committee_recommendation: rec ? rec.recommendation : '' };
    }
    var out = c.ex.table('RESULT_HOLDS').update(holdId, patch, session.userId);
    CertificateVerification.onHold(session.orgId, examId, h.student_id, patch.state, session.userId);
    var runs = c.ex.table('RANKING_RUNS');
    var current = runs.findOne({ exam_id: examId, is_current: true });
    if (current && patch.state === 'CLEARED') {
      runs.update(current.run_id, { notes: 'A withheld result was cleared: compute results again so the student is ranked' }, session.userId);
    }
    return view(out);
  }

  /** Records that the student or guardian was informed (the message itself is sent through communication). */
  function markInformed(session, examId, holdId) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    if (h.state !== 'WITHHELD') throw new AppError('INVALID_STATE', 'Only a withheld result is notified');
    return view(c.ex.table('RESULT_HOLDS').update(holdId, { notified_at: Utils.nowIso() }, session.userId));
  }

  /** The neutral notice: no details of evidence or of any other student. */
  function notice(session, examId, holdId) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    var s = c.d.table('STUDENTS').get(h.student_id) || {};
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var days = Number(h.review_period_days) || Config.get('HOLD_REVIEW_DAYS');
    return { text: 'Dear ' + s.name + ' (' + s.registration_number + '),\n\nYour result in ' + Titles.effective(c.exam, org) + ' is withheld while it is verified. ' +
      'You may send an explanation and any documents through the student portal (My results) within ' + days + ' days. ' +
      'You will be informed of the decision.\n\n' + org.full_name };
  }

  /** The student's explanation (text and an optional PDF or image), while the review period is open. */
  function explain(session, examId, input) {
    var c = ctx(session, examId);
    var h = c.ex.table('RESULT_HOLDS').find({ student_id: session.userId, state: 'WITHHELD' })[0];
    if (!h) throw new AppError('NOT_FOUND', 'There is nothing to explain');
    var until = Utils.addMinutes(h.approved_at, (Number(h.review_period_days) || Config.get('HOLD_REVIEW_DAYS')) * 1440);
    if (Utils.isPast(until)) throw new AppError('INVALID_STATE', 'The time for sending an explanation has ended');
    var text = Sanitize.text(input.text, 4000);
    if (text.length < 10) throw new AppError('VALIDATION_FAILED', 'Write your explanation (at least 10 characters)');
    var files = h.explanation_file_ids ? String(h.explanation_file_ids).split(',') : [];
    if (input.document) {
      var bytes = Utilities.base64Decode(input.document.base64);
      if (bytes.length > 5 * 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'The document is larger than 5 MB');
      var b = function (i) { return (bytes[i] + 256) % 256; };
      var kind = b(0) === 0x25 && b(1) === 0x50 ? 'application/pdf' : b(0) === 0x89 && b(1) === 0x50 ? 'image/png' : b(0) === 0xFF && b(1) === 0xD8 ? 'image/jpeg' : null;
      if (!kind) throw new AppError('VALIDATION_FAILED', 'Attach a PDF, PNG or JPEG');
      var file = DriveApp.getFolderById(c.exam.drive_folder_id).createFile(Utilities.newBlob(bytes, kind, 'explanation-' + h.hold_id));
      var reg = c.d.table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'HOLD_EXPLANATION', owner_module: 'RESULT_HOLDS', exam_id: examId,
        mime_type: kind, size_bytes: bytes.length, version: 1, access_class: 'CONFIDENTIAL' }, session.userId);
      files.push(reg.file_id);
    }
    c.ex.table('RESULT_HOLDS').update(h.hold_id, { explanation_text: text, explanation_file_ids: files.join(','), explained_at: Utils.nowIso() }, session.userId);
    return { received: true };
  }

  function list(session, examId, state) {
    var c = ctx(session, examId);
    var inScope = Authz.scopeFilter(session);
    var n = { student: {} };
    c.d.table('STUDENTS').find().forEach(function (s) { n.student[s.student_id] = s; });
    return c.ex.table('RESULT_HOLDS').find(function (h) { return inScope(h) && (!state || h.state === state); }).reverse().map(function (h) { return view(h, n); });
  }

  /** A document attached by the student, for administrators who may see the attempt. */
  function document(session, examId, holdId, fileId) {
    var c = ctx(session, examId);
    var h = load(session, c, holdId);
    if (String(h.explanation_file_ids || '').split(',').indexOf(fileId) === -1) throw new AppError('NOT_FOUND', 'Document not found');
    var reg = c.d.table('FILE_REGISTRY').get(fileId);
    return { mimeType: reg.mime_type, base64: Utilities.base64Encode(DriveApp.getFileById(reg.drive_file_id).getBlob().getBytes()) };
  }

  return { withhold: withhold, propose: propose, approve: approve, reject: reject, decide: decide, markInformed: markInformed, notice: notice,
    explain: explain, list: list, document: document, REASONS: REASONS };
})();

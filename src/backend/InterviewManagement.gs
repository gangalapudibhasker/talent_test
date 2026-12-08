/**
 * Interview and verification (Phase 9, optional) and final selection with awards.
 *
 *   Setup       criteria (name and maximum marks) and the weights of the written test and the interview
 *   Panels      a name, members (organisation administrators or committee members of this examination), venue/link
 *   Allocation  approved shortlisted candidates are spread across panels with consecutive time slots
 *   Evaluation  each member marks each candidate of their panel on every criterion, independently: members never
 *               see each other's marks; a member can correct their own marks until the selection is approved
 *   Result      interview % = average of the members' totals ÷ maximum; combined = written % × written weight +
 *               interview % × interview weight; ranked per class (ties: higher written %, else shared rank)
 *
 * Final selection turns ranks into awards (First, Second, Third, Merit, Special), per class, for the whole
 * organisation or for each district, from the interview result or directly from the published written results
 * when there is no interview. Proposed first, then approved by the organisation administrator. Withheld and
 * cancelled results never receive an award. Certificates (Phase 10) are issued from approved selections.
 */
var Interviews = (function () {
  function isOrgAdmin(session) { return (session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; }); }
  function requireOrgAdmin(session) { if (!isOrgAdmin(session)) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator can do this'); }

  function ctxOf(session, examId) {
    var exam = Exams.require(session, examId);
    return { d: Db.forOrg(session.orgId), exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id) };
  }

  function config(exam) {
    var c = exam.interview_config || {};
    return { criteria: c.criteria || [], writtenWeight: c.writtenWeight === undefined ? 70 : c.writtenWeight, interviewWeight: c.interviewWeight === undefined ? 30 : c.interviewWeight };
  }

  function setup(session, examId, input) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    input = input || {};
    var criteria = (input.criteria || []).map(function (x) {
      var name = Sanitize.text(x.name, 60), max = Number(x.max);
      if (!name) throw new AppError('VALIDATION_FAILED', 'Every criterion needs a name');
      if (!(max > 0 && max <= 100)) throw new AppError('VALIDATION_FAILED', 'Maximum marks must be 1 to 100');
      return { name: name, max: max };
    });
    if (!criteria.length || criteria.length > 10) throw new AppError('VALIDATION_FAILED', 'Give 1 to 10 criteria');
    if (criteria.some(function (x, i) { return criteria.map(function (y) { return y.name.toLowerCase(); }).indexOf(x.name.toLowerCase()) !== i; })) {
      throw new AppError('VALIDATION_FAILED', 'Criteria names must differ');
    }
    var w = Number(input.writtenWeight), iw = Number(input.interviewWeight);
    if (!(w >= 0 && iw >= 0) || w + iw !== 100) throw new AppError('VALIDATION_FAILED', 'The two weights must add up to 100');
    if (c.ex.table('FINAL_SELECTION').find({ state: 'APPROVED', source: 'INTERVIEW' }).length) throw new AppError('INVALID_STATE', 'The selection is already approved');
    var hasMarks = c.d.table('INTERVIEW_EVALUATIONS').find({ exam_id: examId }).length > 0;
    var old = config(c.exam);
    if (hasMarks && JSON.stringify(old.criteria) !== JSON.stringify(criteria)) throw new AppError('INVALID_STATE', 'Marks have been entered; the criteria can no longer change (weights can)');
    c.d.table('EXAMINATIONS').update(examId, { interview_config: { criteria: criteria, writtenWeight: w, interviewWeight: iw } }, session.userId);
    return config(c.d.table('EXAMINATIONS').get(examId));
  }

  /** Staff who may sit on a panel: organisation administrators and committee members assigned to this examination. */
  function eligibleMembers(session, examId) {
    var d = Db.forOrg(session.orgId);
    var users = {};
    d.table('USERS').find({ status: 'ACTIVE' }).forEach(function (u) { users[u.user_id] = u; });
    var out = {};
    d.table('USER_ROLES').find({ status: 'ACTIVE' }).forEach(function (r) {
      if (!users[r.user_id]) return;
      if (r.role_code === 'ORG_ADMIN' || (r.role_code === 'EVALUATOR' && r.exam_id === examId)) out[r.user_id] = { userId: r.user_id, name: users[r.user_id].name, email: users[r.user_id].email };
    });
    return Object.keys(out).map(function (k) { return out[k]; });
  }

  function panelView(p, names) {
    var ids = String(p.member_user_ids || '').split(',').filter(Boolean);
    return { panelId: p.panel_id, name: p.panel_name, venue: p.venue_or_link || '', members: ids.map(function (id) { return { userId: id, name: (names[id] || {}).name || id }; }) };
  }

  function savePanel(session, examId, input) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    input = input || {};
    var name = Sanitize.text(input.name, 80);
    if (!name) throw new AppError('VALIDATION_FAILED', 'Give the panel a name');
    var allowed = {};
    eligibleMembers(session, examId).forEach(function (m) { allowed[m.userId] = true; });
    var members = (input.memberUserIds || []).map(String).filter(function (x, i, a) { return a.indexOf(x) === i; });
    if (!members.length) throw new AppError('VALIDATION_FAILED', 'Choose at least one member');
    members.forEach(function (m) { if (!allowed[m]) throw new AppError('VALIDATION_FAILED', 'A member must be an organisation administrator or a committee member of this examination'); });
    var data = { exam_id: examId, panel_name: name, member_user_ids: members.join(','), venue_or_link: Sanitize.text(input.venue, 300) };
    var t = c.d.table('INTERVIEW_PANELS');
    if (input.panelId) {
      var p = t.get(input.panelId);
      if (!p || p.exam_id !== examId) throw new AppError('NOT_FOUND', 'Panel not found');
      t.update(input.panelId, data, session.userId);
    } else t.insert(data, session.userId);
    return overview(session, examId);
  }

  function approvedCandidates(c) {
    return c.ex.table('SHORTLIST').find({ status: 'ACTIVE', state: 'APPROVED' });
  }

  /** Spreads unallocated approved candidates across panels; slots follow one another from `start`. */
  function allocate(session, examId, input) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    input = input || {};
    var start = new Date(input.start);
    if (isNaN(start.getTime())) throw new AppError('VALIDATION_FAILED', 'Give the start time of the first interview');
    var each = Number(input.minutesEach);
    if (!(each >= 2 && each <= 180)) throw new AppError('VALIDATION_FAILED', 'Minutes per candidate must be 2 to 180');
    var panels = c.d.table('INTERVIEW_PANELS').find({ exam_id: examId, status: 'ACTIVE' });
    if (!panels.length) throw new AppError('INVALID_STATE', 'Create a panel first');
    var sched = c.d.table('INTERVIEW_SCHEDULES');
    var have = {}, nextSlot = {}, seq = {};
    panels.forEach(function (p) { nextSlot[p.panel_id] = start.getTime(); seq[p.panel_id] = 0; });
    sched.find({ exam_id: examId, status: 'ACTIVE' }).forEach(function (s) {
      have[s.student_id] = true;
      if (nextSlot[s.panel_id] !== undefined) {
        nextSlot[s.panel_id] = Math.max(nextSlot[s.panel_id], new Date(s.slot_end).getTime());
        seq[s.panel_id] = Math.max(seq[s.panel_id], s.seq || 0);
      }
    });
    var list = approvedCandidates(c).filter(function (x) { return !have[x.student_id]; })
      .sort(function (a, b) { return Number(a.class) - Number(b.class) || (a.rank || 1e9) - (b.rank || 1e9); });
    var students = {};
    c.d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    var rows = list.map(function (x, i) {
      var p = panels[i % panels.length];
      var from = nextSlot[p.panel_id];
      nextSlot[p.panel_id] = from + each * 60000;
      seq[p.panel_id]++;
      var s = students[x.student_id] || {};
      return { exam_id: examId, panel_id: p.panel_id, student_id: x.student_id, attempt_id: x.attempt_id, class: x.class, district_id: x.district_id,
        school_id: s.school_id, slot_start: new Date(from).toISOString(), slot_end: new Date(from + each * 60000).toISOString(), venue_or_link: p.venue_or_link || '',
        seq: seq[p.panel_id], state: 'SCHEDULED' };
    });
    sched.insertMany(rows, session.userId);
    return { allocated: rows.length, overview: overview(session, examId) };
  }

  function markAttendance(session, examId, scheduleId, state) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    if (['SCHEDULED', 'ATTENDED', 'ABSENT'].indexOf(state) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown attendance');
    var s = c.d.table('INTERVIEW_SCHEDULES').get(scheduleId);
    if (!s || s.exam_id !== examId) throw new AppError('NOT_FOUND', 'Not found');
    c.d.table('INTERVIEW_SCHEDULES').update(scheduleId, { state: state }, session.userId);
    return { scheduleId: scheduleId, state: state };
  }

  function names(c) {
    var out = { user: {}, student: {}, school: {}, district: {} };
    c.d.table('USERS').find().forEach(function (u) { out.user[u.user_id] = u; });
    c.d.table('STUDENTS').find().forEach(function (s) { out.student[s.student_id] = s; });
    Db.platform().table('SCHOOLS').find().forEach(function (s) { out.school[s.school_id] = s.school_name; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { out.district[x.district_id] = x.district_name; });
    return out;
  }

  /** Setup, panels and the schedule (administrators). */
  function overview(session, examId) {
    var c = ctxOf(session, examId);
    var n = names(c);
    var panels = c.d.table('INTERVIEW_PANELS').find({ exam_id: examId, status: 'ACTIVE' });
    var evals = {};
    c.d.table('INTERVIEW_EVALUATIONS').find({ exam_id: examId }).forEach(function (e) { evals[e.schedule_id] = (evals[e.schedule_id] || 0) + 1; });
    var sched = c.d.table('INTERVIEW_SCHEDULES').find({ exam_id: examId, status: 'ACTIVE' }).sort(function (a, b) { return a.slot_start < b.slot_start ? -1 : 1; });
    var allocated = {};
    sched.forEach(function (s) { allocated[s.student_id] = true; });
    return {
      config: config(c.exam), members: isOrgAdmin(session) ? eligibleMembers(session, examId) : [],
      panels: panels.map(function (p) {
        var v = panelView(p, n.user);
        v.schedule = sched.filter(function (s) { return s.panel_id === p.panel_id; }).map(function (s) {
          var st = n.student[s.student_id] || {};
          return { scheduleId: s.schedule_id, name: st.name, registrationNumber: st.registration_number, class: s.class, school: n.school[s.school_id] || s.school_id,
            start: s.slot_start, end: s.slot_end, state: s.state, evaluations: evals[s.schedule_id] || 0 };
        });
        return v;
      }),
      candidates: approvedCandidates(c).length, unallocated: approvedCandidates(c).filter(function (x) { return !allocated[x.student_id]; }).length
    };
  }

  // ------------------------------------------------------------------ evaluators
  function panelsOf(session, c, examId) {
    return c.d.table('INTERVIEW_PANELS').find({ exam_id: examId, status: 'ACTIVE' })
      .filter(function (p) { return String(p.member_user_ids || '').split(',').indexOf(session.userId) !== -1; });
  }

  function selectionApproved(c) { return c.ex.table('FINAL_SELECTION').find({ state: 'APPROVED', source: 'INTERVIEW' }).length > 0; }

  /** The panels this evaluator sits on, with their candidates and the evaluator's own marks only. */
  function mine(session, examId) {
    var c = ctxOf(session, examId);
    var n = names(c);
    var mineEval = {};
    c.d.table('INTERVIEW_EVALUATIONS').find({ exam_id: examId, evaluator_user_id: session.userId }).forEach(function (e) { mineEval[e.schedule_id] = e; });
    var sched = c.d.table('INTERVIEW_SCHEDULES').find({ exam_id: examId, status: 'ACTIVE' });
    return { config: config(c.exam), locked: selectionApproved(c), panels: panelsOf(session, c, examId).map(function (p) {
      var v = panelView(p, n.user);
      v.candidates = sched.filter(function (s) { return s.panel_id === p.panel_id; }).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); }).map(function (s) {
        var st = n.student[s.student_id] || {}, e = mineEval[s.schedule_id];
        return { scheduleId: s.schedule_id, name: st.name, registrationNumber: st.registration_number, class: s.class, school: n.school[s.school_id] || s.school_id,
          start: s.slot_start, state: s.state, mine: e ? { scores: e.criterion_scores, total: e.total, remarks: e.remarks, recommendation: e.recommendation, at: e.submitted_at } : null };
      });
      return v;
    }) };
  }

  var RECS = ['RECOMMEND', 'NOT_RECOMMEND', 'UNDECIDED'];

  /** An evaluator's own marks for one candidate (entered again to correct, until the selection is approved). */
  function evaluate(session, examId, scheduleId, input) {
    var c = ctxOf(session, examId);
    var s = c.d.table('INTERVIEW_SCHEDULES').get(scheduleId);
    if (!s || s.exam_id !== examId || s.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Candidate not found');
    var panel = panelsOf(session, c, examId).filter(function (p) { return p.panel_id === s.panel_id; })[0];
    if (!panel) throw new AppError('SCOPE_DENIED', 'You are not on this candidate\'s panel');
    if (s.state === 'ABSENT') throw new AppError('INVALID_STATE', 'This candidate was marked absent');
    if (selectionApproved(c)) throw new AppError('INVALID_STATE', 'The selection is approved; marks can no longer change');
    var cfg = config(c.exam);
    if (!cfg.criteria.length) throw new AppError('INVALID_STATE', 'The interview criteria are not set yet');
    input = input || {};
    var scores = {}, total = 0;
    cfg.criteria.forEach(function (cr) {
      var v = Number((input.scores || {})[cr.name]);
      if (!(v >= 0 && v <= cr.max) || (input.scores || {})[cr.name] === '' || (input.scores || {})[cr.name] === undefined) {
        throw new AppError('VALIDATION_FAILED', cr.name + ': enter marks from 0 to ' + cr.max);
      }
      scores[cr.name] = v; total += v;
    });
    var rec = String(input.recommendation || 'UNDECIDED').toUpperCase();
    if (RECS.indexOf(rec) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown recommendation');
    var t = c.d.table('INTERVIEW_EVALUATIONS');
    var data = { schedule_id: scheduleId, evaluator_user_id: session.userId, criterion_scores: scores, total: Math.round(total * 100) / 100,
      remarks: Sanitize.text(input.remarks, 2000), recommendation: rec, submitted_at: Utils.nowIso(), student_id: s.student_id, panel_id: s.panel_id, exam_id: examId };
    var existing = t.findOne({ schedule_id: scheduleId, evaluator_user_id: session.userId });
    if (existing) t.update(existing.evaluation_id, data, session.userId); else t.insert(data, session.userId);
    if (s.state === 'SCHEDULED') c.d.table('INTERVIEW_SCHEDULES').update(scheduleId, { state: 'ATTENDED' }, session.userId);
    return { scheduleId: scheduleId, total: data.total };
  }

  // ------------------------------------------------------------------ consolidation
  function writtenPercentages(c) {
    var run = c.ex.table('RANKING_RUNS').findOne({ exam_id: c.exam.exam_id, is_current: true });
    var out = {};
    if (!run || (run.state !== 'APPROVED' && run.state !== 'PUBLISHED')) return out;
    c.ex.table('RESULTS').find({ computation_run_id: run.run_id }).forEach(function (r) { out[r.attempt_id] = r; });
    return out;
  }

  function holdsOf(c) {
    var m = {};
    c.ex.table('RESULT_HOLDS').find(function (h) { return h.state === 'WITHHELD' || h.state === 'CANCELLED'; }).forEach(function (h) { m[h.attempt_id] = h.state; });
    return m;
  }

  /** Combined result of the interview, per class, with missing marks shown. */
  function consolidated(session, examId) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    var cfg = config(c.exam);
    var maxTotal = cfg.criteria.reduce(function (s, x) { return s + x.max; }, 0);
    var n = names(c);
    var written = writtenPercentages(c);
    var holds = holdsOf(c);
    var panels = {};
    c.d.table('INTERVIEW_PANELS').find({ exam_id: examId }).forEach(function (p) { panels[p.panel_id] = String(p.member_user_ids || '').split(',').filter(Boolean); });
    var evals = {};
    c.d.table('INTERVIEW_EVALUATIONS').find({ exam_id: examId }).forEach(function (e) { (evals[e.schedule_id] = evals[e.schedule_id] || []).push(e); });
    var rows = c.d.table('INTERVIEW_SCHEDULES').find({ exam_id: examId, status: 'ACTIVE' }).map(function (s) {
      var es = evals[s.schedule_id] || [];
      var w = written[s.attempt_id];
      var mean = es.length ? es.reduce(function (t, e) { return t + Number(e.total); }, 0) / es.length : null;
      var iPct = mean === null || !maxTotal ? null : Math.round(mean / maxTotal * 10000) / 100;
      var wPct = w ? Number(w.percentage) : null;
      var held = holds[s.attempt_id];
      var combined = held || s.state === 'ABSENT' || iPct === null || wPct === null ? null :
        Math.round((wPct * cfg.writtenWeight + iPct * cfg.interviewWeight) / 100 * 100) / 100;
      var st = n.student[s.student_id] || {};
      return { scheduleId: s.schedule_id, attemptId: s.attempt_id, studentId: s.student_id, name: st.name, registrationNumber: st.registration_number, class: s.class,
        district: n.district[s.district_id] || s.district_id, districtId: s.district_id, schoolId: s.school_id, school: n.school[s.school_id] || s.school_id,
        state: held || s.state, evaluators: es.length, members: (panels[s.panel_id] || []).length, writtenPct: wPct, interviewPct: iPct, combined: combined,
        recommendations: es.map(function (e) { return e.recommendation; }) };
    });
    var classes = {};
    rows.forEach(function (r) { if (r.combined !== null) (classes[r.class] = classes[r.class] || []).push(r); });
    Object.keys(classes).forEach(function (k) {
      var ranked = Ranking.rankGroup(classes[k].map(function (r) { return { id: r.scheduleId, score: r.combined, sections: { written: r.writtenPct } }; }), ['SECTION:written']);
      classes[k].forEach(function (r) { r.rank = ranked[r.scheduleId].rank; });
    });
    rows.sort(function (a, b) { return Number(a.class) - Number(b.class) || (a.rank || 1e9) - (b.rank || 1e9); });
    return { config: cfg, maxTotal: maxTotal, rows: rows, missing: rows.filter(function (r) { return r.state !== 'ABSENT' && r.evaluators < r.members; }).length };
  }

  return { setup: setup, savePanel: savePanel, allocate: allocate, markAttendance: markAttendance, overview: overview, mine: mine, evaluate: evaluate,
    consolidated: consolidated, holdsOf: holdsOf, config: config, eligibleMembers: eligibleMembers };
})();

/** Final selection and awards. */
var Selection = (function () {
  var CATEGORIES = ['FIRST', 'SECOND', 'THIRD', 'MERIT', 'SPECIAL'];

  function ctxOf(session, examId) {
    var exam = Exams.require(session, examId);
    return { d: Db.forOrg(session.orgId), exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id) };
  }
  function requireOrgAdmin(session) {
    if (!(session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; })) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator can do this');
  }

  /**
   * Proposes awards. input: { source: 'INTERVIEW'|'RESULTS', level: 'ORG'|'DISTRICT', awards: [{category, from, to}] }
   * e.g. [{FIRST,1,1},{SECOND,2,2},{THIRD,3,3},{MERIT,4,10}]. Students sharing a rank share the award.
   */
  function propose(session, examId, input) {
    requireOrgAdmin(session);
    input = input || {};
    var c = ctxOf(session, examId);
    var source = input.source === 'INTERVIEW' ? 'INTERVIEW' : 'RESULTS';
    var level = input.level === 'DISTRICT' ? 'DISTRICT' : 'ORG';
    var awards = (input.awards || []).map(function (a) {
      var cat = String(a.category || '').toUpperCase(), from = Number(a.from), to = Number(a.to);
      if (CATEGORIES.indexOf(cat) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown award ' + a.category);
      if (!(from >= 1 && to >= from && to <= 10000)) throw new AppError('VALIDATION_FAILED', 'Invalid rank range for ' + cat);
      return { category: cat, from: from, to: to };
    });
    if (!awards.length) throw new AppError('VALIDATION_FAILED', 'Give at least one award');
    awards.sort(function (a, b) { return a.from - b.from; });
    awards.forEach(function (a, i) { if (i && a.from <= awards[i - 1].to) throw new AppError('VALIDATION_FAILED', 'Rank ranges overlap'); });
    var t = c.ex.table('FINAL_SELECTION');
    if (t.find({ state: 'APPROVED', level: level, source: source }).length) throw new AppError('INVALID_STATE', 'This selection is already approved');

    var holds = Interviews.holdsOf(c);
    var cands = [];
    if (source === 'INTERVIEW') {
      if (level === 'DISTRICT') throw new AppError('VALIDATION_FAILED', 'Interview selections are made for the whole organisation');
      var con = Interviews.consolidated(session, examId);
      if (con.missing) throw new AppError('INVALID_STATE', con.missing + ' candidates still miss marks from a panel member');
      con.rows.filter(function (r) { return r.rank; }).forEach(function (r) {
        cands.push({ attempt_id: r.attemptId, student_id: r.studentId, class: r.class, district_id: r.districtId, school_id: r.schoolId, rank: r.rank, scope_id: '',
          combined_score: r.combined, written_pct: r.writtenPct, interview_pct: r.interviewPct });
      });
    } else {
      var run = c.ex.table('RANKING_RUNS').findOne({ exam_id: examId, is_current: true });
      if (!run || run.state !== 'PUBLISHED') throw new AppError('INVALID_STATE', 'Publish the results first');
      var res = {};
      c.ex.table('RESULTS').find({ computation_run_id: run.run_id }).forEach(function (r) { res[r.attempt_id] = r; });
      c.ex.table('RANKINGS').find({ run_id: run.run_id, scope_level: level }).forEach(function (rk) {
        var r = res[rk.attempt_id];
        if (!r || holds[rk.attempt_id]) return;
        cands.push({ attempt_id: rk.attempt_id, student_id: rk.student_id, class: rk.class, district_id: r.district_id, school_id: r.school_id, rank: rk.rank,
          scope_id: rk.scope_id || '', combined_score: r.final_score, written_pct: r.percentage, interview_pct: '' });
      });
    }
    t.find({ state: 'PROPOSED', level: level, source: source, status: 'ACTIVE' }).forEach(function (x) { t.update(x.selection_id, { status: 'INACTIVE' }, session.userId); });
    var now = Utils.nowIso();
    var rows = [];
    cands.forEach(function (x) {
      if (holds[x.attempt_id]) return;
      var a = awards.filter(function (w) { return x.rank >= w.from && x.rank <= w.to; })[0];
      if (!a) return;
      rows.push(Object.assign(x, { exam_id: examId, award_category: a.category, state: 'PROPOSED', source: source, level: level, proposed_by: session.userId, proposed_at: now }));
    });
    t.insertMany(rows, session.userId);
    return list(session, examId);
  }

  function approve(session, examId, level, source) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    var t = c.ex.table('FINAL_SELECTION');
    var holds = Interviews.holdsOf(c);
    var rows = t.find({ state: 'PROPOSED', level: level === 'DISTRICT' ? 'DISTRICT' : 'ORG', source: source === 'INTERVIEW' ? 'INTERVIEW' : 'RESULTS', status: 'ACTIVE' });
    if (!rows.length) throw new AppError('INVALID_STATE', 'Nothing proposed');
    var now = Utils.nowIso();
    var n = 0;
    rows.forEach(function (r) {
      if (holds[r.attempt_id]) { t.update(r.selection_id, { status: 'INACTIVE' }, session.userId); return; }
      t.update(r.selection_id, { state: 'APPROVED', approved_by: session.userId, approved_at: now }, session.userId); n++;
    });
    return { approved: n, list: list(session, examId) };
  }

  function list(session, examId) {
    var c = ctxOf(session, examId);
    var inScope = Authz.scopeFilter(session);
    var students = {}, districts = {};
    c.d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { districts[x.district_id] = x.district_name; });
    return c.ex.table('FINAL_SELECTION').find(function (r) { return r.status === 'ACTIVE' && inScope(r); }).map(function (r) {
      var s = students[r.student_id] || {};
      return { selectionId: r.selection_id, name: s.name, registrationNumber: s.registration_number, class: r.class, district: districts[r.district_id] || r.district_id,
        level: r.level, scope: r.level === 'DISTRICT' ? districts[r.scope_id] || r.scope_id : '', source: r.source, award: r.award_category, rank: r.rank,
        score: r.combined_score, writtenPct: r.written_pct, interviewPct: r.interview_pct === '' ? null : r.interview_pct, state: r.state };
    }).sort(function (a, b) { return a.level.localeCompare(b.level) || Number(a.class) - Number(b.class) || String(a.scope).localeCompare(String(b.scope)) || a.rank - b.rank; });
  }

  return { propose: propose, approve: approve, list: list, CATEGORIES: CATEGORIES };
})();

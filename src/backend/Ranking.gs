/**
 * Results, ranks, approval and publication, merit lists, shortlisting, and the student's own result and
 * response sheet (Phase 8).
 *
 * A "results run" scores every submitted attempt of an examination (all its sittings) and ranks the students.
 * Runs are never overwritten: each new run keeps the earlier ones, with its rules and a checksum.
 *   COMPUTING → DRAFT → APPROVED → PUBLISHED      (an older run becomes SUPERSEDED, or stays PUBLISHED but not current)
 *
 * Decision D9: results are computed only after every sitting of the examination has closed and every answer key
 * in the frozen papers is confirmed. Students see marks, ranks and their response sheet only after publication.
 *
 * Ranks are given within each class (each class writes its own paper) at four levels: the whole organisation,
 * district, mandal and school. Standard competition ranking (1, 2, 2, 4). Ties are broken by the administrator's
 * ordered rules; the rule that broke each tie is stored on the rank row. A withheld or cancelled result is not
 * ranked; while any result is withheld or proposed for withholding, the run is marked provisional.
 */
var Ranking = (function () {
  var LEVELS = ['ORG', 'DISTRICT', 'MANDAL', 'SCHOOL'];
  var RULE_TEXT = { FEWER_INCORRECT: 'fewer wrong answers', LESS_ACTIVE_TIME: 'less time taken', EARLIER_SUBMISSION: 'earlier submission' };

  /**
   * Pure ranking of one group. items: [{id, score, incorrect, activeMs, submittedMs, sections}], rules: ordered list.
   * Returns {id: {rank, trace}}.
   */
  function rankGroup(items, rules) {
    var keyOf = function (it) {
      var k = [-(Number(it.score) || 0)];
      rules.forEach(function (r) {
        if (r === 'FEWER_INCORRECT') k.push(Number(it.incorrect) || 0);
        else if (r === 'LESS_ACTIVE_TIME') k.push(it.activeMs === null || it.activeMs === undefined ? Infinity : Number(it.activeMs));
        else if (r === 'EARLIER_SUBMISSION') k.push(it.submittedMs || Infinity);
        else if (r.indexOf('SECTION:') === 0) k.push(-(Number((it.sections || {})[r.substring(8)]) || 0));
      });
      return k;
    };
    var list = items.map(function (it) { return { it: it, k: keyOf(it) }; });
    list.sort(function (a, b) {
      for (var i = 0; i < a.k.length; i++) if (a.k[i] !== b.k[i]) return a.k[i] < b.k[i] ? -1 : 1;
      return String(a.it.id) < String(b.it.id) ? -1 : 1;
    });
    var out = {};
    var describe = function (r) { return r.indexOf('SECTION:') === 0 ? 'higher score in ' + r.substring(8) : RULE_TEXT[r] || r; };
    list.forEach(function (x, i) {
      var prev = list[i - 1], next = list[i + 1];
      var same = function (o) { return o && o.k.every(function (v, j) { return v === x.k[j]; }); };
      var rank = i && same(prev) ? out[prev.it.id].rank : i + 1;
      var trace = '';
      var tiedOnScore = (prev && prev.k[0] === x.k[0]) || (next && next.k[0] === x.k[0]);
      if (tiedOnScore) {
        if (same(prev) || same(next)) trace = 'shared rank: equal on every rule';
        else {
          var other = prev && prev.k[0] === x.k[0] ? prev : next;
          for (var j = 1; j < x.k.length; j++) if (x.k[j] !== other.k[j]) { trace = 'equal score; separated by ' + describe(rules[j - 1]); break; }
        }
      }
      out[x.it.id] = { rank: rank, trace: trace };
    });
    return out;
  }

  function isOrgAdmin(session) { return (session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; }); }
  function requireOrgAdmin(session) { if (!isOrgAdmin(session)) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator can do this for the whole examination'); }

  function ctxOf(session, examId) {
    var d = Db.forOrg(session.orgId);
    var exam = Exams.require(session, examId);
    return { d: d, exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id) };
  }

  function cleanRules(list) {
    var allowed = Config.get('TIE_BREAKERS');
    var rules = (list === undefined ? ['FEWER_INCORRECT'] : list).map(String);
    rules.forEach(function (r) {
      if (allowed.indexOf(r) === -1 && !/^SECTION:.{1,60}$/.test(r)) throw new AppError('VALIDATION_FAILED', 'Unknown tie-break rule ' + r);
    });
    return rules.filter(function (r, i) { return rules.indexOf(r) === i; });
  }

  function openHolds(ctx) {
    var map = {};
    ctx.ex.table('RESULT_HOLDS').find(function (h) { return ['PROPOSED', 'WITHHELD', 'CANCELLED'].indexOf(h.state) !== -1; })
      .forEach(function (h) { map[h.attempt_id] = h.state; });
    return map;
  }

  function runView(r) {
    return { runId: r.run_id, state: r.state, current: !!r.is_current, provisional: !!r.provisional, rules: (r.rule_set || {}).tieBreakers || [],
      startedAt: r.started_at, startedBy: r.started_by, total: r.attempt_total || 0, computed: r.computed_count || 0, ranked: r.row_count || 0,
      checksum: r.checksum || '', approvedAt: r.approved_at || null, publishedAt: r.published_at || null, notes: r.notes || '' };
  }

  // ------------------------------------------------------------------ compute
  /** Scores the next batch of the current run (starting a new run if needed) and ranks when all are scored. */
  function compute(session, examId, options) {
    requireOrgAdmin(session);
    options = options || {};
    var c = ctxOf(session, examId);
    var sittings = c.d.table('EXAMINATION_STAGES').find({ exam_id: examId, status: 'ACTIVE' });
    var open = sittings.filter(function (s) { return s.state !== 'CLOSED'; });
    if (!sittings.length) throw new AppError('INVALID_STATE', 'This examination has no sittings');
    if (open.length) throw new AppError('INVALID_STATE', 'Close every sitting first (still open: ' + open.map(function (s) { return s.title; }).join(', ') + ')');
    var stillWriting = c.ex.table('EXAM_ATTEMPTS').count({ state: 'IN_PROGRESS' });
    if (stillWriting) throw new AppError('INVALID_STATE', stillWriting + ' attempts are still in progress; use "Submit attempts whose time is over" in Live control');

    var keys = Scoring.keysOf(session.orgId);
    var spIds = {};
    c.d.table('STAGE_PAPERS').find({ exam_id: examId, status: 'ACTIVE' }).forEach(function (sp) { spIds[sp.stage_paper_id] = sp; });
    var metas = {};
    Object.keys(spIds).forEach(function (id) {
      if (!spIds[id].package_file_id) return;
      metas[id] = ExamPackages.meta(session.orgId, id);
      metas[id].forEach(function (q) {
        var k = keys[q.qid];
        if (!k || !k.confirmed_by) throw new AppError('KEY_NOT_CONFIRMED', 'The answer key of a question in the class ' + spIds[id].class + ' paper is not confirmed by a second person');
      });
    });

    var runs = c.ex.table('RANKING_RUNS');
    var run = runs.findOne({ exam_id: examId, state: 'COMPUTING' });
    var attempts = c.ex.table('EXAM_ATTEMPTS').find({ state: 'SUBMITTED' });
    if (!run || options.restart) {
      if (run) runs.update(run.run_id, { state: 'SUPERSEDED', is_current: false }, session.userId);
      run = runs.insert({ exam_id: examId, rule_set: { tieBreakers: cleanRules(options.tieBreakers), levels: LEVELS, ranking: 'COMPETITION' },
        started_by: session.userId, started_at: Utils.nowIso(), state: 'COMPUTING', is_current: false, attempt_total: attempts.length, computed_count: 0 }, session.userId);
    }
    var results = c.ex.table('RESULTS');
    var done = {};
    results.find({ computation_run_id: run.run_id }).forEach(function (r) { done[r.attempt_id] = true; });
    var pending = attempts.filter(function (a) { return !done[a.attempt_id]; });
    var batch = pending.slice(0, Config.get('RESULT_BATCH'));
    if (batch.length) {
      var ids = {};
      batch.forEach(function (a) { ids[a.attempt_id] = {}; });
      c.ex.table('STUDENT_RESPONSES').find(function (r) { return !!ids[r.attempt_id]; }).forEach(function (r) {
        ids[r.attempt_id][Number(String(r.response_id).split(':').pop())] = { v: r.latest_answer || '' };
      });
      var active = {};
      c.ex.table('ACTIVITY_SUMMARY').find(function (s) { return !!ids[s.attempt_id]; }).forEach(function (s) { active[s.attempt_id] = s.active_ms; });
      var sections = {};
      c.ex.table('EXAM_QUESTION_MAPPING').find().forEach(function (m) { sections[m.stage_id + '|' + m.shuffle_group + '|' + m.question_no] = m.section || ''; });
      var topics = {};
      c.d.table('QUESTION_BANK').find().forEach(function (q) { topics[q.question_id] = q.topic || ''; });
      var holds = openHolds(c);
      var rows = batch.map(function (a) {
        var meta = metas[a.stage_paper_id] || [];
        var s = Scoring.scoreWith(keys, meta, ids[a.attempt_id], false);
        var bySection = {}, byTopic = {};
        s.review.forEach(function (item, i) {
          var q = meta[i];
          var pts = item.correct ? Number(q.m) || 0 : item.yours ? -(Number(q.n) || 0) : 0;
          var sec = sections[a.stage_id + '|' + a.class + '|' + q.no];
          if (sec) bySection[sec] = (bySection[sec] || 0) + pts;
          var t = topics[q.qid] || 'Other';
          var bt = byTopic[t] = byTopic[t] || { correct: 0, total: 0, score: 0, max: 0 };
          bt.total++; bt.max += Number(q.m) || 0; bt.score += pts; if (item.correct) bt.correct++;
        });
        var neg = s.review.reduce(function (t, item, i) { return t + (!item.correct && item.yours ? Number(meta[i].n) || 0 : 0); }, 0);
        var state = holds[a.attempt_id] === 'WITHHELD' ? 'WITHHELD' : holds[a.attempt_id] === 'CANCELLED' ? 'CANCELLED' : 'COMPUTED';
        return { attempt_id: a.attempt_id, student_id: a.student_id, exam_id: examId, stage_id: a.stage_id, stage_paper_id: a.stage_paper_id, class: a.class,
          district_id: a.district_id, mandal_id: a.mandal_id, school_id: a.school_id, correct: s.correct, incorrect: s.incorrect, unanswered: s.unanswered,
          raw_score: Math.round((s.score + neg) * 100) / 100, negative: neg, final_score: s.score, max_score: s.maxScore,
          percentage: s.maxScore ? Math.round(s.score / s.maxScore * 10000) / 100 : 0, topic_scores: byTopic, section_scores: bySection,
          active_ms: active[a.attempt_id] === undefined ? '' : active[a.attempt_id], submitted_at: a.submitted_at, computation_run_id: run.run_id, state: state };
      });
      results.insertMany(rows, session.userId, { skipDuplicateCheck: true });
    }
    var remaining = pending.length - batch.length;
    runs.update(run.run_id, { computed_count: attempts.length - remaining }, session.userId);
    if (!remaining) run = rankRun(session, c, run.run_id);
    else run = runs.get(run.run_id);
    return { run: runView(run), remaining: remaining };
  }

  function rankRun(session, c, runId) {
    var runs = c.ex.table('RANKING_RUNS');
    var run = runs.get(runId);
    var rules = (run.rule_set || {}).tieBreakers || [];
    var holds = openHolds(c);
    var results = c.ex.table('RESULTS').find({ computation_run_id: runId });
    var eligible = results.filter(function (r) { return r.state === 'COMPUTED' && holds[r.attempt_id] !== 'WITHHELD' && holds[r.attempt_id] !== 'CANCELLED'; });
    var rows = [];
    LEVELS.forEach(function (level) {
      var groups = {};
      eligible.forEach(function (r) {
        var scopeId = level === 'ORG' ? '' : level === 'DISTRICT' ? r.district_id : level === 'MANDAL' ? r.mandal_id : r.school_id;
        if (level !== 'ORG' && !scopeId) return;
        (groups[r.class + '|' + scopeId] = groups[r.class + '|' + scopeId] || []).push(r);
      });
      Object.keys(groups).forEach(function (k) {
        var g = groups[k];
        var ranked = rankGroup(g.map(function (r) {
          return { id: r.attempt_id, score: r.final_score, incorrect: r.incorrect, activeMs: r.active_ms === '' ? null : r.active_ms,
            submittedMs: r.submitted_at ? new Date(r.submitted_at).getTime() : null, sections: r.section_scores };
        }), rules);
        g.forEach(function (r) {
          rows.push({ run_id: runId, exam_id: r.exam_id, stage_id: r.stage_id, student_id: r.student_id, attempt_id: r.attempt_id, class: r.class,
            scope_level: level, scope_id: level === 'ORG' ? '' : k.split('|')[1], rank: ranked[r.attempt_id].rank, tie_break_trace: ranked[r.attempt_id].trace,
            final_score: r.final_score, percentage: r.percentage });
        });
      });
    });
    c.ex.table('RANKINGS').insertMany(rows, session.userId, { skipDuplicateCheck: true });
    var digest = rows.filter(function (r) { return r.scope_level === 'ORG'; }).map(function (r) { return [r.class, r.attempt_id, r.final_score, r.rank].join(':'); }).sort().join('\n');
    var provisional = Object.keys(holds).some(function (k) { return holds[k] === 'PROPOSED' || holds[k] === 'WITHHELD'; });
    runs.find({ exam_id: c.exam.exam_id }).forEach(function (r) {
      if (r.run_id === runId) return;
      var patch = { is_current: false };
      if (r.state === 'DRAFT' || r.state === 'APPROVED') patch.state = 'SUPERSEDED';
      if (r.is_current || patch.state) runs.update(r.run_id, patch, session.userId);
    });
    return runs.update(runId, { state: 'DRAFT', is_current: true, row_count: eligible.length, checksum: Utils.sha256Hex(digest), provisional: provisional,
      notes: provisional ? 'Provisional: some results are withheld or proposed for withholding' : '' }, session.userId);
  }

  /** Examinations whose results this user may see: all for those who compute, published ones for everyone else. */
  function exams(session) {
    var drafts = Authz.has(session, 'RESULT.COMPUTE');
    return Exams.list(session).filter(function (e) { return drafts || !!e.resultsPublishedAt; });
  }

  function runs(session, examId) {
    var c = ctxOf(session, examId);
    if (!Authz.has(session, 'RESULT.COMPUTE')) return c.ex.table('RANKING_RUNS').find({ exam_id: examId, state: 'PUBLISHED' }).map(runView);
    return c.ex.table('RANKING_RUNS').find({ exam_id: examId }).reverse().map(runView);
  }

  function approve(session, examId, runId) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    var r = c.ex.table('RANKING_RUNS').get(runId);
    if (!r || r.state !== 'DRAFT' || !r.is_current) throw new AppError('INVALID_STATE', 'Only the current draft run can be approved');
    return runView(c.ex.table('RANKING_RUNS').update(runId, { state: 'APPROVED', approved_by: session.userId, approved_at: Utils.nowIso() }, session.userId));
  }

  /** Publishes an approved run: students see their results. Response sheets are released with it if asked. */
  function publish(session, examId, runId, releaseSheets) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    var r = c.ex.table('RANKING_RUNS').get(runId);
    if (!r || r.state !== 'APPROVED' || !r.is_current) throw new AppError('INVALID_STATE', 'Approve the current run before publishing');
    var now = Utils.nowIso();
    c.ex.table('RANKING_RUNS').find({ exam_id: examId, state: 'PUBLISHED' }).forEach(function (p) { c.ex.table('RANKING_RUNS').update(p.run_id, { state: 'SUPERSEDED' }, session.userId); });
    var out = c.ex.table('RANKING_RUNS').update(runId, { state: 'PUBLISHED', published_by: session.userId, published_at: now }, session.userId);
    var patch = { results_run_id: runId, results_published_at: now, results_published_by: session.userId };
    if (releaseSheets) patch.sheets_released_at = c.exam.sheets_released_at || now;
    c.d.table('EXAMINATIONS').update(examId, patch, session.userId);
    return runView(out);
  }

  function releaseSheets(session, examId) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    if (!c.exam.results_published_at) throw new AppError('INVALID_STATE', 'Publish the results first');
    if (!c.exam.sheets_released_at) c.d.table('EXAMINATIONS').update(examId, { sheets_released_at: Utils.nowIso() }, session.userId);
    return { released: true };
  }

  // ------------------------------------------------------------------ merit list
  function names(d) {
    var out = { school: {}, mandal: {}, district: {}, student: {} };
    Db.platform().table('SCHOOLS').find().forEach(function (s) { out.school[s.school_id] = s.school_name; });
    Db.platform().table('MANDALS').find().forEach(function (m) { out.mandal[m.mandal_id] = m.mandal_name; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { out.district[x.district_id] = x.district_name; });
    d.table('STUDENTS').find().forEach(function (s) { out.student[s.student_id] = s; });
    return out;
  }

  /**
   * Merit list of one class at one level. filter: {runId?, class, level, scopeId?}. Limited to the caller's scope;
   * withheld and cancelled results are listed without marks or rank.
   */
  function merit(session, examId, filter) {
    filter = filter || {};
    var c = ctxOf(session, examId);
    var drafts = Authz.has(session, 'RESULT.COMPUTE');
    var runId = drafts ? filter.runId || ((c.ex.table('RANKING_RUNS').findOne({ exam_id: examId, is_current: true }) || {}).run_id) : c.exam.results_run_id;
    if (!runId) return { run: null, rows: [], classes: [] };
    var run = c.ex.table('RANKING_RUNS').get(runId);
    var level = LEVELS.indexOf(filter.level) === -1 ? 'ORG' : filter.level;
    var inScope = Authz.scopeFilter(session);
    var n = names(c.d);
    var holds = openHolds(c);
    var ranks = {};
    c.ex.table('RANKINGS').find(function (r) { return r.run_id === runId && r.scope_level === level; }).forEach(function (r) { ranks[r.attempt_id] = r; });
    var rows = c.ex.table('RESULTS').find(function (r) {
      return r.computation_run_id === runId && (!filter.class || String(r.class) === String(filter.class)) && inScope(r) &&
        (!filter.scopeId || (level === 'DISTRICT' ? r.district_id : level === 'MANDAL' ? r.mandal_id : level === 'SCHOOL' ? r.school_id : '') === filter.scopeId);
    }).map(function (r) {
      var s = n.student[r.student_id] || {}, rk = ranks[r.attempt_id];
      var held = holds[r.attempt_id];
      var withheld = held === 'WITHHELD' || held === 'CANCELLED';
      return { attemptId: r.attempt_id, registrationNumber: s.registration_number, name: s.name, class: r.class, school: n.school[r.school_id] || r.school_id,
        mandal: n.mandal[r.mandal_id] || r.mandal_id || '', district: n.district[r.district_id] || r.district_id,
        score: withheld ? null : r.final_score, maxScore: r.max_score, percentage: withheld ? null : r.percentage,
        correct: withheld ? null : r.correct, incorrect: withheld ? null : r.incorrect, unanswered: withheld ? null : r.unanswered,
        rank: rk && !withheld ? rk.rank : null, trace: rk && !withheld ? rk.tie_break_trace : '',
        status: held === 'CANCELLED' ? 'CANCELLED' : held === 'WITHHELD' ? 'WITHHELD' : held === 'PROPOSED' ? 'UNDER_REVIEW' : 'OK' };
    });
    rows.sort(function (a, b) { return (a.rank || 1e9) - (b.rank || 1e9) || String(a.name).localeCompare(String(b.name)); });
    var classes = {};
    c.ex.table('RESULTS').find({ computation_run_id: runId }).forEach(function (r) { classes[r.class] = true; });
    return { run: runView(run), level: level, classes: Object.keys(classes).sort(function (a, b) { return a - b; }), rows: rows,
      absent: c.d.table('REGISTRATIONS').find(function (r) { return r.exam_id === examId && r.status === 'ACTIVE' && inScope(r); }).length -
        c.ex.table('EXAM_ATTEMPTS').find(function (a) { return a.state === 'SUBMITTED' && inScope(a); }).length };
  }

  // ------------------------------------------------------------------ shortlist
  /**
   * Proposes the shortlist for the next stage from the current approved (or published) run.
   * rule: {topOverall?, topPerDistrict?, minPercentage?, combine: 'ANY'|'ALL', classes?}
   * Already approved candidates stay. New qualifiers after an approval are added as additional candidates.
   */
  function shortlist(session, examId, rule) {
    requireOrgAdmin(session);
    rule = rule || {};
    var num = function (v, max) { if (v === undefined || v === null || v === '') return null; var n = Number(v); if (!(n >= 0 && n <= max)) throw new AppError('VALIDATION_FAILED', 'Invalid shortlist rule'); return n; };
    var r = { topOverall: num(rule.topOverall, 100000), topPerDistrict: num(rule.topPerDistrict, 100000), minPercentage: num(rule.minPercentage, 100),
      combine: rule.combine === 'ALL' ? 'ALL' : 'ANY', classes: Array.isArray(rule.classes) ? rule.classes.map(String) : null };
    if (r.topOverall === null && r.topPerDistrict === null && r.minPercentage === null) throw new AppError('VALIDATION_FAILED', 'Set at least one condition');
    var c = ctxOf(session, examId);
    var run = c.ex.table('RANKING_RUNS').findOne({ exam_id: examId, is_current: true });
    if (!run || (run.state !== 'APPROVED' && run.state !== 'PUBLISHED')) throw new AppError('INVALID_STATE', 'Approve the current results run first');
    var holds = openHolds(c);
    var ranks = {};
    c.ex.table('RANKINGS').find({ run_id: run.run_id }).forEach(function (x) { (ranks[x.attempt_id] = ranks[x.attempt_id] || {})[x.scope_level] = x.rank; });
    var qualifies = c.ex.table('RESULTS').find({ computation_run_id: run.run_id }).filter(function (res) {
      if (holds[res.attempt_id] === 'WITHHELD' || holds[res.attempt_id] === 'CANCELLED' || res.state !== 'COMPUTED') return false;
      if (r.classes && r.classes.indexOf(String(res.class)) === -1) return false;
      var rk = ranks[res.attempt_id] || {};
      var tests = [];
      if (r.topOverall !== null) tests.push(!!rk.ORG && rk.ORG <= r.topOverall);
      if (r.topPerDistrict !== null) tests.push(!!rk.DISTRICT && rk.DISTRICT <= r.topPerDistrict);
      if (r.minPercentage !== null) tests.push(res.percentage >= r.minPercentage);
      return r.combine === 'ALL' ? tests.every(Boolean) : tests.some(Boolean);
    });
    var t = c.ex.table('SHORTLIST');
    var existing = t.find({ exam_id: examId, status: 'ACTIVE' });
    var approved = {}, proposed = {};
    existing.forEach(function (x) { if (x.state === 'APPROVED') approved[x.attempt_id] = x; else if (x.state === 'PROPOSED') proposed[x.attempt_id] = x; });
    var anyApproved = Object.keys(approved).length > 0;
    var want = {};
    var text = JSON.stringify(r);
    var add = [];
    qualifies.forEach(function (res) {
      want[res.attempt_id] = true;
      if (approved[res.attempt_id] || proposed[res.attempt_id]) return;
      add.push({ exam_id: examId, stage_id: res.stage_id, student_id: res.student_id, attempt_id: res.attempt_id, class: res.class, district_id: res.district_id,
        rank: (ranks[res.attempt_id] || {}).ORG, final_score: res.final_score, percentage: res.percentage, source_run_id: run.run_id,
        rule_applied: text, is_additional: anyApproved, state: 'PROPOSED' });
    });
    Object.keys(proposed).forEach(function (k) { if (!want[k]) t.update(proposed[k].shortlist_id, { status: 'INACTIVE' }, session.userId); });
    t.insertMany(add, session.userId);
    return shortlistView(session, examId);
  }

  function shortlistView(session, examId) {
    var c = ctxOf(session, examId);
    var n = names(c.d);
    var inScope = Authz.scopeFilter(session);
    var rows = c.ex.table('SHORTLIST').find(function (x) { return x.exam_id === examId && x.status === 'ACTIVE' && inScope(x); }).map(function (x) {
      var s = n.student[x.student_id] || {};
      return { shortlistId: x.shortlist_id, name: s.name, registrationNumber: s.registration_number, class: x.class, district: n.district[x.district_id] || x.district_id,
        rank: x.rank, score: x.final_score, percentage: x.percentage, state: x.state, additional: !!x.is_additional, targetStageId: x.target_stage_id || '' };
    });
    rows.sort(function (a, b) { return Number(a.class) - Number(b.class) || (a.rank || 1e9) - (b.rank || 1e9); });
    return { rows: rows, proposed: rows.filter(function (x) { return x.state === 'PROPOSED'; }).length, approved: rows.filter(function (x) { return x.state === 'APPROVED'; }).length };
  }

  /** Approves the proposed candidates and, if a sitting is given, registers them for it. */
  function approveShortlist(session, examId, targetStageId) {
    requireOrgAdmin(session);
    var c = ctxOf(session, examId);
    var target = null;
    if (targetStageId) {
      target = c.d.table('EXAMINATION_STAGES').get(targetStageId);
      if (!target || target.status !== 'ACTIVE' || target.state === 'CLOSED') throw new AppError('INVALID_STATE', 'Choose an open sitting for the next stage');
      if (target.exam_id === examId) throw new AppError('VALIDATION_FAILED', 'The next stage must be a sitting of another examination');
    }
    var t = c.ex.table('SHORTLIST');
    var now = Utils.nowIso();
    var list = t.find({ exam_id: examId, status: 'ACTIVE', state: 'PROPOSED' });
    var holds = openHolds(c);
    list = list.filter(function (x) { return holds[x.attempt_id] !== 'WITHHELD' && holds[x.attempt_id] !== 'CANCELLED'; });
    list.forEach(function (x) { t.update(x.shortlist_id, { state: 'APPROVED', approved_by: session.userId, approved_at: now, target_stage_id: targetStageId || '' }, session.userId); });
    var registered = 0;
    if (target) {
      var regs = c.d.table('REGISTRATIONS');
      var have = {};
      regs.find({ stage_id: targetStageId, status: 'ACTIVE' }).forEach(function (x) { have[x.student_id] = true; });
      var students = {};
      c.d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
      var rows = list.filter(function (x) { return !have[x.student_id]; }).map(function (x) {
        var s = students[x.student_id] || {};
        return { exam_id: target.exam_id, stage_id: targetStageId, student_id: x.student_id, district_id: s.district_id, mandal_id: s.mandal_id, school_id: s.school_id,
          verified_by: session.userId, verified_at: now, eligibility: 'SHORTLISTED' };
      });
      regs.insertMany(rows, session.userId);
      registered = rows.length;
      if (rows.length && target.state === 'PREPARED') c.d.table('EXAMINATION_STAGES').update(targetStageId, { state: 'DRAFT' }, session.userId);
    }
    return { approved: list.length, registered: registered };
  }

  // ------------------------------------------------------------------ the student's own result
  function mine(session) {
    var d = Db.forOrg(session.orgId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var exams = d.table('EXAMINATIONS').find(function (e) { return !!e.results_published_at && !!e.results_run_id && !!e.exam_file_id && e.status !== 'ARCHIVED'; });
    var out = [];
    exams.forEach(function (e) {
      var ex = Db.examFiles(session.orgId, e.exam_file_id, e.activity_file_id);
      var res = ex.table('RESULTS').findOne({ computation_run_id: e.results_run_id, student_id: session.userId });
      if (!res) return;
      var hold = ex.table('RESULT_HOLDS').find({ attempt_id: res.attempt_id }).filter(function (h) { return ['WITHHELD', 'CANCELLED', 'PROPOSED'].indexOf(h.state) !== -1; })[0];
      var item = { examId: e.exam_id, title: Titles.effective(e, org), titleTe: e.title_te || '', publishedAt: e.results_published_at };
      if (hold && hold.state === 'WITHHELD') {
        var until = hold.approved_at ? Utils.addMinutes(hold.approved_at, (Number(hold.review_period_days) || Config.get('HOLD_REVIEW_DAYS')) * 1440) : null;
        out.push(Object.assign(item, { status: 'WITHHELD', holdId: hold.hold_id, explainUntil: until, canExplain: !!until && !Utils.isPast(until),
          explained: !!hold.explained_at }));
        return;
      }
      if (hold && hold.state === 'CANCELLED') { out.push(Object.assign(item, { status: 'CANCELLED' })); return; }
      var ranks = {};
      ex.table('RANKINGS').find({ run_id: e.results_run_id, attempt_id: res.attempt_id }).forEach(function (r) { ranks[r.scope_level] = r.rank; });
      var slot = d.table('INTERVIEW_SCHEDULES').find({ exam_id: e.exam_id, student_id: session.userId, status: 'ACTIVE' })[0];
      var awards = ex.table('FINAL_SELECTION').find({ student_id: session.userId, state: 'APPROVED', status: 'ACTIVE' }).map(function (x) {
        return { award: x.award_category, level: x.level, rank: x.rank };
      });
      out.push(Object.assign(item, { status: 'PUBLISHED', class: res.class, score: res.final_score, maxScore: res.max_score, percentage: res.percentage,
        correct: res.correct, incorrect: res.incorrect, unanswered: res.unanswered, negative: res.negative, topics: res.topic_scores || {},
        ranks: ranks, sheetReleased: !!e.sheets_released_at, awards: awards,
        interview: slot ? { start: slot.slot_start, end: slot.slot_end, venue: slot.venue_or_link || '', state: slot.state } : null }));
    });
    return out;
  }

  /** The student's response sheet: each question with their answer, the key and the explanation. */
  function sheet(session, examId) {
    var d = Db.forOrg(session.orgId);
    var e = d.table('EXAMINATIONS').get(examId);
    if (!e || !e.results_published_at || !e.sheets_released_at) throw new AppError('NOT_RELEASED', 'Response sheets are not released yet');
    var ex = Db.examFiles(session.orgId, e.exam_file_id, e.activity_file_id);
    var res = ex.table('RESULTS').findOne({ computation_run_id: e.results_run_id, student_id: session.userId });
    var a = res && ex.table('EXAM_ATTEMPTS').get(res.attempt_id);
    if (!a) throw new AppError('NOT_FOUND', 'No result found for you in this examination');
    var held = ex.table('RESULT_HOLDS').find({ attempt_id: a.attempt_id }).some(function (h) { return ['WITHHELD', 'CANCELLED', 'PROPOSED'].indexOf(h.state) !== -1; });
    if (held) throw new AppError('WITHHELD', 'Your response sheet is held until the review is complete');
    var pkg = JSON.parse(ExamPackages.json(session.orgId, a.stage_paper_id));
    var finals = {};
    ex.table('STUDENT_RESPONSES').readAt(a.response_block_start, a.question_count).forEach(function (r, i) { if (r.attempt_id === a.attempt_id) finals[i + 1] = r.latest_answer || ''; });
    var keys = Scoring.keysOf(session.orgId);
    return { title: Titles.effective(e, Db.platform().table('ORGANIZATIONS').get(session.orgId)), questions: pkg.questions.map(function (q) {
      var k = keys[q.questionId];
      var yours = finals[q.no] || '';
      return { no: q.no, type: q.type, marks: q.marks, negative: q.negative, stemHtml: q.stemHtml, options: q.options, optionsCount: q.optionsCount, image: q.image,
        yours: yours, key: k ? (q.type === 'NUMERIC' ? String(k.numeric_answer) : k.correct_option_labels) : '', correct: Scoring.isCorrect(q.type, yours, k),
        explanationHtml: k ? k.explanation_html || '' : '' };
    }) };
  }

  return { rankGroup: rankGroup, exams: exams, compute: compute, runs: runs, approve: approve, publish: publish, releaseSheets: releaseSheets, merit: merit,
    shortlist: shortlist, shortlistView: shortlistView, approveShortlist: approveShortlist, mine: mine, sheet: sheet, LEVELS: LEVELS };
})();

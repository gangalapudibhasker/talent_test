/**
 * Activity analysis, integrity indicators, individual activity reports, committee reviews and
 * expected-versus-actual time analysis (Phase 7).
 *
 * The exam page stores raw events during the exam (ActivityTracking.gs). After students submit, an administrator
 * presses "Process activity": each attempt's events are turned into per-visit timings, answer changes, moves
 * between questions, browser and network events, one row per question (screen time, changes, pacing) and one
 * summary per attempt. Indicators are then raised for human review.
 *
 * An indicator is never a verdict. It shows what was observed, with the evidence, so that the examination
 * committee can look closer. No student is penalised by this module.
 */
var ActivityAnalysis = (function () {
  var BROWSER_KINDS = ['HIDDEN', 'BLUR', 'FS_EXIT', 'RESIZE', 'COPY', 'CONTEXT', 'RELOAD', 'PAUSE_SEEN'];
  var SEVERITY = { LOW: 1, MEDIUM: 2, HIGH: 3 };

  function iso(ms) { return ms ? new Date(ms).toISOString() : ''; }

  /** Events of one attempt from its raw batches: de-duplicated, with an estimate of the browser clock's offset. */
  function eventsOf(rows) {
    var seenRows = {}, seen = {}, list = [], skews = [];
    rows.forEach(function (r) {
      if (seenRows[r.event_id]) return;
      seenRows[r.event_id] = true;
      var batch = Array.isArray(r.payload) ? r.payload : [];
      if (batch.length && r.server_ts) {
        var last = batch.reduce(function (m, e) { return Math.max(m, e.ts || 0); }, 0);
        skews.push(new Date(r.server_ts).getTime() - last);
      }
      batch.forEach(function (e) {
        var k = [e.t, e.ts, e.q, e.to, e.v, e.d, e.m].join('|');
        if (seen[k]) return;
        seen[k] = true;
        list.push(e);
      });
    });
    list.sort(function (a, b) { return a.ts - b.ts; });
    skews.sort(function (a, b) { return a - b; });
    // The smallest gap is closest to the true offset (the rest is network delay).
    return { events: list, skewMs: skews.length ? skews[0] : 0, batches: Object.keys(seenRows).length };
  }

  function overlap(a0, a1, b0, b1) { return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)); }

  /**
   * Turns events into timings. Pure: everything it needs is passed in, so it can be tested on its own.
   * opts: { count, questions: [{no, qid, type, m, n}], finals: {no: value}, keys: {qid: keyRow}, expected: {qid: sec},
   *         startedMs, submittedMs, skewMs }
   */
  function derive(events, opts) {
    var skew = opts.skewMs || 0;
    var at = function (ts) { return ts + skew; };
    var visits = [], hidden = [], offline = [], changes = [], navs = [], browser = [];
    var cur = null, lastTs = null, hiddenStart = null, offlineStart = null;
    var values = {}, idle = 0;
    var closeVisit = function (ts) { if (cur) { cur.leave = Math.max(cur.enter, ts); visits.push(cur); cur = null; } };

    events.forEach(function (e) {
      if (lastTs !== null && hiddenStart === null) idle = Math.max(idle, e.ts - lastTs);
      switch (e.t) {
        case 'START': case 'RELOAD':
          if (cur) closeVisit(lastTs !== null ? lastTs : e.ts);
          if (e.t === 'RELOAD') browser.push({ kind: 'RELOAD', at: at(e.ts), d: 0 });
          break;
        case 'Q_ENTER': closeVisit(e.ts); cur = { q: e.q, enter: e.ts }; break;
        case 'Q_LEAVE': if (cur && cur.q === e.q) closeVisit(e.ts); break;
        case 'NAV': navs.push({ from: e.q, to: e.to, method: e.m || '', at: at(e.ts) }); break;
        case 'ANSWER': case 'CLEAR': {
          var prev = values[e.q] === undefined ? '' : values[e.q];
          var next = e.t === 'CLEAR' ? '' : String(e.v || '');
          if (prev !== next) { changes.push({ q: e.q, from: prev, to: next, ts: e.ts }); values[e.q] = next; }
          break;
        }
        case 'HIDDEN': hiddenStart = e.ts; break;
        case 'VISIBLE': {
          var from = hiddenStart !== null ? hiddenStart : e.ts - (e.d || 0);
          hidden.push({ from: from, to: e.ts });
          browser.push({ kind: 'HIDDEN', at: at(from), d: e.ts - from });
          hiddenStart = null;
          break;
        }
        case 'OFFLINE': offlineStart = e.ts; break;
        case 'ONLINE':
          if (offlineStart !== null) { offline.push({ from: offlineStart, to: e.ts }); offlineStart = null; }
          break;
        default:
          if (BROWSER_KINDS.indexOf(e.t) !== -1) browser.push({ kind: e.t, at: at(e.ts), d: 0, detail: e.v || e.m || '' });
      }
      lastTs = e.ts;
    });
    var endTs = lastTs !== null ? lastTs : 0;
    if (cur) closeVisit(endTs);
    if (hiddenStart !== null) { hidden.push({ from: hiddenStart, to: endTs }); browser.push({ kind: 'HIDDEN', at: at(hiddenStart), d: endTs - hiddenStart }); }
    if (offlineStart !== null) offline.push({ from: offlineStart, to: endTs });

    var activeOf = function (v, until) {
      var end = until === undefined ? v.leave : Math.min(v.leave, until);
      if (end <= v.enter) return 0;
      var h = hidden.reduce(function (s, x) { return s + overlap(v.enter, end, x.from, x.to); }, 0);
      return Math.max(0, end - v.enter - h);
    };
    visits.forEach(function (v) { v.active = activeOf(v); });

    var R = Config.get('PACING');
    var rules = Config.get('INTEGRITY_RULES');
    var questions = (opts.questions || []).map(function (q) {
      var mine = visits.filter(function (v) { return v.q === q.no; });
      var ch = changes.filter(function (c) { return c.q === q.no; });
      var screen = mine.reduce(function (s, v) { return s + v.active; }, 0);
      var activeUntil = function (ts) { return mine.reduce(function (s, v) { return s + activeOf(v, ts); }, 0); };
      var firstAns = ch.filter(function (c) { return c.to; })[0];
      var lastCh = ch[ch.length - 1];
      var path = [];
      ch.forEach(function (c) { if (path[path.length - 1] !== (c.to || '–')) path.push(c.to || '–'); });
      var counts = {};
      ch.forEach(function (c) { c.to.split(',').filter(Boolean).forEach(function (l) { counts[l] = (counts[l] || 0) + 1; }); });
      var final = opts.finals[q.no] || '';
      var key = opts.keys[q.qid];
      var expected = Number(opts.expected[q.qid]) || 0;
      var ratio = expected ? Math.round((screen / 1000 / expected) * 100) / 100 : null;
      var category = ratio === null || !final ? (final ? '' : 'NOT_ANSWERED') :
        ratio < R.rushed ? 'RUSHED' : ratio < R.fast ? 'FAST' : ratio <= R.onPace ? 'ON_PACE' : ratio <= R.slow ? 'SLOW' : 'VERY_SLOW';
      return {
        no: q.no, qid: q.qid, type: q.type, visits: mine.length, screenMs: screen,
        firstAnswerMs: firstAns ? activeUntil(firstAns.ts) : null, finalAnswerMs: lastCh && lastCh.to ? activeUntil(lastCh.ts) : null,
        changes: Math.max(0, ch.length - (firstAns ? ch.indexOf(firstAns) + 1 : ch.length)), path: path.join('→'), counts: counts,
        first: firstAns ? firstAns.to : '', final: final, key: key ? (q.type === 'NUMERIC' ? String(key.numeric_answer) : key.correct_option_labels) : '',
        correct: Scoring.isCorrect(q.type, final, key), expectedSec: expected, ratio: ratio, pacing: category,
        finalAnswerAt: lastCh && lastCh.to ? iso(at(lastCh.ts)) : ''
      };
    });

    var activeMs = visits.reduce(function (s, v) { return s + v.active; }, 0);
    var totalMs = opts.submittedMs && opts.startedMs ? Math.max(0, opts.submittedMs - opts.startedMs) : (endTs && events.length ? endTs - events[0].ts : 0);
    var answered = questions.filter(function (q) { return q.final; }).length;
    var distinct = {};
    visits.forEach(function (v) { distinct[v.q] = true; });
    var summary = {
      totalMs: totalMs, activeMs: activeMs, inactiveMs: Math.max(0, totalMs - activeMs), visits: visits.length,
      revisits: Math.max(0, visits.length - Object.keys(distinct).length),
      answerChanges: questions.reduce(function (s, q) { return s + q.changes; }, 0),
      hiddenCount: hidden.length, hiddenMs: hidden.reduce(function (s, h) { return s + (h.to - h.from); }, 0),
      blurCount: browser.filter(function (b) { return b.kind === 'BLUR'; }).length,
      fullscreenExits: browser.filter(function (b) { return b.kind === 'FS_EXIT'; }).length,
      copyAttempts: browser.filter(function (b) { return b.kind === 'COPY' || b.kind === 'CONTEXT'; }).length,
      resizeCount: browser.filter(function (b) { return b.kind === 'RESIZE'; }).length,
      networkDrops: offline.length, offlineMs: offline.reduce(function (s, h) { return s + (h.to - h.from); }, 0),
      answered: answered, unanswered: questions.length - answered,
      avgResponseMs: answered ? Math.round(questions.filter(function (q) { return q.final; }).reduce(function (s, q) { return s + q.screenMs; }, 0) / answered) : 0,
      rushedCount: questions.filter(function (q) { return q.pacing === 'RUSHED'; }).length,
      rushedCorrect: questions.filter(function (q) { return q.pacing === 'RUSHED' && q.correct; }).length,
      longestIdleMs: idle, events: events.length
    };
    var timeline = events.map(function (e) {
      return { at: iso(at(e.ts)), type: e.t, q: e.q || null, to: e.to || null, value: e.v !== undefined ? String(e.v) : '', durationMs: e.d || 0, method: e.m || '' };
    });
    return {
      summary: summary, questions: questions, timeline: timeline,
      visits: visits.map(function (v) { return { q: v.q, enteredAt: iso(at(v.enter)), leftAt: iso(at(v.leave)), activeMs: v.active }; }),
      changes: changes.map(function (c) { return { q: c.q, from: c.from, to: c.to, at: iso(at(c.ts)) }; }),
      navs: navs.map(function (n) { return { from: n.from, to: n.to, method: n.method, at: iso(n.at) }; }),
      browser: browser.map(function (b) { return { kind: b.kind, at: iso(b.at), durationMs: b.d, detail: b.detail || '' }; }),
      offline: offline.map(function (o) { return { from: iso(at(o.from)), to: iso(at(o.to)), durationMs: o.to - o.from }; }),
      rules: rules.version
    };
  }

  /** Indicators for one attempt. Returns [{code, severity, title, evidence}]. */
  function flagsFor(d, sessions, deviceCount) {
    var r = Config.get('INTEGRITY_RULES'), s = d.summary, out = [];
    var add = function (code, severity, title, evidence) { out.push({ code: code, severity: severity, title: title, evidence: evidence }); };
    var min = function (ms) { return Math.round(ms / 6000) / 10 + ' min'; };
    if (s.hiddenCount >= r.hiddenCountMedium) {
      add('PAGE_HIDDEN_OFTEN', s.hiddenCount >= r.hiddenCountHigh ? 'HIGH' : 'MEDIUM', 'The exam page was left ' + s.hiddenCount + ' times', { count: s.hiddenCount });
    }
    if (s.hiddenMs >= r.hiddenMsMedium) {
      add('PAGE_HIDDEN_LONG', s.hiddenMs >= r.hiddenMsHigh ? 'HIGH' : 'MEDIUM', 'The exam page was hidden for ' + min(s.hiddenMs) + ' in total', { ms: s.hiddenMs });
    }
    if (s.fullscreenExits >= r.fullscreenExits) add('FULLSCREEN_EXITS', 'LOW', 'Full screen was left ' + s.fullscreenExits + ' times', { count: s.fullscreenExits });
    if (s.copyAttempts >= r.copyAttempts) add('COPY_ATTEMPTS', 'LOW', s.copyAttempts + ' copy, paste or right-click attempts', { count: s.copyAttempts });
    if (s.resizeCount >= r.splitScreen) add('SPLIT_SCREEN', 'LOW', 'The window was made narrow ' + s.resizeCount + ' times (possible split screen)', { count: s.resizeCount });
    if (s.longestIdleMs >= r.idleMs) add('LONG_INACTIVITY', 'LOW', 'No activity for ' + min(s.longestIdleMs) + ' while the page was visible', { ms: s.longestIdleMs });
    var share = d.questions.length ? s.rushedCorrect / d.questions.length : 0;
    if (s.rushedCorrect >= r.rushedCorrectMin && share >= r.rushedCorrectShare) {
      add('FAST_CORRECT_ANSWERS', 'MEDIUM', s.rushedCorrect + ' correct answers given in under ' + Math.round(r.rushedRatio * 100) + '% of the expected time',
        { count: s.rushedCorrect, questions: d.questions.filter(function (q) { return q.pacing === 'RUSHED' && q.correct; }).map(function (q) { return q.no; }) });
    }
    if (deviceCount >= r.devices) add('SEVERAL_DEVICES', 'LOW', 'The test was opened on ' + deviceCount + ' different browsers or devices', { devices: deviceCount, sessions: sessions });
    if (s.answered > 0 && s.events === 0) add('NO_ACTIVITY_RECORDED', 'MEDIUM', 'Answers were submitted but no page activity was received', {});
    return out;
  }

  function maxSeverity(flags) {
    return flags.reduce(function (m, f) { return SEVERITY[f.severity] > (SEVERITY[m] || 0) ? f.severity : m; }, '');
  }

  // ------------------------------------------------------------------ loading one attempt
  function context(orgId, examId) {
    var d = Db.forOrg(orgId);
    var exam = d.table('EXAMINATIONS').get(examId);
    if (!exam) throw new AppError('NOT_FOUND', 'Examination not found');
    var keys = {}, expected = {};
    d.table('ANSWER_KEYS').find().forEach(function (k) { keys[k.question_id] = k; });
    d.table('QUESTION_BANK').find().forEach(function (q) { expected[q.question_id] = q.expected_time_sec; });
    var ex = Db.examFiles(orgId, exam.exam_file_id, exam.activity_file_id);
    return { d: d, exam: exam, ex: ex, keys: keys, expected: expected };
  }

  function finalsOf(ctx, a) {
    var out = {};
    if (!a.response_block_start || !a.question_count) return out;
    ctx.ex.table('STUDENT_RESPONSES').readAt(a.response_block_start, a.question_count).forEach(function (r, i) {
      if (r.attempt_id === a.attempt_id) out[i + 1] = r.latest_answer || '';
    });
    return out;
  }

  function analyse(ctx, a, eventRows, sessionRows) {
    var ev = eventsOf(eventRows);
    var meta = ExamPackages.meta(ctx.exam.org_id, a.stage_paper_id);
    var d = derive(ev.events, { questions: meta, finals: finalsOf(ctx, a), keys: ctx.keys, expected: ctx.expected,
      startedMs: a.started_at ? new Date(a.started_at).getTime() : null, submittedMs: a.submitted_at ? new Date(a.submitted_at).getTime() : null,
      skewMs: ev.skewMs });
    var devices = {};
    sessionRows.forEach(function (x) { if (x.user_agent_hash) devices[x.user_agent_hash] = true; });
    d.sessions = sessionRows.length;
    d.devices = Object.keys(devices).length;
    d.flags = flagsFor(d, d.sessions, d.devices);
    return d;
  }

  // ------------------------------------------------------------------ batch processing
  /** Processes the next batch of submitted attempts of a sitting. Call until `remaining` is 0. */
  function process(session, stageId) {
    var st = Sittings.require(session, stageId);
    var ctx = context(session.orgId, st.exam_id);
    var inScope = Authz.scopeFilter(session);
    var done = {};
    ctx.ex.table('ACTIVITY_SUMMARY').find({ stage_id: stageId }).forEach(function (s) { done[s.attempt_id] = true; });
    var pending = ctx.ex.table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === stageId && a.state === 'SUBMITTED' && !done[a.attempt_id] && inScope(a); });
    var batch = pending.slice(0, Config.get('ACTIVITY_PROCESS_BATCH'));
    if (batch.length) {
      var ids = {};
      batch.forEach(function (a) { ids[a.attempt_id] = []; });
      var sess = {};
      ctx.ex.table('ACTIVITY_EVENTS').find(function (r) { return !!ids[r.attempt_id]; }).forEach(function (r) { ids[r.attempt_id].push(r); });
      ctx.ex.table('SESSION_LOGS').find(function (r) { return !!ids[r.attempt_id]; }).forEach(function (r) { (sess[r.attempt_id] = sess[r.attempt_id] || []).push(r); });
      var rows = { timing: [], changes: [], navs: [], browser: [], net: [], metrics: [], summaries: [], flags: [] };
      batch.forEach(function (a) {
        var d = analyse(ctx, a, ids[a.attempt_id], sess[a.attempt_id] || []);
        var meta = {};
        d.questions.forEach(function (q) { meta[q.no] = q.qid; });
        var visitNo = {};
        d.visits.forEach(function (v) {
          visitNo[v.q] = (visitNo[v.q] || 0) + 1;
          rows.timing.push({ attempt_id: a.attempt_id, question_id: meta[v.q] || String(v.q), visit_no: visitNo[v.q], entered_at: v.enteredAt, left_at: v.leftAt, active_ms: v.activeMs });
        });
        var lastAt = {};
        d.changes.forEach(function (c) {
          var t = new Date(c.at).getTime();
          rows.changes.push({ attempt_id: a.attempt_id, question_id: meta[c.q] || String(c.q), from_answer: c.from, to_answer: c.to, changed_at: c.at,
            ms_since_prev: lastAt[c.q] ? t - lastAt[c.q] : 0 });
          lastAt[c.q] = t;
        });
        d.navs.forEach(function (n) { rows.navs.push({ attempt_id: a.attempt_id, from_question: String(n.from || ''), to_question: String(n.to || ''), method: n.method, at: n.at }); });
        d.browser.forEach(function (b) { rows.browser.push({ attempt_id: a.attempt_id, kind: b.kind, at: b.at, duration_ms: b.durationMs }); });
        d.offline.forEach(function (o) { rows.net.push({ attempt_id: a.attempt_id, kind: 'OFFLINE', at: o.from, duration_ms: o.durationMs }); });
        d.questions.forEach(function (q) {
          rows.metrics.push({ attempt_id: a.attempt_id, question_id: q.qid, question_no: q.no, stage_id: stageId, exam_id: a.exam_id, class: a.class,
            school_id: a.school_id, visits: q.visits, screen_time_ms: q.screenMs, time_to_first_answer_ms: q.firstAnswerMs, time_to_final_answer_ms: q.finalAnswerMs,
            changes: q.changes, change_path: q.path, option_select_counts: q.counts, first_answer: q.first, final_answer: q.final, correct: q.correct,
            expected_sec: q.expectedSec, pacing_ratio: q.ratio, pacing_category: q.pacing, final_answer_at: q.finalAnswerAt });
        });
        d.flags.forEach(function (f) {
          rows.flags.push({ attempt_id: a.attempt_id, exam_id: a.exam_id, stage_id: stageId, district_id: a.district_id, school_id: a.school_id,
            student_id: a.student_id, indicator_code: f.code, severity: f.severity, title: f.title, evidence: f.evidence, rule_version: d.rules });
        });
        var s = d.summary;
        rows.summaries.push({ attempt_id: a.attempt_id, exam_id: a.exam_id, stage_id: stageId, student_id: a.student_id, district_id: a.district_id,
          mandal_id: a.mandal_id, school_id: a.school_id, class: a.class, active_ms: s.activeMs, inactive_ms: s.inactiveMs, visits: s.visits,
          revisits: s.revisits, answer_changes: s.answerChanges, hidden_count: s.hiddenCount, blur_count: s.blurCount, fullscreen_exits: s.fullscreenExits,
          network_drops: s.networkDrops, avg_response_ms: s.avgResponseMs, computed_at: Utils.nowIso(), total_ms: s.totalMs, hidden_ms: s.hiddenMs,
          offline_ms: s.offlineMs, copy_attempts: s.copyAttempts, resize_count: s.resizeCount, sessions: d.sessions, answered: s.answered,
          unanswered: s.unanswered, rushed_count: s.rushedCount, longest_idle_ms: s.longestIdleMs, flag_count: d.flags.length,
          max_severity: maxSeverity(d.flags), events_received: s.events });
      });
      var actor = session.userId;
      var put = function (name, list) { if (list.length) ctx.ex.table(name).insertMany(list, actor, { skipDuplicateCheck: true }); };
      put('QUESTION_TIMING_LOGS', rows.timing); put('ANSWER_CHANGE_LOGS', rows.changes); put('NAVIGATION_LOGS', rows.navs);
      put('BROWSER_ACTIVITY_LOGS', rows.browser); put('NETWORK_ACTIVITY_LOGS', rows.net); put('QUESTION_ATTEMPT_METRICS', rows.metrics);
      put('INTEGRITY_FLAGS', rows.flags);
      put('ACTIVITY_SUMMARY', rows.summaries);   // last: a summary marks the attempt as processed
    }
    var remaining = pending.length - batch.length;
    var compared = null;
    if (!remaining) compared = compare(session, stageId, ctx);
    return { processed: batch.length, remaining: remaining, pairFlags: compared };
  }

  /**
   * Checks between students of the same school writing the same paper: identical wrong answers, and the same
   * final answers given within seconds of each other. Re-running adds only new pairs.
   */
  function compare(session, stageId, ctx) {
    var r = Config.get('INTEGRITY_RULES');
    var byAttempt = {};
    ctx.ex.table('QUESTION_ATTEMPT_METRICS').find({ stage_id: stageId }).forEach(function (m) { (byAttempt[m.attempt_id] = byAttempt[m.attempt_id] || []).push(m); });
    var attempts = ctx.ex.table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === stageId && byAttempt[a.attempt_id]; });
    var existing = {};
    ctx.ex.table('INTEGRITY_FLAGS').find({ stage_id: stageId }).forEach(function (f) {
      if (f.related_attempt_ids) existing[f.indicator_code + ':' + f.attempt_id + ':' + f.related_attempt_ids] = true;
    });
    var groups = {};
    attempts.forEach(function (a) { var k = a.stage_paper_id + '|' + (a.school_id || '-'); (groups[k] = groups[k] || []).push(a); });
    var flags = [];
    var add = function (a, b, code, severity, title, evidence) {
      if (existing[code + ':' + a.attempt_id + ':' + b.attempt_id]) return;
      flags.push({ attempt_id: a.attempt_id, exam_id: a.exam_id, stage_id: stageId, district_id: a.district_id, school_id: a.school_id, student_id: a.student_id,
        indicator_code: code, severity: severity, title: title, evidence: evidence, related_attempt_ids: b.attempt_id, rule_version: r.version });
    };
    Object.keys(groups).forEach(function (k) {
      var list = groups[k];
      for (var i = 0; i < list.length; i++) {
        for (var j = i + 1; j < list.length; j++) {
          var A = list[i], B = list[j];
          var mb = {};
          byAttempt[B.attempt_id].forEach(function (m) { mb[m.question_no] = m; });
          var sameWrong = [], sameTime = [], answeredBoth = 0;
          byAttempt[A.attempt_id].forEach(function (m) {
            var o = mb[m.question_no];
            if (!o || !m.final_answer || !o.final_answer) return;
            answeredBoth++;
            if (m.final_answer === o.final_answer && !m.correct && !o.correct) sameWrong.push(m.question_no);
            if (m.final_answer === o.final_answer && m.final_answer_at && o.final_answer_at &&
              Math.abs(new Date(m.final_answer_at).getTime() - new Date(o.final_answer_at).getTime()) <= r.sameTimeSec * 1000) sameTime.push(m.question_no);
          });
          var n = byAttempt[A.attempt_id].length;
          if (sameWrong.length >= r.sameWrongMin && sameWrong.length / n >= r.sameWrongShare) {
            var sev = sameWrong.length / n >= r.sameWrongHighShare ? 'HIGH' : 'MEDIUM';
            var t = sameWrong.length + ' identical wrong answers with another student of the same school';
            add(A, B, 'SAME_WRONG_ANSWERS', sev, t, { questions: sameWrong });
            add(B, A, 'SAME_WRONG_ANSWERS', sev, t, { questions: sameWrong });
          }
          if (sameTime.length >= r.sameTimeMin && answeredBoth && sameTime.length / answeredBoth >= r.sameTimeShare) {
            var t2 = sameTime.length + ' identical answers given within ' + r.sameTimeSec + ' seconds of another student of the same school';
            add(A, B, 'ANSWERED_TOGETHER', 'MEDIUM', t2, { questions: sameTime });
            add(B, A, 'ANSWERED_TOGETHER', 'MEDIUM', t2, { questions: sameTime });
          }
        }
      }
    });
    if (flags.length) ctx.ex.table('INTEGRITY_FLAGS').insertMany(flags, session.userId, { skipDuplicateCheck: true });
    return flags.length;
  }

  return { derive: derive, eventsOf: eventsOf, flagsFor: flagsFor, process: process, compare: compare, context: context, analyse: analyse,
    finalsOf: finalsOf, SEVERITY: SEVERITY, maxSeverity: maxSeverity };
})();

/** The individual activity report, the integrity dashboard and the committee's review. */
var Integrity = (function () {
  var RECOMMENDATIONS = ['CLEAR', 'FURTHER_VERIFICATION', 'WITHHOLD_RESULT'];
  var DECISIONS = ['CLEARED', 'VERIFY_FURTHER', 'RESULT_TO_BE_WITHHELD'];

  function sniff(bytes) {
    var b = function (i) { return (bytes[i] + 256) % 256; };
    if (b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46) return 'application/pdf';
    if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4E && b(3) === 0x47) return 'image/png';
    if (b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) return 'image/jpeg';
    return null;
  }

  function attemptFor(session, examId, attemptId) {
    var ctx = ActivityAnalysis.context(session.orgId, examId);
    var a = ctx.ex.table('EXAM_ATTEMPTS').get(attemptId);
    if (!a) throw new AppError('NOT_FOUND', 'Attempt not found');
    Authz.requireRecord(session, a);
    return { ctx: ctx, a: a };
  }

  function names(d) {
    var out = { school: {}, mandal: {}, district: {} };
    Db.platform().table('SCHOOLS').find().forEach(function (s) { out.school[s.school_id] = s.school_name; });
    Db.platform().table('MANDALS').find().forEach(function (m) { out.mandal[m.mandal_id] = m.mandal_name; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { out.district[x.district_id] = x.district_name; });
    return out;
  }

  function reviewsOf(ctx, attemptId) {
    return ctx.ex.table('INTEGRITY_REVIEWS').find({ attempt_id: attemptId }).map(function (r) {
      return { reviewId: r.review_id, at: r.created_at, by: r.reviewer_user_id, observation: r.observation, recommendation: r.recommendation,
        decision: r.decision || '', decidedBy: r.decided_by || '', documents: r.document_file_ids ? String(r.document_file_ids).split(',') : [] };
    });
  }

  /** Everything about one student's attempt. Works before processing too (computed from the raw events). */
  function report(session, examId, attemptId) {
    var x = attemptFor(session, examId, attemptId), ctx = x.ctx, a = x.a;
    if (a.state === 'NOT_STARTED') throw new AppError('INVALID_STATE', 'This student has not started');
    var events = ctx.ex.table('ACTIVITY_EVENTS').find({ attempt_id: attemptId });
    var sessions = ctx.ex.table('SESSION_LOGS').find({ attempt_id: attemptId });
    var d = ActivityAnalysis.analyse(ctx, a, events, sessions);
    var stored = ctx.ex.table('INTEGRITY_FLAGS').find({ attempt_id: attemptId });
    var s = ctx.d.table('STUDENTS').get(a.student_id) || {};
    var st = ctx.d.table('EXAMINATION_STAGES').get(a.stage_id) || {};
    var n = names(ctx.d);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var flags = stored.length ? stored.map(function (f) {
      return { flagId: f.flag_id, code: f.indicator_code, severity: f.severity, title: f.title, evidence: f.evidence, related: f.related_attempt_ids || '' };
    }) : d.flags.map(function (f) { return { flagId: null, code: f.code, severity: f.severity, title: f.title, evidence: f.evidence, related: '' }; });
    return {
      student: { name: s.name, registrationNumber: s.registration_number, class: a.class, school: n.school[a.school_id] || a.school_id,
        mandal: n.mandal[a.mandal_id] || a.mandal_id || '', district: n.district[a.district_id] || a.district_id },
      exam: { examId: examId, title: Titles.effective(ctx.exam, org), sitting: st.title, durationMin: st.duration_min },
      attempt: { attemptId: attemptId, state: a.state, startedAt: a.started_at || null, submittedAt: a.submitted_at || null,
        submitType: a.submit_type || '', sessions: d.sessions, devices: d.devices, browser: a.browser || '' },
      summary: d.summary, questions: d.questions, timeline: d.timeline, browser: d.browser, offline: d.offline,
      flags: flags, flagsStored: stored.length > 0, reviews: reviewsOf(ctx, attemptId),
      canReview: Authz.has(session, 'INTEGRITY.REVIEW'), canDecide: Authz.has(session, 'INTEGRITY.DECIDE')
    };
  }

  /** Flagged students of a sitting within the caller's scope, most serious first. */
  function dashboard(session, stageId, filter) {
    filter = filter || {};
    var st = Sittings.require(session, stageId);
    var ctx = ActivityAnalysis.context(session.orgId, st.exam_id);
    var inScope = Authz.scopeFilter(session);
    var flags = ctx.ex.table('INTEGRITY_FLAGS').find(function (f) { return f.stage_id === stageId && f.status === 'ACTIVE' && inScope(f); });
    var summaries = {};
    ctx.ex.table('ACTIVITY_SUMMARY').find({ stage_id: stageId }).forEach(function (s) { summaries[s.attempt_id] = s; });
    var latest = {};
    ctx.ex.table('INTEGRITY_REVIEWS').find().forEach(function (r) { latest[r.attempt_id] = r; });
    var students = {};
    ctx.d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    var n = names(ctx.d);
    var byAttempt = {};
    flags.forEach(function (f) {
      if (filter.districtId && f.district_id !== filter.districtId) return;
      if (filter.code && f.indicator_code !== filter.code) return;
      var b = byAttempt[f.attempt_id] = byAttempt[f.attempt_id] || { attemptId: f.attempt_id, examId: f.exam_id, studentId: f.student_id, flags: [], severity: '' };
      b.flags.push({ code: f.indicator_code, severity: f.severity, title: f.title });
      if ((ActivityAnalysis.SEVERITY[f.severity] || 0) > (ActivityAnalysis.SEVERITY[b.severity] || 0)) b.severity = f.severity;
    });
    var rows = Object.keys(byAttempt).map(function (k) {
      var b = byAttempt[k], s = students[b.studentId] || {}, sum = summaries[k] || {}, r = latest[k];
      return { attemptId: k, examId: b.examId, name: s.name, registrationNumber: s.registration_number, class: s.class,
        school: n.school[s.school_id] || s.school_id, district: n.district[s.district_id] || s.district_id, severity: b.severity, flags: b.flags,
        hiddenCount: sum.hidden_count || 0, answerChanges: sum.answer_changes || 0, review: r ? (r.decision || r.recommendation || 'NOTED') : 'NOT_REVIEWED' };
    }).filter(function (r) { return !filter.review || (filter.review === 'NOT_REVIEWED' ? r.review === 'NOT_REVIEWED' : r.review !== 'NOT_REVIEWED'); });
    rows.sort(function (x, y) { return (ActivityAnalysis.SEVERITY[y.severity] || 0) - (ActivityAnalysis.SEVERITY[x.severity] || 0) || y.flags.length - x.flags.length; });
    var submitted = ctx.ex.table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === stageId && a.state === 'SUBMITTED' && inScope(a); }).length;
    return { submitted: submitted, processed: Object.keys(summaries).filter(function (k) { return inScope(summaries[k]); }).length,
      flagged: rows.length, rows: rows.slice(0, 300), canProcess: Authz.has(session, 'INTEGRITY.DECIDE') };
  }

  /**
   * Adds a committee entry. Reviewers record an observation and a recommendation; deciders may also record
   * the decision. Entries are never edited: the history is the list of entries. A document (PDF or image)
   * may be attached.
   */
  function review(session, examId, attemptId, input) {
    var x = attemptFor(session, examId, attemptId);
    input = input || {};
    var observation = Sanitize.text(input.observation, 4000);
    if (observation.length < 5) throw new AppError('VALIDATION_FAILED', 'Write what you observed (at least 5 characters)');
    var rec = input.recommendation ? String(input.recommendation).toUpperCase() : '';
    if (rec && RECOMMENDATIONS.indexOf(rec) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown recommendation');
    var dec = input.decision ? String(input.decision).toUpperCase() : '';
    if (dec && DECISIONS.indexOf(dec) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown decision');
    if (dec && !Authz.has(session, 'INTEGRITY.DECIDE')) throw new AppError('PERMISSION_DENIED', 'You can record observations and recommendations, not decisions');
    var docs = [];
    if (input.document) {
      var f = input.document;
      var bytes = Utilities.base64Decode(f.base64);
      if (bytes.length > 5 * 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'The document is larger than 5 MB');
      var kind = sniff(bytes);
      if (!kind) throw new AppError('VALIDATION_FAILED', 'Attach a PDF, PNG or JPEG');
      var folder = DriveApp.getFolderById(x.ctx.exam.drive_folder_id);
      var file = folder.createFile(Utilities.newBlob(bytes, kind, 'review-' + attemptId + '-' + Sanitize.text(f.fileName, 80)));
      var reg = x.ctx.d.table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'INTEGRITY_DOCUMENT', owner_module: 'INTEGRITY', exam_id: examId,
        mime_type: kind, size_bytes: bytes.length, version: 1, access_class: 'CONFIDENTIAL' }, session.userId);
      docs.push(reg.file_id);
    }
    var now = Utils.nowIso();
    var row = x.ctx.ex.table('INTEGRITY_REVIEWS').insert({ attempt_id: attemptId, exam_id: examId, reviewer_user_id: session.userId, observation: observation,
      recommendation: rec, decision: dec, decided_by: dec ? session.userId : '', decided_at: dec ? now : '', document_file_ids: docs.join(',') }, session.userId);
    return { reviewId: row.review_id, reviews: reviewsOf(x.ctx, attemptId) };
  }

  /** A document attached to a review, for people who may see the attempt. */
  function document(session, examId, attemptId, fileId) {
    var x = attemptFor(session, examId, attemptId);
    var ok = x.ctx.ex.table('INTEGRITY_REVIEWS').find({ attempt_id: attemptId }).some(function (r) { return String(r.document_file_ids || '').split(',').indexOf(fileId) !== -1; });
    if (!ok) throw new AppError('NOT_FOUND', 'Document not found');
    var reg = x.ctx.d.table('FILE_REGISTRY').get(fileId);
    var blob = DriveApp.getFileById(reg.drive_file_id).getBlob();
    return { mimeType: reg.mime_type, base64: Utilities.base64Encode(blob.getBytes()) };
  }

  return { report: report, dashboard: dashboard, review: review, document: document, RECOMMENDATIONS: RECOMMENDATIONS, DECISIONS: DECISIONS };
})();

/**
 * Expected time against actual time, per question of a sitting, from the processed activity.
 * The suggested expected time is the median screen time of students who answered correctly (rounded to
 * 5 seconds), shown when at least 5 such students exist. An administrator may copy suggestions into the
 * question bank; papers already frozen for a sitting do not change.
 */
var TimeAnalysis = (function () {
  function median(list) {
    if (!list.length) return null;
    var s = list.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function forStage(session, stageId) {
    var st = Sittings.require(session, stageId);
    var ctx = ActivityAnalysis.context(session.orgId, st.exam_id);
    var inScope = Authz.scopeFilter(session);
    var attemptsOk = {};
    ctx.ex.table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === stageId && inScope(a); }).forEach(function (a) { attemptsOk[a.attempt_id] = true; });
    var groups = {};
    ctx.ex.table('QUESTION_ATTEMPT_METRICS').find({ stage_id: stageId }).forEach(function (m) {
      if (!attemptsOk[m.attempt_id]) return;
      var k = m.class + '|' + m.question_no;
      (groups[k] = groups[k] || { class: m.class, no: m.question_no, qid: m.question_id, rows: [] }).rows.push(m);
    });
    var bank = {};
    ctx.d.table('QUESTION_BANK').find().forEach(function (q) { bank[q.question_id] = q; });
    var out = Object.keys(groups).map(function (k) {
      var g = groups[k], rows = g.rows;
      var answered = rows.filter(function (r) { return r.final_answer; });
      var correct = answered.filter(function (r) { return r.correct; });
      var sec = function (r) { return (Number(r.screen_time_ms) || 0) / 1000; };
      var medAll = median(answered.map(sec)), medCorrect = median(correct.map(sec));
      var expected = Number(rows[0].expected_sec) || Number((bank[g.qid] || {}).expected_time_sec) || 0;
      var pacing = {};
      answered.forEach(function (r) { pacing[r.pacing_category] = (pacing[r.pacing_category] || 0) + 1; });
      return {
        class: g.class, no: g.no, questionId: g.qid, preview: Sanitize.text((bank[g.qid] || {}).stem_html || '', 80), expectedSec: expected,
        currentBankSec: Number((bank[g.qid] || {}).expected_time_sec) || 0,
        students: rows.length, answered: answered.length, correct: correct.length,
        correctPct: rows.length ? Math.round(correct.length * 100 / rows.length) : 0,
        medianSec: medAll === null ? null : Math.round(medAll), medianCorrectSec: medCorrect === null ? null : Math.round(medCorrect),
        ratio: medAll !== null && expected ? Math.round(medAll / expected * 100) / 100 : null,
        avgChanges: rows.length ? Math.round(rows.reduce(function (s, r) { return s + (Number(r.changes) || 0); }, 0) / rows.length * 100) / 100 : 0,
        suggestedSec: correct.length >= 5 ? Math.max(5, Math.round(medCorrect / 5) * 5) : null, pacing: pacing
      };
    }).sort(function (a, b) { return a.class === b.class ? a.no - b.no : Number(a.class) - Number(b.class); });
    return { questions: out, canApply: Authz.has(session, 'QUESTION.MANAGE') };
  }

  /** Copies chosen expected times into the question bank: items [{questionId, seconds}]. */
  function apply(session, items) {
    var t = Db.forOrg(session.orgId).table('QUESTION_BANK');
    var n = 0;
    (items || []).forEach(function (it) {
      var sec = Number(it.seconds);
      if (!(sec >= 5 && sec <= 3600)) throw new AppError('VALIDATION_FAILED', 'Expected time must be 5 to 3600 seconds');
      var q = t.get(it.questionId);
      if (!q) throw new AppError('NOT_FOUND', 'Question not found');
      if (Number(q.expected_time_sec) !== sec) { t.update(q.question_id, { expected_time_sec: sec }, session.userId); n++; }
    });
    return { updated: n };
  }

  return { forStage: forStage, apply: apply, median: median };
})();

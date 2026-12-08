/**
 * Examination activity tracking (kept apart from the answer database).
 *
 * The exam page collects what it can observe (question opened and left, answer chosen or changed, moves
 * between questions, page hidden, focus lost, full screen left, offline and online) and sends the events with
 * each save. They are stored raw in ACTIVITY_EVENTS, in the examination's Activity file. Turning them into
 * per-question timings, answer-change logs, summaries and integrity indicators happens after the exam
 * (Phase 7), so the live exam does as little work as possible.
 *
 * Recording activity must never stop answers from being saved: every function here swallows its own errors.
 */
var Activity = (function () {
  var TYPES = ['Q_ENTER', 'Q_LEAVE', 'ANSWER', 'CLEAR', 'REVIEW', 'NAV', 'HIDDEN', 'VISIBLE', 'BLUR', 'FOCUS', 'FS_EXIT', 'FS_ENTER',
    'OFFLINE', 'ONLINE', 'RELOAD', 'RESIZE', 'COPY', 'CONTEXT', 'PAUSE_SEEN', 'START', 'SUBMIT_CLICK', 'TIME_UP'];
  var MAX_CELL = 40000;

  function tables(core) { return Db.examFiles(core.orgId, core.examFileId, core.activityFileId); }

  /** Keeps only well-formed events with known types and small values. */
  function clean(events) {
    if (!Array.isArray(events)) return [];
    return events.slice(0, Config.get('EXAM_EVENTS_MAX_PER_SAVE')).filter(function (e) {
      return e && TYPES.indexOf(e.t) !== -1 && typeof e.ts === 'number';
    }).map(function (e) {
      var out = { t: e.t, ts: Math.round(e.ts) };
      if (e.q !== undefined) out.q = Number(e.q) || 0;
      if (e.to !== undefined) out.to = Number(e.to) || 0;
      if (e.d !== undefined) out.d = Math.max(0, Math.round(Number(e.d) || 0));
      if (e.v !== undefined) out.v = String(e.v).substring(0, 20);
      if (e.m !== undefined) out.m = String(e.m).substring(0, 12);
      return out;
    });
  }

  function record(core, seq, events, actor) {
    try {
      var list = clean(events);
      if (!list.length) return 0;
      var chunks = [], cur = [], size = 0;
      list.forEach(function (e) {
        var n = JSON.stringify(e).length + 1;
        if (size + n > MAX_CELL && cur.length) { chunks.push(cur); cur = []; size = 0; }
        cur.push(e); size += n;
      });
      if (cur.length) chunks.push(cur);
      var t = tables(core).table('ACTIVITY_EVENTS');
      var now = Utils.nowIso();
      chunks.forEach(function (c, i) {
        t.appendRaw({ event_id: core.attemptId + ':' + core.sessionNo + ':' + seq + ':' + i, attempt_id: core.attemptId, student_id: core.studentId,
          exam_id: core.examId, event_type: 'BATCH', client_ts: c[0].ts, server_ts: now, client_seq: seq, payload: c }, actor);
      });
      return list.length;
    } catch (e) {
      console.error('activity not recorded for ' + core.attemptId + ': ' + (e && e.message));
      return 0;
    }
  }

  function session(core, kind, userAgentHash, actor) {
    try {
      tables(core).table('SESSION_LOGS').appendRaw({ attempt_id: core.attemptId, session_no: core.sessionNo, opened_at: Utils.nowIso(),
        user_agent_hash: userAgentHash || '', resumed: kind === 'RESUME' }, actor);
    } catch (e) {
      console.error('session log not recorded for ' + core.attemptId + ': ' + (e && e.message));
    }
  }

  return { record: record, session: session, clean: clean, TYPES: TYPES };
})();

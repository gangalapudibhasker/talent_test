/**
 * The answer database (kept apart from activity data).
 *
 * During the exam:
 *   - every changed answer is appended to RESPONSE_HISTORY at once (durable, never overwritten);
 *   - the student's current answers are also held in the cache for speed;
 *   - nothing waits for the script lock, so hundreds of students can save at the same time.
 * On submission (or when an administrator submits remaining attempts), the final answers are written into the
 * student's own pre-created rows of STUDENT_RESPONSES.
 *
 * If the cache loses a student's answers, they are rebuilt from RESPONSE_HISTORY, so no saved answer is lost.
 * A save carries a sequence number; an older save arriving after a newer one is ignored.
 *
 * Answer values: single choice "B"; several choices "A,C" (sorted); numeric "12.5"; "" means no answer.
 */
var Answers = (function () {
  var LABELS = ['A', 'B', 'C', 'D', 'E', 'F'];

  function key(attemptId) { return 'ans:' + attemptId; }

  function tables(core) { return Db.examFiles(core.orgId, core.examFileId, core.activityFileId); }

  /** Checks and normalises one answer against its question. Returns the clean value or throws. */
  function clean(q, value) {
    var v = value === undefined || value === null ? '' : String(value).trim();
    if (v === '') return '';
    if (q.type === 'NUMERIC') {
      if (v.length > 20 || !/^-?\d+(?:\.\d+)?$/.test(v)) throw new AppError('VALIDATION_FAILED', 'Question ' + q.no + ': enter a number');
      return v;
    }
    var allowed = LABELS.slice(0, q.oc || 4);
    var parts = v.toUpperCase().split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    parts.forEach(function (p) { if (allowed.indexOf(p) === -1) throw new AppError('VALIDATION_FAILED', 'Question ' + q.no + ': unknown option ' + p); });
    parts = parts.filter(function (p, i) { return parts.indexOf(p) === i; }).sort();
    if (q.type !== 'MCQ_MULTI' && parts.length > 1) throw new AppError('VALIDATION_FAILED', 'Question ' + q.no + ' takes one answer');
    return parts.join(',');
  }

  function rebuild(core) {
    var state = { seq: 0, a: {} };
    tables(core).table('RESPONSE_HISTORY').find({ attempt_id: core.attemptId })
      .sort(function (x, y) { return (x.client_seq - y.client_seq) || (x.saved_at < y.saved_at ? -1 : 1); })
      .forEach(function (h) {
        var no = Number(String(h.response_id).split(':').pop());
        var parsed = {};
        try { parsed = JSON.parse(h.answer); } catch (e) { parsed = { v: h.answer }; }
        var cur = state.a[no] || { v: '', r: false, f: '', l: '', ver: 0 };
        if (parsed.v && !cur.f) cur.f = h.saved_at;
        cur.v = parsed.v || ''; cur.r = !!parsed.r; cur.l = h.saved_at; cur.ver = h.response_version;
        state.a[no] = cur;
        state.seq = Math.max(state.seq, Number(h.client_seq) || 0);
      });
    return state;
  }

  function load(core) {
    var raw = CacheService.getScriptCache().get(key(core.attemptId));
    if (raw) return JSON.parse(raw);
    var state = rebuild(core);
    CacheService.getScriptCache().put(key(core.attemptId), JSON.stringify(state), Config.get('EXAM_CACHE_SECONDS'));
    return state;
  }

  /**
   * Applies the student's full answer map { "1": {v: "B", r: false}, ... } sent with save number `seq`.
   * Returns the number of answers that changed.
   */
  function apply(core, meta, seq, answers, actor) {
    var state = load(core);
    seq = Number(seq) || 0;
    if (seq <= state.seq) return 0;
    var byNo = {};
    meta.forEach(function (q) { byNo[q.no] = q; });
    var now = Utils.nowIso();
    var history = tables(core).table('RESPONSE_HISTORY');
    var changed = 0;
    Object.keys(answers || {}).forEach(function (k) {
      var no = Number(k);
      var q = byNo[no];
      if (!q) throw new AppError('VALIDATION_FAILED', 'Unknown question ' + k);
      var item = answers[k] || {};
      var v = clean(q, item.v);
      var r = !!item.r;
      var cur = state.a[no] || { v: '', r: false, f: '', l: '', ver: 0 };
      if (cur.v === v && cur.r === r) return;
      var next = { v: v, r: r, f: cur.f || (v ? now : ''), l: now, ver: cur.ver + 1 };
      // Durable record first: if this fails, the save fails and the browser keeps the answer to send again.
      history.appendRaw({ history_id: Utils.newId('RHS'), response_id: core.attemptId + ':' + no, attempt_id: core.attemptId,
        question_id: q.qid, answer: JSON.stringify({ v: v, r: r }), response_version: next.ver, saved_at: now, client_seq: seq }, actor);
      state.a[no] = next;
      changed++;
    });
    state.seq = seq;
    CacheService.getScriptCache().put(key(core.attemptId), JSON.stringify(state), Config.get('EXAM_CACHE_SECONDS'));
    return changed;
  }

  /** The current answers as {no: {v, r}} for the exam page (used when a student resumes). */
  function current(core) {
    var state = load(core), out = {};
    Object.keys(state.a).forEach(function (no) { out[no] = { v: state.a[no].v, r: state.a[no].r }; });
    return { seq: state.seq, answers: out };
  }

  /** Writes the final answers into the attempt's own rows of STUDENT_RESPONSES. Returns the answered count. */
  function writeFinal(core, actor) {
    var state = load(core);
    var t = tables(core).table('STUDENT_RESPONSES');
    var rows = t.readAt(core.blockStart, core.count);
    var keys = [];
    rows.forEach(function (row, i) {
      var no = i + 1;
      keys.push(core.attemptId + ':' + no);
      var a = state.a[no] || { v: '', r: false, f: '', l: '', ver: 0 };
      row.latest_answer = a.v;
      row.answer_status = a.v ? 'ANSWERED' : 'NOT_ANSWERED';
      row.marked_for_review = !!a.r;
      row.first_answered_at = a.f || '';
      row.last_updated_at = a.l || '';
      row.response_version = a.ver;
      row.is_final = true;
    });
    t.writeAt(core.blockStart, rows, keys, actor);
    return rows.filter(function (r) { return r.latest_answer; }).length;
  }

  return { apply: apply, current: current, load: load, writeFinal: writeFinal, clean: clean };
})();

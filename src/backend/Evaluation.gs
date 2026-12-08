/**
 * Scoring of one attempt against the confirmed answer keys.
 *
 * Phase 6 uses this for the instant score of mock tests (only when the examination allows students to see it).
 * Phase 8 builds the official results, ranks and tie-breaks on the same rules.
 *
 *   single choice / image question   correct when the chosen option equals the key
 *   several correct options          correct only when the chosen set equals the key set exactly
 *   numeric                          correct when |answer − key| ≤ tolerance
 *   wrong answer                     loses the question's negative marks; no answer scores 0
 */
var Scoring = (function () {
  function isCorrect(type, value, key) {
    if (!value || !key) return false;
    if (type === 'NUMERIC') {
      if (key.numeric_answer === null || key.numeric_answer === '' || key.numeric_answer === undefined) return false;
      return Math.abs(Number(value) - Number(key.numeric_answer)) <= (Number(key.tolerance) || 0) + 1e-9;
    }
    var want = String(key.correct_option_labels || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean).sort().join(',');
    return !!want && value === want;
  }

  /** meta: [{no, qid, type, m, n}], answers: {no: {v}}. Returns totals and a per-question review. */
  function keysOf(orgId) {
    var keys = {};
    Db.forOrg(orgId).table('ANSWER_KEYS').find().forEach(function (k) { keys[k.question_id] = k; });
    return keys;
  }

  function score(orgId, meta, answers, withExplanations) { return scoreWith(keysOf(orgId), meta, answers, withExplanations); }

  /** Same as score, with the keys already loaded (used when scoring many attempts). */
  function scoreWith(keys, meta, answers, withExplanations) {
    var out = { correct: 0, incorrect: 0, unanswered: 0, score: 0, maxScore: 0, review: [] };
    meta.forEach(function (q) {
      var v = (answers[q.no] && answers[q.no].v) || '';
      var k = keys[q.qid];
      out.maxScore += Number(q.m) || 0;
      var ok = isCorrect(q.type, v, k);
      if (!v) out.unanswered++;
      else if (ok) { out.correct++; out.score += Number(q.m) || 0; }
      else { out.incorrect++; out.score -= Number(q.n) || 0; }
      var item = { no: q.no, yours: v, key: k ? (q.type === 'NUMERIC' ? String(k.numeric_answer) : k.correct_option_labels) : '', correct: ok };
      if (withExplanations && k) item.explanationHtml = k.explanation_html || '';
      out.review.push(item);
    });
    out.score = Math.round(out.score * 100) / 100;
    return out;
  }

  return { score: score, scoreWith: scoreWith, keysOf: keysOf, isCorrect: isCorrect };
})();

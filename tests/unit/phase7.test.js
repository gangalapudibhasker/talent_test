const { loadApp } = require('../harness');
const { setup, begin, save, MIN } = require('../exam-helpers');

describe('Turning exam-page events into timings', () => {
  const { ctx } = loadApp();
  const questions = [{ no: 1, qid: 'Q1', type: 'MCQ_SINGLE', m: 1, n: 0 }, { no: 2, qid: 'Q2', type: 'MCQ_SINGLE', m: 1, n: 0 }];
  const keys = { Q1: { correct_option_labels: 'A' }, Q2: { correct_option_labels: 'B' } };
  const S = 1000;
  const events = [
    { t: 'START', ts: 0 },
    { t: 'Q_ENTER', q: 1, ts: 0 },
    { t: 'ANSWER', q: 1, v: 'C', ts: 20 * S },
    { t: 'HIDDEN', q: 1, ts: 30 * S },
    { t: 'VISIBLE', q: 1, d: 15 * S, ts: 45 * S },
    { t: 'ANSWER', q: 1, v: 'A', ts: 50 * S },
    { t: 'Q_LEAVE', q: 1, d: 60 * S, ts: 60 * S },
    { t: 'NAV', q: 1, to: 2, m: 'next', ts: 60 * S },
    { t: 'Q_ENTER', q: 2, ts: 60 * S },
    { t: 'OFFLINE', ts: 70 * S },
    { t: 'ONLINE', ts: 75 * S },
    { t: 'Q_LEAVE', q: 2, d: 20 * S, ts: 80 * S },
    { t: 'NAV', q: 2, to: 1, m: 'palette', ts: 80 * S },
    { t: 'Q_ENTER', q: 1, ts: 80 * S },
    { t: 'CLEAR', q: 1, v: '', ts: 85 * S },
    { t: 'ANSWER', q: 1, v: 'A', ts: 88 * S },
    { t: 'Q_LEAVE', q: 1, d: 10 * S, ts: 90 * S },
    { t: 'COPY', m: 'copy', ts: 91 * S }
  ];
  const d = ctx.ActivityAnalysis.derive(events, { questions, finals: { 1: 'A', 2: '' }, keys, expected: { Q1: 100, Q2: 40 }, startedMs: 0, submittedMs: 95 * S, skewMs: 0 });

  test('screen time per question leaves out the time the page was hidden', () => {
    expect(d.questions[0].screenMs).toBe(60 * S - 15 * S + 10 * S);   // two visits, 15 s hidden in the first
    expect(d.questions[0].visits).toBe(2);
    expect(d.questions[1].screenMs).toBe(20 * S);
    expect(d.summary.revisits).toBe(1);
    expect(d.summary.hiddenCount).toBe(1);
    expect(d.summary.hiddenMs).toBe(15 * S);
    expect(d.summary.networkDrops).toBe(1);
    expect(d.summary.offlineMs).toBe(5 * S);
    expect(d.summary.copyAttempts).toBe(1);
  });

  test('answer changes keep their order, first answer, final answer and correctness', () => {
    const q1 = d.questions[0];
    expect(q1.path).toBe('C→A→–→A');
    expect(q1.first).toBe('C');
    expect(q1.final).toBe('A');
    expect(q1.changes).toBe(3);
    expect(q1.correct).toBe(true);
    expect(q1.firstAnswerMs).toBe(20 * S);
    expect(q1.counts).toEqual({ C: 1, A: 2 });
    expect(d.questions[1].pacing).toBe('NOT_ANSWERED');
  });

  test('pacing compares screen time with the expected time', () => {
    expect(d.questions[0].ratio).toBe(0.55);
    expect(d.questions[0].pacing).toBe('FAST');
  });

  test('repeated batches (a save sent twice) are counted once, and the browser clock offset is estimated', () => {
    const row = { event_id: 'A:1:1:0', server_ts: new Date(5000).toISOString(), payload: [{ t: 'START', ts: 1000 }, { t: 'Q_ENTER', q: 1, ts: 2000 }] };
    const ev = ctx.ActivityAnalysis.eventsOf([row, row, Object.assign({}, row, { event_id: 'A:1:2:0' })]);
    expect(ev.events).toHaveLength(2);
    expect(ev.skewMs).toBe(3000);
  });
});

describe('Processing a sitting, indicators, the report and the committee', () => {
  function run() {
    const b = setup({ ready: true, open: true, extraStudents: [{ regNo: 'ALPHA004', district: 'DST-ONE', pin: '444444', school: 'SCH-DST-ONE' }] });
    const rules = b.ctx.Config.get('INTEGRITY_RULES');
    Object.assign(rules, { sameWrongMin: 2, sameWrongShare: 0.5, sameTimeMin: 2, sameTimeShare: 0.5 });
    const now = () => Date.now() + b.inspect.clock.offsetMs;
    const walk = (who, answers, extra) => {
      const t0 = now();
      const ev = [{ t: 'START', ts: t0 }];
      let t = t0;
      Object.keys(answers).forEach(no => {
        ev.push({ t: 'Q_ENTER', q: Number(no), ts: t });
        ev.push({ t: 'ANSWER', q: Number(no), v: answers[no], ts: t + 30000 });
        ev.push({ t: 'Q_LEAVE', q: Number(no), d: 40000, ts: t + 40000 });
        t += 40000;
      });
      (extra || []).forEach(e => ev.push(Object.assign({}, e, { ts: t0 + e.at })));
      const map = {};
      Object.keys(answers).forEach(no => { map[no] = { v: answers[no] }; });
      expect(save(b, who, 1, map, { events: ev }).ok).toBe(true);
      return b.ctx.api('exam.submit', { examId: b.exam.examId, attemptId: who.start.data.attemptId, sessionKey: who.start.data.sessionKey, seq: 2, answers: {} }, who.token).data;
    };
    const hides = [];
    for (let i = 0; i < 6; i++) { hides.push({ t: 'HIDDEN', at: 1000 + i * 2000 }); hides.push({ t: 'VISIBLE', d: 1000, at: 2000 + i * 2000 }); }
    const s2 = begin(b, 'ALPHA002', '222222');
    const s4 = begin(b, 'ALPHA004', '444444');
    const s1 = begin(b, 'ALPHA001', '123450');
    walk(s2, { 1: 'B', 2: 'C', 3: '56' }, hides);        // keys: A, B, 56 → two wrong
    walk(s4, { 1: 'B', 2: 'C', 3: '56' });               // same school, same wrong answers, same moments
    walk(s1, { 1: 'A', 2: 'B', 3: '56' });
    return { b, s1, s2, s4 };
  }

  test('processing creates timings, metrics and one summary per submitted attempt, then compares students of the same school', () => {
    const { b, s2, s4 } = run();
    const { ctx, admin } = b;
    const r = ctx.api('activity.process', { stageId: b.sitting.stageId }, admin);
    expect(r.data).toEqual({ processed: 3, remaining: 0, pairFlags: 4 });
    const ex = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    expect(ex.table('ACTIVITY_SUMMARY').find()).toHaveLength(3);
    expect(ex.table('QUESTION_ATTEMPT_METRICS').find()).toHaveLength(9);
    expect(ex.table('QUESTION_TIMING_LOGS').find({ attempt_id: s2.start.data.attemptId })).toHaveLength(3);
    const flags = ex.table('INTEGRITY_FLAGS').find();
    const codes = a => flags.filter(f => f.attempt_id === a).map(f => f.indicator_code).sort();
    expect(codes(s2.start.data.attemptId)).toEqual(['ANSWERED_TOGETHER', 'PAGE_HIDDEN_OFTEN', 'SAME_WRONG_ANSWERS']);
    expect(codes(s4.start.data.attemptId)).toEqual(['ANSWERED_TOGETHER', 'SAME_WRONG_ANSWERS']);
    // running again adds nothing
    expect(ctx.api('activity.process', { stageId: b.sitting.stageId }, admin).data).toEqual({ processed: 0, remaining: 0, pairFlags: 0 });
    expect(ex.table('INTEGRITY_FLAGS').find()).toHaveLength(flags.length);
  });

  test('the integrity dashboard lists flagged students, most serious first, and the report shows everything about one attempt', () => {
    const { b, s1, s2 } = run();
    const { ctx, admin } = b;
    ctx.api('activity.process', { stageId: b.sitting.stageId }, admin);
    const dash = ctx.api('integrity.dashboard', { stageId: b.sitting.stageId }, admin).data;
    expect(dash.submitted).toBe(3);
    expect(dash.processed).toBe(3);
    expect(dash.rows.map(r => r.registrationNumber)).toEqual(['ALPHA002', 'ALPHA004']);
    expect(dash.rows[0].severity).toBe('HIGH');
    expect(dash.rows[0].review).toBe('NOT_REVIEWED');

    const rep = ctx.api('activity.report', { examId: b.exam.examId, attemptId: s2.start.data.attemptId }, admin).data;
    expect(rep.student.registrationNumber).toBe('ALPHA002');
    expect(rep.attempt.state).toBe('SUBMITTED');
    expect(rep.summary.hiddenCount).toBe(6);              // 6 s hidden during question 1, left out of its screen time
    expect(rep.questions.map(q => [q.no, q.final, q.key, q.correct, q.screenMs])).toEqual([[1, 'B', 'A', false, 34000], [2, 'C', 'B', false, 40000], [3, '56', '56', true, 40000]]);
    expect(rep.timeline[0].type).toBe('START');
    expect(rep.flags.map(f => f.code).sort()).toEqual(['ANSWERED_TOGETHER', 'PAGE_HIDDEN_OFTEN', 'SAME_WRONG_ANSWERS']);
    // a report also works before processing (computed from the raw events)
    const before = ctx.api('activity.report', { examId: b.exam.examId, attemptId: s1.start.data.attemptId }, admin).data;
    expect(before.questions.every(q => q.correct)).toBe(true);
  });

  test('committee entries keep their history; only deciders record a decision; documents can be attached', () => {
    const { b, s2 } = run();
    const { ctx, admin } = b;
    const ev = ctx.api('users.create', { name: 'Committee Member', email: 'member@example.invalid', assignment: { role_code: 'EVALUATOR', exam_id: b.exam.examId } }, admin);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(ev.data.activation.link)[1], password: 'member-passphrase' });
    const member = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'member@example.invalid', password: 'member-passphrase' }).data.token;
    const id = { examId: b.exam.examId, attemptId: s2.start.data.attemptId };
    expect(ctx.api('activity.exams', {}, member).data.map(x => x.exam.examId)).toEqual([b.exam.examId]);
    expect(ctx.api('integrity.review', Object.assign({ observation: 'Left the page often.', decision: 'CLEARED' }, id), member).error.code).toBe('PERMISSION_DENIED');
    const pdf = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
    const one = ctx.api('integrity.review', Object.assign({ observation: 'Left the page often; same wrong answers as a classmate.', recommendation: 'FURTHER_VERIFICATION',
      document: { fileName: 'statement.pdf', base64: pdf } }, id), member);
    expect(one.ok).toBe(true);
    expect(ctx.api('integrity.review', Object.assign({ observation: 'Explains it?', document: { fileName: 'x.exe', base64: Buffer.from('MZ....').toString('base64') } }, id), member).error.message)
      .toMatch(/PDF, PNG or JPEG/);
    const two = ctx.api('integrity.review', Object.assign({ observation: 'Spoke with the invigilator; the student was moved seats.', decision: 'CLEARED' }, id), admin);
    expect(two.data.reviews.map(r => [r.recommendation, r.decision])).toEqual([['FURTHER_VERIFICATION', ''], ['', 'CLEARED']]);
    const doc = ctx.api('integrity.document', Object.assign({ fileId: two.data.reviews[0].documents[0] }, id), admin);
    expect(doc.data.mimeType).toBe('application/pdf');
    ctx.api('activity.process', { stageId: b.sitting.stageId }, admin);
    expect(ctx.api('integrity.dashboard', { stageId: b.sitting.stageId }, admin).data.rows[0].review).toBe('CLEARED');
  });

  test('time analysis compares expected and actual time and its suggestions can be copied into the question bank', () => {
    const { b } = run();
    const { ctx, admin } = b;
    ctx.api('activity.process', { stageId: b.sitting.stageId }, admin);
    const t = ctx.api('time.analysis', { stageId: b.sitting.stageId }, admin).data;
    expect(t.questions.map(q => [q.no, q.expectedSec, q.medianSec, q.correct, q.ratio])).toEqual([[1, 60, 40, 1, 0.67], [2, 60, 40, 1, 0.67], [3, 60, 40, 3, 0.67]]);
    expect(t.questions[2].suggestedSec).toBe(null);                 // fewer than 5 correct students
    expect(ctx.api('time.apply', { items: [{ questionId: t.questions[2].questionId, seconds: 45 }] }, admin).data.updated).toBe(1);
    expect(ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('QUESTION_BANK').get(t.questions[2].questionId).expected_time_sec).toBe(45);
  });

  test('a district administrator sees only their district; another organisation sees nothing', () => {
    const b = setup({ ready: true, open: true });
    const { ctx, district, betaAdmin } = b;
    const s3 = begin(b, 'ALPHA003', '333333');                      // DST-TWO
    save(b, s3, 1, { 1: { v: 'A' } });
    ctx.api('exam.submit', { examId: b.exam.examId, attemptId: s3.start.data.attemptId, sessionKey: s3.start.data.sessionKey, seq: 2, answers: {} }, s3.token);
    expect(ctx.api('activity.report', { examId: b.exam.examId, attemptId: s3.start.data.attemptId }, district).error.code).toBe('SCOPE_DENIED');
    expect(ctx.api('activity.report', { examId: b.exam.examId, attemptId: s3.start.data.attemptId }, betaAdmin).ok).toBe(false);
    expect(ctx.api('activity.process', { stageId: b.sitting.stageId }, district).data.processed).toBe(0);
  });
});

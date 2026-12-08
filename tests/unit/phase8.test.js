const { loadApp } = require('../harness');
const { setup, begin, save, MIN } = require('../exam-helpers');

describe('Ranking rules', () => {
  const { ctx } = loadApp();
  const items = [
    { id: 'a', score: 10, incorrect: 2, submittedMs: 5 },
    { id: 'b', score: 12, incorrect: 0, submittedMs: 9 },
    { id: 'c', score: 10, incorrect: 1, submittedMs: 7 },
    { id: 'd', score: 10, incorrect: 1, submittedMs: 7 },
    { id: 'e', score: 8, incorrect: 0, submittedMs: 1 }
  ];
  test('standard competition ranking: equal students share a rank and the next rank is skipped', () => {
    const r = ctx.Ranking.rankGroup(items, []);
    expect(['b', 'a', 'c', 'd', 'e'].map(k => r[k].rank)).toEqual([1, 2, 2, 2, 5]);
    expect(r.a.trace).toBe('shared rank: equal on every rule');
    expect(r.b.trace).toBe('');
  });
  test('tie-break rules apply in order, and the rule that separated a tie is recorded', () => {
    const r = ctx.Ranking.rankGroup(items, ['FEWER_INCORRECT', 'EARLIER_SUBMISSION']);
    expect(['b', 'c', 'd', 'a', 'e'].map(k => r[k].rank)).toEqual([1, 2, 2, 4, 5]);
    expect(r.a.trace).toBe('equal score; separated by fewer wrong answers');
    expect(r.c.trace).toBe('shared rank: equal on every rule');
  });
});

describe('Results, withheld results and the shortlist', () => {
  function run() {
    const b = setup({ ready: true, open: true, extraStudents: [{ regNo: 'ALPHA004', district: 'DST-ONE', pin: '444444', school: 'SCH-DST-ONE' }] });
    const { ctx, admin } = b;
    const write = (regNo, pin, answers) => {
      const who = begin(b, regNo, pin);
      const map = {};
      Object.keys(answers).forEach(k => { map[k] = { v: answers[k] }; });
      save(b, who, 1, map);
      ctx.api('exam.submit', { examId: b.exam.examId, attemptId: who.start.data.attemptId, sessionKey: who.start.data.sessionKey, seq: 2, answers: {} }, who.token);
      b.inspect.clock.offsetMs += MIN;
      return who;
    };
    // keys: A, B, 56; 2 marks each, 1 negative mark
    b.s1 = write('ALPHA001', '123450', { 1: 'A', 2: 'B', 3: '56' });   // 6
    b.s2 = write('ALPHA002', '222222', { 1: 'A', 2: 'B' });            // 4
    b.s4 = write('ALPHA004', '444444', { 1: 'A', 2: 'B' });            // 4
    b.s3 = write('ALPHA003', '333333', { 1: 'A', 2: 'C', 3: '56' });   // 3
    b.close = () => ctx.api('control.change', { stageId: b.sitting.stageId, session: 'CLOSED', reason: 'Sitting over' }, admin);
    b.compute = (extra) => {
      let r;
      do { r = ctx.api('results.compute', Object.assign({ examId: b.exam.examId }, extra || {}), admin); extra = {}; } while (r.ok && r.data.remaining);
      return r;
    };
    b.merit = (level, token) => ctx.api('results.merit', { examId: b.exam.examId, class: '8', level: level || 'ORG' }, token || admin).data;
    return b;
  }

  test('results are computed only after every sitting closes, then ranked at every level', () => {
    const b = run();
    const { ctx, admin } = b;
    expect(ctx.api('results.compute', { examId: b.exam.examId }, admin).error.message).toMatch(/Close every sitting/);
    b.close();
    const r = b.compute();
    expect(r.data.run.state).toBe('DRAFT');
    expect(r.data.run.provisional).toBe(false);
    expect(r.data.run.computed).toBe(4);
    const m = b.merit();
    expect(m.rows.map(x => [x.registrationNumber, x.score, x.rank])).toEqual([['ALPHA001', 6, 1], ['ALPHA002', 4, 2], ['ALPHA004', 4, 2], ['ALPHA003', 3, 4]]);
    expect(m.rows[3]).toEqual(expect.objectContaining({ correct: 2, incorrect: 1, unanswered: 0, percentage: 50 }));
    expect(b.merit('DISTRICT').rows.filter(x => x.district === 'DST-TWO')[0].rank).toBe(1);
    expect(b.merit('SCHOOL').rows.find(x => x.registrationNumber === 'ALPHA001').rank).toBe(1);
    // a new run with a tie-break: the earlier submission is ahead
    const again = b.compute({ restart: true, tieBreakers: ['FEWER_INCORRECT', 'EARLIER_SUBMISSION'] });
    expect(again.data.run.state).toBe('DRAFT');
    expect(b.merit().rows.map(x => [x.registrationNumber, x.rank, x.trace])).toEqual([['ALPHA001', 1, ''],
      ['ALPHA002', 2, 'equal score; separated by earlier submission'], ['ALPHA004', 3, 'equal score; separated by earlier submission'], ['ALPHA003', 4, '']]);
    expect(ctx.api('results.runs', { examId: b.exam.examId }, admin).data.map(x => x.state)).toEqual(['DRAFT', 'SUPERSEDED']);
    expect(ctx.api('results.compute', { examId: b.exam.examId, tieBreakers: ['MOST_LIKES'], restart: true }, admin).error.message).toMatch(/Unknown tie-break/);
  });

  test('students see nothing until the approved run is published; then marks, ranks and the response sheet', () => {
    const b = run();
    const { ctx, admin } = b;
    b.close();
    const runId = b.compute().data.run.runId;
    expect(ctx.api('exam.myTests', {}, b.s1.token).ok).toBe(true);
    const t1 = b.studentToken('ALPHA001', '123450');
    expect(ctx.api('results.mine', {}, t1).data).toEqual([]);
    expect(ctx.api('results.publish', { examId: b.exam.examId, runId }, admin).error.message).toMatch(/Approve/);
    expect(ctx.api('results.approve', { examId: b.exam.examId, runId }, b.district).error.code).toBe('SCOPE_DENIED');
    ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
    ctx.api('results.publish', { examId: b.exam.examId, runId, releaseSheets: true }, admin);
    const mine = ctx.api('results.mine', {}, t1).data[0];
    expect(mine).toEqual(expect.objectContaining({ status: 'PUBLISHED', score: 6, maxScore: 6, percentage: 100, sheetReleased: true }));
    expect(mine.ranks).toEqual({ ORG: 1, DISTRICT: 1, MANDAL: undefined, SCHOOL: 1 });
    const sheet = ctx.api('results.sheet', { examId: b.exam.examId }, t1).data;
    expect(sheet.questions.map(q => [q.yours, q.key, q.correct])).toEqual([['A', 'A', true], ['B', 'B', true], ['56', '56', true]]);
    expect(sheet.questions[0].explanationHtml).toBe('Because.');
  });

  test('a district administrator withholds a result in one step; the student sees only a notice and may explain; the organisation administrator decides', () => {
    const b = run();
    const { ctx, admin, district } = b;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
    ctx.api('results.publish', { examId: b.exam.examId, runId, releaseSheets: true }, admin);
    const reason = { reasonCategory: 'IDENTICAL_ANSWERS', remarks: 'Same answers as a classmate; seats were adjacent.' };
    expect(ctx.api('holds.withhold', Object.assign({ examId: b.exam.examId, attemptId: b.s3.start.data.attemptId }, reason), district).error.code).toBe('SCOPE_DENIED');
    const h = ctx.api('holds.withhold', Object.assign({ examId: b.exam.examId, attemptId: b.s4.start.data.attemptId }, reason), district);
    expect(h.data.state).toBe('WITHHELD');
    expect(h.data.approvedBy).toBe(h.data.proposedBy);
    expect(ctx.api('holds.withhold', Object.assign({ examId: b.exam.examId, attemptId: b.s4.start.data.attemptId }, reason), admin).error.message).toMatch(/already withheld/);

    const t4 = b.studentToken('ALPHA004', '444444');
    const mine = ctx.api('results.mine', {}, t4).data[0];
    expect(mine.status).toBe('WITHHELD');
    expect(mine.score).toBeUndefined();
    expect(mine.canExplain).toBe(true);
    expect(ctx.api('results.sheet', { examId: b.exam.examId }, t4).error.code).toBe('WITHHELD');
    expect(ctx.api('results.explain', { examId: b.exam.examId, text: 'I sat near my friend but wrote my own answers.' }, t4).ok).toBe(true);
    const notice = ctx.api('holds.notice', { examId: b.exam.examId, holdId: h.data.holdId }, district).data.text;
    expect(notice).toMatch(/withheld while it is verified/);
    expect(notice).not.toMatch(/classmate|adjacent/);
    expect(b.merit().rows.find(x => x.registrationNumber === 'ALPHA004')).toEqual(expect.objectContaining({ status: 'WITHHELD', rank: null, score: null }));

    // a run computed now is provisional and leaves the student out
    const r2 = b.compute({ restart: true });
    expect(r2.data.run.provisional).toBe(true);
    expect(b.merit().rows.map(x => [x.registrationNumber, x.rank])).toEqual([['ALPHA001', 1], ['ALPHA002', 2], ['ALPHA003', 3], ['ALPHA004', null]]);

    expect(ctx.api('holds.decide', { examId: b.exam.examId, holdId: h.data.holdId, decision: 'CLEARED', remarks: 'Explanation accepted.' }, district).error.code).toBe('PERMISSION_DENIED');
    const d = ctx.api('holds.decide', { examId: b.exam.examId, holdId: h.data.holdId, decision: 'CLEARED', remarks: 'Explanation accepted.' }, admin).data;
    expect(d.state).toBe('CLEARED');
    expect(ctx.api('results.runs', { examId: b.exam.examId }, admin).data[0].notes).toMatch(/compute results again/);
    const r3 = b.compute({ restart: true });
    expect(r3.data.run.provisional).toBe(false);
    expect(b.merit().rows.find(x => x.registrationNumber === 'ALPHA004').rank).toBe(2);
  });

  test('a committee member proposes; an administrator approves or rejects; a cancelled result can be reopened', () => {
    const b = run();
    const { ctx, admin } = b;
    b.close();
    const ev = ctx.api('users.create', { name: 'Committee', email: 'c@example.invalid', assignment: { role_code: 'EVALUATOR', exam_id: b.exam.examId } }, admin);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(ev.data.activation.link)[1], password: 'committee-pass' });
    const member = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'c@example.invalid', password: 'committee-pass' }).data.token;
    const reason = { examId: b.exam.examId, reasonCategory: 'OUTSIDE_HELP', remarks: 'Invigilator saw a phone on the desk.' };
    expect(ctx.api('holds.withhold', Object.assign({ attemptId: b.s2.start.data.attemptId }, reason), member).error.code).toBe('PERMISSION_DENIED');
    const p = ctx.api('holds.propose', Object.assign({ attemptId: b.s2.start.data.attemptId }, reason), member).data;
    expect(p.state).toBe('PROPOSED');
    expect(ctx.api('holds.reject', { examId: b.exam.examId, holdId: p.holdId, remarks: 'Phone belonged to the invigilator.' }, admin).data.state).toBe('REJECTED');
    const p2 = ctx.api('holds.propose', Object.assign({ attemptId: b.s2.start.data.attemptId }, reason), member).data;
    expect(ctx.api('holds.approve', { examId: b.exam.examId, holdId: p2.holdId }, admin).data.state).toBe('WITHHELD');
    expect(ctx.api('holds.decide', { examId: b.exam.examId, holdId: p2.holdId, decision: 'CANCELLED', remarks: 'Confirmed by the committee.' }, admin).data.state).toBe('CANCELLED');
    expect(ctx.api('results.mine', {}, b.studentToken('ALPHA002', '222222')).data).toEqual([]);   // not published yet
    expect(ctx.api('holds.decide', { examId: b.exam.examId, holdId: p2.holdId, decision: 'REOPEN', remarks: 'New evidence received.' }, admin).data.state).toBe('WITHHELD');
    expect(ctx.api('holds.list', { examId: b.exam.examId }, admin).data.map(x => x.state)).toEqual(['WITHHELD', 'REJECTED']);
  });

  test('the shortlist takes the top students per district from the approved run and registers them for the next stage', () => {
    const b = run();
    const { ctx, admin } = b;
    b.close();
    const runId = b.compute().data.run.runId;
    expect(ctx.api('shortlist.compute', { examId: b.exam.examId, rule: { topPerDistrict: 1 } }, admin).error.message).toMatch(/Approve/);
    ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
    const s = ctx.api('shortlist.compute', { examId: b.exam.examId, rule: { topPerDistrict: 1 } }, admin).data;
    expect(s.rows.map(x => [x.registrationNumber, x.state])).toEqual([['ALPHA001', 'PROPOSED'], ['ALPHA003', 'PROPOSED']]);
    const s2 = ctx.api('shortlist.compute', { examId: b.exam.examId, rule: { topOverall: 1, minPercentage: 90, combine: 'ALL' } }, admin).data;
    expect(s2.rows.map(x => x.registrationNumber)).toEqual(['ALPHA001']);
    const next = ctx.api('exams.create', { exam: { exam_kind: 'TALENT', academic_year: '2031-32', classes: ['8'] } }, admin).data;
    const nextSitting = ctx.api('sittings.create', { examId: next.examId, sitting: { title: 'State level', duration_min: 90 } }, admin).data;
    const ok = ctx.api('shortlist.approve', { examId: b.exam.examId, targetStageId: nextSitting.stageId }, admin).data;
    expect(ok).toEqual({ approved: 1, registered: 1 });
    expect(ctx.api('sittings.summary', { stageId: nextSitting.stageId }, admin).data.registered).toBe(1);
    // later qualifiers are added as additional candidates; approved ones stay
    const s3 = ctx.api('shortlist.compute', { examId: b.exam.examId, rule: { topOverall: 2 } }, admin).data;
    expect(s3.rows.map(x => [x.registrationNumber, x.state, x.additional])).toEqual([['ALPHA001', 'APPROVED', false], ['ALPHA002', 'PROPOSED', true], ['ALPHA004', 'PROPOSED', true]]);
  });

  test('an unconfirmed key stops computation; other organisations see nothing', () => {
    const b = run();
    const { ctx, admin, betaAdmin } = b;
    b.close();
    const db = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
    db.table('ANSWER_KEYS').update(b.q[0], { confirmed_by: '' }, 'test');
    ctx.Db.reset();
    expect(ctx.api('results.compute', { examId: b.exam.examId }, admin).error.code).toBe('KEY_NOT_CONFIRMED');
    expect(ctx.api('results.merit', { examId: b.exam.examId }, betaAdmin).ok).toBe(false);
  });
});

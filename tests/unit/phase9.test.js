const { writtenExam } = require('../exam-helpers');

/** Written results published and all four students shortlisted for the interview. */
function interviewReady() {
  const b = writtenExam();
  const { ctx, admin } = b;
  b.close();
  const runId = b.compute().data.run.runId;
  ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
  ctx.api('results.publish', { examId: b.exam.examId, runId, releaseSheets: true }, admin);
  ctx.api('shortlist.compute', { examId: b.exam.examId, rule: { topOverall: 10 } }, admin);
  ctx.api('shortlist.approve', { examId: b.exam.examId }, admin);
  const member = (name, email) => {
    const u = ctx.api('users.create', { name, email, assignment: { role_code: 'EVALUATOR', exam_id: b.exam.examId } }, admin);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(u.data.activation.link)[1], password: email + '-pass' });
    return { token: ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email, password: email + '-pass' }).data.token };
  };
  b.m1 = member('Member One', 'one@example.invalid');
  b.m2 = member('Member Two', 'two@example.invalid');
  b.m3 = member('Member Three', 'three@example.invalid');
  b.exam_ = b.exam.examId;
  return b;
}

describe('Interviews', () => {
  test('setup, panels, allocation into consecutive slots, and independent marking by panel members only', () => {
    const b = interviewReady();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    expect(ctx.api('interviews.setup', { examId: E, criteria: [{ name: 'Concepts', max: 10 }, { name: 'Communication', max: 10 }], writtenWeight: 70, interviewWeight: 20 }, admin).error.message)
      .toMatch(/add up to 100/);
    expect(ctx.api('interviews.setup', { examId: E, criteria: [{ name: 'Concepts', max: 10 }, { name: 'Communication', max: 10 }], writtenWeight: 70, interviewWeight: 30 }, admin).ok).toBe(true);
    const ov = ctx.api('interviews.overview', { examId: E }, admin).data;
    expect(ov.members.map(m => m.name)).toEqual(expect.arrayContaining(['Member One', 'Member Two', 'Member Three', 'Second Admin']));
    expect(ov.members.map(m => m.email)).not.toContain(b.orgs.ALPHA.districtAdmin.email);   // not an organisation admin or committee member
    const ids = name => ov.members.find(m => m.name === name).userId;
    const districtAdminId = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('USERS').findOne({ email: b.orgs.ALPHA.districtAdmin.email }).user_id;
    expect(ctx.api('interviews.panel', { examId: E, name: 'Panel A', memberUserIds: [districtAdminId] }, admin).error.message).toMatch(/committee member of this examination/);
    ctx.api('interviews.panel', { examId: E, name: 'Panel A', venue: 'Room 1', memberUserIds: [ids('Member One'), ids('Member Two')] }, admin);
    ctx.api('interviews.panel', { examId: E, name: 'Panel B', venue: 'Room 2', memberUserIds: [ids('Member Three')] }, admin);
    const al = ctx.api('interviews.allocate', { examId: E, start: '2031-01-10T04:30:00Z', minutesEach: 15 }, admin).data;
    expect(al.allocated).toBe(4);
    const [pa, pb] = al.overview.panels;
    expect(pa.schedule.map(s => [s.registrationNumber, s.start])).toEqual([['ALPHA001', '2031-01-10T04:30:00.000Z'], ['ALPHA004', '2031-01-10T04:45:00.000Z']]);
    expect(pb.schedule.map(s => s.registrationNumber)).toEqual(['ALPHA002', 'ALPHA003']);
    expect(ctx.api('interviews.allocate', { examId: E, start: '2031-01-10T04:30:00Z', minutesEach: 15 }, admin).data.allocated).toBe(0);

    const sA1 = pa.schedule[0].scheduleId;
    const mark = (who, id, c1, c2, rec) => ctx.api('interviews.evaluate', { examId: E, scheduleId: id, scores: { Concepts: c1, Communication: c2 }, recommendation: rec || 'RECOMMEND' }, who.token);
    expect(mark(b.m3, sA1, 5, 5).error.code).toBe('SCOPE_DENIED');
    expect(mark(b.m1, sA1, 11, 5).error.message).toMatch(/Concepts: enter marks from 0 to 10/);
    expect(mark(b.m1, sA1, 8, 6).ok).toBe(true);
    expect(mark(b.m2, sA1, 6, 6).ok).toBe(true);
    const mine1 = ctx.api('interviews.mine', { examId: E }, b.m1.token).data;
    expect(mine1.panels).toHaveLength(1);
    expect(mine1.panels[0].candidates[0].mine.total).toBe(14);
    expect(JSON.stringify(mine1)).not.toMatch(/"total":12/);           // the other member's marks are not shown
    expect(mark(b.m1, sA1, 9, 6).data.total).toBe(15);                // corrected
  });

  test('the combined result weighs written and interview marks; absentees and withheld results are not ranked; awards follow the ranks', () => {
    const b = interviewReady();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    ctx.api('interviews.setup', { examId: E, criteria: [{ name: 'Concepts', max: 10 }, { name: 'Communication', max: 10 }], writtenWeight: 70, interviewWeight: 30 }, admin);
    const ov = ctx.api('interviews.overview', { examId: E }, admin).data;
    const id = name => ov.members.find(m => m.name === name).userId;
    ctx.api('interviews.panel', { examId: E, name: 'Panel A', memberUserIds: [id('Member One'), id('Member Two')] }, admin);
    const sched = ctx.api('interviews.allocate', { examId: E, start: '2031-01-10T04:30:00Z', minutesEach: 10 }, admin).data.overview.panels[0].schedule;
    const by = reg => sched.find(s => s.registrationNumber === reg).scheduleId;
    const mark = (who, reg, c1, c2) => ctx.api('interviews.evaluate', { examId: E, scheduleId: by(reg), scores: { Concepts: c1, Communication: c2 } }, who.token);
    // written %: ALPHA001 100, ALPHA002 66.67, ALPHA004 66.67, ALPHA003 50
    mark(b.m1, 'ALPHA001', 5, 5); mark(b.m2, 'ALPHA001', 5, 5);          // interview 50%
    mark(b.m1, 'ALPHA002', 10, 10); mark(b.m2, 'ALPHA002', 10, 10);      // 100%
    mark(b.m1, 'ALPHA004', 10, 10);                                       // one mark still missing
    ctx.api('interviews.attendance', { examId: E, scheduleId: by('ALPHA003'), state: 'ABSENT' }, admin);
    let con = ctx.api('interviews.consolidated', { examId: E }, admin).data;
    expect(con.missing).toBe(1);
    expect(ctx.api('selection.propose', { examId: E, source: 'INTERVIEW', awards: [{ category: 'FIRST', from: 1, to: 1 }] }, admin).error.message).toMatch(/miss marks/);
    mark(b.m2, 'ALPHA004', 8, 8);                                         // 90% average
    con = ctx.api('interviews.consolidated', { examId: E }, admin).data;
    expect(con.missing).toBe(0);
    expect(con.rows.map(r => [r.registrationNumber, r.combined, r.rank])).toEqual([['ALPHA001', 85, 1], ['ALPHA002', 76.67, 2], ['ALPHA004', 73.67, 3], ['ALPHA003', null, undefined]]);
    expect(ctx.api('interviews.evaluate', { examId: E, scheduleId: by('ALPHA003'), scores: { Concepts: 1, Communication: 1 } }, b.m1.token).error.message).toMatch(/absent/);

    ctx.api('holds.withhold', { examId: E, attemptId: b.s2.start.data.attemptId, reasonCategory: 'OTHER', remarks: 'Documents are being checked again.' }, admin);
    const sel = ctx.api('selection.propose', { examId: E, source: 'INTERVIEW', awards: [{ category: 'FIRST', from: 1, to: 1 }, { category: 'SECOND', from: 2, to: 2 }, { category: 'MERIT', from: 3, to: 5 }] }, admin).data;
    expect(sel.map(s => [s.registrationNumber, s.award, s.rank, s.state])).toEqual([['ALPHA001', 'FIRST', 1, 'PROPOSED'], ['ALPHA004', 'SECOND', 2, 'PROPOSED']]);
    expect(ctx.api('selection.approve', { examId: E, source: 'INTERVIEW' }, admin).data.approved).toBe(2);
    expect(ctx.api('interviews.evaluate', { examId: E, scheduleId: by('ALPHA001'), scores: { Concepts: 9, Communication: 9 } }, b.m1.token).error.message).toMatch(/approved/);
    const mine = ctx.api('results.mine', {}, b.studentToken('ALPHA001', '123450')).data[0];
    expect(mine.awards).toEqual([{ award: 'FIRST', level: 'ORG', rank: 1 }]);
    expect(mine.interview).toEqual(expect.objectContaining({ start: '2031-01-10T04:30:00.000Z', state: 'ATTENDED' }));
  });

  test('without an interview, district winners come straight from the published written results', () => {
    const b = writtenExam();
    const { ctx, admin, district } = b;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
    expect(ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', level: 'DISTRICT', awards: [{ category: 'FIRST', from: 1, to: 1 }] }, admin).error.message).toMatch(/Publish/);
    ctx.api('results.publish', { examId: b.exam.examId, runId }, admin);
    const sel = ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', level: 'DISTRICT', awards: [{ category: 'FIRST', from: 1, to: 1 }, { category: 'SECOND', from: 2, to: 2 }] }, admin).data;
    expect(sel.map(s => [s.registrationNumber, s.scope, s.award])).toEqual([['ALPHA001', 'DST-ONE', 'FIRST'], ['ALPHA002', 'DST-ONE', 'SECOND'], ['ALPHA004', 'DST-ONE', 'SECOND'], ['ALPHA003', 'DST-TWO', 'FIRST']]);
    expect(ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', awards: [{ category: 'GOLD', from: 1, to: 1 }] }, admin).error.message).toMatch(/Unknown award/);
    expect(ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', awards: [{ category: 'FIRST', from: 1, to: 2 }, { category: 'SECOND', from: 2, to: 3 }] }, admin).error.message).toMatch(/overlap/);
    expect(ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', level: 'DISTRICT', awards: [{ category: 'FIRST', from: 1, to: 1 }] }, district).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('selection.list', { examId: b.exam.examId }, district).data.map(s => s.registrationNumber)).toEqual(['ALPHA001', 'ALPHA002', 'ALPHA004']);
  });

  test('an upgrade adds permissions introduced by a newer version, once', () => {
    const b = writtenExam();
    const p = b.ctx.Db.platform().table('PERMISSIONS');
    const before = p.count();
    expect(b.ctx.syncPermissions_()).toBe(0);
    b.ctx.SEED.permissions.push({ role_code: 'EVALUATOR', permission_code: 'NEW.FEATURE', allowed: true });   // as a newer version would
    expect(b.ctx.syncPermissions_()).toBe(1);
    expect(b.ctx.syncPermissions_()).toBe(0);
    expect(b.ctx.Db.platform().table('PERMISSIONS').count()).toBe(before + 1);
  });
});

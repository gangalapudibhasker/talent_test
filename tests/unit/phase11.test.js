const { writtenExam } = require('../exam-helpers');

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]).toString('base64');

/** Four participation certificates issued; the random QR tokens are captured so the tests can "scan" them. */
function issued() {
  const b = writtenExam();
  const { ctx, admin } = b;
  b.close();
  const runId = b.compute().data.run.runId;
  ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
  ctx.api('results.publish', { examId: b.exam.examId, runId }, admin);
  ctx.api('certs.templateCreate', { type: 'PARTICIPANT' }, admin);
  ctx.api('certs.signatorySave', { name: 'President Person', designation: 'President', levels: ['ORG', 'DISTRICT'], image: { base64: PNG } }, admin);
  b.tokens = [];
  const real = ctx.Utils.randomToken;
  ctx.Utils.randomToken = () => { const t = real(); b.tokens.push(t.substring(0, 32)); return t; };
  const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;
  ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin);
  let r;
  do { r = ctx.api('certs.generate', { examId: b.exam.examId, batchId: batch.batchId }, admin); } while (r.data.remaining);
  b.certs = ctx.api('certs.list', { examId: b.exam.examId }, admin).data.rows;
  b.cert = reg => b.certs.find(c => c.registrationNumber === reg);
  b.page = (params) => ctx.doGet({ parameter: Object.assign({ page: 'verify' }, params) }).getContent();
  b.tokenOf = (reg) => {
    const row = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('CERTIFICATE_REGISTRY').get(b.cert(reg).certificateId);
    return b.tokens.find(t => ctx.Utils.sha256Hex(t) === row.token_hash);
  };
  return b;
}

describe('Public verification page', () => {
  test('scanning the QR code shows the eight public fields and nothing else', () => {
    const b = issued();
    const html = b.page({ t: b.tokenOf('ALPHA001') });
    expect(html).toContain('✓ Valid');
    expect(html).toContain(b.cert('ALPHA001').certificateNo);
    expect(html).toContain('ALPHA Student');
    expect(html).toContain('ALPHA Test Organisation Talent Test 2031–32');
    expect(html).toContain('State level');
    expect(html).toContain('Participation');
    expect(html).not.toMatch(/SCH-1|DST-ONE|ALPHA001|\b6 \/ 6\b|rank/i);           // no school, district, registration number, marks, rank
    const logs = b.ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('CERTIFICATE_VERIFICATION_LOGS').find();
    expect(logs.map(l => l.result)).toEqual(['VALID']);
  });

  test('checking by certificate number works; unknown numbers and malformed tokens find nothing; repeated guessing is limited', () => {
    const b = issued();
    expect(b.page({ no: b.cert('ALPHA002').certificateNo.toLowerCase() })).toContain('ALPHA002 Student');
    expect(b.page({ no: 'ALPHA-ORG-T0001-999999' })).toContain('No certificate matches');
    expect(b.page({ t: 'not-a-token' })).toContain('Scan the QR code on a certificate');
    expect(b.page({})).toContain('type its certificate number below');
    for (let i = 0; i < 30; i++) b.page({ no: 'ALPHA-ORG-T0001-000777' });   // 30 checks an hour are allowed
    expect(b.page({ no: 'ALPHA-ORG-T0001-000777' })).toContain('Too many checks');
  });

  test('text from the database is escaped on the public page', () => {
    const b = issued();
    b.ctx.Db.platform().table('VERIFICATION_INDEX').update(b.ctx.Utils.sha256Hex(b.tokenOf('ALPHA001')), { student_name: '<script>alert(1)</script>' }, 'test');
    const html = b.page({ t: b.tokenOf('ALPHA001') });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('Revoke, reissue and withheld results', () => {
  test('a revoked certificate shows "Revoked" and can no longer be downloaded; only the organisation administrator revokes', () => {
    const b = issued();
    const { ctx, admin, district } = b;
    const c = b.cert('ALPHA002');
    expect(ctx.api('certs.revoke', { certificateId: c.certificateId, reason: 'Issued by mistake' }, district).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('certs.revoke', { certificateId: c.certificateId, reason: 'x' }, admin).error.message).toMatch(/reason/);
    const h = ctx.api('certs.revoke', { certificateId: c.certificateId, reason: 'Issued by mistake' }, admin).data;
    expect(h.certificate.status).toBe('REVOKED');
    expect(h.publicStatus).toBe('Revoked');
    expect(b.page({ t: b.tokenOf('ALPHA002') })).toContain('✗ Revoked');
    expect(b.page({ t: b.tokenOf('ALPHA002') })).not.toContain('Issued by mistake');      // the reason stays private
    expect(ctx.api('certs.download', { certificateId: c.certificateId }, admin).error.code).toBe('NOT_AVAILABLE');
    expect(ctx.api('certs.revoke', { certificateId: c.certificateId, reason: 'Again please' }, admin).error.code).toBe('INVALID_STATE');
  });

  test('a corrected certificate gets a new number; the old one shows "Superseded" and both are linked', () => {
    const b = issued();
    const { ctx, admin } = b;
    const c = b.cert('ALPHA003');
    const oldToken = b.tokenOf('ALPHA003');
    ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('STUDENTS').update(ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('STUDENTS').findOne({ registration_number: 'ALPHA003' }).student_id,
      { name: 'Corrected Name' }, 'test');
    ctx.Db.reset();
    const r = ctx.api('certs.reissue', { certificateId: c.certificateId, reason: 'Spelling of the name corrected' }, admin).data;
    expect(r.newCertificateNo).toBe('ALPHA-ORG-T0001-000005');
    expect(r.history.replaces.map(x => [x.certificateNo, x.status])).toEqual([[c.certificateNo, 'SUPERSEDED']]);
    expect(b.page({ t: oldToken })).toContain('Superseded by a corrected certificate');
    const newToken = b.tokens[b.tokens.length - 1];
    const fresh = b.page({ t: newToken });
    expect(fresh).toContain('✓ Valid');
    expect(fresh).toContain('Corrected Name');
    const pdf = Buffer.from(ctx.api('certs.download', { certificateId: r.newCertificateId }, admin).data.base64, 'base64').toString();
    expect(pdf).toContain('Corrected Name');
    expect(ctx.api('certs.reissue', { certificateId: c.certificateId, reason: 'Second correction' }, admin).error.code).toBe('INVALID_STATE');
  });

  test('withholding a result suspends its certificate ("Under verification"); clearing restores it; cancelling revokes it', () => {
    const b = issued();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    const reason = { reasonCategory: 'OTHER', remarks: 'Identity documents being checked.' };
    const h = ctx.api('holds.withhold', Object.assign({ examId: E, attemptId: b.s4.start.data.attemptId }, reason), admin).data;
    expect(b.page({ t: b.tokenOf('ALPHA004') })).toContain('Under verification');
    const t4 = b.studentToken('ALPHA004', '444444');
    expect(ctx.api('certs.mine', {}, t4).data).toEqual([]);
    ctx.api('holds.decide', { examId: E, holdId: h.holdId, decision: 'CLEARED', remarks: 'Documents verified.' }, admin);
    expect(b.page({ t: b.tokenOf('ALPHA004') })).toContain('✓ Valid');
    expect(ctx.api('certs.mine', {}, t4).data).toHaveLength(1);
    const h2 = ctx.api('holds.withhold', Object.assign({ examId: E, attemptId: b.s1.start.data.attemptId }, reason), admin).data;
    ctx.api('holds.decide', { examId: E, holdId: h2.holdId, decision: 'CANCELLED', remarks: 'Impersonation confirmed.' }, admin);
    expect(b.page({ t: b.tokenOf('ALPHA001') })).toContain('✗ Revoked');
    const hist = ctx.api('certs.history', { certificateId: b.cert('ALPHA001').certificateId }, admin).data;
    expect(hist.certificate.reason).toBe('Result cancelled after review');
  });
});

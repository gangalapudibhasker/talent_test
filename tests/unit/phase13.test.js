const { writtenExam } = require('../exam-helpers');

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]).toString('base64');

/** Published results, issued certificates, a parent's email and one sent result email. */
function finished() {
  const b = writtenExam();
  const { ctx, admin } = b;
  b.close();
  const runId = b.compute().data.run.runId;
  ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
  ctx.api('results.publish', { examId: b.exam.examId, runId }, admin);
  ctx.api('certs.templateCreate', { type: 'PARTICIPANT' }, admin);
  ctx.api('certs.signatorySave', { name: 'President Person', designation: 'President', levels: ['ORG', 'DISTRICT'], image: { base64: PNG } }, admin);
  const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;
  ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin);
  let r;
  do { r = ctx.api('certs.generate', { examId: b.exam.examId, batchId: batch.batchId }, admin); } while (r.data.remaining);
  b.d = () => ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
  b.d().table('STUDENT_CONTACTS').insert({ student_id: b.orgs.ALPHA.student.id, contact_type: 'GUARDIAN', name: 'Parent', email: 'parent1@example.invalid' }, 'test');
  ctx.Db.reset();
  const tpl = ctx.api('comms.templates', {}, admin).data.templates.find(t => t.category === 'RESULT' && t.channel === 'EMAIL' && t.language === 'en');
  const p = ctx.api('comms.prepare', { templateId: tpl.templateId, examId: b.exam.examId }, admin).data;
  ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 1 }, admin);
  ctx.api('comms.send', { batchId: p.batchId }, admin);
  b.report = (report, format, filter, token) => ctx.api('reports.run', { report, format, filter: Object.assign({ examId: b.exam.examId }, filter || {}) }, token || admin);
  b.platform = ctx.api('auth.loginPlatform', b.platformAdmin).data.token;
  return b;
}

describe('Reports, print and export', () => {
  test('each role sees the reports it may run; rows follow the area; all four formats work', () => {
    const b = finished();
    const { ctx, admin, district } = b;
    const ids = ctx.api('reports.catalogue', {}, admin).data.map(r => r.id);
    expect(ids).toEqual(expect.arrayContaining(['students', 'attendance', 'results', 'certificates', 'notifications', 'summary', 'audit']));
    expect(ctx.api('reports.catalogue', {}, district).data.map(r => r.id)).not.toContain('papers');
    const res = b.report('results', 'JSON').data;
    expect(res.columns.slice(0, 4)).toEqual(['Rank', 'District rank', 'Registration no.', 'Name']);
    expect(res.rows.map(r => r[2])).toEqual(['ALPHA001', 'ALPHA002', 'ALPHA004', 'ALPHA003']);
    expect(b.report('results', 'JSON', {}, district).data.rows.map(r => r[2]).sort()).toEqual(['ALPHA001', 'ALPHA002', 'ALPHA004']);   // DST-ONE only
    expect(b.report('results', 'JSON', { ids: [ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('STUDENTS').findOne({ registration_number: 'ALPHA003' }).student_id] }).data.rows).toHaveLength(1);

    const csv = Buffer.from(b.report('certificates', 'CSV').data.base64, 'base64').toString('utf8');
    expect(csv.charCodeAt(0)).toBe(0xFEFF);
    expect(csv.split('\r\n')).toHaveLength(5);
    const x = b.report('attendance', 'XLSX').data;
    expect(x.fileName).toMatch(/\.xlsx$/);
    const listing = Buffer.from(x.base64, 'base64').toString('utf8');
    expect(listing).toContain('[Content_Types].xml');
    expect(listing).toContain('xl/worksheets/sheet1.xml');
    const pdf = b.report('results', 'PDF').data;
    expect(pdf.mimeType).toBe('application/pdf');
    expect(Buffer.from(pdf.base64, 'base64').toString('utf8')).toContain('ALPHA002 Student');
    expect(ctx.api('reports.run', { report: 'audit', format: 'JSON', filter: {} }, admin).data.rows.some(r => r[3] === 'EXPORT')).toBe(true);
  });

  test('the workbook XML is valid and keeps numbers as numbers; contacts only with permission; formulas are neutralised', () => {
    const b = finished();
    const { ctx, admin, district } = b;
    const parts = {};
    const real = ctx.Utilities.zip;
    ctx.Utilities.zip = (blobs, name) => { blobs.forEach(x => { parts[x.getName()] = x.getDataAsString(); }); return real(blobs, name); };
    b.report('results', 'XLSX');
    ctx.Utilities.zip = real;
    const sheet = parts['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Rank</t></is></c>');
    expect(sheet).toMatch(/<c r="H2"><v>6<\/v><\/c>/);                                       // marks as a number
    expect(parts['xl/workbook.xml']).toContain('<sheet name="Report" sheetId="1" r:id="rId1"/>');
    const withContacts = ctx.api('reports.run', { report: 'students', format: 'JSON', filter: {} }, admin).data;
    expect(withContacts.columns).toContain('Email');
    b.d().table('STUDENTS').update(b.orgs.ALPHA.student.id, { name: '=HYPERLINK("x")' }, 'test');
    ctx.Db.reset();
    const csv = Buffer.from(ctx.api('reports.run', { report: 'students', format: 'CSV', filter: {} }, admin).data.base64, 'base64').toString('utf8');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(ctx.api('reports.run', { report: 'papers', format: 'CSV', filter: {} }, district).error.code).toBe('PERMISSION_DENIED');
  });
});

describe('Archive, reset and restore', () => {
  test('archive is verified; reset needs the organisation code and an emailed code from the platform administrator; QR checks keep working; restore is identical', () => {
    const b = finished();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    const cert = ctx.api('certs.list', { examId: E }, admin).data.rows[0];

    const a = ctx.api('archives.create', { examId: E }, admin).data;
    expect(a.verified).toBe(true);
    expect(a.problems).toEqual([]);
    expect(a.rowCounts).toMatchObject({ RESULTS: 4, EXAM_ATTEMPTS: 4, CERTIFICATE_REGISTRY: 4, NOTIFICATION_LOGS: 1, REGISTRATIONS: 4 });
    const files = ctx.api('archives.files', { archiveId: a.archiveId }, admin).data.files;
    expect(files.map(f => f.name)).toEqual(expect.arrayContaining(['All tables (CSV, ZIP)', 'manifest.json']));
    expect(files.filter(f => /^CERTIFICATE /.test(f.name))).toHaveLength(4);
    const zip = Buffer.from(ctx.api('archives.download', { archiveId: a.archiveId, driveId: files[0].driveId }, admin).data.base64, 'base64').toString('utf8');
    expect(zip).toContain('exam/RESULTS.csv');
    expect(zip).toContain('organisation/CERTIFICATE_REGISTRY.csv');
    expect(ctx.api('archives.download', { archiveId: a.archiveId, driveId: b.exam.examId }, admin).error.code).toBe('NOT_FOUND');

    // a change after archiving blocks the reset
    ctx.api('holds.withhold', { examId: E, attemptId: b.s3.start.data.attemptId, reasonCategory: 'OTHER', remarks: 'Checking documents again.' }, admin);
    expect(ctx.api('archives.requestReset', { archiveId: a.archiveId }, admin).error.code).toBe('CHANGED_SINCE_ARCHIVE');
    const a2 = ctx.api('archives.create', { examId: E }, admin).data;
    const before = b.report('results', 'JSON').data.rows;
    const req = ctx.api('archives.requestReset', { archiveId: a2.archiveId }, admin).data;

    const pending = ctx.api('platform.resets.pending', {}, b.platform).data;
    expect(pending).toHaveLength(1);
    expect(ctx.api('platform.resets.approve', { resetId: req.resetId, orgCode: 'ALPHA', code: '000000' }, b.platform).error.code).toBe('CODE_INVALID');
    b.inspect.sentMail.length = 0;
    ctx.api('platform.resets.sendCode', { resetId: req.resetId }, b.platform);
    const code = /code to approve reset \S+ is (\d{6})/.exec(b.inspect.sentMail[0].body)[1];
    expect(ctx.api('platform.resets.approve', { resetId: req.resetId, orgCode: 'BETA', code }, b.platform).error.code).toBe('CONFIRMATION_MISMATCH');
    const done = ctx.api('platform.resets.approve', { resetId: req.resetId, orgCode: 'alpha', code }, b.platform).data;
    expect(done.removed).toMatchObject({ REGISTRATIONS: 4, CERTIFICATE_REGISTRY: 4, NOTIFICATION_LOGS: 1, EXAMINATION_STAGES: 1 });

    // after the reset
    ctx.Db.reset();
    expect(b.d().table('REGISTRATIONS').find({ exam_id: E })).toHaveLength(0);
    expect(b.d().table('STUDENTS').find()).toHaveLength(4);                                // students stay
    expect(ctx.api('exams.list', {}, admin).data.map(e => e.examId)).not.toContain(E);
    expect(b.report('results', 'JSON').error.code).toBe('ARCHIVED');
    expect(ctx.doGet({ parameter: { page: 'verify', no: cert.certificateNo } }).getContent()).toContain('✓ Valid');
    const t1 = b.studentToken('ALPHA001', '123450');
    expect(ctx.api('results.mine', {}, t1).data).toEqual([]);
    expect(ctx.api('archives.list', {}, admin).data.archives[0].reset.state).toBe('DONE');

    // restore in place, then compare everything with the manifest
    const restored = ctx.api('platform.archives.restore', { archiveId: a2.archiveId }, b.platform).data;
    expect(restored.problems).toEqual([]);
    expect(restored.identical).toBe(true);
    ctx.Db.reset();
    expect(b.report('results', 'JSON').data.rows.map(r => r.slice(2, 8))).toEqual(before.map(r => r.slice(2, 8)));
    const pdf = ctx.api('certs.download', { certificateId: cert.certificateId }, admin).data;
    expect(Buffer.from(pdf.base64, 'base64').toString()).toContain('%PDF');
    expect(ctx.api('platform.archives.restore', { archiveId: a2.archiveId }, b.platform).error.code).toBe('INVALID_STATE');
  });

  test('only the right people archive, request and approve; the requester cannot approve; an exam being written cannot be archived', () => {
    const b = finished();
    const { ctx, admin, district } = b;
    expect(ctx.api('archives.create', { examId: b.exam.examId }, district).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('platform.resets.pending', {}, admin).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('archives.list', {}, b.betaAdmin).data.archives).toEqual([]);
    const a = ctx.api('archives.create', { examId: b.exam.examId }, admin).data;
    expect(ctx.api('archives.files', { archiveId: a.archiveId }, b.betaAdmin).error.code).toBe('NOT_FOUND');
    ctx.api('archives.requestReset', { archiveId: a.archiveId }, admin);
    expect(ctx.api('archives.requestReset', { archiveId: a.archiveId }, admin).error.code).toBe('INVALID_STATE');
    const r = ctx.api('platform.resets.pending', {}, b.platform).data[0];
    expect(ctx.api('platform.resets.reject', { resetId: r.resetId, reason: 'Not yet' }, b.platform).data.rejected).toBe(true);
    expect(ctx.api('platform.resets.pending', {}, b.platform).data).toEqual([]);

    const live = require('../exam-helpers').setup({ ready: true, open: true });
    require('../exam-helpers').begin(live, 'ALPHA002', '222222');
    expect(live.ctx.api('archives.create', { examId: live.exam.examId }, live.admin).error.code).toBe('EXAM_LIVE');
  });
});

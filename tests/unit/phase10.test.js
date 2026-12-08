const { writtenExam } = require('../exam-helpers');

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]).toString('base64');

/** Published results, two signatories, the ready-made designs. */
function certReady(options) {
  options = options || {};
  const b = writtenExam();
  const { ctx, admin } = b;
  b.close();
  const runId = b.compute().data.run.runId;
  ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
  ctx.api('results.publish', { examId: b.exam.examId, runId, releaseSheets: true }, admin);
  if (!options.noDesigns) {
    b.participation = ctx.api('certs.templateCreate', { type: 'PARTICIPANT' }, admin).data;
    b.award = ctx.api('certs.templateCreate', { type: 'AWARD' }, admin).data;
  }
  if (!options.noSigners) {
    ctx.api('certs.signatorySave', { name: 'President Person', designation: 'President', levels: ['ORG', 'DISTRICT'], order: 1, image: { base64: PNG } }, admin);
    ctx.api('certs.signatorySave', { name: 'Secretary Person', designation: 'General Secretary', levels: ['ORG'], order: 2, image: { base64: PNG } }, admin);
  }
  b.generateAll = (batchId) => {
    let r;
    do { r = ctx.api('certs.generate', { examId: b.exam.examId, batchId }, admin); } while (r.ok && r.data.remaining);
    return r;
  };
  return b;
}

const pdfText = (base64) => Buffer.from(base64, 'base64').toString('utf8');

describe('Certificate designs and signatories', () => {
  test('the ready-made design is an A4 landscape Slides file with every placeholder and image box', () => {
    const b = certReady({ noSigners: true });
    const rec = b.inspect.files.get(b.participation.fileId);
    expect(rec.kind).toBe('slides');
    expect(rec.pageSize.width.magnitude).toBeGreaterThan(rec.pageSize.height.magnitude);
    const shapes = rec.data.slides[0].elements;
    expect(shapes.map(e => e.title).filter(Boolean).sort()).toEqual(['LOGO', 'QR', 'SIGNATURE_1', 'SIGNATURE_2', 'SIGNATURE_3']);
    const text = shapes.map(e => e.text || '').join(' ');
    ['{{StudentName}}', '{{CertificateNo}}', '{{ExaminationName}}', '{{Signatory2Designation}}'].forEach(p => expect(text).toContain(p));
    expect(b.ctx.CertificateTemplates.inspect(b.participation.fileId).missing).toEqual([]);
  });

  test('a design without the essential placeholders is refused; only the organisation administrator manages designs and signatories', () => {
    const b = certReady({ noSigners: true });
    const { ctx, admin, district } = b;
    const bare = ctx.Slides.Presentations.create({ title: 'Plain' }).presentationId;
    expect(ctx.api('certs.templateRegister', { type: 'AWARD', link: 'https://docs.google.com/presentation/d/' + bare + '/edit' }, admin).error.message)
      .toMatch(/\{\{StudentName\}\}, \{\{CertificateNo\}\}, a QR image box/);
    expect(ctx.api('certs.templateCreate', { type: 'AWARD' }, district).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('certs.signatorySave', { name: 'Someone', levels: ['ORG'], image: { base64: PNG } }, district).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('certs.signatorySave', { name: 'Someone', levels: ['ORG'], image: { base64: Buffer.from('GIF89a').toString('base64') } }, admin).error.message).toMatch(/PNG or JPEG/);
    expect(ctx.api('certs.signatorySave', { name: 'Someone', levels: ['ORG'] }, admin).error.message).toMatch(/Upload the signature/);
  });
});

describe('Preparing, approving and generating certificates', () => {
  test('participation certificates: draft, specimen, approval with numbers, PDFs with QR and signatures, nothing before approval', () => {
    const b = certReady();
    const { ctx, admin } = b;
    const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;
    expect(batch.summary.count).toBe(4);
    expect(batch.counts).toEqual({ DRAFT: 4 });
    expect(batch.signatories).toEqual(['President Person, President', 'Secretary Person, General Secretary']);
    expect(ctx.api('certs.generate', { examId: b.exam.examId, batchId: batch.batchId }, admin).data.generated).toBe(0);   // not approved yet
    const spec = pdfText(ctx.api('certs.preview', { examId: b.exam.examId, batchId: batch.batchId }, admin).data.base64);
    expect(spec).toContain('SPECIMEN');
    expect(spec).not.toMatch(/\{\{/);
    expect(ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).error.message).toMatch(/nobody new/);

    const ok = ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin).data;
    expect(ok.counts).toEqual({ APPROVED: 4 });
    const list = ctx.api('certs.list', { examId: b.exam.examId }, admin).data.rows;
    expect(list.map(r => r.certificateNo).sort()).toEqual(['ALPHA-ORG-T0001-000001', 'ALPHA-ORG-T0001-000002', 'ALPHA-ORG-T0001-000003', 'ALPHA-ORG-T0001-000004']);
    expect(ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin).error.message).toMatch(/already approved/);

    expect(b.generateAll(batch.batchId).data).toEqual({ generated: 4, remaining: 0, errors: 0 });
    const rows = ctx.api('certs.list', { examId: b.exam.examId }, admin).data.rows;
    expect(rows.every(r => r.status === 'ISSUED')).toBe(true);
    const one = rows.find(r => r.registrationNumber === 'ALPHA001');
    const pdf = ctx.api('certs.download', { certificateId: one.certificateId }, admin).data;
    expect(pdf.fileName).toBe(one.certificateNo + '.pdf');
    const t = pdfText(pdf.base64);
    expect(t).toContain('CERTIFICATE OF PARTICIPATION');
    expect(t).toContain('ALPHA Student');
    expect(t).toContain('No. ' + one.certificateNo);
    expect(t).toContain('President Person');
    expect(t).toMatch(/\[image QR image\/gif:\d+\]/);
    expect(t).toMatch(/\[image SIGNATURE_1 image\/png:12\]/);
    expect(t).toMatch(/\[image SIGNATURE_2 image\/png:12\]/);
    expect(t).not.toContain('SIGNATURE_3');                             // only two signatories: the third box is removed
    // the permanent public index holds only the token hash and the eight public fields
    const idx = ctx.Db.platform().table('VERIFICATION_INDEX').find();
    expect(idx).toHaveLength(4);
    expect(Object.keys(idx[0]).filter(k => !/^(created|updated|row_version|status)/.test(k)).sort())
      .toEqual(['archive_id', 'award_category', 'certificate_id', 'certificate_no', 'exam_title', 'issue_status', 'issuing_org_name', 'level', 'org_id', 'student_name', 'token_hash'].sort());
    expect(idx[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    // the working presentation is thrown away after each run
    expect([...b.inspect.files.values()].filter(f => f.kind === 'slides' && /^render-/.test(f.name) && !f.trashed)).toHaveLength(0);
  });

  test('award certificates come from the approved final selection; withheld results get none; district awards use district signatories', () => {
    const b = certReady();
    const { ctx, admin } = b;
    ctx.api('holds.withhold', { examId: b.exam.examId, attemptId: b.s3.start.data.attemptId, reasonCategory: 'OTHER', remarks: 'Verification of identity pending.' }, admin);
    ctx.api('selection.propose', { examId: b.exam.examId, source: 'RESULTS', level: 'DISTRICT', awards: [{ category: 'FIRST', from: 1, to: 1 }] }, admin);
    ctx.api('selection.approve', { examId: b.exam.examId, source: 'RESULTS', level: 'DISTRICT' }, admin);
    const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'AWARDS' }, admin).data;
    expect(batch.summary).toEqual(expect.objectContaining({ count: 1, byLevel: { DISTRICT: 1 }, byAward: { FIRST: 1 } }));
    expect(batch.signatories).toEqual(['President Person, President']);
    ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin);
    b.generateAll(batch.batchId);
    const row = ctx.api('certs.list', { examId: b.exam.examId }, admin).data.rows[0];
    expect(row.certificateNo).toBe('ALPHA-DST-T0001-000001');
    const t = pdfText(ctx.api('certs.download', { certificateId: row.certificateId }, admin).data.base64);
    expect(t).toContain('CERTIFICATE OF ACHIEVEMENT');
    expect(t).toContain('has won the First Prize');
    expect(t).toContain('(District level)');                         // the district name is added when the district list has it
    expect(t).not.toMatch(/, ,/);
    const part = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;
    expect(part.summary.count).toBe(3);                                  // the withheld student gets no participation certificate either
  });

  test('a rejected batch is never generated; the student downloads only their own issued certificate; a ZIP collects several', () => {
    const b = certReady();
    const { ctx, admin, district } = b;
    const rej = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT', schoolId: 'SCH-1' }, admin).data;
    expect(ctx.api('certs.decide', { examId: b.exam.examId, batchId: rej.batchId, decision: 'REJECTED' }, admin).error.message).toMatch(/reason/);
    expect(ctx.api('certs.decide', { examId: b.exam.examId, batchId: rej.batchId, decision: 'REJECTED', remarks: 'School name misspelt' }, admin).data.counts).toEqual({ REJECTED: 1 });
    const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;   // rejected ones may be prepared again
    expect(batch.summary.count).toBe(4);
    // a district administrator may approve only batches inside their district
    expect(ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, district).error.code).toBe('SCOPE_DENIED');
    ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin);
    b.generateAll(batch.batchId);
    const t1 = b.studentToken('ALPHA001', '123450');
    const mine = ctx.api('certs.mine', {}, t1).data;
    expect(mine).toHaveLength(1);
    expect(mine[0].examTitle).toBe('ALPHA Test Organisation Talent Test 2031–32');
    expect(ctx.api('certs.downloadOwn', { certificateId: mine[0].certificateId }, t1).ok).toBe(true);
    const other = ctx.api('certs.list', { examId: b.exam.examId, text: 'ALPHA002' }, admin).data.rows[0];
    expect(ctx.api('certs.downloadOwn', { certificateId: other.certificateId }, t1).error.code).toBe('SCOPE_DENIED');
    expect(ctx.api('certs.download', { certificateId: other.certificateId }, t1).error.code).toBe('PERMISSION_DENIED');
    const all = ctx.api('certs.list', { examId: b.exam.examId, status: 'ISSUED' }, admin).data.rows.map(r => r.certificateId);
    const z = ctx.api('certs.zip', { examId: b.exam.examId, certificateIds: all }, admin).data;
    expect(z.count).toBe(4);
    expect(pdfText(z.base64).split('\n')).toHaveLength(5);
    // the district administrator sees only their district's certificates
    expect(ctx.api('certs.list', { examId: b.exam.examId }, district).data.rows.map(r => r.district).every(d => d === 'DST-ONE')).toBe(true);
  });

  test('nothing is prepared before results are published, without a design, or without an authorised signatory', () => {
    const b = writtenExam();
    const { ctx, admin } = b;
    expect(ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).error.message).toMatch(/Publish the results/);
    const c = certReady({ noDesigns: true });
    expect(c.ctx.api('certs.prepare', { examId: c.exam.examId, kind: 'PARTICIPANT' }, c.admin).error.message).toMatch(/design first/);
    const d = certReady({ noSigners: true });
    expect(d.ctx.api('certs.prepare', { examId: d.exam.examId, kind: 'PARTICIPANT' }, d.admin).error.message).toMatch(/authorised signatory/);
  });

  test('a QR code is a real, decodable image generated without any outside service', () => {
    const b = certReady({ noSigners: true });
    const blob = b.ctx.CertificateTemplates.qrBlob('https://script.google.com/macros/s/TEST/exec?page=verify&t=0123456789abcdef0123456789abcdef');
    const bytes = Buffer.from(blob.getBytes().map(x => (x < 0 ? x + 256 : x)));
    expect(bytes.slice(0, 6).toString()).toBe('GIF87a');
    expect(blob.getContentType()).toBe('image/gif');
  });
});

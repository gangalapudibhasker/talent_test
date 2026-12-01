const { bootPlatform } = require('../harness');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000000200015e2c6d0a0000000049454e44ae426082', 'hex').toString('base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4B, 0x03, 0x04]), Buffer.from('word document body')]).toString('base64');
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function setup() {
  const b = bootPlatform();
  const { ctx } = b;
  b.admin = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: b.orgs.ALPHA.admin.email, password: b.orgs.ALPHA.admin.password }).data.token;
  // a second organisation administrator, to confirm answer keys
  const c = ctx.api('users.create', { name: 'Second Admin', email: 'second@example.invalid', assignment: { role_code: 'ORG_ADMIN' } }, b.admin);
  ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(c.data.activation.link)[1], password: 'second-passphrase' });
  b.second = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'second@example.invalid', password: 'second-passphrase' }).data.token;
  b.beta = ctx.api('auth.loginStaff', { orgCode: 'BETA', email: b.orgs.BETA.admin.email, password: b.orgs.BETA.admin.password }).data.token;
  return b;
}

function mcq(extra) {
  return Object.assign({ question_type: 'MCQ_SINGLE', subject: 'Science', class: '8', topic: 'Light', difficulty: 'EASY', marks: 1, expected_time_sec: 60,
    stem_html: 'Speed of light is about \\(3 \\times 10^8\\) m/s. Which is <b>true</b>?',
    options: [{ option_html: 'Faster than sound' }, { option_html: 'Slower than sound' }, { option_html: 'Same as sound' }, { option_html: 'Zero' }] }, extra);
}

describe('Safe HTML', () => {
  test('scripts, event handlers and unknown tags are removed; maths and simple formatting stay', () => {
    const { ctx } = setup();
    const out = ctx.Sanitize.html('<p onclick="x()">Area = \\(\\pi r^2\\)<script>alert(1)</script><img src=x onerror=alert(1)><b>bold</b> <a href="javascript:x">link</a> 2 < 3</p>');
    expect(out).toBe('<p>Area = \\(\\pi r^2\\)<b>bold</b> link 2 &lt; 3</p>');
    expect(ctx.Sanitize.html('<table><tr><td colspan="2" style="x">a</td></tr></table>')).toBe('<table><tr><td colspan="2">a</td></tr></table>');
    expect(ctx.Sanitize.html('<b>unclosed <i>tags')).toBe('<b>unclosed <i>tags</i></b>');
    expect(ctx.Sanitize.html('<style>p{}</style>తెలుగు हिंदी')).toBe('తెలుగు हिंदी');
  });
});

describe('Question bank and two-person answer keys', () => {
  test('a typed question is stored safely, without its key, with an expected time', () => {
    const { ctx, admin } = setup();
    const res = ctx.api('questions.create', { question: mcq({ stem_html: mcq().stem_html + '<script>x</script>' }) }, admin);
    expect(res.ok).toBe(true);
    expect(res.data.stemHtml).not.toContain('script');
    expect(res.data.options.map(o => o.label)).toEqual(['A', 'B', 'C', 'D']);
    expect(res.data.keyState).toBe('MISSING');
    expect(JSON.stringify(res.data)).not.toMatch(/correct/i);
    expect(ctx.api('questions.create', { question: mcq({ expected_time_sec: '' }) }, admin).error.message).toMatch(/Expected time/);
  });

  test('the key must be confirmed by a different person, and editing the key clears the confirmation', () => {
    const { ctx, admin, second } = setup();
    const q = ctx.api('questions.create', { question: mcq() }, admin).data;
    expect(ctx.api('keys.set', { questionId: q.questionId, key: { correct_option_labels: ['A', 'B'] } }, admin).error.message).toMatch(/exactly one/);
    expect(ctx.api('keys.set', { questionId: q.questionId, key: { correct_option_labels: ['E'] } }, admin).error.message).toMatch(/does not exist/);
    expect(ctx.api('keys.set', { questionId: q.questionId, key: { correct_option_labels: ['A'], explanation_html: 'Light is fastest.' } }, admin).ok).toBe(true);
    expect(ctx.api('keys.confirm', { questionId: q.questionId }, admin).error.code).toBe('SECOND_PERSON_REQUIRED');
    expect(ctx.api('keys.confirm', { questionId: q.questionId }, second).data.keyState).toBe('CONFIRMED');
    ctx.api('keys.set', { questionId: q.questionId, key: { correct_option_labels: ['B'] } }, second);
    expect(ctx.api('keys.get', { questionId: q.questionId }, admin).data.keyState).toBe('WAITING_CONFIRMATION');
  });

  test('changing the options also clears a confirmed key', () => {
    const { ctx, admin, second } = setup();
    const q = ctx.api('questions.create', { question: mcq() }, admin).data;
    ctx.api('keys.set', { questionId: q.questionId, key: { correct_option_labels: ['A'] } }, admin);
    ctx.api('keys.confirm', { questionId: q.questionId }, second);
    const options = [{ option_html: 'New A' }, { option_html: 'New B' }, { option_html: 'New C' }];
    const upd = ctx.api('questions.update', { questionId: q.questionId, question: { options, question_type: 'MCQ_SINGLE' }, rowVersion: q.rowVersion }, admin);
    expect(upd.ok).toBe(true);
    expect(upd.data.keyState).toBe('WAITING_CONFIRMATION');
    expect(upd.data.version).toBe(2);
  });

  test('numeric questions take an answer with tolerance; multi-answer questions take several options', () => {
    const { ctx, admin } = setup();
    const n = ctx.api('questions.create', { question: { question_type: 'NUMERIC', stem_html: 'What is 7 x 8?', marks: 2, expected_time_sec: 30, key: { numeric_answer: 56, tolerance: 0 } } }, admin).data;
    expect(n.keyState).toBe('WAITING_CONFIRMATION');
    const m = ctx.api('questions.create', { question: mcq({ question_type: 'MCQ_MULTI' }) }, admin).data;
    expect(ctx.api('keys.set', { questionId: m.questionId, key: { correct_option_labels: 'B, A' } }, admin).ok).toBe(true);
    expect(ctx.api('keys.get', { questionId: m.questionId }, admin).data.correctOptionLabels).toEqual(['A', 'B']);
  });

  test('search filters by key state; another organisation cannot see the bank', () => {
    const { ctx, admin, second, beta } = setup();
    const a = ctx.api('questions.create', { question: mcq() }, admin).data;
    ctx.api('questions.create', { question: mcq({ topic: 'Sound' }) }, admin);
    ctx.api('keys.set', { questionId: a.questionId, key: { correct_option_labels: ['A'] } }, admin);
    ctx.api('keys.confirm', { questionId: a.questionId }, second);
    expect(ctx.api('questions.search', { keyState: 'CONFIRMED' }, admin).data.total).toBe(1);
    expect(ctx.api('questions.search', { keyState: 'MISSING' }, admin).data.total).toBe(1);
    expect(ctx.api('questions.search', {}, beta).data.total).toBe(0);
    expect(ctx.api('questions.get', { questionId: a.questionId }, beta).error.code).toBe('NOT_FOUND');
  });

  test('only organisation administrators manage questions and keys', () => {
    const { ctx, orgs } = setup();
    const d = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.districtAdmin.email, password: orgs.ALPHA.districtAdmin.password }).data.token;
    expect(ctx.api('questions.create', { question: mcq() }, d).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('papers.list', {}, d).error.code).toBe('PERMISSION_DENIED');
  });
});

describe('Question paper upload', () => {
  const meta = { title: 'Mock Test 1', class: '8', subject: 'Science', max_marks: 3, total_questions: 3, duration_min: 30, delivery_mode: 'PDF_VIEW' };

  test('a PDF is stored in the organisation papers folder and can be viewed only by administrators', () => {
    const { ctx, admin, orgs, beta } = setup();
    const res = ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/pdf', fileName: 'mock1.pdf' } }, admin);
    expect(res.ok).toBe(true);
    expect(res.data.version).toBe(1);
    expect(res.data.cutState).toBe('NOT_CUT');
    expect(ctx.api('papers.view', { paperId: res.data.paperId }, admin).data.base64).toBe(PDF);
    expect(ctx.api('papers.view', { paperId: res.data.paperId }, beta).error.code).toBe('NOT_FOUND');
    const d = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.districtAdmin.email, password: orgs.ALPHA.districtAdmin.password }).data.token;
    expect(ctx.api('papers.view', { paperId: res.data.paperId }, d).error.code).toBe('PERMISSION_DENIED');
  });

  test('a file whose content does not match its type is refused', () => {
    const { ctx, admin } = setup();
    const fake = Buffer.from('MZ executable pretending to be a pdf').toString('base64');
    expect(ctx.api('papers.upload', { meta, file: { base64: fake, mimeType: 'application/pdf' } }, admin).error.message).toMatch(/does not match/);
    expect(ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/zip' } }, admin).error.message).toMatch(/Only PDF/);
  });

  test('a Word file is converted to PDF for viewing and the original is kept', () => {
    const { ctx, admin } = setup();
    const res = ctx.api('papers.upload', { meta, file: { base64: DOCX, mimeType: DOCX_MIME, fileName: 'paper.docx' } }, admin).data;
    expect(res.hasPdf).toBe(true);
    const pdf = ctx.api('papers.view', { paperId: res.paperId }, admin).data;
    expect(Buffer.from(pdf.base64, 'base64').toString()).toMatch(/^%PDF/);
    expect(ctx.api('papers.view', { paperId: res.paperId, original: true }, admin).data.base64).toBe(DOCX);
  });

  test('replacing keeps the old version, marked as superseded', () => {
    const { ctx, admin } = setup();
    const v1 = ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    const v2 = ctx.api('papers.replace', { paperId: v1.paperId, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    expect(v2.version).toBe(2);
    expect(v2.title).toBe('Mock Test 1');
    const versions = ctx.api('papers.versions', { versionGroupId: v1.versionGroupId }, admin).data;
    expect(versions.map(v => [v.version, v.status])).toEqual([[1, 'SUPERSEDED'], [2, 'ACTIVE']]);
    expect(ctx.api('papers.replace', { paperId: v1.paperId, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).error.code).toBe('NOT_FOUND');
  });
});

describe('Cutting a PDF into one question per screen', () => {
  const meta = { title: 'Mock Test 1', class: '8', subject: 'Science', max_marks: 3, total_questions: 3, duration_min: 30, delivery_mode: 'PDF_VIEW' };
  const cut = (no, extra) => Object.assign({ question_no: no, page: 1, box: { x: 10, y: 100 * no, w: 500, h: 90 }, image: { mimeType: 'image/png', base64: PNG },
    options_count: 4, marks: 1, expected_time_sec: 45 }, extra);

  test('cut questions become image questions in order; readiness lists exactly what is missing', () => {
    const { ctx, admin, second } = setup();
    const p = ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    const first = ctx.api('papers.saveCut', { paperId: p.paperId, startOver: true, questions: [cut(1, { correct_option: 'B' }), cut(2)] }, admin);
    expect(first.ok).toBe(true);
    expect(first.data.questionsInPaper).toBe(2);
    let ready = ctx.api('papers.readiness', { paperId: p.paperId }, admin).data;
    expect(ready.ready).toBe(false);
    expect(ready.problems).toEqual(expect.arrayContaining(['The paper says 3 questions but has 2', 'Answer key missing for questions 2',
      'Answer key not yet confirmed by a second person for questions 1']));
    ctx.api('papers.saveCut', { paperId: p.paperId, questions: [cut(3, { correct_option: 'C' })] }, admin);
    const qs = ctx.api('papers.questions', { paperId: p.paperId }, admin).data;
    expect(qs.map(q => q.questionNo)).toEqual([1, 2, 3]);
    expect(qs.every(q => q.type === 'IMAGE_MCQ' && q.hasImage)).toBe(true);
    ctx.api('keys.set', { questionId: qs[1].questionId, key: { correct_option_labels: ['A'] } }, admin);
    qs.forEach(q => ctx.api('keys.confirm', { questionId: q.questionId }, second));
    ready = ctx.api('papers.readiness', { paperId: p.paperId }, admin).data;
    expect(ready).toEqual({ ready: true, problems: [], warnings: [] });
    expect(ctx.api('questions.image', { fileId: qs[0].imageFileId }, admin).data.base64).toBe(PNG);
  });

  test('a question number cannot be used twice; starting over replaces the earlier cut', () => {
    const { ctx, admin } = setup();
    const p = ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    ctx.api('papers.saveCut', { paperId: p.paperId, startOver: true, questions: [cut(1)] }, admin);
    expect(ctx.api('papers.saveCut', { paperId: p.paperId, questions: [cut(1)] }, admin).error.message).toMatch(/already in this paper/);
    ctx.api('papers.saveCut', { paperId: p.paperId, startOver: true, questions: [cut(1), cut(2)] }, admin);
    expect(ctx.api('papers.questions', { paperId: p.paperId }, admin).data).toHaveLength(2);
    expect(ctx.api('questions.search', { paperId: p.paperId }, admin).data.total).toBe(2);
  });

  test('cut images must really be images, and every question needs an expected time', () => {
    const { ctx, admin } = setup();
    const p = ctx.api('papers.upload', { meta, file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    expect(ctx.api('papers.saveCut', { paperId: p.paperId, questions: [cut(1, { image: { mimeType: 'image/png', base64: PDF } })] }, admin).error.message).toMatch(/not a valid/);
    expect(ctx.api('papers.saveCut', { paperId: p.paperId, questions: [cut(1, { expected_time_sec: '' })] }, admin).error.message).toMatch(/Expected time/);
  });

  test('typed-question papers are built from the bank, and warnings flag marks and time that do not add up', () => {
    const { ctx, admin } = setup();
    const p = ctx.api('papers.upload', { meta: Object.assign({}, meta, { delivery_mode: 'ONLINE_ITEMS', total_questions: 2, max_marks: 5, duration_min: 1 }),
      file: { base64: PDF, mimeType: 'application/pdf' } }, admin).data;
    const a = ctx.api('questions.create', { question: mcq() }, admin).data;
    const b = ctx.api('questions.create', { question: mcq({ topic: 'Sound' }) }, admin).data;
    expect(ctx.api('papers.saveCut', { paperId: p.paperId, questions: [cut(1)] }, admin).error.code).toBe('INVALID_STATE');
    expect(ctx.api('papers.setQuestions', { paperId: p.paperId, items: [{ question_id: a.questionId }, { question_id: b.questionId }] }, admin).data.questionsInPaper).toBe(2);
    const r = ctx.api('papers.readiness', { paperId: p.paperId }, admin).data;
    expect(r.warnings).toEqual(['Question marks add up to 2, but the paper says 5', 'Expected times add up to 2 minutes, more than the 1-minute duration']);
  });
});

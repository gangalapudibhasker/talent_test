/** Shared setup for examination tests: an organisation with a confirmed paper, verified students and (optionally) a prepared sitting. */
const { bootPlatform } = require('./harness');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
const MIN = 60000;

/**
 * Builds an organisation with a confirmed three-question paper for class 8 and three verified students:
 * the harness student and one more in district DST-ONE, and one in DST-TWO.
 */
function setup(options) {
  options = options || {};
  const b = bootPlatform();
  const { ctx } = b;
  const login = (email, password) => ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email, password }).data.token;
  b.admin = login(b.orgs.ALPHA.admin.email, b.orgs.ALPHA.admin.password);
  const c = ctx.api('users.create', { name: 'Second Admin', email: 'second@example.invalid', assignment: { role_code: 'ORG_ADMIN' } }, b.admin);
  ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(c.data.activation.link)[1], password: 'second-passphrase' });
  b.second = login('second@example.invalid', 'second-passphrase');
  b.district = login(b.orgs.ALPHA.districtAdmin.email, b.orgs.ALPHA.districtAdmin.password);
  b.betaAdmin = ctx.api('auth.loginStaff', { orgCode: 'BETA', email: b.orgs.BETA.admin.email, password: b.orgs.BETA.admin.password }).data.token;

  const q = (stem, key, extra) => {
    const r = ctx.api('questions.create', { question: Object.assign({ question_type: 'MCQ_SINGLE', subject: 'Science', class: '8', difficulty: 'EASY', marks: 2,
      negative_marks: 1, expected_time_sec: 60, stem_html: stem, options: [{ option_html: 'w' }, { option_html: 'x' }, { option_html: 'y' }, { option_html: 'z' }],
      key: Object.assign({ explanation_html: 'Because.' }, key) }, extra || {}) }, b.admin);
    ctx.api('keys.confirm', { questionId: r.data.questionId }, b.second);
    return r.data.questionId;
  };
  b.q = [q('First?', { correct_option_labels: ['A'] }), q('Second?', { correct_option_labels: ['B'] }),
    q('Seven times eight?', { numeric_answer: 56, tolerance: 0 }, { question_type: 'NUMERIC', options: undefined })];
  const paper = ctx.api('papers.upload', { meta: { title: 'Class 8 paper', delivery_mode: 'ONLINE_ITEMS', class: '8', total_questions: 3, max_marks: 6, duration_min: 60 },
    file: { fileName: 'p.pdf', mimeType: 'application/pdf', base64: PDF } }, b.admin).data;
  ctx.api('papers.setQuestions', { paperId: paper.paperId, items: b.q.map(id => ({ question_id: id })) }, b.admin);
  b.paperId = paper.paperId;

  const db = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
  db.table('STUDENTS').update(b.orgs.ALPHA.student.id, { eligibility_status: 'VERIFIED' }, 'test');
  const addStudent = (regNo, district, pin, school) => {
    const s = db.table('STUDENTS').insert({ registration_number: regNo, name: regNo + ' Student', class: '8', school_id: school || 'SCH-' + district, district_id: district,
      eligibility_status: 'VERIFIED' }, 'test');
    const h = ctx.Auth.hashFor(pin);
    db.table('STUDENT_CREDENTIALS').insert({ student_id: s.student_id, registration_number: regNo, pin_hash: h.hash, salt: h.salt, failed_logins: 0 }, 'test');
    return s.student_id;
  };
  addStudent('ALPHA002', 'DST-ONE', '222222');
  addStudent('ALPHA003', 'DST-TWO', '333333');
  (options.extraStudents || []).forEach(x => addStudent(x.regNo, x.district, x.pin, x.school));
  ctx.Db.reset();
  b.studentToken = (regNo, pin) => {
    b.inspect.clock.offsetMs += 1000;
    return ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: regNo, pin }).data.token;
  };

  if (options.ready) {
    b.exam = ctx.api('exams.create', { exam: { exam_kind: options.kind || 'TALENT', academic_year: '2031-32', classes: ['8'], subject: 'Science',
      show_score_after_submit: options.showScore } }, b.admin).data;
    b.sitting = ctx.api('sittings.create', { examId: b.exam.examId, sitting: { title: 'Main sitting', duration_min: 60, late_start_rule: options.lateRule } }, b.admin).data;
    expect(ctx.api('sittings.setPaper', { stageId: b.sitting.stageId, class: '8', paperId: b.paperId }, b.admin).ok).toBe(true);
    expect(ctx.api('exams.publish', { examId: b.exam.examId }, b.admin).ok).toBe(true);
    expect(ctx.api('sittings.register', { stageId: b.sitting.stageId }, b.admin).data.registered).toBe(3 + (options.extraStudents || []).length);
    expect(ctx.api('sittings.prepare', { stageId: b.sitting.stageId }, b.admin).data.remaining).toBe(0);
    if (options.open) expect(ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'ON' }, b.admin).ok).toBe(true);
  }
  return b;
}

function begin(b, regNo, pin) {
  const t = b.studentToken(regNo, pin);
  const s = b.ctx.api('exam.start', { stageId: b.sitting.stageId, client: { isChrome: true, browser: 'Chrome' } }, t);
  return { token: t, start: s };
}

function save(b, who, seq, answers, extra) {
  return b.ctx.api('exam.save', Object.assign({ examId: b.exam.examId, attemptId: who.start.data.attemptId, sessionKey: who.start.data.sessionKey, seq, answers }, extra || {}), who.token);
}


/** Four students write the class 8 paper (scores 6, 4, 4, 3); helpers to close, compute and read the merit list. */
function writtenExam() {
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

module.exports = { setup, begin, save, MIN, PDF, writtenExam };

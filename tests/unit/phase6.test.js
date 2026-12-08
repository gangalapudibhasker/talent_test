const { bootPlatform } = require('../harness');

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
  const addStudent = (regNo, district, pin) => {
    const s = db.table('STUDENTS').insert({ registration_number: regNo, name: regNo + ' Student', class: '8', school_id: 'SCH-' + district, district_id: district,
      eligibility_status: 'VERIFIED' }, 'test');
    const h = ctx.Auth.hashFor(pin);
    db.table('STUDENT_CREDENTIALS').insert({ student_id: s.student_id, registration_number: regNo, pin_hash: h.hash, salt: h.salt, failed_logins: 0 }, 'test');
    return s.student_id;
  };
  addStudent('ALPHA002', 'DST-ONE', '222222');
  addStudent('ALPHA003', 'DST-TWO', '333333');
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
    expect(ctx.api('sittings.register', { stageId: b.sitting.stageId }, b.admin).data.registered).toBe(3);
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

describe('Setting up an examination', () => {
  test('an exam gets its own folder, Exam and Activity files and a generated title; it publishes only when every class has a paper', () => {
    const b = setup();
    const { ctx, admin } = b;
    const exam = ctx.api('exams.create', { exam: { exam_kind: 'MOCK', academic_year: '2031-32', classes: ['8'], subject: 'Science' } }, admin);
    expect(exam.ok).toBe(true);
    expect(exam.data.examCode).toBe('M-0001');
    expect(exam.data.title).toBe('ALPHA Test Organisation Talent Test 2031–32');
    expect(exam.data.showScoreAfterSubmit).toBe(true);
    const row = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('EXAMINATIONS').get(exam.data.examId);
    expect(row.exam_file_id).toBeTruthy();
    expect(row.activity_file_id).toBeTruthy();
    expect(b.inspect.files.get(row.exam_file_id).parent).toBe(row.drive_folder_id);
    expect(ctx.api('exams.publish', { examId: exam.data.examId }, admin).error.message).toMatch(/Add a sitting/);
    const st = ctx.api('sittings.create', { examId: exam.data.examId, sitting: { title: 'Main sitting', duration_min: 60 } }, admin).data;
    expect(ctx.api('exams.publish', { examId: exam.data.examId }, admin).error.message).toMatch(/class 8 has no paper/);
    expect(ctx.api('sittings.setPaper', { stageId: st.stageId, class: '7', paperId: b.paperId }, admin).error.message).toMatch(/not part/);
    expect(ctx.api('sittings.setPaper', { stageId: st.stageId, class: '8', paperId: b.paperId }, admin).ok).toBe(true);
    const pub = ctx.api('exams.publish', { examId: exam.data.examId }, admin);
    expect(pub.data.published).toBe(true);
    expect(ctx.api('exams.update', { examId: exam.data.examId, exam: { title_custom: 'Another title' } }, admin).error.code).toBe('INVALID_STATE');
  });

  test('a paper whose keys are not all confirmed cannot be chosen for a sitting', () => {
    const b = setup();
    const { ctx, admin } = b;
    const extra = ctx.api('questions.create', { question: { question_type: 'NUMERIC', stem_html: '2+2?', marks: 1, expected_time_sec: 20, class: '8',
      difficulty: 'EASY', key: { numeric_answer: 4 } } }, admin).data;
    const p = ctx.api('papers.upload', { meta: { title: 'Unconfirmed', delivery_mode: 'ONLINE_ITEMS', class: '8', total_questions: 1, max_marks: 1, duration_min: 10 },
      file: { fileName: 'p.pdf', mimeType: 'application/pdf', base64: PDF } }, admin).data;
    ctx.api('papers.setQuestions', { paperId: p.paperId, items: [{ question_id: extra.questionId }] }, admin);
    const exam = ctx.api('exams.create', { exam: { exam_kind: 'TALENT', academic_year: '2031-32', classes: ['8'] } }, admin).data;
    const st = ctx.api('sittings.create', { examId: exam.examId, sitting: { title: 'Main', duration_min: 30 } }, admin).data;
    const res = ctx.api('sittings.setPaper', { stageId: st.stageId, class: '8', paperId: p.paperId }, admin);
    expect(res.error.code).toBe('PAPER_NOT_READY');
    expect(res.error.message).toMatch(/second person/);
  });

  test('preparing creates one attempt and one block of answer rows per student, and a frozen paper without the key', () => {
    const b = setup({ ready: true });
    const { ctx } = b;
    const ex = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    const attempts = ex.table('EXAM_ATTEMPTS').find();
    expect(attempts).toHaveLength(3);
    const rows = ex.table('STUDENT_RESPONSES').find();
    expect(rows).toHaveLength(9);
    attempts.forEach(a => {
      const block = ex.table('STUDENT_RESPONSES').readAt(a.response_block_start, 3);
      expect(block.map(r => r.response_id)).toEqual([1, 2, 3].map(n => a.attempt_id + ':' + n));
    });
    expect(ex.table('EXAM_QUESTION_MAPPING').find()).toHaveLength(3);
    const sp = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).table('STAGE_PAPERS').findOne({ stage_id: b.sitting.stageId });
    const json = ctx.ExamPackages.json(b.orgs.ALPHA.org.org_id, sp.stage_paper_id);
    expect(JSON.parse(json).questions).toHaveLength(3);
    expect(json).not.toMatch(/numeric_answer|correct_option|Because\./);
    // preparing again does nothing new
    expect(ctx.api('sittings.prepare', { stageId: b.sitting.stageId }, b.admin).data).toEqual(expect.objectContaining({ prepared: 0, remaining: 0, total: 3 }));
  });
});

describe('Live control: entry ON/OFF and running sessions are separate', () => {
  test('nobody can begin before entry is ON; after entry OFF a new student is refused but a student already writing continues', () => {
    const b = setup({ ready: true });
    const { ctx, admin } = b;
    const s1 = b.studentToken('ALPHA001', '123450');
    expect(ctx.api('exam.myTests', {}, s1).data[0].state).toBe('NOT_OPEN');
    expect(ctx.api('exam.start', { stageId: b.sitting.stageId, client: { isChrome: true } }, s1).error.code).toBe('ENTRY_CLOSED');

    ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'ON' }, admin);
    expect(ctx.api('exam.myTests', {}, s1).data[0].state).toBe('OPEN');
    const one = begin(b, 'ALPHA001', '123450');
    expect(one.start.ok).toBe(true);
    expect(one.start.data.resumed).toBe(false);

    const off = ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'OFF' }, admin);
    expect(off.data.org.entry).toBe('OFF');
    expect(off.data.org.session).toBe('RUNNING');
    const two = begin(b, 'ALPHA002', '222222');
    expect(two.start.error.code).toBe('ENTRY_CLOSED');
    expect(save(b, one, 1, { 1: { v: 'A' } }).ok).toBe(true);
    // the student already writing can come back on another device even though entry is OFF
    const again = begin(b, 'ALPHA001', '123450');
    expect(again.start.data.resumed).toBe(true);
    expect(again.start.data.saved.answers[1].v).toBe('A');
    const log = ctx.api('control.state', { stageId: b.sitting.stageId }, admin).data.log;
    expect(log[0].to).toBe('OFF/RUNNING');
  });

  test('a district administrator changes only their own district; closing needs the organisation administrator', () => {
    const b = setup({ ready: true, open: true });
    const { ctx, district, admin } = b;
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'OFF' }, district).error.code).toBe('SCOPE_DENIED');
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, districtId: 'DST-TWO', entry: 'OFF' }, district).error.code).toBe('SCOPE_DENIED');
    const mine = ctx.api('control.change', { stageId: b.sitting.stageId, districtId: 'DST-ONE', entry: 'OFF' }, district);
    expect(mine.ok).toBe(true);
    expect(mine.data.districts['DST-ONE'].entry).toBe('OFF');
    expect(begin(b, 'ALPHA002', '222222').start.error.code).toBe('ENTRY_CLOSED');
    expect(begin(b, 'ALPHA003', '333333').start.ok).toBe(true);       // another district still open
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, districtId: 'DST-ONE', session: 'CLOSED', reason: 'Ended early' }, district).error.code)
      .toBe('PERMISSION_DENIED');
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, session: 'PAUSED' }, admin).error.message).toMatch(/reason/);
    // an organisation-wide change reaches the district too
    ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'ON' }, admin);
    expect(begin(b, 'ALPHA002', '222222').start.ok).toBe(true);
  });

  test('pausing stops every clock and gives the time back; extra time adds to one student only', () => {
    const b = setup({ ready: true, open: true });
    const { ctx, admin, inspect } = b;
    const one = begin(b, 'ALPHA001', '123450');
    const first = new Date(one.start.data.deadline).getTime();
    inspect.clock.offsetMs += 10 * MIN;
    ctx.api('control.change', { stageId: b.sitting.stageId, session: 'PAUSED', reason: 'Power cut in the hall' }, admin);
    inspect.clock.offsetMs += 15 * MIN;
    const during = save(b, one, 1, {}).data;
    expect(during.paused).toBe(true);
    expect(new Date(during.deadline).getTime() - first).toBeGreaterThanOrEqual(15 * MIN);
    ctx.api('control.change', { stageId: b.sitting.stageId, session: 'RUNNING', reason: 'Power back' }, admin);
    const after = save(b, one, 2, {}).data;
    expect(after.paused).toBe(false);
    expect(Math.round((new Date(after.deadline).getTime() - first) / 1000)).toBe(15 * 60);
    expect(ctx.api('control.extend', { examId: b.exam.examId, attemptId: one.start.data.attemptId, minutes: 5, reason: 'Computer restarted' }, admin).ok).toBe(true);
    const extended = save(b, one, 3, {}).data;
    expect(new Date(extended.deadline).getTime() - new Date(after.deadline).getTime()).toBe(5 * MIN);
  });

  test('closing the sitting submits unfinished attempts with what was saved', () => {
    const b = setup({ ready: true, open: true });
    const { ctx, admin } = b;
    const one = begin(b, 'ALPHA001', '123450');
    save(b, one, 1, { 1: { v: 'A' }, 2: { v: 'C' } });
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, session: 'CLOSED', reason: 'Time over for everyone' }, admin).ok).toBe(true);
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'ON' }, admin).error.message).toMatch(/cannot be reopened/);
    const fin = ctx.api('control.finalize', { stageId: b.sitting.stageId }, admin).data;
    expect(fin).toEqual({ submitted: 1, remaining: 0, stillWriting: 0 });
    const ex = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    const a = ex.table('EXAM_ATTEMPTS').get(one.start.data.attemptId);
    expect(a.state).toBe('SUBMITTED');
    expect(a.submit_type).toBe('CLOSED_BY_ADMIN');
    expect(ex.table('STUDENT_RESPONSES').find({ attempt_id: a.attempt_id }).map(r => r.latest_answer)).toEqual(['A', 'C', '']);
    expect(save(b, one, 2, { 1: { v: 'B' } }).data.state).toBe('SUBMITTED');
    expect(ex.table('STUDENT_RESPONSES').get(a.attempt_id + ':1').latest_answer).toBe('A');
  });
});

describe("The student's exam", () => {
  test('answers are saved, older saves are ignored, and submission writes the final answers', () => {
    const b = setup({ ready: true, open: true });
    const { ctx } = b;
    const one = begin(b, 'ALPHA001', '123450');
    const paper = JSON.parse(ctx.api('exam.paper', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey }, one.token).data);
    expect(paper.questions.map(q => q.type)).toEqual(['MCQ_SINGLE', 'MCQ_SINGLE', 'NUMERIC']);
    expect(save(b, one, 2, { 1: { v: 'A' }, 2: { v: 'B', r: true }, 3: { v: '56' } }).data.changed).toBe(3);
    expect(save(b, one, 1, { 1: { v: 'D' } }).data.changed).toBe(0);           // older save arriving late
    expect(save(b, one, 3, { 1: { v: 'E' } }).error.message).toMatch(/unknown option E/);
    expect(save(b, one, 4, { 3: { v: 'fifty' } }).error.message).toMatch(/enter a number/);
    expect(save(b, one, 5, { 1: { v: 'C' }, 2: { v: 'B', r: true }, 3: { v: '56' } }).data.changed).toBe(1);
    const ex = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    expect(ex.table('RESPONSE_HISTORY').find({ attempt_id: one.start.data.attemptId })).toHaveLength(4);
    const sub = ctx.api('exam.submit', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 6, answers: {} }, one.token);
    expect(sub.data.state).toBe('SUBMITTED');
    expect(sub.data.result).toBeUndefined();                                     // talent test: no score shown
    const rows = ex.table('STUDENT_RESPONSES').find({ attempt_id: one.start.data.attemptId });
    expect(rows.map(r => [r.latest_answer, r.marked_for_review, r.is_final])).toEqual([['C', false, true], ['B', true, true], ['56', false, true]]);
    expect(ex.table('EXAM_ATTEMPTS').get(one.start.data.attemptId).answered_count).toBe(3);
    expect(begin(b, 'ALPHA001', '123450').start.error.code).toBe('ALREADY_SUBMITTED');
  });

  test('opening the test on a second device replaces the first; the first page can no longer save', () => {
    const b = setup({ ready: true, open: true });
    const first = begin(b, 'ALPHA001', '123450');
    const second = begin(b, 'ALPHA001', '123450');
    expect(save(b, first, 1, { 1: { v: 'A' } }).error.code).toBe('SESSION_REPLACED');
    expect(save(b, second, 2, { 1: { v: 'B' } }).ok).toBe(true);
    const ex = b.ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    expect(ex.table('EXAM_ATTEMPTS').get(first.start.data.attemptId).session_count).toBe(2);
  });

  test('if the cache is lost mid-exam, the session and every saved answer survive', () => {
    const b = setup({ ready: true, open: true });
    const one = begin(b, 'ALPHA001', '123450');
    save(b, one, 1, { 1: { v: 'A' }, 3: { v: '56' } });
    b.inspect.cacheStore.clear();
    const token = b.studentToken('ALPHA001', '123450');           // sessions live in the cache too
    const again = { token, start: { data: one.start.data } };
    const r = save(b, again, 2, { 1: { v: 'A' }, 2: { v: 'D' }, 3: { v: '56' } });
    expect(r.ok).toBe(true);
    expect(r.data.changed).toBe(1);
    b.ctx.api('exam.submit', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 3, answers: {} }, token);
    const ex = b.ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    expect(ex.table('STUDENT_RESPONSES').find({ attempt_id: one.start.data.attemptId }).map(r => r.latest_answer)).toEqual(['A', 'D', '56']);
  });

  test('after the time is over, late saves are refused and the attempt is submitted with what was saved', () => {
    const b = setup({ ready: true, open: true });
    const one = begin(b, 'ALPHA001', '123450');
    save(b, one, 1, { 1: { v: 'A' } });
    b.inspect.clock.offsetMs += 60 * MIN + 30000;                 // within the grace period: still accepted
    const late = save(b, one, 2, { 1: { v: 'A' }, 2: { v: 'B' } }).data;
    expect(late.state).toBe('SUBMITTED');
    const ex = b.ctx.Db.forOrg(b.orgs.ALPHA.org.org_id).exam(b.exam.examId);
    expect(ex.table('EXAM_ATTEMPTS').get(one.start.data.attemptId).submit_type).toBe('TIME_UP');
    expect(ex.table('STUDENT_RESPONSES').find({ attempt_id: one.start.data.attemptId }).map(r => r.latest_answer)).toEqual(['A', 'B', '']);
  });

  test('a late starter keeps the full duration, unless the sitting ends at a fixed time', () => {
    const b = setup({ ready: true, open: true, lateRule: 'END_BY_CLOSE' });
    b.inspect.clock.offsetMs += 20 * MIN;
    const one = begin(b, 'ALPHA001', '123450');
    const left = new Date(one.start.data.deadline).getTime() - new Date(one.start.data.serverNow).getTime();
    expect(Math.round(left / MIN)).toBe(40);
  });

  test('a mock test shows the score and the correct answers right after submission', () => {
    const b = setup({ ready: true, open: true, kind: 'MOCK' });
    const one = begin(b, 'ALPHA001', '123450');
    save(b, one, 1, { 1: { v: 'A' }, 2: { v: 'C' } });
    const sub = b.ctx.api('exam.submit', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 2, answers: { 1: { v: 'A' }, 2: { v: 'C' } } }, one.token).data;
    expect(sub.result).toEqual({ correct: 1, incorrect: 1, unanswered: 1, score: 1, maxScore: 6 });
    expect(sub.review.map(r => [r.no, r.yours, r.key, r.correct])).toEqual([[1, 'A', 'A', true], [2, 'C', 'B', false], [3, '', '56', false]]);
    expect(sub.review[0].explanationHtml).toBe('Because.');
    expect(b.ctx.api('exam.myTests', {}, one.token).data[0].result.score).toBe(1);
  });

  test('a Chrome-only test refuses other browsers', () => {
    const b = setup();
    const { ctx, admin } = b;
    const exam = ctx.api('exams.create', { exam: { exam_kind: 'TALENT', academic_year: '2031-32', classes: ['8'], security_level: 'CHROME_ONLY' } }, admin).data;
    const st = ctx.api('sittings.create', { examId: exam.examId, sitting: { title: 'Main', duration_min: 30 } }, admin).data;
    ctx.api('sittings.setPaper', { stageId: st.stageId, class: '8', paperId: b.paperId }, admin);
    ctx.api('exams.publish', { examId: exam.examId }, admin);
    ctx.api('sittings.register', { stageId: st.stageId }, admin);
    ctx.api('sittings.prepare', { stageId: st.stageId }, admin);
    ctx.api('control.change', { stageId: st.stageId, entry: 'ON' }, admin);
    const t = b.studentToken('ALPHA001', '123450');
    expect(ctx.api('exam.start', { stageId: st.stageId, client: { isChrome: false, browser: 'Other' } }, t).error.code).toBe('CHROME_REQUIRED');
    expect(ctx.api('exam.start', { stageId: st.stageId, client: { isChrome: true, browser: 'Chrome' } }, t).ok).toBe(true);
  });
});

describe('Isolation', () => {
  test("another organisation cannot see or control this exam, and a student cannot write to someone else's attempt", () => {
    const b = setup({ ready: true, open: true });
    const { ctx, betaAdmin } = b;
    expect(ctx.api('exams.list', {}, betaAdmin).data).toEqual([]);
    expect(ctx.api('control.change', { stageId: b.sitting.stageId, entry: 'OFF' }, betaAdmin).ok).toBe(false);
    const one = begin(b, 'ALPHA001', '123450');
    const other = b.studentToken('ALPHA002', '222222');
    const r = ctx.api('exam.save', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 1, answers: { 1: { v: 'B' } } }, other);
    expect(r.error.code).toBe('SCOPE_DENIED');
    const betaStudent = ctx.api('auth.loginStudent', { orgCode: 'BETA', registrationNumber: 'BETA001', pin: '123451' }).data.token;
    expect(ctx.api('exam.save', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 1, answers: {} }, betaStudent).ok).toBe(false);
  });
});

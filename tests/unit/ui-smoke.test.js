/**
 * Browser smoke test: renders the real Index.html (template tags filled in the way HtmlService would),
 * wires google.script.run to the real backend running on the in-memory fakes, and clicks through
 * the main Phase 3 flows: register an organisation, approve it, activate, sign in, add a user.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { bootPlatform } = require('../harness');

const FRONT = path.resolve(__dirname, '../../src/frontend');

function renderPage(vars) {
  let html = fs.readFileSync(path.join(FRONT, 'Index.html'), 'utf8');
  html = html.replace("<?!= include('frontend/Styles') ?>", fs.readFileSync(path.join(FRONT, 'Styles.html'), 'utf8'));
  const body = ['CutterLogic', 'JavaScript', 'Papers', 'Exams', 'Exam', 'Activity', 'Results', 'Interviews', 'Certificates', 'Communication', 'Reports', 'Archive'].map(n => fs.readFileSync(path.join(FRONT, n + '.html'), 'utf8').replace(/^<script>|<\/script>\s*$/g, '')).join('\n');
  html = html.replace("<?!= include('frontend/CutterLogic') ?>", '');
  html = html.replace("<?!= include('frontend/Papers') ?>", '');
  html = html.replace("<?!= include('frontend/Exams') ?>", '');
  html = html.replace("<?!= include('frontend/Exam') ?>", '');
  html = html.replace("<?!= include('frontend/Activity') ?>", '');
  html = html.replace("<?!= include('frontend/Results') ?>", '');
  html = html.replace("<?!= include('frontend/Interviews') ?>", '');
  html = html.replace("<?!= include('frontend/Certificates') ?>", '');
  html = html.replace("<?!= include('frontend/Communication') ?>", '');
  html = html.replace("<?!= include('frontend/Reports') ?>", '');
  html = html.replace("<?!= include('frontend/Archive') ?>", '');
  html = html.replace("<?!= include('frontend/JavaScript') ?>", '<script>window.__START__ = function () {' + body + '};</script>');
  html = html.replace('<?= appName ?>', 'Talent Test Platform');
  html = html.replace('<?!= JSON.stringify(orgCode) ?>', JSON.stringify(vars.orgCode || ''));
  html = html.replace('<?!= JSON.stringify(activateToken) ?>', JSON.stringify(vars.activateToken || ''));
  html = html.replace("<?!= register ? 'true' : 'false' ?>", vars.register ? 'true' : 'false');
  if (/<\?/.test(html)) throw new Error('Unfilled template tag left in page');
  return html;
}

const openWindows = [];
afterEach(() => { while (openWindows.length) openWindows.pop().close(); });

function openPage(backend, vars) {
  const dom = new JSDOM(renderPage(vars || {}), { runScripts: 'dangerously', url: 'https://example.invalid/exec' });
  const w = dom.window;
  openWindows.push(w);
  w.confirm = () => true;
  w.HTMLElement.prototype.scrollIntoView = () => {}; // present in real browsers, missing in jsdom
  w.printed = [];
  w.print = () => { w.printed.push(w.document.getElementById('printArea').textContent); };
  w.google = { script: { get run() {
    let ok = () => {}, fail = () => {};
    const runner = {
      withSuccessHandler(f) { ok = f; return runner; },
      withFailureHandler(f) { fail = f; return runner; },
      api(action, payload, token) {
        const clean = JSON.parse(JSON.stringify(payload || {})); // what google.script.run serialises
        setTimeout(() => { try { ok(backend.ctx.api(action, clean, token)); } catch (e) { fail(e); } }, 0);
      }
    };
    return runner;
  } } };
  w.__START__();
  return w;
}

const tick = () => new Promise(r => setTimeout(r, 5));
async function settle(n = 8) { for (let i = 0; i < n; i++) await tick(); }
const visible = (w, id) => !w.document.getElementById(id).classList.contains('hidden');
function type(w, id, value) { w.document.getElementById(id).value = value; }
function submit(w, id) { w.document.getElementById(id).dispatchEvent(new w.Event('submit', { cancelable: true })); }
function click(w, id) { w.document.getElementById(id).click(); }

describe('Screens, end to end in a simulated browser', () => {
  test('a forum registers, the platform administrator approves, the contact activates and adds a district administrator', async () => {
    const backend = bootPlatform();
    const pt = backend.ctx.api('auth.loginPlatform', backend.platformAdmin).data.token;
    backend.ctx.api('platform.geo.import', { csv: 'district_code,district_name\nD01,North District' }, pt);

    // 1. Public registration with a preset
    let w = openPage(backend, { register: true });
    await settle();
    expect(visible(w, 'registerCard')).toBe(true);
    const sel = w.document.getElementById('regPreset');
    const etf = Array.from(sel.options).find(o => o.textContent === 'English Teachers Forum');
    sel.value = etf.value;
    sel.dispatchEvent(new w.Event('change'));
    expect(w.document.getElementById('regFullName').value).toBe('English Teachers Forum');
    expect(Array.from(sel.options).some(o => o.textContent === 'Other – Enter Organization Name')).toBe(true);
    type(w, 'regContactName', 'Forum Secretary');
    type(w, 'regContactEmail', 'etf.secretary@example.invalid');
    submit(w, 'registerForm');
    await settle();
    expect(w.document.getElementById('registerError').textContent).toBe('');
    expect(visible(w, 'registerDone')).toBe(true);

    // 2. Platform administrator approves
    w = openPage(backend, {});
    await settle();
    w.document.getElementById('platformLink').click();
    type(w, 'pEmail', backend.platformAdmin.email);
    type(w, 'pPassword', backend.platformAdmin.password);
    submit(w, 'platformForm');
    await settle();
    expect(visible(w, 'homeCard')).toBe(true);
    expect(visible(w, 'panelRequests')).toBe(true);
    const approve = Array.from(w.document.querySelectorAll('#requestsList button')).find(b => b.textContent === 'Approve and set up');
    approve.click();
    await settle();
    const link = w.document.querySelector('#requestsList code').textContent;
    expect(link).toMatch(/\?org=ETF&activate=[0-9a-f]{64}$/);

    // 3. Contact opens the activation link, sets a password and signs in
    const token = /activate=([0-9a-f]+)/.exec(link)[1];
    w = openPage(backend, { orgCode: 'ETF', activateToken: token });
    await settle();
    expect(w.document.getElementById('orgTitle').textContent).toBe('English Teachers Forum Talent Test');
    expect(visible(w, 'activateCard')).toBe(true);
    type(w, 'actPassword', 'etf-strong-passphrase');
    type(w, 'actPassword2', 'etf-strong-passphrase');
    submit(w, 'activateForm');
    await settle();
    expect(visible(w, 'loginCard')).toBe(true);
    expect(w.document.getElementById('email').value).toBe('etf.secretary@example.invalid');
    type(w, 'password', 'etf-strong-passphrase');
    submit(w, 'staffForm');
    await settle();
    expect(visible(w, 'homeCard')).toBe(true);
    const tabs = Array.from(w.document.querySelectorAll('#homeTabs button')).map(b => b.textContent);
    expect(tabs).toEqual(['Profile', 'Users', 'Students', 'Import', 'Question bank', 'Question papers', 'Examinations', 'Activity & integrity', 'Results', 'Interviews', 'Certificates', 'Communication', 'Reports', 'Archive', 'My account']);
    expect(w.document.body.textContent).not.toMatch(/Mathematics/);

    // 4. Add a district administrator through the Users screen
    Array.from(w.document.querySelectorAll('#homeTabs button')).find(b => b.textContent === 'Users').click();
    await settle();
    type(w, 'userName', 'North Admin');
    type(w, 'userEmail', 'north.etf@example.invalid');
    const role = w.document.getElementById('userRole');
    role.value = 'DISTRICT_ADMIN';
    role.dispatchEvent(new w.Event('change'));
    await settle();
    const dSel = w.document.getElementById('userDistrict');
    dSel.value = Array.from(dSel.options).find(o => o.textContent === 'North District').value;
    submit(w, 'userForm');
    await settle();
    expect(visible(w, 'userLinkBox')).toBe(true);
    expect(w.document.getElementById('usersList').textContent).toContain('North Admin');
    expect(w.document.getElementById('usersList').textContent).toContain('District administrator');
  });

  test('a student sees only the student login, branded for their organisation', async () => {
    const backend = bootPlatform();
    const w = openPage(backend, { orgCode: 'BETA' });
    await settle();
    expect(w.document.getElementById('orgTitle').textContent).toBe('BETA Test Organisation Talent Test');
    type(w, 'regNo', backend.orgs.BETA.student.regNo);
    type(w, 'pin', backend.orgs.BETA.student.pin);
    submit(w, 'studentForm');
    await settle();
    expect(visible(w, 'homeCard')).toBe(true);
    const tabs = Array.from(w.document.querySelectorAll('#homeTabs button')).map(b => b.textContent);
    expect(tabs).toEqual(['My tests', 'My results', 'My certificates', 'My account']);
  });

  test('an organisation administrator registers a student through the form and a PIN slip prints', async () => {
    const backend = bootPlatform();
    const { ctx } = backend;
    const pt = ctx.api('auth.loginPlatform', backend.platformAdmin).data.token;
    ctx.api('platform.geo.import', { csv: 'district_code,district_name,mandal_code,mandal_name,udise_code,school_name\nD01,North District,M01,Hill Mandal,28111111111,Hill School' }, pt);
    const w = openPage(backend, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', backend.orgs.ALPHA.admin.email);
    type(w, 'password', backend.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    Array.from(w.document.querySelectorAll('#homeTabs button')).find(b => b.textContent === 'Students').click();
    await settle();
    const pick = (id, text) => { const sel = w.document.getElementById(id); sel.value = Array.from(sel.options).find(o => o.textContent === text).value; sel.dispatchEvent(new w.Event('change')); };
    pick('asDistrict', 'North District'); await settle();
    pick('asMandal', 'Hill Mandal'); await settle();
    pick('asSchool', 'Hill School'); await settle();
    pick('asGuide', '+ Add new guide teacher');
    w.document.getElementById('asClass').value = '8';
    type(w, 'asName', 'Ravi Kumar');
    type(w, 'asGuardianName', 'Suresh');
    type(w, 'asGuardianMobile', '9848011111');
    type(w, 'asGuideName', 'Lakshmi Devi');
    type(w, 'asGuideMobile', '9440022222');
    type(w, 'asGuideSubject', 'Science');
    submit(w, 'addStudentForm');
    await settle(12);
    expect(w.printed).toHaveLength(1);
    expect(w.printed[0]).toContain('ALPHA000001');
    expect(w.printed[0]).toMatch(/PIN: \d{6}/);
    expect(w.document.getElementById('studentsList').textContent).toContain('Ravi Kumar');
    expect(w.document.getElementById('studentsList').textContent).toContain('Lakshmi Devi');
  });

  test('question bank: create a question, set its key, and only a second administrator can confirm it', async () => {
    const backend = bootPlatform();
    const { ctx } = backend;
    const t = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: backend.orgs.ALPHA.admin.email, password: backend.orgs.ALPHA.admin.password }).data.token;
    const c = ctx.api('users.create', { name: 'Second', email: 'second@example.invalid', assignment: { role_code: 'ORG_ADMIN' } }, t);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(c.data.activation.link)[1], password: 'second-passphrase' });

    async function signIn(email, password) {
      const w = openPage(backend, { orgCode: 'ALPHA' });
      await settle();
      w.document.getElementById('tabStaff').click();
      type(w, 'email', email); type(w, 'password', password);
      submit(w, 'staffForm');
      await settle();
      Array.from(w.document.querySelectorAll('#homeTabs button')).find(b => b.textContent === 'Question bank').click();
      await settle();
      return w;
    }

    let w = await signIn(backend.orgs.ALPHA.admin.email, backend.orgs.ALPHA.admin.password);
    w.document.getElementById('bkNew').click();
    type(w, 'qSubject', 'Science'); w.document.getElementById('qClass').value = '8';
    type(w, 'qMarks', '1'); type(w, 'qTime', '60');
    type(w, 'qStem', 'Which travels fastest?');
    const opts = w.document.querySelectorAll('#qOptions textarea');
    ['Light', 'Sound', 'Car', 'Bird'].forEach((v, i) => { opts[i].value = v; });
    submit(w, 'qForm');
    await settle(12);
    expect(w.document.getElementById('bankList').textContent).toContain('Which travels fastest?');
    expect(w.document.getElementById('keyState').textContent).toBe('Key missing');
    w.document.querySelector('#keyOptions input[value="A"]').checked = true;
    type(w, 'keyExplanation', 'Light is the fastest.');
    submit(w, 'keyForm');
    await settle(12);
    expect(w.document.getElementById('keyState').textContent).toBe('Waiting for second person');
    w.document.getElementById('keyConfirm').click();
    await settle();
    expect(w.document.getElementById('globalMessage').textContent).toMatch(/different person/);

    w = await signIn('second@example.invalid', 'second-passphrase');
    w.document.querySelector('#bankList button').click();
    await settle(12);
    w.document.getElementById('keyConfirm').click();
    await settle(12);
    expect(w.document.getElementById('keyState').textContent).toBe('Key confirmed');
  });

  test('live control and the exam screen: entry ON, a student answers with the palette, submits, and sees the mock score', async () => {
    const backend = bootPlatform();
    const { ctx } = backend;
    const PDFB64 = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
    const admin = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: backend.orgs.ALPHA.admin.email, password: backend.orgs.ALPHA.admin.password }).data.token;
    const c = ctx.api('users.create', { name: 'Second', email: 'second@example.invalid', assignment: { role_code: 'ORG_ADMIN' } }, admin);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(c.data.activation.link)[1], password: 'second-passphrase' });
    const second = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'second@example.invalid', password: 'second-passphrase' }).data.token;
    const ids = ['A', 'C'].map((k, i) => {
      const q = ctx.api('questions.create', { question: { question_type: 'MCQ_SINGLE', class: '8', difficulty: 'EASY', marks: 1, expected_time_sec: 60,
        stem_html: 'Question number ' + (i + 1), options: ['p', 'q', 'r', 's'].map(x => ({ option_html: x })), key: { correct_option_labels: [k] } } }, admin).data;
      ctx.api('keys.confirm', { questionId: q.questionId }, second);
      return q.questionId;
    });
    const paper = ctx.api('papers.upload', { meta: { title: 'Practice paper', delivery_mode: 'ONLINE_ITEMS', class: '8', total_questions: 2, max_marks: 2, duration_min: 20 },
      file: { fileName: 'p.pdf', mimeType: 'application/pdf', base64: PDFB64 } }, admin).data;
    ctx.api('papers.setQuestions', { paperId: paper.paperId, items: ids.map(id => ({ question_id: id })) }, admin);
    ctx.Db.forOrg(backend.orgs.ALPHA.org.org_id).table('STUDENTS').update(backend.orgs.ALPHA.student.id, { eligibility_status: 'VERIFIED' }, 'test');
    ctx.Db.reset();
    const exam = ctx.api('exams.create', { exam: { exam_kind: 'MOCK', academic_year: '2031-32', classes: ['8'] } }, admin).data;
    const st = ctx.api('sittings.create', { examId: exam.examId, sitting: { title: 'Practice', duration_min: 20 } }, admin).data;
    ctx.api('sittings.setPaper', { stageId: st.stageId, class: '8', paperId: paper.paperId }, admin);
    ctx.api('exams.publish', { examId: exam.examId }, admin);
    ctx.api('sittings.register', { stageId: st.stageId }, admin);
    ctx.api('sittings.prepare', { stageId: st.stageId }, admin);

    // the administrator switches entry ON from the live control screen
    let w = openPage(backend, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', backend.orgs.ALPHA.admin.email); type(w, 'password', backend.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    const byText = (sel, text) => Array.from(w.document.querySelectorAll(sel)).find(b => b.textContent === text);
    byText('#homeTabs button', 'Examinations').click();
    await settle();
    byText('#panelExams button', 'Open').click();
    await settle(12);
    expect(w.document.getElementById('panelExams').textContent).toContain('1 students registered');
    byText('#panelExams button', 'Live control').click();
    await settle(12);
    expect(w.document.getElementById('panelExams').textContent).toContain('New entry OFF');
    byText('#panelExams button', 'Entry ON').click();
    await settle(12);
    expect(w.document.getElementById('panelExams').textContent).toContain('New entry ON');
    expect(w.document.getElementById('panelExams').textContent).toContain('Sessions RUNNING');

    // the student writes the test
    w = openPage(backend, { orgCode: 'ALPHA' });
    await settle();
    type(w, 'regNo', backend.orgs.ALPHA.student.regNo); type(w, 'pin', backend.orgs.ALPHA.student.pin);
    submit(w, 'studentForm');
    await settle(12);
    const panel = w.document.getElementById('panelTests');
    expect(panel.textContent).toContain('Open now');
    Array.from(panel.querySelectorAll('button')).find(b => b.textContent === 'Start the test').click();
    await settle();
    const agree = w.document.getElementById('examAgree');
    agree.checked = true; agree.dispatchEvent(new w.Event('change'));
    Array.from(panel.querySelectorAll('button')).find(b => b.textContent === 'Begin').click();
    await settle(16);
    expect(visible(w, 'examScreen')).toBe(true);
    expect(w.document.getElementById('examQ').textContent).toContain('Question number 1');
    const pal = () => Array.from(w.document.querySelectorAll('#examPalette button')).map(b => b.className.replace(/\s+/g, ' ').trim());
    expect(pal()).toEqual(['pal seen current', 'pal unseen']);
    w.document.querySelectorAll('#examAnswer .exam-opt')[0].click();       // A for question 1
    expect(pal()[0]).toBe('pal answered current');
    w.document.getElementById('examNext').click();
    expect(w.document.getElementById('examQ').textContent).toContain('Question number 2');
    w.document.getElementById('examReview').click();
    expect(pal()).toEqual(['pal answered', 'pal review current']);
    w.document.querySelectorAll('#examAnswer .exam-opt')[1].click();       // B for question 2 (wrong)
    expect(pal()[1]).toBe('pal review answered-dot current');
    expect(w.document.getElementById('examCounts').textContent).toBe('Answered 2 · Not answered 0 · Not seen 0 · Review 1');
    Array.from(w.document.querySelectorAll('#examSide button')).find(b => b.textContent === 'Submit test').click();
    await settle(16);
    expect(w.document.getElementById('examScreen').textContent).toContain('Your test has been submitted');
    expect(w.document.getElementById('examScreen').textContent).toContain('Score: 1 / 2');
    expect(w.document.getElementById('examScreen').textContent).toContain('Your answer: B · Correct answer: C');
    const ex = ctx.Db.forOrg(backend.orgs.ALPHA.org.org_id).exam(exam.examId);
    const att = ex.table('EXAM_ATTEMPTS').find()[0];
    expect(ex.table('STUDENT_RESPONSES').find({ attempt_id: att.attempt_id }).map(r => [r.latest_answer, r.marked_for_review])).toEqual([['A', false], ['B', true]]);
    const events = ex.table('ACTIVITY_EVENTS').find({ attempt_id: att.attempt_id }).flatMap(e => e.payload.map(x => x.t));
    expect(events).toEqual(expect.arrayContaining(['START', 'Q_ENTER', 'ANSWER', 'NAV', 'REVIEW', 'Q_LEAVE', 'SUBMIT_CLICK']));
  });

  test('activity and integrity: process a sitting, open a flagged student\'s report with charts, and record a committee entry', async () => {
    const { setup, begin, save } = require('../exam-helpers');
    const b = setup({ ready: true, open: true });
    const one = begin(b, 'ALPHA002', '222222');
    const t0 = Date.now() + b.inspect.clock.offsetMs;
    const ev = [{ t: 'START', ts: t0 }, { t: 'Q_ENTER', q: 1, ts: t0 }];
    for (let i = 0; i < 16; i++) { ev.push({ t: 'HIDDEN', q: 1, ts: t0 + 1000 + i * 2000 }); ev.push({ t: 'VISIBLE', q: 1, d: 1000, ts: t0 + 2000 + i * 2000 }); }
    ev.push({ t: 'ANSWER', q: 1, v: 'B', ts: t0 + 40000 }, { t: 'Q_LEAVE', q: 1, d: 45000, ts: t0 + 45000 });
    save(b, one, 1, { 1: { v: 'B' } }, { events: ev });
    b.ctx.api('exam.submit', { examId: b.exam.examId, attemptId: one.start.data.attemptId, sessionKey: one.start.data.sessionKey, seq: 2, answers: {} }, one.token);

    const w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    Array.from(w.document.querySelectorAll('#homeTabs button')).find(x => x.textContent === 'Activity & integrity').click();
    await settle(12);
    const panel = w.document.getElementById('panelActivity');
    const sel = panel.querySelector('select');
    sel.value = sel.options[1].value;
    sel.dispatchEvent(new w.Event('change'));
    await settle(12);
    expect(panel.textContent).toContain('1 submitted · 0 processed');
    Array.from(panel.querySelectorAll('button')).find(x => /^Process activity/.test(x.textContent)).click();
    await settle(20);
    expect(panel.textContent).toContain('1 submitted · 1 processed · 1 with indicators');
    expect(panel.textContent).toContain('The exam page was left 16 times');
    Array.from(panel.querySelectorAll('button')).find(x => x.textContent === 'Activity report').click();
    await settle(12);
    const rep = w.document.getElementById('reportScreen');
    expect(rep.textContent).toContain('Examination activity report');
    expect(rep.textContent).toContain('ALPHA002');
    expect(rep.querySelectorAll('svg.report-chart')).toHaveLength(2);
    expect(rep.textContent).toContain('16 times, 0.3 minPage hidden');
    rep.querySelector('textarea').value = 'Checked with the invigilator.';
    rep.querySelectorAll('select')[1].value = 'CLEARED';
    rep.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle(20);
    expect(w.document.getElementById('reportScreen').textContent).toContain('Checked with the invigilator.');
    expect(w.document.getElementById('reportScreen').textContent).toContain('Cleared');
  });

  test('results: compute, approve and publish from the screen; the student sees marks, ranks and the answers; a withheld result shows only a notice', async () => {
    const { setup, begin, save } = require('../exam-helpers');
    const b = setup({ ready: true, open: true });
    const { ctx } = b;
    const write = (regNo, pin, answers) => {
      const who = begin(b, regNo, pin);
      save(b, who, 1, answers);
      ctx.api('exam.submit', { examId: b.exam.examId, attemptId: who.start.data.attemptId, sessionKey: who.start.data.sessionKey, seq: 2, answers: {} }, who.token);
      return who;
    };
    write('ALPHA001', '123450', { 1: { v: 'A' }, 2: { v: 'B' }, 3: { v: '56' } });
    const s2 = write('ALPHA002', '222222', { 1: { v: 'A' } });
    ctx.api('control.change', { stageId: b.sitting.stageId, session: 'CLOSED', reason: 'Sitting over' }, b.admin);

    let w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    const btn = (root, text) => Array.from(root.querySelectorAll('button')).find(x => x.textContent === text);
    btn(w.document.getElementById('homeTabs'), 'Results').click();
    await settle(12);
    const panel = w.document.getElementById('panelResults');
    const sel = panel.querySelector('select');
    sel.value = b.exam.examId; sel.dispatchEvent(new w.Event('change'));
    await settle(12);
    btn(panel, 'Compute results').click();
    await settle(30);
    expect(panel.textContent).toContain('Draft · current');
    btn(panel, 'Approve').click();
    await settle(20);
    btn(panel, 'Publish to students').click();
    await settle(20);
    expect(panel.textContent).toContain('Published · current');
    btn(panel, 'Merit list').click();
    await settle(20);
    expect(panel.textContent).toContain('ALPHA002 Student');
    expect(panel.querySelector('table').textContent).toMatch(/1ALPHA001/);

    // withhold the second student's result from the activity report
    btn(w.document.getElementById('homeTabs'), 'Activity & integrity').click();
    await settle(12);
    const ap = w.document.getElementById('panelActivity');
    const asel = ap.querySelector('select');
    asel.value = asel.options[1].value; asel.dispatchEvent(new w.Event('change'));
    await settle(12);
    btn(ap, 'Find a student').click();
    await settle(4);
    ap.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle(12);
    Array.from(ap.querySelectorAll('tr')).find(tr => tr.textContent.includes('ALPHA002')).querySelector('button').click();
    await settle(20);
    const rep = w.document.getElementById('reportScreen');
    const form = Array.from(rep.querySelectorAll('form')).find(f => f.textContent.includes('Withhold this result'));
    form.querySelector('textarea').value = 'Answer pattern matches a neighbour; checking.';
    form.dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle(20);
    expect(ctx.api('holds.list', { examId: b.exam.examId }, b.admin).data[0].state).toBe('WITHHELD');

    // students
    w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    type(w, 'regNo', 'ALPHA001'); type(w, 'pin', '123450');
    submit(w, 'studentForm');
    await settle(12);
    btn(w.document.getElementById('homeTabs'), 'My results').click();
    await settle(12);
    const mp = w.document.getElementById('panelMyResults');
    expect(mp.textContent).toContain('6 / 6  (100%)');
    expect(mp.textContent).toContain('Overall rank (class 8)');
    btn(mp, 'My answers and explanations').click();
    await settle(12);
    expect(w.document.getElementById('reportScreen').textContent).toContain('Your answer: 56 · Correct answer: 56');
    expect(w.document.getElementById('reportScreen').textContent).toContain('Because.');

    w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    type(w, 'regNo', 'ALPHA002'); type(w, 'pin', '222222');
    submit(w, 'studentForm');
    await settle(12);
    btn(w.document.getElementById('homeTabs'), 'My results').click();
    await settle(12);
    const mp2 = w.document.getElementById('panelMyResults');
    expect(mp2.textContent).toContain('Your result is withheld while it is verified');
    expect(mp2.textContent).not.toMatch(/neighbour|\d+ \/ 6/);
    expect(s2).toBeTruthy();
  });

  test('interviews: a panel member marks a candidate on the screen; the administrator proposes and approves awards; the student sees the award', async () => {
    const { writtenExam } = require('../exam-helpers');
    const b = writtenExam();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: E, runId }, admin);
    ctx.api('results.publish', { examId: E, runId }, admin);
    ctx.api('shortlist.compute', { examId: E, rule: { topOverall: 1 } }, admin);
    ctx.api('shortlist.approve', { examId: E }, admin);
    const u = ctx.api('users.create', { name: 'Panel Member', email: 'pm@example.invalid', assignment: { role_code: 'EVALUATOR', exam_id: E } }, admin);
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(u.data.activation.link)[1], password: 'panel-member-pass' });
    ctx.api('interviews.setup', { examId: E, criteria: [{ name: 'Concepts', max: 10 }], writtenWeight: 50, interviewWeight: 50 }, admin);
    const ov = ctx.api('interviews.overview', { examId: E }, admin).data;
    ctx.api('interviews.panel', { examId: E, name: 'Panel A', venue: 'Room 4', memberUserIds: [ov.members.find(m => m.name === 'Panel Member').userId] }, admin);
    ctx.api('interviews.allocate', { examId: E, start: '2031-01-10T04:30:00Z', minutesEach: 15 }, admin);
    const btn = (root, text) => Array.from(root.querySelectorAll('button')).find(x => x.textContent === text);

    let w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', 'pm@example.invalid'); type(w, 'password', 'panel-member-pass');
    submit(w, 'staffForm');
    await settle();
    btn(w.document.getElementById('homeTabs'), 'Interviews').click();
    await settle(12);
    const p = w.document.getElementById('panelInterviews');
    const sel = p.querySelector('select');
    sel.value = E; sel.dispatchEvent(new w.Event('change'));
    await settle(12);
    expect(p.textContent).toContain('ALPHA Student (ALPHA001)');
    p.querySelector('form input[type=number]').value = '8';
    p.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle(12);
    expect(p.textContent).toContain('Saved. Your total: 8');

    w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    btn(w.document.getElementById('homeTabs'), 'Interviews').click();
    await settle(12);
    const ap = w.document.getElementById('panelInterviews');
    const asel = ap.querySelector('select');
    asel.value = E; asel.dispatchEvent(new w.Event('change'));
    await settle(12);
    btn(ap, 'Combined result').click();
    await settle(12);
    expect(ap.textContent).toMatch(/1ALPHA001ALPHA StudentDST-ONE100\s*8090/);
    btn(ap, 'Final selection').click();
    await settle(12);
    ap.querySelectorAll('select')[1].value = 'INTERVIEW'; 
    btn(ap, 'Propose').click();
    await settle(12);
    expect(ap.textContent).toContain('First prize');
    btn(ap, 'Approve proposed').click();
    await settle(12);
    expect(ap.textContent).toContain('Approved');

    w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    type(w, 'regNo', 'ALPHA001'); type(w, 'pin', '123450');
    submit(w, 'studentForm');
    await settle(12);
    btn(w.document.getElementById('homeTabs'), 'My results').click();
    await settle(12);
    expect(w.document.getElementById('panelMyResults').textContent).toContain('First prize');
    expect(w.document.getElementById('panelMyResults').textContent).toContain('Room 4');
  });

  test('certificates: prepare, approve and generate from the screen; the student downloads their certificate', async () => {
    const { writtenExam } = require('../exam-helpers');
    const b = writtenExam();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: E, runId }, admin);
    ctx.api('results.publish', { examId: E, runId }, admin);
    ctx.api('certs.templateCreate', { type: 'PARTICIPANT' }, admin);
    ctx.api('certs.signatorySave', { name: 'President Person', designation: 'President', levels: ['ORG'], image: { base64: Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2]).toString('base64') } }, admin);
    const btn = (root, text) => Array.from(root.querySelectorAll('button')).find(x => x.textContent === text || x.textContent.indexOf(text) === 0);

    let w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    btn(w.document.getElementById('homeTabs'), 'Certificates').click();
    await settle(12);
    const p = w.document.getElementById('panelCertificates');
    const sel = p.querySelector('select');
    sel.value = E; sel.dispatchEvent(new w.Event('change'));
    await settle(12);
    btn(p, 'Prepare participation certificates').click();
    await settle(16);
    expect(p.textContent).toContain('Participation certificates · 4');
    expect(p.textContent).toContain('signed by President Person, President');
    btn(p, 'Approve').click();
    await settle(16);
    btn(p, 'Generate PDFs').click();
    await settle(40);
    expect(p.textContent).toContain('4 issued');

    w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    type(w, 'regNo', 'ALPHA001'); type(w, 'pin', '123450');
    submit(w, 'studentForm');
    await settle(12);
    btn(w.document.getElementById('homeTabs'), 'My certificates').click();
    await settle(12);
    const mp = w.document.getElementById('panelMyCertificates');
    expect(mp.textContent).toContain('Certificate no. ALPHA-ORG-T0001-');
    w.URL.createObjectURL = () => 'blob:certificate';
    let downloaded = null;
    w.HTMLAnchorElement.prototype.click = function () { downloaded = this.getAttribute('download'); };
    btn(mp, 'Download PDF').click();
    await settle(12);
    expect(downloaded).toMatch(/^ALPHA-ORG-T0001-\d{6}\.pdf$/);
  });
  test('communication: result emails prepared, confirmed and sent from the screen; a group message is prepared for sharing', async () => {
    const { writtenExam } = require('../exam-helpers');
    const b = writtenExam();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: E, runId }, admin);
    ctx.api('results.publish', { examId: E, runId }, admin);
    const d = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
    d.table('STUDENT_CONTACTS').insert({ student_id: b.orgs.ALPHA.student.id, contact_type: 'GUARDIAN', name: 'Parent', email: 'parent1@example.invalid' }, 'test');
    ctx.Db.reset();
    b.inspect.sentMail.length = 0;
    const btn = (root, text) => Array.from(root.querySelectorAll('button')).find(x => x.textContent === text || x.textContent.indexOf(text) === 0);
    const choose = (sel, match) => { const o = Array.from(sel.options).find(x => x.textContent.indexOf(match) !== -1); sel.value = o.value; sel.dispatchEvent(new sel.ownerDocument.defaultView.Event('change')); };

    const w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    btn(w.document.getElementById('homeTabs'), 'Communication').click();
    await settle(12);
    const p = w.document.getElementById('panelCommunication');
    expect(p.textContent).toContain('With a usable email');
    btn(p, 'Send emails').click();
    await settle(12);
    const sels = p.querySelectorAll('select');
    choose(sels[0], 'Result · Result published');
    choose(sels[1], 'Talent Test');
    btn(p, 'Prepare').click();
    await settle(16);
    expect(p.textContent).toContain('1 email ready to send');
    expect(p.textContent).toContain('No email address');
    expect(p.textContent).toContain('Marks: 6 out of 6');
    btn(p, 'Confirm and queue 1 email').click();
    await settle(16);
    expect(p.textContent).toContain('1 sent');
    expect(b.inspect.sentMail.map(m => m.to)).toEqual(['parent1@example.invalid']);

    ctx.api('groups.save', { name: 'State group', link: 'https://chat.whatsapp.com/AbC123', level: 'STATE', examId: E }, admin);
    btn(p, 'Groups').click();
    await settle(12);
    btn(p, 'Prepare message').click();
    await settle(4);
    choose(p.querySelector('select[aria-label="Template"]'), 'Results published (group)');
    Array.from(p.querySelectorAll('button')).find(x => x.textContent === 'Prepare').click();
    await settle(12);
    expect(p.textContent).toContain('results are published');
    expect(Array.from(p.querySelectorAll('a')).map(a => a.textContent)).toEqual(['Open group', 'Share via WhatsApp']);
  });
  test('reports: show, print and export a merit list; archive: make a verified archive from the screen', async () => {
    const { writtenExam } = require('../exam-helpers');
    const b = writtenExam();
    const { ctx, admin } = b;
    const E = b.exam.examId;
    b.close();
    const runId = b.compute().data.run.runId;
    ctx.api('results.approve', { examId: E, runId }, admin);
    ctx.api('results.publish', { examId: E, runId }, admin);
    const btn = (root, text) => Array.from(root.querySelectorAll('button')).find(x => x.textContent === text);
    const choose = (sel, value) => { sel.value = value; sel.dispatchEvent(new sel.ownerDocument.defaultView.Event('change')); };

    const w = openPage(b, { orgCode: 'ALPHA' });
    await settle();
    w.document.getElementById('tabStaff').click();
    type(w, 'email', b.orgs.ALPHA.admin.email); type(w, 'password', b.orgs.ALPHA.admin.password);
    submit(w, 'staffForm');
    await settle();
    btn(w.document.getElementById('homeTabs'), 'Reports').click();
    await settle(12);
    const p = w.document.getElementById('panelReports');
    choose(p.querySelector('select[aria-label="Report"]'), 'results');
    choose(p.querySelector('select[aria-label="Examination"]'), E);
    btn(p, 'Show').click();
    await settle(12);
    expect(p.textContent).toContain('4 rows');
    expect(p.querySelector('table').textContent).toContain('ALPHA002 Student');
    btn(p, 'Print').click();
    await settle(12);
    expect(w.printed[w.printed.length - 1]).toContain('Results and merit list');
    w.URL.createObjectURL = () => 'blob:report';
    let downloaded = null;
    w.HTMLAnchorElement.prototype.click = function () { downloaded = this.getAttribute('download'); };
    btn(p, 'Excel').click();
    await settle(12);
    expect(downloaded).toMatch(/^results-.*\.xlsx$/);

    btn(w.document.getElementById('homeTabs'), 'Archive').click();
    await settle(12);
    const ap = w.document.getElementById('panelArchive');
    btn(ap, 'Make archive').click();
    await settle(30);
    expect(ap.textContent).toContain('✓ Verified');
    expect(btn(ap, 'Request reset')).toBeTruthy();
  });
});

const { bootPlatform } = require('../harness');

const GEO = [
  'district_code,district_name,mandal_code,mandal_name,udise_code,school_name',
  'D01,North District,M01,Hill Mandal,28111111111,Hill School',
  'D01,North District,M01,Hill Mandal,28111111112,Valley School',
  'D01,North District,M02,River Mandal,28111111113,River School',
  'D02,South District,M03,Coast Mandal,28222222221,Coast School'
].join('\n');

function setup() {
  const b = bootPlatform();
  const { ctx } = b;
  const pt = ctx.api('auth.loginPlatform', b.platformAdmin).data.token;
  ctx.api('platform.geo.import', { csv: GEO }, pt);
  ctx.Db.reset();
  const p = ctx.Db.platform();
  b.s = {
    hill: p.table('SCHOOLS').findOne({ udise_code: '28111111111' }), valley: p.table('SCHOOLS').findOne({ udise_code: '28111111112' }),
    river: p.table('SCHOOLS').findOne({ udise_code: '28111111113' }), coast: p.table('SCHOOLS').findOne({ udise_code: '28222222221' })
  };
  b.admin = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: b.orgs.ALPHA.admin.email, password: b.orgs.ALPHA.admin.password }).data.token;
  b.user = (name, email, assignment) => {
    const c = ctx.api('users.create', { name, email, assignment }, b.admin);
    if (!c.ok) throw new Error(JSON.stringify(c.error));
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(c.data.activation.link)[1], password: 'long-enough-passphrase' });
    return ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email, password: 'long-enough-passphrase' }).data.token;
  };
  b.hillCoord = b.user('Hill Coordinator', 'hill@example.invalid', { role_code: 'SCHOOL_COORDINATOR', school_id: b.s.hill.school_id });
  b.hillMandal = b.user('Hill Mandal Coordinator', 'hillmandal@example.invalid', { role_code: 'MANDAL_COORDINATOR', mandal_id: b.s.hill.mandal_id });
  return b;
}

function student(extra) {
  return Object.assign({
    name: 'Ravi Kumar', class: '8', gender: 'M', date_of_birth: '15/06/2013', guardian_name: 'Suresh Kumar', guardian_relationship: 'FATHER',
    guardian_mobile: '98480 11111', guide_teacher_name: 'Lakshmi Devi', guide_teacher_mobile: '9440022222', guide_teacher_subject: 'Science'
  }, extra);
}

describe('Registering a student', () => {
  test('a school coordinator registers a student with guide teacher and phones; the PIN slip signs the student in', () => {
    const { ctx, hillCoord, s } = setup();
    const res = ctx.api('students.register', student({ school_id: s.hill.school_id, student_mobile: '9000012345' }), hillCoord);
    expect(res.ok).toBe(true);
    expect(res.data.registrationNumber).toBe('ALPHA000001');
    expect(res.data.status).toBe('PENDING_VERIFICATION');
    expect(res.data.slip.pin).toMatch(/^\d{6}$/);
    expect(res.data.slip.loginLink).toMatch(/\?org=ALPHA$/);
    const login = ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: 'ALPHA000001', pin: res.data.slip.pin });
    expect(login.ok).toBe(true);
    const full = ctx.api('students.get', { studentId: res.data.studentId }, hillCoord).data;
    expect(full.guardianMobile).toBe('+919848011111');
    expect(full.studentMobile).toBe('+919000012345');
    expect(full.dateOfBirth).toBe('2013-06-15');
    expect(full.guideTeacher.name).toBe('Lakshmi Devi');
  });

  test('the same guide teacher (matched by mobile) is reused for the next student', () => {
    const { ctx, hillCoord, s } = setup();
    const a = ctx.api('students.register', student({ school_id: s.hill.school_id }), hillCoord).data;
    const b = ctx.api('students.register', student({ school_id: s.hill.school_id, name: 'Sita Devi', gender: 'F' }), hillCoord).data;
    const ga = ctx.api('students.get', { studentId: a.studentId }, hillCoord).data.guideTeacher.id;
    const gb = ctx.api('students.get', { studentId: b.studentId }, hillCoord).data.guideTeacher.id;
    expect(ga).toBe(gb);
    expect(ctx.api('teachers.guideList', { schoolId: s.hill.school_id }, hillCoord).data).toHaveLength(1);
  });

  test('registration outside the coordinator school is refused', () => {
    const { ctx, hillCoord, s } = setup();
    expect(ctx.api('students.register', student({ school_id: s.coast.school_id }), hillCoord).error.code).toBe('SCOPE_DENIED');
  });

  test('missing or wrong details are refused with a clear message', () => {
    const { ctx, hillCoord, s } = setup();
    const err = (extra) => ctx.api('students.register', student(Object.assign({ school_id: s.hill.school_id }, extra)), hillCoord).error;
    expect(err({ guardian_mobile: '' }).message).toMatch(/guardian mobile is required/);
    expect(err({ guardian_mobile: '12345' }).message).toMatch(/guardian mobile is required/);
    expect(err({ class: '13' }).message).toMatch(/Class/);
    expect(err({ date_of_birth: '31/02/2013' }).message).toMatch(/real past date/);
    expect(err({ date_of_birth: '01/01/2099' }).message).toMatch(/real past date/);
    expect(err({ guide_teacher_name: '' }).message).toMatch(/Guide teacher is required/);
    expect(err({ student_mobile: '5555555555' }).message).toMatch(/Student mobile/);
  });

  test('a likely duplicate is registered but held for review, with a warning', () => {
    const { ctx, hillCoord, s } = setup();
    ctx.api('students.register', student({ school_id: s.hill.school_id }), hillCoord);
    const second = ctx.api('students.register', student({ school_id: s.hill.school_id, name: 'ravi  kumar' }), hillCoord).data;
    expect(second.status).toBe('DUPLICATE_REVIEW');
    expect(second.warnings.join(' ')).toMatch(/held for review/);
  });
});

describe('Bulk import', () => {
  const header = 'name,class,gender,date_of_birth,udise_code,student_mobile,guardian_name,guardian_relationship,guardian_mobile,guide_teacher_name,guide_teacher_mobile,guide_teacher_subject';
  test('good rows are registered with PIN slips; bad rows are reported by line and nothing is written for them', () => {
    const { ctx, hillMandal, s } = setup();
    const csv = [header,
      'Anil,7,M,2014-01-02,28111111111,,Raju,FATHER,9848012345,Lakshmi Devi,9440022222,Science',
      '"Bindu, K",7,F,2014-02-03,28111111112,,Ramya,MOTHER,9848012346,Prasad,9440033333,Maths',
      'Chandu,7,M,2014-03-04,28111111111,,Kiran,FATHER,123,Lakshmi Devi,9440022222,Science',
      'Divya,7,F,2014-04-05,28222222221,,Mohan,FATHER,9848012347,Rao,9440044444,Science'
    ].join('\n');
    const res = ctx.api('students.import', { csv }, hillMandal);
    expect(res.ok).toBe(true);
    expect(res.data.registered).toBe(2);
    expect(res.data.slips.map(x => x.registrationNumber)).toEqual(['ALPHA000001', 'ALPHA000002']);
    expect(res.data.slips[1].name).toBe('Bindu, K');
    expect(res.data.errors).toEqual([
      { line: 4, message: expect.stringMatching(/guardian mobile/) },
      { line: 5, message: 'This school is outside your scope' }
    ]);
    ctx.Db.reset();
    const all = ctx.api('students.search', {}, hillMandal).data;
    expect(all.total).toBe(2);
    const login = ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: 'ALPHA000002', pin: res.data.slips[1].pin });
    expect(login.ok).toBe(true);
  });

  test('registration numbers continue across imports and single registrations', () => {
    const { ctx, hillCoord, s } = setup();
    ctx.api('students.register', student({ school_id: s.hill.school_id }), hillCoord);
    const csv = header + '\nAnil,7,M,2014-01-02,28111111111,,Raju,FATHER,9848012345,Lakshmi Devi,9440022222,Science';
    expect(ctx.api('students.import', { csv }, hillCoord).data.slips[0].registrationNumber).toBe('ALPHA000002');
    expect(ctx.api('students.register', student({ school_id: s.hill.school_id, name: 'Third' }), hillCoord).data.registrationNumber).toBe('ALPHA000003');
  });

  test('a missing required column stops the import before anything is written', () => {
    const { ctx, hillCoord } = setup();
    const res = ctx.api('students.import', { csv: 'name,class\nAnil,7' }, hillCoord);
    expect(res.error.message).toMatch(/guardian_name/);
  });
});

describe('Seeing, correcting and verifying students', () => {
  function withStudents(b) {
    const { ctx, admin, s } = b;
    b.ids = {
      hill: ctx.api('students.register', student({ school_id: s.hill.school_id }), admin).data.studentId,
      river: ctx.api('students.register', student({ school_id: s.river.school_id, name: 'River Kid', guide_teacher_mobile: '9440055555', guide_teacher_name: 'River Teacher' }), admin).data.studentId,
      coast: ctx.api('students.register', student({ school_id: s.coast.school_id, name: 'Coast Kid', guide_teacher_mobile: '9440066666', guide_teacher_name: 'Coast Teacher' }), admin).data.studentId
    };
    return b;
  }

  test('each role sees only its own scope', () => {
    const b = withStudents(setup());
    const { ctx, admin, hillCoord, hillMandal } = b;
    expect(ctx.api('students.search', {}, admin).data.total).toBe(4); // 3 here plus the harness sample student
    expect(ctx.api('students.search', {}, hillMandal).data.students.map(x => x.name)).toEqual(['Ravi Kumar']);
    expect(ctx.api('students.search', {}, hillCoord).data.students.map(x => x.name)).toEqual(['Ravi Kumar']);
    expect(ctx.api('students.get', { studentId: b.ids.coast }, hillCoord).error.code).toBe('SCOPE_DENIED');
  });

  test('a guide teacher sees only their own students, with phone numbers masked', () => {
    const b = withStudents(setup());
    const { ctx, s } = b;
    const guide = b.user('River Teacher Login', 'riverteacher@example.invalid', { role_code: 'GUIDE_TEACHER', school_id: s.river.school_id });
    // link the login to the guide teacher record created during registration
    const db = ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
    const loginUser = db.table('USERS').findOne({ email: 'riverteacher@example.invalid' });
    const teacherOfStudent = db.table('STUDENTS').get(b.ids.river).guide_teacher_id;
    db.table('TEACHERS').update(teacherOfStudent, { user_id: loginUser.user_id }, 'test');
    db.table('TEACHERS').find({ user_id: loginUser.user_id }).filter(t => t.teacher_id !== teacherOfStudent).forEach(t => db.table('TEACHERS').update(t.teacher_id, { user_id: '' }, 'test'));
    ctx.Db.reset();
    const token = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'riverteacher@example.invalid', password: 'long-enough-passphrase' }).data.token;
    const res = ctx.api('students.search', {}, token).data;
    expect(res.students.map(x => x.name)).toEqual(['River Kid']);
    expect(res.students[0].guardianMobile).toMatch(/^98•+11$/);
    expect(res.students[0].dateOfBirth).toBe('');
    expect(ctx.api('students.register', student({ school_id: s.river.school_id }), token).error.code).toBe('PERMISSION_DENIED');
  });

  test('only mandal coordinators and above verify; rejecting needs a reason', () => {
    const b = withStudents(setup());
    const { ctx, hillCoord, hillMandal } = b;
    expect(ctx.api('students.verify', { studentIds: [b.ids.hill], decision: 'VERIFIED' }, hillCoord).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('students.verify', { studentIds: [b.ids.hill], decision: 'REJECTED' }, hillMandal).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('students.verify', { studentIds: [b.ids.river], decision: 'VERIFIED' }, hillMandal).error.code).toBe('SCOPE_DENIED');
    expect(ctx.api('students.verify', { studentIds: [b.ids.hill], decision: 'VERIFIED' }, hillMandal).data.updated).toBe(1);
    expect(ctx.api('students.search', { status: 'VERIFIED' }, hillMandal).data.total).toBe(1);
  });

  test('corrections use optimistic locking and re-check every field', () => {
    const b = withStudents(setup());
    const { ctx, hillCoord } = b;
    const before = ctx.api('students.get', { studentId: b.ids.hill }, hillCoord).data;
    expect(ctx.api('students.correct', { studentId: b.ids.hill, changes: { guardian_mobile: '12' }, rowVersion: before.rowVersion }, hillCoord).error.code).toBe('VALIDATION_FAILED');
    const ok = ctx.api('students.correct', { studentId: b.ids.hill, changes: { name: 'Ravi Kumar K', guardian_mobile: '9848099999' }, rowVersion: before.rowVersion }, hillCoord);
    expect(ok.ok).toBe(true);
    expect(ok.data.guardianMobile).toBe('+919848099999');
    expect(ctx.api('students.correct', { studentId: b.ids.hill, changes: { name: 'Stale edit' }, rowVersion: before.rowVersion }, hillCoord).error.code).toBe('VERSION_CONFLICT');
  });

  test('new PIN slips replace old PINs', () => {
    const b = setup();
    const { ctx, hillCoord, s } = b;
    const reg = ctx.api('students.register', student({ school_id: s.hill.school_id }), hillCoord).data;
    const slip = ctx.api('students.issuePins', { studentIds: [reg.studentId] }, hillCoord).data.slips[0];
    expect(slip.pin).not.toBe(reg.slip.pin);
    expect(ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: reg.registrationNumber, pin: reg.slip.pin }).ok).toBe(false);
    expect(ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: reg.registrationNumber, pin: slip.pin }).ok).toBe(true);
  });

  test('another organisation cannot see these students at all', () => {
    const b = withStudents(setup());
    const { ctx, orgs } = b;
    const beta = ctx.api('auth.loginStaff', { orgCode: 'BETA', email: orgs.BETA.admin.email, password: orgs.BETA.admin.password }).data.token;
    expect(ctx.api('students.get', { studentId: b.ids.hill }, beta).error.code).toBe('NOT_FOUND');
    expect(ctx.api('students.search', { text: 'Ravi' }, beta).data.total).toBe(0);
  });
});

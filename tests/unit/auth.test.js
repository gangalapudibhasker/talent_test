const { bootPlatform } = require('../harness');

function api(ctx, action, payload, token) { return ctx.api(action, payload || {}, token); }

describe('Student login (registration number + PIN)', () => {
  test('correct PIN signs in with only student permissions', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.ALPHA.student;
    const res = api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin });
    expect(res.ok).toBe(true);
    expect(res.data.token).toHaveLength(64);
    expect(res.data.me.roles).toEqual(['STUDENT']);
    expect(res.data.me.permissions).toContain('EXAM.TAKE');
    expect(res.data.me.permissions).not.toContain('RESULT.APPROVE');
  });

  test('wrong PIN, unknown number and unknown organisation all give the same message', () => {
    const { ctx, orgs } = bootPlatform();
    const msgs = [
      api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: orgs.ALPHA.student.regNo, pin: '000000' }),
      api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: 'NOPE999', pin: '000000' }),
      api(ctx, 'auth.loginStudent', { orgCode: 'ZZZZ', registrationNumber: 'NOPE999', pin: '000000' })
    ].map(r => [r.ok, r.error.code, r.error.message]);
    expect(new Set(msgs.map(m => JSON.stringify(m))).size).toBe(1);
    expect(msgs[0][1]).toBe('AUTH_FAILED');
  });

  test('a student of one organisation cannot sign in through another organisation', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.ALPHA.student;
    const res = api(ctx, 'auth.loginStudent', { orgCode: 'BETA', registrationNumber: s.regNo, pin: s.pin });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('AUTH_FAILED');
  });

  test('five wrong PINs lock the account for 15 minutes, then it opens again', () => {
    const { ctx, orgs, inspect } = bootPlatform();
    const s = orgs.ALPHA.student;
    for (let i = 0; i < 5; i++) {
      inspect.clock.offsetMs += 61000; // stay under the per-minute login rate limit
      api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: 'wrong' + i });
    }
    inspect.clock.offsetMs += 61000;
    let res = api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin });
    expect(res.error.code).toBe('AUTH_LOCKED');
    inspect.clock.offsetMs += 16 * 60000;
    res = api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin });
    expect(res.ok).toBe(true);
  });

  test('changing the PIN works only with the current PIN', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.ALPHA.student;
    const token = api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin }).data.token;
    expect(api(ctx, 'auth.changeSecret', { current: 'bad', next: '654321' }, token).error.code).toBe('AUTH_FAILED');
    expect(api(ctx, 'auth.changeSecret', { current: s.pin, next: '654321' }, token).ok).toBe(true);
    expect(api(ctx, 'auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: '654321' }).ok).toBe(true);
  });
});

describe('Staff and platform login', () => {
  test('organisation administrator signs in with role ORG_ADMIN', () => {
    const { ctx, orgs } = bootPlatform();
    const res = api(ctx, 'auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password });
    expect(res.ok).toBe(true);
    expect(res.data.me.roles).toEqual(['ORG_ADMIN']);
    expect(res.data.me.permissions).toContain('EXAM.CONTROL');
  });

  test('platform administrator signs in and can view health, but has no organisation', () => {
    const { ctx, platformAdmin } = bootPlatform();
    const res = api(ctx, 'auth.loginPlatform', platformAdmin);
    expect(res.ok).toBe(true);
    expect(res.data.me.orgId).toBeNull();
    const health = api(ctx, 'platform.health', {}, res.data.token);
    expect(health.ok).toBe(true);
    expect(health.data.schemaProblems).toEqual([]);
    expect(health.data.organizations).toBe(2);
  });

  test('when OTP is required, the password alone does not give a session', () => {
    const { ctx, orgs, inspect } = bootPlatform();
    const db = ctx.Db.forOrg(orgs.ALPHA.org.org_id);
    const user = db.table('USERS').findOne({ email: orgs.ALPHA.admin.email });
    db.table('USERS').update(user.user_id, { otp_required: true }, 'test');
    ctx.Db.reset();
    const first = api(ctx, 'auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password });
    expect(first.ok).toBe(true);
    expect(first.data.token).toBeUndefined();
    expect(first.data.otpRequired).toBe(true);
    const code = /code is (\d{6})/.exec(inspect.sentMail[inspect.sentMail.length - 1].body)[1];
    expect(api(ctx, 'auth.verifyOtp', { challengeId: first.data.challengeId, code: '000000' }).ok).toBe(false);
    const second = api(ctx, 'auth.verifyOtp', { challengeId: first.data.challengeId, code });
    expect(second.ok).toBe(true);
    expect(second.data.token).toHaveLength(64);
  });

  test('sessions expire, and logout ends them at once', () => {
    const { ctx, orgs, inspect } = bootPlatform();
    const login = () => api(ctx, 'auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password }).data.token;
    let token = login();
    expect(api(ctx, 'auth.me', {}, token).ok).toBe(true);
    expect(api(ctx, 'auth.logout', {}, token).ok).toBe(true);
    expect(api(ctx, 'auth.me', {}, token).error.code).toBe('AUTH_REQUIRED');
    token = login();
    inspect.clock.offsetMs += 3 * 60 * 60 * 1000; // staff sessions last 2 hours without activity
    expect(api(ctx, 'auth.me', {}, token).error.code).toBe('AUTH_REQUIRED');
  });

  test('passwords and PINs are stored only as salted hashes', () => {
    const { ctx, orgs } = bootPlatform();
    const db = ctx.Db.forOrg(orgs.ALPHA.org.org_id);
    const cred = db.table('STUDENT_CREDENTIALS').findOne({ student_id: orgs.ALPHA.student.id });
    expect(cred.pin_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(cred)).not.toContain(orgs.ALPHA.student.pin + '"');
    const user = db.table('USERS').findOne({ email: orgs.ALPHA.admin.email });
    expect(user.password_hash).not.toBe(orgs.ALPHA.admin.password);
  });
});

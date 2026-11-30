const { bootPlatform } = require('../harness');

describe('API router', () => {
  test('unknown actions are refused', () => {
    const { ctx } = bootPlatform();
    expect(ctx.api('setupPlatform', {}).error.code).toBe('UNKNOWN_ACTION');
    expect(ctx.api('constructor', {}).error.code).toBe('UNKNOWN_ACTION');
  });

  test('protected actions need a valid session; forged tokens are refused', () => {
    const { ctx } = bootPlatform();
    expect(ctx.api('auth.me', {}).error.code).toBe('AUTH_REQUIRED');
    expect(ctx.api('auth.me', {}, 'a'.repeat(64)).error.code).toBe('AUTH_REQUIRED');
    expect(ctx.api('platform.health', {}, 'short').error.code).toBe('AUTH_REQUIRED');
  });

  test('a student cannot call administrator actions, and the denial is audited', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.ALPHA.student;
    const token = ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin }).data.token;
    const res = ctx.api('platform.health', {}, token);
    expect(res.error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('audit.list', {}, token).error.code).toBe('PERMISSION_DENIED');
    ctx.Db.reset();
    const audit = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('AUDIT_LOGS').find({ action: 'platform.health' });
    expect(audit).toHaveLength(1);
    expect(audit[0].result).toBe('PERMISSION_DENIED');
  });

  test('an organisation administrator cannot use platform actions', () => {
    const { ctx, orgs } = bootPlatform();
    const token = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password }).data.token;
    expect(ctx.api('platform.organizations.list', {}, token).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('platform.backup.runNow', {}, token).error.code).toBe('PERMISSION_DENIED');
  });

  test('input is validated before any handler runs', () => {
    const { ctx } = bootPlatform();
    expect(ctx.api('auth.loginStudent', { orgCode: 'ALPHA' }).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: 'x'.repeat(500), pin: '1' }).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('auth.loginStudent', { orgCode: { a: 1 }, registrationNumber: 'x', pin: '1' }).error.code).toBe('VALIDATION_FAILED');
  });

  test('a repeated write with the same clientRequestId returns the first result without running again', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.ALPHA.student;
    const token = ctx.api('auth.loginStudent', { orgCode: 'ALPHA', registrationNumber: s.regNo, pin: s.pin }).data.token;
    const first = ctx.api('auth.changeSecret', { current: s.pin, next: '777777', clientRequestId: 'abc' }, token);
    const second = ctx.api('auth.changeSecret', { current: s.pin, next: '777777', clientRequestId: 'abc' }, token);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
  });

  test('login attempts are rate-limited per account', () => {
    const { ctx, orgs } = bootPlatform();
    const s = orgs.BETA.student;
    let last;
    for (let i = 0; i < 11; i++) last = ctx.api('auth.loginStudent', { orgCode: 'BETA', registrationNumber: s.regNo, pin: 'x' + i });
    expect(last.error.code).toBe('RATE_LIMITED');
  });

  test('unexpected errors return a reference, not internal details', () => {
    const { ctx, orgs } = bootPlatform();
    const token = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password }).data.token;
    const original = ctx.Db.forOrg;
    ctx.Db.forOrg = () => { throw new Error('secret internal detail'); };
    const res = ctx.api('audit.list', {}, token);
    ctx.Db.forOrg = original;
    expect(res.error.code).toBe('INTERNAL');
    expect(res.error.message).not.toContain('secret');
    expect(res.error.message).toContain(res.requestId);
  });

  test('the public organisation profile carries branding only', () => {
    const { ctx } = bootPlatform();
    const res = ctx.api('org.publicProfile', { orgCode: 'beta' });
    expect(res.ok).toBe(true);
    expect(res.data.headerTitle).toBe('BETA Test Organisation Talent Test');
    expect(Object.keys(res.data)).not.toContain('core_file_id');
    expect(JSON.stringify(res.data)).not.toMatch(/file_id|drive/);
  });
});

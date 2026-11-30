const { bootPlatform } = require('../harness');

describe('Scope rules', () => {
  const session = (roles, extra) => Object.assign({ userType: 'STAFF', orgId: 'ORG-A', userId: 'U1', roles }, extra || {});

  test('district administrator reaches only their district, inside their own organisation', () => {
    const { ctx } = bootPlatform();
    const s = session([{ role_code: 'DISTRICT_ADMIN', district_id: 'D1' }]);
    expect(ctx.Authz.canAccessRecord(s, { org_id: 'ORG-A', district_id: 'D1' })).toBe(true);
    expect(ctx.Authz.canAccessRecord(s, { org_id: 'ORG-A', district_id: 'D2' })).toBe(false);
    expect(ctx.Authz.canAccessRecord(s, { org_id: 'ORG-B', district_id: 'D1' })).toBe(false);
    expect(() => ctx.Authz.requireRecord(s, { org_id: 'ORG-A', district_id: 'D2' })).toThrow(/outside your scope/);
  });

  test('guide teacher reaches only their own guided students', () => {
    const { ctx } = bootPlatform();
    const s = session([{ role_code: 'GUIDE_TEACHER' }], { teacherId: 'TCH-1' });
    expect(ctx.Authz.canAccessRecord(s, { org_id: 'ORG-A', guide_teacher_id: 'TCH-1' })).toBe(true);
    expect(ctx.Authz.canAccessRecord(s, { org_id: 'ORG-A', guide_teacher_id: 'TCH-2' })).toBe(false);
  });

  test('student reaches only their own records; platform admin reaches no organisation data', () => {
    const { ctx } = bootPlatform();
    const st = Object.assign(session([{ role_code: 'STUDENT' }]), { userType: 'STUDENT', userId: 'STU-1' });
    expect(ctx.Authz.canAccessRecord(st, { org_id: 'ORG-A', student_id: 'STU-1' })).toBe(true);
    expect(ctx.Authz.canAccessRecord(st, { org_id: 'ORG-A', student_id: 'STU-2' })).toBe(false);
    const pa = { userType: 'PLATFORM', orgId: null, roles: [{ role_code: 'PLATFORM_ADMIN' }] };
    expect(ctx.Authz.canAccessRecord(pa, { org_id: 'ORG-A' })).toBe(false);
  });

  test('every permission code in the seed belongs to a defined role', () => {
    const { ctx } = bootPlatform();
    const roleCodes = new Set(ctx.SEED.roles.map(r => r.role_code));
    ctx.SEED.permissions.forEach(p => expect(roleCodes.has(p.role_code)).toBe(true));
  });

  test('every protected API action names a permission that some role holds', () => {
    const { ctx } = bootPlatform();
    const held = new Set(ctx.SEED.permissions.map(p => p.permission_code));
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../src/backend/Router.gs'), 'utf8');
    const codes = [...src.matchAll(/permission: '([A-Z_.]+)'/g)].map(m => m[1]);
    expect(codes.length).toBeGreaterThan(5);
    codes.forEach(c => expect(held.has(c)).toBe(true));
  });
});

describe('Database rules', () => {
  test('a stale row_version is refused (optimistic locking)', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('STUDENTS');
    const s = t.get(orgs.ALPHA.student.id);
    t.update(s.student_id, { name: 'First edit' }, 'u1', s.row_version);
    expect(() => t.update(s.student_id, { name: 'Second edit' }, 'u2', s.row_version)).toThrow(/changed by someone else/);
    expect(t.get(s.student_id).name).toBe('First edit');
    expect(t.get(s.student_id).row_version).toBe(2);
  });

  test('required columns are enforced and log sheets cannot be edited', () => {
    const { ctx, orgs } = bootPlatform();
    const db = ctx.Db.forOrg(orgs.ALPHA.org.org_id);
    expect(() => db.table('STUDENTS').insert({ name: 'No number', class: '8', school_id: 'S' }, 't')).toThrow(/registration_number is required/);
    const entry = db.table('AUDIT_LOGS').insert({ action: 'TEST', at: new Date().toISOString() }, 't');
    expect(() => db.table('AUDIT_LOGS').update(entry.audit_id, { action: 'EDITED' }, 't')).toThrow(/append-only/);
  });

  test('IDs are prefixed random codes, not row numbers, and duplicates are refused', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('TEACHERS');
    const a = t.insert({ name: 'T one' }, 't');
    expect(a.teacher_id).toMatch(/^TCH-[A-Z2-9]{10}$/);
    expect(() => t.insert({ teacher_id: a.teacher_id, name: 'Copy' }, 't')).toThrow(/Duplicate/);
  });

  test('insertMany writes all rows in one block', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('TEACHERS');
    const rows = t.insertMany([{ name: 'A' }, { name: 'B' }, { name: 'C' }], 't');
    expect(rows).toHaveLength(3);
    expect(t.count()).toBe(3);
    expect(rows.every(r => r.org_id === orgs.ALPHA.org.org_id)).toBe(true);
  });

  test('json, boolean and number columns round-trip', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('CONFIG');
    t.insert({ config_key: 'k1', value: 'v' }, 't');
    const q = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('QUESTION_BANK');
    const row = q.insert({ marks: '4', expected_time_sec: 90 }, 't');
    const back = q.get(row.question_id);
    expect(back.marks).toBe(4);
    expect(back.expected_time_sec).toBe(90);
    const n = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('NOTIFICATIONS');
    const nn = n.insert({ title: 'x', audience_scope: { district_ids: ['D1'] } }, 't');
    expect(n.get(nn.notice_id).audience_scope).toEqual({ district_ids: ['D1'] });
  });
});

describe('Jobs and backup', () => {
  test('backup copies Platform, Core and Comms files into a dated folder and logs the run', () => {
    const { ctx, inspect } = bootPlatform();
    const res = ctx.Jobs.run('nightly-backup', { triggerType: 'MANUAL' });
    expect(res.outcome).toBe('DONE');
    expect(res.processed).toBe(5); // platform + 2 orgs x (core + comms)
    const again = ctx.Jobs.run('nightly-backup', { triggerType: 'MANUAL' });
    expect(again.processed).toBe(0); // already copied today
    ctx.Db.reset();
    expect(ctx.Db.platform().table('JOB_RUNS').count({ job_name: 'nightly-backup' })).toBe(2);
    const copies = [...inspect.files.values()].filter(f => /-CORE-\d{4}-\d{2}-\d{2}$/.test(f.name));
    expect(copies).toHaveLength(2);
  });

  test('a platform administrator can start a backup through the API', () => {
    const { ctx, platformAdmin } = bootPlatform();
    const token = ctx.api('auth.loginPlatform', platformAdmin).data.token;
    const res = ctx.api('platform.backup.runNow', {}, token);
    expect(res.ok).toBe(true);
    expect(res.data.outcome).toBe('DONE');
  });

  test('masterTick refuses to run unless called by its own trigger', () => {
    const { ctx, inspect } = bootPlatform();
    expect(() => ctx.masterTick()).toThrow(/only from its trigger/);
    expect(() => ctx.masterTick({ triggerUid: 'forged' })).toThrow(/only from its trigger/);
    const uid = inspect.triggers[0].getUniqueId();
    expect(Array.isArray(ctx.masterTick({ triggerUid: uid }))).toBe(true);
  });

  test('a failing job is recorded as FAILED and does not throw', () => {
    const { ctx } = bootPlatform();
    ctx.Jobs.register('boom', () => { throw new Error('broken'); });
    const res = ctx.Jobs.run('boom');
    expect(res.outcome).toBe('FAILED');
    expect(res.error).toBe('broken');
  });
});

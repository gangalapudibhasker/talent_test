const { bootPlatform } = require('../harness');

const GEO_CSV = [
  'district_code,district_name,district_name_te,mandal_code,mandal_name,udise_code,school_name,pincode',
  'D01,North District,ఉత్తర జిల్లా,M01,Hill Mandal,28111111111,"Govt High School, Hill",530001',
  'D01,North District,,M01,Hill Mandal,28111111112,Model Secondary School,530001',
  'D01,North District,,M02,River Mandal,28111111113,River School,530002',
  'D02,South District,,M03,Coast Mandal,28222222221,Coast School,530003'
].join('\n');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000000200015e2c6d0a0000000049454e44ae426082', 'hex').toString('base64');

function login(ctx, orgCode, email, password) {
  const r = ctx.api('auth.loginStaff', { orgCode, email, password });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.data.token;
}

function boot() {
  const b = bootPlatform();
  b.platformToken = b.ctx.api('auth.loginPlatform', b.platformAdmin).data.token;
  const imp = b.ctx.api('platform.geo.import', { csv: GEO_CSV }, b.platformToken);
  if (!imp.ok) throw new Error(JSON.stringify(imp.error));
  b.ctx.Db.reset();
  const p = b.ctx.Db.platform();
  b.geo = {
    d1: p.table('DISTRICTS').findOne({ district_code: 'D01' }), d2: p.table('DISTRICTS').findOne({ district_code: 'D02' }),
    m1: p.table('MANDALS').findOne({ mandal_code: 'M01' }), m3: p.table('MANDALS').findOne({ mandal_code: 'M03' }),
    s1: p.table('SCHOOLS').findOne({ udise_code: '28111111111' }), s4: p.table('SCHOOLS').findOne({ udise_code: '28222222221' })
  };
  return b;
}

function register(ctx, extra) {
  return ctx.api('org.requestRegistration', Object.assign({
    contact_name: 'Forum Secretary', contact_email: 'secretary@example.invalid', contact_mobile: '98480 12345'
  }, extra));
}

describe('Organisation registration: ready-made choices and Other', () => {
  test('the public form lists the nine presets and the Other option, in order', () => {
    const { ctx } = boot();
    const res = ctx.api('org.presets', {});
    expect(res.ok).toBe(true);
    expect(res.data).toHaveLength(10);
    expect(res.data[0].displayName).toBe('Andhra Pradesh Mathematics Forum');
    expect(res.data[9].isOther).toBe(true);
  });

  test('choosing a preset fills the name, short name and subject', () => {
    const { ctx } = boot();
    const bsf = ctx.api('org.presets', {}).data.find(p => p.suggestedShortName === 'BSF');
    const res = register(ctx, { preset_id: bsf.presetId });
    expect(res.ok).toBe(true);
    const req = ctx.Db.platform().table('ORG_REGISTRATION_REQUESTS').get(res.data.requestId);
    expect(req.full_name).toBe('Biological Science Forum');
    expect(req.short_name).toBe('BSF');
    expect(req.subject_discipline).toBe('Biological Science');
    expect(req.contact_mobile).toBe('+919848012345');
  });

  test('Other accepts any organisation name typed by the administrator', () => {
    const { ctx } = boot();
    const other = ctx.api('org.presets', {}).data.find(p => p.isOther);
    const res = register(ctx, { preset_id: other.presetId, full_name: 'AP Social Studies Teachers Forum', short_name: 'APSSTF',
      subject_discipline: 'Social Studies', org_type: 'SUBJECT_FORUM' });
    expect(res.ok).toBe(true);
    expect(ctx.Db.platform().table('ORG_REGISTRATION_REQUESTS').get(res.data.requestId).full_name).toBe('AP Social Studies Teachers Forum');
    expect(register(ctx, { preset_id: other.presetId, short_name: 'XYZ' }).error.code).toBe('VALIDATION_FAILED');
  });

  test('look-alike names are flagged as possible duplicates, including abbreviations', () => {
    const { ctx } = boot();
    register(ctx, { full_name: 'Andhra Pradesh Mathematics Forum', short_name: 'APMF' });
    const second = register(ctx, { full_name: 'A.P. Mathematics Forum', short_name: 'APMF2', contact_email: 'other@example.invalid' });
    expect(second.data.possibleDuplicates).toBe(1);
    const third = register(ctx, { full_name: 'Hindi Teachers Forum', short_name: 'HTF', contact_email: 'h@example.invalid' });
    expect(third.data.possibleDuplicates).toBe(0);
  });

  test('a logo must really be a PNG or JPG', () => {
    const { ctx } = boot();
    const bad = register(ctx, { full_name: 'Logo Test Forum', short_name: 'LTF', logo: { mimeType: 'image/png', base64: Buffer.from('not an image').toString('base64') } });
    expect(bad.error.code).toBe('VALIDATION_FAILED');
    const good = register(ctx, { full_name: 'Logo Test Forum', short_name: 'LTF', logo: { mimeType: 'image/png', base64: PNG } });
    expect(good.ok).toBe(true);
  });
});

describe('Approval and automatic setup', () => {
  test('approving creates a complete, active organisation and sends an activation link', () => {
    const { ctx, platformToken, inspect } = boot();
    const req = register(ctx, { full_name: 'English Teachers Forum', short_name: 'ETF', logo: { mimeType: 'image/png', base64: PNG } }).data;
    const res = ctx.api('platform.requests.approve', { requestId: req.requestId }, platformToken);
    expect(res.ok).toBe(true);
    expect(res.data.steps.every(s => s.state === 'DONE')).toBe(true);
    expect(res.data.activation.link).toMatch(/\?org=ETF&activate=[0-9a-f]{64}$/);
    expect(res.data.activation.emailSent).toBe(true);
    const org = ctx.Db.platform().table('ORGANIZATIONS').get(res.data.orgId);
    expect(org.status).toBe('ACTIVE');
    expect(org.logo_file_id).toBeTruthy();
    expect(Object.keys(org.drive_folders)).toEqual(expect.arrayContaining(['backups', 'archives', 'pdf-library', 'question-papers', 'branding']));
    expect(ctx.Db.forOrg(org.org_id).table('CONFIG').get('response_sheet_release').value).toBe('AFTER_ALL_SLOTS_AND_KEY');
    const mail = inspect.sentMail[inspect.sentMail.length - 1];
    expect(mail.to).toBe('secretary@example.invalid');
    expect(mail.body).not.toMatch(/password:/i);
    expect(ctx.api('platform.requests.approve', { requestId: req.requestId }, platformToken).error.code).toBe('INVALID_STATE');
  });

  test('the activation link sets the password once, then signs in normally', () => {
    const { ctx, platformToken } = boot();
    const req = register(ctx, { full_name: 'Telugu Teachers Forum', short_name: 'TTF' }).data;
    const link = ctx.api('platform.requests.approve', { requestId: req.requestId }, platformToken).data.activation.link;
    const token = /activate=([0-9a-f]+)/.exec(link)[1];
    expect(ctx.api('auth.activate', { orgCode: 'TTF', token, password: 'short' }).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('auth.activate', { orgCode: 'TTF', token, password: 'a-strong-passphrase' }).ok).toBe(true);
    expect(ctx.api('auth.activate', { orgCode: 'TTF', token, password: 'another-passphrase' }).error.code).toBe('ACTIVATION_INVALID');
    const me = ctx.api('auth.me', {}, login(ctx, 'TTF', 'secretary@example.invalid', 'a-strong-passphrase'));
    expect(me.data.roles).toEqual(['ORG_ADMIN']);
  });

  test('activation links expire', () => {
    const { ctx, platformToken, inspect } = boot();
    const req = register(ctx, { full_name: 'Physical Science Forum', short_name: 'PSF' }).data;
    const link = ctx.api('platform.requests.approve', { requestId: req.requestId }, platformToken).data.activation.link;
    inspect.clock.offsetMs += 73 * 3600000;
    expect(ctx.api('auth.activate', { orgCode: 'PSF', token: /activate=([0-9a-f]+)/.exec(link)[1], password: 'a-strong-passphrase' }).error.code).toBe('ACTIVATION_INVALID');
  });

  test('if setup stops halfway, nobody can sign in, and resuming finishes it without duplicating files', () => {
    const { ctx, platformToken, inspect } = boot();
    const req = register(ctx, { full_name: 'Hindi Teachers Forum', short_name: 'HTF' }).data;
    const realCreate = ctx.Schema.createFile;
    let calls = 0;
    ctx.Schema.createFile = function (kind, title, folder) {
      if (kind === 'COMMS' && calls++ === 0) throw new Error('Drive is busy');
      return realCreate(kind, title, folder);
    };
    const first = ctx.api('platform.requests.approve', { requestId: req.requestId }, platformToken);
    expect(first.error.code).toBe('PROVISIONING_FAILED');
    ctx.Db.reset();
    const org = ctx.Db.platform().table('ORGANIZATIONS').findOne({ org_code: 'HTF' });
    expect(org.status).toBe('PROVISIONING');
    expect(ctx.api('org.publicProfile', { orgCode: 'HTF' }).ok).toBe(false);
    const resumed = ctx.api('platform.organizations.resume', { orgId: org.org_id }, platformToken);
    expect(resumed.ok).toBe(true);
    expect(resumed.data.steps.every(s => s.state === 'DONE')).toBe(true);
    ctx.Db.reset();
    expect(ctx.Db.platform().table('ORGANIZATIONS').get(org.org_id).status).toBe('ACTIVE');
    expect([...inspect.files.values()].filter(f => f.name === 'HTF Core').length).toBe(1);
    expect(ctx.Db.platform().table('ORG_REGISTRATION_REQUESTS').get(req.requestId).state).toBe('APPROVED');
  });

  test('rejection needs a reason and tells the contact', () => {
    const { ctx, platformToken, inspect } = boot();
    const req = register(ctx, { full_name: 'Some Forum', short_name: 'SOME' }).data;
    expect(ctx.api('platform.requests.reject', { requestId: req.requestId, reason: '' }, platformToken).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('platform.requests.reject', { requestId: req.requestId, reason: 'Duplicate of an existing forum' }, platformToken).ok).toBe(true);
    expect(inspect.sentMail[inspect.sentMail.length - 1].body).toContain('Duplicate of an existing forum');
  });

  test('only the platform administrator can approve', () => {
    const { ctx, orgs } = boot();
    const req = register(ctx, { full_name: 'Some Forum', short_name: 'SOME' }).data;
    const t = login(ctx, 'ALPHA', orgs.ALPHA.admin.email, orgs.ALPHA.admin.password);
    expect(ctx.api('platform.requests.approve', { requestId: req.requestId }, t).error.code).toBe('PERMISSION_DENIED');
  });
});

describe('Organisation profile and branding', () => {
  test('the organisation administrator edits names and colours; headings follow at once', () => {
    const { ctx, orgs } = boot();
    const t = login(ctx, 'ALPHA', orgs.ALPHA.admin.email, orgs.ALPHA.admin.password);
    expect(ctx.api('org.profile.update', { patch: { primary_colour: 'blue' } }, t).error.code).toBe('VALIDATION_FAILED');
    expect(ctx.api('org.profile.update', { patch: { org_code: 'NEW' } }, t).error.code).toBe('VALIDATION_FAILED');
    const res = ctx.api('org.profile.update', { patch: { full_name: 'Alpha Science Forum', full_name_te: 'ఆల్ఫా ఫోరం', primary_colour: '#2E7D32' } }, t);
    expect(res.ok).toBe(true);
    const pub = ctx.api('org.publicProfile', { orgCode: 'ALPHA' }).data;
    expect(pub.headerTitle).toBe('Alpha Science Forum Talent Test');
    expect(pub.primaryColour).toBe('#2E7D32');
  });

  test('a district administrator cannot change organisation settings', () => {
    const { ctx, orgs } = boot();
    const t = login(ctx, 'ALPHA', orgs.ALPHA.districtAdmin.email, orgs.ALPHA.districtAdmin.password);
    expect(ctx.api('org.profile.update', { patch: { full_name: 'Hijack' } }, t).error.code).toBe('PERMISSION_DENIED');
  });

  test('logo upload is stored in the organisation folder and served on the login screen', () => {
    const { ctx, orgs } = boot();
    const t = login(ctx, 'ALPHA', orgs.ALPHA.admin.email, orgs.ALPHA.admin.password);
    expect(ctx.api('org.logo.upload', { logo: { mimeType: 'image/png', base64: PNG } }, t).ok).toBe(true);
    const logo = ctx.api('org.logo', { orgCode: 'ALPHA' });
    expect(logo.data.base64).toBe(PNG);
    expect(ctx.api('org.logo', { orgCode: 'BETA' }).ok).toBe(false);
  });
});

describe('Master geography', () => {
  test('CSV import creates districts, mandals and schools, and a second import changes nothing', () => {
    const { ctx, platformToken } = boot();
    expect(ctx.api('platform.geo.counts', {}, platformToken).data).toEqual({ districts: 2, mandals: 3, schools: 4 });
    const again = ctx.api('platform.geo.import', { csv: GEO_CSV }, platformToken).data;
    expect(again).toMatchObject({ districtsAdded: 0, mandalsAdded: 0, schoolsAdded: 0, updated: 0, errors: [] });
    ctx.Db.reset();
    expect(ctx.Db.platform().table('SCHOOLS').findOne({ udise_code: '28111111111' }).school_name).toBe('Govt High School, Hill');
  });

  test('bad rows are reported by line and the good rows are still imported', () => {
    const { ctx, platformToken } = boot();
    const csv = 'district_code,district_name,mandal_name,udise_code,school_name\nD03,East,East Mandal,123,Bad School\nD03,East,East Mandal,28333333331,Good School';
    const res = ctx.api('platform.geo.import', { csv }, platformToken).data;
    expect(res.errors).toEqual([{ line: 2, message: 'udise_code must have 11 digits' }]);
    expect(res.schoolsAdded).toBe(1);
  });

  test('staff can browse districts, mandals and schools; only the platform administrator can import', () => {
    const { ctx, orgs, geo } = boot();
    const t = login(ctx, 'ALPHA', orgs.ALPHA.admin.email, orgs.ALPHA.admin.password);
    expect(ctx.api('geo.districts', {}, t).data.map(d => d.code)).toEqual(['D01', 'D02']);
    expect(ctx.api('geo.mandals', { districtId: geo.d1.district_id }, t).data).toHaveLength(2);
    expect(ctx.api('geo.schools', { mandalId: geo.m1.mandal_id }, t).data).toHaveLength(2);
    expect(ctx.api('platform.geo.import', { csv: GEO_CSV }, t).error.code).toBe('PERMISSION_DENIED');
  });

  test('CSV parser handles quotes, commas and line breaks inside fields', () => {
    const { ctx } = boot();
    expect(ctx.Geography.parseCsv('a,b\r\n"x, ""y""","line1\nline2"\n')).toEqual([['a', 'b'], ['x, "y"', 'line1\nline2']]);
  });
});

describe('Users and roles: who may appoint whom', () => {
  function setup() {
    const b = boot();
    const { ctx } = b;
    b.orgAdmin = login(ctx, 'ALPHA', b.orgs.ALPHA.admin.email, b.orgs.ALPHA.admin.password);
    const created = ctx.api('users.create', { name: 'North Admin', email: 'north@example.invalid', assignment: { role_code: 'DISTRICT_ADMIN', district_id: b.geo.d1.district_id } }, b.orgAdmin);
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    const token = /activate=([0-9a-f]+)/.exec(created.data.activation.link)[1];
    ctx.api('auth.activate', { orgCode: 'ALPHA', token, password: 'north-passphrase' });
    b.northAdmin = login(ctx, 'ALPHA', 'north@example.invalid', 'north-passphrase');
    return b;
  }

  test('a district administrator can appoint a school coordinator in their own district only', () => {
    const { ctx, northAdmin, geo } = setup();
    expect(ctx.api('users.create', { name: 'Hill Coordinator', email: 'hill@example.invalid', assignment: { role_code: 'SCHOOL_COORDINATOR', school_id: geo.s1.school_id } }, northAdmin).ok).toBe(true);
    expect(ctx.api('users.create', { name: 'Coast Coordinator', email: 'coast@example.invalid', assignment: { role_code: 'SCHOOL_COORDINATOR', school_id: geo.s4.school_id } }, northAdmin).error.code).toBe('SCOPE_DENIED');
  });

  test('a district administrator cannot appoint organisation or district administrators', () => {
    const { ctx, northAdmin, geo } = setup();
    expect(ctx.api('users.create', { name: 'X', email: 'x@example.invalid', assignment: { role_code: 'ORG_ADMIN' } }, northAdmin).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('users.create', { name: 'Y', email: 'y@example.invalid', assignment: { role_code: 'DISTRICT_ADMIN', district_id: geo.d1.district_id } }, northAdmin).error.code).toBe('PERMISSION_DENIED');
    expect(ctx.api('users.create', { name: 'Z', email: 'z@example.invalid', assignment: { role_code: 'STUDENT' } }, northAdmin).error.code).toBe('VALIDATION_FAILED');
  });

  test('roles need the right scope, and the scope is filled in from the school', () => {
    const { ctx, orgAdmin, geo } = setup();
    expect(ctx.api('users.create', { name: 'M', email: 'm@example.invalid', assignment: { role_code: 'MANDAL_COORDINATOR' } }, orgAdmin).error.code).toBe('VALIDATION_FAILED');
    const res = ctx.api('users.create', { name: 'Guide One', email: 'guide@example.invalid', mobile: '9000000001', assignment: { role_code: 'GUIDE_TEACHER', school_id: geo.s1.school_id } }, orgAdmin);
    expect(res.ok).toBe(true);
    ctx.Db.reset();
    const db = ctx.Db.forOrg(ctx.Db.platform().table('ORGANIZATIONS').findOne({ org_code: 'ALPHA' }).org_id);
    const role = db.table('USER_ROLES').findOne({ user_id: res.data.userId });
    expect(role.district_id).toBe(geo.d1.district_id);
    expect(role.mandal_id).toBe(geo.m1.mandal_id);
    const teacher = db.table('TEACHERS').findOne({ user_id: res.data.userId });
    expect(teacher.is_guide_teacher).toBe(true);
  });

  test('a district administrator sees only users of their district', () => {
    const { ctx, orgAdmin, northAdmin, geo } = setup();
    ctx.api('users.create', { name: 'Coast Coordinator', email: 'coast@example.invalid', assignment: { role_code: 'SCHOOL_COORDINATOR', school_id: geo.s4.school_id } }, orgAdmin);
    ctx.api('users.create', { name: 'Hill Coordinator', email: 'hill@example.invalid', assignment: { role_code: 'SCHOOL_COORDINATOR', school_id: geo.s1.school_id } }, orgAdmin);
    ctx.Db.reset();
    const names = ctx.api('users.list', {}, northAdmin).data.map(u => u.name);
    expect(names).toContain('Hill Coordinator');
    expect(names).not.toContain('Coast Coordinator');
    expect(names).not.toContain('ALPHA Admin');
    expect(ctx.api('users.list', {}, orgAdmin).data.map(u => u.name)).toEqual(expect.arrayContaining(['Coast Coordinator', 'Hill Coordinator', 'ALPHA Admin']));
  });

  test('the last organisation administrator cannot be removed or deactivated', () => {
    const { ctx, orgAdmin, orgs } = setup();
    const users = ctx.api('users.list', {}, orgAdmin).data;
    const admin = users.find(u => u.email === orgs.ALPHA.admin.email);
    expect(ctx.api('users.revokeRole', { assignmentId: admin.roles[0].assignmentId }, orgAdmin).error.code).toBe('LAST_ORG_ADMIN');
    expect(ctx.api('users.setActive', { userId: admin.userId, active: false }, orgAdmin).error.code).toBe('NOT_ALLOWED'); // own account
  });

  test('a deactivated user cannot sign in, and a reset link works', () => {
    const { ctx, orgAdmin } = setup();
    const north = ctx.api('users.list', {}, orgAdmin).data.find(u => u.email === 'north@example.invalid');
    expect(ctx.api('users.setActive', { userId: north.userId, active: false }, orgAdmin).ok).toBe(true);
    expect(ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'north@example.invalid', password: 'north-passphrase' }).error.code).toBe('AUTH_FAILED');
    ctx.api('users.setActive', { userId: north.userId, active: true }, orgAdmin);
    const reset = ctx.api('users.sendReset', { userId: north.userId }, orgAdmin).data.activation.link;
    ctx.api('auth.activate', { orgCode: 'ALPHA', token: /activate=([0-9a-f]+)/.exec(reset)[1], password: 'brand-new-passphrase' });
    expect(ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: 'north@example.invalid', password: 'brand-new-passphrase' }).ok).toBe(true);
  });

  test('another organisation administrator never sees these users', () => {
    const { ctx, orgs } = setup();
    const beta = login(ctx, 'BETA', orgs.BETA.admin.email, orgs.BETA.admin.password);
    const names = ctx.api('users.list', {}, beta).data.map(u => u.email);
    expect(names).not.toContain('north@example.invalid');
    expect(names.every(e => e.startsWith('beta'))).toBe(true);
  });
});

describe('Examination titles', () => {
  test('title is built from the organisation name and academic year in English, Telugu and Hindi', () => {
    const { ctx } = boot();
    const t = ctx.Titles.generate({ full_name: 'English Teachers Forum', full_name_te: 'ఇంగ్లీష్ టీచర్స్ ఫోరం', full_name_hi: '' }, '2026-27');
    expect(t.en).toBe('English Teachers Forum Talent Test 2026–27');
    expect(t.te).toBe('ఇంగ్లీష్ టీచర్స్ ఫోరం టాలెంట్ టెస్ట్ 2026–27');
    expect(t.hi).toBe('');
    expect(() => ctx.Titles.generate({ full_name: 'X' }, '2026-28')).toThrow(/follow/);
    expect(() => ctx.Titles.generate({ full_name: 'X' }, 'next year')).toThrow(/YYYY/);
  });

  test('an edited title is kept, and a published title never changes', () => {
    const { ctx } = boot();
    const org = { full_name: 'Telugu Teachers Forum' };
    expect(ctx.Titles.effective({ academic_year: '2026-27' }, org)).toBe('Telugu Teachers Forum Talent Test 2026–27');
    expect(ctx.Titles.effective({ academic_year: '2026-27', title_custom: 'State Level Telugu Talent Test' }, org)).toBe('State Level Telugu Talent Test');
    expect(ctx.Titles.effective({ academic_year: '2027-28', title_locked_at: 'x', title_final: 'Locked title' }, { full_name: 'Renamed' })).toBe('Locked title');
  });

  test('organisation administrators can preview the title through the API', () => {
    const { ctx, orgs } = boot();
    const t = login(ctx, 'ALPHA', orgs.ALPHA.admin.email, orgs.ALPHA.admin.password);
    expect(ctx.api('titles.preview', { academicYear: '2026-27' }, t).data.en).toBe('ALPHA Test Organisation Talent Test 2026–27');
  });
});

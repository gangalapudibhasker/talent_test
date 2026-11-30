const { loadApp, bootPlatform } = require('../harness');

describe('Platform setup', () => {
  test('creates the Platform file with every sheet, the seed data and one administrator', () => {
    const { ctx, inspect } = loadApp();
    const res = ctx.setupPlatform();
    expect(res.temporaryPassword).toMatch(/^[0-9a-f]{12}$/);
    const ss = ctx.SpreadsheetApp.openById(ctx.Config.platformFileId());
    expect(ctx.Schema.verifyFile(ss, 'PLATFORM')).toEqual([]);
    const p = ctx.Db.platform();
    expect(p.table('ROLES').count()).toBe(ctx.SEED.roles.length);
    expect(p.table('PERMISSIONS').count()).toBe(ctx.SEED.permissions.length);
    expect(p.table('ORG_PRESETS').count()).toBe(10);
    expect(p.table('PLATFORM_USERS').count()).toBe(1);
    expect(inspect.triggers.map(t => t.getHandlerFunction())).toEqual(['masterTick']);
  });

  test('running setup again adds nothing and creates no second administrator', () => {
    const { ctx } = loadApp();
    ctx.setupPlatform();
    const again = ctx.setupPlatform();
    expect(again.temporaryPassword).toBeNull();
    ctx.Db.reset();
    expect(ctx.Db.platform().table('PLATFORM_USERS').count()).toBe(1);
    expect(ctx.Db.platform().table('ROLES').count()).toBe(ctx.SEED.roles.length);
  });

  test('setup functions refuse to run from the browser (no signed-in owner)', () => {
    const { ctx } = loadApp({ activeUser: '' });
    expect(() => ctx.setupPlatform()).toThrow(/owner/);
    expect(() => ctx.devSeedSampleData()).toThrow(/owner/);
  });

  test('a new organisation gets its own Core and Comms files and Drive folders', () => {
    const { ctx, orgs } = bootPlatform();
    const a = orgs.ALPHA.org, b = orgs.BETA.org;
    expect(a.core_file_id).not.toBe(b.core_file_id);
    expect(a.comms_file_id).not.toBe(b.comms_file_id);
    expect(ctx.Schema.verifyFile(ctx.SpreadsheetApp.openById(a.core_file_id), 'CORE')).toEqual([]);
    expect(ctx.Schema.verifyFile(ctx.SpreadsheetApp.openById(a.comms_file_id), 'COMMS')).toEqual([]);
    expect(Object.keys(a.drive_folders)).toEqual(expect.arrayContaining(['backups', 'archives', 'question-papers', 'certificates']));
  });

  test('duplicate organisation short names are refused', () => {
    const { ctx } = bootPlatform();
    expect(() => ctx.Organizations.createShell({ short_name: 'alpha', full_name: 'Another' }, 't')).toThrow(/already uses/);
  });

  test('schema upgrade adds a missing column without touching data', () => {
    const { ctx, orgs } = bootPlatform();
    const ss = ctx.SpreadsheetApp.openById(orgs.ALPHA.org.core_file_id);
    const sheet = ss.getSheetByName('STUDENTS');
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const idx = header.indexOf('guide_teacher_id');
    // simulate an old file: blank out the column header
    sheet.getRange(1, idx + 1, 1, 1).setValues([['']]);
    const report = ctx.Schema.ensureFile(ss, 'CORE');
    expect(report.addedColumns).toEqual(['STUDENTS.guide_teacher_id']);
    ctx.Db.reset();
    expect(ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('STUDENTS').count()).toBe(1);
  });
});

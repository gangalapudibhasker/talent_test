const { bootPlatform } = require('../harness');

describe('Organisation isolation in the database layer', () => {
  test('reads return only the session organisation rows, even if a foreign row sits in the same file', () => {
    const { ctx, orgs } = bootPlatform();
    const a = orgs.ALPHA.org, b = orgs.BETA.org;
    // Simulate a coding mistake: a BETA row written straight into ALPHA's file, bypassing Db.forOrg.
    const sheet = ctx.SpreadsheetApp.openById(a.core_file_id).getSheetByName('STUDENTS');
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const row = header.map(h => ({ student_id: 'STU-FOREIGN', org_id: b.org_id, registration_number: 'X1', name: 'Foreign', class: '8', school_id: 'S', status: 'ACTIVE' }[h] || ''));
    sheet.appendRow(row);
    ctx.Db.reset();
    const visible = ctx.Db.forOrg(a.org_id).table('STUDENTS').find();
    expect(visible.map(s => s.student_id)).not.toContain('STU-FOREIGN');
    expect(visible).toHaveLength(1);
  });

  test('writing a row for another organisation is refused', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('STUDENTS');
    expect(() => t.insert({ org_id: orgs.BETA.org.org_id, registration_number: 'Y1', name: 'Y', class: '8', school_id: 'S' }, 'test'))
      .toThrow(/another organisation/);
  });

  test('updating another organisation row is refused and the row is unchanged', () => {
    const { ctx, orgs } = bootPlatform();
    const a = orgs.ALPHA.org, b = orgs.BETA.org;
    const sheet = ctx.SpreadsheetApp.openById(a.core_file_id).getSheetByName('STUDENTS');
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    sheet.appendRow(header.map(h => ({ student_id: 'STU-FOREIGN', org_id: b.org_id, registration_number: 'X1', name: 'Foreign', class: '8', school_id: 'S', status: 'ACTIVE', row_version: 1 }[h] || '')));
    ctx.Db.reset();
    expect(() => ctx.Db.forOrg(a.org_id).table('STUDENTS').update('STU-FOREIGN', { name: 'Changed' }, 'test')).toThrow(/another organisation/);
    const raw = sheet.getRange(1, 1, sheet.getLastRow(), header.length).getValues();
    expect(raw.some(r => r.includes('Changed'))).toBe(false);
  });

  test('an organisation record cannot be moved to another organisation', () => {
    const { ctx, orgs } = bootPlatform();
    const t = ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('STUDENTS');
    expect(() => t.update(orgs.ALPHA.student.id, { org_id: orgs.BETA.org.org_id }, 'test')).toThrow(/another organisation/);
  });

  test('platform and organisation tables cannot be mixed up', () => {
    const { ctx, orgs } = bootPlatform();
    expect(() => ctx.Db.platform().table('STUDENTS')).toThrow(/not a Platform sheet/);
    expect(() => ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('ORGANIZATIONS')).toThrow(/not an organisation sheet/);
    expect(() => ctx.Db.forOrg(orgs.ALPHA.org.org_id).table('STUDENT_RESPONSES')).toThrow(/not an organisation sheet/);
  });

  test('through the API, each organisation administrator sees only their own audit trail', () => {
    const { ctx, orgs } = bootPlatform();
    const tokenA = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password }).data.token;
    const tokenB = ctx.api('auth.loginStaff', { orgCode: 'BETA', email: orgs.BETA.admin.email, password: orgs.BETA.admin.password }).data.token;
    ctx.api('auth.changeSecret', { current: 'wrong', next: 'whatever-123' }, tokenA); // makes an ALPHA audit row
    ctx.Db.reset();
    const auditA = ctx.api('audit.list', {}, tokenA);
    const auditB = ctx.api('audit.list', {}, tokenB);
    expect(auditA.ok && auditB.ok).toBe(true);
    expect(auditA.data.length).toBeGreaterThan(0);
    expect(auditA.data.every(r => r.org_id === orgs.ALPHA.org.org_id)).toBe(true);
    expect(auditB.data.every(r => r.org_id === orgs.BETA.org.org_id)).toBe(true);
  });

  test('the browser cannot choose the organisation: an org_id in the payload is ignored', () => {
    const { ctx, orgs } = bootPlatform();
    const tokenA = ctx.api('auth.loginStaff', { orgCode: 'ALPHA', email: orgs.ALPHA.admin.email, password: orgs.ALPHA.admin.password }).data.token;
    const res = ctx.api('audit.list', { orgId: orgs.BETA.org.org_id, org_id: orgs.BETA.org.org_id }, tokenA);
    expect(res.ok).toBe(true);
    expect(res.data.every(r => r.org_id === orgs.ALPHA.org.org_id)).toBe(true);
  });
});

const { writtenExam } = require('../exam-helpers');

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]).toString('base64');

/** Published results; parents' emails: 001 and 002 valid, 003 invalid, 004 none. */
function published() {
  const b = writtenExam();
  const { ctx, admin } = b;
  b.close();
  const runId = b.compute().data.run.runId;
  ctx.api('results.approve', { examId: b.exam.examId, runId }, admin);
  ctx.api('results.publish', { examId: b.exam.examId, runId }, admin);
  b.d = () => ctx.Db.forOrg(b.orgs.ALPHA.org.org_id);
  b.sid = reg => b.d().table('STUDENTS').findOne({ registration_number: reg }).student_id;
  const contacts = { ALPHA001: 'parent1@example.invalid', ALPHA002: 'Parent2@Example.invalid', ALPHA003: 'not-an-email' };
  Object.keys(contacts).forEach(reg => b.d().table('STUDENT_CONTACTS').insert({ student_id: b.sid(reg), contact_type: 'GUARDIAN', name: 'Parent', email: contacts[reg] }, 'test'));
  ctx.Db.reset();
  b.tpl = (category, language, channel) => ctx.api('comms.templates', {}, admin).data.templates
    .find(t => t.category === category && t.language === (language || 'en') && t.channel === (channel || 'EMAIL'));
  b.prepare = (extra, token) => ctx.api('comms.prepare', Object.assign({ templateId: b.tpl('RESULT').templateId, examId: b.exam.examId }, extra || {}), token || admin);
  b.inspect.sentMail.length = 0;                                                       // ignore the account-activation email
  b.mail = () => b.inspect.sentMail;
  return b;
}

describe('Templates', () => {
  test('English and Telugu templates are ready; placeholders are checked; group messages cannot carry personal details', () => {
    const b = published();
    const { ctx, admin } = b;
    const list = ctx.api('comms.templates', {}, admin).data.templates;
    expect(list.filter(t => t.channel === 'EMAIL' && t.language === 'te').map(t => t.category).sort()).toEqual(['CERTIFICATE', 'EXAMINATION', 'REGISTRATION', 'RESULT']);
    expect(list.find(t => t.category === 'GENERAL').active).toBe(false);                // must be written before use
    const base = { name: 'Group test', category: 'RESULT', channel: 'GROUP', language: 'en' };
    expect(ctx.api('comms.templateSave', Object.assign({ body: 'Marks: {{Marks}}' }, base), admin).error.message).toMatch(/\{\{Marks\}\}.*personal details/);
    expect(ctx.api('comms.templateSave', Object.assign({ body: 'Hello {{StudentName}' }, base, { channel: 'EMAIL', subject: 'x' }), admin).error.message).toMatch(/not closed/);
    expect(ctx.api('comms.templateSave', { name: 'R', category: 'REGISTRATION', channel: 'EMAIL', language: 'en', subject: 'x', body: 'Rank {{Rank}}' }, admin).error.message).toMatch(/Rank/);
    const t = b.tpl('RESULT');
    const saved = ctx.api('comms.templateSave', { templateId: t.templateId, name: t.name, category: 'RESULT', channel: 'EMAIL', language: 'en', subject: t.subject, body: t.body + '\nThank you.' }, admin).data;
    expect(saved.version).toBe(2);
    const p = ctx.api('comms.templatePreview', { category: 'RESULT', channel: 'EMAIL', language: 'te', subject: '{{StudentName}} ఫలితం', body: 'మార్కులు: {{Marks}}\n<b>' }, admin).data;
    expect(p.subject).toBe('Sample Student ఫలితం');
    expect(p.html).toContain('lang="te"');
    expect(p.html).toContain('&lt;b&gt;');
    expect(ctx.api('comms.templateSave', Object.assign({ body: 'x' }, base), b.district).error.code).toBe('PERMISSION_DENIED');
  });
});

describe('Result emails', () => {
  test('prepare shows who can and cannot receive; confirm needs the exact count; each family gets only its own result; nothing is sent twice', () => {
    const b = published();
    const { ctx, admin } = b;
    const p = b.prepare().data;
    expect(p.counts).toMatchObject({ selected: 4, valid: 2, noEmail: 1, invalidEmail: 1, alreadySent: 0, held: 0 });
    expect(p.problems.map(x => [x.registrationNumber, x.reason]).sort()).toEqual([['ALPHA003', 'Email address is not valid'], ['ALPHA004', 'No email address']]);
    expect(p.preview[0].text).toMatch(/Marks: \d out of 6/);
    expect(p.preview[0].to).toMatch(/^pa\*\*\*@example\.invalid$/);
    expect(b.mail()).toHaveLength(0);                                                    // nothing sent before confirmation
    expect(ctx.api('comms.send', { batchId: p.batchId }, admin).error.message).toMatch(/Confirm/);
    expect(ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 4 }, admin).error.code).toBe('COUNT_CHANGED');
    expect(ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 2 }, admin).data.state).toBe('QUEUED');
    const r = ctx.api('comms.send', { batchId: p.batchId }, admin).data;
    expect(r).toMatchObject({ sent: 2, failed: 0, waiting: 0 });
    const m1 = b.mail().find(m => m.to === 'parent1@example.invalid');
    expect(m1.subject).toContain('ALPHA Student');
    expect(m1.body).toContain('Marks: 6 out of 6');
    expect(m1.body).toContain('Rank: 1');
    expect(m1.body).not.toMatch(/ALPHA00[234]/);
    expect(m1.htmlBody).toContain('<a href="https://script.google.com/macros/s/TEST/exec?org=ALPHA">');
    expect(b.mail().find(m => m.to === 'parent2@example.invalid').body).toContain('ALPHA002 Student');
    expect(ctx.api('comms.batches', {}, admin).data[0]).toMatchObject({ state: 'DONE', queue: { SENT: 2 } });
    const again = b.prepare().data;
    expect(again.batchId).toBeNull();
    expect(again.counts.alreadySent).toBe(2);
    const h = ctx.api('comms.history', { studentId: b.sid('ALPHA001') }, admin).data;
    expect(h.emails[0]).toMatchObject({ category: 'RESULT', status: 'SENT', to: 'parent1@example.invalid' });
    expect(h.emails[0].text).toContain('Marks: 6 out of 6');
  });

  test('sending stops at the daily quota minus the reserve and continues later; the hourly job sends too', () => {
    const b = published();
    const { ctx, admin } = b;
    b.inspect.mail.quota = 11;                                                           // 10 kept back for sign-in codes
    const p = b.prepare().data;
    expect(p.quota).toMatchObject({ remainingToday: 11, reserve: 10, usableToday: 1, estimatedDays: 2 });
    ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 2 }, admin);
    expect(ctx.api('comms.send', { batchId: p.batchId }, admin).data).toMatchObject({ sent: 1, waiting: 1 });
    expect(ctx.api('comms.send', { batchId: p.batchId }, admin).data).toMatchObject({ sent: 0, waiting: 1, quotaStopped: true });
    b.inspect.mail.quota = 100;                                                          // the next day
    expect(ctx.Jobs.run('email-queue').processed).toBe(1);
    expect(b.mail()).toHaveLength(2);
    expect(ctx.api('comms.batches', {}, admin).data[0].state).toBe('DONE');
  });

  test('a result withheld after preparing is not sent; opted-out families are skipped', () => {
    const b = published();
    const { ctx, admin } = b;
    ctx.api('comms.prefsSave', { studentId: b.sid('ALPHA002'), emailPermission: false, preferredChannel: 'EMAIL' }, admin);
    const p = b.prepare().data;
    expect(p.counts).toMatchObject({ valid: 1, optedOut: 1 });
    ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 1 }, admin);
    ctx.api('holds.withhold', { examId: b.exam.examId, attemptId: b.s1.start.data.attemptId, reasonCategory: 'OTHER', remarks: 'Identity documents being checked.' }, admin);
    expect(ctx.api('comms.send', { batchId: p.batchId }, admin).data).toMatchObject({ sent: 0, cancelled: 1 });
    expect(b.mail()).toHaveLength(0);
    expect(ctx.api('comms.history', { studentId: b.sid('ALPHA001') }, admin).data.emails[0]).toMatchObject({ status: 'CANCELLED', error: 'Result withheld' });
    expect(b.prepare().data.counts.held).toBe(1);
  });

  test('a district administrator reaches only their district; failures can be retried; an interrupted send is never repeated by itself', () => {
    const b = published();
    const { ctx, admin, district } = b;
    const p = b.prepare({}, district).data;
    expect(p.counts.selected).toBe(3);                                                   // ALPHA003 is in another district
    ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 2 }, district);
    const real = ctx.MailApp.sendEmail;
    ctx.MailApp.sendEmail = (m) => { if (m.to.startsWith('parent2')) throw new Error('Service unavailable, try later'); return real(m); };
    expect(ctx.api('comms.send', { batchId: p.batchId }, district).data).toMatchObject({ sent: 1, failed: 1 });
    ctx.MailApp.sendEmail = real;
    expect(ctx.api('comms.retry', { batchId: p.batchId }, district).data.requeued).toBe(1);
    expect(ctx.api('comms.send', { batchId: p.batchId }, district).data.sent).toBe(1);
    expect(ctx.api('comms.batches', {}, b.betaAdmin).data).toEqual([]);                  // another organisation sees nothing

    // an organisation-wide batch is not visible to the district administrator
    const t = b.tpl('EXAMINATION');
    const q = ctx.api('comms.prepare', { templateId: t.templateId, examId: b.exam.examId, who: 'REGISTERED' }, admin).data;
    expect(ctx.api('comms.batch', { batchId: q.batchId }, district).error.code).toBe('SCOPE_DENIED');
    ctx.api('comms.confirm', { batchId: q.batchId, expectedCount: 2 }, admin);
    const d = b.d();
    const row = d.table('EMAIL_QUEUE').findOne({ batch_id: q.batchId, state: 'WAITING' });
    d.table('EMAIL_QUEUE').update(row.queue_id, { state: 'SENDING' }, 'test');           // a run that stopped mid-send
    ctx.Db.reset();
    expect(ctx.api('comms.send', { batchId: q.batchId }, admin).data.sent).toBe(1);
    const detail = ctx.api('comms.batch', { batchId: q.batchId }, admin).data;
    expect(detail.recipients.map(r => r.state).sort()).toEqual(['SENT', 'UNKNOWN']);
    const unknown = detail.recipients.find(r => r.state === 'UNKNOWN');
    const re = ctx.api('comms.resend', { notificationId: unknown.notificationId }, admin).data;
    expect(ctx.api('comms.send', { batchId: re.batchId }, admin).data.sent).toBe(1);
  });

  test('Telugu emails keep Telugu text and Telugu wording for the result', () => {
    const b = published();
    const { ctx, admin } = b;
    const p = b.prepare({ templateId: b.tpl('RESULT', 'te').templateId, studentIds: [b.sid('ALPHA001')] }).data;
    ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 1 }, admin);
    ctx.api('comms.send', { batchId: p.batchId }, admin);
    const m = b.mail()[0];
    expect(m.subject).toContain('ఫలితం');
    expect(m.body).toContain('మార్కులు: 6 కి 6');
    expect(m.body).toContain('ఫలితం ప్రకటించబడింది');
    expect(m.htmlBody).toContain('lang="te"');
  });
});

describe('Certificate emails', () => {
  test('certificate PDFs can be attached; the verification link uses the certificate number', () => {
    const b = published();
    const { ctx, admin } = b;
    ctx.api('certs.templateCreate', { type: 'PARTICIPANT' }, admin);
    ctx.api('certs.signatorySave', { name: 'President Person', designation: 'President', levels: ['ORG', 'DISTRICT'], image: { base64: PNG } }, admin);
    const batch = ctx.api('certs.prepare', { examId: b.exam.examId, kind: 'PARTICIPANT' }, admin).data;
    ctx.api('certs.decide', { examId: b.exam.examId, batchId: batch.batchId, decision: 'APPROVED' }, admin);
    let r;
    do { r = ctx.api('certs.generate', { examId: b.exam.examId, batchId: batch.batchId }, admin); } while (r.data.remaining);
    const p = ctx.api('comms.prepare', { templateId: b.tpl('CERTIFICATE').templateId, examId: b.exam.examId, delivery: 'ATTACH' }, admin).data;
    expect(p.counts).toMatchObject({ selected: 4, valid: 2 });
    ctx.api('comms.confirm', { batchId: p.batchId, expectedCount: 2 }, admin);
    ctx.api('comms.send', { batchId: p.batchId }, admin);
    const m = b.mail().find(x => x.to === 'parent1@example.invalid');
    expect(m.attachments).toHaveLength(1);
    expect(m.body).toMatch(/Certificate number: ALPHA-ORG-T0001-00000\d/);
    expect(m.body).toMatch(/\?page=verify&no=ALPHA-ORG-T0001-00000\d/);
    expect(m.body).toContain('Award: Participation');
    expect(ctx.api('comms.prepare', { templateId: b.tpl('CERTIFICATE').templateId, examId: b.exam.examId }, admin).data.counts.alreadySent).toBe(2);
  });
});

describe('WhatsApp groups (assisted sharing)', () => {
  test('groups need a full link; prepared messages carry no personal details; sharing is recorded as done by hand', () => {
    const b = published();
    const { ctx, admin, district } = b;
    expect(ctx.api('groups.save', { name: 'State group', link: 'chat.whatsapp.com/x' }, admin).error.message).toMatch(/https/);
    const g = ctx.api('groups.save', { name: 'State group', link: 'https://chat.whatsapp.com/AbC123', level: 'STATE', examId: b.exam.examId }, admin).data;
    const dg = ctx.api('groups.save', { name: 'District group', link: 'https://chat.whatsapp.com/Dst1', level: 'DISTRICT' }, district).data;
    expect(dg.districtId).toBe('DST-ONE');                                               // a district administrator's group stays in their district
    expect(ctx.api('groups.list', {}, district).data.groups.map(x => x.name)).toEqual(['District group']);
    const prep = ctx.api('groups.prepare', { groupId: g.groupId, templateId: b.tpl('RESULT', 'en', 'GROUP').templateId }, admin).data;
    expect(prep.text).toContain('results are published');
    expect(prep.text).not.toMatch(/ALPHA00|Student/);
    expect(prep.shareUrl).toBe('https://wa.me/?text=' + encodeURIComponent(prep.text));
    expect(ctx.api('groups.prepare', { groupId: g.groupId, templateId: b.tpl('RESULT').templateId }, admin).error.message).toMatch(/group-message template/);
    let dash = ctx.api('comms.dashboard', {}, admin).data;
    expect(dash.groups).toMatchObject({ groups: 2, prepared: 1, sharedByHand: 0, mode: 'ASSISTED' });
    ctx.api('groups.shared', { logId: prep.logId }, admin);
    expect(ctx.api('groups.shared', { logId: prep.logId }, admin).error.code).toBe('INVALID_STATE');
    dash = ctx.api('comms.dashboard', {}, admin).data;
    expect(dash.groups.sharedByHand).toBe(1);
    expect(dash.emails).toMatchObject({ valid: 2, none: 1, invalid: 1 });
    expect(dash.note).toMatch(/not tracked/);
    expect(ctx.api('comms.history', { studentId: b.sid('ALPHA001') }, admin).data.groups[0].sharedAt).toBeTruthy();
    expect(b.mail()).toHaveLength(0);
  });
});

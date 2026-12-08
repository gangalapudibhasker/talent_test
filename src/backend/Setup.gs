/**
 * One-time setup and upgrades. Run these from the Apps Script editor as the deploying account.
 *
 *   setupPlatform()     first run: creates the Drive folders and the Platform spreadsheet, loads the
 *                       seed data, creates the first platform administrator and installs the trigger.
 *                       Safe to run again: it only adds what is missing.
 *   upgradeAllFiles()   after a code update: adds any new sheets and columns to every file.
 *   devSeedSampleData() development only: two invented sample organisations with logins for testing.
 *
 * Temporary passwords are written to the execution log, which only the account owner can see.
 * Change them on first sign-in.
 */
function setupPlatform() {
  requireOwner_();
  var props = PropertiesService.getScriptProperties();
  var log = [];

  var root;
  if (Config.rootFolderId()) {
    root = DriveApp.getFolderById(Config.rootFolderId());
  } else {
    root = DriveApp.createFolder('TalentTest-Platform');
    Config.setRootFolderId(root.getId());
    log.push('Created Drive folder TalentTest-Platform');
  }
  var system = setupChild_(root, 'system');
  setupChild_(root, 'organizations');
  setupChild_(root, 'archives');
  var backups = setupChild_(system, 'backups');
  Config.setBackupFolderId(backups.getId());

  if (!Config.platformFileId()) {
    var id = Schema.createFile('PLATFORM', 'TalentTest Platform', system);
    Config.setPlatformFileId(id);
    log.push('Created Platform spreadsheet ' + id);
  } else {
    var report = Schema.ensureFile(SpreadsheetApp.openById(Config.platformFileId()), 'PLATFORM');
    log.push('Platform spreadsheet checked: ' + JSON.stringify(report));
  }
  if (!props.getProperty('ENVIRONMENT')) props.setProperty('ENVIRONMENT', 'development');
  Db.reset();

  var p = Db.platform();
  if (p.table('ROLES').count() === 0) {
    p.table('ROLES').insertMany(SEED.roles, 'setup');
    log.push('Loaded ' + SEED.roles.length + ' roles');
  }
  if (p.table('PERMISSIONS').count() === 0) {
    p.table('PERMISSIONS').insertMany(SEED.permissions, 'setup');
    log.push('Loaded ' + SEED.permissions.length + ' permissions');
  }
  if (p.table('ORG_PRESETS').count() === 0) {
    p.table('ORG_PRESETS').insertMany(SEED.presets, 'setup');
    log.push('Loaded ' + SEED.presets.length + ' organisation presets');
  }
  var settings = p.table('SYSTEM_SETTINGS');
  if (!settings.get('schema_version')) {
    settings.insert({ setting_key: 'schema_version', value: String(SCHEMA.version), value_type: 'number', description: 'Schema version applied' }, 'setup');
  }

  var result = { log: log, temporaryPassword: null };
  if (p.table('PLATFORM_USERS').count() === 0) {
    var email = props.getProperty('SETUP_ADMIN_EMAIL') || Session.getEffectiveUser().getEmail();
    var name = props.getProperty('SETUP_ADMIN_NAME') || 'Platform administrator';
    var temp = Utils.randomToken().substring(0, 12);
    var h = Auth.hashFor(temp);
    p.table('PLATFORM_USERS').insert({ name: name, email: Utils.normalizeEmail(email), password_hash: h.hash, salt: h.salt,
      failed_logins: 0, otp_required: false }, 'setup');
    result.temporaryPassword = temp;
    log.push('Created platform administrator ' + email + '. Temporary password: ' + temp + ' (change it after signing in)');
  }

  Jobs.installMasterTrigger();
  log.push('Installed the hourly master trigger');
  Audit.write(null, 'SETUP_PLATFORM', 'PLATFORM', Config.platformFileId(), 'OK', { steps: log.length });
  log.forEach(function (l) { Logger.log(l); });
  return result;
}

/** Adds new sheets and columns to the Platform file and every organisation's files after a code update. */
function upgradeAllFiles() {
  requireOwner_();
  var out = { PLATFORM: Schema.ensureFile(SpreadsheetApp.openById(Config.platformFileId()), 'PLATFORM') };
  Db.platform().table('ORGANIZATIONS').find().forEach(function (o) {
    out[o.org_code + '-CORE'] = Schema.ensureFile(SpreadsheetApp.openById(o.core_file_id), 'CORE');
    out[o.org_code + '-COMMS'] = Schema.ensureFile(SpreadsheetApp.openById(o.comms_file_id), 'COMMS');
    Db.forOrg(o.org_id).table('EXAMINATIONS').find().forEach(function (e) {
      if (e.exam_file_id) out[e.exam_code + '-EXAM'] = Schema.ensureFile(SpreadsheetApp.openById(e.exam_file_id), 'EXAM');
      if (e.activity_file_id) out[e.exam_code + '-ACTIVITY'] = Schema.ensureFile(SpreadsheetApp.openById(e.activity_file_id), 'ACTIVITY');
    });
  });
  out.permissionsAdded = syncPermissions_();
  Logger.log(JSON.stringify(out));
  return out;
}

/** Adds role permissions that a newer version introduced. Never removes or changes existing rows. */
function syncPermissions_() {
  var t = Db.platform().table('PERMISSIONS');
  var have = {};
  t.find().forEach(function (r) { have[r.role_code + '|' + r.permission_code] = true; });
  var missing = SEED.permissions.filter(function (r) { return !have[r.role_code + '|' + r.permission_code]; });
  if (missing.length) t.insertMany(missing, 'upgrade');
  return missing.length;
}

/**
 * Development only. Creates two invented organisations (SAMPA, SAMPB), one administrator each and
 * one student each, so login and isolation can be tried in the browser. Refuses to run in production.
 */
function devSeedSampleData() {
  requireOwner_();
  if (Config.environment() !== 'development') throw new AppError('NOT_ALLOWED', 'Sample data is only for the development deployment');
  var out = [];
  [{ code: 'SAMPA', name: 'Sample Forum A' }, { code: 'SAMPB', name: 'Sample Forum B' }].forEach(function (s) {
    var org = Db.platform().table('ORGANIZATIONS').findOne({ org_code: s.code }) ||
      Organizations.createShell({ short_name: s.code, full_name: s.name, org_type: 'OTHER' }, 'setup');
    var admin = Organizations.createStaffUser(org.org_id, { name: s.name + ' Admin', email: s.code.toLowerCase() + '.admin@example.invalid' },
      { role_code: 'ORG_ADMIN' }, 'setup');
    var db = Db.forOrg(org.org_id);
    var student = db.table('STUDENTS').insert({ registration_number: s.code + '0001', name: 'Sample Student ' + s.code.slice(-1),
      class: '8', school_id: 'SCH-SAMPLE' }, 'setup');
    var pin = Utils.randomDigits(6);
    var h = Auth.hashFor(pin);
    db.table('STUDENT_CREDENTIALS').insert({ student_id: student.student_id, registration_number: student.registration_number,
      pin_hash: h.hash, salt: h.salt, pin_issued_at: Utils.nowIso(), must_change: true, failed_logins: 0 }, 'setup');
    out.push(s.code + ': admin ' + admin.user.email + ' / ' + admin.temporaryPassword + ' ; student ' + student.registration_number + ' / PIN ' + pin);
  });
  out.forEach(function (l) { Logger.log(l); });
  return out;
}

/**
 * Apps Script lets a browser call any top-level function through google.script.run.
 * These maintenance functions must only run from the editor by the account that owns the script.
 * In the web app (running as the owner, open to anyone) the active user is unknown, so this refuses.
 */
function requireOwner_() {
  var active = '';
  try { active = Session.getActiveUser().getEmail(); } catch (e) { active = ''; }
  var effective = Session.getEffectiveUser().getEmail();
  if (!active || Utils.normalizeEmail(active) !== Utils.normalizeEmail(effective)) {
    throw new AppError('NOT_ALLOWED', 'Run this from the Apps Script editor as the owner of the script');
  }
}

function setupChild_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

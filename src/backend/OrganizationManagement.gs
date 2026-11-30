/**
 * Organisation basics needed from Phase 2 onwards.
 * Phase 3 adds the registration form (presets + "Other"), approval, duplicate checks and the
 * full provisioning checklist; this file provides the core create-and-brand operations they use.
 */
var Organizations = (function () {

  function validateCode(code) {
    var c = String(code || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(c)) {
      throw new AppError('VALIDATION_FAILED', 'Short name must be 2 to 10 letters or digits, starting with a letter');
    }
    return c;
  }

  /** Creates the organisation row, its Drive folder and its own Core and Comms files. Platform administrators only. */
  function createShell(data, actor) {
    var orgs = Db.platform().table('ORGANIZATIONS');
    var code = validateCode(data.short_name || data.org_code);
    if (!data.full_name || !String(data.full_name).trim()) throw new AppError('VALIDATION_FAILED', 'Organisation full name is required');
    if (orgs.findOne(function (o) { return String(o.org_code).toUpperCase() === code; })) {
      throw new AppError('DUPLICATE', 'Another organisation already uses the short name ' + code);
    }
    var root = DriveApp.getFolderById(Config.rootFolderId());
    var orgsParent = childFolder(root, 'organizations');
    var orgFolder = childFolder(orgsParent, code);
    var folders = {};
    ['question-papers', 'question-media', 'certificates', 'response-sheets', 'signatures', 'exports', 'backups', 'archives']
      .forEach(function (n) { folders[n] = childFolder(orgFolder, n).getId(); });
    var coreId = Schema.createFile('CORE', code + ' Core', orgFolder);
    var commsId = Schema.createFile('COMMS', code + ' Comms', orgFolder);
    var org = orgs.insert({
      org_code: code, preset_id: data.preset_id || '', full_name: String(data.full_name).trim(),
      full_name_te: data.full_name_te || '', full_name_hi: data.full_name_hi || '', short_name: code,
      subject_discipline: data.subject_discipline || '', org_type: data.org_type || 'OTHER',
      header_template: data.header_template || '{OrganizationName} Talent Test',
      sender_name: data.sender_name || (code + ' Talent Test'), school_scope: data.school_scope || 'ALL',
      core_file_id: coreId, comms_file_id: commsId, drive_root_folder_id: orgFolder.getId(), drive_folders: folders
    }, actor);
    Db.reset();
    return org;
  }

  function childFolder(parent, name) {
    var it = parent.getFoldersByName(name);
    return it.hasNext() ? it.next() : parent.createFolder(name);
  }

  /** Creates a staff user with a role assignment and returns a temporary password to hand over privately. */
  function createStaffUser(orgId, user, roleAssignment, actor) {
    var db = Db.forOrg(orgId);
    var email = Utils.normalizeEmail(user.email);
    if (!Utils.isValidEmail(email)) throw new AppError('VALIDATION_FAILED', 'A valid email is required');
    if (db.table('USERS').findOne(function (u) { return Utils.normalizeEmail(u.email) === email; })) {
      throw new AppError('DUPLICATE', 'A user with this email already exists in this organisation');
    }
    var temp = Utils.randomToken().substring(0, 12);
    var h = Auth.hashFor(temp);
    var row = db.table('USERS').insert({
      name: user.name, email: email, mobile: Utils.normalizeMobile(user.mobile) || '', password_hash: h.hash, salt: h.salt,
      failed_logins: 0, otp_required: !!user.otp_required
    }, actor);
    var a = roleAssignment || { role_code: 'ORG_ADMIN' };
    db.table('USER_ROLES').insert({
      user_id: row.user_id, role_code: a.role_code, exam_id: a.exam_id || '', district_id: a.district_id || '',
      mandal_id: a.mandal_id || '', school_id: a.school_id || ''
    }, actor);
    return { user: row, temporaryPassword: temp };
  }

  /** Public branding for the login screen: name, logo and colours only. */
  function publicProfile(orgCode) {
    var code = String(orgCode || '').trim().toUpperCase();
    var org = Db.platform().table('ORGANIZATIONS').findOne(function (o) {
      return String(o.org_code).toUpperCase() === code && o.status === 'ACTIVE';
    });
    if (!org) throw new AppError('NOT_FOUND', 'No active organisation with this code');
    return {
      orgCode: org.org_code, fullName: org.full_name, fullNameTe: org.full_name_te, fullNameHi: org.full_name_hi,
      shortName: org.short_name, logoFileId: org.logo_file_id || null,
      primaryColour: org.primary_colour || '', secondaryColour: org.secondary_colour || '',
      headerTitle: String(org.header_template || '{OrganizationName} Talent Test').replace('{OrganizationName}', org.full_name)
    };
  }

  function listActive() {
    return Db.platform().table('ORGANIZATIONS').find({ status: 'ACTIVE' }).map(function (o) {
      return { orgId: o.org_id, orgCode: o.org_code, fullName: o.full_name, orgType: o.org_type };
    });
  }

  return { createShell: createShell, createStaffUser: createStaffUser, publicProfile: publicProfile, listActive: listActive };
})();

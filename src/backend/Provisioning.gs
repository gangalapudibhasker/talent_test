/**
 * Automatic setup of a new organisation (architecture: "What every new organisation receives automatically").
 *
 * Each step is recorded in PROVISIONING_STEPS with the resource it created. Running again skips
 * finished steps and continues from the first unfinished one, so a setup interrupted by a Drive
 * error or the 6-minute limit simply resumes. The organisation stays PROVISIONING, and nobody can
 * sign in to it, until every step has succeeded.
 */
var Provisioning = (function () {
  var STEPS = ['ORG_RECORD', 'DRIVE_TREE', 'CORE_FILE', 'COMMS_FILE', 'BRANDING', 'DEFAULT_CONFIG', 'ADMIN_USER', 'ACTIVATE'];
  var ORG_FOLDERS = ['question-papers', 'question-media', 'pdf-library', 'certificates', 'response-sheets', 'signatures',
    'branding', 'exports', 'backups', 'archives'];

  function childFolder(parent, name) {
    var it = parent.getFoldersByName(name);
    return it.hasNext() ? it.next() : parent.createFolder(name);
  }

  function stepsTable() { return Db.platform().table('PROVISIONING_STEPS'); }
  function orgsTable() { return Db.platform().table('ORGANIZATIONS'); }

  function stepRow(orgId, code) { return stepsTable().findOne({ org_id: orgId, step_code: code }); }

  function markStep(orgId, code, state, resourceId, error, actor) {
    var row = stepRow(orgId, code);
    var patch = { state: state, resource_id: resourceId || '', attempted_at: Utils.nowIso(), error: error || '' };
    if (row) stepsTable().update(row.step_id, patch, actor);
    else stepsTable().insert(Object.assign({ org_id: orgId, step_code: code }, patch), actor);
  }

  function updateOrg(orgId, patch, actor) {
    var org = orgsTable().get(orgId);
    var next = orgsTable().update(orgId, patch, actor, org.row_version);
    Db.reset();
    return next;
  }

  /** The work of each step. Each returns the ID of what it created (stored as resource_id). */
  var WORK = {
    DRIVE_TREE: function (org) {
      var root = DriveApp.getFolderById(Config.rootFolderId());
      var orgFolder = childFolder(childFolder(root, 'organizations'), org.org_code);
      var folders = {};
      ORG_FOLDERS.forEach(function (n) { folders[n] = childFolder(orgFolder, n).getId(); });
      updateOrg(org.org_id, { drive_root_folder_id: orgFolder.getId(), drive_folders: folders }, 'provisioning');
      return orgFolder.getId();
    },
    CORE_FILE: function (org) {
      var id = org.core_file_id || Schema.createFile('CORE', org.org_code + ' Core', DriveApp.getFolderById(org.drive_root_folder_id));
      if (!org.core_file_id) updateOrg(org.org_id, { core_file_id: id }, 'provisioning');
      return id;
    },
    COMMS_FILE: function (org) {
      var id = org.comms_file_id || Schema.createFile('COMMS', org.org_code + ' Comms', DriveApp.getFolderById(org.drive_root_folder_id));
      if (!org.comms_file_id) updateOrg(org.org_id, { comms_file_id: id }, 'provisioning');
      return id;
    },
    BRANDING: function (org, ctx) {
      if (!ctx.logoSourceFileId || org.logo_file_id) return org.logo_file_id || '';
      var folder = DriveApp.getFolderById(org.drive_folders.branding);
      var copy = DriveApp.getFileById(ctx.logoSourceFileId).makeCopy(org.org_code + '-logo', folder);
      updateOrg(org.org_id, { logo_file_id: copy.getId() }, 'provisioning');
      return copy.getId();
    },
    DEFAULT_CONFIG: function (org) {
      var cfg = Db.forOrg(org.org_id).table('CONFIG');
      var defaults = [
        { config_key: 'late_start_rule', value: 'FULL_DURATION', value_type: 'string', description: 'FULL_DURATION or LATEST_FINISH' },
        { config_key: 'response_sheet_release', value: 'AFTER_ALL_SLOTS_AND_KEY', value_type: 'string', description: 'Decision D9' },
        { config_key: 'default_security_level', value: '1B', value_type: 'string', description: 'Chrome, Incognito on Android' },
        { config_key: 'pacing_fast_ratio', value: '0.5', value_type: 'number', description: 'Under this share of expected time counts as fast' },
        { config_key: 'pacing_slow_ratio', value: '1.5', value_type: 'number', description: 'Over this share of expected time counts as slow' }
      ];
      var missing = defaults.filter(function (d) { return !cfg.get(d.config_key); });
      if (missing.length) cfg.insertMany(missing, 'provisioning');
      return String(defaults.length);
    },
    ADMIN_USER: function (org, ctx) {
      if (!ctx.adminContact) return 'NONE';
      var created = Users.createWithActivation(org.org_id, ctx.adminContact, { role_code: 'ORG_ADMIN' }, ctx.actor);
      ctx.activation = created.activation;
      return created.user.user_id;
    },
    ACTIVATE: function (org) {
      updateOrg(org.org_id, { status: 'ACTIVE' }, 'provisioning');
      return org.org_id;
    }
  };

  /**
   * Creates (or resumes) an organisation.
   * data: organisation fields; ctx: { requestId, adminContact: {name,email,mobile}, logoSourceFileId, actor }.
   */
  function provision(data, ctx) {
    ctx = ctx || {};
    var actor = ctx.actor || 'provisioning';
    var org;
    if (ctx.orgId) {
      org = orgsTable().get(ctx.orgId);
      if (!org) throw new AppError('NOT_FOUND', 'Organisation not found');
    } else {
      var code = Organizations.validateCode(data.short_name || data.org_code);
      if (!data.full_name || !String(data.full_name).trim()) throw new AppError('VALIDATION_FAILED', 'Organisation full name is required');
      if (orgsTable().findOne(function (o) { return String(o.org_code).toUpperCase() === code; })) {
        throw new AppError('DUPLICATE', 'Another organisation already uses the short name ' + code);
      }
      org = orgsTable().insert({
        org_code: code, preset_id: data.preset_id || '', full_name: String(data.full_name).trim(),
        full_name_te: data.full_name_te || '', full_name_hi: data.full_name_hi || '', short_name: code,
        subject_discipline: data.subject_discipline || '', org_type: data.org_type || 'OTHER',
        primary_colour: data.primary_colour || '', secondary_colour: data.secondary_colour || '',
        header_template: data.header_template || '{OrganizationName} Talent Test',
        sender_name: data.sender_name || (code + ' Talent Test'), school_scope: data.school_scope || 'ALL',
        status: 'PROVISIONING'
      }, actor);
      markStep(org.org_id, 'ORG_RECORD', 'DONE', org.org_id, '', actor);
    }
    Db.reset();

    for (var i = 0; i < STEPS.length; i++) {
      var code2 = STEPS[i];
      var row = stepRow(org.org_id, code2);
      if (row && row.state === 'DONE') continue;
      org = orgsTable().get(org.org_id);
      try {
        var resource = WORK[code2](org, ctx);
        markStep(org.org_id, code2, 'DONE', resource, '', actor);
      } catch (e) {
        markStep(org.org_id, code2, 'FAILED', '', (e && e.message) || String(e), actor);
        throw new AppError('PROVISIONING_FAILED', 'Setup stopped at step ' + code2 + ': ' + ((e && e.message) || e) +
          '. It can be resumed.', { orgId: org.org_id, step: code2 });
      }
    }
    Db.reset();
    return { org: orgsTable().get(org.org_id), activation: ctx.activation || null, steps: status(org.org_id) };
  }

  function status(orgId) {
    var rows = stepsTable().find({ org_id: orgId });
    return STEPS.map(function (code) {
      var r = rows.filter(function (x) { return x.step_code === code; })[0];
      return { step: code, state: r ? r.state : 'PENDING', error: r ? r.error : '' };
    });
  }

  return { provision: provision, status: status, STEPS: STEPS };
})();

/**
 * Organisations: registration requests (ready-made choices or "Other"), duplicate checks, approval,
 * branding and the public profile used on login screens.
 *
 * Nothing here knows any organisation by name. Presets are rows in ORG_PRESETS.
 */
var Organizations = (function () {
  var LOGO_TYPES = { 'image/png': [0x89, 0x50, 0x4E, 0x47], 'image/jpeg': [0xFF, 0xD8, 0xFF] };
  var EDITABLE_PROFILE = ['full_name', 'full_name_te', 'full_name_hi', 'subject_discipline', 'primary_colour', 'secondary_colour',
    'header_template', 'sender_name', 'reply_to', 'footer_text'];
  var ORG_TYPES = ['SUBJECT_FORUM', 'TEACHERS_ASSOCIATION', 'SCHOOL_MANAGEMENT', 'EDUCATION_SOCIETY', 'OTHER'];

  function validateCode(code) {
    var c = String(code || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(c)) {
      throw new AppError('VALIDATION_FAILED', 'Short name must be 2 to 10 letters or digits, starting with a letter');
    }
    return c;
  }

  function validateColour(v, field) {
    if (v && !/^#[0-9A-Fa-f]{6}$/.test(v)) throw new AppError('VALIDATION_FAILED', field + ' must look like #1F5FBF');
  }

  // ------------------------------------------------------------ duplicate detection
  function levenshtein(a, b) {
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = [], cur = [];
    for (var j = 0; j <= n; j++) prev[j] = j;
    for (var i = 1; i <= m; i++) {
      cur = [i];
      for (var k = 1; k <= n; k++) {
        cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + (a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  /** Words of a name, lower case; runs of single letters ("N.S.") are joined into one word ("ns"). */
  function words(name) {
    var raw = String(name || '').toLowerCase().split(/[^a-z0-9ఀ-౿ऀ-ॿ]+/).filter(Boolean);
    var out = [];
    var lastWasLetters = false; // true while the previous output word was built from single letters
    raw.forEach(function (w) {
      if (w.length === 1 && /[a-z]/.test(w) && lastWasLetters) {
        out[out.length - 1] += w;
      } else {
        out.push(w);
        lastWasLetters = w.length === 1 && /[a-z]/.test(w);
      }
    });
    return out;
  }

  /** Replaces an abbreviation in `b` (e.g. "ns") by the words in `a` whose initials spell it ("north south"). */
  function expandAbbreviations(a, b) {
    var out = [];
    b.forEach(function (w) {
      var expanded = null;
      if (w.length >= 2 && w.length <= 5 && a.indexOf(w) === -1) {
        for (var i = 0; i + w.length <= a.length && !expanded; i++) {
          var run = a.slice(i, i + w.length);
          if (run.map(function (x) { return x.charAt(0); }).join('') === w) expanded = run;
        }
      }
      out = out.concat(expanded || [w]);
    });
    return out;
  }

  function closeEnough(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length >= 8 && b.length >= 8 && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1)) return true;
    return 1 - levenshtein(a, b) / Math.max(a.length, b.length) >= 0.85;
  }

  function similar(x, y) {
    var wx = words(x), wy = words(y);
    if (closeEnough(wx.join(''), wy.join(''))) return true;
    return closeEnough(wx.join(''), expandAbbreviations(wx, wy).join('')) || closeEnough(expandAbbreviations(wy, wx).join(''), wy.join(''));
  }

  /** Existing organisations and pending requests that look like the same organisation. */
  function findDuplicates(fullName, shortName, excludeRequestId) {
    var code = String(shortName || '').trim().toUpperCase();
    var out = [];
    Db.platform().table('ORGANIZATIONS').find().forEach(function (o) {
      if (o.status === 'INACTIVE') return;
      if (similar(o.full_name, fullName) || (code && String(o.org_code).toUpperCase() === code)) {
        out.push({ kind: 'ORGANIZATION', id: o.org_id, name: o.full_name, code: o.org_code });
      }
    });
    Db.platform().table('ORG_REGISTRATION_REQUESTS').find({ state: 'SUBMITTED' }).forEach(function (r) {
      if (r.request_id === excludeRequestId) return;
      if (similar(r.full_name, fullName) || (code && String(r.short_name).toUpperCase() === code)) {
        out.push({ kind: 'REQUEST', id: r.request_id, name: r.full_name, code: r.short_name });
      }
    });
    return out;
  }

  // ------------------------------------------------------------ logos
  function decodeImage(upload) {
    if (!upload || !upload.base64 || !upload.mimeType) throw new AppError('VALIDATION_FAILED', 'Logo file is missing');
    var magic = LOGO_TYPES[upload.mimeType];
    if (!magic) throw new AppError('VALIDATION_FAILED', 'Logo must be a PNG or JPG image');
    var bytes = Utilities.base64Decode(upload.base64);
    if (bytes.length > Config.get('LOGO_MAX_BYTES')) throw new AppError('VALIDATION_FAILED', 'Logo must be smaller than 300 KB');
    for (var i = 0; i < magic.length; i++) {
      var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
      if (b !== magic[i]) throw new AppError('VALIDATION_FAILED', 'The file is not a valid ' + upload.mimeType + ' image');
    }
    return Utilities.newBlob(bytes, upload.mimeType, 'logo');
  }

  function uploadsFolder() {
    var root = DriveApp.getFolderById(Config.rootFolderId());
    var it = root.getFoldersByName('registration-uploads');
    return it.hasNext() ? it.next() : root.createFolder('registration-uploads');
  }

  // ------------------------------------------------------------ registration requests
  function cleanRequest(data) {
    var preset = null;
    if (data.preset_id) {
      preset = Db.platform().table('ORG_PRESETS').get(data.preset_id);
      if (!preset || !preset.active) throw new AppError('VALIDATION_FAILED', 'Unknown organisation choice');
    }
    var isOther = !preset || preset.is_other_option;
    var full = String(data.full_name || (isOther ? '' : preset.display_name) || '').trim();
    var short = validateCode(data.short_name || (isOther ? '' : preset.suggested_short_name));
    if (full.length < 3 || full.length > 120) throw new AppError('VALIDATION_FAILED', 'Organisation full name must be 3 to 120 characters');
    var type = data.org_type || (preset && preset.org_type) || 'OTHER';
    if (ORG_TYPES.indexOf(type) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown organisation type');
    var email = Utils.normalizeEmail(data.contact_email);
    if (!Utils.isValidEmail(email)) throw new AppError('VALIDATION_FAILED', 'A valid contact email is required');
    if (!data.contact_name || String(data.contact_name).trim().length < 2) throw new AppError('VALIDATION_FAILED', 'Contact name is required');
    var mobile = '';
    if (data.contact_mobile) {
      mobile = Utils.normalizeMobile(data.contact_mobile);
      if (!mobile) throw new AppError('VALIDATION_FAILED', 'Contact mobile must be a valid 10-digit Indian mobile number');
    }
    return {
      preset_id: preset ? preset.preset_id : '', full_name: full, full_name_te: String(data.full_name_te || '').trim(),
      full_name_hi: String(data.full_name_hi || '').trim(), short_name: short,
      subject_discipline: String(data.subject_discipline || (preset && preset.subject_discipline) || '').trim(),
      org_type: type, contact_name: String(data.contact_name).trim(), contact_email: email, contact_mobile: mobile
    };
  }

  /** Public: anyone may ask to register an organisation; the platform administrator decides. */
  function requestRegistration(data) {
    var clean = cleanRequest(data || {});
    if (data && data.logo) {
      var blob = decodeImage(data.logo);
      clean.logo_file_id = uploadsFolder().createFile(blob).getId();
    }
    clean.duplicate_matches = findDuplicates(clean.full_name, clean.short_name, null);
    clean.state = 'SUBMITTED';
    var row = Db.platform().table('ORG_REGISTRATION_REQUESTS').insert(clean, 'public');
    return { requestId: row.request_id, possibleDuplicates: clean.duplicate_matches.length };
  }

  function listRequests(state) {
    return Db.platform().table('ORG_REGISTRATION_REQUESTS').find(state ? { state: state } : null).map(function (r) {
      r.duplicate_matches = findDuplicates(r.full_name, r.short_name, r.request_id); // fresh at review time
      return r;
    }).reverse();
  }

  function approve(session, requestId, overrides) {
    var reqs = Db.platform().table('ORG_REGISTRATION_REQUESTS');
    var req = reqs.get(requestId);
    if (!req) throw new AppError('NOT_FOUND', 'Request not found');
    if (req.state !== 'SUBMITTED') throw new AppError('INVALID_STATE', 'This request was already ' + req.state.toLowerCase());
    var data = Utils.clone(req);
    if (overrides && overrides.short_name) data.short_name = validateCode(overrides.short_name);
    var result = Provisioning.provision(data, {
      actor: session.userId, logoSourceFileId: req.logo_file_id || '',
      adminContact: { name: req.contact_name, email: req.contact_email, mobile: req.contact_mobile }
    });
    reqs.update(requestId, { state: 'APPROVED', decided_by: session.userId, decided_at: Utils.nowIso(), org_id: result.org.org_id }, session.userId);
    return { orgId: result.org.org_id, orgCode: result.org.org_code, steps: result.steps, activation: result.activation };
  }

  function reject(session, requestId, reason) {
    var reqs = Db.platform().table('ORG_REGISTRATION_REQUESTS');
    var req = reqs.get(requestId);
    if (!req) throw new AppError('NOT_FOUND', 'Request not found');
    if (req.state !== 'SUBMITTED') throw new AppError('INVALID_STATE', 'This request was already ' + req.state.toLowerCase());
    if (!reason || String(reason).trim().length < 3) throw new AppError('VALIDATION_FAILED', 'Please give a reason');
    reqs.update(requestId, { state: 'REJECTED', decided_by: session.userId, decided_at: Utils.nowIso(), decision_reason: String(reason).trim() }, session.userId);
    Mailer.send(req.contact_email, 'Organisation registration request',
      'Your request to register "' + req.full_name + '" was not approved.\nReason: ' + String(reason).trim());
    return { rejected: true };
  }

  /** Creates an organisation directly (platform administrator, development data and tests). */
  function createShell(data, actor) {
    return Provisioning.provision(data, { actor: actor }).org;
  }

  // ------------------------------------------------------------ profile and branding
  function profile(orgId) {
    var o = Db.platform().table('ORGANIZATIONS').get(orgId);
    if (!o) throw new AppError('NOT_FOUND', 'Organisation not found');
    var out = { orgId: o.org_id, orgCode: o.org_code, shortName: o.short_name, orgType: o.org_type, hasLogo: !!o.logo_file_id,
      rowVersion: o.row_version };
    EDITABLE_PROFILE.forEach(function (f) { out[f] = o[f]; });
    return out;
  }

  function updateProfile(session, patch, expectedVersion) {
    var clean = {};
    Object.keys(patch || {}).forEach(function (k) {
      if (EDITABLE_PROFILE.indexOf(k) === -1) throw new AppError('VALIDATION_FAILED', k + ' cannot be changed here');
      clean[k] = String(patch[k] === null || patch[k] === undefined ? '' : patch[k]).trim();
    });
    if ('full_name' in clean && (clean.full_name.length < 3 || clean.full_name.length > 120)) {
      throw new AppError('VALIDATION_FAILED', 'Organisation full name must be 3 to 120 characters');
    }
    validateColour(clean.primary_colour, 'Primary colour');
    validateColour(clean.secondary_colour, 'Secondary colour');
    if (clean.reply_to && !Utils.isValidEmail(clean.reply_to)) throw new AppError('VALIDATION_FAILED', 'Reply-to must be a valid email');
    if (clean.sender_name && clean.sender_name.length > 60) throw new AppError('VALIDATION_FAILED', 'Sender name is too long');
    if (clean.header_template && clean.header_template.length > 120) throw new AppError('VALIDATION_FAILED', 'Heading is too long');
    Db.platform().table('ORGANIZATIONS').update(session.orgId, clean, session.userId, expectedVersion);
    Db.reset();
    return profile(session.orgId);
  }

  function uploadLogo(session, upload) {
    var blob = decodeImage(upload);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var folder = DriveApp.getFolderById(org.drive_folders.branding);
    var file = folder.createFile(blob);
    Db.platform().table('ORGANIZATIONS').update(session.orgId, { logo_file_id: file.getId() }, session.userId);
    Db.forOrg(session.orgId).table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'LOGO', owner_module: 'ORGANIZATION',
      mime_type: upload.mimeType, size_bytes: blob.getBytes().length, checksum: Utils.sha256Hex(upload.base64), version: 1,
      access_class: 'PUBLIC_BRANDING' }, session.userId);
    Db.reset();
    return { hasLogo: true };
  }

  function findActiveByCode(orgCode) {
    var code = String(orgCode || '').trim().toUpperCase();
    return Db.platform().table('ORGANIZATIONS').findOne(function (o) {
      return String(o.org_code).toUpperCase() === code && o.status === 'ACTIVE';
    });
  }

  /** Public branding for login screens: names, colours and heading only. */
  function publicProfile(orgCode) {
    var org = findActiveByCode(orgCode);
    if (!org) throw new AppError('NOT_FOUND', 'No active organisation with this code');
    return {
      orgCode: org.org_code, fullName: org.full_name, fullNameTe: org.full_name_te, fullNameHi: org.full_name_hi,
      shortName: org.short_name, hasLogo: !!org.logo_file_id,
      primaryColour: org.primary_colour || '', secondaryColour: org.secondary_colour || '',
      headerTitle: String(org.header_template || '{OrganizationName} Talent Test').replace('{OrganizationName}', org.full_name)
    };
  }

  /** Public: the logo image as base64, for login screens. Logos are branding, not confidential. */
  function publicLogo(orgCode) {
    var org = findActiveByCode(orgCode);
    if (!org || !org.logo_file_id) throw new AppError('NOT_FOUND', 'No logo');
    var blob = DriveApp.getFileById(org.logo_file_id).getBlob();
    return { mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
  }

  function listActive() {
    return Db.platform().table('ORGANIZATIONS').find({ status: 'ACTIVE' }).map(function (o) {
      return { orgId: o.org_id, orgCode: o.org_code, fullName: o.full_name, orgType: o.org_type };
    });
  }

  function listAll() {
    return Db.platform().table('ORGANIZATIONS').find().map(function (o) {
      return { orgId: o.org_id, orgCode: o.org_code, fullName: o.full_name, orgType: o.org_type, status: o.status,
        subject: o.subject_discipline, steps: Provisioning.status(o.org_id) };
    });
  }

  // ------------------------------------------------------------ presets
  function presets(includeInactive) {
    return Db.platform().table('ORG_PRESETS').find(includeInactive ? null : { active: true })
      .sort(function (a, b) { return (a.sort_order || 0) - (b.sort_order || 0); })
      .map(function (p) {
        return { presetId: p.preset_id, displayName: p.display_name, displayNameTe: p.display_name_te, displayNameHi: p.display_name_hi,
          suggestedShortName: p.suggested_short_name, subject: p.subject_discipline, orgType: p.org_type,
          isOther: !!p.is_other_option, active: !!p.active, sortOrder: p.sort_order, rowVersion: p.row_version };
      });
  }

  function upsertPreset(session, data) {
    var t = Db.platform().table('ORG_PRESETS');
    if (!data.display_name || String(data.display_name).trim().length < 3) throw new AppError('VALIDATION_FAILED', 'Display name is required');
    if (data.org_type && ORG_TYPES.indexOf(data.org_type) === -1) throw new AppError('VALIDATION_FAILED', 'Unknown organisation type');
    if (data.suggested_short_name) validateCode(data.suggested_short_name);
    var row = {
      display_name: String(data.display_name).trim(), display_name_te: data.display_name_te || '', display_name_hi: data.display_name_hi || '',
      suggested_short_name: String(data.suggested_short_name || '').toUpperCase(), subject_discipline: data.subject_discipline || '',
      org_type: data.org_type || 'OTHER', sort_order: Number(data.sort_order) || 99, is_other_option: !!data.is_other_option,
      active: data.active !== false
    };
    if (data.preset_id) return t.update(data.preset_id, row, session.userId, data.row_version);
    return t.insert(row, session.userId);
  }

  return {
    validateCode: validateCode, findDuplicates: findDuplicates, requestRegistration: requestRegistration, listRequests: listRequests,
    approve: approve, reject: reject, createShell: createShell, profile: profile, updateProfile: updateProfile, uploadLogo: uploadLogo,
    publicProfile: publicProfile, publicLogo: publicLogo, listActive: listActive, listAll: listAll, presets: presets,
    upsertPreset: upsertPreset,
    /** Kept for setup and tests: creates a staff user with a known temporary password. */
    createStaffUser: function (orgId, user, roleAssignment, actor) { return Users.createWithPassword(orgId, user, roleAssignment, actor); }
  };
})();

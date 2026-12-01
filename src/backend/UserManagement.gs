/**
 * Staff users and role assignments inside one organisation.
 *
 * Delegation rules (who may appoint whom):
 *   ORG_ADMIN       may assign ORG_ADMIN, DISTRICT_ADMIN, MANDAL_COORDINATOR, SCHOOL_COORDINATOR, GUIDE_TEACHER, EVALUATOR
 *   DISTRICT_ADMIN  may assign MANDAL_COORDINATOR, SCHOOL_COORDINATOR, GUIDE_TEACHER, EVALUATOR, inside their own district only
 * Students are never created here (registration module). Platform administrators are never created here.
 * The last active ORG_ADMIN of an organisation cannot be removed or deactivated.
 *
 * New users never receive a password by email: they get a one-time activation link (valid ACTIVATION_HOURS)
 * and choose their own password. The same link mechanism is used for password resets.
 */
var Users = (function () {
  var ASSIGNABLE = {
    ORG_ADMIN: ['ORG_ADMIN', 'DISTRICT_ADMIN', 'MANDAL_COORDINATOR', 'SCHOOL_COORDINATOR', 'GUIDE_TEACHER', 'EVALUATOR'],
    DISTRICT_ADMIN: ['MANDAL_COORDINATOR', 'SCHOOL_COORDINATOR', 'GUIDE_TEACHER', 'EVALUATOR']
  };
  var REQUIRED_SCOPE = {
    ORG_ADMIN: null, DISTRICT_ADMIN: 'district', MANDAL_COORDINATOR: 'mandal', SCHOOL_COORDINATOR: 'school',
    GUIDE_TEACHER: 'school', EVALUATOR: null
  };

  function isOrgAdmin(session) { return session.roles.some(function (r) { return r.role_code === 'ORG_ADMIN'; }); }
  function callerDistricts(session) {
    return session.roles.filter(function (r) { return r.role_code === 'DISTRICT_ADMIN'; }).map(function (r) { return r.district_id; });
  }

  /** Fills district and mandal from the master geography and checks every ID exists. */
  function resolveScope(assignment) {
    var a = {
      role_code: assignment.role_code, exam_id: assignment.exam_id || '', district_id: assignment.district_id || '',
      mandal_id: assignment.mandal_id || '', school_id: assignment.school_id || ''
    };
    if (!Object.prototype.hasOwnProperty.call(REQUIRED_SCOPE, a.role_code)) throw new AppError('VALIDATION_FAILED', 'This role cannot be assigned here');
    var need = REQUIRED_SCOPE[a.role_code];
    var p = Db.platform();
    if (a.school_id) {
      var s = p.table('SCHOOLS').get(a.school_id);
      if (!s) throw new AppError('VALIDATION_FAILED', 'Unknown school');
      a.mandal_id = s.mandal_id; a.district_id = s.district_id;
    } else if (a.mandal_id) {
      var m = p.table('MANDALS').get(a.mandal_id);
      if (!m) throw new AppError('VALIDATION_FAILED', 'Unknown mandal');
      a.district_id = m.district_id;
    } else if (a.district_id) {
      if (!p.table('DISTRICTS').get(a.district_id)) throw new AppError('VALIDATION_FAILED', 'Unknown district');
    }
    if (need === 'district' && !a.district_id) throw new AppError('VALIDATION_FAILED', 'Choose a district for this role');
    if (need === 'mandal' && !a.mandal_id) throw new AppError('VALIDATION_FAILED', 'Choose a mandal for this role');
    if (need === 'school' && !a.school_id) throw new AppError('VALIDATION_FAILED', 'Choose a school for this role');
    if (a.role_code === 'ORG_ADMIN') { a.district_id = ''; a.mandal_id = ''; a.school_id = ''; }
    return a;
  }

  /** Throws unless the caller may grant this (already resolved) assignment. */
  function checkCanAssign(session, a) {
    var allowed = [];
    session.roles.forEach(function (r) { (ASSIGNABLE[r.role_code] || []).forEach(function (c) { allowed.push(c); }); });
    if (allowed.indexOf(a.role_code) === -1) throw new AppError('PERMISSION_DENIED', 'You cannot assign the role ' + a.role_code);
    if (!isOrgAdmin(session) && callerDistricts(session).indexOf(a.district_id) === -1) {
      throw new AppError('SCOPE_DENIED', 'You can assign roles only inside your own district');
    }
  }

  /** Throws unless the caller may manage this existing user (all their roles must be within the caller's reach). */
  function checkCanManageUser(session, userId) {
    if (isOrgAdmin(session)) return;
    var mine = callerDistricts(session);
    var roles = Db.forOrg(session.orgId).table('USER_ROLES').find({ user_id: userId, status: 'ACTIVE' });
    var ok = roles.length > 0 && roles.every(function (r) {
      return ASSIGNABLE.DISTRICT_ADMIN.indexOf(r.role_code) !== -1 && mine.indexOf(r.district_id) !== -1;
    });
    if (!ok) throw new AppError('SCOPE_DENIED', 'This user is outside your district');
  }

  function activeOrgAdminCount(db, excludingUserId, excludingAssignmentId) {
    var activeUsers = {};
    db.table('USERS').find({ status: 'ACTIVE' }).forEach(function (u) { activeUsers[u.user_id] = true; });
    return db.table('USER_ROLES').find(function (r) {
      return r.role_code === 'ORG_ADMIN' && r.status === 'ACTIVE' && activeUsers[r.user_id] &&
        r.user_id !== excludingUserId && r.assignment_id !== excludingAssignmentId;
    }).length;
  }

  // ------------------------------------------------------------ activation links
  function issueActivation(db, userId, actor) {
    var token = Utils.randomToken();
    db.table('USERS').update(userId, {
      activation_token_hash: Utils.sha256Hex(token),
      activation_expires_at: new Date(Date.now() + Config.get('ACTIVATION_HOURS') * 3600000).toISOString()
    }, actor);
    var url = Config.webAppUrl();
    var link = (url || '<web app URL>') + '?org=' + encodeURIComponent(db.org.org_code) + '&activate=' + token;
    return { link: link, expiresInHours: Config.get('ACTIVATION_HOURS') };
  }

  function sendActivation(db, user, activation, isReset) {
    var orgName = db.org.full_name;
    var body = (isReset ? 'A password reset was requested for your account at ' : 'An account has been created for you at ') + orgName + '.\n\n' +
      'Open this link to choose your password. It works once and expires in ' + activation.expiresInHours + ' hours:\n' + activation.link + '\n\n' +
      'If you did not expect this email, ignore it.';
    return Mailer.send(user.email, orgName + ': ' + (isReset ? 'reset your password' : 'activate your account'), body);
  }

  function addAssignment(db, userId, a, actor) {
    var row = db.table('USER_ROLES').insert({ user_id: userId, role_code: a.role_code, exam_id: a.exam_id, district_id: a.district_id,
      mandal_id: a.mandal_id, school_id: a.school_id }, actor);
    if (a.role_code === 'GUIDE_TEACHER') {
      var teachers = db.table('TEACHERS');
      var user = db.table('USERS').get(userId);
      var existing = teachers.findOne({ user_id: userId });
      if (existing) teachers.update(existing.teacher_id, { is_guide_teacher: true, school_id: a.school_id, mandal_id: a.mandal_id, district_id: a.district_id }, actor);
      else teachers.insert({ user_id: userId, name: user.name, email: user.email, mobile: user.mobile, school_id: a.school_id,
        mandal_id: a.mandal_id, district_id: a.district_id, is_guide_teacher: true }, actor);
    }
    return row;
  }

  function newUserRow(db, user, actor) {
    var email = Utils.normalizeEmail(user.email);
    if (!Utils.isValidEmail(email)) throw new AppError('VALIDATION_FAILED', 'A valid email is required');
    if (!user.name || String(user.name).trim().length < 2) throw new AppError('VALIDATION_FAILED', 'Name is required');
    var mobile = '';
    if (user.mobile) {
      mobile = Utils.normalizeMobile(user.mobile);
      if (!mobile) throw new AppError('VALIDATION_FAILED', 'Mobile must be a valid 10-digit Indian mobile number');
    }
    if (db.table('USERS').findOne(function (u) { return Utils.normalizeEmail(u.email) === email; })) {
      throw new AppError('DUPLICATE', 'A user with this email already exists in this organisation');
    }
    return db.table('USERS').insert({ name: String(user.name).trim(), email: email, mobile: mobile, failed_logins: 0,
      otp_required: !!user.otp_required }, actor);
  }

  // ------------------------------------------------------------ public operations
  /** Used by provisioning (first organisation administrator) and by create(). */
  function createWithActivation(orgId, user, assignment, actor) {
    var db = Db.forOrg(orgId);
    var a = resolveScope(assignment);
    var row = newUserRow(db, user, actor);
    addAssignment(db, row.user_id, a, actor);
    var activation = issueActivation(db, row.user_id, actor);
    var mail = sendActivation(db, row, activation, false);
    activation.emailSent = mail.sent;
    activation.emailProblem = mail.sent ? '' : mail.reason;
    return { user: row, activation: activation };
  }

  /** Development data and tests only: user with a known temporary password. */
  function createWithPassword(orgId, user, assignment, actor) {
    var db = Db.forOrg(orgId);
    var a = resolveScopeLenient(assignment);
    var row = newUserRow(db, user, actor);
    var temp = Utils.randomToken().substring(0, 12);
    var h = Auth.hashFor(temp);
    db.table('USERS').update(row.user_id, { password_hash: h.hash, salt: h.salt }, actor);
    db.table('USER_ROLES').insert({ user_id: row.user_id, role_code: a.role_code, exam_id: a.exam_id || '', district_id: a.district_id || '',
      mandal_id: a.mandal_id || '', school_id: a.school_id || '' }, actor);
    return { user: row, temporaryPassword: temp };
  }

  function resolveScopeLenient(a) { return a || { role_code: 'ORG_ADMIN' }; }

  function create(session, input) {
    var a = resolveScope(input.assignment || {});
    checkCanAssign(session, a);
    var result = createWithActivation(session.orgId, input, a, session.userId);
    return { userId: result.user.user_id, activation: result.activation };
  }

  function list(session) {
    var db = Db.forOrg(session.orgId);
    var roles = db.table('USER_ROLES').find({ status: 'ACTIVE' });
    var mine = callerDistricts(session);
    var org = isOrgAdmin(session);
    return db.table('USERS').find().map(function (u) {
      var userRoles = roles.filter(function (r) { return r.user_id === u.user_id; });
      return {
        userId: u.user_id, name: u.name, email: u.email, mobile: u.mobile, status: u.status,
        activationPending: !!u.activation_token_hash, lastLoginAt: u.last_login_at, rowVersion: u.row_version,
        roles: userRoles.map(function (r) {
          return { assignmentId: r.assignment_id, roleCode: r.role_code, districtId: r.district_id, mandalId: r.mandal_id, schoolId: r.school_id, examId: r.exam_id };
        })
      };
    }).filter(function (u) {
      if (org) return true;
      return u.roles.length > 0 && u.roles.every(function (r) { return mine.indexOf(r.districtId) !== -1; });
    });
  }

  function assignRole(session, userId, assignment) {
    var db = Db.forOrg(session.orgId);
    if (!db.table('USERS').get(userId)) throw new AppError('NOT_FOUND', 'User not found');
    checkCanManageUser(session, userId);
    var a = resolveScope(assignment || {});
    checkCanAssign(session, a);
    var dup = db.table('USER_ROLES').findOne(function (r) {
      return r.user_id === userId && r.status === 'ACTIVE' && r.role_code === a.role_code && r.district_id === a.district_id &&
        r.mandal_id === a.mandal_id && r.school_id === a.school_id && r.exam_id === a.exam_id;
    });
    if (dup) throw new AppError('DUPLICATE', 'This user already has this role');
    return { assignmentId: addAssignment(db, userId, a, session.userId).assignment_id };
  }

  function revokeRole(session, assignmentId) {
    var db = Db.forOrg(session.orgId);
    var r = db.table('USER_ROLES').get(assignmentId);
    if (!r || r.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Role assignment not found');
    checkCanManageUser(session, r.user_id);
    if (r.role_code === 'ORG_ADMIN' && activeOrgAdminCount(db, null, assignmentId) === 0) {
      throw new AppError('LAST_ORG_ADMIN', 'The organisation must keep at least one active organisation administrator');
    }
    db.table('USER_ROLES').update(assignmentId, { status: 'INACTIVE', valid_to: Utils.nowIso() }, session.userId);
    return { revoked: true };
  }

  function setActive(session, userId, active) {
    var db = Db.forOrg(session.orgId);
    var u = db.table('USERS').get(userId);
    if (!u) throw new AppError('NOT_FOUND', 'User not found');
    if (userId === session.userId) throw new AppError('NOT_ALLOWED', 'You cannot change your own account status');
    checkCanManageUser(session, userId);
    if (!active && activeOrgAdminCount(db, userId, null) === 0) {
      throw new AppError('LAST_ORG_ADMIN', 'The organisation must keep at least one active organisation administrator');
    }
    db.table('USERS').update(userId, { status: active ? 'ACTIVE' : 'INACTIVE', activation_token_hash: active ? u.activation_token_hash : '' }, session.userId);
    return { status: active ? 'ACTIVE' : 'INACTIVE' };
  }

  function sendReset(session, userId) {
    var db = Db.forOrg(session.orgId);
    var u = db.table('USERS').get(userId);
    if (!u || u.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'User not found or inactive');
    checkCanManageUser(session, userId);
    var activation = issueActivation(db, userId, session.userId);
    var mail = sendActivation(db, u, activation, true);
    activation.emailSent = mail.sent;
    activation.emailProblem = mail.sent ? '' : mail.reason;
    return { activation: activation };
  }

  /** Public: sets a password from an activation or reset link. */
  function activate(orgCode, token, password) {
    var code = String(orgCode || '').trim().toUpperCase();
    var org = Db.platform().table('ORGANIZATIONS').findOne(function (o) {
      return String(o.org_code).toUpperCase() === code && o.status === 'ACTIVE';
    });
    if (!org) throw new AppError('ACTIVATION_INVALID', 'This link has expired or was already used. Ask your administrator for a new one.');
    var db = Db.forOrg(org.org_id);
    var hash = Utils.sha256Hex(String(token || ''));
    var u = db.table('USERS').findOne(function (x) { return x.activation_token_hash && Utils.safeEqual(x.activation_token_hash, hash); });
    if (!u || u.status !== 'ACTIVE' || Utils.isPast(u.activation_expires_at)) {
      throw new AppError('ACTIVATION_INVALID', 'This link has expired or was already used. Ask your administrator for a new one.');
    }
    if (!password || String(password).length < 10) throw new AppError('VALIDATION_FAILED', 'The password must have at least 10 characters');
    var h = Auth.hashFor(password);
    db.table('USERS').update(u.user_id, { password_hash: h.hash, salt: h.salt, activation_token_hash: '', activation_expires_at: '',
      failed_logins: 0, locked_until: '' }, u.user_id);
    return { activated: true, email: u.email };
  }

  return {
    create: create, createWithActivation: createWithActivation, createWithPassword: createWithPassword, list: list,
    assignRole: assignRole, revokeRole: revokeRole, setActive: setActive, sendReset: sendReset, activate: activate,
    ASSIGNABLE: ASSIGNABLE
  };
})();

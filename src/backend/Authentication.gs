/**
 * Logins for the three kinds of user.
 *
 *   Students:      organisation code + registration number + PIN       (decision D2)
 *   Staff:         organisation code + email + password (+ email OTP when otp_required)
 *   Platform admin: email + password (+ email OTP when otp_required)
 *
 * Wrong credentials always return the same message, so nobody can learn which
 * registration numbers or emails exist. After MAX_FAILED_LOGINS failures the account
 * is locked for LOCKOUT_MINUTES.
 */
var Auth = (function () {
  var GENERIC = 'The details entered are not correct';
  var OTP_PREFIX = 'otp:';

  function orgByCode(orgCode) {
    var code = String(orgCode || '').trim().toUpperCase();
    if (!code) throw new AppError('VALIDATION_FAILED', 'Organisation code is required');
    var org = Db.platform().table('ORGANIZATIONS').findOne(function (o) {
      return String(o.org_code).toUpperCase() === code && o.status === 'ACTIVE';
    });
    if (!org) throw new AppError('AUTH_FAILED', GENERIC);
    return org;
  }

  function checkLock(row) {
    if (row.locked_until && !Utils.isPast(row.locked_until)) {
      throw new AppError('AUTH_LOCKED', 'Too many wrong attempts. Try again after ' + Config.get('LOCKOUT_MINUTES') + ' minutes.');
    }
  }

  function recordFailure(table, pkValue, row) {
    var failures = (Number(row.failed_logins) || 0) + 1;
    var patch = { failed_logins: failures };
    if (failures >= Config.get('MAX_FAILED_LOGINS')) {
      patch.locked_until = Utils.addMinutes(Utils.nowIso(), Config.get('LOCKOUT_MINUTES'));
      patch.failed_logins = 0;
    }
    table.update(pkValue, patch, 'auth');
  }

  function recordSuccess(table, pkValue, located) {
    var patch = { failed_logins: 0, locked_until: '', last_login_at: Utils.nowIso() };
    if (located && located.__row) {
      // Student logins: hundreds arrive when an exam opens, so the student's own row is written directly
      // (no script lock, no whole-sheet read). The row is checked to still hold this student first.
      table.writeAt(located.__row, [Object.assign({}, located, patch)], [pkValue], 'auth');
      return;
    }
    table.update(pkValue, patch, 'auth');
  }

  function verifySecret(secret, row, hashField) {
    if (!row[hashField] || !row.salt) return false;
    return Utils.safeEqual(Utils.hashSecret(String(secret || ''), row.salt), row[hashField]);
  }

  // ------------------------------------------------------------ OTP (email, for administrators)
  function startOtp(principal, email) {
    var code = Utils.randomDigits(Config.get('OTP_LENGTH'));
    var challengeId = Utils.randomToken();
    var record = { principal: principal, codeHash: Utils.sha256Hex(challengeId + ':' + code), tries: 0 };
    CacheService.getScriptCache().put(OTP_PREFIX + Utils.sha256Hex(challengeId), JSON.stringify(record), Config.get('OTP_MINUTES') * 60);
    if (MailApp.getRemainingDailyQuota() < 1) {
      throw new AppError('OTP_UNAVAILABLE', 'The daily email limit has been reached; one-time codes cannot be sent until tomorrow.');
    }
    MailApp.sendEmail({
      to: email,
      subject: 'Your sign-in code',
      body: 'Your one-time sign-in code is ' + code + '. It is valid for ' + Config.get('OTP_MINUTES') +
        ' minutes. If you did not try to sign in, ignore this email.'
    });
    return { otpRequired: true, challengeId: challengeId };
  }

  function verifyOtp(challengeId, code) {
    var cache = CacheService.getScriptCache();
    var k = OTP_PREFIX + Utils.sha256Hex(String(challengeId || ''));
    var raw = cache.get(k);
    if (!raw) throw new AppError('AUTH_FAILED', 'The code has expired. Sign in again.');
    var record = JSON.parse(raw);
    if (!Utils.safeEqual(Utils.sha256Hex(challengeId + ':' + String(code || '').trim()), record.codeHash)) {
      record.tries++;
      if (record.tries >= 5) cache.remove(k); else cache.put(k, JSON.stringify(record), Config.get('OTP_MINUTES') * 60);
      throw new AppError('AUTH_FAILED', GENERIC);
    }
    cache.remove(k);
    return issue(record.principal);
  }

  function issue(principal) {
    var created = Sessions.create(principal);
    return { token: created.token, me: publicView(created.session) };
  }

  function publicView(session) {
    return {
      userType: session.userType,
      name: session.name,
      orgId: session.orgId || null,
      orgCode: session.orgCode || null,
      roles: (session.roles || []).map(function (r) { return r.role_code; }),
      permissions: session.permissions,
      expiresAt: session.expiresAt
    };
  }

  // ------------------------------------------------------------ student
  function loginStudent(orgCode, registrationNumber, pin) {
    var org = orgByCode(orgCode);
    var db = Db.forOrg(org.org_id);
    var creds = db.table('STUDENT_CREDENTIALS');
    var regNo = String(registrationNumber || '').trim().toUpperCase();
    var row = creds.findWithRow(function (c) { return String(c.registration_number).toUpperCase() === regNo; })[0] || null;
    if (!row) throw new AppError('AUTH_FAILED', GENERIC);
    checkLock(row);
    if (!verifySecret(pin, row, 'pin_hash')) {
      recordFailure(creds, row.student_id, row);
      throw new AppError('AUTH_FAILED', GENERIC);
    }
    var student = db.table('STUDENTS').get(row.student_id);
    if (!student || student.status !== 'ACTIVE') throw new AppError('AUTH_FAILED', GENERIC);
    recordSuccess(creds, row.student_id, row);
    var roles = [{ role_code: 'STUDENT', district_id: student.district_id, mandal_id: student.mandal_id, school_id: student.school_id }];
    return issue({
      userType: 'STUDENT', userId: student.student_id, orgId: org.org_id, orgCode: org.org_code, name: student.name,
      roles: roles, permissions: Authz.permissionsFor(['STUDENT']), mustChangePin: !!row.must_change
    });
  }

  // ------------------------------------------------------------ staff
  function loginStaff(orgCode, email, password) {
    var org = orgByCode(orgCode);
    var db = Db.forOrg(org.org_id);
    var users = db.table('USERS');
    var e = Utils.normalizeEmail(email);
    var row = users.findOne(function (u) { return Utils.normalizeEmail(u.email) === e; });
    if (!row || row.status !== 'ACTIVE') throw new AppError('AUTH_FAILED', GENERIC);
    checkLock(row);
    if (!verifySecret(password, row, 'password_hash')) {
      recordFailure(users, row.user_id, row);
      throw new AppError('AUTH_FAILED', GENERIC);
    }
    recordSuccess(users, row.user_id);
    var now = Utils.nowIso();
    var assignments = db.table('USER_ROLES').find(function (a) {
      return a.user_id === row.user_id && a.status === 'ACTIVE' &&
        (!a.valid_from || a.valid_from <= now) && (!a.valid_to || a.valid_to > now);
    }).map(function (a) {
      return { role_code: a.role_code, exam_id: a.exam_id, district_id: a.district_id, mandal_id: a.mandal_id, school_id: a.school_id };
    });
    if (!assignments.length) throw new AppError('AUTH_NO_ROLE', 'Your account has no active role. Contact your administrator.');
    var teacher = db.table('TEACHERS').findOne({ user_id: row.user_id });
    var principal = {
      userType: 'STAFF', userId: row.user_id, orgId: org.org_id, orgCode: org.org_code, name: row.name,
      roles: assignments, permissions: Authz.permissionsFor(assignments.map(function (a) { return a.role_code; })),
      teacherId: teacher ? teacher.teacher_id : null
    };
    if (row.otp_required) return startOtp(principal, row.email);
    return issue(principal);
  }

  // ------------------------------------------------------------ platform administrator
  function loginPlatform(email, password) {
    var users = Db.platform().table('PLATFORM_USERS');
    var e = Utils.normalizeEmail(email);
    var row = users.findOne(function (u) { return Utils.normalizeEmail(u.email) === e; });
    if (!row || row.status !== 'ACTIVE') throw new AppError('AUTH_FAILED', GENERIC);
    checkLock(row);
    if (!verifySecret(password, row, 'password_hash')) {
      recordFailure(users, row.user_id, row);
      throw new AppError('AUTH_FAILED', GENERIC);
    }
    recordSuccess(users, row.user_id);
    var principal = {
      userType: 'PLATFORM', userId: row.user_id, orgId: null, orgCode: null, name: row.name,
      roles: [{ role_code: 'PLATFORM_ADMIN' }], permissions: Authz.permissionsFor(['PLATFORM_ADMIN'])
    };
    if (row.otp_required) return startOtp(principal, row.email);
    return issue(principal);
  }

  // ------------------------------------------------------------ password / PIN change
  function changeSecret(session, current, next) {
    var minLen = session.userType === 'STUDENT' ? 6 : 10;
    if (!next || String(next).length < minLen) {
      throw new AppError('VALIDATION_FAILED', 'The new ' + (session.userType === 'STUDENT' ? 'PIN' : 'password') +
        ' must have at least ' + minLen + ' characters');
    }
    var table, pk, field;
    if (session.userType === 'STUDENT') { table = Db.forOrg(session.orgId).table('STUDENT_CREDENTIALS'); pk = session.userId; field = 'pin_hash'; }
    else if (session.userType === 'STAFF') { table = Db.forOrg(session.orgId).table('USERS'); pk = session.userId; field = 'password_hash'; }
    else { table = Db.platform().table('PLATFORM_USERS'); pk = session.userId; field = 'password_hash'; }
    var row = table.get(pk);
    if (!row || !verifySecret(current, row, field)) throw new AppError('AUTH_FAILED', GENERIC);
    var salt = Utils.newSalt();
    var patch = { salt: salt };
    patch[field] = Utils.hashSecret(String(next), salt);
    if (session.userType === 'STUDENT') patch.must_change = false;
    table.update(pk, patch, session.userId);
    return { changed: true };
  }

  /** Builds the stored fields for a new secret (used by setup, registration and resets). */
  function hashFor(secret) {
    var salt = Utils.newSalt();
    return { salt: salt, hash: Utils.hashSecret(String(secret), salt) };
  }

  return {
    loginStudent: loginStudent,
    loginStaff: loginStaff,
    loginPlatform: loginPlatform,
    verifyOtp: verifyOtp,
    changeSecret: changeSecret,
    hashFor: hashFor,
    publicView: publicView,
    GENERIC_MESSAGE: GENERIC
  };
})();

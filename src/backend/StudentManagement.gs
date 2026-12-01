/**
 * Student and guide-teacher registration (architecture: "Student registration: guide teacher and phone numbers").
 *
 *   - Registration numbers: <ORG CODE><6-digit sequence>, unique within the organisation, issued under a lock.
 *   - Every student has a guide teacher, a parent or guardian mobile (required), and optionally their own mobile.
 *   - A likely duplicate (same name, date of birth and school) is registered but held for review, never silently refused.
 *   - PINs are issued once, shown once for the PIN slip, and stored only as a salted hash.
 *   - Who may register where follows the role scope: school coordinator -> own school, mandal coordinator -> own mandal,
 *     district administrator -> own district, organisation administrator -> anywhere.
 *   - Phone numbers are shown masked unless the caller holds STUDENT.CONTACT.VIEW_FULL.
 */
var Students = (function () {
  var STATUS = { PENDING: 'PENDING_VERIFICATION', VERIFIED: 'VERIFIED', REJECTED: 'REJECTED', DUPLICATE: 'DUPLICATE_REVIEW' };
  var GENDERS = ['M', 'F', 'O', ''];
  var RELATIONSHIPS = ['FATHER', 'MOTHER', 'GUARDIAN', 'OTHER'];
  var IMPORT_MAX_ROWS = 1000;

  // ------------------------------------------------------------ scope
  function schoolOrThrow(schoolId) {
    var s = Db.platform().table('SCHOOLS').get(schoolId);
    if (!s || s.status !== 'ACTIVE') throw new AppError('VALIDATION_FAILED', 'Unknown school');
    return s;
  }

  function requireSchoolInScope(session, school) {
    Authz.requireRecord(session, { org_id: session.orgId, district_id: school.district_id, mandal_id: school.mandal_id, school_id: school.school_id });
  }

  // ------------------------------------------------------------ registration numbers
  function reserveNumbers(db, count, actor) {
    return Db.withLock(function () {
      var cfg = db.table('CONFIG');
      var row = cfg.get('registration_sequence');
      var start = row ? Number(row.value) || 0 : 0;
      if (row) cfg.update('registration_sequence', { value: String(start + count) }, actor);
      else cfg.insert({ config_key: 'registration_sequence', value: String(count), value_type: 'number', description: 'Last registration number issued' }, actor);
      var out = [];
      for (var i = 1; i <= count; i++) out.push(db.org.org_code + ('000000' + (start + i)).slice(-6));
      return out;
    });
  }

  // ------------------------------------------------------------ validation
  function cleanStudent(input, rowLabel) {
    var where = rowLabel ? rowLabel + ': ' : '';
    var name = String(input.name || '').trim();
    if (name.length < 2 || name.length > 100) throw new AppError('VALIDATION_FAILED', where + 'Student name is required (2 to 100 characters)');
    var cls = String(input.class || '').trim();
    if (!/^(?:[1-9]|1[0-2])$/.test(cls)) throw new AppError('VALIDATION_FAILED', where + 'Class must be a number from 1 to 12');
    var gender = String(input.gender || '').trim().toUpperCase().charAt(0);
    if (GENDERS.indexOf(gender) === -1) throw new AppError('VALIDATION_FAILED', where + 'Gender must be M, F or O');
    var dob = String(input.date_of_birth || '').trim();
    if (dob) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob) || /^(\d{2})[\/.-](\d{2})[\/.-](\d{4})$/.exec(dob);
      if (!m) throw new AppError('VALIDATION_FAILED', where + 'Date of birth must be YYYY-MM-DD or DD/MM/YYYY');
      dob = m[1].length === 4 ? m[1] + '-' + m[2] + '-' + m[3] : m[3] + '-' + m[2] + '-' + m[1];
      var d = new Date(dob + 'T00:00:00Z');
      if (isNaN(d.getTime()) || d.toISOString().substring(0, 10) !== dob || d.getTime() > Date.now()) {
        throw new AppError('VALIDATION_FAILED', where + 'Date of birth is not a real past date');
      }
    }
    var studentMobile = '';
    if (input.student_mobile) {
      studentMobile = Utils.normalizeMobile(input.student_mobile);
      if (!studentMobile) throw new AppError('VALIDATION_FAILED', where + 'Student mobile must be a valid 10-digit Indian mobile number');
    }
    var guardianName = String(input.guardian_name || '').trim();
    if (guardianName.length < 2) throw new AppError('VALIDATION_FAILED', where + 'Parent or guardian name is required');
    var rel = String(input.guardian_relationship || 'GUARDIAN').trim().toUpperCase();
    if (RELATIONSHIPS.indexOf(rel) === -1) throw new AppError('VALIDATION_FAILED', where + 'Relationship must be FATHER, MOTHER, GUARDIAN or OTHER');
    var guardianMobile = Utils.normalizeMobile(input.guardian_mobile);
    if (!guardianMobile) throw new AppError('VALIDATION_FAILED', where + 'Parent or guardian mobile is required (valid 10-digit Indian mobile number)');
    var guardianEmail = Utils.normalizeEmail(input.guardian_email);
    if (guardianEmail && !Utils.isValidEmail(guardianEmail)) throw new AppError('VALIDATION_FAILED', where + 'Guardian email is not valid');
    return {
      name: name, name_te: String(input.name_te || '').trim(), name_hi: String(input.name_hi || '').trim(), class: cls, gender: gender,
      date_of_birth: dob, student_mobile: studentMobile, guardian_name: guardianName, guardian_relationship: rel,
      guardian_mobile: guardianMobile, guardian_email: guardianEmail
    };
  }

  function duplicateHash(name, dob, schoolId) {
    return Utils.sha256Hex(Utils.normalizeName(name) + '|' + (dob || '') + '|' + schoolId);
  }

  // ------------------------------------------------------------ guide teachers
  /** Finds a guide teacher at the school by mobile, or creates one (no login account needed). */
  function resolveGuideTeacher(db, school, input, actor, cache) {
    if (input.guide_teacher_id) {
      var t = db.table('TEACHERS').get(input.guide_teacher_id);
      if (!t || t.status !== 'ACTIVE') throw new AppError('VALIDATION_FAILED', 'Unknown guide teacher');
      if (t.school_id && t.school_id !== school.school_id) throw new AppError('VALIDATION_FAILED', 'The guide teacher belongs to another school');
      if (!t.is_guide_teacher) db.table('TEACHERS').update(t.teacher_id, { is_guide_teacher: true }, actor);
      return t.teacher_id;
    }
    var name = String(input.guide_teacher_name || '').trim();
    var mobile = Utils.normalizeMobile(input.guide_teacher_mobile);
    var subject = String(input.guide_teacher_subject || '').trim();
    if (!name || !mobile || !subject) {
      throw new AppError('VALIDATION_FAILED', 'Guide teacher is required: choose one, or give name, valid mobile and subject');
    }
    var email = Utils.normalizeEmail(input.guide_teacher_email);
    if (email && !Utils.isValidEmail(email)) throw new AppError('VALIDATION_FAILED', 'Guide teacher email is not valid');
    var key = school.school_id + '|' + mobile;
    if (cache && cache[key]) return cache[key];
    var existing = db.table('TEACHERS').findOne(function (x) { return x.mobile === mobile && x.school_id === school.school_id && x.status === 'ACTIVE'; });
    var id;
    if (existing) {
      id = existing.teacher_id;
      if (!existing.is_guide_teacher) db.table('TEACHERS').update(id, { is_guide_teacher: true }, actor);
    } else {
      id = db.table('TEACHERS').insert({ name: name, mobile: mobile, email: email, subject: subject, school_id: school.school_id,
        mandal_id: school.mandal_id, district_id: school.district_id, is_guide_teacher: true, mobile_verified: false }, actor).teacher_id;
    }
    if (cache) cache[key] = id;
    return id;
  }

  function guideTeachers(session, schoolId) {
    var school = schoolOrThrow(schoolId);
    requireSchoolInScope(session, school);
    return Db.forOrg(session.orgId).table('TEACHERS').find({ school_id: schoolId, is_guide_teacher: true, status: 'ACTIVE' })
      .map(function (t) { return { id: t.teacher_id, name: t.name, subject: t.subject, mobile: Utils.maskMobile(t.mobile) }; });
  }

  // ------------------------------------------------------------ PINs
  function newPinRecord(student) {
    var pin = Utils.randomDigits(6);
    var h = Auth.hashFor(pin);
    return { pin: pin, row: { student_id: student.student_id, registration_number: student.registration_number, pin_hash: h.hash, salt: h.salt,
      pin_issued_at: Utils.nowIso(), must_change: true, failed_logins: 0 } };
  }

  function slipFor(db, student, pin, school) {
    var url = Config.webAppUrl();
    return { studentId: student.student_id, name: student.name, registrationNumber: student.registration_number, pin: pin,
      class: student.class, school: school ? school.school_name : '', organisation: db.org.full_name,
      loginLink: (url || '<web app URL>') + '?org=' + encodeURIComponent(db.org.org_code) };
  }

  /** Issues new PINs (for slips) to students in the caller's scope. Old PINs stop working. */
  function issuePins(session, studentIds) {
    if (!Array.isArray(studentIds) || !studentIds.length || studentIds.length > 500) {
      throw new AppError('VALIDATION_FAILED', 'Choose between 1 and 500 students');
    }
    var db = Db.forOrg(session.orgId);
    var creds = db.table('STUDENT_CREDENTIALS');
    var schools = {};
    var slips = studentIds.map(function (id) {
      var s = db.table('STUDENTS').get(id);
      if (!s) throw new AppError('NOT_FOUND', 'Student not found');
      Authz.requireRecord(session, s);
      var rec = newPinRecord(s);
      if (creds.get(id)) creds.update(id, { pin_hash: rec.row.pin_hash, salt: rec.row.salt, pin_issued_at: rec.row.pin_issued_at, must_change: true,
        failed_logins: 0, locked_until: '' }, session.userId);
      else creds.insert(rec.row, session.userId);
      schools[s.school_id] = schools[s.school_id] || Db.platform().table('SCHOOLS').get(s.school_id);
      return slipFor(db, s, rec.pin, schools[s.school_id]);
    });
    return { slips: slips };
  }

  // ------------------------------------------------------------ register one
  function writeStudent(db, session, school, data, guideTeacherId, regNo, source) {
    var actor = session.userId;
    var dupHash = duplicateHash(data.name, data.date_of_birth, school.school_id);
    var isDup = !!db.table('STUDENTS').findOne(function (x) { return x.duplicate_check_hash === dupHash && x.status === 'ACTIVE'; });
    var student = db.table('STUDENTS').insert({
      registration_number: regNo, name: data.name, name_te: data.name_te, name_hi: data.name_hi, gender: data.gender, class: data.class,
      date_of_birth: data.date_of_birth, school_id: school.school_id, mandal_id: school.mandal_id, district_id: school.district_id,
      guide_teacher_id: guideTeacherId, eligibility_status: isDup ? STATUS.DUPLICATE : STATUS.PENDING, duplicate_check_hash: dupHash, source: source
    }, actor);
    var contacts = [{ student_id: student.student_id, contact_type: 'GUARDIAN', name: data.guardian_name, relationship: data.guardian_relationship,
      mobile: data.guardian_mobile, email: data.guardian_email, verified: false, consent_recorded: false }];
    if (data.student_mobile) contacts.push({ student_id: student.student_id, contact_type: 'STUDENT', name: data.name, mobile: data.student_mobile, verified: false });
    db.table('STUDENT_CONTACTS').insertMany(contacts, actor);
    var rec = newPinRecord(student);
    db.table('STUDENT_CREDENTIALS').insert(rec.row, actor);
    return { student: student, pin: rec.pin, duplicate: isDup };
  }

  function sharedMobileWarning(db, school, mobile) {
    if (!mobile) return false;
    var studentIds = {};
    db.table('STUDENTS').find({ school_id: school.school_id }).forEach(function (s) { studentIds[s.student_id] = true; });
    return !!db.table('STUDENT_CONTACTS').findOne(function (c) { return c.contact_type === 'STUDENT' && c.mobile === mobile && studentIds[c.student_id]; });
  }

  function register(session, input) {
    var school = schoolOrThrow(input.school_id);
    requireSchoolInScope(session, school);
    var data = cleanStudent(input);
    var db = Db.forOrg(session.orgId);
    var warnings = [];
    if (sharedMobileWarning(db, school, data.student_mobile)) warnings.push('Another student in this school already uses this student mobile number');
    var guideId = resolveGuideTeacher(db, school, input, session.userId, null);
    var regNo = reserveNumbers(db, 1, session.userId)[0];
    var res = writeStudent(db, session, school, data, guideId, regNo, 'FORM');
    if (res.duplicate) warnings.push('A student with the same name, date of birth and school already exists; this one is held for review');
    return { studentId: res.student.student_id, registrationNumber: regNo, status: res.student.eligibility_status, warnings: warnings,
      slip: slipFor(db, res.student, res.pin, school) };
  }

  // ------------------------------------------------------------ bulk import (CSV)
  /**
   * CSV columns: name, name_te, name_hi, gender, class, date_of_birth, udise_code (or school_id), student_mobile,
   * guardian_name, guardian_relationship, guardian_mobile, guardian_email, guide_teacher_name, guide_teacher_mobile,
   * guide_teacher_subject, guide_teacher_email.
   * Every row is checked first; good rows are registered, bad rows are reported by line. Nothing half-written.
   */
  function importCsv(session, csv) {
    var rows = Geography.parseCsv(csv);
    if (rows.length < 2) throw new AppError('VALIDATION_FAILED', 'The file needs a header row and at least one student');
    if (rows.length - 1 > IMPORT_MAX_ROWS) throw new AppError('VALIDATION_FAILED', 'At most ' + IMPORT_MAX_ROWS + ' students per file; split it');
    var header = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
    ['name', 'class', 'guardian_name', 'guardian_mobile'].forEach(function (c) {
      if (header.indexOf(c) === -1) throw new AppError('VALIDATION_FAILED', 'Column ' + c + ' is missing');
    });
    if (header.indexOf('udise_code') === -1 && header.indexOf('school_id') === -1) throw new AppError('VALIDATION_FAILED', 'Column udise_code (or school_id) is missing');

    var db = Db.forOrg(session.orgId);
    var schoolsByUdise = {}, schoolsById = {};
    Db.platform().table('SCHOOLS').find({ status: 'ACTIVE' }).forEach(function (s) { schoolsById[s.school_id] = s; if (s.udise_code) schoolsByUdise[s.udise_code] = s; });

    var ok = [], errors = [];
    for (var i = 1; i < rows.length; i++) {
      var obj = {};
      header.forEach(function (h, k) { obj[h] = rows[i][k] === undefined ? '' : String(rows[i][k]).trim(); });
      try {
        var school = obj.school_id ? schoolsById[obj.school_id] : schoolsByUdise[String(obj.udise_code).replace(/\s/g, '')];
        if (!school) throw new AppError('VALIDATION_FAILED', 'Unknown school (check udise_code)');
        if (!Authz.canAccessRecord(session, { org_id: session.orgId, district_id: school.district_id, mandal_id: school.mandal_id, school_id: school.school_id })) {
          throw new AppError('SCOPE_DENIED', 'This school is outside your scope');
        }
        var data = cleanStudent(obj);
        if (!obj.guide_teacher_name || !Utils.normalizeMobile(obj.guide_teacher_mobile) || !obj.guide_teacher_subject) {
          throw new AppError('VALIDATION_FAILED', 'Guide teacher name, valid mobile and subject are required');
        }
        ok.push({ line: i + 1, school: school, data: data, raw: obj });
      } catch (e) {
        errors.push({ line: i + 1, message: e.message });
      }
    }
    if (!ok.length) return { registered: 0, heldForReview: 0, errors: errors, slips: [] };

    var numbers = reserveNumbers(db, ok.length, session.userId);
    var teacherCache = {}, slips = [], held = 0;
    var seenHashes = {};
    db.table('STUDENTS').find({ status: 'ACTIVE' }).forEach(function (s) { if (s.duplicate_check_hash) seenHashes[s.duplicate_check_hash] = true; });
    var studentRows = [], contactRows = [], credRows = [], pins = [];
    ok.forEach(function (r, idx) {
      var guideId = resolveGuideTeacher(db, r.school, r.raw, session.userId, teacherCache);
      var hash = duplicateHash(r.data.name, r.data.date_of_birth, r.school.school_id);
      var dup = !!seenHashes[hash];
      seenHashes[hash] = true;
      if (dup) held++;
      var id = Utils.newId('STU');
      var st = { student_id: id, registration_number: numbers[idx], name: r.data.name, name_te: r.data.name_te, name_hi: r.data.name_hi,
        gender: r.data.gender, class: r.data.class, date_of_birth: r.data.date_of_birth, school_id: r.school.school_id, mandal_id: r.school.mandal_id,
        district_id: r.school.district_id, guide_teacher_id: guideId, eligibility_status: dup ? STATUS.DUPLICATE : STATUS.PENDING,
        duplicate_check_hash: hash, source: 'IMPORT' };
      studentRows.push(st);
      contactRows.push({ student_id: id, contact_type: 'GUARDIAN', name: r.data.guardian_name, relationship: r.data.guardian_relationship,
        mobile: r.data.guardian_mobile, email: r.data.guardian_email, verified: false, consent_recorded: false });
      if (r.data.student_mobile) contactRows.push({ student_id: id, contact_type: 'STUDENT', name: r.data.name, mobile: r.data.student_mobile, verified: false });
      var rec = newPinRecord(st);
      credRows.push(rec.row);
      pins.push({ st: st, pin: rec.pin, school: r.school });
    });
    db.table('STUDENTS').insertMany(studentRows, session.userId);
    db.table('STUDENT_CONTACTS').insertMany(contactRows, session.userId);
    db.table('STUDENT_CREDENTIALS').insertMany(credRows, session.userId);
    pins.forEach(function (p) { slips.push(slipFor(db, p.st, p.pin, p.school)); });
    return { registered: studentRows.length, heldForReview: held, errors: errors, slips: slips };
  }

  // ------------------------------------------------------------ search, view, correct, verify
  /** One read of the schools sheet per request, not one per student. */
  function schoolNames() {
    var map = {};
    Db.platform().table('SCHOOLS').find().forEach(function (s) { map[s.school_id] = s.school_name; });
    return map;
  }

  function view(session, student, contacts, teacher, full, names) {
    var guardian = contacts.filter(function (c) { return c.contact_type === 'GUARDIAN'; })[0] || {};
    var own = contacts.filter(function (c) { return c.contact_type === 'STUDENT'; })[0] || {};
    var mask = function (m) { return full ? (m || '') : Utils.maskMobile(m); };
    return {
      studentId: student.student_id, registrationNumber: student.registration_number, name: student.name, nameTe: student.name_te,
      nameHi: student.name_hi, gender: student.gender, class: student.class, dateOfBirth: full ? student.date_of_birth : '',
      schoolId: student.school_id, schoolName: (names && names[student.school_id]) || '', mandalId: student.mandal_id, districtId: student.district_id, status: student.eligibility_status,
      remarks: student.verification_remarks, rowVersion: student.row_version,
      guardianName: guardian.name || '', guardianRelationship: guardian.relationship || '', guardianMobile: mask(guardian.mobile),
      guardianEmail: full ? (guardian.email || '') : '', studentMobile: mask(own.mobile),
      guideTeacher: teacher ? { id: teacher.teacher_id, name: teacher.name, subject: teacher.subject, mobile: mask(teacher.mobile) } : null
    };
  }

  function search(session, filter) {
    filter = filter || {};
    var db = Db.forOrg(session.orgId);
    var q = Utils.normalizeName(filter.text || '');
    var rows = db.table('STUDENTS').find(function (s) {
      if (s.status !== 'ACTIVE') return false;
      if (filter.schoolId && s.school_id !== filter.schoolId) return false;
      if (filter.mandalId && s.mandal_id !== filter.mandalId) return false;
      if (filter.districtId && s.district_id !== filter.districtId) return false;
      if (filter.class && s.class !== String(filter.class)) return false;
      if (filter.status && s.eligibility_status !== filter.status) return false;
      if (q && Utils.normalizeName(s.name).indexOf(q) === -1 && Utils.normalizeName(s.registration_number).indexOf(q) === -1) return false;
      return true;
    }).filter(Authz.scopeFilter(session));
    var total = rows.length;
    var limit = Math.min(Number(filter.limit) || Config.get('DEFAULT_PAGE_SIZE'), Config.get('MAX_PAGE_SIZE'));
    var offset = Math.max(Number(filter.offset) || 0, 0);
    rows = rows.slice(offset, offset + limit);
    var ids = {};
    rows.forEach(function (r) { ids[r.student_id] = true; });
    var contacts = db.table('STUDENT_CONTACTS').find(function (c) { return ids[c.student_id]; });
    var teachers = {};
    db.table('TEACHERS').find().forEach(function (t) { teachers[t.teacher_id] = t; });
    var full = Authz.has(session, 'STUDENT.CONTACT.VIEW_FULL');
    var names = schoolNames();
    return {
      total: total, offset: offset, limit: limit,
      students: rows.map(function (s) {
        return view(session, s, contacts.filter(function (c) { return c.student_id === s.student_id; }), teachers[s.guide_teacher_id], full, names);
      })
    };
  }

  function getOne(session, studentId) {
    var db = Db.forOrg(session.orgId);
    var s = db.table('STUDENTS').get(studentId);
    if (!s) throw new AppError('NOT_FOUND', 'Student not found');
    Authz.requireRecord(session, s);
    return view(session, s, db.table('STUDENT_CONTACTS').find({ student_id: studentId }), s.guide_teacher_id ? db.table('TEACHERS').get(s.guide_teacher_id) : null,
      Authz.has(session, 'STUDENT.CONTACT.VIEW_FULL'), schoolNames());
  }

  /** Corrections before verification closes: names, class, gender, date of birth, contacts, guide teacher. */
  function correct(session, studentId, input, rowVersion) {
    var db = Db.forOrg(session.orgId);
    var s = db.table('STUDENTS').get(studentId);
    if (!s) throw new AppError('NOT_FOUND', 'Student not found');
    Authz.requireRecord(session, s);
    var guardian = db.table('STUDENT_CONTACTS').findOne({ student_id: studentId, contact_type: 'GUARDIAN' }) || {};
    var own = db.table('STUDENT_CONTACTS').findOne({ student_id: studentId, contact_type: 'STUDENT' });
    var merged = {
      name: input.name !== undefined ? input.name : s.name, name_te: input.name_te !== undefined ? input.name_te : s.name_te,
      name_hi: input.name_hi !== undefined ? input.name_hi : s.name_hi, class: input.class !== undefined ? input.class : s.class,
      gender: input.gender !== undefined ? input.gender : s.gender, date_of_birth: input.date_of_birth !== undefined ? input.date_of_birth : s.date_of_birth,
      student_mobile: input.student_mobile !== undefined ? input.student_mobile : (own ? own.mobile : ''),
      guardian_name: input.guardian_name !== undefined ? input.guardian_name : guardian.name,
      guardian_relationship: input.guardian_relationship !== undefined ? input.guardian_relationship : guardian.relationship,
      guardian_mobile: input.guardian_mobile !== undefined ? input.guardian_mobile : guardian.mobile,
      guardian_email: input.guardian_email !== undefined ? input.guardian_email : guardian.email
    };
    var data = cleanStudent(merged);
    var patch = { name: data.name, name_te: data.name_te, name_hi: data.name_hi, class: data.class, gender: data.gender, date_of_birth: data.date_of_birth,
      duplicate_check_hash: duplicateHash(data.name, data.date_of_birth, s.school_id) };
    if (input.guide_teacher_id || input.guide_teacher_name) {
      patch.guide_teacher_id = resolveGuideTeacher(db, schoolOrThrow(s.school_id), input, session.userId, null);
    }
    db.table('STUDENTS').update(studentId, patch, session.userId, rowVersion);
    if (guardian.contact_id) {
      db.table('STUDENT_CONTACTS').update(guardian.contact_id, { name: data.guardian_name, relationship: data.guardian_relationship,
        mobile: data.guardian_mobile, email: data.guardian_email }, session.userId);
    }
    if (own && own.contact_id) db.table('STUDENT_CONTACTS').update(own.contact_id, { mobile: data.student_mobile, status: data.student_mobile ? 'ACTIVE' : 'INACTIVE' }, session.userId);
    else if (data.student_mobile) db.table('STUDENT_CONTACTS').insert({ student_id: studentId, contact_type: 'STUDENT', name: data.name, mobile: data.student_mobile }, session.userId);
    return getOne(session, studentId);
  }

  /** Verification by mandal coordinators and above. decision: VERIFIED or REJECTED (reason required). */
  function verify(session, studentIds, decision, remarks) {
    if ([STATUS.VERIFIED, STATUS.REJECTED].indexOf(decision) === -1) throw new AppError('VALIDATION_FAILED', 'Decision must be VERIFIED or REJECTED');
    if (decision === STATUS.REJECTED && (!remarks || String(remarks).trim().length < 3)) throw new AppError('VALIDATION_FAILED', 'Give a reason for rejecting');
    if (!Array.isArray(studentIds) || !studentIds.length || studentIds.length > 500) throw new AppError('VALIDATION_FAILED', 'Choose between 1 and 500 students');
    var db = Db.forOrg(session.orgId);
    var done = 0;
    studentIds.forEach(function (id) {
      var s = db.table('STUDENTS').get(id);
      if (!s) throw new AppError('NOT_FOUND', 'Student not found');
      Authz.requireRecord(session, s);
      db.table('STUDENTS').update(id, { eligibility_status: decision, verified_by: session.userId, verified_at: Utils.nowIso(),
        verification_remarks: String(remarks || '').trim() }, session.userId);
      done++;
    });
    return { updated: done };
  }

  return {
    STATUS: STATUS, register: register, importCsv: importCsv, search: search, getOne: getOne, correct: correct, verify: verify,
    issuePins: issuePins, guideTeachers: guideTeachers
  };
})();

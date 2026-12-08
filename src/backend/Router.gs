/**
 * The action table and the single dispatch path.
 *
 * Every browser call goes: api(action, payload, token) -> Router.dispatch -> handler.
 * Order of checks: known action -> session -> rate limit -> permission -> input -> idempotency -> handler -> audit.
 * An action that is not in this table cannot be called, so a new function is never exposed by accident.
 *
 * Action definition:
 *   public:     true = no session needed (login, public profile)
 *   permission: permission code required (ignored when public)
 *   write:      true = audited and protected by clientRequestId idempotency
 *   validate:   function(payload) throwing AppError('VALIDATION_FAILED', ...)
 *   handler:    function(ctx) where ctx = { session, payload, requestId, token }
 */
var Router = (function () {

  function str(payload, field, required, max) {
    var v = payload ? payload[field] : undefined;
    if (v === undefined || v === null || v === '') {
      if (required) throw new AppError('VALIDATION_FAILED', field + ' is required');
      return;
    }
    if (typeof v !== 'string' && typeof v !== 'number') throw new AppError('VALIDATION_FAILED', field + ' must be text');
    if (String(v).length > (max || 200)) throw new AppError('VALIDATION_FAILED', field + ' is too long');
  }

  function logo(l) {
    if (l === undefined || l === null || l === '') return;
    if (typeof l !== 'object' || typeof l.base64 !== 'string' || typeof l.mimeType !== 'string') {
      throw new AppError('VALIDATION_FAILED', 'logo must have base64 and mimeType');
    }
    if (l.base64.length > Math.ceil(Config.get('LOGO_MAX_BYTES') * 4 / 3) + 8) throw new AppError('VALIDATION_FAILED', 'Logo must be smaller than 300 KB');
  }

  function assignment(a) {
    if (!a || typeof a !== 'object') throw new AppError('VALIDATION_FAILED', 'assignment is required');
    str(a, 'role_code', true, 30);
    ['district_id', 'mandal_id', 'school_id', 'exam_id'].forEach(function (f) { str(a, f, false, 20); });
  }

  function bigText(v, max) {
    if (v === undefined || v === null) return;
    if (typeof v !== 'string') throw new AppError('VALIDATION_FAILED', 'Text expected');
    if (v.length > max) throw new AppError('VALIDATION_FAILED', 'Text is too long');
  }

  function image(i) {
    if (i === undefined || i === null || i === '') return;
    if (typeof i !== 'object' || typeof i.base64 !== 'string' || typeof i.mimeType !== 'string') throw new AppError('VALIDATION_FAILED', 'image must have base64 and mimeType');
    if (i.base64.length > 2.8 * 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'Image must be smaller than 2 MB');
  }

  function questionInput(q) {
    if (!q || typeof q !== 'object') throw new AppError('VALIDATION_FAILED', 'question is required');
    bigText(q.stem_html, 20000);
    ['subject', 'chapter', 'topic', 'question_type', 'difficulty', 'language'].forEach(function (f) { str(q, f, false, 120); });
    if (q.options !== undefined) {
      if (!Array.isArray(q.options) || q.options.length > 6) throw new AppError('VALIDATION_FAILED', 'At most 6 options');
      q.options.forEach(function (o) { if (!o || typeof o !== 'object') throw new AppError('VALIDATION_FAILED', 'Invalid option'); bigText(o.option_html, 4000); });
    }
    image(q.image);
    if (q.key) bigText(q.key.explanation_html, 20000);
  }

  function paperMeta(m) {
    if (!m || typeof m !== 'object') throw new AppError('VALIDATION_FAILED', 'Paper details are required');
    ['title', 'district_scope'].forEach(function (f) { str(m, f, false, 200); });
    ['class', 'subject', 'language', 'delivery_mode', 'exam_id', 'stage_id'].forEach(function (f) { str(m, f, false, 80); });
    bigText(m.instructions_html, 20000);
  }

  function holdInput(p) {
    str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'reasonCategory', true, 30); str(p, 'remarks', true, 2000);
    if (p.flagIds !== undefined && (!Array.isArray(p.flagIds) || p.flagIds.length > 50)) throw new AppError('VALIDATION_FAILED', 'flagIds must be a list');
  }

  function examInput(e) {
    if (!e || typeof e !== 'object') throw new AppError('VALIDATION_FAILED', 'Examination details are required');
    ['exam_kind', 'academic_year', 'security_level'].forEach(function (f) { str(e, f, false, 20); });
    ['subject', 'title_custom', 'title_te'].forEach(function (f) { str(e, f, false, 200); });
    if (e.classes !== undefined && !Array.isArray(e.classes) && typeof e.classes !== 'string') throw new AppError('VALIDATION_FAILED', 'classes must be a list');
    bigText(e.instructions_html, 20000);
  }

  function sittingInput(x) {
    if (!x || typeof x !== 'object') throw new AppError('VALIDATION_FAILED', 'Sitting details are required');
    str(x, 'title', false, 120); str(x, 'late_start_rule', false, 20);
  }

  function savePayload(p) {
    str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'sessionKey', true, 64);
    if (typeof p.seq !== 'number' || p.seq < 0 || p.seq > 1e9) throw new AppError('VALIDATION_FAILED', 'seq must be a number');
    if (p.answers !== undefined) {
      if (!p.answers || typeof p.answers !== 'object' || Array.isArray(p.answers)) throw new AppError('VALIDATION_FAILED', 'answers must be an object');
      var keys = Object.keys(p.answers);
      if (keys.length > 500) throw new AppError('VALIDATION_FAILED', 'Too many answers');
      keys.forEach(function (k) {
        var a = p.answers[k];
        if (!/^\d{1,3}$/.test(k) || !a || typeof a !== 'object') throw new AppError('VALIDATION_FAILED', 'Invalid answer');
        str(a, 'v', false, 20);
      });
    }
    if (p.events !== undefined && (!Array.isArray(p.events) || p.events.length > 2000)) throw new AppError('VALIDATION_FAILED', 'Too many events');
  }

  function paperFile(f) {
    if (!f || typeof f !== 'object' || typeof f.base64 !== 'string' || typeof f.mimeType !== 'string') throw new AppError('VALIDATION_FAILED', 'Choose a file to upload');
    if (f.base64.length > Math.ceil(10 * 1024 * 1024 * 4 / 3) + 8) throw new AppError('VALIDATION_FAILED', 'The file must be smaller than 10 MB');
    str(f, 'fileName', false, 150);
  }

  function studentFields(p) {
    ['name', 'name_te', 'name_hi', 'guardian_name', 'guide_teacher_name', 'guide_teacher_subject'].forEach(function (f) { str(p, f, false, 100); });
    ['gender', 'class', 'guardian_relationship', 'date_of_birth', 'student_mobile', 'guardian_mobile', 'guide_teacher_mobile', 'guide_teacher_id']
      .forEach(function (f) { str(p, f, false, 20); });
    ['guardian_email', 'guide_teacher_email'].forEach(function (f) { str(p, f, false, 150); });
  }

  function idList(list) {
    if (!Array.isArray(list) || !list.length || list.length > 500) throw new AppError('VALIDATION_FAILED', 'Choose between 1 and 500 students');
    list.forEach(function (id) { if (typeof id !== 'string' || id.length > 20) throw new AppError('VALIDATION_FAILED', 'Invalid student ID'); });
  }

  var ACTIONS = {
    'system.ping': {
      public: true,
      handler: function () { return { ok: true, app: Config.get('APP_NAME'), configured: Config.isConfigured(), serverTime: Utils.nowIso() }; }
    },
    'org.publicProfile': {
      public: true,
      validate: function (p) { str(p, 'orgCode', true, 10); },
      handler: function (ctx) { return Organizations.publicProfile(ctx.payload.orgCode); }
    },
    'org.listActive': {
      public: true,
      handler: function () { return Organizations.listActive(); }
    },
    'auth.loginStudent': {
      public: true, loginKey: function (p) { return 'stu:' + p.orgCode + ':' + p.registrationNumber; },
      validate: function (p) { str(p, 'orgCode', true, 10); str(p, 'registrationNumber', true, 40); str(p, 'pin', true, 64); },
      handler: function (ctx) { return Auth.loginStudent(ctx.payload.orgCode, ctx.payload.registrationNumber, ctx.payload.pin); }
    },
    'auth.loginStaff': {
      public: true, loginKey: function (p) { return 'stf:' + p.orgCode + ':' + p.email; },
      validate: function (p) { str(p, 'orgCode', true, 10); str(p, 'email', true, 200); str(p, 'password', true, 200); },
      handler: function (ctx) { return Auth.loginStaff(ctx.payload.orgCode, ctx.payload.email, ctx.payload.password); }
    },
    'auth.loginPlatform': {
      public: true, loginKey: function (p) { return 'plt:' + p.email; },
      validate: function (p) { str(p, 'email', true, 200); str(p, 'password', true, 200); },
      handler: function (ctx) { return Auth.loginPlatform(ctx.payload.email, ctx.payload.password); }
    },
    'auth.verifyOtp': {
      public: true, loginKey: function (p) { return 'otp:' + p.challengeId; },
      validate: function (p) { str(p, 'challengeId', true, 128); str(p, 'code', true, 12); },
      handler: function (ctx) { return Auth.verifyOtp(ctx.payload.challengeId, ctx.payload.code); }
    },
    'auth.logout': {
      permission: 'AUTH.SELF', write: true,
      handler: function (ctx) { Sessions.revoke(ctx.token); return { loggedOut: true }; }
    },
    'auth.me': {
      permission: 'AUTH.SELF',
      handler: function (ctx) { return Auth.publicView(ctx.session); }
    },
    'auth.changeSecret': {
      permission: 'AUTH.SELF', write: true,
      validate: function (p) { str(p, 'current', true, 200); str(p, 'next', true, 200); },
      handler: function (ctx) { return Auth.changeSecret(ctx.session, ctx.payload.current, ctx.payload.next); }
    },
    'platform.health': {
      permission: 'PLATFORM.HEALTH.VIEW',
      handler: function () { return Health.summary(); }
    },
    // ---------------------------------------------------------------- organisation registration (public)
    'org.presets': {
      public: true,
      handler: function () { return Organizations.presets(false); }
    },
    'org.requestRegistration': {
      public: true, loginKey: function (p) { return 'reg:' + p.contact_email; },
      validate: function (p) {
        ['full_name', 'full_name_te', 'full_name_hi', 'subject_discipline', 'contact_name', 'contact_email'].forEach(function (f) { str(p, f, false, 150); });
        str(p, 'short_name', false, 10); str(p, 'contact_mobile', false, 20); str(p, 'preset_id', false, 20); str(p, 'org_type', false, 30);
        logo(p.logo);
      },
      handler: function (ctx) { return Organizations.requestRegistration(ctx.payload); }
    },
    'org.logo': {
      public: true,
      validate: function (p) { str(p, 'orgCode', true, 10); },
      handler: function (ctx) { return Organizations.publicLogo(ctx.payload.orgCode); }
    },
    'auth.activate': {
      public: true, loginKey: function (p) { return 'act:' + p.orgCode; },
      validate: function (p) { str(p, 'orgCode', true, 10); str(p, 'token', true, 128); str(p, 'password', true, 200); },
      handler: function (ctx) { return Users.activate(ctx.payload.orgCode, ctx.payload.token, ctx.payload.password); }
    },

    // ---------------------------------------------------------------- platform administration
    'platform.organizations.list': {
      permission: 'PLATFORM.ORG.MANAGE',
      handler: function () { return Organizations.listAll(); }
    },
    'platform.organizations.resume': {
      permission: 'PLATFORM.ORG.MANAGE', write: true,
      validate: function (p) { str(p, 'orgId', true, 20); },
      handler: function (ctx) {
        var req = Db.platform().table('ORG_REGISTRATION_REQUESTS').findOne({ org_id: ctx.payload.orgId });
        var result = Provisioning.provision(null, {
          orgId: ctx.payload.orgId, actor: ctx.session.userId, logoSourceFileId: req ? req.logo_file_id : '',
          adminContact: req ? { name: req.contact_name, email: req.contact_email, mobile: req.contact_mobile } : null
        });
        if (req && req.state === 'SUBMITTED') {
          Db.platform().table('ORG_REGISTRATION_REQUESTS').update(req.request_id, { state: 'APPROVED', decided_by: ctx.session.userId, decided_at: Utils.nowIso() }, ctx.session.userId);
        }
        return { steps: result.steps, activation: result.activation };
      }
    },
    'platform.requests.list': {
      permission: 'PLATFORM.ORG.MANAGE',
      validate: function (p) { str(p, 'state', false, 20); },
      handler: function (ctx) { return Organizations.listRequests(ctx.payload.state || null); }
    },
    'platform.requests.approve': {
      permission: 'PLATFORM.ORG.MANAGE', write: true,
      validate: function (p) { str(p, 'requestId', true, 20); str(p, 'short_name', false, 10); },
      handler: function (ctx) {
        try {
          return Organizations.approve(ctx.session, ctx.payload.requestId, { short_name: ctx.payload.short_name });
        } catch (e) {
          // Record which organisation was created, so the platform administrator can resume it.
          if (e instanceof AppError && e.code === 'PROVISIONING_FAILED' && e.detail && e.detail.orgId) {
            Db.platform().table('ORG_REGISTRATION_REQUESTS').update(ctx.payload.requestId, { org_id: e.detail.orgId }, ctx.session.userId);
          }
          throw e;
        }
      }
    },
    'platform.requests.reject': {
      permission: 'PLATFORM.ORG.MANAGE', write: true,
      validate: function (p) { str(p, 'requestId', true, 20); str(p, 'reason', true, 500); },
      handler: function (ctx) { return Organizations.reject(ctx.session, ctx.payload.requestId, ctx.payload.reason); }
    },
    'platform.presets.list': {
      permission: 'PLATFORM.PRESET.MANAGE',
      handler: function () { return Organizations.presets(true); }
    },
    'platform.presets.upsert': {
      permission: 'PLATFORM.PRESET.MANAGE', write: true,
      validate: function (p) {
        ['display_name', 'display_name_te', 'display_name_hi', 'subject_discipline'].forEach(function (f) { str(p, f, false, 150); });
        str(p, 'suggested_short_name', false, 10); str(p, 'org_type', false, 30); str(p, 'preset_id', false, 20);
      },
      handler: function (ctx) { return Organizations.upsertPreset(ctx.session, ctx.payload); }
    },
    'platform.geo.import': {
      permission: 'PLATFORM.GEO.MANAGE', write: true,
      validate: function (p) {
        if (typeof p.csv !== 'string' || !p.csv.trim()) throw new AppError('VALIDATION_FAILED', 'csv text is required');
        if (p.csv.length > 3 * 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'The file is larger than 3 MB; split it');
      },
      handler: function (ctx) { return Geography.importCsv(ctx.session, ctx.payload.csv); }
    },
    'platform.geo.counts': {
      permission: 'PLATFORM.GEO.MANAGE',
      handler: function () { return Geography.counts(); }
    },

    // ---------------------------------------------------------------- organisation profile and users
    'org.profile.get': {
      permission: 'AUTH.SELF',
      handler: function (ctx) {
        if (!ctx.session.orgId) throw new AppError('PERMISSION_DENIED', 'No organisation in this session');
        return Organizations.profile(ctx.session.orgId);
      }
    },
    'org.profile.update': {
      permission: 'ORG.SETTINGS.MANAGE', write: true,
      validate: function (p) {
        if (!p.patch || typeof p.patch !== 'object') throw new AppError('VALIDATION_FAILED', 'patch is required');
        Object.keys(p.patch).forEach(function (k) { str(p.patch, k, false, 200); });
      },
      handler: function (ctx) { return Organizations.updateProfile(ctx.session, ctx.payload.patch, ctx.payload.rowVersion); }
    },
    'org.logo.upload': {
      permission: 'ORG.SETTINGS.MANAGE', write: true,
      validate: function (p) { if (!p.logo) throw new AppError('VALIDATION_FAILED', 'logo is required'); logo(p.logo); },
      handler: function (ctx) { return Organizations.uploadLogo(ctx.session, ctx.payload.logo); }
    },
    'users.list': {
      permission: 'USER.MANAGE',
      handler: function (ctx) { return Users.list(ctx.session); }
    },
    'users.create': {
      permission: 'USER.MANAGE', write: true,
      validate: function (p) { str(p, 'name', true, 100); str(p, 'email', true, 200); str(p, 'mobile', false, 20); assignment(p.assignment); },
      handler: function (ctx) { return Users.create(ctx.session, ctx.payload); }
    },
    'users.assignRole': {
      permission: 'ROLE.ASSIGN', write: true,
      validate: function (p) { str(p, 'userId', true, 20); assignment(p.assignment); },
      handler: function (ctx) { return Users.assignRole(ctx.session, ctx.payload.userId, ctx.payload.assignment); }
    },
    'users.revokeRole': {
      permission: 'ROLE.ASSIGN', write: true,
      validate: function (p) { str(p, 'assignmentId', true, 20); },
      handler: function (ctx) { return Users.revokeRole(ctx.session, ctx.payload.assignmentId); }
    },
    'users.setActive': {
      permission: 'USER.MANAGE', write: true,
      validate: function (p) { str(p, 'userId', true, 20); if (typeof p.active !== 'boolean') throw new AppError('VALIDATION_FAILED', 'active must be true or false'); },
      handler: function (ctx) { return Users.setActive(ctx.session, ctx.payload.userId, ctx.payload.active); }
    },
    'users.sendReset': {
      permission: 'USER.MANAGE', write: true,
      validate: function (p) { str(p, 'userId', true, 20); },
      handler: function (ctx) { return Users.sendReset(ctx.session, ctx.payload.userId); }
    },
    'geo.districts': {
      permission: 'AUTH.SELF',
      handler: function () { return Geography.districts(); }
    },
    'geo.mandals': {
      permission: 'AUTH.SELF',
      validate: function (p) { str(p, 'districtId', true, 20); },
      handler: function (ctx) { return Geography.mandals(ctx.payload.districtId); }
    },
    'geo.schools': {
      permission: 'AUTH.SELF',
      validate: function (p) { str(p, 'mandalId', true, 20); },
      handler: function (ctx) { return Geography.schools(ctx.payload.mandalId); }
    },
    // ---------------------------------------------------------------- students and guide teachers (Phase 4)
    'students.register': {
      permission: 'STUDENT.REGISTER', write: true,
      validate: function (p) { studentFields(p); str(p, 'school_id', true, 20); },
      handler: function (ctx) { return Students.register(ctx.session, ctx.payload); }
    },
    'students.import': {
      permission: 'STUDENT.REGISTER', write: true,
      validate: function (p) {
        if (typeof p.csv !== 'string' || !p.csv.trim()) throw new AppError('VALIDATION_FAILED', 'csv text is required');
        if (p.csv.length > 2 * 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'The file is larger than 2 MB; split it');
      },
      handler: function (ctx) { return Students.importCsv(ctx.session, ctx.payload.csv); }
    },
    'students.search': {
      permission: 'STUDENT.VIEW',
      validate: function (p) {
        ['text', 'schoolId', 'mandalId', 'districtId', 'status'].forEach(function (f) { str(p, f, false, 60); });
        str(p, 'class', false, 2);
      },
      handler: function (ctx) { return Students.search(ctx.session, ctx.payload); }
    },
    'students.get': {
      permission: 'STUDENT.VIEW',
      validate: function (p) { str(p, 'studentId', true, 20); },
      handler: function (ctx) { return Students.getOne(ctx.session, ctx.payload.studentId); }
    },
    'students.correct': {
      permission: 'STUDENT.REGISTER', write: true,
      validate: function (p) { str(p, 'studentId', true, 20); if (!p.changes || typeof p.changes !== 'object') throw new AppError('VALIDATION_FAILED', 'changes are required'); studentFields(p.changes); },
      handler: function (ctx) { return Students.correct(ctx.session, ctx.payload.studentId, ctx.payload.changes, ctx.payload.rowVersion); }
    },
    'students.verify': {
      permission: 'STUDENT.VERIFY', write: true,
      validate: function (p) { idList(p.studentIds); str(p, 'decision', true, 30); str(p, 'remarks', false, 300); },
      handler: function (ctx) { return Students.verify(ctx.session, ctx.payload.studentIds, ctx.payload.decision, ctx.payload.remarks); }
    },
    'students.issuePins': {
      permission: 'STUDENT.REGISTER', write: true,
      validate: function (p) { idList(p.studentIds); },
      handler: function (ctx) { return Students.issuePins(ctx.session, ctx.payload.studentIds); }
    },
    'teachers.guideList': {
      permission: 'STUDENT.REGISTER',
      validate: function (p) { str(p, 'schoolId', true, 20); },
      handler: function (ctx) { return Students.guideTeachers(ctx.session, ctx.payload.schoolId); }
    },
    // ---------------------------------------------------------------- question bank and papers (Phase 5)
    'questions.search': {
      permission: 'QUESTION.MANAGE',
      validate: function (p) { ['text', 'subject', 'type', 'keyState', 'paperId'].forEach(function (f) { str(p, f, false, 80); }); str(p, 'class', false, 10); },
      handler: function (ctx) { return Questions.search(ctx.session, ctx.payload); }
    },
    'questions.get': {
      permission: 'QUESTION.MANAGE',
      validate: function (p) { str(p, 'questionId', true, 20); },
      handler: function (ctx) { return Questions.get(ctx.session, ctx.payload.questionId); }
    },
    'questions.create': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) { questionInput(p.question); },
      handler: function (ctx) { return Questions.create(ctx.session, ctx.payload.question); }
    },
    'questions.update': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) { str(p, 'questionId', true, 20); questionInput(p.question); },
      handler: function (ctx) { return Questions.update(ctx.session, ctx.payload.questionId, ctx.payload.question, ctx.payload.rowVersion); }
    },
    'questions.archive': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) { str(p, 'questionId', true, 20); },
      handler: function (ctx) { return Questions.archive(ctx.session, ctx.payload.questionId); }
    },
    'questions.image': {
      permission: 'QUESTION.MANAGE',
      validate: function (p) { str(p, 'fileId', true, 20); },
      handler: function (ctx) { return Questions.image(ctx.session, ctx.payload.fileId); }
    },
    'keys.get': {
      permission: 'QUESTION.MANAGE',
      validate: function (p) { str(p, 'questionId', true, 20); },
      handler: function (ctx) { return Questions.getKey(ctx.session, ctx.payload.questionId); }
    },
    'keys.set': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) { str(p, 'questionId', true, 20); if (!p.key || typeof p.key !== 'object') throw new AppError('VALIDATION_FAILED', 'key is required'); bigText(p.key.explanation_html, 20000); image(p.key.explanation_image); },
      handler: function (ctx) { return Questions.setKey(ctx.session, ctx.payload.questionId, ctx.payload.key); }
    },
    'keys.confirm': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) { str(p, 'questionId', true, 20); },
      handler: function (ctx) { return Questions.confirmKey(ctx.session, ctx.payload.questionId); }
    },
    'papers.list': {
      permission: 'PAPER.MANAGE',
      handler: function (ctx) { return Papers.list(ctx.session, !!ctx.payload.includeSuperseded); }
    },
    'papers.versions': {
      permission: 'PAPER.MANAGE',
      validate: function (p) { str(p, 'versionGroupId', true, 20); },
      handler: function (ctx) { return Papers.versions(ctx.session, ctx.payload.versionGroupId); }
    },
    'papers.upload': {
      permission: 'PAPER.MANAGE', write: true,
      validate: function (p) { paperMeta(p.meta); paperFile(p.file); },
      handler: function (ctx) { return Papers.upload(ctx.session, ctx.payload.meta, ctx.payload.file); }
    },
    'papers.replace': {
      permission: 'PAPER.MANAGE', write: true,
      validate: function (p) { str(p, 'paperId', true, 20); if (p.meta) paperMeta(p.meta); paperFile(p.file); },
      handler: function (ctx) { return Papers.replace(ctx.session, ctx.payload.paperId, ctx.payload.meta, ctx.payload.file); }
    },
    'papers.view': {
      permission: 'PAPER.VIEW_BEFORE_EXAM',
      validate: function (p) { str(p, 'paperId', true, 20); },
      handler: function (ctx) { return Papers.view(ctx.session, ctx.payload.paperId, !!ctx.payload.original); }
    },
    'papers.saveCut': {
      permission: 'PAPER.MANAGE', write: true,
      validate: function (p) {
        str(p, 'paperId', true, 20);
        if (!Array.isArray(p.questions)) throw new AppError('VALIDATION_FAILED', 'questions are required');
        p.questions.forEach(function (q) { image(q.image); bigText(q.explanation_html, 20000); str(q, 'correct_option', false, 1); str(q, 'section', false, 40); str(q, 'topic', false, 120); });
      },
      handler: function (ctx) { return Papers.saveCut(ctx.session, ctx.payload.paperId, ctx.payload.questions, !!ctx.payload.startOver); }
    },
    'papers.setQuestions': {
      permission: 'PAPER.MANAGE', write: true,
      validate: function (p) { str(p, 'paperId', true, 20); if (!Array.isArray(p.items)) throw new AppError('VALIDATION_FAILED', 'items are required'); p.items.forEach(function (it) { str(it, 'question_id', true, 20); str(it, 'section', false, 40); }); },
      handler: function (ctx) { return Papers.setQuestions(ctx.session, ctx.payload.paperId, ctx.payload.items); }
    },
    'papers.questions': {
      permission: 'PAPER.MANAGE',
      validate: function (p) { str(p, 'paperId', true, 20); },
      handler: function (ctx) { return Papers.questions(ctx.session, ctx.payload.paperId); }
    },
    'papers.readiness': {
      permission: 'PAPER.MANAGE',
      validate: function (p) { str(p, 'paperId', true, 20); },
      handler: function (ctx) { return Papers.readiness(ctx.session, ctx.payload.paperId); }
    },
    // ------------------------------------------------------------ examinations (Phase 6)
    'exams.list': {
      permission: 'EXAM.CONTROL',
      handler: function (ctx) { return Exams.list(ctx.session); }
    },
    'exams.get': {
      permission: 'EXAM.CONTROL',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) {
        return { exam: Exams.get(ctx.session, ctx.payload.examId), sittings: Sittings.list(ctx.session, ctx.payload.examId) };
      }
    },
    'exams.create': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { examInput(p.exam); },
      handler: function (ctx) { return Exams.create(ctx.session, ctx.payload.exam); }
    },
    'exams.update': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); examInput(p.exam); },
      handler: function (ctx) { return Exams.update(ctx.session, ctx.payload.examId, ctx.payload.exam, ctx.payload.rowVersion); }
    },
    'exams.publish': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Exams.publish(ctx.session, ctx.payload.examId); }
    },
    'sittings.create': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); sittingInput(p.sitting); },
      handler: function (ctx) { return Sittings.create(ctx.session, ctx.payload.examId, ctx.payload.sitting); }
    },
    'sittings.update': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'stageId', true, 20); sittingInput(p.sitting); },
      handler: function (ctx) { return Sittings.update(ctx.session, ctx.payload.stageId, ctx.payload.sitting, ctx.payload.rowVersion); }
    },
    'sittings.setPaper': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'stageId', true, 20); str(p, 'class', true, 2); str(p, 'paperId', true, 20); },
      handler: function (ctx) { return Sittings.setPaper(ctx.session, ctx.payload.stageId, ctx.payload.class, ctx.payload.paperId); }
    },
    'sittings.register': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) {
        str(p, 'stageId', true, 20); str(p, 'schoolId', false, 20); str(p, 'districtId', false, 20);
        if (p.classes !== undefined && (!Array.isArray(p.classes) || p.classes.length > 12)) throw new AppError('VALIDATION_FAILED', 'classes must be a list');
      },
      handler: function (ctx) {
        var p = ctx.payload;
        return SittingRegistration.addEligible(ctx.session, p.stageId, { classes: p.classes, schoolId: p.schoolId, districtId: p.districtId });
      }
    },
    'sittings.summary': {
      permission: 'EXAM.CONTROL',
      validate: function (p) { str(p, 'stageId', true, 20); },
      handler: function (ctx) { return SittingRegistration.summary(ctx.session, ctx.payload.stageId); }
    },
    'sittings.prepare': {
      permission: 'EXAM.MANAGE', write: true,
      validate: function (p) { str(p, 'stageId', true, 20); },
      handler: function (ctx) { return SittingRegistration.prepare(ctx.session, ctx.payload.stageId); }
    },
    'control.state': {
      permission: 'EXAM.CONTROL',
      validate: function (p) { str(p, 'stageId', true, 20); },
      handler: function (ctx) { return ExamControl.state(ctx.session, ctx.payload.stageId); }
    },
    'control.change': {
      permission: 'EXAM.CONTROL', write: true,
      validate: function (p) {
        str(p, 'stageId', true, 20); str(p, 'districtId', false, 20); str(p, 'entry', false, 4); str(p, 'session', false, 10);
        str(p, 'latestFinishAt', false, 40); str(p, 'reason', false, 300);
      },
      handler: function (ctx) { return ExamControl.change(ctx.session, ctx.payload.stageId, ctx.payload); }
    },
    'control.attempts': {
      permission: 'EXAM.CONTROL',
      validate: function (p) { str(p, 'stageId', true, 20); str(p, 'districtId', false, 20); str(p, 'state', false, 20); str(p, 'text', false, 60); },
      handler: function (ctx) { return ExamControl.attempts(ctx.session, ctx.payload.stageId, ctx.payload); }
    },
    'control.extend': {
      permission: 'EXAM.CONTROL', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'reason', true, 300); },
      handler: function (ctx) { var p = ctx.payload; return ExamControl.extend(ctx.session, p.examId, p.attemptId, p.minutes, p.reason); }
    },
    'control.finalize': {
      permission: 'EXAM.CONTROL', write: true,
      validate: function (p) { str(p, 'stageId', true, 20); str(p, 'districtId', false, 20); },
      handler: function (ctx) { return ExamEngine.finalizeBatch(ctx.session, ctx.payload.stageId, ctx.payload.districtId); }
    },
    // ------------------------------------------------------------ the student's test
    'exam.myTests': {
      permission: 'EXAM.TAKE',
      handler: function (ctx) { return ExamEngine.myTests(ctx.session); }
    },
    'exam.start': {
      permission: 'EXAM.TAKE', write: true,
      validate: function (p) {
        str(p, 'stageId', true, 20);
        if (p.client && typeof p.client !== 'object') throw new AppError('VALIDATION_FAILED', 'client must be an object');
        if (p.client) { str(p.client, 'browser', false, 80); str(p.client, 'uaHash', false, 64); }
      },
      handler: function (ctx) { return ExamEngine.start(ctx.session, ctx.payload.stageId, ctx.payload.client); }
    },
    'exam.paper': {
      permission: 'EXAM.TAKE',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'sessionKey', true, 64); },
      handler: function (ctx) { var p = ctx.payload; return ExamEngine.paper(ctx.session, p.examId, p.attemptId, p.sessionKey); }
    },
    // Saves are not audited one by one (hundreds a minute); the answer history and activity files record them.
    'exam.save': {
      permission: 'EXAM.TAKE',
      validate: function (p) { savePayload(p); },
      handler: function (ctx) { var p = ctx.payload; return ExamEngine.save(ctx.session, p.examId, p.attemptId, p); }
    },
    'exam.submit': {
      permission: 'EXAM.TAKE', write: true,
      validate: function (p) { savePayload(p); },
      handler: function (ctx) { var p = ctx.payload; return ExamEngine.submit(ctx.session, p.examId, p.attemptId, p); }
    },
    // ------------------------------------------------------------ activity and integrity (Phase 7)
    'activity.exams': {
      permission: 'ACTIVITY.VIEW',
      handler: function (ctx) {
        var inScope = Authz.scopeFilter(ctx.session);
        var evaluatorOnly = (ctx.session.roles || []).every(function (r) { return r.role_code === 'EVALUATOR'; });
        return Exams.list(ctx.session).filter(function (e) { return !evaluatorOnly || inScope({ exam_id: e.examId, org_id: ctx.session.orgId }); })
          .map(function (e) { return { exam: e, sittings: Sittings.list(ctx.session, e.examId) }; });
      }
    },
    'activity.process': {
      permission: 'INTEGRITY.DECIDE', write: true,
      validate: function (p) { str(p, 'stageId', true, 20); },
      handler: function (ctx) { return ActivityAnalysis.process(ctx.session, ctx.payload.stageId); }
    },
    'activity.report': {
      permission: 'ACTIVITY.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); },
      handler: function (ctx) { return Integrity.report(ctx.session, ctx.payload.examId, ctx.payload.attemptId); }
    },
    'activity.students': {
      permission: 'ACTIVITY.VIEW',
      validate: function (p) { str(p, 'stageId', true, 20); str(p, 'text', false, 60); str(p, 'state', false, 20); },
      handler: function (ctx) { return ExamControl.attempts(ctx.session, ctx.payload.stageId, ctx.payload); }
    },
    'integrity.dashboard': {
      permission: 'ACTIVITY.VIEW',
      validate: function (p) { str(p, 'stageId', true, 20); str(p, 'districtId', false, 20); str(p, 'code', false, 40); str(p, 'review', false, 20); },
      handler: function (ctx) { return Integrity.dashboard(ctx.session, ctx.payload.stageId, ctx.payload); }
    },
    'integrity.review': {
      permission: 'INTEGRITY.REVIEW', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'observation', true, 4000);
        str(p, 'recommendation', false, 30); str(p, 'decision', false, 30);
        if (p.document) { str(p.document, 'fileName', true, 120); str(p.document, 'base64', true, 7200000); }
      },
      handler: function (ctx) { var p = ctx.payload; return Integrity.review(ctx.session, p.examId, p.attemptId, p); }
    },
    'integrity.document': {
      permission: 'ACTIVITY.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'attemptId', true, 20); str(p, 'fileId', true, 20); },
      handler: function (ctx) { var p = ctx.payload; return Integrity.document(ctx.session, p.examId, p.attemptId, p.fileId); }
    },
    'time.analysis': {
      permission: 'ACTIVITY.VIEW',
      validate: function (p) { str(p, 'stageId', true, 20); },
      handler: function (ctx) { return TimeAnalysis.forStage(ctx.session, ctx.payload.stageId); }
    },
    'time.apply': {
      permission: 'QUESTION.MANAGE', write: true,
      validate: function (p) {
        if (!Array.isArray(p.items) || p.items.length > 500) throw new AppError('VALIDATION_FAILED', 'items must be a list');
        p.items.forEach(function (it) { str(it, 'questionId', true, 20); });
      },
      handler: function (ctx) { return TimeAnalysis.apply(ctx.session, ctx.payload.items); }
    },
    // ------------------------------------------------------------ results (Phase 8)
    'results.compute': {
      permission: 'RESULT.COMPUTE', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20);
        if (p.tieBreakers !== undefined && (!Array.isArray(p.tieBreakers) || p.tieBreakers.length > 6)) throw new AppError('VALIDATION_FAILED', 'tieBreakers must be a list');
      },
      handler: function (ctx) { var p = ctx.payload; return Ranking.compute(ctx.session, p.examId, { tieBreakers: p.tieBreakers, restart: !!p.restart }); }
    },
    'results.exams': {
      permission: 'RESULT.VIEW',
      handler: function (ctx) { return Ranking.exams(ctx.session); }
    },
    'results.runs': {
      permission: 'RESULT.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Ranking.runs(ctx.session, ctx.payload.examId); }
    },
    'results.approve': {
      permission: 'RESULT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'runId', true, 20); },
      handler: function (ctx) { return Ranking.approve(ctx.session, ctx.payload.examId, ctx.payload.runId); }
    },
    'results.publish': {
      permission: 'RESULT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'runId', true, 20); },
      handler: function (ctx) { var p = ctx.payload; return Ranking.publish(ctx.session, p.examId, p.runId, !!p.releaseSheets); }
    },
    'results.releaseSheets': {
      permission: 'RESULT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Ranking.releaseSheets(ctx.session, ctx.payload.examId); }
    },
    'results.merit': {
      permission: 'RESULT.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'runId', false, 20); str(p, 'class', false, 2); str(p, 'level', false, 10); str(p, 'scopeId', false, 20); },
      handler: function (ctx) { return Ranking.merit(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'shortlist.compute': {
      permission: 'RESULT.COMPUTE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); if (!p.rule || typeof p.rule !== 'object') throw new AppError('VALIDATION_FAILED', 'rule is required'); },
      handler: function (ctx) { return Ranking.shortlist(ctx.session, ctx.payload.examId, ctx.payload.rule); }
    },
    'shortlist.list': {
      permission: 'RESULT.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Ranking.shortlistView(ctx.session, ctx.payload.examId); }
    },
    'shortlist.approve': {
      permission: 'RESULT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'targetStageId', false, 20); },
      handler: function (ctx) { return Ranking.approveShortlist(ctx.session, ctx.payload.examId, ctx.payload.targetStageId); }
    },
    'holds.withhold': {
      permission: 'RESULT.HOLD.APPROVE', write: true,
      validate: function (p) { holdInput(p); },
      handler: function (ctx) { var p = ctx.payload; return ResultHolds.withhold(ctx.session, p.examId, p.attemptId, p); }
    },
    'holds.propose': {
      permission: 'RESULT.HOLD.PROPOSE', write: true,
      validate: function (p) { holdInput(p); },
      handler: function (ctx) { var p = ctx.payload; return ResultHolds.propose(ctx.session, p.examId, p.attemptId, p); }
    },
    'holds.approve': {
      permission: 'RESULT.HOLD.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); },
      handler: function (ctx) { return ResultHolds.approve(ctx.session, ctx.payload.examId, ctx.payload.holdId); }
    },
    'holds.reject': {
      permission: 'RESULT.HOLD.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); str(p, 'remarks', true, 2000); },
      handler: function (ctx) { var p = ctx.payload; return ResultHolds.reject(ctx.session, p.examId, p.holdId, p.remarks); }
    },
    'holds.decide': {
      permission: 'RESULT.HOLD.DECIDE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); str(p, 'decision', true, 10); str(p, 'remarks', true, 2000); },
      handler: function (ctx) { var p = ctx.payload; return ResultHolds.decide(ctx.session, p.examId, p.holdId, p.decision, p.remarks); }
    },
    'holds.informed': {
      permission: 'RESULT.HOLD.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); },
      handler: function (ctx) { return ResultHolds.markInformed(ctx.session, ctx.payload.examId, ctx.payload.holdId); }
    },
    'holds.notice': {
      permission: 'RESULT.HOLD.APPROVE',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); },
      handler: function (ctx) { return ResultHolds.notice(ctx.session, ctx.payload.examId, ctx.payload.holdId); }
    },
    'holds.list': {
      permission: 'RESULT.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'state', false, 12); },
      handler: function (ctx) { return ResultHolds.list(ctx.session, ctx.payload.examId, ctx.payload.state); }
    },
    'holds.document': {
      permission: 'RESULT.HOLD.APPROVE',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'holdId', true, 20); str(p, 'fileId', true, 20); },
      handler: function (ctx) { var p = ctx.payload; return ResultHolds.document(ctx.session, p.examId, p.holdId, p.fileId); }
    },
    'results.mine': {
      permission: 'RESULT.VIEW_OWN',
      handler: function (ctx) { return Ranking.mine(ctx.session); }
    },
    'results.sheet': {
      permission: 'RESULT.VIEW_OWN',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Ranking.sheet(ctx.session, ctx.payload.examId); }
    },
    'results.explain': {
      permission: 'RESULT.VIEW_OWN', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20); str(p, 'text', true, 4000);
        if (p.document) { str(p.document, 'fileName', true, 120); str(p.document, 'base64', true, 7200000); }
      },
      handler: function (ctx) { return ResultHolds.explain(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    // ------------------------------------------------------------ interviews and final selection (Phase 9)
    'interviews.exams': {
      permission: 'INTERVIEW.EVALUATE',
      handler: function (ctx) {
        var s = ctx.session;
        var admin = (s.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; });
        var panels = Db.forOrg(s.orgId).table('INTERVIEW_PANELS').find({ status: 'ACTIVE' });
        return Exams.list(s).filter(function (e) {
          return admin || panels.some(function (p) { return p.exam_id === e.examId && String(p.member_user_ids || '').split(',').indexOf(s.userId) !== -1; });
        });
      }
    },
    'interviews.overview': {
      permission: 'INTERVIEW.MANAGE',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Interviews.overview(ctx.session, ctx.payload.examId); }
    },
    'interviews.setup': {
      permission: 'INTERVIEW.MANAGE', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20);
        if (!Array.isArray(p.criteria) || p.criteria.length > 10) throw new AppError('VALIDATION_FAILED', 'criteria must be a list');
        p.criteria.forEach(function (c) { str(c, 'name', true, 60); });
      },
      handler: function (ctx) { return Interviews.setup(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'interviews.panel': {
      permission: 'INTERVIEW.MANAGE', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20); str(p, 'panelId', false, 20); str(p, 'name', true, 80); str(p, 'venue', false, 300);
        if (!Array.isArray(p.memberUserIds) || p.memberUserIds.length > 20) throw new AppError('VALIDATION_FAILED', 'memberUserIds must be a list');
      },
      handler: function (ctx) { return Interviews.savePanel(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'interviews.allocate': {
      permission: 'INTERVIEW.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'start', true, 40); },
      handler: function (ctx) { return Interviews.allocate(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'interviews.attendance': {
      permission: 'INTERVIEW.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'scheduleId', true, 20); str(p, 'state', true, 12); },
      handler: function (ctx) { var p = ctx.payload; return Interviews.markAttendance(ctx.session, p.examId, p.scheduleId, p.state); }
    },
    'interviews.mine': {
      permission: 'INTERVIEW.EVALUATE',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Interviews.mine(ctx.session, ctx.payload.examId); }
    },
    'interviews.evaluate': {
      permission: 'INTERVIEW.EVALUATE', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20); str(p, 'scheduleId', true, 20); str(p, 'remarks', false, 2000); str(p, 'recommendation', false, 20);
        if (!p.scores || typeof p.scores !== 'object') throw new AppError('VALIDATION_FAILED', 'scores are required');
      },
      handler: function (ctx) { var p = ctx.payload; return Interviews.evaluate(ctx.session, p.examId, p.scheduleId, p); }
    },
    'interviews.consolidated': {
      permission: 'INTERVIEW.MANAGE',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Interviews.consolidated(ctx.session, ctx.payload.examId); }
    },
    'selection.propose': {
      permission: 'SELECTION.MANAGE', write: true,
      validate: function (p) {
        str(p, 'examId', true, 20); str(p, 'source', false, 12); str(p, 'level', false, 10);
        if (!Array.isArray(p.awards) || p.awards.length > 10) throw new AppError('VALIDATION_FAILED', 'awards must be a list');
      },
      handler: function (ctx) { return Selection.propose(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'selection.approve': {
      permission: 'SELECTION.MANAGE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'level', false, 10); str(p, 'source', false, 12); },
      handler: function (ctx) { var p = ctx.payload; return Selection.approve(ctx.session, p.examId, p.level, p.source); }
    },
    'selection.list': {
      permission: 'RESULT.VIEW',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Selection.list(ctx.session, ctx.payload.examId); }
    },
    // ------------------------------------------------------------ certificates (Phase 10)
    'certs.templates': {
      permission: 'CERT.APPROVE',
      handler: function (ctx) { return CertificateTemplates.list(ctx.session); }
    },
    'certs.templateCreate': {
      permission: 'CERT.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'type', true, 20); },
      handler: function (ctx) { return CertificateTemplates.createDefault(ctx.session, ctx.payload.type); }
    },
    'certs.templateRegister': {
      permission: 'CERT.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'type', true, 20); str(p, 'link', true, 300); str(p, 'name', false, 80); },
      handler: function (ctx) { return CertificateTemplates.register(ctx.session, ctx.payload); }
    },
    'certs.templateBump': {
      permission: 'CERT.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'templateId', true, 20); },
      handler: function (ctx) { return CertificateTemplates.bump(ctx.session, ctx.payload.templateId); }
    },
    'certs.templateRetire': {
      permission: 'CERT.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'templateId', true, 20); },
      handler: function (ctx) { return CertificateTemplates.retire(ctx.session, ctx.payload.templateId); }
    },
    'certs.signatories': {
      permission: 'CERT.APPROVE',
      handler: function (ctx) { return Signatures.list(ctx.session); }
    },
    'certs.signatorySave': {
      permission: 'CERT.TEMPLATE.MANAGE', write: true,
      validate: function (p) {
        str(p, 'signatoryId', false, 20); str(p, 'name', true, 100); str(p, 'designation', false, 100); str(p, 'organisation', false, 150);
        str(p, 'validFrom', false, 40); str(p, 'validTo', false, 40);
        if (!Array.isArray(p.levels) || p.levels.length > 2) throw new AppError('VALIDATION_FAILED', 'levels must be a list');
        if (p.image) str(p.image, 'base64', true, 1500000);
      },
      handler: function (ctx) { return Signatures.upsert(ctx.session, ctx.payload); }
    },
    'certs.signatoryImage': {
      permission: 'CERT.TEMPLATE.MANAGE',
      validate: function (p) { str(p, 'signatoryId', true, 20); },
      handler: function (ctx) { return Signatures.image(ctx.session, ctx.payload.signatoryId); }
    },
    'certs.prepare': {
      permission: 'CERT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'kind', true, 12); str(p, 'districtId', false, 20); str(p, 'schoolId', false, 20); },
      handler: function (ctx) { return Certificates.prepare(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'certs.batches': {
      permission: 'CERT.APPROVE',
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Certificates.batches(ctx.session, ctx.payload.examId); }
    },
    'certs.preview': {
      permission: 'CERT.APPROVE',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Certificates.preview(ctx.session, ctx.payload.examId, ctx.payload.batchId); }
    },
    'certs.decide': {
      permission: 'CERT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'batchId', true, 20); str(p, 'decision', true, 10); str(p, 'remarks', false, 1000); },
      handler: function (ctx) { var p = ctx.payload; return Certificates.decide(ctx.session, p.examId, p.batchId, p.decision, p.remarks); }
    },
    'certs.generate': {
      permission: 'CERT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Certificates.generate(ctx.session, ctx.payload.examId, ctx.payload.batchId); }
    },
    'certs.retry': {
      permission: 'CERT.APPROVE', write: true,
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Certificates.retry(ctx.session, ctx.payload.examId, ctx.payload.batchId); }
    },
    'certs.list': {
      permission: 'CERT.DOWNLOAD',
      validate: function (p) { str(p, 'examId', true, 20); str(p, 'status', false, 12); str(p, 'schoolId', false, 20); str(p, 'batchId', false, 20); str(p, 'text', false, 60); },
      handler: function (ctx) { return Certificates.list(ctx.session, ctx.payload.examId, ctx.payload); }
    },
    'certs.download': {
      permission: 'CERT.DOWNLOAD',
      validate: function (p) { str(p, 'certificateId', true, 20); },
      handler: function (ctx) { return Certificates.download(ctx.session, ctx.payload.certificateId); }
    },
    'certs.zip': {
      permission: 'CERT.DOWNLOAD',
      validate: function (p) {
        str(p, 'examId', true, 20);
        if (!Array.isArray(p.certificateIds) || p.certificateIds.length > 50) throw new AppError('VALIDATION_FAILED', 'Choose up to 50 certificates');
      },
      handler: function (ctx) { return Certificates.zip(ctx.session, ctx.payload.examId, ctx.payload.certificateIds); }
    },
    'certs.mine': {
      permission: 'CERT.DOWNLOAD_OWN',
      handler: function (ctx) { return Certificates.mine(ctx.session); }
    },
    'certs.downloadOwn': {
      permission: 'CERT.DOWNLOAD_OWN',
      validate: function (p) { str(p, 'certificateId', true, 20); },
      handler: function (ctx) { return Certificates.download(ctx.session, ctx.payload.certificateId); }
    },
    // ------------------------------------------------------------ certificate verification (Phase 11)
    'certs.revoke': {
      permission: 'CERT.REVOKE', write: true,
      validate: function (p) { str(p, 'certificateId', true, 20); str(p, 'reason', true, 500); },
      handler: function (ctx) { return CertificateVerification.revoke(ctx.session, ctx.payload.certificateId, ctx.payload.reason); }
    },
    'certs.reissue': {
      permission: 'CERT.REVOKE', write: true,
      validate: function (p) { str(p, 'certificateId', true, 20); str(p, 'reason', true, 500); },
      handler: function (ctx) { return CertificateVerification.reissue(ctx.session, ctx.payload.certificateId, ctx.payload.reason); }
    },
    'certs.history': {
      permission: 'CERT.DOWNLOAD',
      validate: function (p) { str(p, 'certificateId', true, 20); },
      handler: function (ctx) { return CertificateVerification.history(ctx.session, ctx.payload.certificateId); }
    },
    // ------------------------------------------------------------ student communication (Phase 12)
    'comms.exams': {
      permission: 'NOTIFY.VIEW',
      handler: function (ctx) { return Comms.exams(ctx.session); }
    },
    'comms.dashboard': {
      permission: 'NOTIFY.VIEW',
      validate: function (p) { str(p, 'examId', false, 20); },
      handler: function (ctx) { return Comms.dashboard(ctx.session, ctx.payload.examId); }
    },
    'comms.templates': {
      permission: 'NOTIFY.VIEW',
      handler: function (ctx) { return CommTemplates.list(ctx.session); }
    },
    'comms.templateSave': {
      permission: 'NOTIFY.TEMPLATE.MANAGE', write: true,
      validate: function (p) {
        str(p, 'templateId', false, 20); str(p, 'name', true, 120); str(p, 'category', true, 30); str(p, 'channel', true, 10);
        str(p, 'language', true, 5); str(p, 'subject', false, 200); bigText(p.body, 5000);
      },
      handler: function (ctx) { return CommTemplates.save(ctx.session, ctx.payload); }
    },
    'comms.templateActive': {
      permission: 'NOTIFY.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'templateId', true, 20); },
      handler: function (ctx) { return CommTemplates.setActive(ctx.session, ctx.payload.templateId, ctx.payload.active === true); }
    },
    'comms.templateDuplicate': {
      permission: 'NOTIFY.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'templateId', true, 20); },
      handler: function (ctx) { return CommTemplates.duplicate(ctx.session, ctx.payload.templateId); }
    },
    'comms.templatePreview': {
      permission: 'NOTIFY.VIEW',
      validate: function (p) { str(p, 'category', false, 30); str(p, 'channel', false, 10); str(p, 'language', false, 5); str(p, 'subject', false, 200); bigText(p.body, 5000); },
      handler: function (ctx) { return CommTemplates.preview(ctx.session, ctx.payload); }
    },
    'comms.settings': {
      permission: 'NOTIFY.VIEW',
      handler: function (ctx) { return Comms.settings(ctx.session); }
    },
    'comms.settingsSave': {
      permission: 'NOTIFY.TEMPLATE.MANAGE', write: true,
      validate: function (p) { str(p, 'senderName', false, 80); str(p, 'replyTo', false, 120); str(p, 'batchSize', false, 3); str(p, 'dailyReserve', false, 3); str(p, 'certDelivery', false, 10); },
      handler: function (ctx) { return Comms.saveSettings(ctx.session, ctx.payload); }
    },
    'comms.prepare': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) {
        str(p, 'templateId', true, 20); str(p, 'examId', false, 20); str(p, 'who', false, 20); str(p, 'districtId', false, 20); str(p, 'mandalId', false, 20);
        str(p, 'schoolId', false, 20); str(p, 'class', false, 2); str(p, 'delivery', false, 10);
        if (p.studentIds !== undefined && (!Array.isArray(p.studentIds) || p.studentIds.length > 500)) throw new AppError('VALIDATION_FAILED', 'Choose up to 500 students');
        if (p.registrationNumbers !== undefined && (!Array.isArray(p.registrationNumbers) || p.registrationNumbers.length > 500 ||
          p.registrationNumbers.some(function (x) { return typeof x !== 'string' || x.length > 30; }))) throw new AppError('VALIDATION_FAILED', 'Give up to 500 registration numbers');
      },
      handler: function (ctx) { return Comms.prepare(ctx.session, ctx.payload); }
    },
    'comms.confirm': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'batchId', true, 20); if (typeof p.expectedCount !== 'number') throw new AppError('VALIDATION_FAILED', 'expectedCount is required'); },
      handler: function (ctx) { return Comms.confirm(ctx.session, ctx.payload.batchId, ctx.payload.expectedCount); }
    },
    'comms.batchState': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'batchId', true, 20); str(p, 'action', true, 10); },
      handler: function (ctx) { return Comms.setState(ctx.session, ctx.payload.batchId, ctx.payload.action); }
    },
    'comms.send': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Comms.process(ctx.session, ctx.payload.batchId); }
    },
    'comms.retry': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Comms.retryFailed(ctx.session, ctx.payload.batchId); }
    },
    'comms.resend': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'notificationId', true, 20); },
      handler: function (ctx) { return Comms.resend(ctx.session, ctx.payload.notificationId); }
    },
    'comms.batches': {
      permission: 'NOTIFY.VIEW',
      handler: function (ctx) { return Comms.batches(ctx.session); }
    },
    'comms.batch': {
      permission: 'NOTIFY.VIEW',
      validate: function (p) { str(p, 'batchId', true, 20); },
      handler: function (ctx) { return Comms.batchDetail(ctx.session, ctx.payload.batchId); }
    },
    'comms.history': {
      permission: 'NOTIFY.VIEW',
      validate: function (p) { str(p, 'studentId', true, 20); },
      handler: function (ctx) { return Comms.history(ctx.session, ctx.payload.studentId); }
    },
    'comms.prefsSave': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'studentId', true, 20); str(p, 'preferredChannel', false, 10); str(p, 'groupId', false, 20); },
      handler: function (ctx) { return Comms.savePrefs(ctx.session, ctx.payload.studentId, ctx.payload); }
    },
    'groups.list': {
      permission: 'NOTIFY.VIEW',
      handler: function (ctx) { return WhatsLink.list(ctx.session); }
    },
    'groups.save': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) {
        str(p, 'groupId', false, 20); str(p, 'name', true, 120); str(p, 'link', true, 300); str(p, 'examId', false, 20); str(p, 'level', false, 20);
        str(p, 'districtId', false, 20); str(p, 'mandalId', false, 20); str(p, 'schoolId', false, 20); str(p, 'purpose', false, 300);
      },
      handler: function (ctx) { return WhatsLink.save(ctx.session, ctx.payload); }
    },
    'groups.prepare': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'groupId', true, 20); str(p, 'templateId', true, 20); str(p, 'examId', false, 20); },
      handler: function (ctx) { return WhatsLink.prepare(ctx.session, ctx.payload); }
    },
    'groups.shared': {
      permission: 'NOTIFY.SEND', write: true,
      validate: function (p) { str(p, 'logId', true, 20); },
      handler: function (ctx) { return WhatsLink.shared(ctx.session, ctx.payload.logId); }
    },
    'groups.messages': {
      permission: 'NOTIFY.VIEW',
      validate: function (p) { str(p, 'groupId', false, 20); },
      handler: function (ctx) { return WhatsLink.messages(ctx.session, ctx.payload.groupId); }
    },
    // ------------------------------------------------------------ reports, print and export (Phase 13)
    'reports.catalogue': {
      permission: 'EXPORT.RUN',
      handler: function (ctx) { return Reports.catalogue(ctx.session); }
    },
    'reports.exams': {
      permission: 'EXPORT.RUN',
      handler: function (ctx) { return Reports.exams(ctx.session); }
    },
    'reports.run': {
      permission: 'EXPORT.RUN',
      validate: function (p) {
        str(p, 'report', true, 30); str(p, 'format', true, 5);
        var f = p.filter || {};
        if (typeof f !== 'object') throw new AppError('VALIDATION_FAILED', 'filter must be an object');
        ['examId', 'districtId', 'mandalId', 'schoolId', 'status', 'from', 'to'].forEach(function (k) { str(f, k, false, 30); });
        str(f, 'class', false, 2); str(f, 'text', false, 60);
        if (f.ids !== undefined && (!Array.isArray(f.ids) || f.ids.length > 2000)) throw new AppError('VALIDATION_FAILED', 'Choose up to 2000 records');
      },
      handler: function (ctx) { return Reports.run(ctx.session, ctx.payload.report, ctx.payload.format, ctx.payload.filter || {}); }
    },
    // ------------------------------------------------------------ archive and reset (Phase 13A)
    'archives.list': {
      permission: 'ARCHIVE.REQUEST',
      handler: function (ctx) { return Archives.list(ctx.session); }
    },
    'archives.create': {
      permission: 'ARCHIVE.REQUEST', write: true,
      validate: function (p) { str(p, 'examId', true, 20); },
      handler: function (ctx) { return Archives.create(ctx.session, ctx.payload.examId); }
    },
    'archives.files': {
      permission: 'ARCHIVE.REQUEST',
      validate: function (p) { str(p, 'archiveId', true, 20); },
      handler: function (ctx) { return Archives.files(ctx.session, ctx.payload.archiveId); }
    },
    'archives.download': {
      permission: 'ARCHIVE.REQUEST',
      validate: function (p) { str(p, 'archiveId', true, 20); str(p, 'driveId', true, 100); },
      handler: function (ctx) { return Archives.download(ctx.session, ctx.payload.archiveId, ctx.payload.driveId); }
    },
    'archives.requestReset': {
      permission: 'RESET.REQUEST', write: true,
      validate: function (p) { str(p, 'archiveId', true, 20); },
      handler: function (ctx) { return Archives.requestReset(ctx.session, ctx.payload.archiveId); }
    },
    'platform.resets.pending': {
      permission: 'PLATFORM.RESET.APPROVE',
      handler: function () { return Archives.pending(); }
    },
    'platform.resets.sendCode': {
      permission: 'PLATFORM.RESET.APPROVE', write: true,
      validate: function (p) { str(p, 'resetId', true, 20); },
      handler: function (ctx) { return Archives.sendCode(ctx.session, ctx.payload.resetId); }
    },
    'platform.resets.approve': {
      permission: 'PLATFORM.RESET.APPROVE', write: true,
      validate: function (p) { str(p, 'resetId', true, 20); str(p, 'orgCode', true, 10); str(p, 'code', true, 10); },
      handler: function (ctx) { return Archives.approve(ctx.session, ctx.payload.resetId, ctx.payload.orgCode, ctx.payload.code); }
    },
    'platform.resets.reject': {
      permission: 'PLATFORM.RESET.APPROVE', write: true,
      validate: function (p) { str(p, 'resetId', true, 20); str(p, 'reason', false, 300); },
      handler: function (ctx) { return Archives.reject(ctx.session, ctx.payload.resetId, ctx.payload.reason); }
    },
    'platform.archives.list': {
      permission: 'PLATFORM.ARCHIVE.RUN',
      handler: function () { return Archives.platformList(); }
    },
    'platform.archives.restore': {
      permission: 'PLATFORM.ARCHIVE.RUN', write: true,
      validate: function (p) { str(p, 'archiveId', true, 20); },
      handler: function (ctx) { return Archives.restore(ctx.session, ctx.payload.archiveId); }
    },
    'titles.preview': {
      permission: 'EXAM.MANAGE',
      validate: function (p) { str(p, 'academicYear', true, 12); },
      handler: function (ctx) {
        var org = Db.platform().table('ORGANIZATIONS').get(ctx.session.orgId);
        return Titles.generate(org, ctx.payload.academicYear);
      }
    },
    'platform.backup.runNow': {
      permission: 'PLATFORM.BACKUP.RUN', write: true,
      handler: function () { return Jobs.run('nightly-backup', { triggerType: 'MANUAL' }); }
    },
    'audit.list': {
      permission: 'AUDIT.VIEW',
      validate: function (p) { if (p && p.limit && (isNaN(p.limit) || p.limit > Config.get('MAX_PAGE_SIZE'))) throw new AppError('VALIDATION_FAILED', 'limit is too large'); },
      handler: function (ctx) {
        var limit = Number(ctx.payload.limit) || Config.get('DEFAULT_PAGE_SIZE');
        var rows = Db.forOrg(ctx.session.orgId).table('AUDIT_LOGS').find();
        var isOrgAdmin = ctx.session.roles.some(function (r) { return r.role_code === 'ORG_ADMIN'; });
        if (!isOrgAdmin) {
          // District administrators see only entries their own district's users produced.
          var districts = ctx.session.roles.map(function (r) { return r.district_id; }).filter(Boolean);
          rows = rows.filter(function (r) {
            var ids = (r.scope && r.scope.district_ids) || [];
            return ids.some(function (d) { return districts.indexOf(d) !== -1; });
          });
        }
        return rows.slice(-limit).reverse();
      }
    }
  };

  function rateLimit(bucket, perMinute) {
    var cache = CacheService.getScriptCache();
    var key = 'rl:' + Utils.sha256Hex(bucket) + ':' + Math.floor(Date.now() / 60000);
    var n = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(n), 120);
    if (n > perMinute) throw new AppError('RATE_LIMITED', 'Too many requests. Please wait a minute and try again.');
  }

  function envelope(ok, data, error, requestId) {
    return { ok: ok, data: ok ? data : null, error: ok ? null : error, requestId: requestId };
  }

  function dispatch(action, payload, token) {
    var requestId = Utils.newId('REQ');
    // hasOwnProperty: names such as "constructor" or "toString" must not reach built-in object members
    var def = typeof action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
    var session = null;
    payload = payload || {};
    try {
      if (typeof action !== 'string' || !def) throw new AppError('UNKNOWN_ACTION', 'Unknown action');
      if (!def.public) {
        session = Sessions.get(token);
        if (!session) throw new AppError('AUTH_REQUIRED', 'Your session has ended. Please sign in again.');
        rateLimit('s:' + session.sessionId, Config.get('RATE_LIMIT_PER_MINUTE'));
        Authz.require(session, def.permission);
      } else if (def.loginKey) {
        rateLimit('l:' + String(def.loginKey(payload)).toLowerCase(), Config.get('LOGIN_ATTEMPTS_PER_MINUTE'));
      }
      if (def.validate) def.validate(payload);

      var idemKey = null;
      if (def.write && session && payload.clientRequestId) {
        idemKey = 'idem:' + Utils.sha256Hex(session.sessionId + ':' + action + ':' + payload.clientRequestId);
        var previous = CacheService.getScriptCache().get(idemKey);
        if (previous) return JSON.parse(previous);
      }

      var data = def.handler({ session: session, payload: payload, requestId: requestId, token: token });
      var result = envelope(true, data, null, requestId);

      if (idemKey) CacheService.getScriptCache().put(idemKey, JSON.stringify(result), Config.get('IDEMPOTENCY_SECONDS'));
      if (def.write) Audit.write(session, action, '', '', 'OK', null, requestId);
      if (action.indexOf('auth.login') === 0 || action === 'auth.verifyOtp') {
        var who = data && data.me ? { userType: data.me.userType, userId: '', orgId: data.me.orgId, roles: [] } : null;
        Audit.write(who, action, '', '', data && data.otpRequired ? 'OTP_SENT' : 'OK', { orgId: payload.orgCode || '' }, requestId);
      }
      return result;
    } catch (e) {
      var err = e instanceof AppError ? { code: e.code, message: e.message }
        : { code: 'INTERNAL', message: 'Something went wrong. Please try again; if it continues, report reference ' + requestId };
      if (!(e instanceof AppError)) console.error(requestId + ' ' + action + ': ' + (e && e.stack || e));
      if (['PERMISSION_DENIED', 'SCOPE_DENIED', 'ORG_DENIED', 'AUTH_FAILED', 'AUTH_LOCKED'].indexOf(err.code) !== -1) {
        Audit.write(session, action, '', '', err.code, { orgCode: payload.orgCode || '' }, requestId);
      }
      return envelope(false, null, err, requestId);
    }
  }

  return { dispatch: dispatch, actions: function () { return Object.keys(ACTIONS).sort(); } };
})();

/** Health summary for the platform administrator. */
var Health = (function () {
  return {
    summary: function () {
      var p = Db.platform();
      var problems = Schema.verifyFile(SpreadsheetApp.openById(Config.platformFileId()), 'PLATFORM');
      var lastRuns = p.table('JOB_RUNS').find().slice(-10).reverse();
      return {
        environment: Config.environment(),
        schemaProblems: problems,
        organizations: p.table('ORGANIZATIONS').count({ status: 'ACTIVE' }),
        triggerMinutesToday: Jobs.triggerMinutesToday(),
        triggerMinutesLimit: Config.get('TRIGGER_MINUTES_DAILY_LIMIT'),
        emailQuotaRemaining: MailApp.getRemainingDailyQuota(),
        lastJobRuns: lastRuns
      };
    }
  };
})();

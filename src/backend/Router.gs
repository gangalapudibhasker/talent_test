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
    'platform.organizations.list': {
      permission: 'PLATFORM.ORG.MANAGE',
      handler: function () { return Organizations.listActive(); }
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

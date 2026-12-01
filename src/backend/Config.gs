/**
 * Platform-wide constants. Nothing here names an organisation, subject or date:
 * those always come from the database (branding lint enforces this).
 *
 * Deployment-specific IDs (Platform spreadsheet, Drive root folder) are stored in
 * Script Properties by Setup.gs, never in code or in GitHub.
 */
var Config = (function () {
  var PROP_PLATFORM_FILE_ID = 'PLATFORM_FILE_ID';
  var PROP_ROOT_FOLDER_ID = 'ROOT_FOLDER_ID';
  var PROP_BACKUP_FOLDER_ID = 'BACKUP_FOLDER_ID';
  var PROP_ENVIRONMENT = 'ENVIRONMENT';

  var defaults = {
    APP_NAME: 'Talent Test Platform',
    TIME_ZONE: 'Asia/Kolkata',

    // Sessions (CacheService allows at most 6 hours per entry)
    STAFF_SESSION_SECONDS: 2 * 60 * 60,
    STUDENT_SESSION_SECONDS: 5 * 60 * 60,
    PLATFORM_SESSION_SECONDS: 60 * 60,

    // Login protection
    MAX_FAILED_LOGINS: 5,
    LOCKOUT_MINUTES: 15,
    HASH_ITERATIONS: 1000,
    OTP_MINUTES: 10,
    OTP_LENGTH: 6,
    ACTIVATION_HOURS: 72,

    // Uploads
    LOGO_MAX_BYTES: 300 * 1024,
    GEO_IMPORT_MAX_ROWS: 5000,

    // Rate limits per session (or per login identifier) per minute
    RATE_LIMIT_PER_MINUTE: 120,
    LOGIN_ATTEMPTS_PER_MINUTE: 10,

    // Idempotency: how long a write result is remembered for a repeated clientRequestId
    IDEMPOTENCY_SECONDS: 10 * 60,

    // Jobs (personal Gmail: 90 trigger-minutes a day; see Performance section of the architecture)
    JOB_TIME_BUDGET_MS: 4.5 * 60 * 1000,
    TRIGGER_MINUTES_DAILY_LIMIT: 90,
    BACKUP_RETENTION_DAYS: 14,
    BACKUP_HOUR: 2,

    // Lists
    DEFAULT_PAGE_SIZE: 50,
    MAX_PAGE_SIZE: 500
  };

  function props() { return PropertiesService.getScriptProperties(); }

  return {
    get: function (key) {
      if (!Object.prototype.hasOwnProperty.call(defaults, key)) throw new Error('Unknown config key ' + key);
      return defaults[key];
    },
    platformFileId: function () { return props().getProperty(PROP_PLATFORM_FILE_ID); },
    setPlatformFileId: function (id) { props().setProperty(PROP_PLATFORM_FILE_ID, id); },
    rootFolderId: function () { return props().getProperty(PROP_ROOT_FOLDER_ID); },
    setRootFolderId: function (id) { props().setProperty(PROP_ROOT_FOLDER_ID, id); },
    backupFolderId: function () { return props().getProperty(PROP_BACKUP_FOLDER_ID); },
    setBackupFolderId: function (id) { props().setProperty(PROP_BACKUP_FOLDER_ID, id); },
    environment: function () { return props().getProperty(PROP_ENVIRONMENT) || 'development'; },
    /** Address of the deployed web app, used in activation links. Script property WEB_APP_URL overrides. */
    webAppUrl: function () {
      var override = props().getProperty('WEB_APP_URL');
      if (override) return override;
      try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
    },
    isConfigured: function () { return !!props().getProperty(PROP_PLATFORM_FILE_ID); }
  };
})();

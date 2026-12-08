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
    MAX_PAGE_SIZE: 500,

    // Live examinations (sized for about 500 students at once on one account; see deployment/LOAD.md)
    EXAM_SAVE_INTERVAL_SEC: 30,        // the exam page sends saved answers this often (plus on submit)
    EXAM_SAVE_GRACE_SEC: 90,           // saves arriving this long after the deadline are still accepted
    EXAM_PREPARE_BATCH: 40,            // attempts created per "Prepare" call
    EXAM_FINALIZE_BATCH: 40,           // attempts submitted per "Submit remaining" call
    EXAM_EVENTS_MAX_PER_SAVE: 300,     // activity events accepted in one save
    EXAM_CACHE_SECONDS: 6 * 60 * 60,   // CacheService maximum

    // Activity analysis (Phase 7). Indicators for human review only; they never decide anything.
    ACTIVITY_PROCESS_BATCH: 25,
    INTEGRITY_RULES: {
      version: 'R1',
      hiddenCountMedium: 5, hiddenCountHigh: 15,          // times the exam page was hidden (other app or tab)
      hiddenMsMedium: 3 * 60000, hiddenMsHigh: 10 * 60000, // total time the page was hidden
      fullscreenExits: 3,
      copyAttempts: 1,
      splitScreen: 1,
      idleMs: 10 * 60000,                                   // longest stretch with no activity while the page was visible
      rushedRatio: 0.25,                                    // screen time below 25% of the expected time
      rushedCorrectMin: 3, rushedCorrectShare: 0.2,         // that many fast correct answers (count and share)
      devices: 2,                                           // different browsers/devices used
      sameWrongMin: 5, sameWrongShare: 0.25, sameWrongHighShare: 0.5,   // identical wrong answers between two students
      sameTimeSec: 20, sameTimeMin: 5, sameTimeShare: 0.4   // same final answers given within 20 s of each other
    },
    PACING: { rushed: 0.25, fast: 0.6, onPace: 1.5, slow: 3 },

    // Results (Phase 8)
    RESULT_BATCH: 100,                  // attempts scored per "Compute results" call
    HOLD_REVIEW_DAYS: 7,                // default days a student has to send an explanation after a result is withheld
    TIE_BREAKERS: ['FEWER_INCORRECT', 'LESS_ACTIVE_TIME', 'EARLIER_SUBMISSION'],  // allowed rules (plus SECTION:<name>)

    // Certificates (Phase 10)
    CERT_RENDER_BATCH: 15,              // certificates rendered per "Generate PDFs" call (each takes a few seconds)
    CERT_ZIP_MAX: 50,                   // certificates in one ZIP download
    CERT_MAX_SIGNATORIES: 3,
    CERT_LEVEL_TEXT: { ORG: 'State level', DISTRICT: 'District level' },  // wording printed for each level

    // Public certificate verification (Phase 11)
    VERIFY_PER_MINUTE: 300,             // checks per minute across the whole platform
    VERIFY_PER_NUMBER_HOUR: 30,         // checks of one certificate number or QR token per hour

    // Student communication (Phase 12). A personal Gmail account may email about 100 recipients a day.
    COMMS_DAILY_RECIPIENTS: 100,        // used only to estimate how many days a batch takes
    COMMS_BATCH_SIZE: 20,               // emails per "Send next" press or hourly run (setting can change it, 1-50)
    COMMS_DAILY_RESERVE: 10,            // kept back each day for sign-in codes and activation links
    COMMS_MAX_RECIPIENTS: 5000,         // recipients in one prepared batch
    COMMS_MAX_ATTEMPTS: 3,              // tries before a failed email stays failed
    COMMS_SEND_BUDGET_MS: 25000,        // time spent sending in one run

    // Archive and reset (Phase 13A)
    CODE_VERSION: '0.13.0',             // written into every archive manifest
    RESET_CODE_MINUTES: 10              // validity of the one-time code that approves a reset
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

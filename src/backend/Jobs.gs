/**
 * Job runner and the single master trigger.
 *
 * Personal Gmail accounts get 90 trigger-minutes a day (decision D1), so:
 *   - only ONE time-driven trigger exists (masterTick, hourly); it decides which jobs are due;
 *   - heavy work is administrator-run through the dashboard ("Process next batch"), which runs
 *     as a normal web request and does not use trigger minutes;
 *   - every run is recorded in JOB_RUNS with its runtime, and today's trigger minutes are tracked.
 */
var Jobs = (function () {
  var registry = {};
  var defaultsLoaded = false;

  function register(name, fn, schedule) { registry[name] = { fn: fn, schedule: schedule || null }; }

  /**
   * Built-in jobs are registered on first use, not at file load, because Apps Script does not
   * guarantee the order in which .gs files are loaded.
   */
  function loadDefaults() {
    if (defaultsLoaded) return;
    defaultsLoaded = true;
    register('nightly-backup', function (ctx) { return Backup.nightly(ctx); }, { atHour: Config.get('BACKUP_HOUR') });
    register('audit-flush', function () { return { processed: Audit.flushPending(), done: true }; }, { everyHour: true });
    register('email-queue', function (ctx) { return Comms.job(ctx); }, { everyHour: true });
  }

  function triggerMinutesKey() { return 'trigger_ms:' + Utils.today(); }

  function addTriggerMs(ms) {
    var props = PropertiesService.getScriptProperties();
    var current = Number(props.getProperty(triggerMinutesKey()) || 0);
    props.setProperty(triggerMinutesKey(), String(current + ms));
  }

  function triggerMinutesToday() {
    return Math.round(Number(PropertiesService.getScriptProperties().getProperty(triggerMinutesKey()) || 0) / 60000);
  }

  /**
   * Runs a job with a time budget and records it. The job function receives
   * { deadline, cursor, orgId } and returns { processed, cursor, done }.
   */
  function run(name, options) {
    options = options || {};
    loadDefaults();
    var job = registry[name];
    if (!job) throw new AppError('JOB_UNKNOWN', 'No job named ' + name);
    var started = Date.now();
    var runs = Db.platform().table('JOB_RUNS');
    var record = { job_name: name, org_id: options.orgId || '', trigger_type: options.triggerType || 'MANUAL',
      started_at: new Date(started).toISOString(), cursor: options.cursor || '' };
    var outcome = 'DONE', error = '', result = { processed: 0, cursor: '', done: true };
    try {
      result = job.fn({ deadline: started + Config.get('JOB_TIME_BUDGET_MS'), cursor: options.cursor || '', orgId: options.orgId }) || result;
      if (!result.done) outcome = 'PARTIAL';
    } catch (e) {
      outcome = 'FAILED';
      error = (e && e.message) || String(e);
    }
    var runtime = Date.now() - started;
    record.ended_at = Utils.nowIso();
    record.items_processed = result.processed || 0;
    record.cursor = result.cursor || '';
    record.outcome = outcome;
    record.error = error;
    record.runtime_ms = runtime;
    try { runs.insert(record, 'jobs'); } catch (e2) { console.error('JOB_RUNS write failed: ' + e2.message); }
    if (options.triggerType === 'TRIGGER') addTriggerMs(runtime);
    return { outcome: outcome, processed: record.items_processed, cursor: record.cursor, error: error, runtimeMs: runtime };
  }

  /** Called hourly by the single trigger. Runs jobs whose schedule says they are due this hour. */
  function tick() {
    loadDefaults();
    var hour = Number(Utilities.formatDate(new Date(), Config.get('TIME_ZONE'), 'H'));
    var ran = [];
    Object.keys(registry).forEach(function (name) {
      var s = registry[name].schedule;
      if (!s) return;
      if (triggerMinutesToday() >= Config.get('TRIGGER_MINUTES_DAILY_LIMIT') - 5) return; // keep a safety margin
      if (s.everyHour || s.atHour === hour) { run(name, { triggerType: 'TRIGGER' }); ran.push(name); }
    });
    return ran;
  }

  function installMasterTrigger() {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'masterTick') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('masterTick').timeBased().everyHours(1).create();
  }

  return {
    register: register, run: run, tick: tick, installMasterTrigger: installMasterTrigger,
    triggerMinutesToday: triggerMinutesToday, registered: function () { loadDefaults(); return Object.keys(registry); }
  };
})();

/**
 * Entry point for the single hourly trigger. A browser could also call this function through
 * google.script.run, so it only runs when the event carries the ID of this project's own trigger.
 */
function masterTick(e) {
  var uid = e && e.triggerUid;
  var known = ScriptApp.getProjectTriggers().some(function (t) { return t.getUniqueId() === uid; });
  if (!uid || !known) throw new AppError('NOT_ALLOWED', 'masterTick runs only from its trigger');
  return Jobs.tick();
}

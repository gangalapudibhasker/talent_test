/**
 * Live examination control: the most important switches of a sitting.
 *
 *   New student entry      ON / OFF     may a student who has not begun, begin now?
 *   Existing sessions      RUNNING      students who have begun keep writing (even after entry is OFF)
 *                          PAUSED       everyone's clock stops; the time is given back on resume
 *                          CLOSED       final: unfinished attempts are submitted with what was saved
 *
 * Each sitting has one organisation-wide control. A district administrator can adjust their own district;
 * that creates a district control copied from the organisation-wide one. A change made organisation-wide is
 * applied to every district too, so "entry OFF" from the organisation always stops entry everywhere.
 *
 * Every change is recorded in EXAM_CONTROL_LOG with the reason and the number of students affected.
 * The current state is kept in the cache so that hundreds of students can read it on every save.
 */
var ExamControl = (function () {
  var SESSION_STATES = ['RUNNING', 'PAUSED', 'CLOSED'];

  function cacheKey(orgId, stageId) { return 'ctl:' + orgId + ':' + stageId; }

  function rowView(r) {
    return { controlId: r.control_id, scopeLevel: r.scope_level, districtId: r.scope_level === 'DISTRICT' ? r.scope_id : null,
      entry: r.entry_state, session: r.session_state, pausedAt: r.paused_at || null, pauseLog: r.pause_log || [],
      latestFinishAt: r.latest_finish_at || null, changedAt: r.changed_at || null };
  }

  /** {org: view, districts: {districtId: view}, opensAt, durationMin, lateStart} for a sitting. Cached. */
  function snapshot(orgId, stageId) {
    var raw = CacheService.getScriptCache().get(cacheKey(orgId, stageId));
    if (raw) return JSON.parse(raw);
    return refresh(orgId, stageId);
  }

  function refresh(orgId, stageId) {
    var d = Db.forOrg(orgId);
    var st = d.table('EXAMINATION_STAGES').get(stageId);
    var snap = { org: null, districts: {}, opensAt: st && st.opens_at || null, durationMin: st && st.duration_min,
      lateStart: (st && st.entry_rule && st.entry_rule.lateStart) || 'FULL_TIME', stageState: st && st.state };
    d.table('EXAM_CONTROLS').find({ stage_id: stageId, status: 'ACTIVE' }).forEach(function (r) {
      if (r.scope_level === 'ORG') snap.org = rowView(r); else snap.districts[r.scope_id] = rowView(r);
    });
    CacheService.getScriptCache().put(cacheKey(orgId, stageId), JSON.stringify(snap), Config.get('EXAM_CACHE_SECONDS'));
    return snap;
  }

  /** The control that applies to a student of `districtId`. */
  function effective(orgId, stageId, districtId) {
    var snap = snapshot(orgId, stageId);
    var c = (districtId && snap.districts[districtId]) || snap.org;
    if (!c) throw new AppError('NOT_FOUND', 'This sitting has no control');
    return { entry: c.entry, session: c.session, pausedAt: c.pausedAt, pauseLog: c.pauseLog, latestFinishAt: c.latestFinishAt,
      opensAt: snap.opensAt, durationMin: snap.durationMin, lateStart: snap.lateStart };
  }

  function createFor(session, stage) {
    Db.forOrg(session.orgId).table('EXAM_CONTROLS').insert({ exam_id: stage.exam_id, stage_id: stage.stage_id, scope_level: 'ORG', scope_id: '',
      entry_state: 'OFF', session_state: 'RUNNING', pause_log: [], changed_by: session.userId, changed_at: Utils.nowIso() }, session.userId);
    refresh(session.orgId, stage.stage_id);
  }

  function hasRole(session, code, districtId) {
    return (session.roles || []).some(function (r) { return r.role_code === code && (!districtId || r.district_id === districtId); });
  }

  /** Applies one change to one control row and returns the patch. */
  function transition(row, change, now) {
    if (row.session_state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed; it cannot be reopened');
    var patch = {};
    if (change.entry) patch.entry_state = change.entry;
    if (change.session && change.session !== row.session_state) {
      var log = (row.pause_log || []).slice();
      if (row.session_state === 'PAUSED' && row.paused_at) { log.push({ from: row.paused_at, to: now }); patch.paused_at = ''; }
      if (change.session === 'PAUSED') patch.paused_at = now;
      if (change.session === 'CLOSED') patch.entry_state = 'OFF';
      patch.pause_log = log;
      patch.session_state = change.session;
    }
    if (change.latestFinishAt !== undefined) patch.latest_finish_at = change.latestFinishAt || '';
    return patch;
  }

  function cleanChange(input) {
    var c = {};
    if (input.entry !== undefined) {
      c.entry = String(input.entry).toUpperCase();
      if (['ON', 'OFF'].indexOf(c.entry) === -1) throw new AppError('VALIDATION_FAILED', 'Entry must be ON or OFF');
    }
    if (input.session !== undefined) {
      c.session = String(input.session).toUpperCase();
      if (SESSION_STATES.indexOf(c.session) === -1) throw new AppError('VALIDATION_FAILED', 'Sessions must be RUNNING, PAUSED or CLOSED');
    }
    if (input.latestFinishAt !== undefined && input.latestFinishAt !== '' && input.latestFinishAt !== null) {
      var t = new Date(input.latestFinishAt);
      if (isNaN(t.getTime())) throw new AppError('VALIDATION_FAILED', 'Latest finish time is not a valid time');
      c.latestFinishAt = t.toISOString();
    } else if (input.latestFinishAt === '' || input.latestFinishAt === null) {
      c.latestFinishAt = '';
    }
    c.reason = Sanitize.text(input.reason, 300);
    if (!c.entry && !c.session && c.latestFinishAt === undefined) throw new AppError('VALIDATION_FAILED', 'Nothing to change');
    if ((c.session === 'PAUSED' || c.session === 'CLOSED') && c.reason.length < 5) {
      throw new AppError('VALIDATION_FAILED', 'Give a reason (at least 5 characters) for pausing or closing');
    }
    return c;
  }

  function affected(session, stage, districtId, change) {
    var attempts = Db.forOrg(session.orgId).exam(stage.exam_id).table('EXAM_ATTEMPTS').find(function (a) {
      return a.stage_id === stage.stage_id && (!districtId || a.district_id === districtId);
    });
    var states = change.entry && !change.session ? ['NOT_STARTED'] : ['IN_PROGRESS'];
    return attempts.filter(function (a) { return states.indexOf(a.state) !== -1; }).length;
  }

  /**
   * Changes the switches. input: { districtId?, entry?: 'ON'|'OFF', session?: 'RUNNING'|'PAUSED'|'CLOSED',
   * latestFinishAt?, reason }. Without districtId the change is organisation-wide.
   */
  function change(session, stageId, input) {
    var d = Db.forOrg(session.orgId);
    var stage = Sittings.require(session, stageId);
    var c = cleanChange(input || {});
    var districtId = input.districtId || null;
    if (!districtId && !hasRole(session, 'ORG_ADMIN')) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator can change the switches for everyone');
    if (districtId && !hasRole(session, 'ORG_ADMIN') && !hasRole(session, 'DISTRICT_ADMIN', districtId)) {
      throw new AppError('SCOPE_DENIED', 'You can change the switches only for your own district');
    }
    if (stage.state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed; it cannot be reopened');
    if (c.session === 'CLOSED' && !Authz.has(session, 'EXAM.END_SESSIONS')) throw new AppError('PERMISSION_DENIED', 'You do not have permission to close sessions');
    if (c.entry === 'ON') {
      var exam = Exams.require(session, stage.exam_id);
      if (!exam.published_at) throw new AppError('INVALID_STATE', 'Publish the examination before letting students in');
      if (stage.state !== 'PREPARED' && stage.state !== 'LIVE') throw new AppError('INVALID_STATE', 'Prepare the sitting first (Sittings → Prepare)');
      ExamPackages.warm(session.orgId, stageId);
    }

    var table = d.table('EXAM_CONTROLS');
    var now = Utils.nowIso();
    var rows = table.find({ stage_id: stageId, status: 'ACTIVE' });
    var orgRow = rows.filter(function (r) { return r.scope_level === 'ORG'; })[0];
    var targets;
    if (districtId) {
      var own = rows.filter(function (r) { return r.scope_level === 'DISTRICT' && r.scope_id === districtId; })[0];
      if (!own) {
        own = table.insert({ exam_id: stage.exam_id, stage_id: stageId, scope_level: 'DISTRICT', scope_id: districtId,
          entry_state: orgRow.entry_state, session_state: orgRow.session_state, paused_at: orgRow.paused_at, pause_log: orgRow.pause_log || [],
          latest_finish_at: orgRow.latest_finish_at, changed_by: session.userId, changed_at: now }, session.userId);
      }
      if (orgRow.session_state === 'CLOSED') throw new AppError('INVALID_STATE', 'This sitting is closed');
      targets = [own];
    } else {
      targets = rows.filter(function (r) { return r.session_state !== 'CLOSED' || r.scope_level === 'ORG'; });
    }
    var count = affected(session, stage, districtId, c);
    targets.forEach(function (r) {
      var patch = transition(r, c, now);
      patch.changed_by = session.userId; patch.changed_at = now;
      table.update(r.control_id, patch, session.userId);
      d.table('EXAM_CONTROL_LOG').insert({ control_id: r.control_id, change: JSON.stringify({ entry: c.entry, session: c.session, latestFinishAt: c.latestFinishAt }),
        from_state: r.entry_state + '/' + r.session_state, to_state: (patch.entry_state || r.entry_state) + '/' + (patch.session_state || r.session_state),
        reason: c.reason, affected_count: r.scope_level === 'ORG' || districtId ? count : 0 }, session.userId);
    });

    var stagePatch = {};
    if (c.entry === 'ON' && stage.state === 'PREPARED') { stagePatch.state = 'LIVE'; if (!stage.opens_at) stagePatch.opens_at = now; }
    if (c.session === 'CLOSED' && !districtId) { stagePatch.state = 'CLOSED'; stagePatch.closed_at = now; }
    if (Object.keys(stagePatch).length) d.table('EXAMINATION_STAGES').update(stageId, stagePatch, session.userId);
    refresh(session.orgId, stageId);
    return state(session, stageId);
  }

  /** Switches, counts by district (within the caller's scope) and recent changes. */
  function state(session, stageId) {
    var d = Db.forOrg(session.orgId);
    var stage = Sittings.require(session, stageId);
    var snap = refresh(session.orgId, stageId);
    var myDistricts = hasRole(session, 'ORG_ADMIN') ? null : (session.roles || []).map(function (r) { return r.district_id; }).filter(Boolean);
    var visible = function (districtId) { return !myDistricts || myDistricts.indexOf(districtId) !== -1; };
    var names = {};
    Db.platform().table('DISTRICTS').find().forEach(function (x) { names[x.district_id] = x.district_name; });
    var counts = {}, total = { registered: 0, notStarted: 0, inProgress: 0, submitted: 0 };
    d.table('REGISTRATIONS').find(function (r) { return r.stage_id === stageId && r.status === 'ACTIVE' && visible(r.district_id); }).forEach(function (r) {
      var c = counts[r.district_id] = counts[r.district_id] || { districtId: r.district_id, districtName: names[r.district_id] || r.district_id, registered: 0, notStarted: 0, inProgress: 0, submitted: 0, notPrepared: 0 };
      c.registered++; total.registered++;
    });
    var prepared = {};
    d.exam(stage.exam_id).table('EXAM_ATTEMPTS').find(function (a) { return a.stage_id === stageId && visible(a.district_id); }).forEach(function (a) {
      var c = counts[a.district_id];
      if (!c) return;
      prepared[a.district_id] = (prepared[a.district_id] || 0) + 1;
      var k = a.state === 'NOT_STARTED' ? 'notStarted' : a.state === 'SUBMITTED' ? 'submitted' : 'inProgress';
      c[k]++; total[k]++;
    });
    Object.keys(counts).forEach(function (k) { counts[k].notPrepared = counts[k].registered - (prepared[k] || 0); });
    var controlIds = d.table('EXAM_CONTROLS').find({ stage_id: stageId }).filter(function (r) { return r.scope_level === 'ORG' || visible(r.scope_id); })
      .map(function (r) { return r.control_id; });
    var log = d.table('EXAM_CONTROL_LOG').find(function (l) { return controlIds.indexOf(l.control_id) !== -1; }).slice(-30).reverse()
      .map(function (l) { return { at: l.created_at, by: l.created_by, change: l.change, from: l.from_state, to: l.to_state, reason: l.reason, affected: l.affected_count }; });
    var districts = {};
    Object.keys(snap.districts).forEach(function (k) { if (visible(k)) districts[k] = snap.districts[k]; });
    return { stage: Sittings.view(stage, []), org: snap.org, districts: districts, districtNames: names, counts: Object.keys(counts).map(function (k) { return counts[k]; }),
      total: total, log: log, serverNow: Utils.nowIso(), canChangeAll: hasRole(session, 'ORG_ADMIN'), canClose: Authz.has(session, 'EXAM.END_SESSIONS') };
  }

  /** Extra time for one student (for example after a power cut). */
  function extend(session, examId, attemptId, minutes, reason) {
    var m = Number(minutes);
    if (!(m >= 1 && m <= 120) || Math.floor(m) !== m) throw new AppError('VALIDATION_FAILED', 'Extra time must be 1 to 120 minutes');
    reason = Sanitize.text(reason, 300);
    if (reason.length < 5) throw new AppError('VALIDATION_FAILED', 'Give a reason (at least 5 characters)');
    var ex = Db.forOrg(session.orgId).exam(examId);
    var a = ex.table('EXAM_ATTEMPTS').get(attemptId);
    if (!a) throw new AppError('NOT_FOUND', 'Attempt not found');
    Authz.requireRecord(session, a);
    if (a.state === 'SUBMITTED') throw new AppError('INVALID_STATE', 'This student has already submitted');
    ex.table('ATTEMPT_ADJUSTMENTS').insert({ attempt_id: attemptId, kind: 'EXTRA_TIME', amount_ms: m * 60000, reason: reason, approved_by: session.userId }, session.userId);
    ExamEngine.refreshCore(session.orgId, examId, attemptId);
    return { attemptId: attemptId, extraMinutes: m };
  }

  /** Students of a sitting with their attempt state, for the live screen (in scope, optionally one district). */
  function attempts(session, stageId, filter) {
    var stage = Sittings.require(session, stageId);
    filter = filter || {};
    var d = Db.forOrg(session.orgId);
    var students = {};
    d.table('STUDENTS').find().forEach(function (s) { students[s.student_id] = s; });
    var inScope = Authz.scopeFilter(session);
    var text = String(filter.text || '').toLowerCase();
    var rows = d.exam(stage.exam_id).table('EXAM_ATTEMPTS').find(function (a) {
      if (a.stage_id !== stageId || !inScope(a)) return false;
      if (filter.districtId && a.district_id !== filter.districtId) return false;
      if (filter.state && a.state !== filter.state) return false;
      var s = students[a.student_id] || {};
      return !text || String(s.name).toLowerCase().indexOf(text) !== -1 || String(s.registration_number).toLowerCase().indexOf(text) !== -1;
    });
    return { total: rows.length, attempts: rows.slice(0, 200).map(function (a) {
      var s = students[a.student_id] || {};
      return { attemptId: a.attempt_id, examId: a.exam_id, registrationNumber: s.registration_number, name: s.name, class: a.class, state: a.state,
        startedAt: a.started_at || null, submittedAt: a.submitted_at || null, submitType: a.submit_type || '', sessions: a.session_count || 0,
        answered: a.answered_count || 0, questions: a.question_count };
    }) };
  }

  return { createFor: createFor, snapshot: snapshot, effective: effective, refresh: refresh, change: change, state: state, extend: extend,
    attempts: attempts };
})();

/**
 * Student communication by email (Phase 12).
 *
 * Flow:  prepare  ->  confirm  ->  send (in small batches)  ->  retry / resend
 *   prepare  picks the recipients (exam, category, who, district/mandal/school/class or chosen students),
 *            finds each student's email (the student's own if valid, otherwise the parent's), skips
 *            students without a usable address, students who opted out, results that are withheld and
 *            anything already sent, and queues one message per student. Nothing is sent yet.
 *   confirm  the administrator sees the counts and a preview and confirms the exact number.
 *   send     "Send next" (and the hourly job) sends at most BATCH_SIZE messages per run and never more
 *            than today's email quota minus a reserve kept for sign-in codes. Each message is built
 *            just before sending from the current records, so a result withheld after preparing is
 *            not sent.
 *
 * Every message has a dedupe key, so preparing the same thing twice never sends it twice. A message
 * that may or may not have gone (the run stopped in the middle of sending) is marked UNKNOWN and is
 * never resent automatically. "Sent" means Gmail accepted it; delivery and reading are not tracked.
 */
var Comms = (function () {
  var ACTIVE_KEYS = ['WAITING', 'SENDING', 'SENT', 'UNKNOWN'];
  var WHO = {
    STUDENTS: ['ALL', 'VERIFIED', 'PENDING'],
    EXAM: ['REGISTERED', 'SUBMITTED', 'NOT_SUBMITTED'],
    RESULTS: ['ALL', 'WINNERS', 'SHORTLISTED'],
    CERTIFICATES: ['ALL', 'PARTICIPANT', 'WINNER']
  };
  var TEXT = {
    en: {
      level: null,
      award: { FIRST: 'First Prize', SECOND: 'Second Prize', THIRD: 'Third Prize', MERIT: 'Merit Award', SPECIAL: 'Special Recognition', PARTICIPATION: 'Participation' },
      type: { PARTICIPANT: 'Participation', AWARD: 'Award' },
      selected: 'Selected – ', shortlisted: 'Shortlisted for the next stage', published: 'Result published'
    },
    te: {
      level: { ORG: 'రాష్ట్ర స్థాయి', DISTRICT: 'జిల్లా స్థాయి' },
      award: { FIRST: 'ప్రథమ బహుమతి', SECOND: 'ద్వితీయ బహుమతి', THIRD: 'తృతీయ బహుమతి', MERIT: 'ప్రతిభా పురస్కారం', SPECIAL: 'ప్రత్యేక గుర్తింపు', PARTICIPATION: 'భాగస్వామ్యం' },
      type: { PARTICIPANT: 'భాగస్వామ్య', AWARD: 'పురస్కార' },
      selected: 'ఎంపికయ్యారు – ', shortlisted: 'తదుపరి దశకు ఎంపికయ్యారు', published: 'ఫలితం ప్రకటించబడింది'
    }
  };

  function sourceOf(category, examId) {
    if (category === 'RESULT') return 'RESULTS';
    if (category === 'CERTIFICATE') return 'CERTIFICATES';
    if (category === 'EXAMINATION') return 'EXAM';
    if (category === 'REGISTRATION') return 'STUDENTS';
    return examId ? 'EXAM' : 'STUDENTS';
  }

  function isOrgWide(session) { return (session.roles || []).some(function (a) { return a.role_code === 'ORG_ADMIN'; }); }

  /** The area a batch or group belongs to: what the preparer chose, narrowed to their own area. */
  function scopeRecord(session, input) {
    var rec = { district_id: input.districtId || '', mandal_id: input.mandalId || '', school_id: input.schoolId || '' };
    if (isOrgWide(session)) return rec;
    var a = (session.roles || [])[0] || {};
    if (a.district_id && !rec.district_id) rec.district_id = a.district_id;
    if (a.mandal_id && !rec.mandal_id) rec.mandal_id = a.mandal_id;
    if (a.school_id && !rec.school_id) rec.school_id = a.school_id;
    if (!Authz.canAccessRecord(session, rec)) throw new AppError('SCOPE_DENIED', 'Choose students inside your own area');
    return rec;
  }

  function visible(session, scope) { return isOrgWide(session) || Authz.canAccessRecord(session, scope || {}); }

  // ------------------------------------------------------------------ settings
  var SETTING_DEFAULTS = { BATCH_SIZE: null, DAILY_RESERVE: null, CERT_DELIVERY: 'LINK', SENDER_NAME: '', REPLY_TO: '' };

  function settingsOf(d, org) {
    var out = Object.assign({}, SETTING_DEFAULTS, { BATCH_SIZE: Config.get('COMMS_BATCH_SIZE'), DAILY_RESERVE: Config.get('COMMS_DAILY_RESERVE'),
      SENDER_NAME: org.sender_name || org.short_name || '', REPLY_TO: org.reply_to || '' });
    d.table('COMMUNICATION_SETTINGS').find().forEach(function (s) { if (s.setting_key in out && s.value !== '') out[s.setting_key] = s.value; });
    out.BATCH_SIZE = Math.max(1, Math.min(50, Number(out.BATCH_SIZE) || 20));
    out.DAILY_RESERVE = Math.max(0, Math.min(50, Number(out.DAILY_RESERVE) || 0));
    return out;
  }

  function settings(session) {
    var d = Db.forOrg(session.orgId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var s = settingsOf(d, org);
    return { senderName: s.SENDER_NAME, replyTo: s.REPLY_TO, batchSize: s.BATCH_SIZE, dailyReserve: s.DAILY_RESERVE, certDelivery: s.CERT_DELIVERY,
      quotaToday: quota(), groupMode: WhatsLink.MODE };
  }

  function saveSettings(session, input) {
    var d = Db.forOrg(session.orgId);
    if (input.replyTo && !Utils.isValidEmail(Utils.normalizeEmail(input.replyTo))) throw new AppError('VALIDATION_FAILED', 'Reply-to address is not valid');
    if (input.certDelivery && ['LINK', 'ATTACH'].indexOf(input.certDelivery) === -1) throw new AppError('VALIDATION_FAILED', 'Choose link or attachment');
    var map = { SENDER_NAME: input.senderName, REPLY_TO: input.replyTo ? Utils.normalizeEmail(input.replyTo) : input.replyTo, BATCH_SIZE: input.batchSize,
      DAILY_RESERVE: input.dailyReserve, CERT_DELIVERY: input.certDelivery };
    var t = d.table('COMMUNICATION_SETTINGS');
    Object.keys(map).forEach(function (k) {
      if (map[k] === undefined || map[k] === null) return;
      var v = String(map[k]).substring(0, 120);
      if (t.get(k)) t.update(k, { value: v }, session.userId); else t.insert({ setting_key: k, value: v }, session.userId);
    });
    return settings(session);
  }

  function quota() { try { return MailApp.getRemainingDailyQuota(); } catch (e) { return 0; } }

  // ------------------------------------------------------------------ shared lookups
  function names(d) {
    var n = { student: {}, school: {}, mandal: {}, district: {} };
    d.table('STUDENTS').find().forEach(function (s) { n.student[s.student_id] = s; });
    Db.platform().table('SCHOOLS').find().forEach(function (s) { n.school[s.school_id] = s; });
    Db.platform().table('MANDALS').find().forEach(function (m) { n.mandal[m.mandal_id] = m; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { n.district[x.district_id] = x; });
    return n;
  }

  function contactsOf(d) {
    var c = {};
    d.table('STUDENT_CONTACTS').find(function (x) { return x.status !== 'INACTIVE'; }).forEach(function (x) {
      var k = c[x.student_id] = c[x.student_id] || {};
      if (x.contact_type === 'STUDENT') k.own = x; else if (x.contact_type === 'GUARDIAN') k.guardian = x;
    });
    var prefs = {};
    d.table('COMMUNICATION_PREFERENCES').find().forEach(function (p) { prefs[p.student_id] = p; });
    return { contacts: c, prefs: prefs };
  }

  /** { email } or { problem: NO_EMAIL | INVALID_EMAIL | OPTED_OUT }. The student's own address first, then the parent's. */
  function addressOf(cp, studentId) {
    var p = cp.prefs[studentId];
    if (p && (p.email_permission === false || p.preferred_channel === 'NONE')) return { problem: 'OPTED_OUT' };
    var k = cp.contacts[studentId] || {};
    var cands = [k.own && k.own.email, k.guardian && k.guardian.email].map(Utils.normalizeEmail).filter(Boolean);
    for (var i = 0; i < cands.length; i++) if (Utils.isValidEmail(cands[i])) return { email: cands[i] };
    return { problem: cands.length ? 'INVALID_EMAIL' : 'NO_EMAIL' };
  }

  function examCtx(d, orgId, examId) {
    var exam = d.table('EXAMINATIONS').get(examId);
    if (!exam) throw new AppError('NOT_FOUND', 'Examination not found');
    if (exam.status === 'ARCHIVED') throw new AppError('ARCHIVED', 'This examination is archived');
    return { exam: exam, ex: exam.exam_file_id ? Db.examFiles(orgId, exam.exam_file_id, exam.activity_file_id) : null };
  }

  function heldAttempts(ex) {
    var h = {};
    ex.table('RESULT_HOLDS').find(function (x) { return ['PROPOSED', 'WITHHELD', 'CANCELLED'].indexOf(x.state) !== -1; }).forEach(function (x) { h[x.attempt_id] = true; });
    return h;
  }

  // ------------------------------------------------------------------ choosing recipients
  /** Items { studentId, certificateId? } for the chosen exam, category and group, before area filters. */
  function candidates(d, orgId, source, who, examId, counts) {
    if (source === 'STUDENTS') {
      return d.table('STUDENTS').find(function (s) {
        if (s.status === 'INACTIVE') return false;
        if (who === 'VERIFIED') return s.eligibility_status === 'VERIFIED';
        if (who === 'PENDING') return s.eligibility_status !== 'VERIFIED';
        return true;
      }).map(function (s) { return { studentId: s.student_id }; });
    }
    var c = examCtx(d, orgId, examId);
    if (source === 'EXAM') {
      var submitted = {};
      if (c.ex) c.ex.table('EXAM_ATTEMPTS').find(function (a) { return !!a.submitted_at; }).forEach(function (a) { submitted[a.student_id] = true; });
      var seen = {};
      return d.table('REGISTRATIONS').find({ exam_id: examId, status: 'ACTIVE' }).filter(function (r) {
        if (seen[r.student_id]) return false;
        seen[r.student_id] = true;
        if (who === 'SUBMITTED') return !!submitted[r.student_id];
        if (who === 'NOT_SUBMITTED') return !submitted[r.student_id];
        return true;
      }).map(function (r) { return { studentId: r.student_id }; });
    }
    if (source === 'RESULTS') {
      if (!c.exam.results_published_at || !c.exam.results_run_id) throw new AppError('NOT_PUBLISHED', 'Results of this examination are not published yet');
      var held = heldAttempts(c.ex);
      var only = null;
      if (who === 'WINNERS') { only = {}; c.ex.table('FINAL_SELECTION').find({ state: 'APPROVED', status: 'ACTIVE' }).forEach(function (x) { only[x.student_id] = true; }); }
      if (who === 'SHORTLISTED') { only = {}; c.ex.table('SHORTLIST').find({ state: 'APPROVED', status: 'ACTIVE' }).forEach(function (x) { only[x.student_id] = true; }); }
      return c.ex.table('RESULTS').find({ computation_run_id: c.exam.results_run_id }).filter(function (r) {
        if (only && !only[r.student_id]) return false;
        if (held[r.attempt_id]) { counts.held++; return false; }
        return true;
      }).map(function (r) { return { studentId: r.student_id, runId: c.exam.results_run_id }; });
    }
    // CERTIFICATES
    return d.table('CERTIFICATE_REGISTRY').find(function (r) {
      if (r.exam_id !== examId || r.issue_status !== 'ISSUED') return false;
      if (who === 'PARTICIPANT') return r.certificate_type === 'PARTICIPANT';
      if (who === 'WINNER') return r.certificate_type !== 'PARTICIPANT';
      return true;
    }).map(function (r) { return { studentId: r.student_id, certificateId: r.certificate_id }; });
  }

  function dedupeKey(category, examId, item, template) {
    if (category === 'RESULT') return ['RESULT', examId, item.runId, item.studentId].join('|');
    if (category === 'CERTIFICATE') return ['CERTIFICATE', item.certificateId].join('|');
    return [category, examId || '-', item.studentId, template.template_id, template.version].join('|');
  }

  function activeKeys(d) {
    var k = {};
    d.table('EMAIL_QUEUE').find(function (q) { return ACTIVE_KEYS.indexOf(q.state) !== -1; }).forEach(function (q) { k[q.dedupe_key] = true; });
    return k;
  }

  /**
   * Prepares a batch: one queued message per student who can receive it. Sends nothing.
   * input: { templateId, examId?, who?, districtId?, mandalId?, schoolId?, class?, studentIds?, delivery? }
   */
  function prepare(session, input) {
    var d = Db.forOrg(session.orgId);
    CommTemplates.ensureDefaults(session.orgId, session.userId);
    var template = CommTemplates.get(d, input.templateId);
    if (template.status === 'INACTIVE') throw new AppError('INVALID_STATE', 'This template is switched off. Edit and switch it on first.');
    if (template.channel !== 'EMAIL') throw new AppError('VALIDATION_FAILED', 'Group messages are prepared under Groups');
    CommTemplates.validate(template);
    var category = template.category;
    var source = sourceOf(category, input.examId);
    if (source !== 'STUDENTS' && !input.examId) throw new AppError('VALIDATION_FAILED', 'Choose the examination');
    var who = input.who || WHO[source][0];
    if (WHO[source].indexOf(who) === -1) throw new AppError('VALIDATION_FAILED', 'Choose who should receive it');
    if (input.examId) examCtx(d, session.orgId, input.examId);
    var scope = scopeRecord(session, input);
    var delivery = category === 'CERTIFICATE' ? (input.delivery || settingsOf(d, Db.platform().table('ORGANIZATIONS').get(session.orgId)).CERT_DELIVERY) : '';
    if (delivery && ['LINK', 'ATTACH'].indexOf(delivery) === -1) throw new AppError('VALIDATION_FAILED', 'Choose link or attachment');

    var counts = { selected: 0, valid: 0, noEmail: 0, invalidEmail: 0, optedOut: 0, alreadySent: 0, held: 0 };
    var n = names(d), cp = contactsOf(d), keys = activeKeys(d);
    var chosen = input.studentIds && input.studentIds.length ? input.studentIds.reduce(function (m, id) { m[id] = true; return m; }, {}) : null;
    if (input.registrationNumbers && input.registrationNumbers.length) {
      var byReg = {};
      Object.keys(n.student).forEach(function (id) { byReg[String(n.student[id].registration_number).toUpperCase()] = id; });
      var unknown = [];
      chosen = chosen || {};
      input.registrationNumbers.forEach(function (r) { var id = byReg[String(r).trim().toUpperCase()]; if (id) chosen[id] = true; else if (String(r).trim()) unknown.push(String(r).trim()); });
      if (unknown.length) throw new AppError('NOT_FOUND', 'Registration numbers not found: ' + unknown.slice(0, 10).join(', '));
    }
    var inScope = Authz.scopeFilter(session);
    var items = candidates(d, session.orgId, source, who, input.examId, counts).filter(function (it) {
      var s = n.student[it.studentId];
      if (!s || !inScope(s)) return false;
      if (scope.district_id && s.district_id !== scope.district_id) return false;
      if (scope.mandal_id && s.mandal_id !== scope.mandal_id) return false;
      if (scope.school_id && s.school_id !== scope.school_id) return false;
      if (input.class && String(s.class) !== String(input.class)) return false;
      return !chosen || chosen[it.studentId];
    });
    if (items.length > Config.get('COMMS_MAX_RECIPIENTS')) throw new AppError('TOO_MANY', 'At most ' + Config.get('COMMS_MAX_RECIPIENTS') + ' recipients in one batch. Choose a district or school.');
    counts.selected = items.length;
    var problems = [], ready = [];
    var label = { NO_EMAIL: 'No email address', INVALID_EMAIL: 'Email address is not valid', OPTED_OUT: 'Asked not to receive emails' };
    items.forEach(function (it) {
      var s = n.student[it.studentId];
      var key = dedupeKey(category, input.examId, it, template);
      if (keys[key]) { counts.alreadySent++; return; }
      var a = addressOf(cp, it.studentId);
      if (a.problem) {
        counts[{ NO_EMAIL: 'noEmail', INVALID_EMAIL: 'invalidEmail', OPTED_OUT: 'optedOut' }[a.problem]]++;
        if (problems.length < 300) problems.push({ studentId: s.student_id, name: s.name, registrationNumber: s.registration_number, reason: label[a.problem] });
        return;
      }
      keys[key] = true;
      ready.push({ item: it, email: a.email, key: key });
    });
    counts.valid = ready.length;
    if (!ready.length) return { batchId: null, counts: counts, problems: problems, preview: [], quota: quotaView(d, session.orgId, 0) };

    var batch = d.table('NOTIFICATION_BATCHES').insert({ category: category, channel: 'EMAIL', recipient_count: counts.selected, valid_count: counts.valid,
      invalid_count: counts.noEmail + counts.invalidEmail, state: 'PREPARED',
      filter: { templateId: template.template_id, templateName: template.name, templateVersion: Number(template.version) || 1, language: template.language,
        examId: input.examId || '', who: who, class: input.class || '', chosen: chosen ? Object.keys(chosen).length : 0, scope: scope, delivery: delivery,
        counts: counts, problems: problems, preparedBy: session.userId, runId: ready[0].item.runId || '' } }, session.userId);
    var logs = d.table('NOTIFICATION_LOGS').insertMany(ready.map(function (r) {
      return { student_id: r.item.studentId, exam_id: input.examId || '', certificate_id: r.item.certificateId || '', category: category, channel: 'EMAIL',
        recipient_ref: r.email, template_id: template.template_id, template_version: Number(template.version) || 1, initiated_by: session.userId,
        sending_status: 'WAITING', delivery_status: 'NOT_TRACKED', retry_count: 0, attachment_ref: delivery === 'ATTACH' ? 'CERTIFICATE_PDF' : '' };
    }), session.userId, { skipDuplicateCheck: true });
    d.table('EMAIL_QUEUE').insertMany(ready.map(function (r, i) {
      return { batch_id: batch.batch_id, notification_id: logs[i].notification_id, to_email: r.email, dedupe_key: r.key, priority: 5, attempts: 0, state: 'WAITING' };
    }), session.userId, { skipDuplicateCheck: true });
    Audit.write(session, 'COMMS_PREPARE', 'NOTIFICATION_BATCHES', batch.batch_id, 'OK', { category: category, valid: counts.valid });

    var cx = buildContext(d, session.orgId);
    var preview = logs.slice(0, 3).map(function (l) { var m = build(cx, batch, l); return { to: maskEmail(l.recipient_ref), subject: m.subject || '', text: m.text || '', html: m.html || '', note: m.cancel || '' }; });
    return { batchId: batch.batch_id, counts: counts, problems: problems, preview: preview, quota: quotaView(d, session.orgId, counts.valid) };
  }

  function quotaView(d, orgId, count) {
    var s = settingsOf(d, Db.platform().table('ORGANIZATIONS').get(orgId));
    var left = quota();
    var perDayEstimate = Math.max(1, Config.get('COMMS_DAILY_RECIPIENTS') - s.DAILY_RESERVE);
    var today = Math.max(0, left - s.DAILY_RESERVE);
    var days = count <= today ? (count ? 1 : 0) : 1 + Math.ceil((count - today) / perDayEstimate);
    return { remainingToday: left, reserve: s.DAILY_RESERVE, usableToday: today, batchSize: s.BATCH_SIZE, estimatedDays: days };
  }

  function maskEmail(e) {
    var p = String(e || '').split('@');
    if (p.length !== 2) return '';
    return p[0].substring(0, 2) + '***@' + p[1];
  }

  // ------------------------------------------------------------------ batches
  function batchOf(session, d, batchId) {
    var b = d.table('NOTIFICATION_BATCHES').get(batchId);
    if (!b) throw new AppError('NOT_FOUND', 'Batch not found');
    if (!visible(session, (b.filter || {}).scope)) throw new AppError('SCOPE_DENIED', 'This batch belongs to another area');
    return b;
  }

  function batchView(d, b, queueRows, exams) {
    var c = {};
    queueRows.forEach(function (q) { c[q.state] = (c[q.state] || 0) + 1; });
    var f = b.filter || {};
    return { batchId: b.batch_id, category: b.category, state: b.state, templateName: f.templateName || '', language: f.language || '', examId: f.examId || '',
      examTitle: exams[f.examId] || '', who: f.who || '', delivery: f.delivery || '', counts: f.counts || {}, queue: c, problems: (f.problems || []).length,
      preparedAt: b.created_at, preparedBy: f.preparedBy || '', confirmedAt: b.confirmed_at || null };
  }

  function examTitles(session, d) {
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var m = {};
    d.table('EXAMINATIONS').find().forEach(function (e) { m[e.exam_id] = Titles.effective(e, org); });
    return m;
  }

  function batches(session) {
    var d = Db.forOrg(session.orgId);
    var byBatch = {};
    d.table('EMAIL_QUEUE').find().forEach(function (q) { (byBatch[q.batch_id] = byBatch[q.batch_id] || []).push(q); });
    var exams = examTitles(session, d);
    return d.table('NOTIFICATION_BATCHES').find(function (b) { return b.channel === 'EMAIL' && visible(session, (b.filter || {}).scope); })
      .reverse().slice(0, 100).map(function (b) { return batchView(d, b, byBatch[b.batch_id] || [], exams); });
  }

  function batchDetail(session, batchId) {
    var d = Db.forOrg(session.orgId);
    var b = batchOf(session, d, batchId);
    var n = names(d);
    var rows = d.table('EMAIL_QUEUE').find({ batch_id: batchId });
    var logs = {};
    d.table('NOTIFICATION_LOGS').find(function (l) { return true; }).forEach(function (l) { logs[l.notification_id] = l; });
    return Object.assign(batchView(d, b, rows, examTitles(session, d)), {
      problemList: (b.filter || {}).problems || [],
      recipients: rows.slice(0, 1000).map(function (q) {
        var l = logs[q.notification_id] || {}, s = n.student[l.student_id] || {};
        return { notificationId: q.notification_id, name: s.name || '', registrationNumber: s.registration_number || '', email: q.to_email, state: q.state,
          attempts: Number(q.attempts) || 0, error: l.error_message || '', sentAt: q.state === 'SENT' ? l.last_attempt_at : null };
      })
    });
  }

  function confirm(session, batchId, expectedCount) {
    var d = Db.forOrg(session.orgId);
    return Db.withLock(function () {
      var b = batchOf(session, d, batchId);
      if (b.state !== 'PREPARED') throw new AppError('INVALID_STATE', 'This batch was already confirmed or cancelled');
      if (Number(expectedCount) !== Number(b.valid_count)) throw new AppError('COUNT_CHANGED', 'The number of recipients does not match. Look at the batch again.');
      d.table('NOTIFICATION_BATCHES').update(batchId, { state: 'QUEUED', confirmed_by: session.userId, confirmed_at: Utils.nowIso() }, session.userId);
      return { state: 'QUEUED', queued: Number(b.valid_count) };
    });
  }

  function setState(session, batchId, action) {
    var d = Db.forOrg(session.orgId);
    return Db.withLock(function () {
      var b = batchOf(session, d, batchId);
      var to = { PAUSE: 'PAUSED', RESUME: 'QUEUED', CANCEL: 'CANCELLED' }[action];
      var ok = { PAUSE: ['QUEUED'], RESUME: ['PAUSED'], CANCEL: ['PREPARED', 'QUEUED', 'PAUSED'] }[action];
      if (!to || ok.indexOf(b.state) === -1) throw new AppError('INVALID_STATE', 'This batch is ' + b.state.toLowerCase());
      if (action === 'CANCEL') {
        var q = d.table('EMAIL_QUEUE'), logs = d.table('NOTIFICATION_LOGS');
        q.find({ batch_id: batchId, state: 'WAITING' }).forEach(function (r) {
          q.update(r.queue_id, { state: 'CANCELLED' }, session.userId);
          logs.update(r.notification_id, { sending_status: 'CANCELLED', error_message: 'Batch cancelled' }, session.userId);
        });
      }
      d.table('NOTIFICATION_BATCHES').update(batchId, { state: to }, session.userId);
      return { state: to };
    });
  }

  /** Puts failed messages of a batch back in the queue (not invalid addresses, not those already tried too often). */
  function retryFailed(session, batchId) {
    var d = Db.forOrg(session.orgId);
    return Db.withLock(function () {
      var b = batchOf(session, d, batchId);
      if (b.state === 'PREPARED' || b.state === 'CANCELLED') throw new AppError('INVALID_STATE', 'This batch is ' + b.state.toLowerCase());
      var q = d.table('EMAIL_QUEUE'), logs = d.table('NOTIFICATION_LOGS'), n = 0;
      q.find({ batch_id: batchId, state: 'FAILED' }).forEach(function (r) {
        if ((Number(r.attempts) || 0) >= Config.get('COMMS_MAX_ATTEMPTS')) return;
        q.update(r.queue_id, { state: 'WAITING' }, session.userId);
        logs.update(r.notification_id, { sending_status: 'WAITING' }, session.userId);
        n++;
      });
      if (n) d.table('NOTIFICATION_BATCHES').update(batchId, { state: 'QUEUED' }, session.userId);
      return { requeued: n };
    });
  }

  /** Sends one message again (after correcting an address, or after a failure or an unknown outcome). Explicit, so no dedupe. */
  function resend(session, notificationId) {
    var d = Db.forOrg(session.orgId);
    var old = d.table('NOTIFICATION_LOGS').get(notificationId);
    if (!old || old.channel !== 'EMAIL') throw new AppError('NOT_FOUND', 'Message not found');
    var s = d.table('STUDENTS').get(old.student_id);
    Authz.requireRecord(session, s);
    if (old.sending_status === 'WAITING' || old.sending_status === 'SENDING') throw new AppError('INVALID_STATE', 'This message is still waiting to be sent');
    var a = addressOf(contactsOf(d), old.student_id);
    if (a.problem) throw new AppError('NO_ADDRESS', a.problem === 'OPTED_OUT' ? 'The family asked not to receive emails' : 'Correct the email address in the student record first');
    var oldQ = d.table('EMAIL_QUEUE').findOne({ notification_id: notificationId }) || {};
    var oldBatch = oldQ.batch_id ? d.table('NOTIFICATION_BATCHES').get(oldQ.batch_id) : null;
    var f = oldBatch ? Utils.clone(oldBatch.filter || {}) : { templateId: old.template_id, examId: old.exam_id };
    f.counts = { selected: 1, valid: 1 }; f.problems = []; f.preparedBy = session.userId; f.resendOf = notificationId;
    f.scope = { district_id: s.district_id || '', mandal_id: '', school_id: '' };
    var batch = d.table('NOTIFICATION_BATCHES').insert({ category: old.category, channel: 'EMAIL', recipient_count: 1, valid_count: 1, invalid_count: 0,
      state: 'QUEUED', confirmed_by: session.userId, confirmed_at: Utils.nowIso(), filter: f }, session.userId);
    var log = d.table('NOTIFICATION_LOGS').insert({ student_id: old.student_id, exam_id: old.exam_id, certificate_id: old.certificate_id, category: old.category,
      channel: 'EMAIL', recipient_ref: a.email, template_id: old.template_id, template_version: old.template_version, initiated_by: session.userId,
      sending_status: 'WAITING', delivery_status: 'NOT_TRACKED', retry_count: (Number(old.retry_count) || 0) + 1, attachment_ref: old.attachment_ref }, session.userId);
    d.table('EMAIL_QUEUE').insert({ batch_id: batch.batch_id, notification_id: log.notification_id, to_email: a.email,
      dedupe_key: (oldQ.dedupe_key || old.notification_id) + '#R' + Date.now(), priority: 1, attempts: 0, state: 'WAITING' }, session.userId);
    return { batchId: batch.batch_id, notificationId: log.notification_id };
  }

  // ------------------------------------------------------------------ building one message
  function buildContext(d, orgId) {
    var org = Db.platform().table('ORGANIZATIONS').get(orgId);
    var url = Config.webAppUrl();
    return { d: d, orgId: orgId, org: org, n: names(d), exams: {}, templates: {}, settings: settingsOf(d, org),
      loginLink: url + '?org=' + encodeURIComponent(org.org_code), verifyPage: url + '?page=verify', url: url };
  }

  function examOf(cx, examId) {
    if (!cx.exams[examId]) {
      var c = examCtx(cx.d, cx.orgId, examId);
      c.held = c.ex ? heldAttempts(c.ex) : {};
      cx.exams[examId] = c;
    }
    return cx.exams[examId];
  }

  function placeName(map, id, lang, field) {
    var r = map[id];
    if (!r) return '';
    return (lang === 'te' && r[field + '_te']) || r[field] || '';
  }

  /** { subject, text, html, attachments } or { cancel: reason } when the message should no longer go. */
  function build(cx, batch, log) {
    var f = batch.filter || {};
    var t = cx.templates[log.template_id] = cx.templates[log.template_id] || CommTemplates.get(cx.d, log.template_id);
    if (t.status === 'INACTIVE') return { cancel: 'The template was switched off' };
    var lang = t.language === 'te' ? 'te' : 'en', L = TEXT[lang];
    var s = cx.n.student[log.student_id];
    if (!s) return { cancel: 'Student record not found' };
    var v = { OrganizationName: (lang === 'te' && cx.org.full_name_te) || cx.org.full_name, LoginLink: cx.loginLink, VerificationPage: cx.verifyPage,
      StudentName: (lang === 'te' && s.name_te) || s.name, RegistrationNumber: s.registration_number, Class: s.class,
      SchoolName: placeName(cx.n.school, s.school_id, lang, 'school_name'), MandalName: placeName(cx.n.mandal, s.mandal_id, lang, 'mandal_name'),
      DistrictName: placeName(cx.n.district, s.district_id, lang, 'district_name') };
    var levelText = function (level) { return (L.level && L.level[level]) || Config.get('CERT_LEVEL_TEXT')[level] || level; };
    var attachments = [];
    if (log.exam_id) {
      var e = examOf(cx, log.exam_id);
      v.ExaminationName = (lang === 'te' && e.exam.title_te) || Titles.effective(e.exam, cx.org);
      v.ExaminationLevel = levelText('ORG');
      if (t.category === 'RESULT') {
        if (!e.exam.results_published_at || (f.runId && e.exam.results_run_id !== f.runId)) return { cancel: 'Results were recomputed or withdrawn; prepare the batch again' };
        var res = e.ex.table('RESULTS').findOne({ computation_run_id: e.exam.results_run_id, student_id: s.student_id });
        if (!res) return { cancel: 'No published result for this student' };
        if (e.held[res.attempt_id]) return { cancel: 'Result withheld' };
        var ranks = {};
        e.ex.table('RANKINGS').find({ run_id: e.exam.results_run_id, attempt_id: res.attempt_id }).forEach(function (r) { ranks[r.scope_level] = r.rank; });
        var award = e.ex.table('FINAL_SELECTION').find({ student_id: s.student_id, state: 'APPROVED', status: 'ACTIVE' })[0];
        var shortlisted = !award && e.ex.table('SHORTLIST').find({ student_id: s.student_id, state: 'APPROVED', status: 'ACTIVE' }).length > 0;
        Object.assign(v, { Marks: res.final_score, MaxMarks: res.max_score, Percentage: res.percentage, Rank: ranks.ORG, DistrictRank: ranks.DISTRICT,
          ResultStatus: award ? L.selected + (L.award[award.award_category] || award.award_category) : shortlisted ? L.shortlisted : L.published });
      }
      if (t.category === 'CERTIFICATE') {
        var cert = cx.d.table('CERTIFICATE_REGISTRY').get(log.certificate_id);
        if (!cert || cert.issue_status !== 'ISSUED') return { cancel: 'The certificate is no longer valid (' + (cert ? cert.issue_status : 'missing') + ')' };
        Object.assign(v, { CertificateID: cert.certificate_no, CertificateLink: cx.loginLink,
          VerificationLink: cx.verifyPage + '&no=' + encodeURIComponent(cert.certificate_no), ExaminationLevel: levelText(cert.level),
          AwardCategory: L.award[cert.award_category] || L.award.PARTICIPATION, CertificateType: cert.certificate_type === 'PARTICIPANT' ? L.type.PARTICIPANT : L.type.AWARD });
        if (log.attachment_ref === 'CERTIFICATE_PDF') {
          if (!cert.pdf_file_id) return { cancel: 'The certificate PDF is not ready' };
          var file = cx.d.table('FILE_REGISTRY').get(cert.pdf_file_id);
          attachments.push(DriveApp.getFileById(file.drive_file_id).getBlob());
        }
      }
    }
    var text = CommTemplates.render(t.body_text, v);
    return { subject: CommTemplates.render(t.subject, v).replace(/[\r\n]+/g, ' ').substring(0, 250), text: text, html: CommTemplates.toHtml(text, lang),
      attachments: attachments, templateVersion: Number(t.version) || 1 };
  }

  // ------------------------------------------------------------------ sending
  /**
   * Sends waiting messages of confirmed batches. options: { batchId?, limit?, actor }.
   * Runs under the script lock, so two presses (or a press and the hourly job) never send the same message.
   */
  function processOrg(orgId, options) {
    options = options || {};
    var actor = options.actor || 'comms';
    var d = Db.forOrg(orgId);
    return Db.withLock(function () {
      var q = d.table('EMAIL_QUEUE'), logs = d.table('NOTIFICATION_LOGS'), batchesT = d.table('NOTIFICATION_BATCHES');
      // A message left in SENDING by a run that stopped may or may not have gone: never send it again by itself.
      q.find({ state: 'SENDING' }).forEach(function (r) {
        q.update(r.queue_id, { state: 'UNKNOWN' }, actor);
        logs.update(r.notification_id, { sending_status: 'UNKNOWN', error_message: 'Sending was interrupted; it may or may not have been sent' }, actor);
      });
      var open = {};
      batchesT.find({ state: 'QUEUED' }).forEach(function (b) { if (!options.batchId || b.batch_id === options.batchId) open[b.batch_id] = b; });
      var rows = q.find(function (r) { return r.state === 'WAITING' && open[r.batch_id]; })
        .sort(function (a, b) { return (Number(a.priority) || 5) - (Number(b.priority) || 5); });
      var cx = buildContext(d, orgId);
      var usable = Math.max(0, quota() - cx.settings.DAILY_RESERVE);
      var take = Math.min(options.limit || cx.settings.BATCH_SIZE, usable);
      var deadline = Date.now() + Config.get('COMMS_SEND_BUDGET_MS');
      var out = { sent: 0, failed: 0, cancelled: 0, waiting: 0, quotaStopped: rows.length > 0 && usable === 0 };
      var touched = {};
      for (var i = 0; i < rows.length && out.sent + out.failed < take && Date.now() < deadline; i++) {
        var r = rows[i], b = open[r.batch_id], log = logs.get(r.notification_id);
        touched[r.batch_id] = true;
        var m;
        try { m = build(cx, b, log); } catch (e) { m = { cancel: 'Could not prepare the message: ' + e.message }; }
        if (m.cancel) {
          q.update(r.queue_id, { state: 'CANCELLED' }, actor);
          logs.update(log.notification_id, { sending_status: 'CANCELLED', error_message: m.cancel, last_attempt_at: Utils.nowIso() }, actor);
          out.cancelled++;
          continue;
        }
        q.update(r.queue_id, { state: 'SENDING', attempts: (Number(r.attempts) || 0) + 1 }, actor);
        var mail = { to: r.to_email, subject: m.subject, body: m.text, htmlBody: m.html };
        if (cx.settings.SENDER_NAME) mail.name = cx.settings.SENDER_NAME;
        if (cx.settings.REPLY_TO) mail.replyTo = cx.settings.REPLY_TO;
        if (m.attachments.length) mail.attachments = m.attachments;
        try {
          MailApp.sendEmail(mail);
          q.update(r.queue_id, { state: 'SENT' }, actor);
          logs.update(log.notification_id, { sending_status: 'SENT', subject: m.subject, message_ref: m.text.substring(0, 4000), template_version: m.templateVersion,
            provider_response: 'Accepted by Gmail', error_message: '', last_attempt_at: Utils.nowIso() }, actor);
          out.sent++;
        } catch (e) {
          var msg = String((e && e.message) || e).substring(0, 300);
          var invalid = /invalid email|invalid recipient|invalid argument/i.test(msg);
          q.update(r.queue_id, { state: 'FAILED', attempts: invalid ? Config.get('COMMS_MAX_ATTEMPTS') : (Number(r.attempts) || 0) + 1 }, actor);
          logs.update(log.notification_id, { sending_status: 'FAILED', subject: m.subject, error_message: msg, last_attempt_at: Utils.nowIso() }, actor);
          d.table('EMAIL_FAILURES').insert({ notification_id: log.notification_id, to_email: r.to_email, error_code: invalid ? 'INVALID_ADDRESS' : 'SEND_FAILED',
            error_message: msg, resolution: '' }, actor);
          out.failed++;
          if (/quota|too many|limit/i.test(msg)) { out.quotaStopped = true; break; }
        }
      }
      var waiting = {};
      q.find({ state: 'WAITING' }).forEach(function (r) { if (open[r.batch_id]) waiting[r.batch_id] = (waiting[r.batch_id] || 0) + 1; });
      Object.keys(open).forEach(function (id) {
        if (!waiting[id]) batchesT.update(id, { state: 'DONE' }, actor);
        out.waiting += waiting[id] || 0;
      });
      out.remainingQuota = quota();
      return out;
    });
  }

  function process(session, batchId) {
    var d = Db.forOrg(session.orgId);
    var b = batchOf(session, d, batchId);
    if (b.state !== 'QUEUED') throw new AppError('INVALID_STATE', b.state === 'PREPARED' ? 'Confirm the batch first' : 'This batch is ' + b.state.toLowerCase());
    return processOrg(session.orgId, { batchId: batchId, actor: session.userId });
  }

  /** Hourly job: a few messages for every organisation that has confirmed batches waiting. */
  function job(ctx) {
    var processed = 0;
    Db.platform().table('ORGANIZATIONS').find(function (o) { return o.status === 'ACTIVE' && !!o.comms_file_id; }).forEach(function (o) {
      if (Date.now() > ctx.deadline) return;
      var d = Db.forOrg(o.org_id);
      if (!d.table('NOTIFICATION_BATCHES').find({ state: 'QUEUED' }).length) return;
      processed += processOrg(o.org_id, { actor: 'comms-job' }).sent;
    });
    return { processed: processed, done: true };
  }

  // ------------------------------------------------------------------ dashboard, history and preferences
  function dashboard(session, examId) {
    var d = Db.forOrg(session.orgId);
    var inScope = Authz.scopeFilter(session);
    var students = d.table('STUDENTS').find(function (s) { return s.status !== 'INACTIVE' && inScope(s); });
    var mine = {};
    students.forEach(function (s) { mine[s.student_id] = true; });
    var cp = contactsOf(d), emails = { valid: 0, none: 0, invalid: 0, optedOut: 0 };
    students.forEach(function (s) {
      var a = addressOf(cp, s.student_id);
      if (a.email) emails.valid++; else if (a.problem === 'NO_EMAIL') emails.none++; else if (a.problem === 'INVALID_EMAIL') emails.invalid++; else emails.optedOut++;
    });
    var by = {}, cat = {};
    d.table('NOTIFICATION_LOGS').find(function (l) { return mine[l.student_id] && (!examId || l.exam_id === examId); }).forEach(function (l) {
      by[l.sending_status] = (by[l.sending_status] || 0) + 1;
      if (l.sending_status === 'SENT') cat[l.category] = (cat[l.category] || 0) + 1;
    });
    var groups = WhatsLink.counts(session, examId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    return { students: students.length, emails: emails, messages: by, sentByCategory: cat, groups: groups, quota: quotaView(d, session.orgId, 0),
      batchesWaiting: d.table('NOTIFICATION_BATCHES').find(function (b) { return ['PREPARED', 'QUEUED', 'PAUSED'].indexOf(b.state) !== -1 && visible(session, (b.filter || {}).scope); }).length,
      note: 'Sent means Gmail accepted the email. Delivery and reading are not tracked. A group message marked shared was shared by an administrator by hand.',
      orgName: org.full_name };
  }

  function history(session, studentId) {
    var d = Db.forOrg(session.orgId);
    var s = d.table('STUDENTS').get(studentId);
    if (!s) throw new AppError('NOT_FOUND', 'Student not found');
    Authz.requireRecord(session, s);
    var exams = examTitles(session, d);
    var cp = contactsOf(d);
    var p = cp.prefs[studentId] || {};
    var a = addressOf(cp, studentId);
    return {
      student: { studentId: s.student_id, name: s.name, registrationNumber: s.registration_number, class: s.class },
      address: a.email ? { email: a.email } : { problem: a.problem },
      preferences: { emailPermission: p.email_permission !== false, preferredChannel: p.preferred_channel || 'EMAIL', groupId: p.whatslink_group_id || '' },
      emails: d.table('NOTIFICATION_LOGS').find({ student_id: studentId }).reverse().map(function (l) {
        return { notificationId: l.notification_id, category: l.category, examTitle: exams[l.exam_id] || '', to: l.recipient_ref, status: l.sending_status,
          subject: l.subject || '', text: l.message_ref || '', error: l.error_message || '', at: l.last_attempt_at || l.created_at, retry: Number(l.retry_count) || 0,
          attachment: l.attachment_ref ? 'Certificate PDF attached' : '', certificateId: l.certificate_id || '' };
      }),
      groups: WhatsLink.forStudent(session, s, p.whatslink_group_id)
    };
  }

  function savePrefs(session, studentId, input) {
    var d = Db.forOrg(session.orgId);
    var s = d.table('STUDENTS').get(studentId);
    if (!s) throw new AppError('NOT_FOUND', 'Student not found');
    Authz.requireRecord(session, s);
    if (input.preferredChannel && ['EMAIL', 'GROUP', 'NONE'].indexOf(input.preferredChannel) === -1) throw new AppError('VALIDATION_FAILED', 'Choose email, group or none');
    if (input.groupId) WhatsLink.require(session, input.groupId);
    var t = d.table('COMMUNICATION_PREFERENCES');
    var patch = { email_permission: input.emailPermission !== false, preferred_channel: input.preferredChannel || 'EMAIL', whatslink_group_id: input.groupId || '' };
    if (t.get(studentId)) t.update(studentId, patch, session.userId); else t.insert(Object.assign({ student_id: studentId }, patch), session.userId);
    return history(session, studentId).preferences;
  }

  /** Examinations to choose from, with whether results are published. */
  function exams(session) {
    var d = Db.forOrg(session.orgId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    return d.table('EXAMINATIONS').find(function (e) { return e.status !== 'INACTIVE' && e.status !== 'ARCHIVED'; }).reverse().map(function (e) {
      return { examId: e.exam_id, examCode: e.exam_code, title: Titles.effective(e, org), resultsPublished: !!e.results_published_at };
    });
  }

  return { WHO: WHO, exams: exams, prepare: prepare, confirm: confirm, setState: setState, retryFailed: retryFailed, resend: resend, process: process, processOrg: processOrg,
    job: job, batches: batches, batchDetail: batchDetail, dashboard: dashboard, history: history, savePrefs: savePrefs, settings: settings,
    saveSettings: saveSettings, buildContext: buildContext, maskEmail: maskEmail };
})();

/**
 * WhatsApp group communication (Phase 12) – assisted sharing.
 *
 * Decision (recorded in documentation/COMMUNICATION_GUIDE.md): no group-messaging API is used. A group
 * invitation link is not an address the platform can send to, and unofficial automation risks the
 * administrator's account and student data. So the platform:
 *   - keeps the list of groups (link, examination, level, area, purpose, owner);
 *   - prepares the message from a GROUP template (common information only: never names, marks, ranks
 *     or certificates; individual results go by private email);
 *   - gives Copy message, Open group and a WhatsApp share link (https://wa.me/?text=...);
 *   - records "prepared" and, when the administrator says so, "shared by hand".
 * Nothing here claims that any student received or read a group message.
 *
 * If a verified official API is adopted later, only this file changes (MODE and a send function).
 */
var WhatsLink = (function () {
  var MODE = 'ASSISTED';
  var LEVELS = ['STATE', 'DISTRICT', 'MANDAL', 'SCHOOL', 'EXAMINATION', 'WINNERS', 'TEACHERS'];

  function isOrgWide(session) { return (session.roles || []).some(function (a) { return a.role_code === 'ORG_ADMIN'; }); }
  function scopeOf(g) { return { district_id: g.district_id || '', mandal_id: g.mandal_id || '', school_id: g.school_id || '' }; }
  function visible(session, g) { return isOrgWide(session) || Authz.canAccessRecord(session, scopeOf(g)); }

  function view(g, exams) {
    return { groupId: g.group_id, name: g.group_name, link: g.group_link || '', examId: g.exam_id || '', examTitle: exams ? exams[g.exam_id] || '' : '',
      level: g.level || '', districtId: g.district_id || '', mandalId: g.mandal_id || '', schoolId: g.school_id || '', purpose: g.purpose || '',
      ownerUserId: g.owner_user_id || '', active: g.status !== 'INACTIVE' };
  }

  function titles(session, d) {
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var m = {};
    d.table('EXAMINATIONS').find().forEach(function (e) { m[e.exam_id] = Titles.effective(e, org); });
    return m;
  }

  function require(session, groupId) {
    var g = Db.forOrg(session.orgId).table('WHATSLINK_GROUPS').get(groupId);
    if (!g) throw new AppError('NOT_FOUND', 'Group not found');
    if (!visible(session, g)) throw new AppError('SCOPE_DENIED', 'This group belongs to another area');
    return g;
  }

  function list(session) {
    var d = Db.forOrg(session.orgId);
    var exams = titles(session, d);
    return { mode: MODE, levels: LEVELS, groups: d.table('WHATSLINK_GROUPS').find(function (g) { return visible(session, g); }).map(function (g) { return view(g, exams); }) };
  }

  function save(session, input) {
    var d = Db.forOrg(session.orgId);
    var name = String(input.name || '').trim();
    var link = String(input.link || '').trim();
    if (!name) throw new AppError('VALIDATION_FAILED', 'Give the group a name');
    if (!/^https:\/\/[^\s<>"']+$/.test(link)) throw new AppError('VALIDATION_FAILED', 'The group link must be a full https:// link');
    if (input.level && LEVELS.indexOf(input.level) === -1) throw new AppError('VALIDATION_FAILED', 'Choose a level');
    if (input.examId && !d.table('EXAMINATIONS').get(input.examId)) throw new AppError('NOT_FOUND', 'Examination not found');
    var row = { group_name: name.substring(0, 120), group_link: link, exam_id: input.examId || '', level: input.level || '', district_id: input.districtId || '',
      mandal_id: input.mandalId || '', school_id: input.schoolId || '', purpose: String(input.purpose || '').substring(0, 300),
      status: input.active === false ? 'INACTIVE' : 'ACTIVE' };
    if (!isOrgWide(session)) {
      var a = (session.roles || [])[0] || {};
      if (a.district_id && !row.district_id) row.district_id = a.district_id;
      if (!Authz.canAccessRecord(session, scopeOf(row))) throw new AppError('SCOPE_DENIED', 'You can add groups only for your own area');
    }
    var t = d.table('WHATSLINK_GROUPS');
    if (input.groupId) {
      require(session, input.groupId);
      return view(t.update(input.groupId, row, session.userId));
    }
    row.owner_user_id = session.userId;
    return view(t.insert(row, session.userId));
  }

  /** Prepares the group message text. Records it as PREPARED; nothing is sent by the platform. */
  function prepare(session, input) {
    var d = Db.forOrg(session.orgId);
    var g = require(session, input.groupId);
    if (g.status === 'INACTIVE') throw new AppError('INVALID_STATE', 'This group is switched off');
    var t = CommTemplates.get(d, input.templateId);
    if (t.channel !== 'GROUP') throw new AppError('VALIDATION_FAILED', 'Choose a group-message template');
    if (t.status === 'INACTIVE') throw new AppError('INVALID_STATE', 'This template is switched off');
    CommTemplates.validate(t);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var te = t.language === 'te';
    var url = Config.webAppUrl();
    var v = { OrganizationName: (te && org.full_name_te) || org.full_name, LoginLink: url + '?org=' + encodeURIComponent(org.org_code),
      VerificationPage: url + '?page=verify', GroupLink: g.group_link, ExaminationLevel: (te ? { ORG: 'రాష్ట్ర స్థాయి' } : Config.get('CERT_LEVEL_TEXT')).ORG };
    var examId = input.examId || g.exam_id;
    if (examId) {
      var e = d.table('EXAMINATIONS').get(examId);
      if (!e) throw new AppError('NOT_FOUND', 'Examination not found');
      v.ExaminationName = (te && e.title_te) || Titles.effective(e, org);
    }
    if (g.district_id) {
      var dist = Db.platform().table('DISTRICTS').get(g.district_id);
      if (dist) { v.DistrictName = (te && dist.district_name_te) || dist.district_name; v.ExaminationLevel = te ? 'జిల్లా స్థాయి' : Config.get('CERT_LEVEL_TEXT').DISTRICT; }
    }
    var text = CommTemplates.render(t.body_text, v);
    var log = d.table('WHATSLINK_COMMUNICATION_LOGS').insert({ group_id: g.group_id, message_text_ref: text.substring(0, 4000), prepared_by: session.userId,
      prepared_at: Utils.nowIso(), method: 'PREPARED', api_response: 'No API: assisted sharing' }, session.userId);
    return { logId: log.wl_log_id, text: text, groupLink: g.group_link, shareUrl: 'https://wa.me/?text=' + encodeURIComponent(text), groupName: g.group_name,
      note: 'Copy the message, open the group and paste it, then press "I have shared it".' };
  }

  /** The administrator says they shared a prepared message. Recorded as shared by hand, not as delivered. */
  function shared(session, logId) {
    var d = Db.forOrg(session.orgId);
    var t = d.table('WHATSLINK_COMMUNICATION_LOGS');
    var p = t.get(logId);
    if (!p || p.method !== 'PREPARED') throw new AppError('NOT_FOUND', 'Prepared message not found');
    require(session, p.group_id);
    if (t.findOne({ notification_id: logId, method: 'SHARED_MANUALLY' })) throw new AppError('INVALID_STATE', 'Already recorded as shared');
    t.insert({ group_id: p.group_id, notification_id: logId, message_text_ref: '', shared_by: session.userId, shared_at: Utils.nowIso(), method: 'SHARED_MANUALLY',
      api_response: '' }, session.userId);
    return { shared: true };
  }

  function messages(session, groupId) {
    var d = Db.forOrg(session.orgId);
    var groups = {};
    d.table('WHATSLINK_GROUPS').find(function (g) { return visible(session, g); }).forEach(function (g) { groups[g.group_id] = g; });
    var rows = d.table('WHATSLINK_COMMUNICATION_LOGS').find(function (l) { return groups[l.group_id] && (!groupId || l.group_id === groupId); });
    var sharedOf = {};
    rows.forEach(function (l) { if (l.method === 'SHARED_MANUALLY') sharedOf[l.notification_id] = l; });
    return rows.filter(function (l) { return l.method === 'PREPARED'; }).reverse().slice(0, 200).map(function (l) {
      var s = sharedOf[l.wl_log_id];
      return { logId: l.wl_log_id, groupId: l.group_id, groupName: groups[l.group_id].group_name, text: l.message_text_ref, preparedBy: l.prepared_by,
        preparedAt: l.prepared_at, sharedBy: s ? s.shared_by : '', sharedAt: s ? s.shared_at : null };
    });
  }

  /** Counts for the dashboard: prepared and shared by hand (examination filter applies to groups of that exam). */
  function counts(session, examId) {
    var d = Db.forOrg(session.orgId);
    var groups = {};
    d.table('WHATSLINK_GROUPS').find(function (g) { return visible(session, g) && (!examId || g.exam_id === examId); }).forEach(function (g) { groups[g.group_id] = true; });
    var c = { groups: Object.keys(groups).length, prepared: 0, sharedByHand: 0, mode: MODE };
    d.table('WHATSLINK_COMMUNICATION_LOGS').find(function (l) { return groups[l.group_id]; }).forEach(function (l) {
      if (l.method === 'PREPARED') c.prepared++; else if (l.method === 'SHARED_MANUALLY') c.sharedByHand++;
    });
    return c;
  }

  /** Group messages relevant to one student: their chosen group and groups of their district, mandal or school. */
  function forStudent(session, s, chosenGroupId) {
    var d = Db.forOrg(session.orgId);
    var mine = {};
    d.table('WHATSLINK_GROUPS').find(function (g) {
      if (g.group_id === chosenGroupId) return true;
      return (!g.district_id || g.district_id === s.district_id) && (!g.mandal_id || g.mandal_id === s.mandal_id) && (!g.school_id || g.school_id === s.school_id) &&
        (!!g.district_id || !!g.school_id || g.level === 'STATE');
    }).forEach(function (g) { mine[g.group_id] = g; });
    return messages(session).filter(function (m) { return mine[m.groupId]; }).slice(0, 50);
  }

  return { MODE: MODE, LEVELS: LEVELS, list: list, save: save, prepare: prepare, shared: shared, messages: messages, counts: counts, forStudent: forStudent, require: require };
})();

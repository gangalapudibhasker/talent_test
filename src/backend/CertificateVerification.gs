/**
 * Certificate verification (Phase 11). Independent of the examination engine and of certificate generation:
 * the public check reads only VERIFICATION_INDEX in the Platform file, which is never reset.
 *
 * Public page (no login):  <web app URL>?page=verify&t=<token from the QR code>   or   ?page=verify&no=<certificate number>
 * It shows only eight fields: certificate number, student name, examination title, level, award, issuing
 * organisation, issue status and verification status. Never the school, marks, rank, contacts or dates of birth.
 *
 * Statuses
 *   VALID        issued and in force
 *   SUSPENDED    the student's result is withheld while it is verified ("Under verification")
 *   REVOKED      withdrawn, with a reason kept privately
 *   SUPERSEDED   replaced by a corrected certificate with a new number (the old one points to nothing public)
 *
 * Administrators (organisation administrator) revoke and reissue. Corrections never overwrite: a reissue makes a
 * new certificate with a new number and marks the old one SUPERSEDED, linked through supersedes_id.
 */
var CertificateVerification = (function () {
  var STATUS_TEXT = { VALID: 'Valid', SUSPENDED: 'Under verification', REVOKED: 'Revoked', SUPERSEDED: 'Superseded by a corrected certificate' };
  var REGISTRY_TO_INDEX = { ISSUED: 'VALID', SUSPENDED: 'SUSPENDED', REVOKED: 'REVOKED', SUPERSEDED: 'SUPERSEDED' };

  function cache() { return CacheService.getScriptCache(); }

  /** Simple limits so the public page cannot be used to guess numbers: per number and overall per minute. */
  function allow(key) {
    var minute = Math.floor(Date.now() / 60000);
    var all = 'vr:all:' + minute;
    var n = Number(cache().get(all) || 0) + 1;
    cache().put(all, String(n), 120);
    if (n > Config.get('VERIFY_PER_MINUTE')) return false;
    if (!key) return true;
    var k = 'vr:k:' + Utils.sha256Hex(key).substring(0, 24);
    var m = Number(cache().get(k) || 0) + 1;
    cache().put(k, String(m), 3600);
    return m <= Config.get('VERIFY_PER_NUMBER_HOUR');
  }

  function publicView(row) {
    var st = row.issue_status || 'VALID';
    return { found: true, certificateNo: row.certificate_no, studentName: row.student_name, examTitle: row.exam_title, level: row.level,
      award: row.award_category, issuedBy: row.issuing_org_name, issueStatus: st === 'VALID' ? 'Issued' : st === 'SUPERSEDED' ? 'Replaced' : st === 'REVOKED' ? 'Withdrawn' : 'On hold',
      verification: STATUS_TEXT[st] || st, valid: st === 'VALID' };
  }

  function log(row, result) {
    try {
      Db.forOrg(row.org_id).table('CERTIFICATE_VERIFICATION_LOGS').appendRaw({ certificate_id: row.certificate_id, result: result, checked_at: Utils.nowIso() }, 'public');
    } catch (e) { /* a failed log never blocks a check */ }
  }

  /** Public lookup by QR token or by certificate number. Returns {found:false} or the eight fields. */
  function lookup(input) {
    input = input || {};
    var token = String(input.t || '').toLowerCase();
    var no = String(input.no || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').substring(0, 40);
    if (!/^[0-9a-f]{32}$/.test(token)) token = '';
    if (!token && !no) return { found: false, empty: true };
    if (!allow(token || no)) return { found: false, limited: true };
    var idx = Db.platform().table('VERIFICATION_INDEX');
    var row = token ? idx.get(Utils.sha256Hex(token)) : idx.findOne({ certificate_no: no });
    if (!row) return { found: false };
    log(row, row.issue_status || 'VALID');
    return publicView(row);
  }

  // ------------------------------------------------------------------ status changes (registry and index together)
  function setIndex(row, status) {
    if (!row.token_hash) return;
    var idx = Db.platform().table('VERIFICATION_INDEX');
    if (idx.get(row.token_hash)) idx.update(row.token_hash, { issue_status: status }, 'certificates');
  }

  function setStatus(d, row, registryStatus, reason, actor) {
    var patch = { issue_status: registryStatus };
    if (reason !== undefined) patch.status_reason = reason;
    d.table('CERTIFICATE_REGISTRY').update(row.certificate_id, patch, actor);
    setIndex(row, REGISTRY_TO_INDEX[registryStatus] || registryStatus);
  }

  function requireOrgAdmin(session) {
    if (!(session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; })) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator can do this');
  }

  /** Withdraws an issued (or suspended) certificate. The QR check then shows "Revoked". */
  function revoke(session, certificateId, reason) {
    requireOrgAdmin(session);
    var d = Db.forOrg(session.orgId);
    var row = d.table('CERTIFICATE_REGISTRY').get(certificateId);
    if (!row) throw new AppError('NOT_FOUND', 'Certificate not found');
    if (['ISSUED', 'SUSPENDED'].indexOf(row.issue_status) === -1) throw new AppError('INVALID_STATE', 'Only an issued certificate can be revoked');
    reason = Sanitize.text(reason, 500);
    if (reason.length < 5) throw new AppError('VALIDATION_FAILED', 'Give the reason (kept privately)');
    setStatus(d, row, 'REVOKED', reason, session.userId);
    return history(session, certificateId);
  }

  /**
   * Issues a corrected certificate (for example after a spelling correction in the student's record): a new
   * number, the current design and signatories, the same award. The old one becomes SUPERSEDED.
   */
  function reissue(session, certificateId, reason) {
    requireOrgAdmin(session);
    var d = Db.forOrg(session.orgId);
    var reg = d.table('CERTIFICATE_REGISTRY');
    var old = reg.get(certificateId);
    if (!old) throw new AppError('NOT_FOUND', 'Certificate not found');
    if (old.issue_status !== 'ISSUED') throw new AppError('INVALID_STATE', 'Only a valid issued certificate can be reissued');
    reason = Sanitize.text(reason, 500);
    if (reason.length < 5) throw new AppError('VALIDATION_FAILED', 'Say what was corrected');
    var type = old.certificate_type === 'AWARD' ? 'AWARD' : 'PARTICIPANT';
    var template = d.table('CERTIFICATE_TEMPLATES').find({ status: 'ACTIVE', certificate_type: type })[0];
    if (!template) throw new AppError('INVALID_STATE', 'There is no active design for this certificate type');
    var signers = Signatures.forLevel(session.orgId, old.level);
    if (!signers.length) throw new AppError('INVALID_STATE', 'There is no authorised signatory for this level');
    var exam = d.table('EXAMINATIONS').get(old.exam_id);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var batchId = Utils.newId('CBT');
    var now = Utils.nowIso();
    var fresh = Db.withLock(function () {
      var cfg = d.table('CONFIG');
      var seqRow = cfg.get('certificate_sequence');
      var next = (seqRow ? Number(seqRow.value) || 0 : 0) + 1;
      if (seqRow) cfg.update('certificate_sequence', { value: String(next) }, session.userId);
      else cfg.insert({ config_key: 'certificate_sequence', value: String(next), value_type: 'number', description: 'Last certificate number issued (never reset)' }, session.userId);
      var no = org.org_code + '-' + (old.level === 'DISTRICT' ? 'DST' : 'ORG') + '-' + exam.exam_code.replace(/-/g, '') + '-' + ('000000' + next).slice(-6);
      return reg.insert({ student_id: old.student_id, exam_id: old.exam_id, stage_id: old.stage_id, level: old.level, certificate_type: old.certificate_type,
        award_category: old.award_category, attempt_id: old.attempt_id, selection_id: old.selection_id, class: old.class, district_id: old.district_id,
        mandal_id: old.mandal_id, school_id: old.school_id, template_id: template.template_id, template_version: template.version,
        signatory_ids: signers.map(function (s) { return s.signatory_id; }).join(','), issue_status: 'APPROVED', certificate_no: no, batch_id: batchId,
        supersedes_id: old.certificate_id, approved_by: session.userId, approved_at: now, status_reason: 'Reissue: ' + reason }, session.userId);
    });
    d.table('CERTIFICATE_APPROVALS').insert({ batch_id: batchId, exam_id: old.exam_id, certificate_ids: [fresh.certificate_id], requested_by: session.userId,
      approved_by: session.userId, decision: 'APPROVED', decided_at: now, remarks: 'Reissue of ' + old.certificate_no + ': ' + reason,
      summary: { kind: type === 'AWARD' ? 'AWARDS' : 'PARTICIPANT', count: 1, byLevel: {}, byAward: {}, reissueOf: old.certificate_no } }, session.userId);
    var made = Certificates.generate(session, old.exam_id, batchId);
    if (!made.generated) throw new AppError('RENDER_FAILED', 'The corrected certificate could not be made; the old one stays valid. Check the design and try again.');
    setStatus(d, old, 'SUPERSEDED', 'Replaced by ' + fresh.certificate_no + ': ' + reason, session.userId);
    return { newCertificateId: fresh.certificate_id, newCertificateNo: fresh.certificate_no, history: history(session, fresh.certificate_id) };
  }

  /**
   * Called by the withheld-results module: suspend the student's certificates of that examination while the
   * result is withheld; restore them when cleared; revoke them when the result is cancelled.
   */
  function onHold(orgId, examId, studentId, holdState, actor) {
    var d = Db.forOrg(orgId);
    var rows = d.table('CERTIFICATE_REGISTRY').find({ exam_id: examId, student_id: studentId });
    rows.forEach(function (r) {
      if (holdState === 'WITHHELD' && r.issue_status === 'ISSUED') setStatus(d, r, 'SUSPENDED', 'Result withheld while it is verified', actor);
      else if (holdState === 'CLEARED' && r.issue_status === 'SUSPENDED') setStatus(d, r, 'ISSUED', '', actor);
      else if (holdState === 'CANCELLED' && (r.issue_status === 'SUSPENDED' || r.issue_status === 'ISSUED')) setStatus(d, r, 'REVOKED', 'Result cancelled after review', actor);
      else if (holdState === 'CANCELLED' && ['DRAFT', 'APPROVED'].indexOf(r.issue_status) !== -1) d.table('CERTIFICATE_REGISTRY').update(r.certificate_id, { issue_status: 'REJECTED', status_reason: 'Result cancelled' }, actor);
    });
  }

  /** One certificate's record for administrators: status, reason, the chain of corrections and the public checks. */
  function history(session, certificateId) {
    var d = Db.forOrg(session.orgId);
    var reg = d.table('CERTIFICATE_REGISTRY');
    var row = reg.get(certificateId);
    if (!row) throw new AppError('NOT_FOUND', 'Certificate not found');
    Authz.requireRecord(session, row);
    var chain = [];
    var cur = row;
    while (cur && cur.supersedes_id && chain.length < 20) { cur = reg.get(cur.supersedes_id); if (cur) chain.push(cur); }
    var later = reg.find({ supersedes_id: certificateId });
    var checks = d.table('CERTIFICATE_VERIFICATION_LOGS').find({ certificate_id: certificateId });
    var v = function (r) { return { certificateId: r.certificate_id, certificateNo: r.certificate_no, status: r.issue_status, reason: r.status_reason || '', issuedAt: r.issued_at || null }; };
    return { certificate: v(row), replaces: chain.map(v), replacedBy: later.map(v), checks: checks.length,
      lastChecks: checks.slice(-10).reverse().map(function (c) { return { at: c.checked_at, result: c.result }; }), publicStatus: STATUS_TEXT[REGISTRY_TO_INDEX[row.issue_status]] || '' };
  }

  return { lookup: lookup, revoke: revoke, reissue: reissue, onHold: onHold, history: history, STATUS_TEXT: STATUS_TEXT };
})();

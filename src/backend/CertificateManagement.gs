/**
 * Certificate generation (Phase 10). Independent of the examination engine: it reads only published results,
 * withheld results and approved selections.
 *
 *   Prepare   a batch of DRAFT certificates: participation for every student with a published result, or awards
 *             from the approved final selection. Withheld and cancelled results are left out. Each certificate
 *             records its design (and version) and the signatories authorised for its level.
 *   Preview   a SPECIMEN of the first certificate, not stored and not valid.
 *   Approve   one approver; nothing is rendered before approval. Numbers are given at approval, under the lock:
 *             {ORGCODE}-{LEVEL}-{EXAMCODE}-{000001}; the sequence never resets or repeats.
 *   Generate  PDFs in batches (each call renders the next few), stored as confidential files in
 *             certificates/{exam code}/{level}. Each carries a QR code with a random token; only its SHA-256
 *             hash is kept, in the permanent VERIFICATION_INDEX, so QR checks survive archive and reset.
 *   Download  one PDF, or a ZIP of up to 50; students download their own.
 *
 * Certificates are never overwritten. Corrections, revocation and the public QR page are Phase 11.
 */
var Certificates = (function () {
  var ACTIVE_STATES = ['DRAFT', 'APPROVED', 'ISSUED', 'SUSPENDED'];
  var AWARD_TEXT = { FIRST: 'First Prize', SECOND: 'Second Prize', THIRD: 'Third Prize', MERIT: 'Merit Award', SPECIAL: 'Special Recognition' };
  var LEVEL_CODE = { ORG: 'ORG', DISTRICT: 'DST' };

  function ctxOf(session, examId) {
    var exam = Exams.require(session, examId);
    return { d: Db.forOrg(session.orgId), exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id),
      org: Db.platform().table('ORGANIZATIONS').get(session.orgId) };
  }

  function holdsOf(c) {
    var m = {};
    c.ex.table('RESULT_HOLDS').find(function (h) { return ['PROPOSED', 'WITHHELD', 'CANCELLED'].indexOf(h.state) !== -1; }).forEach(function (h) { m[h.attempt_id] = h.state; });
    return m;
  }

  function templateFor(c, type) {
    var t = c.d.table('CERTIFICATE_TEMPLATES').find({ status: 'ACTIVE', certificate_type: type })[0];
    if (!t) throw new AppError('INVALID_STATE', 'Create a ' + (type === 'AWARD' ? 'award' : 'participation') + ' certificate design first (Certificates → Designs)');
    return t;
  }

  // ------------------------------------------------------------------ prepare
  /** input: { kind: 'PARTICIPANT'|'AWARDS', districtId?, schoolId? } */
  function prepare(session, examId, input) {
    input = input || {};
    var c = ctxOf(session, examId);
    if (!c.exam.results_published_at || !c.exam.results_run_id) throw new AppError('INVALID_STATE', 'Publish the results first');
    var kind = input.kind === 'AWARDS' ? 'AWARDS' : 'PARTICIPANT';
    var inScope = Authz.scopeFilter(session);
    var keep = function (r) { return inScope(r) && (!input.districtId || r.district_id === input.districtId) && (!input.schoolId || r.school_id === input.schoolId); };
    var holds = holdsOf(c);
    var registry = c.d.table('CERTIFICATE_REGISTRY');
    var existing = registry.find(function (r) { return r.exam_id === examId && ACTIVE_STATES.indexOf(r.issue_status) !== -1; });
    var candidates = [];
    if (kind === 'PARTICIPANT') {
      var have = {};
      existing.forEach(function (r) { if (r.certificate_type === 'PARTICIPANT') have[r.student_id] = true; });
      c.ex.table('RESULTS').find({ computation_run_id: c.exam.results_run_id }).forEach(function (r) {
        if (r.state !== 'COMPUTED' || holds[r.attempt_id] || have[r.student_id] || !keep(r)) return;
        candidates.push({ student_id: r.student_id, attempt_id: r.attempt_id, class: r.class, district_id: r.district_id, mandal_id: r.mandal_id, school_id: r.school_id,
          level: 'ORG', certificate_type: 'PARTICIPANT', award_category: 'PARTICIPATION' });
      });
    } else {
      var haveSel = {};
      existing.forEach(function (r) { if (r.selection_id) haveSel[r.selection_id] = true; });
      var res = {};
      c.ex.table('RESULTS').find({ computation_run_id: c.exam.results_run_id }).forEach(function (r) { res[r.attempt_id] = r; });
      c.ex.table('FINAL_SELECTION').find({ state: 'APPROVED', status: 'ACTIVE' }).forEach(function (s) {
        var r = res[s.attempt_id] || {};
        var row = { student_id: s.student_id, attempt_id: s.attempt_id, selection_id: s.selection_id, class: s.class, district_id: s.district_id || r.district_id,
          mandal_id: r.mandal_id, school_id: s.school_id || r.school_id, level: s.level, certificate_type: 'AWARD', award_category: s.award_category };
        if (haveSel[s.selection_id] || holds[s.attempt_id] || !keep(row)) return;
        candidates.push(row);
      });
    }
    if (!candidates.length) throw new AppError('INVALID_STATE', 'There is nobody new to prepare certificates for');
    var template = templateFor(c, kind === 'AWARDS' ? 'AWARD' : 'PARTICIPANT');
    var signers = {};
    candidates.forEach(function (x) {
      if (signers[x.level]) return;
      var list = Signatures.forLevel(session.orgId, x.level);
      if (!list.length) throw new AppError('INVALID_STATE', 'Add an authorised signatory with a signature image for ' + (x.level === 'ORG' ? 'organisation' : 'district') + '-level certificates');
      signers[x.level] = list.map(function (s) { return s.signatory_id; }).join(',');
    });
    var batchId = Utils.newId('CBT');
    var rows = registry.insertMany(candidates.map(function (x) {
      return Object.assign(x, { exam_id: examId, template_id: template.template_id, template_version: template.version, signatory_ids: signers[x.level],
        issue_status: 'DRAFT', batch_id: batchId });
    }), session.userId);
    var summary = { kind: kind, count: rows.length, byLevel: {}, byAward: {} };
    rows.forEach(function (r) { summary.byLevel[r.level] = (summary.byLevel[r.level] || 0) + 1; summary.byAward[r.award_category] = (summary.byAward[r.award_category] || 0) + 1; });
    c.d.table('CERTIFICATE_APPROVALS').insert({ batch_id: batchId, exam_id: examId, certificate_ids: rows.map(function (r) { return r.certificate_id; }),
      requested_by: session.userId, decision: 'PENDING', summary: summary, district_id: input.districtId || '' }, session.userId);
    return batchView(session, c, batchId);
  }

  function batchRow(c, batchId) {
    var b = c.d.table('CERTIFICATE_APPROVALS').findOne({ batch_id: batchId });
    if (!b || b.exam_id !== c.exam.exam_id) throw new AppError('NOT_FOUND', 'Batch not found');
    return b;
  }

  function batchView(session, c, batchId) {
    var b = batchRow(c, batchId);
    var rows = c.d.table('CERTIFICATE_REGISTRY').find({ batch_id: batchId });
    var counts = {};
    rows.forEach(function (r) { counts[r.issue_status] = (counts[r.issue_status] || 0) + 1; });
    var sigNames = {};
    c.d.table('SIGNATURE_AUTHORITIES').find().forEach(function (s) { sigNames[s.signatory_id] = s.name + (s.designation ? ', ' + s.designation : ''); });
    var sigs = {};
    rows.forEach(function (r) { String(r.signatory_ids || '').split(',').filter(Boolean).forEach(function (id) { sigs[id] = sigNames[id] || id; }); });
    return { batchId: batchId, examId: b.exam_id, decision: b.decision, requestedBy: b.requested_by, requestedAt: b.created_at, decidedBy: b.approved_by || '',
      decidedAt: b.decided_at || null, remarks: b.remarks || '', summary: b.summary || {}, counts: counts, signatories: Object.keys(sigs).map(function (k) { return sigs[k]; }),
      errors: rows.filter(function (r) { return r.render_error; }).length };
  }

  function batches(session, examId) {
    var c = ctxOf(session, examId);
    var inScope = Authz.scopeFilter(session);
    var visible = {};
    c.d.table('CERTIFICATE_REGISTRY').find({ exam_id: examId }).forEach(function (r) { if (inScope(r)) visible[r.batch_id] = true; });
    return c.d.table('CERTIFICATE_APPROVALS').find({ exam_id: examId }).filter(function (b) { return visible[b.batch_id]; }).reverse()
      .map(function (b) { return batchView(session, c, b.batch_id); });
  }

  function requireBatchScope(session, c, batchId) {
    var inScope = Authz.scopeFilter(session);
    var rows = c.d.table('CERTIFICATE_REGISTRY').find({ batch_id: batchId });
    if (!rows.length || rows.some(function (r) { return !inScope(r); })) throw new AppError('SCOPE_DENIED', 'This batch includes certificates outside your area');
    return rows;
  }

  // ------------------------------------------------------------------ approve or reject
  function decide(session, examId, batchId, decision, remarks) {
    var c = ctxOf(session, examId);
    var b = batchRow(c, batchId);
    if (b.decision !== 'PENDING') throw new AppError('INVALID_STATE', 'This batch is already ' + b.decision.toLowerCase());
    var rows = requireBatchScope(session, c, batchId);
    decision = String(decision || '').toUpperCase();
    if (['APPROVED', 'REJECTED'].indexOf(decision) === -1) throw new AppError('VALIDATION_FAILED', 'Approve or reject');
    remarks = Sanitize.text(remarks, 1000);
    if (decision === 'REJECTED' && remarks.length < 5) throw new AppError('VALIDATION_FAILED', 'Give a reason for rejecting');
    var now = Utils.nowIso();
    var reg = c.d.table('CERTIFICATE_REGISTRY');
    Db.withLock(function () {
      if (decision === 'APPROVED') {
        var cfg = c.d.table('CONFIG');
        var seqRow = cfg.get('certificate_sequence');
        var start = seqRow ? Number(seqRow.value) || 0 : 0;
        var drafts = rows.filter(function (r) { return r.issue_status === 'DRAFT'; });
        if (seqRow) cfg.update('certificate_sequence', { value: String(start + drafts.length) }, session.userId);
        else cfg.insert({ config_key: 'certificate_sequence', value: String(drafts.length), value_type: 'number', description: 'Last certificate number issued (never reset)' }, session.userId);
        drafts.forEach(function (r, i) {
          var no = c.org.org_code + '-' + LEVEL_CODE[r.level] + '-' + c.exam.exam_code.replace(/-/g, '') + '-' + ('000000' + (start + i + 1)).slice(-6);
          reg.update(r.certificate_id, { issue_status: 'APPROVED', certificate_no: no, approved_by: session.userId, approved_at: now }, session.userId);
        });
      } else {
        rows.forEach(function (r) { if (r.issue_status === 'DRAFT') reg.update(r.certificate_id, { issue_status: 'REJECTED', status_reason: remarks }, session.userId); });
      }
      c.d.table('CERTIFICATE_APPROVALS').update(b.approval_id, { decision: decision, approved_by: session.userId, decided_at: now, remarks: remarks }, session.userId);
    });
    return batchView(session, c, batchId);
  }

  // ------------------------------------------------------------------ rendering
  function names(c) {
    var out = { student: {}, school: {}, mandal: {}, district: {}, sig: {} };
    c.d.table('STUDENTS').find().forEach(function (s) { out.student[s.student_id] = s; });
    Db.platform().table('SCHOOLS').find().forEach(function (s) { out.school[s.school_id] = s.school_name; });
    Db.platform().table('MANDALS').find().forEach(function (m) { out.mandal[m.mandal_id] = m.mandal_name; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { out.district[x.district_id] = x.district_name; });
    c.d.table('SIGNATURE_AUTHORITIES').find().forEach(function (s) { out.sig[s.signatory_id] = s; });
    return out;
  }

  function valuesFor(c, n, r, number, issueDate) {
    var s = n.student[r.student_id] || {};
    var district = n.district[r.district_id] || '';
    var levelText = Config.get('CERT_LEVEL_TEXT')[r.level] || r.level;
    var v = {
      OrganizationName: c.org.full_name, StudentName: s.name || '', Class: r.class || s.class || '', SchoolName: n.school[r.school_id] || '',
      MandalName: n.mandal[r.mandal_id] || '', DistrictName: district,
      Place: [n.school[r.school_id], n.mandal[r.mandal_id], district].filter(Boolean).join(', '), ExaminationName: Titles.effective(c.exam, c.org), ExaminationNameTe: c.exam.title_te || '',
      ExaminationLevel: levelText + (r.level === 'DISTRICT' && district ? ', ' + district : ''), CertificateNo: number, IssueDate: issueDate,
      CertificateTitle: r.award_category === 'MERIT' ? 'MERIT' : 'ACHIEVEMENT', AwardText: AWARD_TEXT[r.award_category] || 'Participation'
    };
    String(r.signatory_ids || '').split(',').filter(Boolean).forEach(function (id, i) {
      var g = n.sig[id] || {};
      v['Signatory' + (i + 1) + 'Name'] = g.name || '';
      v['Signatory' + (i + 1) + 'Designation'] = [g.designation, g.organisation].filter(Boolean).join(', ');
    });
    return v;
  }

  function imagesFor(c, r, cacheImgs, qr) {
    var imgs = { QR: qr };
    if (c.org.logo_file_id) {
      if (!cacheImgs.LOGO) { try { cacheImgs.LOGO = DriveApp.getFileById(c.org.logo_file_id).getBlob(); } catch (e) { cacheImgs.LOGO = null; } }
      if (cacheImgs.LOGO) imgs.LOGO = cacheImgs.LOGO;
    }
    String(r.signatory_ids || '').split(',').filter(Boolean).forEach(function (id, i) {
      if (!cacheImgs[id]) {
        var s = c.d.table('SIGNATURE_AUTHORITIES').get(id);
        var reg = s && s.signature_file_id && c.d.table('FILE_REGISTRY').get(s.signature_file_id);
        cacheImgs[id] = reg ? DriveApp.getFileById(reg.drive_file_id).getBlob() : null;
      }
      if (cacheImgs[id]) imgs['SIGNATURE_' + (i + 1)] = cacheImgs[id];
    });
    return imgs;
  }

  function folderFor(c, level) {
    var root = DriveApp.getFolderById(c.org.drive_folders.certificates);
    var child = function (parent, name) { var it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); };
    return child(child(root, c.exam.exam_code), level === 'DISTRICT' ? 'district' : 'organisation');
  }

  /** A SPECIMEN of the batch's first certificate (not stored, not valid), so the approver sees the result. */
  function preview(session, examId, batchId) {
    var c = ctxOf(session, examId);
    var rows = requireBatchScope(session, c, batchId);
    var r = rows[0];
    var t = c.d.table('CERTIFICATE_TEMPLATES').get(r.template_id);
    var scratch = CertificateTemplates.templatesFolder(c.org);
    var engine = CertificateTemplates.renderer(t.slides_template_file_id, scratch);
    try {
      var n = names(c);
      var pdf = engine.render(valuesFor(c, n, r, 'SPECIMEN – NOT VALID', Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd-MM-yyyy')),
        imagesFor(c, r, {}, CertificateTemplates.qrBlob('SPECIMEN - not a valid certificate')), 'specimen.pdf');
      return { mimeType: 'application/pdf', base64: Utilities.base64Encode(pdf.getBytes()) };
    } finally { engine.close(); }
  }

  /** Renders the next approved certificates of a batch. Call until `remaining` is 0. */
  function generate(session, examId, batchId) {
    var c = ctxOf(session, examId);
    var all = requireBatchScope(session, c, batchId);
    var todo = all.filter(function (r) { return r.issue_status === 'APPROVED' && !r.pdf_file_id && !r.render_error; });
    var batch = todo.slice(0, Config.get('CERT_RENDER_BATCH'));
    if (!batch.length) return { generated: 0, remaining: 0, errors: all.filter(function (r) { return r.render_error; }).length };
    var n = names(c);
    var issueDate = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd-MM-yyyy');
    var engines = {}, imgCache = {};
    var reg = c.d.table('CERTIFICATE_REGISTRY');
    var index = [];
    var scratch = CertificateTemplates.templatesFolder(c.org);
    var done = 0;
    try {
      batch.forEach(function (r) {
        try {
          if (!engines[r.template_id]) engines[r.template_id] = CertificateTemplates.renderer(c.d.table('CERTIFICATE_TEMPLATES').get(r.template_id).slides_template_file_id, scratch);
          var token = Utils.randomToken().substring(0, 32);   // 128 bits
          var url = Config.webAppUrl() + '?page=verify&t=' + token;
          var pdf = engines[r.template_id].render(valuesFor(c, n, r, r.certificate_no, issueDate), imagesFor(c, r, imgCache, CertificateTemplates.qrBlob(url)), r.certificate_no + '.pdf');
          var file = folderFor(c, r.level).createFile(pdf);
          var f = c.d.table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'CERTIFICATE', owner_module: 'CERTIFICATES', exam_id: examId,
            mime_type: 'application/pdf', size_bytes: pdf.getBytes().length, version: 1, access_class: 'CONFIDENTIAL' }, session.userId);
          var hash = Utils.sha256Hex(token);
          reg.update(r.certificate_id, { pdf_file_id: f.file_id, token_hash: hash, issue_status: 'ISSUED', issued_at: Utils.nowIso() }, session.userId);
          index.push({ token_hash: hash, certificate_id: r.certificate_id, certificate_no: r.certificate_no, org_id: session.orgId,
            student_name: (n.student[r.student_id] || {}).name || '', exam_title: Titles.effective(c.exam, c.org),
            level: Config.get('CERT_LEVEL_TEXT')[r.level] || r.level, award_category: AWARD_TEXT[r.award_category] || 'Participation',
            issuing_org_name: c.org.full_name, issue_status: 'VALID' });
          done++;
        } catch (e) {
          reg.update(r.certificate_id, { render_error: String(e && e.message || e).substring(0, 300) }, session.userId);
        }
      });
    } finally {
      Object.keys(engines).forEach(function (k) { engines[k].close(); });
      if (index.length) Db.platform().table('VERIFICATION_INDEX').insertMany(index, session.userId, { skipDuplicateCheck: true });
    }
    var after = reg.find({ batch_id: batchId });
    return { generated: done, remaining: after.filter(function (r) { return r.issue_status === 'APPROVED' && !r.pdf_file_id && !r.render_error; }).length,
      errors: after.filter(function (r) { return r.render_error; }).length };
  }

  /** Clears render errors of a batch so they are tried again (for example after fixing a design). */
  function retry(session, examId, batchId) {
    var c = ctxOf(session, examId);
    var rows = requireBatchScope(session, c, batchId);
    var reg = c.d.table('CERTIFICATE_REGISTRY');
    var n = 0;
    rows.forEach(function (r) { if (r.render_error && !r.pdf_file_id) { reg.update(r.certificate_id, { render_error: '' }, session.userId); n++; } });
    return { cleared: n };
  }

  // ------------------------------------------------------------------ lists and downloads
  function view(r, n, exams) {
    var s = n.student[r.student_id] || {};
    return { certificateId: r.certificate_id, certificateNo: r.certificate_no || '', examId: r.exam_id, examTitle: exams ? exams[r.exam_id] || '' : '',
      name: s.name || '', registrationNumber: s.registration_number || '', class: r.class, school: n.school[r.school_id] || r.school_id || '',
      district: n.district[r.district_id] || r.district_id || '', type: r.certificate_type, award: r.award_category, level: r.level,
      status: r.issue_status, issuedAt: r.issued_at || null, error: r.render_error || '', batchId: r.batch_id };
  }

  function list(session, examId, filter) {
    filter = filter || {};
    var c = ctxOf(session, examId);
    var n = names(c);
    var inScope = Authz.scopeFilter(session);
    var text = String(filter.text || '').toLowerCase();
    var rows = c.d.table('CERTIFICATE_REGISTRY').find(function (r) {
      if (r.exam_id !== examId || !inScope(r)) return false;
      if (filter.status && r.issue_status !== filter.status) return false;
      if (filter.schoolId && r.school_id !== filter.schoolId) return false;
      if (filter.batchId && r.batch_id !== filter.batchId) return false;
      var s = n.student[r.student_id] || {};
      return !text || String(s.name).toLowerCase().indexOf(text) !== -1 || String(s.registration_number).toLowerCase().indexOf(text) !== -1 ||
        String(r.certificate_no || '').toLowerCase().indexOf(text) !== -1;
    });
    return { total: rows.length, rows: rows.slice(0, 500).map(function (r) { return view(r, n); }), verifyUrl: Config.webAppUrl() + '?page=verify' };
  }

  function pdfOf(c, r) {
    if (r.issue_status !== 'ISSUED' || !r.pdf_file_id) throw new AppError('NOT_AVAILABLE', 'This certificate is not available for download');
    var f = c.d.table('FILE_REGISTRY').get(r.pdf_file_id);
    return DriveApp.getFileById(f.drive_file_id).getBlob();
  }

  /** One certificate PDF. Staff within their scope; a student only their own. */
  function download(session, certificateId) {
    var d = Db.forOrg(session.orgId);
    var r = d.table('CERTIFICATE_REGISTRY').get(certificateId);
    if (!r) throw new AppError('NOT_FOUND', 'Certificate not found');
    if (session.userType === 'STUDENT') { if (r.student_id !== session.userId) throw new AppError('SCOPE_DENIED', 'This is not your certificate'); }
    else Authz.requireRecord(session, r);
    var blob = pdfOf({ d: d }, r);
    return { fileName: r.certificate_no + '.pdf', mimeType: 'application/pdf', base64: Utilities.base64Encode(blob.getBytes()) };
  }

  /** A ZIP of up to CERT_ZIP_MAX issued certificates within the caller's scope. */
  function zip(session, examId, certificateIds) {
    var c = ctxOf(session, examId);
    var ids = (certificateIds || []).slice(0, Config.get('CERT_ZIP_MAX'));
    if (!ids.length) throw new AppError('VALIDATION_FAILED', 'Choose certificates');
    var reg = c.d.table('CERTIFICATE_REGISTRY');
    var blobs = ids.map(function (id) {
      var r = reg.get(id);
      if (!r || r.exam_id !== examId) throw new AppError('NOT_FOUND', 'Certificate not found');
      Authz.requireRecord(session, r);
      var b = pdfOf(c, r);
      b.setName(r.certificate_no + '.pdf');
      return b;
    });
    var z = Utilities.zip(blobs, c.exam.exam_code + '-certificates.zip');
    return { fileName: z.getName(), mimeType: 'application/zip', base64: Utilities.base64Encode(z.getBytes()), count: blobs.length };
  }

  /** The student's own issued certificates, across examinations. */
  function mine(session) {
    var d = Db.forOrg(session.orgId);
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var exams = {};
    d.table('EXAMINATIONS').find().forEach(function (e) { exams[e.exam_id] = Titles.effective(e, org); });
    var n = { student: {}, school: {}, district: {} };
    return d.table('CERTIFICATE_REGISTRY').find({ student_id: session.userId, issue_status: 'ISSUED' }).map(function (r) { return view(r, n, exams); });
  }

  return { prepare: prepare, batches: batches, decide: decide, preview: preview, generate: generate, retry: retry, list: list, download: download,
    zip: zip, mine: mine, AWARD_TEXT: AWARD_TEXT };
})();

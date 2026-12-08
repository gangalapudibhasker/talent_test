/**
 * Frozen paper packages.
 *
 * When a sitting is prepared, each class's paper is copied into one JSON package: question order, marks,
 * options, text and images, but never the answer key. Students receive this package, so later edits to the
 * question bank cannot change a paper that students are writing or have written.
 *
 * The package is kept as a confidential Drive file in the examination's folder and, for speed, in
 * CacheService (split into pieces). If the cache has lost it, it is read again from Drive.
 */
var ExamPackages = (function () {
  function pkgKey(spId) { return 'pkg:' + spId; }
  function metaKey(spId) { return 'pkm:' + spId; }

  function compact(pkg) {
    return pkg.questions.map(function (q) {
      return { no: q.no, qid: q.questionId, type: q.type, oc: q.optionsCount, m: q.marks, n: q.negative };
    });
  }

  function cachePackage(spId, json, pkg) {
    var ttl = Config.get('EXAM_CACHE_SECONDS');
    CacheChunks.put(pkgKey(spId), json, ttl);
    CacheService.getScriptCache().put(metaKey(spId), JSON.stringify(compact(pkg || JSON.parse(json))), ttl);
  }

  /** Builds and stores the package for one STAGE_PAPERS row. Returns the updated row plus questionIds. */
  function freeze(session, stage, sp) {
    var d = Db.forOrg(session.orgId);
    var paper = d.table('QUESTION_PAPERS').get(sp.paper_id);
    var rows = d.table('PAPER_QUESTIONS').find({ paper_id: sp.paper_id, status: 'ACTIVE' }).sort(function (a, b) { return a.question_no - b.question_no; });
    if (!rows.length) throw new AppError('PAPER_NOT_READY', 'The paper for class ' + sp.class + ' has no questions');
    var bank = {}, options = {}, files = {};
    d.table('QUESTION_BANK').find().forEach(function (q) { bank[q.question_id] = q; });
    d.table('QUESTION_OPTIONS').find({ status: 'ACTIVE' }).forEach(function (o) { (options[o.question_id] = options[o.question_id] || []).push(o); });
    d.table('FILE_REGISTRY').find().forEach(function (f) { files[f.file_id] = f; });

    var questions = rows.map(function (r, i) {
      var q = bank[r.question_id];
      if (!q) throw new AppError('PAPER_NOT_READY', 'Question ' + r.question_no + ' is missing from the bank');
      var image = null;
      if (q.image_file_id && files[q.image_file_id]) {
        var blob = DriveApp.getFileById(files[q.image_file_id].drive_file_id).getBlob();
        image = { mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
      }
      var opts = (options[q.question_id] || []).sort(function (a, b) { return a.option_label < b.option_label ? -1 : 1; })
        .map(function (o) { return { label: o.option_label, html: o.option_html }; });
      return {
        no: i + 1, paperNo: r.question_no, questionId: q.question_id, type: q.question_type, section: r.section || '',
        marks: Number(r.marks !== null && r.marks !== '' ? r.marks : q.marks) || 0, negative: Number(q.negative_marks) || 0,
        optionsCount: q.question_type === 'IMAGE_MCQ' ? Number(q.options_count) || 4 : opts.length,
        stemHtml: q.stem_html || '', options: q.question_type === 'IMAGE_MCQ' ? [] : opts, image: image
      };
    });
    var pkg = { v: 1, stagePaperId: sp.stage_paper_id, paperId: paper.paper_id, class: sp.class, title: paper.title,
      instructionsHtml: paper.instructions_html || '', questions: questions };
    var json = JSON.stringify(pkg);

    var exam = d.table('EXAMINATIONS').get(stage.exam_id);
    var file = DriveApp.getFolderById(exam.drive_folder_id)
      .createFile(Utilities.newBlob(json, 'application/json', 'paper-package-' + stage.stage_id + '-class-' + sp.class + '.json'));
    var checksum = Utils.sha256Hex(json);
    var reg = d.table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'PAPER_PACKAGE', owner_module: 'EXAM_PACKAGES',
      exam_id: stage.exam_id, mime_type: 'application/json', size_bytes: json.length, checksum: checksum, version: 1,
      access_class: 'CONFIDENTIAL' }, session.userId);

    // The question map in the Exam file is what scoring and analysis use later.
    d.exam(stage.exam_id).table('EXAM_QUESTION_MAPPING').insertMany(questions.map(function (q) {
      return { exam_id: stage.exam_id, stage_id: stage.stage_id, paper_id: paper.paper_id, question_id: q.questionId, question_no: q.no,
        section: q.section, marks_override: q.marks, shuffle_group: sp.class };
    }), session.userId);

    var updated = d.table('STAGE_PAPERS').update(sp.stage_paper_id, { package_file_id: reg.file_id, package_checksum: checksum,
      frozen_at: Utils.nowIso(), question_count: questions.length }, session.userId);
    cachePackage(sp.stage_paper_id, json, pkg);
    updated.questionIds = questions.map(function (q) { return q.questionId; });
    return updated;
  }

  function loadFromDrive(orgId, spId) {
    var d = Db.forOrg(orgId);
    var sp = d.table('STAGE_PAPERS').get(spId);
    if (!sp || !sp.package_file_id) throw new AppError('NOT_PREPARED', 'This sitting has not been prepared yet');
    var reg = d.table('FILE_REGISTRY').get(sp.package_file_id);
    var json = DriveApp.getFileById(reg.drive_file_id).getBlob().getDataAsString('UTF-8');
    if (Utils.sha256Hex(json) !== sp.package_checksum) throw new AppError('PACKAGE_DAMAGED', 'The stored paper does not match its checksum. Tell the administrator.');
    cachePackage(spId, json);
    return json;
  }

  /** The package as JSON text, ready to send to the student's browser. */
  function json(orgId, spId) {
    return CacheChunks.get(pkgKey(spId)) || loadFromDrive(orgId, spId);
  }

  /** Compact question list [{no, qid, type, oc, m, n}] used to check and score answers. */
  function meta(orgId, spId) {
    var raw = CacheService.getScriptCache().get(metaKey(spId));
    if (raw) return JSON.parse(raw);
    return compact(JSON.parse(json(orgId, spId)));
  }

  /** Puts every package of a sitting into the cache (done when entry is switched on). */
  function warm(orgId, stageId) {
    Db.forOrg(orgId).table('STAGE_PAPERS').find({ stage_id: stageId, status: 'ACTIVE' }).forEach(function (sp) {
      if (sp.package_file_id && !CacheChunks.get(pkgKey(sp.stage_paper_id))) loadFromDrive(orgId, sp.stage_paper_id);
    });
  }

  return { freeze: freeze, json: json, meta: meta, warm: warm };
})();

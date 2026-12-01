/**
 * Question bank and answer keys (one bank per organisation).
 *
 * Question types:
 *   MCQ_SINGLE   one correct option        MCQ_MULTI  several correct options
 *   NUMERIC      typed number with tolerance
 *   IMAGE_MCQ    question shown as an image (for example cut from the organisation's PDF), answered with option buttons
 *
 * Every question needs an expected time in seconds (architecture: "Mock tests and time analysis").
 * Answer keys live in ANSWER_KEYS, never travel with questions, and must be confirmed by a second person:
 * the person who confirms cannot be the person who last set the key, and any change to the key clears
 * the confirmation (architecture: "key checked twice").
 */
var Questions = (function () {
  var TYPES = ['MCQ_SINGLE', 'MCQ_MULTI', 'NUMERIC', 'IMAGE_MCQ'];
  var LABELS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var DIFFICULTY = ['EASY', 'MEDIUM', 'HARD', ''];
  var IMAGE_TYPES = { 'image/png': [0x89, 0x50, 0x4E, 0x47], 'image/jpeg': [0xFF, 0xD8, 0xFF] };
  var IMAGE_MAX_BYTES = 2 * 1024 * 1024;

  function isOptionType(t) { return t === 'MCQ_SINGLE' || t === 'MCQ_MULTI' || t === 'IMAGE_MCQ'; }

  function num(v, field, min, max, required) {
    if (v === undefined || v === null || v === '') {
      if (required) throw new AppError('VALIDATION_FAILED', field + ' is required');
      return null;
    }
    var n = Number(v);
    if (isNaN(n) || n < min || n > max) throw new AppError('VALIDATION_FAILED', field + ' must be between ' + min + ' and ' + max);
    return n;
  }

  // ------------------------------------------------------------ images
  function checkImage(upload) {
    if (!upload || typeof upload.base64 !== 'string' || !IMAGE_TYPES[upload.mimeType]) throw new AppError('VALIDATION_FAILED', 'Image must be PNG or JPG');
    var bytes = Utilities.base64Decode(upload.base64);
    if (bytes.length > IMAGE_MAX_BYTES) throw new AppError('VALIDATION_FAILED', 'Image must be smaller than 2 MB');
    var magic = IMAGE_TYPES[upload.mimeType];
    for (var i = 0; i < magic.length; i++) {
      if (((bytes[i] + 256) % 256) !== magic[i]) throw new AppError('VALIDATION_FAILED', 'The file is not a valid ' + upload.mimeType + ' image');
    }
    return bytes;
  }

  /** Stores an image in the organisation's question-media folder and registers it as confidential. */
  function storeImage(session, upload, purpose) {
    var bytes = checkImage(upload);
    var db = Db.forOrg(session.orgId);
    var folder = DriveApp.getFolderById(db.org.drive_folders['question-media']);
    var file = folder.createFile(Utilities.newBlob(bytes, upload.mimeType, (purpose || 'question') + '-' + Utils.newId('IMG')));
    var reg = db.table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: purpose || 'QUESTION_IMAGE', owner_module: 'QUESTION_BANK',
      mime_type: upload.mimeType, size_bytes: bytes.length, checksum: Utils.sha256Hex(upload.base64), version: 1, access_class: 'CONFIDENTIAL' }, session.userId);
    return reg.file_id;
  }

  /** Returns an image for authorised staff. The exam engine serves question images to students separately (Phase 6). */
  function image(session, fileId) {
    var db = Db.forOrg(session.orgId);
    var reg = db.table('FILE_REGISTRY').get(fileId);
    if (!reg || reg.owner_module !== 'QUESTION_BANK') throw new AppError('NOT_FOUND', 'Image not found');
    var blob = DriveApp.getFileById(reg.drive_file_id).getBlob();
    return { mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
  }

  // ------------------------------------------------------------ questions
  function cleanQuestion(input) {
    var type = String(input.question_type || '').toUpperCase();
    if (TYPES.indexOf(type) === -1) throw new AppError('VALIDATION_FAILED', 'Question type must be one of ' + TYPES.join(', '));
    var difficulty = String(input.difficulty || '').toUpperCase();
    if (DIFFICULTY.indexOf(difficulty) === -1) throw new AppError('VALIDATION_FAILED', 'Difficulty must be EASY, MEDIUM or HARD');
    var stem = Sanitize.html(input.stem_html, 20000);
    if (type !== 'IMAGE_MCQ' && !stem.replace(/<[^>]*>/g, '').trim()) throw new AppError('VALIDATION_FAILED', 'Question text is required');
    var q = {
      question_type: type, subject: Sanitize.text(input.subject, 80), class: Sanitize.text(input.class, 10), chapter: Sanitize.text(input.chapter, 120),
      topic: Sanitize.text(input.topic, 120), difficulty: difficulty, stem_html: stem, language: Sanitize.text(input.language || 'en', 10),
      marks: num(input.marks, 'Marks', 0, 100, true), negative_marks: num(input.negative_marks || 0, 'Negative marks', 0, 100, false),
      expected_time_sec: num(input.expected_time_sec, 'Expected time (seconds)', 5, 3600, true),
      answer_format: type === 'NUMERIC' ? 'NUMERIC' : 'OPTION'
    };
    var options = [];
    if (isOptionType(type)) {
      var count = type === 'IMAGE_MCQ' ? num(input.options_count || 4, 'Number of options', 2, 6, true) : (input.options || []).length;
      if (count < 2 || count > 6) throw new AppError('VALIDATION_FAILED', 'A question needs 2 to 6 options');
      q.options_count = count;
      for (var i = 0; i < count; i++) {
        var o = type === 'IMAGE_MCQ' ? {} : input.options[i];
        var optHtml = type === 'IMAGE_MCQ' ? '' : Sanitize.html(o && o.option_html, 4000);
        if (type !== 'IMAGE_MCQ' && !optHtml.replace(/<[^>]*>/g, '').trim()) throw new AppError('VALIDATION_FAILED', 'Option ' + LABELS[i] + ' is empty');
        options.push({ option_label: LABELS[i], option_html: optHtml });
      }
    } else {
      q.options_count = 0;
    }
    return { question: q, options: options };
  }

  function create(session, input, extra) {
    var db = Db.forOrg(session.orgId);
    var c = cleanQuestion(input);
    var row = Object.assign({}, c.question, extra || {});
    if (input.image) row.image_file_id = storeImage(session, input.image, 'QUESTION_IMAGE');
    if (row.question_type === 'IMAGE_MCQ' && !row.image_file_id) throw new AppError('VALIDATION_FAILED', 'An image question needs its image');
    row.version = 1;
    var q = db.table('QUESTION_BANK').insert(row, session.userId);
    if (c.options.length) {
      db.table('QUESTION_OPTIONS').insertMany(c.options.map(function (o) { return Object.assign({ question_id: q.question_id }, o); }), session.userId);
    }
    if (input.key) setKey(session, q.question_id, input.key);
    return get(session, q.question_id);
  }

  function update(session, questionId, input, rowVersion) {
    var db = Db.forOrg(session.orgId);
    var current = db.table('QUESTION_BANK').get(questionId);
    if (!current || current.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Question not found');
    var merged = Object.assign({ options_count: current.options_count, question_type: current.question_type }, input);
    if (current.question_type === 'IMAGE_MCQ') merged.question_type = 'IMAGE_MCQ';
    if (isOptionType(merged.question_type) && merged.question_type !== 'IMAGE_MCQ' && !input.options) {
      merged.options = db.table('QUESTION_OPTIONS').find({ question_id: questionId, status: 'ACTIVE' });
    }
    if (merged.stem_html === undefined) merged.stem_html = current.stem_html;
    ['subject', 'class', 'chapter', 'topic', 'difficulty', 'language', 'marks', 'negative_marks', 'expected_time_sec'].forEach(function (f) {
      if (merged[f] === undefined) merged[f] = current[f];
    });
    var c = cleanQuestion(merged);
    var patch = Object.assign({}, c.question, { version: (Number(current.version) || 1) + 1 });
    if (input.image) patch.image_file_id = storeImage(session, input.image, 'QUESTION_IMAGE');
    db.table('QUESTION_BANK').update(questionId, patch, session.userId, rowVersion);
    var oldOptions = db.table('QUESTION_OPTIONS').find({ question_id: questionId, status: 'ACTIVE' });
    var changed = oldOptions.length !== c.options.length || oldOptions.some(function (o, i) { return o.option_html !== c.options[i].option_html; });
    if (changed) {
      oldOptions.forEach(function (o) { db.table('QUESTION_OPTIONS').update(o.option_id, { status: 'INACTIVE' }, session.userId); });
      if (c.options.length) db.table('QUESTION_OPTIONS').insertMany(c.options.map(function (o) { return Object.assign({ question_id: questionId }, o); }), session.userId);
      clearConfirmation(db, session, questionId);
    }
    return get(session, questionId);
  }

  function archive(session, questionId) {
    var db = Db.forOrg(session.orgId);
    if (!db.table('QUESTION_BANK').get(questionId)) throw new AppError('NOT_FOUND', 'Question not found');
    db.table('QUESTION_BANK').update(questionId, { status: 'INACTIVE' }, session.userId);
    return { archived: true };
  }

  /** Question without its key (keys are fetched separately by those allowed). */
  function get(session, questionId) {
    var db = Db.forOrg(session.orgId);
    var q = db.table('QUESTION_BANK').get(questionId);
    if (!q) throw new AppError('NOT_FOUND', 'Question not found');
    var key = db.table('ANSWER_KEYS').get(questionId);
    return {
      questionId: q.question_id, type: q.question_type, subject: q.subject, class: q.class, chapter: q.chapter, topic: q.topic,
      difficulty: q.difficulty, stemHtml: q.stem_html, imageFileId: q.image_file_id || null, language: q.language, marks: q.marks,
      negativeMarks: q.negative_marks, expectedTimeSec: q.expected_time_sec, optionsCount: q.options_count, status: q.status,
      version: q.version, rowVersion: q.row_version, sourcePaperId: q.source_paper_id || null, sourcePage: q.source_page,
      options: db.table('QUESTION_OPTIONS').find({ question_id: questionId, status: 'ACTIVE' })
        .map(function (o) { return { label: o.option_label, html: o.option_html }; }),
      keyState: !key || !key.key_set_at ? 'MISSING' : key.confirmed_by ? 'CONFIRMED' : 'WAITING_CONFIRMATION'
    };
  }

  function search(session, filter) {
    filter = filter || {};
    var db = Db.forOrg(session.orgId);
    var text = String(filter.text || '').toLowerCase();
    var keys = {};
    db.table('ANSWER_KEYS').find().forEach(function (k) { keys[k.question_id] = k; });
    var rows = db.table('QUESTION_BANK').find(function (q) {
      if (q.status !== 'ACTIVE') return false;
      if (filter.subject && q.subject !== filter.subject) return false;
      if (filter.class && q.class !== String(filter.class)) return false;
      if (filter.type && q.question_type !== filter.type) return false;
      if (filter.paperId && q.source_paper_id !== filter.paperId) return false;
      if (filter.keyState) {
        var k = keys[q.question_id];
        var state = !k || !k.key_set_at ? 'MISSING' : k.confirmed_by ? 'CONFIRMED' : 'WAITING_CONFIRMATION';
        if (state !== filter.keyState) return false;
      }
      if (text && (q.stem_html + ' ' + q.topic + ' ' + q.chapter).toLowerCase().indexOf(text) === -1) return false;
      return true;
    });
    var total = rows.length;
    var limit = Math.min(Number(filter.limit) || 50, 200), offset = Math.max(Number(filter.offset) || 0, 0);
    return {
      total: total, offset: offset, limit: limit,
      questions: rows.slice(offset, offset + limit).map(function (q) {
        var k = keys[q.question_id];
        return { questionId: q.question_id, type: q.question_type, subject: q.subject, class: q.class, topic: q.topic, marks: q.marks,
          expectedTimeSec: q.expected_time_sec, preview: String(q.stem_html || '').replace(/<[^>]*>/g, ' ').substring(0, 140),
          hasImage: !!q.image_file_id, keyState: !k || !k.key_set_at ? 'MISSING' : k.confirmed_by ? 'CONFIRMED' : 'WAITING_CONFIRMATION' };
      })
    };
  }

  // ------------------------------------------------------------ answer keys
  function clearConfirmation(db, session, questionId) {
    var k = db.table('ANSWER_KEYS').get(questionId);
    if (k && k.confirmed_by) db.table('ANSWER_KEYS').update(questionId, { confirmed_by: '', confirmed_at: '' }, session.userId);
  }

  function setKey(session, questionId, key) {
    var db = Db.forOrg(session.orgId);
    var q = db.table('QUESTION_BANK').get(questionId);
    if (!q || q.status !== 'ACTIVE') throw new AppError('NOT_FOUND', 'Question not found');
    var row = { explanation_html: Sanitize.html(key.explanation_html, 20000), key_set_by: session.userId, key_set_at: Utils.nowIso(),
      confirmed_by: '', confirmed_at: '' };
    if (q.question_type === 'NUMERIC') {
      row.numeric_answer = num(key.numeric_answer, 'Correct answer', -1e9, 1e9, true);
      row.tolerance = num(key.tolerance || 0, 'Tolerance', 0, 1e6, false) || 0;
      row.correct_option_labels = '';
    } else {
      var labels = (Array.isArray(key.correct_option_labels) ? key.correct_option_labels : String(key.correct_option_labels || '').split(/[\s,]+/))
        .map(function (l) { return String(l).trim().toUpperCase(); }).filter(Boolean);
      var allowed = LABELS.slice(0, q.options_count);
      if (!labels.length) throw new AppError('VALIDATION_FAILED', 'Choose the correct option');
      labels.forEach(function (l) { if (allowed.indexOf(l) === -1) throw new AppError('VALIDATION_FAILED', 'Option ' + l + ' does not exist'); });
      if (q.question_type !== 'MCQ_MULTI' && labels.length !== 1) throw new AppError('VALIDATION_FAILED', 'This question has exactly one correct option');
      row.correct_option_labels = labels.sort().join(',');
    }
    if (key.explanation_image) row.explanation_image_file_id = storeImage(session, key.explanation_image, 'EXPLANATION_IMAGE');
    var t = db.table('ANSWER_KEYS');
    if (t.get(questionId)) t.update(questionId, row, session.userId);
    else t.insert(Object.assign({ question_id: questionId }, row), session.userId);
    return { keyState: 'WAITING_CONFIRMATION' };
  }

  function getKey(session, questionId) {
    var k = Db.forOrg(session.orgId).table('ANSWER_KEYS').get(questionId);
    if (!k || !k.key_set_at) return { keyState: 'MISSING' };
    return { keyState: k.confirmed_by ? 'CONFIRMED' : 'WAITING_CONFIRMATION', correctOptionLabels: k.correct_option_labels ? k.correct_option_labels.split(',') : [],
      numericAnswer: k.numeric_answer, tolerance: k.tolerance, explanationHtml: k.explanation_html,
      explanationImageFileId: k.explanation_image_file_id || null, setBy: k.key_set_by, setAt: k.key_set_at, confirmedBy: k.confirmed_by, confirmedAt: k.confirmed_at };
  }

  /** Second-person confirmation. */
  function confirmKey(session, questionId) {
    var db = Db.forOrg(session.orgId);
    var k = db.table('ANSWER_KEYS').get(questionId);
    if (!k || !k.key_set_at) throw new AppError('INVALID_STATE', 'This question has no answer key yet');
    if (k.confirmed_by) return { keyState: 'CONFIRMED' };
    if (k.key_set_by === session.userId) throw new AppError('SECOND_PERSON_REQUIRED', 'The answer key must be confirmed by a different person from the one who set it');
    db.table('ANSWER_KEYS').update(questionId, { confirmed_by: session.userId, confirmed_at: Utils.nowIso() }, session.userId);
    return { keyState: 'CONFIRMED' };
  }

  return {
    TYPES: TYPES, LABELS: LABELS, create: create, update: update, archive: archive, get: get, search: search,
    setKey: setKey, getKey: getKey, confirmKey: confirmKey, storeImage: storeImage, image: image, checkImage: checkImage
  };
})();

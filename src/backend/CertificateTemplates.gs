/**
 * Certificate designs (Google Slides, decision D6) and the rendering engine.
 *
 * A design is one Google Slides file, A4 landscape, in the organisation's certificates/templates folder.
 * The platform can create a ready-made design; the administrator can then change colours, fonts, borders and
 * wording in Slides. It must keep:
 *   - text placeholders such as {{StudentName}} (the full list is PLACEHOLDERS below), and
 *   - image boxes: shapes whose alt-text title is LOGO, QR, SIGNATURE_1, SIGNATURE_2, SIGNATURE_3.
 * Image boxes are replaced by the image, cropped to the box; a box with no image (for example a third signature
 * when only two signatories are authorised) is removed.
 *
 * Rendering reuses one working presentation per run: for every certificate a copy of the design slide is
 * appended, filled and exported as PDF, so a batch creates one presentation, not one per certificate.
 */
var CertificateTemplates = (function () {
  var TYPES = ['PARTICIPANT', 'AWARD'];
  var PLACEHOLDERS = ['OrganizationName', 'CertificateTitle', 'StudentName', 'Class', 'SchoolName', 'MandalName', 'DistrictName', 'Place',
    'ExaminationName', 'ExaminationNameTe', 'ExaminationLevel', 'AwardText', 'CertificateNo', 'IssueDate',
    'Signatory1Name', 'Signatory1Designation', 'Signatory2Name', 'Signatory2Designation', 'Signatory3Name', 'Signatory3Designation'];
  var IMAGE_BOXES = ['LOGO', 'QR', 'SIGNATURE_1', 'SIGNATURE_2', 'SIGNATURE_3'];
  var A4 = { w: 841.89, h: 595.28 };   // points, landscape

  function db(session) { return Db.forOrg(session.orgId); }
  function requireOrgAdmin(session) {
    if (!(session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; })) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator manages certificate designs');
  }

  function templatesFolder(org) {
    var parent = DriveApp.getFolderById(org.drive_folders.certificates);
    var it = parent.getFoldersByName('templates');
    return it.hasNext() ? it.next() : parent.createFolder('templates');
  }

  function view(t) {
    return { templateId: t.template_id, name: t.name, type: t.certificate_type, level: t.level || '', fileId: t.slides_template_file_id, version: t.version,
      editUrl: 'https://docs.google.com/presentation/d/' + t.slides_template_file_id + '/edit' };
  }

  // ------------------------------------------------------------------ the ready-made design
  function text(slide, value, left, top, width, height, size, bold, colour) {
    var box = slide.insertTextBox(value, left, top, width, height);
    var range = box.getText();
    range.getTextStyle().setFontSize(size).setBold(!!bold).setForegroundColor(colour || '#1f2937');
    range.getParagraphStyle().setParagraphAlignment(SlidesApp.ParagraphAlignment.CENTER);
    return box;
  }

  function imageBox(slide, title, left, top, width, height) {
    var s = slide.insertShape(SlidesApp.ShapeType.RECTANGLE, left, top, width, height);
    s.setTitle(title);
    s.getFill().setTransparent();
    return s;
  }

  function buildDefault(presentationId, type, colour) {
    var pres = SlidesApp.openById(presentationId);
    var slide = pres.getSlides()[0];
    slide.getPageElements().forEach(function (e) { e.remove(); });
    var c = colour || '#1a4f8b';
    var frame = slide.insertShape(SlidesApp.ShapeType.RECTANGLE, 18, 18, A4.w - 36, A4.h - 36);
    frame.getFill().setTransparent();
    frame.getBorder().setWeight(4).getLineFill().setSolidFill(c);
    imageBox(slide, 'LOGO', A4.w / 2 - 40, 34, 80, 80);
    text(slide, '{{OrganizationName}}', 60, 118, A4.w - 120, 30, 20, true, c);
    text(slide, type === 'AWARD' ? 'CERTIFICATE OF {{CertificateTitle}}' : 'CERTIFICATE OF PARTICIPATION', 60, 156, A4.w - 120, 36, 28, true, c);
    text(slide, 'This is to certify that', 60, 204, A4.w - 120, 22, 14);
    text(slide, '{{StudentName}}', 60, 230, A4.w - 120, 36, 26, true);
    text(slide, 'Class {{Class}}, {{Place}}', 60, 272, A4.w - 120, 22, 13);
    text(slide, type === 'AWARD' ? 'has won the {{AwardText}} in the {{ExaminationName}} ({{ExaminationLevel}}).' :
      'has participated in the {{ExaminationName}} ({{ExaminationLevel}}).', 60, 302, A4.w - 120, 40, 15);
    text(slide, '{{ExaminationNameTe}}', 60, 344, A4.w - 120, 22, 13);
    [0, 1, 2].forEach(function (i) {
      var left = 90 + i * 200;
      imageBox(slide, 'SIGNATURE_' + (i + 1), left + 20, 420, 140, 50);
      text(slide, '{{Signatory' + (i + 1) + 'Name}}\n{{Signatory' + (i + 1) + 'Designation}}', left, 472, 180, 40, 11);
    });
    imageBox(slide, 'QR', A4.w - 150, 410, 90, 90);
    text(slide, 'No. {{CertificateNo}}', A4.w - 230, 504, 190, 18, 10);
    text(slide, 'Date: {{IssueDate}}', 50, 530, 200, 18, 10);
    text(slide, 'Scan the QR code to verify this certificate', A4.w - 330, 524, 290, 18, 9, false, '#6b7280');
    pres.saveAndClose();
  }

  /** Creates the ready-made design for a certificate type (participation or award). */
  function createDefault(session, type) {
    requireOrgAdmin(session);
    type = String(type || '').toUpperCase();
    if (TYPES.indexOf(type) === -1) throw new AppError('VALIDATION_FAILED', 'Choose participation or award');
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var created = Slides.Presentations.create({ title: org.org_code + ' ' + (type === 'AWARD' ? 'award' : 'participation') + ' certificate',
      pageSize: { width: { magnitude: A4.w, unit: 'PT' }, height: { magnitude: A4.h, unit: 'PT' } } });
    var id = created.presentationId;
    DriveApp.getFileById(id).moveTo(templatesFolder(org));
    buildDefault(id, type, org.primary_colour);
    var row = db(session).table('CERTIFICATE_TEMPLATES').insert({ name: type === 'AWARD' ? 'Award certificate' : 'Participation certificate',
      certificate_type: type, slides_template_file_id: id, version: 1, field_map: { placeholders: PLACEHOLDERS, images: IMAGE_BOXES } }, session.userId);
    return view(row);
  }

  /** Registers a design made in Slides by the administrator (a link or file ID), after checking its placeholders. */
  function register(session, input) {
    requireOrgAdmin(session);
    input = input || {};
    var type = String(input.type || '').toUpperCase();
    if (TYPES.indexOf(type) === -1) throw new AppError('VALIDATION_FAILED', 'Choose participation or award');
    var link = String(input.link || '').trim();
    var m = /\/d\/([-\w]+)/.exec(link) || /^([-\w]{6,})$/.exec(link);
    if (!m) throw new AppError('VALIDATION_FAILED', 'Paste the link of the Google Slides file');
    m[0] = m[1];
    var check = inspect(m[0]);
    if (check.missing.length) throw new AppError('VALIDATION_FAILED', 'The design must contain ' + check.missing.join(', '));
    var row = db(session).table('CERTIFICATE_TEMPLATES').insert({ name: Sanitize.text(input.name, 80) || 'Certificate', certificate_type: type,
      slides_template_file_id: m[0], version: 1, field_map: { placeholders: check.placeholders, images: check.images } }, session.userId);
    return view(row);
  }

  /** What a design contains: placeholders and image boxes; reports what is essential but missing. */
  function inspect(fileId) {
    var pres;
    try { pres = SlidesApp.openById(fileId); } catch (e) { throw new AppError('NOT_FOUND', 'The platform cannot open that Slides file. Keep it in your own Drive.'); }
    var slide = pres.getSlides()[0];
    if (!slide) throw new AppError('VALIDATION_FAILED', 'The design has no slide');
    var all = '';
    var images = [];
    slide.getShapes().forEach(function (s) {
      var t = s.getTitle && s.getTitle();
      if (t && IMAGE_BOXES.indexOf(t) !== -1) images.push(t);
      try { all += s.getText().asString() + '\n'; } catch (e) { /* not a text shape */ }
    });
    var placeholders = PLACEHOLDERS.filter(function (p) { return all.indexOf('{{' + p + '}}') !== -1; });
    var missing = ['StudentName', 'CertificateNo'].filter(function (p) { return placeholders.indexOf(p) === -1; }).map(function (p) { return '{{' + p + '}}'; });
    if (images.indexOf('QR') === -1) missing.push('a QR image box');
    return { placeholders: placeholders, images: images, missing: missing };
  }

  /** Marks that the design was edited in Slides; new certificates record the new version. */
  function bump(session, templateId) {
    requireOrgAdmin(session);
    var t = db(session).table('CERTIFICATE_TEMPLATES').get(templateId);
    if (!t) throw new AppError('NOT_FOUND', 'Design not found');
    var check = inspect(t.slides_template_file_id);
    if (check.missing.length) throw new AppError('VALIDATION_FAILED', 'The design must contain ' + check.missing.join(', '));
    return view(db(session).table('CERTIFICATE_TEMPLATES').update(templateId, { version: (Number(t.version) || 1) + 1,
      field_map: { placeholders: check.placeholders, images: check.images } }, session.userId));
  }

  function list(session) {
    return db(session).table('CERTIFICATE_TEMPLATES').find({ status: 'ACTIVE' }).map(view);
  }

  function retire(session, templateId) {
    requireOrgAdmin(session);
    db(session).table('CERTIFICATE_TEMPLATES').update(templateId, { status: 'INACTIVE' }, session.userId);
    return list(session);
  }

  // ------------------------------------------------------------------ rendering
  /** A rendering run: one working presentation, many certificates. Call close() at the end. */
  function renderer(templateFileId, scratchFolder) {
    var source = SlidesApp.openById(templateFileId).getSlides()[0];
    var copy = DriveApp.getFileById(templateFileId).makeCopy('render-' + Utilities.getUuid(), scratchFolder);
    var workingId = copy.getId();
    return {
      /** values: {Placeholder: text}; images: {LOGO: blob, QR: blob, SIGNATURE_1: blob, ...}. Returns a PDF blob. */
      render: function (values, images, fileName) {
        var pres = SlidesApp.openById(workingId);
        var slide = pres.appendSlide(source);
        pres.getSlides().forEach(function (s) { if (s.getObjectId() !== slide.getObjectId()) s.remove(); });
        PLACEHOLDERS.forEach(function (p) { slide.replaceAllText('{{' + p + '}}', values[p] === undefined || values[p] === null ? '' : String(values[p])); });
        slide.getShapes().forEach(function (s) {
          var t = s.getTitle && s.getTitle();
          if (!t || IMAGE_BOXES.indexOf(t) === -1) return;
          if (images[t]) s.replaceWithImage(images[t], true); else s.remove();
        });
        pres.saveAndClose();
        var pdf = DriveApp.getFileById(workingId).getAs('application/pdf');
        pdf.setName(fileName);
        return pdf;
      },
      close: function () { DriveApp.getFileById(workingId).setTrashed(true); }
    };
  }

  /** QR code image (GIF) for a text, made in Apps Script without any outside service. */
  function qrBlob(textValue) {
    var q = qrcode(0, 'M');
    q.addData(textValue);
    q.make();
    var url = q.createDataURL(6, 2);
    return Utilities.newBlob(Utilities.base64Decode(url.split(',')[1]), 'image/gif', 'qr.gif');
  }

  return { createDefault: createDefault, register: register, inspect: inspect, bump: bump, list: list, retire: retire, renderer: renderer, qrBlob: qrBlob,
    TYPES: TYPES, PLACEHOLDERS: PLACEHOLDERS, IMAGE_BOXES: IMAGE_BOXES, templatesFolder: templatesFolder };
})();

/**
 * Signatories. Only the organisation administrator adds, changes or deauthorises one. A certificate stores the
 * signatories it was rendered with, so a later change of office-bearer never alters an issued certificate.
 */
var Signatures = (function () {
  var LEVELS = ['ORG', 'DISTRICT'];
  function db(session) { return Db.forOrg(session.orgId); }
  function requireOrgAdmin(session) {
    if (!(session.roles || []).some(function (r) { return r.role_code === 'ORG_ADMIN'; })) throw new AppError('SCOPE_DENIED', 'Only the organisation administrator manages signatories');
  }

  function view(s) {
    return { signatoryId: s.signatory_id, name: s.name, designation: s.designation || '', organisation: s.organisation || '', levels: String(s.applicable_levels || '').split(',').filter(Boolean),
      order: s.display_order || 1, authorised: !!s.authorised, validFrom: s.valid_from || null, validTo: s.valid_to || null, hasImage: !!s.signature_file_id };
  }

  function upsert(session, input) {
    requireOrgAdmin(session);
    input = input || {};
    var name = Sanitize.text(input.name, 100);
    if (name.length < 2) throw new AppError('VALIDATION_FAILED', 'Signatory name is required');
    var levels = (input.levels || []).map(function (l) { return String(l).toUpperCase(); });
    if (!levels.length || levels.some(function (l) { return LEVELS.indexOf(l) === -1; })) throw new AppError('VALIDATION_FAILED', 'Choose the levels this person signs');
    var order = Number(input.order) || 1;
    if (!(order >= 1 && order <= 9)) throw new AppError('VALIDATION_FAILED', 'Order must be 1 to 9');
    var data = { name: name, designation: Sanitize.text(input.designation, 100), organisation: Sanitize.text(input.organisation, 150), applicable_levels: levels.join(','),
      display_order: order, authorised: input.authorised !== false, valid_from: input.validFrom ? new Date(input.validFrom).toISOString() : '',
      valid_to: input.validTo ? new Date(input.validTo).toISOString() : '' };
    if (input.image) {
      var bytes = Utilities.base64Decode(input.image.base64);
      if (bytes.length > 1024 * 1024) throw new AppError('VALIDATION_FAILED', 'The signature image must be under 1 MB');
      var b = function (i) { return (bytes[i] + 256) % 256; };
      var mime = b(0) === 0x89 && b(1) === 0x50 ? 'image/png' : b(0) === 0xFF && b(1) === 0xD8 ? 'image/jpeg' : null;
      if (!mime) throw new AppError('VALIDATION_FAILED', 'Use a PNG or JPEG image of the signature');
      var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
      var file = DriveApp.getFolderById(org.drive_folders.signatures).createFile(Utilities.newBlob(bytes, mime, 'signature-' + Utilities.getUuid()));
      var reg = db(session).table('FILE_REGISTRY').insert({ drive_file_id: file.getId(), purpose: 'SIGNATURE', owner_module: 'CERTIFICATES', mime_type: mime,
        size_bytes: bytes.length, version: 1, access_class: 'CONFIDENTIAL' }, session.userId);
      data.signature_file_id = reg.file_id;
    }
    var t = db(session).table('SIGNATURE_AUTHORITIES');
    if (input.signatoryId) {
      if (!t.get(input.signatoryId)) throw new AppError('NOT_FOUND', 'Signatory not found');
      t.update(input.signatoryId, data, session.userId);
    } else {
      if (!data.signature_file_id) throw new AppError('VALIDATION_FAILED', 'Upload the signature image');
      t.insert(data, session.userId);
    }
    return list(session);
  }

  function list(session) {
    return db(session).table('SIGNATURE_AUTHORITIES').find({ status: 'ACTIVE' }).sort(function (a, b) { return a.display_order - b.display_order; }).map(view);
  }

  /** Authorised signatories for a level, valid now, in display order (at most CERT_MAX_SIGNATORIES). */
  function forLevel(orgId, level) {
    var now = Date.now();
    return Db.forOrg(orgId).table('SIGNATURE_AUTHORITIES').find(function (s) {
      return s.status === 'ACTIVE' && s.authorised && s.signature_file_id && String(s.applicable_levels || '').split(',').indexOf(level) !== -1 &&
        (!s.valid_from || new Date(s.valid_from).getTime() <= now) && (!s.valid_to || new Date(s.valid_to).getTime() >= now);
    }).sort(function (a, b) { return a.display_order - b.display_order; }).slice(0, Config.get('CERT_MAX_SIGNATORIES'));
  }

  function image(session, signatoryId) {
    requireOrgAdmin(session);
    var s = db(session).table('SIGNATURE_AUTHORITIES').get(signatoryId);
    if (!s || !s.signature_file_id) throw new AppError('NOT_FOUND', 'No image');
    var reg = db(session).table('FILE_REGISTRY').get(s.signature_file_id);
    return { mimeType: reg.mime_type, base64: Utilities.base64Encode(DriveApp.getFileById(reg.drive_file_id).getBlob().getBytes()) };
  }

  return { upsert: upsert, list: list, forLevel: forLevel, image: image, LEVELS: LEVELS };
})();

/**
 * Notification templates (Phase 12).
 *
 * A template has a category (REGISTRATION, EXAMINATION, RESULT, CERTIFICATE, GENERAL or a custom code),
 * a channel (EMAIL for one student at a time, GROUP for a common WhatsApp group message), a language
 * (en or te), a subject (email only) and a plain-text body with {{Placeholders}}.
 *
 * Which placeholders a template may use depends on its category and channel. Group messages go to many
 * people at once, so they may use only common placeholders: never a name, mark, rank or certificate.
 * Templates are edited in place with a version number; every message log keeps the version it used and
 * the text actually sent, so history is never lost.
 */
var CommTemplates = (function () {
  var CATEGORIES = ['REGISTRATION', 'EXAMINATION', 'RESULT', 'CERTIFICATE', 'GENERAL'];
  var CHANNELS = ['EMAIL', 'GROUP'];
  var LANGUAGES = ['en', 'te'];
  var COMMON = ['OrganizationName', 'ExaminationName', 'ExaminationLevel', 'LoginLink', 'VerificationPage', 'GroupLink', 'DistrictName'];
  var PERSONAL = ['StudentName', 'RegistrationNumber', 'Class', 'SchoolName', 'MandalName', 'DistrictName'];
  var BY_CATEGORY = {
    RESULT: ['Marks', 'MaxMarks', 'Percentage', 'Rank', 'DistrictRank', 'ResultStatus'],
    CERTIFICATE: ['CertificateID', 'CertificateLink', 'VerificationLink', 'AwardCategory', 'CertificateType']
  };
  var SAMPLE = {
    OrganizationName: 'Sample Organisation', ExaminationName: 'Sample Talent Test', ExaminationLevel: 'State level',
    LoginLink: 'https://example.invalid/exec?org=SAMPLE', VerificationPage: 'https://example.invalid/exec?page=verify',
    GroupLink: 'https://chat.whatsapp.com/sample', DistrictName: 'Sample District', StudentName: 'Sample Student',
    RegistrationNumber: 'SAMPLE001', Class: '8', SchoolName: 'Sample School', MandalName: 'Sample Mandal', Marks: '42',
    MaxMarks: '50', Percentage: '84', Rank: '3', DistrictRank: '1', ResultStatus: 'Selected – First Prize',
    CertificateID: 'SAMPLE-ORG-T0001-000001', CertificateLink: 'https://example.invalid/exec?org=SAMPLE',
    VerificationLink: 'https://example.invalid/exec?page=verify&no=SAMPLE-ORG-T0001-000001', AwardCategory: 'First Prize',
    CertificateType: 'Award'
  };
  var PH = /\{\{\s*([A-Za-z]+)\s*\}\}/g;

  function isCategory(c) { return CATEGORIES.indexOf(c) !== -1 || /^[A-Z][A-Z_]{2,29}$/.test(String(c || '')); }

  /** The placeholders a template of this category and channel may use. */
  function allowed(category, channel) {
    if (channel === 'GROUP') return COMMON.slice();
    var list = COMMON.concat(PERSONAL, BY_CATEGORY[category] || []);
    return list.filter(function (x, i) { return list.indexOf(x) === i; });
  }

  function placeholdersIn(text) {
    var out = [], m;
    PH.lastIndex = 0;
    while ((m = PH.exec(String(text || '')))) if (out.indexOf(m[1]) === -1) out.push(m[1]);
    return out;
  }

  /** Throws with a clear message if the template uses a placeholder it may not, or has broken braces. */
  function validate(t) {
    if (!isCategory(t.category)) throw new AppError('VALIDATION_FAILED', 'Choose a category');
    if (CHANNELS.indexOf(t.channel) === -1) throw new AppError('VALIDATION_FAILED', 'Choose Email or Group message');
    if (LANGUAGES.indexOf(t.language) === -1) throw new AppError('VALIDATION_FAILED', 'Choose English or Telugu');
    if (!String(t.name || '').trim()) throw new AppError('VALIDATION_FAILED', 'Give the template a name');
    if (t.channel === 'EMAIL' && !String(t.subject || '').trim()) throw new AppError('VALIDATION_FAILED', 'An email needs a subject');
    if (!String(t.body_text || '').trim()) throw new AppError('VALIDATION_FAILED', 'Write the message');
    var text = (t.subject || '') + '\n' + t.body_text;
    var stripped = text.replace(PH, '');
    if (stripped.indexOf('{{') !== -1 || stripped.indexOf('}}') !== -1) throw new AppError('VALIDATION_FAILED', 'A placeholder is not closed properly. Write it like {{StudentName}}.');
    var ok = allowed(t.category, t.channel);
    var bad = placeholdersIn(text).filter(function (p) { return ok.indexOf(p) === -1; });
    if (bad.length) {
      var why = t.channel === 'GROUP' ? ' Group messages go to many people, so they cannot contain personal details.' : '';
      throw new AppError('VALIDATION_FAILED', 'Not allowed in this template: ' + bad.map(function (b) { return '{{' + b + '}}'; }).join(', ') + '.' + why);
    }
    return placeholdersIn(text);
  }

  /** Fills placeholders. A value that is not available prints as a dash, never as the raw placeholder. */
  function render(text, values) {
    return String(text || '').replace(PH, function (all, k) {
      var v = values[k];
      return v === undefined || v === null || v === '' ? '—' : String(v);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Plain text to safe HTML: everything escaped, web links made clickable, line breaks kept. */
  function toHtml(text, language) {
    var body = escapeHtml(text).replace(/https:\/\/[^\s<]+/g, function (u) { return '<a href="' + u + '">' + u + '</a>'; }).replace(/\n/g, '<br>');
    var font = language === 'te' ? "'Noto Sans Telugu','Gautami',Arial,sans-serif" : 'Arial,sans-serif';
    return '<div lang="' + (language || 'en') + '" style="font-family:' + font + ';font-size:15px;line-height:1.6">' + body + '</div>';
  }

  // ------------------------------------------------------------------ defaults
  function defaults() {
    var en = function (name, category, subject, body, extra) { return Object.assign({ name: name, category: category, channel: 'EMAIL', language: 'en', subject: subject, body_text: body }, extra || {}); };
    var te = function (name, category, subject, body, extra) { return Object.assign({ name: name, category: category, channel: 'EMAIL', language: 'te', subject: subject, body_text: body }, extra || {}); };
    return [
      en('Registration received', 'REGISTRATION', '{{OrganizationName}} – registration of {{StudentName}}',
        'Dear Parent / Student,\n\n{{StudentName}} (class {{Class}}, {{SchoolName}}) is registered with {{OrganizationName}}.\nRegistration number: {{RegistrationNumber}}\n\n' +
        'Please keep this number. The school will give the PIN needed to log in.\n\nRegards,\n{{OrganizationName}}'),
      te('నమోదు పూర్తి', 'REGISTRATION', '{{OrganizationName}} – {{StudentName}} నమోదు',
        'ప్రియమైన తల్లిదండ్రులకు / విద్యార్థికి,\n\n{{StudentName}} ({{Class}} వ తరగతి, {{SchoolName}}) {{OrganizationName}} లో నమోదయ్యారు.\nరిజిస్ట్రేషన్ నంబర్: {{RegistrationNumber}}\n\n' +
        'ఈ నంబర్‌ను భద్రంగా ఉంచుకోండి. లాగిన్ కావడానికి కావలసిన PIN ను పాఠశాల ఇస్తుంది.\n\nఇట్లు,\n{{OrganizationName}}'),
      en('Examination login details', 'EXAMINATION', '{{ExaminationName}} – how to log in',
        'Dear Parent / Student,\n\n{{StudentName}} (registration number {{RegistrationNumber}}, class {{Class}}) is registered for {{ExaminationName}}.\n\n' +
        'Open {{LoginLink}} and log in with the registration number and the PIN given by the school. Read the instructions on the screen before you start.\n\nRegards,\n{{OrganizationName}}'),
      te('పరీక్ష లాగిన్ వివరాలు', 'EXAMINATION', '{{ExaminationName}} – లాగిన్ విధానం',
        'ప్రియమైన తల్లిదండ్రులకు / విద్యార్థికి,\n\n{{StudentName}} (రిజిస్ట్రేషన్ నంబర్ {{RegistrationNumber}}, {{Class}} వ తరగతి) {{ExaminationName}} కు నమోదయ్యారు.\n\n' +
        '{{LoginLink}} తెరిచి, రిజిస్ట్రేషన్ నంబర్ మరియు పాఠశాల ఇచ్చిన PIN తో లాగిన్ అవ్వండి. ప్రారంభించే ముందు తెరపై ఉన్న సూచనలు చదవండి.\n\nఇట్లు,\n{{OrganizationName}}'),
      en('Result published', 'RESULT', '{{ExaminationName}} – result of {{StudentName}}',
        'Dear Parent / Student,\n\nThe result of {{ExaminationName}} ({{ExaminationLevel}}) has been published.\n\nStudent name: {{StudentName}}\nRegistration number: {{RegistrationNumber}}\n' +
        'Class: {{Class}}\nSchool: {{SchoolName}}\nMarks: {{Marks}} out of {{MaxMarks}}\nRank: {{Rank}}\nResult: {{ResultStatus}}\n\n' +
        'To see the full result, log in at {{LoginLink}} with the registration number and PIN.\n\nRegards,\n{{OrganizationName}}'),
      te('ఫలితం ప్రకటన', 'RESULT', '{{ExaminationName}} – {{StudentName}} ఫలితం',
        'ప్రియమైన తల్లిదండ్రులకు / విద్యార్థికి,\n\n{{ExaminationName}} ({{ExaminationLevel}}) ఫలితాలు ప్రకటించబడ్డాయి.\n\nవిద్యార్థి పేరు: {{StudentName}}\nరిజిస్ట్రేషన్ నంబర్: {{RegistrationNumber}}\n' +
        'తరగతి: {{Class}}\nపాఠశాల: {{SchoolName}}\nమార్కులు: {{MaxMarks}} కి {{Marks}}\nర్యాంక్: {{Rank}}\nఫలితం: {{ResultStatus}}\n\n' +
        'పూర్తి ఫలితం చూడటానికి {{LoginLink}} లో రిజిస్ట్రేషన్ నంబర్, PIN తో లాగిన్ అవ్వండి.\n\nఇట్లు,\n{{OrganizationName}}'),
      en('Certificate issued', 'CERTIFICATE', '{{ExaminationName}} – certificate of {{StudentName}}',
        'Dear Parent / Student,\n\nThe {{CertificateType}} certificate of {{StudentName}} for {{ExaminationName}} ({{ExaminationLevel}}) has been issued.\n\n' +
        'Award: {{AwardCategory}}\nCertificate number: {{CertificateID}}\n\nTo download it, log in at {{CertificateLink}} with the registration number and PIN and open "My certificates".\n' +
        'Anyone can check this certificate at {{VerificationLink}}\n\nRegards,\n{{OrganizationName}}', { attachment_rule: 'CERTIFICATE_PDF' }),
      te('సర్టిఫికెట్ జారీ', 'CERTIFICATE', '{{ExaminationName}} – {{StudentName}} సర్టిఫికెట్',
        'ప్రియమైన తల్లిదండ్రులకు / విద్యార్థికి,\n\n{{ExaminationName}} ({{ExaminationLevel}}) కు సంబంధించి {{StudentName}} యొక్క {{CertificateType}} సర్టిఫికెట్ జారీ చేయబడింది.\n\n' +
        'పురస్కారం: {{AwardCategory}}\nసర్టిఫికెట్ నంబర్: {{CertificateID}}\n\nడౌన్‌లోడ్ చేయడానికి {{CertificateLink}} లో రిజిస్ట్రేషన్ నంబర్, PIN తో లాగిన్ అయి "My certificates" తెరవండి.\n' +
        'ఈ సర్టిఫికెట్‌ను ఎవరైనా {{VerificationLink}} లో సరిచూసుకోవచ్చు.\n\nఇట్లు,\n{{OrganizationName}}', { attachment_rule: 'CERTIFICATE_PDF' }),
      en('Announcement (edit before use)', 'GENERAL', '{{OrganizationName}} – announcement',
        'Dear Parent / Student,\n\nWrite the announcement here.\n\nRegards,\n{{OrganizationName}}', { status: 'INACTIVE' }),
      { name: 'Results published (group)', category: 'RESULT', channel: 'GROUP', language: 'en', subject: '',
        body_text: '{{ExaminationName}}: results are published. Each student can see their own result by logging in at {{LoginLink}} with the registration number and PIN. Certificates can be checked at {{VerificationPage}}\n– {{OrganizationName}}' },
      { name: 'ఫలితాల ప్రకటన (గ్రూప్)', category: 'RESULT', channel: 'GROUP', language: 'te', subject: '',
        body_text: '{{ExaminationName}}: ఫలితాలు ప్రకటించబడ్డాయి. ప్రతి విద్యార్థి {{LoginLink}} లో రిజిస్ట్రేషన్ నంబర్, PIN తో లాగిన్ అయి తమ ఫలితం చూసుకోవచ్చు. సర్టిఫికెట్లను {{VerificationPage}} లో సరిచూసుకోవచ్చు.\n– {{OrganizationName}}' },
      { name: 'Examination announcement (group)', category: 'EXAMINATION', channel: 'GROUP', language: 'en', subject: '',
        body_text: '{{ExaminationName}}: students can log in at {{LoginLink}} with their registration number and PIN. Please read the instructions on the screen before starting.\n– {{OrganizationName}}' }
    ];
  }

  /** Puts the default templates into an organisation's file the first time templates are used. */
  function ensureDefaults(orgId, actor) {
    var t = Db.forOrg(orgId).table('NOTIFICATION_TEMPLATES');
    if (t.find().length) return;
    t.insertMany(defaults().map(function (x) {
      return Object.assign({ placeholders: validate(x).join(','), version: 1, attachment_rule: '' }, x);
    }), actor || 'system');
  }

  function all(d) {
    return d.table('NOTIFICATION_TEMPLATES').find();
  }

  function view(t) {
    return { templateId: t.template_id, name: t.name, category: t.category, channel: t.channel, language: t.language, subject: t.subject || '',
      body: t.body_text || '', placeholders: String(t.placeholders || '').split(',').filter(Boolean), version: Number(t.version) || 1,
      active: t.status !== 'INACTIVE', attachmentRule: t.attachment_rule || '', updatedAt: t.updated_at || null };
  }

  function list(session) {
    ensureDefaults(session.orgId, session.userId);
    return { templates: all(Db.forOrg(session.orgId)).map(view).sort(function (a, b) { return (a.category + a.channel + a.language + a.name).localeCompare(b.category + b.channel + b.language + b.name); }),
      categories: CATEGORIES, placeholders: { common: COMMON, personal: PERSONAL, byCategory: BY_CATEGORY } };
  }

  /** The template, active or not; throws if missing. */
  function get(d, templateId) {
    var t = all(d).filter(function (x) { return x.template_id === templateId; })[0];
    if (!t) throw new AppError('NOT_FOUND', 'Template not found');
    return t;
  }

  function save(session, input) {
    var d = Db.forOrg(session.orgId);
    ensureDefaults(session.orgId, session.userId);
    var row = { name: String(input.name || '').trim(), category: String(input.category || '').trim().toUpperCase(), channel: input.channel,
      language: input.language, subject: input.channel === 'GROUP' ? '' : String(input.subject || '').trim(), body_text: String(input.body || '').replace(/\r\n/g, '\n'),
      attachment_rule: input.attachCertificate && input.category === 'CERTIFICATE' ? 'CERTIFICATE_PDF' : '' };
    row.placeholders = validate(row).join(',');
    var t = d.table('NOTIFICATION_TEMPLATES');
    if (!input.templateId) return view(t.insert(Object.assign(row, { version: 1 }), session.userId));
    var cur = get(d, input.templateId);
    if (cur.channel !== row.channel) throw new AppError('VALIDATION_FAILED', 'The channel of a template cannot change; duplicate it instead');
    return view(t.update(cur.template_id, Object.assign(row, { version: (Number(cur.version) || 1) + 1 }), session.userId, input.expectedVersion));
  }

  function setActive(session, templateId, active) {
    var d = Db.forOrg(session.orgId);
    var cur = get(d, templateId);
    if (active) validate(cur);
    return view(d.table('NOTIFICATION_TEMPLATES').update(cur.template_id, { status: active ? 'ACTIVE' : 'INACTIVE' }, session.userId));
  }

  function duplicate(session, templateId) {
    var d = Db.forOrg(session.orgId);
    var cur = get(d, templateId);
    return view(d.table('NOTIFICATION_TEMPLATES').insert({ name: (cur.name + ' (copy)').substring(0, 120), category: cur.category, channel: cur.channel,
      language: cur.language, subject: cur.subject, body_text: cur.body_text, placeholders: cur.placeholders, attachment_rule: cur.attachment_rule,
      version: 1, status: 'INACTIVE' }, session.userId));
  }

  /** Live preview with sample values: works on unsaved text too, and reports placeholder problems. */
  function preview(session, input) {
    var t = { name: input.name || 'Preview', category: String(input.category || '').toUpperCase(), channel: input.channel, language: input.language,
      subject: input.subject || '', body_text: input.body || '' };
    var problem = '';
    try { validate(t); } catch (e) { problem = e.message; }
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var values = Object.assign({}, SAMPLE, { OrganizationName: org.full_name });
    var text = render(t.body_text, values);
    return { subject: render(t.subject, values), text: text, html: toHtml(text, t.language), problem: problem };
  }

  return { CATEGORIES: CATEGORIES, COMMON: COMMON, allowed: allowed, validate: validate, render: render, toHtml: toHtml, ensureDefaults: ensureDefaults,
    get: get, list: list, save: save, setActive: setActive, duplicate: duplicate, preview: preview, view: view };
})();

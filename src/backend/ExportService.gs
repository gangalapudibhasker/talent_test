/**
 * Reports, printing and exporting (Phase 13).
 *
 * One catalogue of reports serves every screen. Each report declares its permission, whether it needs an
 * examination, its columns and a row builder that applies the caller's area (district, mandal, school).
 * The same rows go to:
 *   JSON  on-screen table and the browser's print view (print-friendly HTML; "Save as PDF" keeps Telugu)
 *   CSV   UTF-8 with a byte-order mark so Excel shows Telugu correctly
 *   XLSX  a real Excel workbook built here (header row in bold and frozen)
 *   PDF   made from the same HTML by Google's converter
 * Every export needs EXPORT.RUN as well as the report's own permission, and every export is audited.
 * Parents' contact details appear only for EXPORT.CONTACTS.
 */
var Reports = (function () {
  var MAX_ROWS = 20000;

  function names(d) {
    var n = { student: {}, school: {}, mandal: {}, district: {} };
    d.table('STUDENTS').find().forEach(function (s) { n.student[s.student_id] = s; });
    Db.platform().table('SCHOOLS').find().forEach(function (s) { n.school[s.school_id] = s.school_name; });
    Db.platform().table('MANDALS').find().forEach(function (m) { n.mandal[m.mandal_id] = m.mandal_name; });
    Db.platform().table('DISTRICTS').find().forEach(function (x) { n.district[x.district_id] = x.district_name; });
    return n;
  }
  function examCtx(session, examId) {
    var d = Db.forOrg(session.orgId);
    var exam = d.table('EXAMINATIONS').get(examId);
    if (!exam || exam.status === 'INACTIVE') throw new AppError('NOT_FOUND', 'Examination not found');
    if (exam.status === 'ARCHIVED' || !exam.exam_file_id) throw new AppError('ARCHIVED', 'This examination is archived; open its archive instead');
    return { d: d, exam: exam, ex: Db.examFiles(session.orgId, exam.exam_file_id, exam.activity_file_id) };
  }
  function place(n, r) { return [n.school[r.school_id] || r.school_id || '', n.district[r.district_id] || r.district_id || '']; }
  function inArea(session) { return Authz.scopeFilter(session); }
  function heldMap(ex) {
    var h = {};
    ex.table('RESULT_HOLDS').find(function (x) { return ['PROPOSED', 'WITHHELD', 'CANCELLED'].indexOf(x.state) !== -1; }).forEach(function (x) { h[x.attempt_id] = x.state; });
    return h;
  }
  function studentFilter(f) {
    return function (s) {
      return (!f.class || String(s.class) === String(f.class)) && (!f.districtId || s.district_id === f.districtId) &&
        (!f.schoolId || s.school_id === f.schoolId) && (!f.mandalId || s.mandal_id === f.mandalId);
    };
  }

  var REPORTS = {
    students: {
      title: 'Students', permission: 'STUDENT.VIEW',
      columns: function (session) {
        var c = ['Registration no.', 'Name', 'Name (Telugu)', 'Class', 'School', 'Mandal', 'District', 'Status'];
        return Authz.has(session, 'EXPORT.CONTACTS') ? c.concat(['Parent / guardian', 'Mobile', 'Email']) : c;
      },
      rows: function (session, f) {
        var d = Db.forOrg(session.orgId), n = names(d), ok = inArea(session), keep = studentFilter(f), full = Authz.has(session, 'EXPORT.CONTACTS');
        var g = {};
        if (full) d.table('STUDENT_CONTACTS').find({ contact_type: 'GUARDIAN' }).forEach(function (c) { g[c.student_id] = c; });
        var text = String(f.text || '').toLowerCase();
        return d.table('STUDENTS').find(function (s) {
          return s.status === 'ACTIVE' && ok(s) && keep(s) && (!f.status || s.eligibility_status === f.status) &&
            (!text || String(s.name).toLowerCase().indexOf(text) !== -1 || String(s.registration_number).toLowerCase().indexOf(text) !== -1);
        }).map(function (s) {
          var r = [s.registration_number, s.name, s.name_te || '', s.class, n.school[s.school_id] || '', n.mandal[s.mandal_id] || '', n.district[s.district_id] || '', s.eligibility_status || 'PENDING'];
          if (full) { var c = g[s.student_id] || {}; r = r.concat([c.name || '', c.mobile || '', c.email || '']); }
          r._id = s.student_id;
          return r;
        });
      }
    },
    teachers: {
      title: 'Teachers', permission: 'STUDENT.VIEW',
      columns: function () { return ['Name', 'Employee ID', 'Subject', 'School', 'Mandal', 'District', 'Mobile', 'Email']; },
      rows: function (session, f) {
        var d = Db.forOrg(session.orgId), n = names(d), ok = inArea(session), keep = studentFilter(f);
        return d.table('TEACHERS').find(function (t) { return t.status === 'ACTIVE' && ok(t) && keep(t); }).map(function (t) {
          var r = [t.name, t.employee_id || '', t.subject || '', n.school[t.school_id] || '', n.mandal[t.mandal_id] || '', n.district[t.district_id] || '', t.mobile || '', t.email || ''];
          r._id = t.teacher_id;
          return r;
        });
      }
    },
    papers: {
      title: 'Question papers', permission: 'PAPER.MANAGE',
      columns: function () { return ['Title', 'Class', 'Subject', 'Maximum marks', 'Questions', 'Minutes', 'Language', 'Version', 'Uploaded']; },
      rows: function (session) {
        return Db.forOrg(session.orgId).table('QUESTION_PAPERS').find({ status: 'ACTIVE' }).map(function (p) {
          var r = [p.title, p.class, p.subject, p.max_marks, p.total_questions, p.duration_min, p.language, p.paper_version, p.created_at];
          r._id = p.paper_id;
          return r;
        });
      }
    },
    attendance: {
      title: 'Attendance', permission: 'RESULT.VIEW', exam: true,
      columns: function () { return ['Registration no.', 'Name', 'Class', 'School', 'District', 'Sitting', 'Started', 'Submitted', 'Attendance']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), ok = inArea(session), keep = studentFilter(f);
        var stages = {}, att = {};
        c.d.table('EXAMINATION_STAGES').find({ exam_id: f.examId }).forEach(function (s) { stages[s.stage_id] = s.title || s.stage_type; });
        c.ex.table('EXAM_ATTEMPTS').find().forEach(function (a) { att[a.stage_id + '|' + a.student_id] = a; });
        return c.d.table('REGISTRATIONS').find(function (r) { return r.exam_id === f.examId && r.status === 'ACTIVE'; }).map(function (reg) {
          var s = n.student[reg.student_id];
          if (!s || !ok(s) || !keep(s)) return null;
          var a = att[reg.stage_id + '|' + reg.student_id] || {};
          var started = a.started_at || '';
          var r = [s.registration_number, s.name, s.class].concat(place(n, s), [stages[reg.stage_id] || '', started, a.submitted_at || '',
            a.submitted_at ? 'Present – submitted' : started ? 'Present – not submitted' : 'Absent']);
          r._id = reg.student_id;
          return r;
        }).filter(Boolean);
      }
    },
    results: {
      title: 'Results and merit list', permission: 'RESULT.VIEW', exam: true,
      columns: function () { return ['Rank', 'District rank', 'Registration no.', 'Name', 'Class', 'School', 'District', 'Marks', 'Maximum', '%', 'Correct', 'Wrong', 'Not answered', 'Note']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId);
        if (!c.exam.results_published_at || !c.exam.results_run_id) throw new AppError('NOT_PUBLISHED', 'Results of this examination are not published yet');
        var n = names(c.d), ok = inArea(session), keep = studentFilter(f), held = heldMap(c.ex), ranks = {};
        c.ex.table('RANKINGS').find({ run_id: c.exam.results_run_id }).forEach(function (r) { (ranks[r.attempt_id] = ranks[r.attempt_id] || {})[r.scope_level] = r.rank; });
        var rows = c.ex.table('RESULTS').find({ computation_run_id: c.exam.results_run_id }).filter(function (r) { return ok(r) && keep(r); }).map(function (r) {
          var s = n.student[r.student_id] || {}, k = ranks[r.attempt_id] || {}, h = held[r.attempt_id];
          var row = h ? ['', '', s.registration_number, s.name, r.class].concat(place(n, r), ['', '', '', '', '', '', h === 'CANCELLED' ? 'Result cancelled' : 'Result withheld'])
            : [k.ORG || '', k.DISTRICT || '', s.registration_number, s.name, r.class].concat(place(n, r), [r.final_score, r.max_score, r.percentage, r.correct, r.incorrect, r.unanswered, '']);
          row._id = r.student_id;
          return row;
        });
        return rows.sort(function (a, b) { return (Number(a[0]) || 1e9) - (Number(b[0]) || 1e9); });
      }
    },
    selection: {
      title: 'Final selection and awards', permission: 'RESULT.VIEW', exam: true,
      columns: function () { return ['Award', 'Level', 'Rank', 'Registration no.', 'Name', 'Class', 'School', 'District', 'Score']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), ok = inArea(session);
        return c.ex.table('FINAL_SELECTION').find({ state: 'APPROVED', status: 'ACTIVE' }).filter(ok).map(function (x) {
          var s = n.student[x.student_id] || {};
          var r = [x.award_category, x.level, x.rank, s.registration_number, s.name, x.class].concat(place(n, x), [x.combined_score]);
          r._id = x.selection_id;
          return r;
        });
      }
    },
    integrity: {
      title: 'Integrity indicators', permission: 'INTEGRITY.REVIEW', exam: true,
      columns: function () { return ['Registration no.', 'Name', 'School', 'District', 'Indicator', 'Severity', 'Explanation']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), ok = inArea(session);
        return c.ex.table('INTEGRITY_FLAGS').find({ status: 'ACTIVE' }).filter(ok).map(function (x) {
          var s = n.student[x.student_id] || {};
          var r = [s.registration_number || '', s.name || ''].concat(place(n, x), [x.indicator_code, x.severity, x.title || '']);
          r._id = x.flag_id;
          return r;
        });
      }
    },
    interviews: {
      title: 'Interview schedule', permission: 'INTERVIEW.MANAGE', exam: true,
      columns: function () { return ['Slot', 'Venue or link', 'Registration no.', 'Name', 'Class', 'School', 'District', 'State']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), ok = inArea(session);
        return c.d.table('INTERVIEW_SCHEDULES').find(function (x) { return x.exam_id === f.examId && x.status === 'ACTIVE' && ok(x); }).map(function (x) {
          var s = n.student[x.student_id] || {};
          var r = [x.slot_start, x.venue_or_link, s.registration_number, s.name, x.class].concat(place(n, x), [x.state]);
          r._id = x.schedule_id;
          return r;
        });
      }
    },
    certificates: {
      title: 'Certificate register', permission: 'CERT.DOWNLOAD', exam: true,
      columns: function () { return ['Certificate no.', 'Registration no.', 'Name', 'Class', 'School', 'District', 'Type', 'Award', 'Level', 'Status', 'Issued']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), ok = inArea(session);
        return c.d.table('CERTIFICATE_REGISTRY').find(function (x) { return x.exam_id === f.examId && ok(x) && (!f.status || x.issue_status === f.status); }).map(function (x) {
          var s = n.student[x.student_id] || {};
          var r = [x.certificate_no || '', s.registration_number, s.name, x.class].concat(place(n, x), [x.certificate_type, x.award_category, x.level, x.issue_status, x.issued_at || '']);
          r._id = x.certificate_id;
          return r;
        });
      }
    },
    verification: {
      title: 'Public certificate checks', permission: 'CERT.REVOKE', exam: true,
      columns: function () { return ['Checked at', 'Certificate no.', 'Name', 'Result']; },
      rows: function (session, f) {
        var c = examCtx(session, f.examId), n = names(c.d), certs = {};
        c.d.table('CERTIFICATE_REGISTRY').find({ exam_id: f.examId }).forEach(function (x) { certs[x.certificate_id] = x; });
        return c.d.table('CERTIFICATE_VERIFICATION_LOGS').find(function (l) { return !!certs[l.certificate_id]; }).reverse().map(function (l) {
          var x = certs[l.certificate_id];
          var r = [l.checked_at || l.created_at, x.certificate_no, (n.student[x.student_id] || {}).name || '', l.result];
          r._id = l.log_id;
          return r;
        });
      }
    },
    notifications: {
      title: 'Email log', permission: 'NOTIFY.VIEW',
      columns: function () { return ['When', 'Registration no.', 'Name', 'Kind', 'To', 'State', 'Subject', 'Problem']; },
      rows: function (session, f) {
        var d = Db.forOrg(session.orgId), n = names(d), ok = inArea(session);
        return d.table('NOTIFICATION_LOGS').find(function (l) { var s = n.student[l.student_id]; return !!s && ok(s) && (!f.examId || l.exam_id === f.examId) && (!f.status || l.sending_status === f.status); })
          .reverse().map(function (l) {
            var s = n.student[l.student_id];
            var r = [l.last_attempt_at || l.created_at, s.registration_number, s.name, l.category, l.recipient_ref, l.sending_status, l.subject || '', l.error_message || ''];
            r._id = l.notification_id;
            return r;
          });
      }
    },
    emailFailures: {
      title: 'Failed emails', permission: 'NOTIFY.VIEW',
      columns: function () { return ['When', 'Registration no.', 'Name', 'To', 'Problem', 'Message']; },
      rows: function (session) {
        var d = Db.forOrg(session.orgId), n = names(d), ok = inArea(session), logs = {};
        d.table('NOTIFICATION_LOGS').find().forEach(function (l) { logs[l.notification_id] = l; });
        return d.table('EMAIL_FAILURES').find().reverse().map(function (x) {
          var s = n.student[(logs[x.notification_id] || {}).student_id];
          if (!s || !ok(s)) return null;
          var r = [x.created_at, s.registration_number, s.name, x.to_email, x.error_code, x.error_message];
          r._id = x.failure_id;
          return r;
        }).filter(Boolean);
      }
    },
    summary: {
      title: 'Summary by district', permission: 'STUDENT.VIEW',
      columns: function (session, f) { return ['District', 'Schools', 'Students', 'Verified'].concat(f.examId ? ['Registered', 'Submitted', 'Certificates issued'] : []); },
      rows: function (session, f) {
        var d = Db.forOrg(session.orgId), n = names(d), ok = inArea(session), by = {};
        var row = function (id) { return by[id] = by[id] || { schools: {}, students: 0, verified: 0, registered: 0, submitted: 0, certs: 0 }; };
        d.table('STUDENTS').find(function (s) { return s.status === 'ACTIVE' && ok(s); }).forEach(function (s) {
          var r = row(s.district_id); r.students++; r.schools[s.school_id] = true; if (s.eligibility_status === 'VERIFIED') r.verified++;
        });
        if (f.examId) {
          var c = examCtx(session, f.examId);
          c.d.table('REGISTRATIONS').find(function (x) { return x.exam_id === f.examId && x.status === 'ACTIVE' && ok(x); }).forEach(function (x) { row(x.district_id).registered++; });
          c.ex.table('EXAM_ATTEMPTS').find(function (a) { return !!a.submitted_at && ok(a); }).forEach(function (a) { row(a.district_id).submitted++; });
          c.d.table('CERTIFICATE_REGISTRY').find(function (x) { return x.exam_id === f.examId && x.issue_status === 'ISSUED' && ok(x); }).forEach(function (x) { row(x.district_id).certs++; });
        }
        return Object.keys(by).sort(function (a, b) { return String(n.district[a] || a).localeCompare(String(n.district[b] || b)); }).map(function (k) {
          var x = by[k];
          var r = [n.district[k] || k || '(no district)', Object.keys(x.schools).length, x.students, x.verified].concat(f.examId ? [x.registered, x.submitted, x.certs] : []);
          r._id = k;
          return r;
        });
      }
    },
    audit: {
      title: 'Audit trail', permission: 'AUDIT.VIEW',
      columns: function () { return ['When', 'User', 'Role', 'Action', 'Record', 'Record ID', 'Result']; },
      rows: function (session, f) {
        var all = (session.roles || []).some(function (a) { return a.role_code === 'ORG_ADMIN'; });
        var from = f.from ? new Date(f.from).getTime() : 0, to = f.to ? new Date(f.to).getTime() + 86400000 : Infinity;
        return Db.forOrg(session.orgId).table('AUDIT_LOGS').find(function (l) {
          var t = new Date(l.at || l.created_at).getTime();
          return (all || l.user_id === session.userId) && t >= from && t < to;
        }).reverse().slice(0, 5000).map(function (l) {
          var r = [l.at || l.created_at, l.user_id, l.role || '', l.action, l.entity || '', l.entity_id || '', l.result || ''];
          r._id = l.audit_id;
          return r;
        });
      }
    }
  };

  function catalogue(session) {
    return Object.keys(REPORTS).filter(function (k) { return Authz.has(session, REPORTS[k].permission); })
      .map(function (k) { return { id: k, title: REPORTS[k].title, needsExam: !!REPORTS[k].exam }; });
  }

  function build(session, id, f) {
    var def = REPORTS[id];
    if (!def) throw new AppError('NOT_FOUND', 'Unknown report');
    Authz.require(session, def.permission);
    f = f || {};
    if (def.exam && !f.examId) throw new AppError('VALIDATION_FAILED', 'Choose the examination');
    var rows = def.rows(session, f);
    if (f.ids && f.ids.length) { var want = {}; f.ids.forEach(function (x) { want[x] = true; }); rows = rows.filter(function (r) { return want[r._id]; }); }
    if (rows.length > MAX_ROWS) throw new AppError('TOO_MANY', 'More than ' + MAX_ROWS + ' rows. Choose a district or class.');
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    var subtitle = '';
    if (f.examId) {
      var e = Db.forOrg(session.orgId).table('EXAMINATIONS').get(f.examId);
      if (e) subtitle = Titles.effective(e, org);
    }
    return { id: id, title: def.title, subtitle: subtitle, organisation: org.full_name, columns: def.columns(session, f),
      rows: rows.map(function (r) { return r.map(function (v) { return v === null || v === undefined ? '' : v; }); }), ids: rows.map(function (r) { return r._id; }),
      generatedAt: Utils.nowIso(), generatedBy: session.name || session.userId };
  }

  // ------------------------------------------------------------------ formats
  function csv(r) {
    // Text starting with = + - @ is quoted and prefixed so a spreadsheet never runs it as a formula.
    var esc = function (v) {
      if (typeof v === 'number') return String(v);
      v = String(v);
      if (/^[=+\-@]/.test(v)) v = "'" + v;
      return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    };
    return '﻿' + [r.columns].concat(r.rows).map(function (row) { return row.map(esc).join(','); }).join('\r\n');
  }

  function xmlEsc(s) {
    return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function colName(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

  /** A minimal, standard .xlsx workbook: one sheet, bold frozen header, numbers kept as numbers. */
  function xlsx(r, fileName) {
    var NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    var RNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    var PNS = 'http://schemas.openxmlformats.org/package/2006/relationships';
    var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    var rowsXml = [r.columns].concat(r.rows).map(function (row, ri) {
      return '<row r="' + (ri + 1) + '">' + row.map(function (v, ci) {
        var ref = colName(ci) + (ri + 1);
        if (ri > 0 && typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"><v>' + v + '</v></c>';
        return '<c r="' + ref + '" t="inlineStr"' + (ri === 0 ? ' s="1"' : '') + '><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
      }).join('') + '</row>';
    }).join('');
    var parts = [
      ['[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
      ['_rels/.rels', head + '<Relationships xmlns="' + PNS + '"><Relationship Id="rId1" Type="' + RNS + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', head + '<workbook xmlns="' + NS + '" xmlns:r="' + RNS + '"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', head + '<Relationships xmlns="' + PNS + '"><Relationship Id="rId1" Type="' + RNS + '/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="' + RNS + '/styles" Target="styles.xml"/></Relationships>'],
      ['xl/styles.xml', head + '<styleSheet xmlns="' + NS + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'],
      ['xl/worksheets/sheet1.xml', head + '<worksheet xmlns="' + NS + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<sheetData>' + rowsXml + '</sheetData></worksheet>']
    ];
    var blobs = parts.map(function (p) { return Utilities.newBlob(p[1], 'application/xml', p[0]); });
    return Utilities.zip(blobs, fileName);
  }

  function htmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /** Print-friendly HTML, also the source of the PDF. */
  function html(r) {
    var when = Utilities.formatDate(new Date(r.generatedAt), Config.get('TIME_ZONE'), 'dd-MM-yyyy');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + htmlEsc(r.title) + '</title><style>' +
      "body{font-family:'Noto Sans Telugu','Noto Sans',Arial,sans-serif;font-size:10pt;margin:16px}h1{font-size:14pt;margin:0}h2{font-size:11pt;margin:2px 0 10px;font-weight:normal}" +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eee}' +
      'thead{display:table-header-group}tr{page-break-inside:avoid}p.foot{color:#555;font-size:8pt}</style></head><body>' +
      '<h1>' + htmlEsc(r.organisation) + '</h1><h2>' + htmlEsc(r.title + (r.subtitle ? ' – ' + r.subtitle : '')) + '</h2>' +
      '<table><thead><tr>' + r.columns.map(function (c) { return '<th>' + htmlEsc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      r.rows.map(function (row) { return '<tr>' + row.map(function (v) { return '<td>' + htmlEsc(v) + '</td>'; }).join('') + '</tr>'; }).join('') +
      '</tbody></table><p class="foot">' + r.rows.length + ' rows · ' + when + ' · ' + htmlEsc(r.generatedBy) + '</p></body></html>';
  }

  /** Runs a report in a format. JSON returns the table for the screen and printing; other formats return a file. */
  function run(session, id, format, f) {
    var r = build(session, id, f);
    Audit.write(session, 'EXPORT', 'REPORT', id, 'OK', { format: format, rows: r.rows.length, examId: (f || {}).examId || '' });
    if (format === 'JSON') return r;
    var base = (id + (f && f.examId ? '-' + (r.subtitle || f.examId) : '')).replace(/[^\wఀ-౿–-]+/g, '-').replace(/-+/g, '-').substring(0, 80);
    var blob;
    if (format === 'CSV') blob = Utilities.newBlob(csv(r), 'text/csv', base + '.csv');
    else if (format === 'XLSX') { blob = xlsx(r, base + '.xlsx'); return file(blob, base + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', r); }
    else if (format === 'PDF') { blob = Utilities.newBlob(html(r), 'text/html', base + '.html').getAs('application/pdf'); return file(blob, base + '.pdf', 'application/pdf', r); }
    else if (format === 'HTML') return file(Utilities.newBlob(html(r), 'text/html', base + '.html'), base + '.html', 'text/html', r);
    else throw new AppError('VALIDATION_FAILED', 'Choose PDF, Excel, CSV or print');
    return file(blob, base + '.csv', 'text/csv', r);
  }
  function file(blob, name, mime, r) {
    return { fileName: name, mimeType: mime, base64: Utilities.base64Encode(blob.getBytes()), rows: r.rows.length };
  }

  /** Examinations a report can be run for (archived ones are read from their archive). */
  function exams(session) {
    var org = Db.platform().table('ORGANIZATIONS').get(session.orgId);
    return Db.forOrg(session.orgId).table('EXAMINATIONS').find(function (e) { return e.status !== 'INACTIVE' && e.status !== 'ARCHIVED'; }).reverse()
      .map(function (e) { return { examId: e.exam_id, examCode: e.exam_code, title: Titles.effective(e, org), resultsPublished: !!e.results_published_at }; });
  }

  return { catalogue: catalogue, run: run, build: build, csv: csv, html: html, exams: exams };
})();

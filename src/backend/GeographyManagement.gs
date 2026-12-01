/**
 * Master geography shared by all organisations (decision D8): districts, mandals, schools.
 * Maintained by the platform administrator, by CSV import or one record at a time.
 * Names and codes always come from data; none are written in code.
 *
 * CSV columns (header row required, any order, extra columns ignored):
 *   district_code, district_name, district_name_te, mandal_code, mandal_name, mandal_name_te,
 *   udise_code, school_name, school_name_te, management_type, address, pincode
 * A row may describe only a district, a district and mandal, or a full school.
 * Existing records are matched by district_code, by (district, mandal_code or mandal_name), and by udise_code
 * (or school name within the mandal), and updated; new ones are inserted. Nothing is deleted.
 */
var Geography = (function () {

  /** RFC 4180 CSV parser: quotes, escaped quotes, commas and newlines inside quotes. */
  function parseCsv(text) {
    var rows = [], row = [], field = '', inQuotes = false, s = String(text || '').replace(/^﻿/, '');
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (s.charAt(i + 1) === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s.charAt(i + 1) === '\n') i++;
        row.push(field); field = '';
        if (row.some(function (f) { return f.trim() !== ''; })) rows.push(row);
        row = [];
      } else field += ch;
    }
    row.push(field);
    if (row.some(function (f) { return f.trim() !== ''; })) rows.push(row);
    return rows;
  }

  function key(s) { return String(s || '').trim().toLowerCase(); }

  function importCsv(session, text) {
    var rows = parseCsv(text);
    if (rows.length < 2) throw new AppError('VALIDATION_FAILED', 'The file needs a header row and at least one data row');
    if (rows.length - 1 > Config.get('GEO_IMPORT_MAX_ROWS')) {
      throw new AppError('VALIDATION_FAILED', 'At most ' + Config.get('GEO_IMPORT_MAX_ROWS') + ' rows per import; split the file');
    }
    var header = rows[0].map(key);
    var col = function (r, name) { var i = header.indexOf(name); return i === -1 ? '' : String(r[i] || '').trim(); };
    if (header.indexOf('district_code') === -1 || header.indexOf('district_name') === -1) {
      throw new AppError('VALIDATION_FAILED', 'Columns district_code and district_name are required');
    }

    var p = Db.platform();
    var dT = p.table('DISTRICTS'), mT = p.table('MANDALS'), sT = p.table('SCHOOLS');
    var districts = {}, mandals = {}, schools = {}, schoolsByName = {};
    dT.find().forEach(function (d) { districts[key(d.district_code)] = d; });
    mT.find().forEach(function (m) { mandals[m.district_id + '|' + key(m.mandal_code || m.mandal_name)] = m; mandals[m.district_id + '|' + key(m.mandal_name)] = m; });
    sT.find().forEach(function (s) { if (s.udise_code) schools[key(s.udise_code)] = s; schoolsByName[s.mandal_id + '|' + key(s.school_name)] = s; });

    var report = { districtsAdded: 0, mandalsAdded: 0, schoolsAdded: 0, updated: 0, errors: [] };
    var newSchools = [];
    var actor = session.userId;

    for (var i = 1; i < rows.length; i++) {
      var r = rows[i], line = i + 1;
      try {
        var dCode = col(r, 'district_code'), dName = col(r, 'district_name');
        if (!dCode || !dName) throw new Error('district_code and district_name are required');
        var d = districts[key(dCode)];
        if (!d) {
          d = dT.insert({ district_code: dCode, district_name: dName, district_name_te: col(r, 'district_name_te') }, actor);
          districts[key(dCode)] = d; report.districtsAdded++;
        } else if (d.district_name !== dName || (col(r, 'district_name_te') && d.district_name_te !== col(r, 'district_name_te'))) {
          d = dT.update(d.district_id, { district_name: dName, district_name_te: col(r, 'district_name_te') || d.district_name_te }, actor);
          districts[key(dCode)] = d; report.updated++;
        }

        var mName = col(r, 'mandal_name'), mCode = col(r, 'mandal_code');
        if (!mName) continue;
        var mKey = d.district_id + '|' + key(mCode || mName);
        var m = mandals[mKey] || mandals[d.district_id + '|' + key(mName)];
        if (!m) {
          m = mT.insert({ district_id: d.district_id, mandal_code: mCode, mandal_name: mName, mandal_name_te: col(r, 'mandal_name_te') }, actor);
          report.mandalsAdded++;
        }
        mandals[mKey] = m; mandals[d.district_id + '|' + key(mName)] = m;

        var sName = col(r, 'school_name');
        if (!sName) continue;
        var udise = col(r, 'udise_code').replace(/\s/g, '');
        if (udise && !/^\d{11}$/.test(udise)) throw new Error('udise_code must have 11 digits');
        var existing = (udise && schools[key(udise)]) || schoolsByName[m.mandal_id + '|' + key(sName)];
        var pin = col(r, 'pincode');
        if (pin && !/^\d{6}$/.test(pin)) throw new Error('pincode must have 6 digits');
        var data = { district_id: d.district_id, mandal_id: m.mandal_id, udise_code: udise, school_name: sName,
          school_name_te: col(r, 'school_name_te'), management_type: col(r, 'management_type'), address: col(r, 'address'), pincode: pin };
        if (existing) {
          var changed = Object.keys(data).some(function (k) { return String(existing[k] || '') !== String(data[k] || ''); });
          if (changed && existing.row_version) { sT.update(existing.school_id, data, actor); report.updated++; }
        } else {
          data.school_id = Utils.newId('SCH');
          newSchools.push(data);
          if (udise) schools[key(udise)] = data;
          schoolsByName[m.mandal_id + '|' + key(sName)] = data;
        }
      } catch (e) {
        report.errors.push({ line: line, message: e.message });
      }
    }
    if (newSchools.length) { sT.insertMany(newSchools, actor); report.schoolsAdded = newSchools.length; }
    return report;
  }

  function districts() {
    return Db.platform().table('DISTRICTS').find({ status: 'ACTIVE' })
      .sort(function (a, b) { return a.district_name < b.district_name ? -1 : 1; })
      .map(function (d) { return { id: d.district_id, code: d.district_code, name: d.district_name, nameTe: d.district_name_te }; });
  }

  function mandals(districtId) {
    if (!districtId) throw new AppError('VALIDATION_FAILED', 'districtId is required');
    return Db.platform().table('MANDALS').find({ district_id: districtId, status: 'ACTIVE' })
      .sort(function (a, b) { return a.mandal_name < b.mandal_name ? -1 : 1; })
      .map(function (m) { return { id: m.mandal_id, name: m.mandal_name, nameTe: m.mandal_name_te }; });
  }

  function schools(mandalId) {
    if (!mandalId) throw new AppError('VALIDATION_FAILED', 'mandalId is required');
    return Db.platform().table('SCHOOLS').find({ mandal_id: mandalId, status: 'ACTIVE' })
      .sort(function (a, b) { return a.school_name < b.school_name ? -1 : 1; })
      .map(function (s) { return { id: s.school_id, name: s.school_name, udise: s.udise_code }; });
  }

  function counts() {
    var p = Db.platform();
    return { districts: p.table('DISTRICTS').count(), mandals: p.table('MANDALS').count(), schools: p.table('SCHOOLS').count() };
  }

  return { parseCsv: parseCsv, importCsv: importCsv, districts: districts, mandals: mandals, schools: schools, counts: counts };
})();

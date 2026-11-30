/**
 * Creates and upgrades spreadsheets from SCHEMA (generated into SchemaData.gs).
 * Upgrades are additive only: missing sheets and missing columns are added at the end.
 * Nothing is ever removed or reordered, so a code rollback never needs a data rollback.
 */
var Schema = (function () {

  function sheetsOfKind(kind) {
    return Object.keys(SCHEMA.sheets).filter(function (name) { return SCHEMA.sheets[name].file === kind; });
  }

  function def(sheetName) {
    var d = SCHEMA.sheets[sheetName];
    if (!d) throw new AppError('SCHEMA_UNKNOWN_SHEET', 'No sheet named ' + sheetName + ' in the schema');
    return d;
  }

  /** Makes sure every sheet of `kind` exists in the spreadsheet with all its columns. Returns a change report. */
  function ensureFile(spreadsheet, kind) {
    var report = { createdSheets: [], addedColumns: [] };
    var names = sheetsOfKind(kind);
    names.forEach(function (name) {
      var d = SCHEMA.sheets[name];
      var wanted = d.columns.map(function (c) { return c.name; });
      var sheet = spreadsheet.getSheetByName(name);
      if (!sheet) {
        sheet = spreadsheet.insertSheet(name);
        sheet.getRange(1, 1, 1, wanted.length).setValues([wanted]);
        sheet.setFrozenRows(1);
        sheet.getRange(1, 1, 1, wanted.length).setFontWeight('bold');
        report.createdSheets.push(name);
        return;
      }
      var lastCol = Math.max(sheet.getLastColumn(), 1);
      var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
      var missing = wanted.filter(function (c) { return header.indexOf(c) === -1; });
      if (missing.length) {
        var start = header.filter(function (h) { return h !== ''; }).length + 1;
        sheet.getRange(1, start, 1, missing.length).setValues([missing]);
        sheet.getRange(1, start, 1, missing.length).setFontWeight('bold');
        missing.forEach(function (c) { report.addedColumns.push(name + '.' + c); });
      }
    });
    // Remove the default empty sheet a new spreadsheet comes with, if it is still unused.
    var first = spreadsheet.getSheetByName('Sheet1');
    if (first && names.indexOf('Sheet1') === -1 && first.getLastRow() === 0 && spreadsheet.getSheets().length > 1) {
      spreadsheet.deleteSheet(first);
    }
    return report;
  }

  /** Creates a new spreadsheet of `kind`, moves it into `folder` (if given) and builds its sheets. */
  function createFile(kind, title, folder) {
    var ss = SpreadsheetApp.create(title);
    ensureFile(ss, kind);
    if (folder) DriveApp.getFileById(ss.getId()).moveTo(folder);
    return ss.getId();
  }

  /** Lists problems without changing anything (used by the health page and tests). */
  function verifyFile(spreadsheet, kind) {
    var problems = [];
    sheetsOfKind(kind).forEach(function (name) {
      var sheet = spreadsheet.getSheetByName(name);
      if (!sheet) { problems.push('Missing sheet ' + name); return; }
      var header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(String);
      SCHEMA.sheets[name].columns.forEach(function (c) {
        if (header.indexOf(c.name) === -1) problems.push('Missing column ' + name + '.' + c.name);
      });
    });
    return problems;
  }

  return { def: def, sheetsOfKind: sheetsOfKind, ensureFile: ensureFile, createFile: createFile, verifyFile: verifyFile };
})();

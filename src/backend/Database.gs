/**
 * The only doorway to the data.
 *
 *   Db.platform()               tables in the Platform file (no organisation filter)
 *   Db.forOrg(orgId)            tables in that organisation's Core and Comms files
 *   Db.forOrg(orgId).exam(id)   tables in an examination's Exam and Activity files
 *
 * Organisation isolation (architecture: "Backend isolation by organisation ID"):
 *   - every read through an org-scoped table returns only rows whose org_id matches;
 *   - every insert is stamped with that org_id; a different org_id is refused (ORG_DENIED);
 *   - updating a row of another organisation is refused (ORG_DENIED) and the row is untouched.
 * The organisation always comes from the server-side session, never from the browser.
 */
var Db = (function () {

  // Per-execution caches. Apps Script starts a fresh global scope for each request.
  var spreadsheetCache = {};
  var orgCache = {};

  // Re-entrant wrapper around the script lock: nested calls in one execution share one real lock,
  // so a module can hold the lock across several table writes (for example, issuing a sequence number).
  var lockDepth = 0;
  var heldLock = null;
  function withLock(fn) {
    if (lockDepth === 0) {
      heldLock = LockService.getScriptLock();
      heldLock.waitLock(20000);
    }
    lockDepth++;
    try {
      return fn();
    } finally {
      lockDepth--;
      if (lockDepth === 0) { heldLock.releaseLock(); heldLock = null; }
    }
  }

  function openSpreadsheet(id) {
    if (!id) throw new AppError('DB_NOT_CONFIGURED', 'Spreadsheet is not configured');
    if (!spreadsheetCache[id]) spreadsheetCache[id] = SpreadsheetApp.openById(id);
    return spreadsheetCache[id];
  }

  // ------------------------------------------------------------ value conversion
  function toCell(col, value) {
    if (value === undefined || value === null) return '';
    switch (col.type) {
      case 'json': return typeof value === 'string' ? value : JSON.stringify(value);
      case 'boolean': return value === true || value === 'TRUE' || value === 'true';
      case 'number': return value === '' ? '' : Number(value);
      case 'datetime': return value instanceof Date ? value.toISOString() : String(value);
      default: return String(value);
    }
  }

  function fromCell(col, value) {
    if (value === '' || value === null || value === undefined) {
      if (col.type === 'boolean') return false;
      if (col.type === 'json') return null;
      return col.type === 'number' ? null : '';
    }
    switch (col.type) {
      case 'json':
        if (typeof value !== 'string') return value;
        try { return JSON.parse(value); } catch (e) { return value; }
      case 'boolean': return value === true || value === 'TRUE' || value === 'true';
      case 'number': return Number(value);
      case 'datetime': return value instanceof Date ? value.toISOString() : String(value);
      default: return String(value);
    }
  }

  // ------------------------------------------------------------ Table
  function Table(spreadsheetId, sheetName, orgId) {
    this.def = Schema.def(sheetName);
    this.sheetName = sheetName;
    this.spreadsheetId = spreadsheetId;
    this.orgId = orgId || null;
    this._rows = null;
    this._header = null;
  }

  Table.prototype._sheet = function () {
    var sheet = openSpreadsheet(this.spreadsheetId).getSheetByName(this.sheetName);
    if (!sheet) throw new AppError('DB_SHEET_MISSING', 'Sheet ' + this.sheetName + ' is missing; run setup');
    return sheet;
  };

  Table.prototype._colDef = function (name) {
    for (var i = 0; i < this.def.columns.length; i++) if (this.def.columns[i].name === name) return this.def.columns[i];
    return { name: name, type: 'string' };
  };

  /** Reads the whole sheet once per execution. Rows carry a transient __row number used only for writing back. */
  Table.prototype._load = function () {
    if (this._rows) return this._rows;
    var sheet = this._sheet();
    var lastRow = sheet.getLastRow();
    var lastCol = Math.max(sheet.getLastColumn(), 1);
    var values = lastRow >= 1 ? sheet.getRange(1, 1, lastRow, lastCol).getValues() : [[]];
    var header = values[0].map(String);
    this._header = header;
    var rows = [];
    for (var r = 1; r < values.length; r++) {
      var obj = { __row: r + 1 };
      var empty = true;
      for (var c = 0; c < header.length; c++) {
        if (!header[c]) continue;
        var v = values[r][c];
        if (v !== '' && v !== null) empty = false;
        obj[header[c]] = fromCell(this._colDef(header[c]), v);
      }
      if (!empty) rows.push(obj);
    }
    this._rows = rows;
    return rows;
  };

  Table.prototype._visible = function (row) {
    return !this.def.orgScoped || !this.orgId || row.org_id === this.orgId;
  };

  function strip(row) {
    var out = {};
    Object.keys(row).forEach(function (k) { if (k !== '__row') out[k] = row[k]; });
    return out;
  }

  function matches(row, filter) {
    if (!filter) return true;
    if (typeof filter === 'function') return !!filter(row);
    return Object.keys(filter).every(function (k) { return row[k] === filter[k]; });
  }

  /** Returns matching rows (copies). filter: object of exact values, or a predicate. */
  Table.prototype.find = function (filter, options) {
    var self = this;
    var out = this._load().filter(function (row) { return self._visible(row) && matches(row, filter); }).map(strip);
    if (options && options.limit) {
      var offset = options.offset || 0;
      out = out.slice(offset, offset + options.limit);
    }
    return out;
  };

  /** Like find, but each record keeps its current sheet row in `__row` (a locator, never an identifier). */
  Table.prototype.findWithRow = function (filter) {
    var self = this;
    return this._load().filter(function (row) { return self._visible(row) && matches(row, filter); }).map(function (r) {
      var c = strip(r); c.__row = r.__row; return c;
    });
  };

  Table.prototype.findOne = function (filter) {
    var rows = this.find(filter);
    return rows.length ? rows[0] : null;
  };

  Table.prototype.get = function (id) {
    var pk = this.def.pk;
    var f = {}; f[pk] = id;
    return this.findOne(f);
  };

  Table.prototype.count = function (filter) { return this.find(filter).length; };

  Table.prototype._prepareInsert = function (data, actor) {
    var d = this.def;
    var row = Utils.clone(data || {});
    if (d.orgScoped && this.orgId) {
      if (row.org_id && row.org_id !== this.orgId) {
        throw new AppError('ORG_DENIED', 'A record cannot be written for another organisation');
      }
      row.org_id = this.orgId;
    }
    if (!row[d.pk]) {
      if (!d.prefix) throw new AppError('DB_PK_REQUIRED', d.pk + ' is required for ' + this.sheetName);
      row[d.pk] = Utils.newId(d.prefix);
    }
    var now = Utils.nowIso();
    row.created_at = row.created_at || now;
    row.created_by = row.created_by || actor || 'system';
    if (!d.log) {
      row.updated_at = now;
      row.updated_by = actor || 'system';
      row.row_version = 1;
      row.status = row.status || 'ACTIVE';
    }
    d.columns.forEach(function (c) {
      if (c.required && (row[c.name] === undefined || row[c.name] === null || row[c.name] === '')) {
        throw new AppError('VALIDATION_FAILED', this.sheetName + '.' + c.name + ' is required');
      }
    }, this);
    return row;
  };

  Table.prototype._toValues = function (row) {
    var header = this._header || this._loadHeader();
    var self = this;
    return header.map(function (h) { return h ? toCell(self._colDef(h), row[h]) : ''; });
  };

  /** Inserts one row and returns it. Refuses a duplicate primary key. */
  Table.prototype.insert = function (data, actor) {
    var row = this._prepareInsert(data, actor);
    var self = this;
    withLock(function () {
      self._rows = null;
      self._load();
      var pk = self.def.pk;
      if (self._rows.some(function (r) { return r[pk] === row[pk]; })) {
        throw new AppError('DB_DUPLICATE_KEY', 'Duplicate ' + pk + ' ' + row[pk]);
      }
      self._sheet().appendRow(self._toValues(row));
      self._rows = null;
    });
    return row;
  };

  /**
   * Inserts many rows with one write. All rows are validated before anything is written.
   * The returned array carries `firstRow`, the sheet row of the first inserted record, so a caller can
   * keep a locator for later direct writes (always verified against the primary key before use).
   * options.skipDuplicateCheck: for freshly generated IDs in large sheets, skips reading every existing row.
   */
  Table.prototype.insertMany = function (list, actor, options) {
    var self = this;
    var rows = (list || []).map(function (d) { return self._prepareInsert(d, actor); });
    if (!rows.length) return [];
    withLock(function () {
      self._rows = null;
      var pk = self.def.pk;
      if (options && options.skipDuplicateCheck) {
        self._loadHeader();
      } else {
        self._load();
        var existing = {};
        self._rows.forEach(function (r) { existing[r[pk]] = true; });
        rows.forEach(function (r) {
          if (existing[r[pk]]) throw new AppError('DB_DUPLICATE_KEY', 'Duplicate ' + pk + ' ' + r[pk]);
          existing[r[pk]] = true;
        });
      }
      var sheet = self._sheet();
      var values = rows.map(function (r) { return self._toValues(r); });
      var first = sheet.getLastRow() + 1;
      sheet.getRange(first, 1, values.length, values[0].length).setValues(values);
      rows.firstRow = first;
      self._rows = null;
    });
    return rows;
  };

  // ------------------------------------------------------------ direct row access (live examinations)
  // During a live exam hundreds of students write at once. These helpers avoid the script lock and
  // avoid reading whole sheets. They are safe because each attempt owns its own rows: the rows are
  // created in advance, a row number is only a locator, and every read is checked against the
  // expected primary key and organisation before anything is overwritten.

  Table.prototype._loadHeader = function () {
    if (this._header) return this._header;
    var sheet = this._sheet();
    this._header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(String);
    return this._header;
  };

  /** Reads `count` rows starting at sheet row `rowNumber`. Rows of another organisation are refused. */
  Table.prototype.readAt = function (rowNumber, count) {
    var header = this._loadHeader();
    var n = count || 1;
    if (!(rowNumber >= 2)) throw new AppError('DB_BAD_LOCATOR', 'Invalid row locator');
    var values = this._sheet().getRange(rowNumber, 1, n, header.length).getValues();
    var self = this;
    return values.map(function (vals, i) {
      var obj = { __row: rowNumber + i };
      header.forEach(function (h, c) { if (h) obj[h] = fromCell(self._colDef(h), vals[c]); });
      if (self.def.orgScoped && self.orgId && obj.org_id !== self.orgId) throw new AppError('ORG_DENIED', 'This record belongs to another organisation');
      return obj;
    });
  };

  /**
   * Overwrites consecutive rows starting at `rowNumber` with `records` (full records as returned by readAt).
   * Each record must still be the one at that row: its primary key is compared with `expectedKeys`.
   */
  Table.prototype.writeAt = function (rowNumber, records, expectedKeys, actor) {
    if (this.def.log) throw new AppError('DB_APPEND_ONLY', this.sheetName + ' is append-only');
    var self = this;
    var pk = this.def.pk;
    var current = this.readAt(rowNumber, records.length);
    current.forEach(function (row, i) {
      if (row[pk] !== expectedKeys[i]) throw new AppError('DB_LOCATOR_STALE', 'Row ' + (rowNumber + i) + ' no longer holds ' + expectedKeys[i]);
    });
    var now = Utils.nowIso();
    var values = records.map(function (r, i) {
      var next = strip(r);
      next[pk] = expectedKeys[i];
      next.org_id = current[i].org_id;
      next.updated_at = now;
      next.updated_by = actor || 'system';
      next.row_version = (Number(current[i].row_version) || 0) + 1;
      return self._toValues(next);
    });
    this._sheet().getRange(rowNumber, 1, values.length, values[0].length).setValues(values);
    this._rows = null;
  };

  /**
   * Appends one record without the script lock (Sheet.appendRow is atomic). For append-only logs with
   * generated keys, where many students write at once. No duplicate check.
   */
  Table.prototype.appendRaw = function (data, actor) {
    var row = this._prepareInsert(data, actor);
    this._loadHeader();
    this._sheet().appendRow(this._toValues(row));
    this._rows = null;
    return row;
  };

  /**
   * Updates one row. `expectedVersion` (optional) gives optimistic locking: if someone else
   * saved the row in the meantime, VERSION_CONFLICT is raised and nothing is written.
   */
  Table.prototype.update = function (id, patch, actor, expectedVersion) {
    var d = this.def;
    if (d.log) throw new AppError('DB_APPEND_ONLY', this.sheetName + ' is append-only');
    if (patch && patch[d.pk] && patch[d.pk] !== id) throw new AppError('VALIDATION_FAILED', 'Primary key cannot change');
    var self = this;
    return withLock(function () {
      self._rows = null;
      var rows = self._load();
      var current = null;
      for (var i = 0; i < rows.length; i++) if (rows[i][d.pk] === id) { current = rows[i]; break; }
      if (!current) throw new AppError('NOT_FOUND', self.sheetName + ' ' + id + ' not found');
      if (d.orgScoped && self.orgId && current.org_id !== self.orgId) {
        throw new AppError('ORG_DENIED', 'This record belongs to another organisation');
      }
      if (d.orgScoped && patch && patch.org_id && patch.org_id !== current.org_id) {
        throw new AppError('ORG_DENIED', 'A record cannot be moved to another organisation');
      }
      if (expectedVersion !== undefined && expectedVersion !== null && Number(current.row_version) !== Number(expectedVersion)) {
        throw new AppError('VERSION_CONFLICT', 'This record was changed by someone else. Reload and try again.');
      }
      var next = strip(current);
      Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
      next.updated_at = Utils.nowIso();
      next.updated_by = actor || 'system';
      next.row_version = (Number(current.row_version) || 0) + 1;
      var values = self._toValues(next);
      self._sheet().getRange(current.__row, 1, 1, values.length).setValues([values]);
      self._rows = null;
      return next;
    });
  };

  // ------------------------------------------------------------ archive and reset (Phase 13A) only
  /** The raw cell values of matching rows, with the sheet header, exactly as stored (for archives). */
  Table.prototype.rawRows = function (filter) {
    var rows = this.findWithRow(filter);
    var header = this._header || this._loadHeader();
    if (!rows.length) return { header: header.slice(), rows: [] };
    var sheet = this._sheet();
    var all = sheet.getRange(1, 1, sheet.getLastRow(), header.length).getValues();
    return { header: header.slice(), rows: rows.map(function (r) { return all[r.__row - 1]; }) };
  };

  /**
   * Removes matching rows by rewriting the rows below the header (append-only logs included).
   * Used only by an approved reset, after a verified archive. Returns how many rows were removed.
   */
  Table.prototype.purge = function (filter) {
    var self = this;
    return withLock(function () {
      self._rows = null;
      var rows = self._load();
      var drop = {};
      rows.forEach(function (r) { if (self._visible(r) && matches(r, filter)) drop[r.__row] = true; });
      var n = Object.keys(drop).length;
      if (!n) return 0;
      var sheet = self._sheet();
      var header = self._header;
      var last = sheet.getLastRow();
      var values = sheet.getRange(2, 1, last - 1, header.length).getValues();
      var keep = values.filter(function (v, i) { return !drop[i + 2]; });
      var blank = header.map(function () { return ''; });
      while (keep.length < values.length) keep.push(blank.slice());
      sheet.getRange(2, 1, values.length, header.length).setValues(keep);
      self._rows = null;
      return n;
    });
  };

  /** Appends rows saved by rawRows, matching columns by name (restore). */
  Table.prototype.restoreRaw = function (savedHeader, rows) {
    if (!rows.length) return 0;
    var self = this;
    return withLock(function () {
      self._rows = null;
      var header = self._loadHeader();
      var idx = header.map(function (h) { return savedHeader.indexOf(h); });
      var values = rows.map(function (r) { return idx.map(function (i) { return i === -1 || r[i] === undefined || r[i] === null ? '' : r[i]; }); });
      var sheet = self._sheet();
      sheet.getRange(sheet.getLastRow() + 1, 1, values.length, header.length).setValues(values);
      self._rows = null;
      return values.length;
    });
  };

  // ------------------------------------------------------------ factories
  function platform() {
    var id = Config.platformFileId();
    return {
      table: function (name) {
        if (Schema.def(name).file !== 'PLATFORM') throw new AppError('DB_WRONG_FILE', name + ' is not a Platform sheet');
        return new Table(id, name, null);
      }
    };
  }

  function loadOrg(orgId) {
    if (!orgCache[orgId]) {
      var org = platform().table('ORGANIZATIONS').get(orgId);
      if (!org || org.status === 'INACTIVE') throw new AppError('ORG_NOT_FOUND', 'Organisation not found or inactive');
      orgCache[orgId] = org;
    }
    return orgCache[orgId];
  }

  function forOrg(orgId) {
    if (!orgId) throw new AppError('ORG_REQUIRED', 'No organisation in this session');
    var org = loadOrg(orgId);
    var api = {
      orgId: orgId,
      org: org,
      table: function (name) {
        var kind = Schema.def(name).file;
        if (kind === 'CORE') return new Table(org.core_file_id, name, orgId);
        if (kind === 'COMMS') return new Table(org.comms_file_id, name, orgId);
        throw new AppError('DB_WRONG_FILE', name + ' is not an organisation sheet; use exam() or platform()');
      },
      /** Tables of one examination. The exam must belong to this organisation. */
      exam: function (examId) {
        var exam = api.table('EXAMINATIONS').get(examId);
        if (!exam) throw new AppError('NOT_FOUND', 'Examination not found in this organisation');
        return {
          exam: exam,
          table: function (name) {
            var kind = Schema.def(name).file;
            if (kind === 'EXAM') return new Table(exam.exam_file_id, name, orgId);
            if (kind === 'ACTIVITY') return new Table(exam.activity_file_id, name, orgId);
            throw new AppError('DB_WRONG_FILE', name + ' is not an examination sheet');
          }
        };
      }
    };
    return api;
  }

  /**
   * Tables of an examination opened directly from file IDs the server already verified and cached
   * (used on the live-exam path to avoid re-reading the organisation and examination lists on every save).
   * Rows are still filtered and stamped by organisation.
   */
  function examFiles(orgId, examFileId, activityFileId) {
    if (!orgId) throw new AppError('ORG_REQUIRED', 'No organisation in this session');
    return {
      table: function (name) {
        var kind = Schema.def(name).file;
        if (kind === 'EXAM') return new Table(examFileId, name, orgId);
        if (kind === 'ACTIVITY') return new Table(activityFileId, name, orgId);
        throw new AppError('DB_WRONG_FILE', name + ' is not an examination sheet');
      }
    };
  }

  return {
    examFiles: examFiles,
    platform: platform,
    forOrg: forOrg,
    /** Clears per-execution caches (used by tests and after provisioning). */
    reset: function () { spreadsheetCache = {}; orgCache = {}; },
    withLock: withLock,
    _Table: Table
  };
})();

/**
 * Test harness: loads the real .gs files into a Node vm context with in-memory fakes of the
 * Apps Script services they use (SpreadsheetApp, DriveApp, CacheService, PropertiesService,
 * LockService, Utilities, MailApp, ScriptApp, Session, HtmlService, Logger).
 *
 * The fakes implement only what the code calls; a call to anything else fails loudly.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const SRC = path.resolve(__dirname, '../src/backend');

function makeServices(options) {
  options = options || {};
  const clock = { offsetMs: 0, now: () => Date.now() + clock.offsetMs };
  let idCounter = 0;
  const files = new Map(); // id -> file record { id, name, kind: 'spreadsheet'|'folder', parent, data, trashed }
  const newId = (p) => p + '_' + (++idCounter).toString(36) + crypto.randomBytes(3).toString('hex');

  // ---------------------------------------------------------------- Sheets
  class FakeRange {
    constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
    getValues() {
      const out = [];
      for (let r = 0; r < this.nr; r++) {
        const src = this.sheet.data[this.row - 1 + r] || [];
        const line = [];
        for (let c = 0; c < this.nc; c++) {
          const v = src[this.col - 1 + c];
          line.push(v === undefined ? '' : v);
        }
        out.push(line);
      }
      return out;
    }
    setValues(values) {
      if (values.length !== this.nr || values.some(v => v.length !== this.nc)) throw new Error('setValues dimension mismatch');
      for (let r = 0; r < this.nr; r++) {
        const idx = this.row - 1 + r;
        while (this.sheet.data.length <= idx) this.sheet.data.push([]);
        for (let c = 0; c < this.nc; c++) this.sheet.data[idx][this.col - 1 + c] = values[r][c];
      }
      this.sheet.writes++;
      return this;
    }
    setFontWeight() { return this; }
  }
  class FakeSheet {
    constructor(name) { this.name = name; this.data = []; this.frozen = 0; this.writes = 0; }
    getName() { return this.name; }
    getLastRow() {
      for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1;
      return 0;
    }
    getLastColumn() { return this.data.reduce((m, r) => Math.max(m, (r || []).reduce((k, v, i) => (v !== '' && v !== undefined ? i + 1 : k), 0)), 0); }
    getRange(row, col, nr, nc) {
      if (row < 1 || col < 1) throw new Error('Range must start at 1');
      return new FakeRange(this, row, col, nr || 1, nc || 1);
    }
    appendRow(values) { const r = this.getLastRow() + 1; this.getRange(r, 1, 1, values.length).setValues([values]); return this; }
    setFrozenRows(n) { this.frozen = n; }
  }
  class FakeSpreadsheet {
    constructor(rec) { this.rec = rec; }
    getId() { return this.rec.id; }
    getName() { return this.rec.name; }
    getSheetByName(n) { return this.rec.data.sheets.find(s => s.name === n) || null; }
    getSheets() { return this.rec.data.sheets.slice(); }
    insertSheet(n) { if (this.getSheetByName(n)) throw new Error('Sheet exists ' + n); const s = new FakeSheet(n); this.rec.data.sheets.push(s); return s; }
    deleteSheet(s) { this.rec.data.sheets = this.rec.data.sheets.filter(x => x !== s); }
  }
  const SpreadsheetApp = {
    create(name) {
      const rec = { id: newId('ss'), name, kind: 'spreadsheet', parent: 'root', data: { sheets: [new FakeSheet('Sheet1')] }, created: new Date(clock.now()) };
      files.set(rec.id, rec);
      return new FakeSpreadsheet(rec);
    },
    openById(id) {
      const rec = files.get(id);
      if (!rec || rec.kind !== 'spreadsheet') throw new Error('No spreadsheet ' + id);
      SpreadsheetApp.opens++;
      return new FakeSpreadsheet(rec);
    },
    opens: 0
  };

  // ---------------------------------------------------------------- Blobs
  function makeBlob(bytes, mime, name) {
    const b = typeof bytes === 'string' ? Array.from(Buffer.from(bytes, 'utf8')).map(x => (x > 127 ? x - 256 : x)) : Array.from(bytes);
    return { getBytes: () => b.slice(), getContentType: () => mime, getName: () => name || 'blob', setName: (n) => { name = n; },
      getDataAsString: () => Buffer.from(b.map(x => (x < 0 ? x + 256 : x))).toString('utf8'),
      getAs: (target) => {
        if (mime !== 'text/html' || target !== 'application/pdf') throw new Error('Blob.getAs only faked for HTML to PDF');
        const text = Buffer.from(b.map(x => (x < 0 ? x + 256 : x))).toString('utf8').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
        return makeBlob('%PDF-1.4 from html ' + text, 'application/pdf', String(name || 'file').replace(/\.html$/, '') + '.pdf');
      } };
  }

  // ---------------------------------------------------------------- Drive
  function iter(list) { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; }
  function children(parentId, kind) { return [...files.values()].filter(f => f.parent === parentId && f.kind === kind && !f.trashed); }
  function folderObj(rec) {
    return {
      getId: () => rec.id,
      getName: () => rec.name,
      createFolder: (name) => { const r = { id: newId('fo'), name, kind: 'folder', parent: rec.id }; files.set(r.id, r); return folderObj(r); },
      getFoldersByName: (name) => iter(children(rec.id, 'folder').filter(f => f.name === name).map(folderObj)),
      getFolders: () => iter(children(rec.id, 'folder').map(folderObj)),
      getFiles: () => iter([...children(rec.id, 'spreadsheet'), ...children(rec.id, 'blob')].map(fileObj)),
      createFile: (blob) => {
        const r = { id: newId('fi'), name: blob.getName(), kind: 'blob', parent: rec.id, bytes: blob.getBytes().slice(), mime: blob.getContentType() };
        files.set(r.id, r);
        return fileObj(r);
      },
      setTrashed: (t) => { rec.trashed = t; },
      moveTo: (folder) => { rec.parent = folder.getId(); }
    };
  }
  function fileObj(rec) {
    return {
      getId: () => rec.id,
      getName: () => rec.name,
      moveTo: (folder) => { rec.parent = folder.getId(); },
      setTrashed: (t) => { rec.trashed = t; },
      getBlob: () => {
        if (rec.kind !== 'blob') throw new Error('getBlob on a non-blob file is not faked');
        return makeBlob(rec.bytes, rec.mime, rec.name);
      },
      getAs: (mime) => {
        if (rec.kind === 'slides' && mime === 'application/pdf') {
          if (!rec.closed) throw new Error('Export of a presentation that was not saved and closed');
          // The fake PDF holds the text and image boxes of every slide, so tests can read what was printed.
          const pages = rec.data.slides.map(sl => sl.elements.map(e => e.image ? '[image ' + e.title + ' ' + e.image + ']' : e.text || '').filter(Boolean).join(' | '));
          return makeBlob('%PDF-1.4 slides ' + JSON.stringify(pages), 'application/pdf', rec.name + '.pdf');
        }
        if (rec.kind !== 'gdoc' || mime !== 'application/pdf') throw new Error('getAs only faked for Google Doc to PDF');
        return makeBlob(Array.from(Buffer.from('%PDF-1.4 converted from ' + rec.name)), 'application/pdf', rec.name + '.pdf');
      },
      makeCopy: (name, folder) => {
        const copy = { id: newId(rec.kind === 'blob' ? 'fi' : 'ss'), name, kind: rec.kind, parent: folder ? folder.getId() : rec.parent };
        if (rec.kind === 'blob') { copy.bytes = rec.bytes.slice(); copy.mime = rec.mime; }
        else if (rec.kind === 'slides') { copy.id = newId('sl'); copy.data = JSON.parse(JSON.stringify(rec.data)); copy.data.slides.forEach(sl => { sl.id = 's' + (++elementSeq); }); }
        else copy.data = { sheets: rec.data.sheets.map(s => { const n = new FakeSheet(s.name); n.data = JSON.parse(JSON.stringify(s.data)); return n; }) };
        files.set(copy.id, copy);
        return fileObj(copy);
      }
    };
  }
  files.set('root', { id: 'root', name: 'My Drive', kind: 'folder', parent: null });
  const Drive = {
    Files: {
      create: (meta, blob) => {
        if (meta.mimeType !== 'application/vnd.google-apps.document') throw new Error('Only conversion to Google Docs is faked');
        const r = { id: newId('gd'), name: meta.name, kind: 'gdoc', parent: (meta.parents || ['root'])[0], source: blob.getBytes() };
        files.set(r.id, r);
        return { id: r.id };
      }
    }
  };
  // ---------------------------------------------------------------- Slides (only what certificates use)
  // Styling calls (fonts, colours, borders, alignment) are accepted and ignored through a chainable stand-in.
  const chain = new Proxy(function () {}, { get: () => chain, apply: () => chain });
  let elementSeq = 0;
  function slideObj(pres, sl) {
    const el = (e) => ({
      getObjectId: () => e.id, getTitle: () => e.title || '', setTitle: (t) => { e.title = t; return el(e); },
      remove: () => { sl.elements = sl.elements.filter(x => x !== e); },
      getText: () => { if (e.text === undefined) throw new Error('not a text shape'); return { asString: () => e.text, getTextStyle: () => chain, getParagraphStyle: () => chain, setText: (t) => { e.text = t; } }; },
      replaceWithImage: (blob) => { e.image = blob.getContentType() + ':' + blob.getBytes().length; delete e.text; },
      getFill: () => chain, getBorder: () => chain
    });
    return {
      getObjectId: () => sl.id,
      getPageElements: () => sl.elements.map(el),
      getShapes: () => sl.elements.map(el),
      insertShape: (type, l, t, w, h) => { const e = { id: 'e' + (++elementSeq), shape: type }; sl.elements.push(e); return el(e); },
      insertTextBox: (text) => { const e = { id: 'e' + (++elementSeq), text }; sl.elements.push(e); return el(e); },
      replaceAllText: (find, value) => { sl.elements.forEach(e => { if (typeof e.text === 'string') e.text = e.text.split(find).join(value); }); },
      remove: () => { pres.data.slides = pres.data.slides.filter(x => x !== sl); },
      duplicate: () => { const c = JSON.parse(JSON.stringify(sl)); c.id = 's' + (++elementSeq); pres.data.slides.push(c); return slideObj(pres, c); }
    };
  }
  const SlidesApp = {
    ShapeType: { RECTANGLE: 'RECTANGLE' },
    ParagraphAlignment: { CENTER: 'CENTER' },
    openById: (id) => {
      const rec = files.get(id);
      if (!rec || rec.kind !== 'slides') throw new Error('No presentation ' + id);
      rec.closed = false;
      return {
        getId: () => rec.id,
        getSlides: () => rec.data.slides.map(sl => slideObj(rec, sl)),
        appendSlide: (slide) => {
          const src = [...files.values()].filter(f => f.kind === 'slides').flatMap(f => f.data.slides).find(x => x.id === slide.getObjectId());
          const c = JSON.parse(JSON.stringify(src)); c.id = 's' + (++elementSeq);
          rec.data.slides.push(c);
          return slideObj(rec, c);
        },
        saveAndClose: () => { rec.closed = true; }
      };
    }
  };
  const Slides = {
    Presentations: {
      create: (resource) => {
        const r = { id: newId('sl'), name: resource.title, kind: 'slides', parent: 'root', pageSize: resource.pageSize,
          data: { slides: [{ id: 's' + (++elementSeq), elements: [{ id: 'e' + (++elementSeq), text: 'Click to add title' }] }] } };
        files.set(r.id, r);
        return { presentationId: r.id };
      }
    }
  };

  const DriveApp = {
    createFolder: (name) => folderObj(files.get('root')).createFolder(name),
    getFolderById: (id) => { const r = files.get(id); if (!r || r.kind !== 'folder') throw new Error('No folder ' + id); return folderObj(r); },
    getFileById: (id) => { const r = files.get(id); if (!r) throw new Error('No file ' + id); return fileObj(r); }
  };

  // ---------------------------------------------------------------- Cache / Properties / Lock
  const cacheStore = new Map();
  const cache = {
    get: (k) => { const e = cacheStore.get(k); if (!e) return null; if (e.exp <= clock.now()) { cacheStore.delete(k); return null; } return e.v; },
    put: (k, v, ttl) => {
      if (typeof v !== 'string') throw new Error('Cache values must be strings');
      if (v.length > 100 * 1024) throw new Error('Cache value too large');
      if ((ttl || 600) > 21600) throw new Error('Cache TTL above 6 hours');
      cacheStore.set(k, { v, exp: clock.now() + (ttl || 600) * 1000 });
    },
    remove: (k) => cacheStore.delete(k),
    putAll: (map, ttl) => { Object.keys(map).forEach(k => cache.put(k, map[k], ttl)); },
    getAll: (keys) => { const out = {}; keys.forEach(k => { const v = cache.get(k); if (v !== null) out[k] = v; }); return out; },
    removeAll: (keys) => keys.forEach(k => cacheStore.delete(k)),
    _clear: () => cacheStore.clear()
  };
  const CacheService = { getScriptCache: () => cache };
  const propStore = new Map(Object.entries(options.properties || {}));
  const props = {
    getProperty: (k) => (propStore.has(k) ? propStore.get(k) : null),
    setProperty: (k, v) => { propStore.set(k, String(v)); return props; },
    deleteProperty: (k) => { propStore.delete(k); return props; },
    getProperties: () => Object.fromEntries(propStore)
  };
  const PropertiesService = { getScriptProperties: () => props };
  const lockState = { held: 0, maxHeld: 0 };
  const LockService = {
    getScriptLock: () => ({
      waitLock: () => {
        if (lockState.held > 0) throw new Error('Nested script lock: the real LockService may deadlock here');
        lockState.held++; lockState.maxHeld = Math.max(lockState.maxHeld, lockState.held);
      },
      tryLock: () => true,
      releaseLock: () => { lockState.held = Math.max(0, lockState.held - 1); }
    })
  };

  // ---------------------------------------------------------------- Utilities and the rest
  const Utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    getUuid: () => crypto.randomUUID(),
    computeDigest: (alg, text) => Array.from(crypto.createHash(alg).update(String(text), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
    formatDate: (date, tz, fmt) => {
      const d = new Date(new Date(date).getTime() + 330 * 60000); // Asia/Kolkata, UTC+05:30
      const pad = (n) => String(n).padStart(2, '0');
      if (fmt === 'yyyy-MM-dd') return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
      if (fmt === 'H') return String(d.getUTCHours());
      if (fmt === 'dd-MM-yyyy') return pad(d.getUTCDate()) + '-' + pad(d.getUTCMonth() + 1) + '-' + d.getUTCFullYear();
      throw new Error('formatDate pattern not faked: ' + fmt);
    },
    sleep: () => {},
    base64Decode: (s) => Array.from(Buffer.from(String(s), 'base64')).map(b => (b > 127 ? b - 256 : b)),
    base64Encode: (bytes) => Buffer.from(bytes.map(b => (b < 0 ? b + 256 : b))).toString('base64'),
    newBlob: (bytes, mime, name) => makeBlob(bytes, mime, name),
    zip: (blobs, name) => {
      // A readable stand-in for a ZIP: the file names and sizes, one per line.
      const listing = blobs.map(b => b.getName() + ' ' + b.getBytes().length).join('\n');
      return makeBlob('PK-FAKE\n' + listing, 'application/zip', name);
    }
  };
  const sentMail = [];
  const mail = { quota: options.mailQuota === undefined ? 100 : options.mailQuota };
  const MailApp = {
    getRemainingDailyQuota: () => mail.quota,
    sendEmail: (m) => { if (mail.quota < 1) throw new Error('Quota exceeded'); mail.quota--; sentMail.push(m); }
  };
  const triggers = [];
  const ScriptApp = {
    getService: () => ({ getUrl: () => options.webAppUrl === undefined ? 'https://script.google.com/macros/s/TEST/exec' : options.webAppUrl }),
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
    newTrigger: (handler) => {
      const spec = { handler };
      const builder = {
        timeBased: () => builder, everyHours: (n) => { spec.everyHours = n; return builder; },
        create: () => {
          const uid = 'trg_' + triggers.length;
          const t = { getHandlerFunction: () => handler, getUniqueId: () => uid, spec };
          triggers.push(t);
          return t;
        }
      };
      return builder;
    }
  };
  const users = { active: options.activeUser === undefined ? 'owner@example.invalid' : options.activeUser, effective: 'owner@example.invalid' };
  const Session = {
    getActiveUser: () => ({ getEmail: () => users.active }),
    getEffectiveUser: () => ({ getEmail: () => users.effective }),
    getScriptTimeZone: () => 'Asia/Kolkata'
  };
  const logs = [];
  const Logger = { log: (m) => logs.push(String(m)) };
  // A small stand-in for HtmlService templates: <?= x ?> (escaped), <?!= x ?> (raw) and <? code ?>.
  const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const HtmlService = {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createTemplateFromFile: (name) => {
      const src = require('fs').readFileSync(require('path').resolve(__dirname, '../src', name + '.html'), 'utf8');
      const tpl = {};
      tpl.evaluate = () => {
        let code = 'let __o = "";\n';
        const re = /<\?(!?=)?([\s\S]*?)\?>/g;
        let last = 0, m;
        while ((m = re.exec(src))) {
          code += '__o += ' + JSON.stringify(src.slice(last, m.index)) + ';\n';
          if (m[1] === '=') code += '__o += __esc(' + m[2] + ');\n';
          else if (m[1] === '!=') code += '__o += String(' + m[2] + ');\n';
          else code += m[2] + '\n';
          last = re.lastIndex;
        }
        code += '__o += ' + JSON.stringify(src.slice(last)) + '; return __o;';
        const vars = Object.assign({}, tpl);
        delete vars.evaluate;
        const html = new Function('__v', '__esc', 'with (__v) {' + code + '}')(vars, esc);
        const out = { getContent: () => html, setTitle: () => out, addMetaTag: () => out, setXFrameOptionsMode: () => out };
        return out;
      };
      return tpl;
    }
  };

  return {
    globals: { SpreadsheetApp, DriveApp, Drive, SlidesApp, Slides, CacheService, PropertiesService, LockService, Utilities, MailApp, ScriptApp, Session, Logger, HtmlService },
    inspect: { files, clock, sentMail, mail, triggers, logs, lockState, users, cacheStore }
  };
}

/** Loads every .gs file in src/backend into a fresh context. Returns { ctx, inspect }. */
function loadApp(options) {
  const services = makeServices(options);
  const realDateNow = Date.now;
  const FakeDate = class extends Date {
    constructor(...args) { if (args.length === 0) super(realDateNow() + services.inspect.clock.offsetMs); else super(...args); }
    static now() { return realDateNow() + services.inspect.clock.offsetMs; }
  };
  const ctx = vm.createContext(Object.assign({ console, JSON, Math, Date: FakeDate, Error, Object, Array, String, Number, RegExp, Boolean, parseInt, isNaN, encodeURIComponent }, services.globals));
  const fileNames = fs.readdirSync(SRC).filter(f => f.endsWith('.gs')).sort();
  fileNames.forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f }));
  return { ctx, inspect: services.inspect, run: (code) => vm.runInContext(code, ctx) };
}

/**
 * Builds a ready platform: setup done, two organisations (A and B), an organisation admin,
 * a district admin and a student in each. Returns handles and credentials.
 */
function bootPlatform(options) {
  const app = loadApp(options);
  const { ctx } = app;
  const setup = ctx.setupPlatform();
  const adminEmail = 'owner@example.invalid';
  const out = { app, ctx, inspect: app.inspect, platformAdmin: { email: adminEmail, password: setup.temporaryPassword }, orgs: {} };
  ['ALPHA', 'BETA'].forEach((code, i) => {
    const org = ctx.Organizations.createShell({ short_name: code, full_name: code + ' Test Organisation' }, 'test');
    const admin = ctx.Organizations.createStaffUser(org.org_id, { name: code + ' Admin', email: code.toLowerCase() + '@example.invalid' }, { role_code: 'ORG_ADMIN' }, 'test');
    const dAdmin = ctx.Organizations.createStaffUser(org.org_id, { name: code + ' District Admin', email: code.toLowerCase() + '.d1@example.invalid' },
      { role_code: 'DISTRICT_ADMIN', district_id: 'DST-ONE' }, 'test');
    const db = ctx.Db.forOrg(org.org_id);
    const student = db.table('STUDENTS').insert({ registration_number: code + '001', name: code + ' Student', class: '8', school_id: 'SCH-1', district_id: 'DST-ONE' }, 'test');
    const pin = '12345' + i;
    const h = ctx.Auth.hashFor(pin);
    db.table('STUDENT_CREDENTIALS').insert({ student_id: student.student_id, registration_number: student.registration_number, pin_hash: h.hash, salt: h.salt, failed_logins: 0 }, 'test');
    out.orgs[code] = { org, admin: { email: admin.user.email, password: admin.temporaryPassword }, districtAdmin: { email: dAdmin.user.email, password: dAdmin.temporaryPassword },
      student: { regNo: student.registration_number, pin, id: student.student_id } };
  });
  ctx.Db.reset();
  return out;
}

module.exports = { loadApp, bootPlatform };

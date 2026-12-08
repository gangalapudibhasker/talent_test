/**
 * Shared helpers. Named Utils to avoid clashing with Apps Script's built-in Utilities.
 */

/** Application error with a stable code that the browser can rely on. */
function AppError(code, message, detail) {
  this.name = 'AppError';
  this.code = code;
  this.message = message || code;
  this.detail = detail || null;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var Utils = (function () {
  var BASE32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1 (easy to read aloud)

  function bytesToHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
      out += (b < 16 ? '0' : '') + b.toString(16);
    }
    return out;
  }

  function sha256Hex(text) {
    return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8));
  }

  function randomHex(length) {
    var hex = '';
    while (hex.length < length) hex += Utilities.getUuid().replace(/-/g, '');
    return hex.substring(0, length);
  }

  function randomCode(length) {
    var hex = randomHex(length * 2);
    var out = '';
    for (var i = 0; i < length; i++) out += BASE32.charAt(parseInt(hex.substr(i * 2, 2), 16) % BASE32.length);
    return out;
  }

  function randomDigits(length) {
    var hex = randomHex(length * 2);
    var out = '';
    for (var i = 0; i < length; i++) out += String(parseInt(hex.substr(i * 2, 2), 16) % 10);
    return out;
  }

  /** Salted, iterated SHA-256. Apps Script has no bcrypt; iterations slow down offline guessing. */
  function hashSecret(secret, salt, iterations) {
    var n = iterations || Config.get('HASH_ITERATIONS');
    var h = sha256Hex(salt + ':' + secret);
    for (var i = 1; i < n; i++) h = sha256Hex(h + ':' + salt);
    return h;
  }

  /** Comparison that does not stop at the first different character. */
  function safeEqual(a, b) {
    a = String(a || ''); b = String(b || '');
    var diff = a.length ^ b.length;
    for (var i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  function nowIso() { return new Date().toISOString(); }

  function addMinutes(iso, minutes) { return new Date(new Date(iso).getTime() + minutes * 60000).toISOString(); }

  function isPast(iso) { return !!iso && new Date(iso).getTime() <= Date.now(); }

  /** Indian mobile numbers: stored as +91 followed by 10 digits starting 6-9. Returns null if invalid. */
  function normalizeMobile(value) {
    if (value === null || value === undefined || value === '') return null;
    var digits = String(value).replace(/[^0-9]/g, '');
    if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.substring(2);
    if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.substring(1);
    if (!/^[6-9][0-9]{9}$/.test(digits)) return null;
    return '+91' + digits;
  }

  function maskMobile(mobile) {
    if (!mobile) return '';
    var d = String(mobile).replace(/[^0-9]/g, '').slice(-10);
    return d.substring(0, 2) + '••••••' + d.substring(8);
  }

  function isValidEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());
  }

  function normalizeEmail(value) { return String(value || '').trim().toLowerCase(); }

  /** Name comparison for duplicate checks: case, spacing and punctuation ignored. */
  function normalizeName(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9ఀ-౿ऀ-ॿ]+/g, '');
  }

  function today() { return Utilities.formatDate(new Date(), Config.get('TIME_ZONE'), 'yyyy-MM-dd'); }

  return {
    newId: function (prefix) { return (prefix ? prefix + '-' : '') + randomCode(10); },
    randomToken: function () { return randomHex(64); },
    randomDigits: randomDigits,
    sha256Hex: sha256Hex,
    hashSecret: hashSecret,
    newSalt: function () { return randomHex(32); },
    safeEqual: safeEqual,
    nowIso: nowIso,
    addMinutes: addMinutes,
    isPast: isPast,
    today: today,
    normalizeMobile: normalizeMobile,
    maskMobile: maskMobile,
    isValidEmail: isValidEmail,
    normalizeEmail: normalizeEmail,
    normalizeName: normalizeName,
    clone: function (o) { return JSON.parse(JSON.stringify(o)); }
  };
})();

/**
 * Stores long text in CacheService, which allows at most 100 KB per entry, by splitting it into pieces.
 * A missing piece makes the whole value missing, so readers always fall back to the durable copy.
 */
var CacheChunks = (function () {
  var PIECE = 90000;
  function cache() { return CacheService.getScriptCache(); }
  function put(key, text, seconds) {
    var map = {}, n = Math.ceil(text.length / PIECE) || 1;
    for (var i = 0; i < n; i++) map[key + ':' + i] = text.substring(i * PIECE, (i + 1) * PIECE);
    map[key + ':n'] = String(n);
    cache().putAll(map, seconds);
  }
  function get(key) {
    var n = Number(cache().get(key + ':n'));
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + ':' + i);
    var got = cache().getAll(keys);
    var out = '';
    for (var j = 0; j < n; j++) {
      if (typeof got[keys[j]] !== 'string') return null;
      out += got[keys[j]];
    }
    return out;
  }
  function remove(key) { cache().remove(key + ':n'); }
  return { put: put, get: get, remove: remove };
})();


/**
 * Server-side sessions held in CacheService.
 *
 * The browser keeps only a random 256-bit token. The cache key is the token's SHA-256 hash,
 * so a cache dump alone cannot be replayed as a login. The organisation, roles and scope live
 * only here, on the server; nothing the browser sends can change them.
 */
var Sessions = (function () {
  var PREFIX = 'sess:';

  function cache() { return CacheService.getScriptCache(); }
  function key(token) { return PREFIX + Utils.sha256Hex(token); }

  function ttlFor(userType) {
    if (userType === 'STUDENT') return Config.get('STUDENT_SESSION_SECONDS');
    if (userType === 'PLATFORM') return Config.get('PLATFORM_SESSION_SECONDS');
    return Config.get('STAFF_SESSION_SECONDS');
  }

  /**
   * principal: { userType: 'PLATFORM'|'STAFF'|'STUDENT', userId, orgId, orgCode, name,
   *              roles: [{ role_code, exam_id, district_id, mandal_id, school_id }],
   *              permissions: [...], teacherId? }
   */
  function create(principal) {
    var token = Utils.randomToken();
    var ttl = ttlFor(principal.userType);
    var session = Utils.clone(principal);
    session.sessionId = Utils.newId('SES');
    session.createdAt = Utils.nowIso();
    session.expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    cache().put(key(token), JSON.stringify(session), ttl);
    return { token: token, session: session };
  }

  /** Returns the session for a token, or null. Extends the expiry (sliding) when it is past half-life. */
  function get(token) {
    if (!token || typeof token !== 'string' || token.length < 32) return null;
    var raw = cache().get(key(token));
    if (!raw) return null;
    var session;
    try { session = JSON.parse(raw); } catch (e) { return null; }
    var ttl = ttlFor(session.userType);
    var remainingMs = new Date(session.expiresAt).getTime() - Date.now();
    if (remainingMs <= 0) { revoke(token); return null; }
    if (remainingMs < ttl * 500) {
      session.expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      cache().put(key(token), JSON.stringify(session), ttl);
    }
    return session;
  }

  function revoke(token) {
    if (token) cache().remove(key(token));
  }

  return { create: create, get: get, revoke: revoke };
})();

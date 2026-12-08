/**
 * Audit trail. Writing an audit row must never block or break the user's action:
 * if the write fails, the entry is parked in the cache and flushed by the next job run.
 */
var Audit = (function () {
  var PENDING_KEY = 'audit:pending';

  function entryFor(session, action, entity, entityId, result, detail, requestId) {
    return {
      at: Utils.nowIso(),
      user_id: session ? session.userId : '',
      user_type: session ? session.userType : 'ANONYMOUS',
      role: session && session.roles ? session.roles.map(function (r) { return r.role_code; }).join(',') : '',
      action: action,
      entity: entity || '',
      entity_id: entityId || '',
      org_id: session && session.orgId ? session.orgId : (detail && detail.orgId) || '',
      scope: session && session.roles ? {
        district_ids: session.roles.map(function (r) { return r.district_id; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; })
      } : null,
      request_id: requestId || '',
      result: result || 'OK',
      detail: detail || null
    };
  }

  function writeEntry(entry) {
    if (entry.org_id) {
      // appendRaw: no script lock and no whole-sheet read, so audit entries never queue behind a live exam
      Db.forOrg(entry.org_id).table('AUDIT_LOGS').appendRaw(entry, entry.user_id || 'system');
    } else {
      var platformEntry = Utils.clone(entry);
      delete platformEntry.scope;
      delete platformEntry.role;
      Db.platform().table('PLATFORM_AUDIT_LOGS').appendRaw(platformEntry, entry.user_id || 'system');
    }
  }

  function park(entry) {
    try {
      var cache = CacheService.getScriptCache();
      var list = JSON.parse(cache.get(PENDING_KEY) || '[]');
      list.push(entry);
      cache.put(PENDING_KEY, JSON.stringify(list.slice(-200)), 21600);
    } catch (e) {
      console.error('Audit entry lost: ' + JSON.stringify(entry));
    }
  }

  return {
    write: function (session, action, entity, entityId, result, detail, requestId) {
      var entry = entryFor(session, action, entity, entityId, result, detail, requestId);
      try { writeEntry(entry); } catch (e) { park(entry); }
      return entry;
    },
    /** Retries parked entries. Called by jobs. Returns how many were written. */
    flushPending: function () {
      var cache = CacheService.getScriptCache();
      var list = JSON.parse(cache.get(PENDING_KEY) || '[]');
      if (!list.length) return 0;
      cache.remove(PENDING_KEY);
      var written = 0;
      list.forEach(function (e) {
        try { writeEntry(e); written++; } catch (err) { park(e); }
      });
      return written;
    }
  };
})();

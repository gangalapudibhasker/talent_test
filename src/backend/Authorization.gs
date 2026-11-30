/**
 * Permission and scope checks. Every API action declares a permission code; Router calls
 * Authz.require() before the handler runs. Record-level checks use Authz.requireRecord().
 *
 * Scope rules (role assignment -> which records it reaches, inside its own organisation only):
 *   PLATFORM_ADMIN      platform-level permissions only; no organisation data
 *   ORG_ADMIN           every record of the organisation
 *   DISTRICT_ADMIN      records whose district_id matches the assignment
 *   MANDAL_COORDINATOR  records whose mandal_id matches
 *   SCHOOL_COORDINATOR  records whose school_id matches
 *   GUIDE_TEACHER       students whose guide_teacher_id is the teacher (and their records)
 *   EVALUATOR           records of the assigned examination
 *   STUDENT             the student's own records only
 */
var Authz = (function () {
  var permissionCache = null;

  function permissionsByRole() {
    if (permissionCache) return permissionCache;
    var map = {};
    Db.platform().table('PERMISSIONS').find({ allowed: true }).forEach(function (p) {
      if (p.status === 'INACTIVE') return;
      (map[p.role_code] = map[p.role_code] || []).push(p.permission_code);
    });
    permissionCache = map;
    return map;
  }

  function permissionsFor(roleCodes) {
    var map = permissionsByRole();
    var set = {};
    (roleCodes || []).forEach(function (rc) { (map[rc] || []).forEach(function (p) { set[p] = true; }); });
    return Object.keys(set).sort();
  }

  function has(session, permission) {
    return !!session && (session.permissions || []).indexOf(permission) !== -1;
  }

  function require(session, permission) {
    if (!session) throw new AppError('AUTH_REQUIRED', 'Please sign in');
    if (!has(session, permission)) throw new AppError('PERMISSION_DENIED', 'You do not have permission for this action');
  }

  function assignmentCovers(session, a, record) {
    switch (a.role_code) {
      case 'ORG_ADMIN': return true;
      case 'DISTRICT_ADMIN': return !!record.district_id && record.district_id === a.district_id;
      case 'MANDAL_COORDINATOR': return !!record.mandal_id && record.mandal_id === a.mandal_id;
      case 'SCHOOL_COORDINATOR': return !!record.school_id && record.school_id === a.school_id;
      case 'GUIDE_TEACHER': return !!session.teacherId && record.guide_teacher_id === session.teacherId;
      case 'EVALUATOR': return !!a.exam_id && record.exam_id === a.exam_id;
      case 'STUDENT': return record.student_id === session.userId;
      default: return false;
    }
  }

  /** True if the session may see this record (organisation first, then role scope). */
  function canAccessRecord(session, record) {
    if (!session || !record) return false;
    if (session.userType === 'PLATFORM') return false;
    if (record.org_id && record.org_id !== session.orgId) return false;
    return (session.roles || []).some(function (a) { return assignmentCovers(session, a, record); });
  }

  function requireRecord(session, record) {
    if (!canAccessRecord(session, record)) throw new AppError('SCOPE_DENIED', 'This record is outside your scope');
  }

  /** Predicate for filtering lists to the caller's scope. */
  function scopeFilter(session) {
    return function (record) { return canAccessRecord(session, record); };
  }

  return {
    permissionsFor: permissionsFor,
    has: has,
    require: require,
    canAccessRecord: canAccessRecord,
    requireRecord: requireRecord,
    scopeFilter: scopeFilter,
    resetCache: function () { permissionCache = null; }
  };
})();

/**
 * Nightly backup (architecture: "Archive, backup and reset" -> scheduled backup).
 * Copies the Platform file and every organisation's Core and Comms files into
 * system/backups/<date>/, then removes dated backup folders older than the retention period.
 *
 * Per-exam Exam and Activity files are protected by the exam archive (Phase 13A), which is
 * the verified, restorable record; the nightly copy is a safety net for the shared files.
 */
var Backup = (function () {

  function backupFolder() {
    var id = Config.backupFolderId();
    if (!id) throw new AppError('BACKUP_NOT_CONFIGURED', 'Backup folder is not configured; run setup');
    return DriveApp.getFolderById(id);
  }

  function filesToCopy() {
    var list = [{ id: Config.platformFileId(), label: 'PLATFORM' }];
    Db.platform().table('ORGANIZATIONS').find({ status: 'ACTIVE' }).forEach(function (o) {
      if (o.core_file_id) list.push({ id: o.core_file_id, label: o.org_code + '-CORE' });
      if (o.comms_file_id) list.push({ id: o.comms_file_id, label: o.org_code + '-COMMS' });
    });
    return list;
  }

  function nightly(ctx) {
    var day = Utils.today();
    var parent = backupFolder();
    var existing = parent.getFoldersByName(day);
    var folder = existing.hasNext() ? existing.next() : parent.createFolder(day);
    var done = {};
    var it = folder.getFiles();
    while (it.hasNext()) done[it.next().getName()] = true;

    var processed = 0;
    var list = filesToCopy();
    for (var i = 0; i < list.length; i++) {
      if (Date.now() > ctx.deadline) return { processed: processed, cursor: String(i), done: false };
      var name = list[i].label + '-' + day;
      if (done[name]) continue;
      DriveApp.getFileById(list[i].id).makeCopy(name, folder);
      processed++;
    }
    pruneOld(parent);
    return { processed: processed, cursor: '', done: true };
  }

  function pruneOld(parent) {
    var keepDays = Config.get('BACKUP_RETENTION_DAYS');
    var cutoff = new Date(Date.now() - keepDays * 86400000);
    var folders = parent.getFolders();
    while (folders.hasNext()) {
      var f = folders.next();
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.getName());
      if (!m) continue;
      var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (d < cutoff) f.setTrashed(true);
    }
  }

  return { nightly: nightly, filesToCopy: filesToCopy };
})();

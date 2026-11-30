# Rollback

1. In Apps Script: **Deploy → Manage deployments → Edit** the web app deployment.
2. Choose the previous version number and **Deploy**. The URL stays the same.
   Terminal equivalent: `clasp deployments` to list, then `clasp deploy --deploymentId <ID> --versionNumber <previous>`.
3. In GitHub, check out the matching tag (`git checkout v0.x.y`) if you need to fix and redeploy from that point.

Schema changes are additive only (new sheets and new columns at the end), so older code keeps working
with newer spreadsheets. A code rollback never needs a data rollback.

If data itself must be restored, use the nightly copies in `TalentTest-Platform/system/backups/<date>/`
(platform, and each organisation's Core and Comms files), or an exam's verified archive once Phase 13A is built.

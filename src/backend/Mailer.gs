/**
 * Minimal mail helper for account emails (activation links, sign-in codes).
 * Bulk and student communication is the Communication module (Phase 12), with its queue and logs.
 *
 * On a personal Gmail account only 100 recipients a day are allowed (decision D1), so this never
 * throws on quota: it reports { sent: false, reason } and the caller shows the link on screen instead,
 * for the administrator to hand over another way.
 */
var Mailer = (function () {
  function send(to, subject, body) {
    if (!Utils.isValidEmail(to)) return { sent: false, reason: 'INVALID_EMAIL' };
    try {
      if (MailApp.getRemainingDailyQuota() < 1) return { sent: false, reason: 'QUOTA_EXHAUSTED' };
      MailApp.sendEmail({ to: to, subject: subject, body: body });
      return { sent: true };
    } catch (e) {
      return { sent: false, reason: 'SEND_FAILED' };
    }
  }
  return { send: send };
})();

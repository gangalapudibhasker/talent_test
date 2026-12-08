/**
 * Web app entry points. Only doGet and api are meant for the browser; every other public
 * function either guards itself (setup functions, masterTick) or is an internal object.
 */

/** Serves the single-page app. ?org=<code> opens with that organisation's branding. */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.page === 'verify') return verifyPage_(p);
  var t = HtmlService.createTemplateFromFile('frontend/Index');
  var orgCode = e && e.parameter && e.parameter.org ? String(e.parameter.org).replace(/[^A-Za-z0-9]/g, '').substring(0, 10) : '';
  t.orgCode = orgCode;
  // Activation links carry a 64-character hex token; anything else is dropped.
  var activate = e && e.parameter && e.parameter.activate ? String(e.parameter.activate) : '';
  t.activateToken = /^[0-9a-f]{64}$/.test(activate) ? activate : '';
  t.register = !!(e && e.parameter && e.parameter.register);
  t.appName = Config.get('APP_NAME');
  return t.evaluate()
    .setTitle(Config.get('APP_NAME'))
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** The single API function called by the browser through google.script.run. */
function api(action, payload, token) {
  return Router.dispatch(action, payload, token);
}

/** Template helper: <?!= include('frontend/Styles') ?> */
function include(name) {
  var allowed = ['frontend/Styles', 'frontend/JavaScript', 'frontend/CutterLogic', 'frontend/Papers', 'frontend/Exams', 'frontend/Exam', 'frontend/Activity', 'frontend/Results', 'frontend/Interviews', 'frontend/Certificates'];
  if (allowed.indexOf(name) === -1) return '';
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/** The public certificate check: server-rendered, no login, no browser script needed. */
function verifyPage_(p) {
  var t = HtmlService.createTemplateFromFile('frontend/Verify');
  var result;
  try { result = CertificateVerification.lookup({ t: p.t, no: p.no }); } catch (err) { result = { found: false, error: true }; }
  t.result = result;
  t.query = String(p.no || '').substring(0, 40);
  t.appName = Config.get('APP_NAME');
  t.selfUrl = Config.webAppUrl();
  return t.evaluate().setTitle('Certificate verification').addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}


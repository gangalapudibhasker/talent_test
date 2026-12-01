/**
 * Allow-list HTML sanitiser for question stems, options and explanations.
 *
 * Kept: b, strong, i, em, u, sub, sup, br, p, div, span, ul, ol, li, table, thead, tbody, tr, th, td.
 * Attributes kept: colspan and rowspan on table cells (numbers only). Everything else is dropped.
 * script, style, iframe, object, embed, svg, math and template elements are removed with their content.
 * Other unknown tags are removed but their text is kept. Text is re-escaped, so the output can be
 * inserted into a page safely. Maths is written as text between \( \) or \[ \] and rendered by KaTeX in the browser.
 * Images are never inline: a question carries an image_file_id that is served after a permission check.
 */
var Sanitize = (function () {
  var ALLOWED = { b: 1, strong: 1, i: 1, em: 1, u: 1, sub: 1, sup: 1, br: 1, p: 1, div: 1, span: 1, ul: 1, ol: 1, li: 1,
    table: 1, thead: 1, tbody: 1, tr: 1, th: 1, td: 1 };
  var VOID = { br: 1 };
  var DROP_WITH_CONTENT = { script: 1, style: 1, iframe: 1, object: 1, embed: 1, svg: 1, math: 1, template: 1, noscript: 1, textarea: 1, select: 1 };

  function escapeText(t) {
    return String(t).replace(/&(?!(?:[a-zA-Z]{2,8}|#\d{1,6}|#x[0-9a-fA-F]{1,6});)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function cleanAttributes(tag, attrText) {
    if (tag !== 'td' && tag !== 'th') return '';
    var out = '';
    var re = /\b(colspan|rowspan)\s*=\s*["']?(\d{1,2})["']?/gi, m;
    while ((m = re.exec(attrText || ''))) out += ' ' + m[1].toLowerCase() + '="' + m[2] + '"';
    return out;
  }

  function html(input, maxLength) {
    var s = String(input === null || input === undefined ? '' : input);
    if (maxLength && s.length > maxLength) throw new AppError('VALIDATION_FAILED', 'Text is too long (more than ' + maxLength + ' characters)');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    var out = '', stack = [], dropDepth = 0, dropTag = null;
    var re = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)|(<)/g, m;
    while ((m = re.exec(s))) {
      if (m[4] !== undefined || m[5] !== undefined) {
        if (!dropDepth) out += escapeText(m[4] !== undefined ? m[4] : '<');
        continue;
      }
      var closing = m[1] === '/', tag = m[2].toLowerCase(), attrs = m[3];
      if (dropDepth) {
        if (tag === dropTag) dropDepth += closing ? -1 : 1;
        continue;
      }
      if (DROP_WITH_CONTENT[tag]) {
        if (!closing && !/\/\s*$/.test(attrs)) { dropDepth = 1; dropTag = tag; }
        continue;
      }
      if (!ALLOWED[tag]) continue;
      if (VOID[tag]) { if (!closing) out += '<br>'; continue; }
      if (closing) {
        var idx = stack.lastIndexOf(tag);
        if (idx === -1) continue;
        while (stack.length > idx) out += '</' + stack.pop() + '>';
      } else {
        out += '<' + tag + cleanAttributes(tag, attrs) + '>';
        stack.push(tag);
      }
    }
    while (stack.length) out += '</' + stack.pop() + '>';
    return out;
  }

  /**
   * Plain text: tags removed and trimmed, not escaped. Plain fields (subject, topic, names) are always
   * shown with textContent in the browser, so escaping here would display "&amp;" instead of "&".
   */
  function text(input, maxLength) {
    var s = String(input === null || input === undefined ? '' : input).replace(/<[^>]*>/g, '').trim();
    if (maxLength && s.length > maxLength) throw new AppError('VALIDATION_FAILED', 'Text is too long (more than ' + maxLength + ' characters)');
    return s;
  }

  return { html: html, text: text };
})();

/**
 * Examination titles (architecture: "Creating an examination: dynamic title").
 * Full examination management arrives with Phases 5 and 6; the title rules are needed from Phase 3
 * because organisation setup and the registration form preview them.
 *
 *   English: {Organisation full name} Talent Test {Academic year}
 *   Telugu:  {Telugu name} టాలెంట్ టెస్ట్ {Academic year}     (only if the organisation has a Telugu name)
 *   Hindi:   {Hindi name} प्रतिभा परीक्षा {Academic year}      (only if the organisation has a Hindi name)
 *
 * The academic year is always entered per exam; it is never stored in code or presets.
 */
var Titles = (function () {
  var SUFFIX = { en: 'Talent Test', te: 'టాలెంట్ టెస్ట్', hi: 'प्रतिभा परीक्षा' };

  /** Accepts "YYYY-YY" or "YYYY–YY" where YY is the next year; returns it with an en dash. */
  function normalizeAcademicYear(value) {
    var m = /^\s*(\d{4})\s*[-–\/]\s*(\d{2})\s*$/.exec(String(value || ''));
    if (!m) throw new AppError('VALIDATION_FAILED', 'Academic year must look like YYYY–YY');
    var first = Number(m[1]);
    if ((first + 1) % 100 !== Number(m[2])) throw new AppError('VALIDATION_FAILED', 'The second year must follow the first');
    return m[1] + '–' + m[2];
  }

  function generate(org, academicYear) {
    var year = normalizeAcademicYear(academicYear);
    return {
      en: org.full_name + ' ' + SUFFIX.en + ' ' + year,
      te: org.full_name_te ? org.full_name_te + ' ' + SUFFIX.te + ' ' + year : '',
      hi: org.full_name_hi ? org.full_name_hi + ' ' + SUFFIX.hi + ' ' + year : '',
      academicYear: year
    };
  }

  /**
   * The title to use: an administrator's own wording if they edited it, otherwise the generated one.
   * Once the exam is published (title_locked_at set), the stored final title is returned unchanged.
   */
  function effective(exam, org) {
    if (exam.title_locked_at && exam.title_final) return exam.title_final;
    if (exam.title_custom) return exam.title_custom;
    return generate(org, exam.academic_year).en;
  }

  return { generate: generate, effective: effective, normalizeAcademicYear: normalizeAcademicYear };
})();

#!/usr/bin/env node
/**
 * Branding lint (architecture: "How headings follow the organisation").
 * Fails if any file in src/ names a specific organisation or subject, or hardcodes an academic year.
 * Organisation names live only in seed data (src/backend/SeedData.gs, generated) and the database.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const ALLOWED_FILES = new Set([path.join(SRC, 'backend/SeedData.gs')]);

const FORBIDDEN = [
  /\bAPMF\b/i,
  /Mathematics/i,
  /Biolog(y|ical)/i,
  /Physical Science/i,
  /Andhra Pradesh/i,
  /Teachers? Forum/i,
  /Gurukul/i,
  /Model School/i,
  /\b20\d\d\s*[–-]\s*\d\d\b/ // an academic year such as 2026-27
];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

const problems = [];
walk(SRC).filter(f => !ALLOWED_FILES.has(f)).forEach(file => {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    FORBIDDEN.forEach(re => {
      if (re.test(line)) problems.push(path.relative(ROOT, file) + ':' + (i + 1) + '  matches ' + re + '  ->  ' + line.trim().slice(0, 100));
    });
  });
});

if (problems.length) {
  console.error('Branding lint failed. Organisation, subject and year names must come from the database:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log('Branding lint passed: no organisation, subject or academic-year names in src/.');

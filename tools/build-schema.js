#!/usr/bin/env node
/**
 * Generates, from database/schema.src.js and database/seed/*.json:
 *   database/schema.json
 *   src/backend/SchemaData.gs   (runtime schema)
 *   src/backend/SeedData.gs     (runtime seed data: roles, permissions, presets)
 *   DATABASE_SCHEMA.md
 *
 * Run: npm run build:schema   (also run automatically by npm test)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { SHEETS, STANDARD_COLUMNS, LOG_COLUMNS, SCHEMA_VERSION } = require(path.join(ROOT, 'database/schema.src.js'));
const roles = JSON.parse(fs.readFileSync(path.join(ROOT, 'database/seed/roles.json'), 'utf8'));
const presets = JSON.parse(fs.readFileSync(path.join(ROOT, 'database/seed/org_presets.json'), 'utf8'));

const FILE_KINDS = {
  PLATFORM: 'One spreadsheet for the whole platform. Never reset.',
  CORE: 'One spreadsheet per organisation.',
  COMMS: 'One spreadsheet per organisation.',
  EXAM: 'One spreadsheet per examination.',
  ACTIVITY: 'One spreadsheet per examination.'
};

function parseColumn(spec) {
  let s = spec;
  let required = false;
  if (s.endsWith('!')) { required = true; s = s.slice(0, -1); }
  const [name, type] = s.split(':');
  return { name, type: type || 'string', required };
}

function build() {
  const errors = [];
  const names = new Set();
  const schema = { version: SCHEMA_VERSION, generatedFrom: 'database/schema.src.js', fileKinds: FILE_KINDS, sheets: {} };

  for (const sheet of SHEETS) {
    if (names.has(sheet.name)) errors.push('Duplicate sheet name: ' + sheet.name);
    names.add(sheet.name);
    if (!FILE_KINDS[sheet.file]) errors.push(sheet.name + ': unknown file kind ' + sheet.file);
    const orgScoped = sheet.orgScoped !== false && sheet.file !== 'PLATFORM';
    const extra = sheet.log ? LOG_COLUMNS : STANDARD_COLUMNS;
    const columns = sheet.columns.concat(extra).map(parseColumn);
    const colNames = columns.map(c => c.name);
    const dup = colNames.filter((c, i) => colNames.indexOf(c) !== i);
    if (dup.length) errors.push(sheet.name + ': duplicate columns ' + dup.join(', '));
    if (!colNames.includes(sheet.pk)) errors.push(sheet.name + ': primary key ' + sheet.pk + ' is not a column');
    if (orgScoped && !colNames.includes('org_id')) errors.push(sheet.name + ': org-scoped sheet has no org_id column');
    schema.sheets[sheet.name] = {
      file: sheet.file, pk: sheet.pk, prefix: sheet.prefix || null, log: !!sheet.log, orgScoped,
      about: sheet.about || '', columns
    };
  }
  if (errors.length) {
    console.error('Schema errors:\n  ' + errors.join('\n  '));
    process.exit(1);
  }
  return schema;
}

function buildSeed() {
  const roleRows = roles.roles.map(r => Object.assign({ is_system: true }, r));
  const permissionRows = [];
  Object.keys(roles.permissions).forEach(roleCode => {
    roles.permissions[roleCode].forEach(code => permissionRows.push({ role_code: roleCode, permission_code: code, allowed: true }));
  });
  const presetRows = presets.presets.map((p, i) => Object.assign({ sort_order: i + 1, active: true, is_other_option: !!p.is_other_option }, p));
  return { roles: roleRows, permissions: permissionRows, presets: presetRows };
}

function writeGs(file, header, varName, data) {
  const body = '/* eslint-disable */\n' + header + '\nvar ' + varName + ' = ' + JSON.stringify(data, null, 1) + ';\n';
  fs.writeFileSync(path.join(ROOT, file), body);
}

function writeMarkdown(schema) {
  const lines = [];
  lines.push('# Database schema', '');
  lines.push('Generated from `database/schema.src.js` by `tools/build-schema.js`. Do not edit by hand.', '');
  const kinds = Object.keys(FILE_KINDS);
  const total = Object.keys(schema.sheets).length;
  lines.push('**' + total + ' sheets** in five kinds of spreadsheet file.', '');
  lines.push('| File kind | Sheets | Meaning |', '| --- | --- | --- |');
  kinds.forEach(k => {
    const n = Object.values(schema.sheets).filter(s => s.file === k).length;
    lines.push('| ' + k + ' | ' + n + ' | ' + FILE_KINDS[k] + ' |');
  });
  lines.push('', '## Conventions', '');
  lines.push('- Row 1 is the header; code reads columns by name, never by letter.');
  lines.push('- Primary keys are prefixed random IDs (for example `STU-7K2M9QX4PL`). Row numbers are never identifiers.');
  lines.push('- Operational sheets carry `created_at`, `created_by`, `updated_at`, `updated_by`, `row_version`, `status`. `row_version` gives optimistic locking.');
  lines.push('- Log sheets are append-only and carry only `created_at`, `created_by`.');
  lines.push('- Every sheet outside PLATFORM carries `org_id`; `Db.forOrg()` filters every read and stamps every write with the session organisation.');
  lines.push('- Required columns are marked with a tick.', '');
  kinds.forEach(k => {
    lines.push('## ' + k + ' file', '', FILE_KINDS[k], '');
    Object.keys(schema.sheets).filter(n => schema.sheets[n].file === k).forEach(n => {
      const s = schema.sheets[n];
      lines.push('### ' + n, '', s.about + (s.log ? ' (append-only)' : ''), '');
      lines.push('Primary key: `' + s.pk + '`' + (s.prefix ? ' (prefix `' + s.prefix + '`)' : '') + (s.orgScoped ? ' · organisation-scoped' : ''), '');
      lines.push('| Column | Type | Required |', '| --- | --- | --- |');
      s.columns.forEach(c => lines.push('| ' + c.name + ' | ' + c.type + ' | ' + (c.required ? '✓' : '') + ' |'));
      lines.push('');
    });
  });
  fs.writeFileSync(path.join(ROOT, 'DATABASE_SCHEMA.md'), lines.join('\n'));
}

const schema = build();
const seed = buildSeed();
fs.writeFileSync(path.join(ROOT, 'database/schema.json'), JSON.stringify(schema, null, 2));
writeGs('src/backend/SchemaData.gs', '/** GENERATED by tools/build-schema.js from database/schema.src.js. Do not edit. */', 'SCHEMA', schema);
writeGs('src/backend/SeedData.gs', '/** GENERATED by tools/build-schema.js from database/seed/*.json. Do not edit. Seed data only. */', 'SEED', seed);
writeMarkdown(schema);
console.log('Schema built: ' + Object.keys(schema.sheets).length + ' sheets, ' + seed.permissions.length + ' permission rows, ' + seed.presets.length + ' presets.');

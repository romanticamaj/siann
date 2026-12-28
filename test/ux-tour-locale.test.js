'use strict';

// The nightly runs app/test/e2e/ux-tour.spec.ts in en, zh-Hant and zh-Hans
// (.github/workflows/nightly.yml), so an assertion on catalog text has to go
// through translator(LOCALE)(key): a literal English catalog string passes in
// en and fails in the two Chinese locales (m5c-ui-inserts, fix round 2: the
// Inserts tour asserted 'Recently used'). This scans the tour's text
// assertions for a literal equal to an English catalog string.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOUR = path.join(ROOT, 'app', 'test', 'e2e', 'ux-tour.spec.ts');
const I18N = path.join(ROOT, 'app', 'src', 'renderer', 'i18n');

// key -> string, for the plain-string entries of one catalog file.
function catalog(file) {
  const entries = new Map();
  const re = /^\s*'([^']+)':\s*'((?:[^'\\]|\\.)*)',?\s*$/gm;
  for (const m of fs.readFileSync(path.join(I18N, file), 'utf8').matchAll(re)) entries.set(m[1], m[2].replace(/\\(.)/g, '$1'));
  return entries;
}

// English string -> key, for the strings a Chinese catalog words differently
// (a name such as 'ASIO' reads the same in every locale and may stay literal).
function catalogStrings() {
  const en = catalog('en.ts');
  const others = [catalog('zh-Hant.ts'), catalog('zh-Hans.ts')];
  const values = new Map();
  for (const [key, text] of en) if (others.some((c) => c.get(key) !== text)) values.set(text, key);
  return values;
}

test('the English catalog parses into strings', () => {
  const values = catalogStrings();
  assert.ok(values.size > 100, `only ${values.size} catalog strings read from en.ts`);
  assert.equal(values.get('Recently used'), 'picker.recent');
  assert.equal(values.has('ASIO'), false);
});

test('the UX tour asserts no catalog text as an English literal', () => {
  const values = catalogStrings();
  const lines = fs.readFileSync(TOUR, 'utf8').split(/\r?\n/);
  const offenders = [];
  const re = /\.(?:not\.)?to(?:Have|Contain)Text\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g;
  lines.forEach((line, i) => {
    for (const m of line.matchAll(re)) {
      const key = values.get(m[2]);
      if (key) offenders.push(`ux-tour.spec.ts:${i + 1}: '${m[2]}' is ${key}; assert translator(LOCALE)('${key}')`);
    }
  });
  assert.deepEqual(offenders, []);
});

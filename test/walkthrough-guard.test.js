'use strict';

// m5b-cubase-walkthrough, acceptance 3: the walkthrough passes in en, zh-Hant
// and zh-Hans because it finds controls by role, test id and data attributes,
// never by text. This guard reads the spec and its helper: no text locator,
// no accessible-name filter, no message catalog, and no assertion of a
// control's text against a word.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const E2E = path.join(__dirname, '..', 'app', 'test', 'e2e');
const FILES = ['cubase-walkthrough.spec.ts', path.join('support', 'walkthrough.ts')];

// Each rule: a pattern that must not occur, and why.
const RULES = [
  [/\bgetBy(Text|Label|Title|Placeholder|AltText)\s*\(/, 'a text locator'],
  [/\bhasText\s*:/, 'a hasText filter'],
  [/\bhasNotText\s*:/, 'a hasNotText filter'],
  [/getByRole\([^)]*\bname\s*:/, 'a role filtered by its accessible name'],
  [/from\s+['"][^'"]*\/i18n\/[^'"]*['"]/, 'a message catalog import'],
  [/\btranslator\s*\(/, 'a translator'],
  [/\bto(Have|Contain)Text\(\s*(['"`])[^'"`]*[A-Za-z㐀-鿿]/, 'a text assertion against words'],
  [/['"`]text\s*=|:has-text\(|:text\(/, 'a text selector'],
];

function problems(source) {
  const found = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    for (const [re, why] of RULES) if (re.test(line)) found.push(`${i + 1}: ${why}: ${line.trim()}`);
  });
  return found;
}

for (const file of FILES) {
  test(`${file} finds no control by its text`, () => {
    const full = path.join(E2E, file);
    assert.ok(fs.existsSync(full), `${file} exists`);
    assert.deepEqual(problems(fs.readFileSync(full, 'utf8')), []);
  });
}

test('self-check: the guard catches each kind of text locator and lets ids, roles and patterns through', () => {
  const bad = [
    "await page.getByText('Record').click();",
    "page.locator('button', { hasText: 'Save' });",
    "page.getByRole('button', { name: 'Merge' });",
    "import { en } from '../../src/renderer/i18n/en';",
    "const t = translator('en');",
    "await expect(button).toHaveText('Approve 2 of 3');",
    "await expect(row).toContainText('录音');",
    "page.locator('text=Save');",
  ];
  for (const line of bad) assert.equal(problems(line).length, 1, line);
  const good = [
    "await page.getByTestId('transport-record').click();",
    "page.getByTestId('step-2').getByRole('checkbox').uncheck();",
    "await expect(primary).toHaveText(/2\\D+3/);",
    "await expect(page.getByTestId('transport-tempo')).toHaveText(/^240\\.00$/);",
    "await expect(page.getByTestId('clip-count')).toHaveText('3');",
    "// getByText would not survive a locale change",
  ];
  for (const line of good) assert.deepEqual(problems(line), [], line);
});

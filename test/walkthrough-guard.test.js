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

// Acceptance 1, UR-12 and UI redesign 10.11, 27: the window is driven by key
// presses and pointer gestures only, plus the entry points decision 27 lists
// (the application menu, the native dialogs, the OS drop through CDP, the
// native <select> lists, quit and relaunch). Each rule: a pattern that must
// not occur, and why.
const SELECTS = ['setup-output', 'setup-input', 'inspector-input'];
const INPUT_RULES = [
  [/\bdispatchEvent\s*\(/, 'a synthetic DOM event'],
  [/new\s+(Drag|Mouse|Pointer|Keyboard|Input|Wheel)Event\s*\(/, 'a constructed input event'],
  [/\.focus\s*\(\s*\)/, 'a programmatic focus'],
  [/\.blur\s*\(\s*\)/, 'a programmatic blur'],
  [/\b(dragMediaRow|placeMedia)\b/, 'the Media tab drag built from synthetic events (use pointerDragMediaRow)'],
  [/\.fill\s*\(/, 'a value set without typing it'],
  [/(?<!keyboard)\.(type|pressSequentially)\s*\(/, 'text typed into a locator, which focuses it first'],
  [/(?<!keyboard)\.press\s*\(/, 'a key pressed on a locator, which focuses it first'],
  [/\.(setInputFiles|setChecked|selectText|dispatchEvent)\s*\(/, 'a value set without a gesture'],
];

function selectProblems(line) {
  if (!/\bselectOption\s*\(/.test(line)) return [];
  const ok = SELECTS.some((id) => line.includes(`getByTestId('${id}').selectOption(`));
  return ok ? [] : ['a <select> that decision 27 does not list'];
}

function inputProblems(source) {
  const found = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    for (const [re, why] of INPUT_RULES) if (re.test(line)) found.push(`${i + 1}: ${why}: ${line.trim()}`);
    for (const why of selectProblems(line)) found.push(`${i + 1}: ${why}: ${line.trim()}`);
  });
  return found;
}

for (const file of FILES) {
  test(`${file} drives the window by keys and pointer gestures only`, () => {
    assert.deepEqual(inputProblems(fs.readFileSync(path.join(E2E, file), 'utf8')), []);
  });
}

test('the walkthrough\'s Media tab drag is a mouse drag', () => {
  const toolbar = fs.readFileSync(path.join(E2E, 'support', 'toolbar.ts'), 'utf8');
  const body = /export async function pointerDragMediaRow\([\s\S]*?\n\}/.exec(toolbar);
  assert.ok(body, 'toolbar.ts exports pointerDragMediaRow');
  assert.deepEqual(inputProblems(body[0]), []);
  assert.match(body[0], /page\.mouse\.down\(\)/);
  assert.match(body[0], /page\.mouse\.up\(\)/);
  assert.doesNotMatch(body[0], /\bevaluate\s*\(/);
});

// Decision 27, "Order and reading": cycle, the metronome and the count-in are
// asserted by what the engine does, not only by their buttons' aria-pressed.
function method(source, name) {
  const found = new RegExp(`\\n  async ${name}\\(\\): Promise<void> \\{[\\s\\S]*?\\n  \\}\\r?\\n`).exec(source);
  assert.ok(found, `walkthrough.ts has ${name}()`);
  return found[0];
}

test('D reads cycle and the metronome from the engine and hears them, and D and F hear the count-in', () => {
  const source = fs.readFileSync(path.join(E2E, 'support', 'walkthrough.ts'), 'utf8');
  const d = method(source, 'd');
  assert.match(d, /\(await this\.status\(\)\)\.cycle\)\.toBe\(true\)/, 'cycle on in engine.status');
  assert.match(d, /\(await this\.status\(\)\)\.cycle\)\.toBe\(false\)/, 'cycle off in engine.status');
  assert.match(d, /\.click as \{ enabled: boolean \}\)\.enabled\)\.toBe\(true\)/, 'the click on in engine.status');
  assert.match(d, /\.click as \{ enabled: boolean \}\)\.enabled\)\.toBe\(false\)/, 'the click off in engine.status');
  assert.match(d, /await this\.cycleWraps\(/, 'the playhead wraps at the right locator');
  assert.match(d, /await this\.clickHeard\(/, 'the click heard on the loopback');
  assert.match(d, /await this\.countInHeard\(/, 'the count-in of D heard');
  assert.match(method(source, 'f'), /await this\.countInHeard\(/, 'the count-in of F heard');
});

test('self-check: the input guard catches each non-gesture and lets keys, clicks and the listed selects through', () => {
  const bad = [
    "row.dispatchEvent(new DragEvent('dragstart', { bubbles: true }));",
    "await this.page.getByTestId('zone-project').focus();",
    "await dragMediaRow(page, hotMedia, at);",
    "await field.fill(TEMPO);",
    "await field.press('Enter');",
    "await page.getByTestId('grid-select').selectOption('bar');",
  ];
  for (const line of bad) assert.ok(inputProblems(line).length >= 1, line);
  const good = [
    "await page.keyboard.press('F6');",
    "await page.keyboard.type('240');",
    "await page.mouse.click(x, y);",
    "await page.getByTestId('transport-record').click({ force: true });",
    "await page.getByTestId('inspector-input').selectOption('m0');",
    "await pointerDragMediaRow(page, hotMedia, at);",
    "await expect(zone).toBeFocused();",
  ];
  for (const line of good) assert.deepEqual(inputProblems(line), [], line);
});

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

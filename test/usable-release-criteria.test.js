'use strict';

// The criteria table of the UI redesign spec's section "Usable release"
// (m5b-cubase-walkthrough, acceptance 5): every row of A to I names, in its
// Proof column, the tests that prove it, in one form: a backticked repository
// path, optionally followed by `>` and the title of a test or test step of that
// file in double quotes. A backticked word without a slash is a gate or a CI
// job and is not checked. The test fails when a row is missing, a named file
// does not exist, or a named title is no longer a test of its file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SPEC = path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-11-13-siann-ui-redesign.md');
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];

// The rows of the first table after the heading "Usable release": letter -> Proof cell.
function criteriaRows(markdown) {
  const text = markdown.replace(/\r\n/g, '\n');
  const heading = text.search(/^### Usable release\b.*$/m);
  if (heading < 0) return new Map();
  const lines = text.slice(heading).split('\n');
  const start = lines.findIndex((line) => /^\|.*\|\s*Proof\s*\|\s*$/.test(line));
  const rows = new Map();
  if (start < 0) return rows;
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    rows.set(cells[0], cells[cells.length - 1]);
  }
  return rows;
}

// The files and titles one Proof cell names.
function proofRefs(cell) {
  const refs = [];
  for (const [, token, title] of cell.matchAll(/`([^`]+)`(?:\s*>\s*"([^"]+)")?/g)) {
    if (!token.includes('/')) continue;
    refs.push({ file: token, title: title ?? null });
  }
  // A further `> "title"` after the first one names another test of the same file.
  for (const [, token, more] of cell.matchAll(/`([^`]+)`\s*>\s*"[^"]+"((?:\s*and\s*>\s*"[^"]+")+)/g)) {
    for (const [, title] of more.matchAll(/>\s*"([^"]+)"/g)) refs.push({ file: token, title });
  }
  return refs;
}

// Titles of the tests and test steps in a source file: the first string
// argument of test(...), test.step(...) and their .only / .skip / .serial forms.
function testTitles(source) {
  const titles = new Set();
  const re = /\b(?:test|it)(?:\.(?:step|only|skip|fixme|serial))*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const [, , raw] of source.matchAll(re)) titles.add(raw.replace(/\\(.)/g, '$1'));
  return titles;
}

// Problems with a criteria table: one line each.
function checkCriteria(markdown, root = ROOT) {
  const problems = [];
  const rows = criteriaRows(markdown);
  for (const letter of LETTERS) {
    const cell = rows.get(letter);
    if (cell === undefined) {
      problems.push(`row ${letter} is missing`);
      continue;
    }
    const refs = proofRefs(cell);
    if (refs.length === 0) {
      problems.push(`row ${letter} names no backticked repository file`);
      continue;
    }
    for (const { file, title } of refs) {
      const full = path.join(root, file);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        problems.push(`row ${letter}: ${file} does not exist`);
        continue;
      }
      if (title !== null && !testTitles(fs.readFileSync(full, 'utf8')).has(title)) {
        problems.push(`row ${letter}: ${file} has no test or test step "${title}"`);
      }
    }
  }
  return problems;
}

test('every criterion A to I names tests that exist', () => {
  const problems = checkCriteria(fs.readFileSync(SPEC, 'utf8'));
  assert.deepEqual(problems, []);
});

test('the walkthrough proves B to G, one test per criterion', () => {
  const rows = criteriaRows(fs.readFileSync(SPEC, 'utf8'));
  for (const letter of ['B', 'C', 'D', 'E', 'F', 'G']) {
    const refs = proofRefs(rows.get(letter) ?? '');
    const walk = refs.find((r) => r.file === 'app/test/e2e/cubase-walkthrough.spec.ts');
    assert.ok(walk && walk.title && walk.title.startsWith(`${letter}: `), `row ${letter} names the walkthrough's test "${letter}: ..."`);
  }
});

test('self-check: a missing row, a missing file and a missing test are each reported', () => {
  const table = (proofs) => [
    '### Usable release — criteria A to I (M5b)',
    '',
    '| | Criterion | Features | Proof |',
    '|---|---|---|---|',
    ...proofs.map(([letter, proof]) => `| ${letter} | x | \`feature\` | ${proof} |`),
    '',
  ].join('\r\n');
  const good = LETTERS.map((l) => [l, '`test/usable-release-criteria.test.js` > "every criterion A to I names tests that exist"; gate `x`']);
  assert.deepEqual(checkCriteria(table(good)), []);

  const missingTest = good.map(([l, p]) => [l, l === 'E' ? '`test/usable-release-criteria.test.js` > "a test that is gone"' : p]);
  assert.deepEqual(checkCriteria(table(missingTest)), ['row E: test/usable-release-criteria.test.js has no test or test step "a test that is gone"']);

  const missingFile = good.map(([l, p]) => [l, l === 'B' ? '`app/test/e2e/no-such.spec.ts` > "B: x"' : p]);
  assert.deepEqual(checkCriteria(table(missingFile)), ['row B: app/test/e2e/no-such.spec.ts does not exist']);

  assert.deepEqual(checkCriteria(table(good.filter(([l]) => l !== 'H'))), ['row H is missing']);

  const prose = good.map(([l, p]) => [l, l === 'C' ? 'Walkthrough step C' : p]);
  assert.deepEqual(checkCriteria(table(prose)), ['row C names no backticked repository file']);
});

test('self-check: titles are read from test and test.step calls only', () => {
  const titles = testTitles([
    "test('plain', async () => {});",
    'test.describe.serial(`en-US`, () => {',
    "  test('B: it\\'s here', async () => { await test.step(\"a step\", async () => {}); });",
    '});',
    "const label = 'not a test';",
  ].join('\n'));
  assert.ok(titles.has('plain'));
  assert.ok(titles.has("B: it's here"));
  assert.ok(titles.has('a step'));
  assert.ok(!titles.has('not a test'));
});

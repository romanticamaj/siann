'use strict';

// docs/harness/agent-rules.md, "Windows working tree": the working tree is CRLF
// (core.autocrlf=true) and the repository is LF. A file committed with CR bytes
// in its blob rewrites every one of its lines in the diff, hides the real change
// and conflicts with every other branch that edits it. The renderer's sources
// (the catalogs above all, which every UI feature edits) are LF in the index.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function trackedEol(paths) {
  try {
    return execFileSync('git', ['ls-files', '--eol', '--', ...paths], { cwd: ROOT, encoding: 'utf8' });
  } catch {
    return null;
  }
}

test('the renderer sources and styles are LF in the index, with no CR byte', (t) => {
  const out = trackedEol(['app/src', 'app/renderer']);
  if (out === null) {
    t.skip('not a git checkout');
    return;
  }
  const rows = out.split('\n').filter(Boolean).map((line) => {
    const [info, file] = line.split('\t');
    return { index: info.split(/\s+/)[0], file };
  });
  const sources = rows.filter(({ file }) => /\.(ts|tsx|css|html|json)$/.test(file));
  assert.ok(sources.some(({ file }) => file === 'app/src/renderer/i18n/en.ts'), 'the scan finds the catalogs');
  const bad = sources.filter(({ index }) => index !== 'i/lf' && index !== 'i/none');
  assert.deepEqual(bad.map(({ index, file }) => `${index} ${file}`), []);
});

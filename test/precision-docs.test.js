'use strict';

// m6a-precision (architecture spec, "Automation", "Precision contract", M6a
// amendments 4). The engine answers features.automation.precision from one
// constant, kAutomationPrecision in native/libs/host_api/include/siann/host/
// precision.hpp; docs/schemas/protocol-plugins-v0.md shows users and agents the
// same table under "Automation precision". Both are read as text, with no build,
// and must list the same rows in the same order.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HEADER = 'native/libs/host_api/include/siann/host/precision.hpp';
const DOC = 'docs/schemas/protocol-plugins-v0.md';

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

// [[target, precision], ...] from the constant's initializer.
function engineRows(text) {
  const start = text.indexOf('kAutomationPrecision');
  assert.ok(start >= 0, `${HEADER} defines kAutomationPrecision`);
  const end = text.indexOf(';', start);
  const body = text.slice(start, end);
  return [...body.matchAll(/\{\s*"([a-z0-9]+)"\s*,\s*"([a-z]+)"\s*\}/g)].map((m) => [m[1], m[2]]);
}

// [[target, precision], ...] from the doc's table under "## Automation precision".
function docRows(text) {
  const start = text.indexOf('## Automation precision');
  assert.ok(start >= 0, `${DOC} has a section "Automation precision"`);
  const next = text.indexOf('\n## ', start + 1);
  const section = text.slice(start, next < 0 ? undefined : next);
  return [...section.matchAll(/^\|\s*`([a-z0-9]+)`\s*\|\s*`([a-z]+)`\s*\|\s*$/gm)].map((m) => [m[1], m[2]]);
}

test('the precision table in protocol-plugins-v0.md equals the engine constant', () => {
  const engine = engineRows(read(HEADER));
  assert.deepEqual(engine, [
    ['builtin', 'sample'],
    ['clap', 'sample'],
    ['vst3', 'block'],
    ['au', 'block'],
  ]);
  assert.deepEqual(docRows(read(DOC)), engine);
});

test('the doc defines both precision words', () => {
  const doc = read(DOC);
  const start = doc.indexOf('## Automation precision');
  const section = doc.slice(start, doc.indexOf('\n## ', start + 1));
  assert.match(section, /^- `sample`: /m);
  assert.match(section, /^- `block`: /m);
});

test('a row the doc lacks or adds is caught', () => {
  const doc = read(DOC);
  const engine = engineRows(read(HEADER));
  const missing = doc.replace(/^\|\s*`au`\s*\|\s*`block`\s*\|\s*\r?\n/m, '');
  assert.notDeepEqual(docRows(missing), engine);
  const changed = doc.replace(/^(\|\s*`vst3`\s*\|\s*)`block`/m, '$1`sample`');
  assert.notDeepEqual(docRows(changed), engine);
});

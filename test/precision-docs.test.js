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
    ['lv2', 'block'],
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

const SPEC = 'docs/superpowers/specs/2026-10-14-siann-native-daw-architecture.md';
const INTERFACES = 'native/libs/host_api/include/siann/host/interfaces.hpp';

// The text from `from` up to the next `to` after it (or the end).
function between(text, from, to) {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `found "${from}"`);
  const end = text.indexOf(to, start + from.length);
  return text.slice(start, end < 0 ? undefined : end);
}

test('the spec and the instance contract say a JUCE instance applies its block parameter events', () => {
  // Precision contract, M6a amendments 3: JucePluginInstance::process applies the
  // block's parameterValue events before processBlock. Protocol v0 item 20 and
  // PluginInstance::process must not say JUCE's formats discard them.
  const spec = read(SPEC);
  const item20 = between(spec, '20. `plugin.set_parameter {slotId, paramId, value}`', '\n21. ');
  assert.doesNotMatch(item20, /discard block events/);
  assert.match(item20, /by choice/);
  assert.match(item20, /amendments 3/);
  const header = read(INTERFACES);
  const process = between(header, 'never both at once', 'virtual void process(');
  assert.doesNotMatch(process, /discard them/);
  assert.match(process, /parameterValue/);
});

test('the contract says where a point lands on a plugin with latency of its own', () => {
  // Precision contract, M6a amendments 2: a point reaches the plugin with the audio
  // of its sample (after the PDC in front of the node); the plugin's own latency is
  // not compensated for its events, so siann_test_plugin, whose gain acts after its
  // 64-frame delay, is heard from n - 64 in the compensated render.
  const spec = read(SPEC);
  const amendment2 = between(spec, "2. Evaluation. The plugin's `PluginNode`", '\n3. Delivery through JUCE');
  assert.match(amendment2, /own latency/);
  assert.match(amendment2, /n - L/);
  const doc = read(DOC);
  const section = between(doc, '## Automation precision', '\n## ');
  assert.match(section, /own latency/);
});

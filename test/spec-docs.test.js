'use strict';

// The specs are the source of truth for every agent, so what can silently go
// wrong in them is checked: a spec pasted into itself by a scripted edit, a
// preload bridge entry the architecture spec does not describe, and a shared
// dialog rule the UI redesign spec does not record (m5c-ui-export).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SPECS = path.join(ROOT, 'docs', 'superpowers', 'specs');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8').replace(/\r\n/g, '\n');
const ARCHITECTURE = '2026-10-14-siann-native-daw-architecture.md';
const REDESIGN = '2026-11-13-siann-ui-redesign.md';

// The text from a heading to the next one of its level or above.
function section(text, heading) {
  const start = text.indexOf(`\n${heading}`);
  assert.ok(start >= 0, `no section "${heading}"`);
  const level = heading.match(/^#+/)[0].length;
  const rest = text.slice(start + 1 + heading.length);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end < 0 ? rest : rest.slice(0, end);
}

test('no spec has the same title or section twice', () => {
  const files = fs.readdirSync(SPECS).filter((file) => file.endsWith('.md'));
  assert.ok(files.includes(REDESIGN) && files.includes(ARCHITECTURE));
  for (const file of files) {
    const headings = read(SPECS, file).replace(/^ *```[\s\S]*?^ *```/gm, '').match(/^##? .+$/gm) ?? [];
    assert.deepEqual(headings.filter((heading, i) => headings.indexOf(heading) !== i), [], file);
  }
});

test('the redesign spec gives the exported file\'s name rule as the protocol does', () => {
  const row = read(ROOT, 'docs', 'schemas', 'protocol-core-v0.md').split('\n').find((line) => line.startsWith('| `render.start` |'));
  const rule = row.match(/`(\^[^`]+\$)`/)[1];
  const line = section(read(SPECS, REDESIGN), '### 11.1 ').split('\n').find((l) => l.startsWith('- An exported file\'s name'));
  assert.ok(line.includes(`(\`${rule}\`)`), line);
  assert.ok(line.includes('`renders`'), line);
});

test('the architecture spec names every entry of the preload bridge', () => {
  const preload = read(ROOT, 'app', 'src', 'preload', 'preload.ts');
  const exposed = preload.slice(preload.indexOf("exposeInMainWorld('siann'"));
  const entries = [...exposed.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
  assert.ok(entries.includes('engine') && entries.includes('exports') && entries.includes('shell'), entries.join(', '));
  const spec = read(SPECS, ARCHITECTURE);
  assert.deepEqual(entries.filter((entry) => !spec.includes(`window.siann.${entry}`)), []);
});

test('UI redesign 11.2 names every class the shared dialog rules style', () => {
  const rules = read(ROOT, 'app', 'renderer', 'ui', 'layout.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const classes = new Set();
  for (const [, selector] of rules.matchAll(/(?:^|\})\s*(\.dlg[^{]*)\{/g)) for (const [name] of selector.matchAll(/\.[a-z]+/g)) classes.add(name);
  assert.ok(classes.has('.dlg') && classes.has('.prog'), [...classes].join(' '));
  const text = section(read(SPECS, REDESIGN), '### 11.2 ');
  assert.deepEqual([...classes].filter((name) => !text.includes(`\`${name}\``)), []);
});

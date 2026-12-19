// The shell's half of the export (m5c-ui-export; architecture spec, "Process
// model"): the renderer sends a name or a kind, never a path; the shell makes
// the path from the bundle the engine serves, for a name the engine accepts,
// and refuses everything else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { renderExists, renderFile, showTarget } from '../../src/main/exports';

const BUNDLE = path.resolve('/music/Night Drive.siann');
const MIX = path.join(BUNDLE, 'renders', 'mix.wav');
const files = (...present: string[]) => ({ exists: (file: string) => present.includes(file) });

test('a render\'s file is <bundle>/renders/<name>.wav, for a name the engine accepts only', () => {
  assert.equal(renderFile(BUNDLE, 'mix'), MIX);
  assert.equal(renderFile(BUNDLE, 'x'.repeat(64)), path.join(BUNDLE, 'renders', `${'x'.repeat(64)}.wav`));
  for (const name of ['', '.', '..', '../mix', '..\\mix', 'a/b', 'a\\b', 'C:x', 'mix\0', 'mix\n', 'my mix', 'x'.repeat(65), 7, null, undefined, { name: 'mix' }]) {
    assert.equal(renderFile(BUNDLE, name), null, JSON.stringify(name));
  }
  assert.equal(renderFile(null, 'mix'), null);
});

test('exists answers for the open bundle, and null when it cannot tell', () => {
  assert.equal(renderExists(BUNDLE, 'mix', files(MIX)), true);
  assert.equal(renderExists(BUNDLE, 'other', files(MIX)), false);
  assert.equal(renderExists(null, 'mix', files(MIX)), null);
  assert.equal(renderExists(BUNDLE, '../mix', files(MIX)), null);
});

test('show resolves the project or a render that exists, and nothing else', () => {
  const present = files(BUNDLE, MIX);
  assert.equal(showTarget(BUNDLE, { kind: 'project' }, present), BUNDLE);
  assert.equal(showTarget(BUNDLE, { kind: 'render', name: 'mix' }, present), MIX);
  assert.equal(showTarget(BUNDLE, { kind: 'render', name: 'gone' }, present), null);
  assert.equal(showTarget(BUNDLE, { kind: 'render', name: '../session' }, present), null);
  assert.equal(showTarget(BUNDLE, { kind: 'file', path: MIX }, present), null);
  assert.equal(showTarget(null, { kind: 'project' }, present), null);
  assert.equal(showTarget(BUNDLE, { kind: 'project' }, files()), null);
  for (const odd of [null, undefined, 'project', 7]) assert.equal(showTarget(BUNDLE, odd, present), null);
});

test('both handlers check the sender and resolve against the open bundle', () => {
  const main = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'main', 'main.ts'), 'utf8');
  for (const handler of ['IPC_EXPORT_EXISTS', 'IPC_SHELL_SHOW']) {
    const at = main.indexOf(`ipcMain.handle(${handler},`);
    assert.ok(at >= 0, handler);
    const body = main.slice(at, at + 260);
    assert.match(body, /fromApp\(event\)/, handler);
    assert.match(body, /projectState\(\)\.current/, handler);
  }
});

'use strict';

// m7-lan-mode (ADR-0020): no certificate and no private key is ever committed.
// The engine makes its certificate at run time and the tests make theirs in a
// temporary directory; a tracked file that holds a PEM private key or
// certificate block fails here. The marker is built from parts so that this
// file does not hold it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DASHES = '-'.repeat(5);
const PEM = new RegExp(`${DASHES}BEGIN ((?:RSA |EC |DSA |ENCRYPTED |OPENSSH )?PRIVATE KEY|CERTIFICATE|TRUSTED CERTIFICATE)${DASHES}`);

// The tracked files that hold a PEM block, from a list of [name, text].
function withKeyMaterial(files) {
  return files.filter(([, text]) => PEM.test(text)).map(([name]) => name);
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

test('no tracked file holds a PEM private key or certificate block', () => {
  const files = [];
  for (const name of trackedFiles()) {
    const file = path.join(ROOT, name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;  // deleted in the working tree
    }
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) continue;
    files.push([name, fs.readFileSync(file, 'latin1')]);
  }
  assert.ok(files.length > 100, 'git ls-files lists the repository');
  assert.deepEqual(withKeyMaterial(files), []);
});

test('the check names a planted key and a planted certificate', () => {
  const key = `${DASHES}BEGIN PRIVATE KEY${DASHES}\nMIGHAgEAMBMG\n${DASHES}END PRIVATE KEY${DASHES}\n`;
  const ec = `${DASHES}BEGIN EC PRIVATE KEY${DASHES}\n`;
  const cert = `${DASHES}BEGIN CERTIFICATE${DASHES}\nMIIB\n`;
  assert.deepEqual(withKeyMaterial([['a.pem', key], ['b.txt', 'nothing'], ['c.cpp', ec], ['d.md', cert]]), ['a.pem', 'c.cpp', 'd.md']);
  assert.deepEqual(withKeyMaterial([['e.md', 'BEGIN CERTIFICATE without the dashes']]), []);
});

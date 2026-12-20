'use strict';

// scripts/long-record-run.js against siann-engine on the paced fake device
// (m6b-hour-run, acceptance item 3; test-matrix layer G). Gated as
// test/runtime-engine.test.js: SIANN_RUN_ENGINE_TESTS=1, with SIANN_ENGINE_EXE or
// the core preset's build. Each run records at real time, so this file takes about
// a minute; the test only waits for the script to exit.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { resolveEngineExe } = require('../src/runtime/client');
const { removeTree } = require('./helpers/fake-child');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'long-record-run.js');
const GATE = process.env.SIANN_RUN_ENGINE_TESTS === '1'
  ? false
  : 'engine-gated: set SIANN_RUN_ENGINE_TESTS=1 (and SIANN_ENGINE_EXE, else native/build/dev) to run against siann-engine';

// The report of one 16-track run of 20 s that exited 0.
async function longRecord(t, args) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-long-engine-'));
  t.after(() => removeTree(root));
  const file = path.join(root, 'report.json');
  const child = spawn(process.execPath, [SCRIPT, '--device', 'fake', '--tracks', '16', '--seconds', '20',
    '--bundle', path.join(root, 'Long.siann'), '--report', file, ...args],
  { env: { ...process.env, SIANN_ENGINE_EXE: resolveEngineExe() }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  assert.equal(code, 0, output);
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(report.verdict, { pass: true, reasons: [] });
  assert.equal(report.takes.length, 16);
  assert.equal(new Set(report.takes.map((take) => take.trackId)).size, 16);
  return report;
}

test('a seeded kill of a 16-track recording loses at most a second and no acknowledged edit', { skip: GATE }, async (t) => {
  // The seed 0 kills at 18.249 s, after the edit at 10 s.
  const report = await longRecord(t, ['--seed', '0', '--kill-after', '5']);
  assert.equal(report.killAt, 18.249);
  assert.ok(report.recordedSeconds >= 18.249);
  assert.equal(report.pendingTakes, 16);
  const edits = report.acknowledged.filter((revision) => revision.kind === 'edit');
  assert.ok(edits.length >= 1, 'an edit was acknowledged before the kill');
  assert.ok(report.acknowledged.every((revision) => revision.found));
  for (const take of report.takes) {
    assert.ok(take.capturedAtKill >= 10 * take.sampleRate, JSON.stringify(take));
    assert.ok(take.capturedAtKill - take.recovered <= take.sampleRate, JSON.stringify(take));
    assert.match(take.revision, /^r\d+$/);
  }
  assert.ok(report.statusPings > 0);
});

test('without a kill the recording commits 16 clips of the recorded length', { skip: GATE }, async (t) => {
  const report = await longRecord(t, ['--no-kill']);
  assert.equal(report.pendingTakes, 0);
  for (const take of report.takes) {
    // capturedAtKill is the transport position at the stop: the length of the recording.
    assert.ok(take.capturedAtKill >= 10 * take.sampleRate, JSON.stringify(take));
    assert.ok(take.recovered >= take.capturedAtKill, JSON.stringify(take));
    assert.equal(take.recovered, take.durableFrames, JSON.stringify(take));
    assert.equal(take.endedBy, 'stop');
    assert.equal(take.readable, true);
  }
});

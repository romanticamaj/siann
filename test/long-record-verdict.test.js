'use strict';

// The long run's verdict and its seeded kill time (m6b-hour-run, acceptance item 2;
// docs/schemas/long-record-report-v1.md): the criterion's numbers over synthetic
// reports, no engine and no clock.
const assert = require('node:assert/strict');
const test = require('node:test');

const { verdict } = require('../src/longrun/verdict');
const { killTime, splitmix64 } = require('../src/longrun/prng');

// A report that passes: 16 takes of 40 s, each losing lostFrames.
function report({ sampleRate = 48000, lostFrames = 0, takes = 16, mode = 'kill' } = {}) {
  const captured = 40 * sampleRate;
  return {
    schema: 'siann.long_record_report.v1',
    mode,
    pendingTakes: mode === 'kill' ? takes : 0,
    takes: Array.from({ length: takes }, (_, i) => ({
      takeId: `take_${i + 1}`,
      trackId: `trk_${i + 1}`,
      sampleRate,
      startFrame: 0,
      capturedAtKill: captured,
      recovered: captured - lostFrames,
      lost: lostFrames,
      readable: true,
      ...(mode === 'stop' ? { durableFrames: captured - lostFrames, endedBy: 'stop' } : {}),
    })),
    acknowledged: [{ id: 'r1', kind: 'setup', found: true }, { id: 'r2', kind: 'edit', found: true }],
  };
}

const PASS = { pass: true, reasons: [] };

function failsOnce(value, pattern) {
  const result = verdict(value);
  assert.equal(result.pass, false);
  assert.equal(result.reasons.length, 1, result.reasons.join('\n'));
  assert.match(result.reasons[0], pattern);
}

test('0.9 s lost passes, at 48 and at 96 kHz', () => {
  assert.deepEqual(verdict(report({ lostFrames: 43200 })), PASS);
  assert.deepEqual(verdict(report({ sampleRate: 96000, lostFrames: 86400 })), PASS);
});

test('exactly one second lost passes, one frame more fails', () => {
  for (const sampleRate of [44100, 48000, 96000]) {
    assert.deepEqual(verdict(report({ sampleRate, lostFrames: sampleRate })), PASS);
    assert.equal(verdict(report({ sampleRate, lostFrames: sampleRate + 1 })).pass, false);
  }
});

test('the time from the position read to the kill counts as lost', () => {
  assert.deepEqual(verdict({ ...report({ lostFrames: 43200 }), killReplyMs: 100 }), PASS);
  const late = verdict({ ...report({ lostFrames: 43200 }), killReplyMs: 100.1 });
  assert.equal(late.reasons.length, 16);
  assert.match(late.reasons[0], /lost 48005 frames \(1\.000 s, 100\.1 ms of it between the position read and the kill\), more than 1 s/);
});

test('1.1 s lost fails and names the take', () => {
  const value = report();
  value.takes[4].recovered -= 52800;
  value.takes[4].lost = 52800;
  failsOnce(value, /take_5 .*lost 52800 frames \(1\.100 s\)/);
});

test('the loss is computed from the frames, not read from the report', () => {
  const value = report();
  value.takes[0].recovered -= 52800;
  failsOnce(value, /take_1 .*lost 52800 frames/);
});

test('15 takes fail and the track without one cannot hide behind a second take', () => {
  failsOnce(report({ takes: 15 }), /15 takes, not 16/);
  const twice = report();
  twice.takes[15].trackId = 'trk_1';
  failsOnce(twice, /15 tracks with a take, not 16/);
});

test('17 takes after an overflow fail and the reason names the overflow', () => {
  const value = report({ takes: 17 });
  value.takes[16].trackId = 'trk_3';
  value.takes[2].endedBy = 'overflow';
  value.takes[2].overflows = 12;
  const result = verdict(value);
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => /17 takes, not 16.*take_3.*overflow/.test(r)), result.reasons.join('\n'));
});

test('a missing acknowledged revision fails with its id, and an empty list proves nothing', () => {
  const value = report();
  value.acknowledged[1].found = false;
  failsOnce(value, /r2 .*not in main's history/);
  failsOnce({ ...report(), acknowledged: [] }, /no acknowledged revision/);
});

test('an unreadable take fails with its error', () => {
  const value = report();
  value.takes[7].readable = false;
  value.takes[7].error = 'the data holds 10 of 20 frames';
  failsOnce(value, /take_8 .*not readable.*10 of 20 frames/);
});

test('a take with missing numbers fails instead of comparing NaN', () => {
  const value = report();
  delete value.takes[0].recovered;
  failsOnce(value, /take_1 .*no frame counts/);
});

test('several faults give several reasons', () => {
  const value = report({ takes: 15 });
  value.takes[0].recovered -= 96000;
  value.takes[1].readable = false;
  value.acknowledged[0].found = false;
  assert.equal(verdict(value).reasons.length, 4);
});

test('a run that did not finish fails, and so does an empty report', () => {
  failsOnce({ ...report(), error: { code: 'engine_exited', message: 'gone' } }, /did not finish: engine_exited: gone/);
  assert.equal(verdict({}).pass, false);
});

test('without a kill nothing may be lost, added or left pending', () => {
  assert.deepEqual(verdict(report({ mode: 'stop' })), PASS);
  failsOnce({ ...report({ mode: 'stop' }), pendingTakes: 2 }, /2 takes are still pending/);
  const shorter = report({ mode: 'stop' });
  shorter.takes[0].recovered -= 1;
  shorter.takes[0].durableFrames -= 1;
  failsOnce(shorter, /take_1 .*1919999 frames.*position 1920000/);
});

test('without a kill a clip is as long as its take, which may run past the position of the stop', () => {
  const value = report({ mode: 'stop' });
  value.takes[3].recovered += 5000;
  value.takes[3].durableFrames += 5000;
  assert.deepEqual(verdict(value), PASS);
  value.takes[3].durableFrames += 1;
  failsOnce(value, /take_4 .*clips of 1925000 frames.*wrote 1925001/);
  delete value.takes[3].durableFrames;
  failsOnce(value, /take_4 .*no frame counts/);
});

test('without a kill only the stop may end a take', () => {
  for (const endedBy of ['disk', 'device', 'overflow', undefined]) {
    const value = report({ mode: 'stop' });
    value.takes[8].endedBy = endedBy;
    failsOnce(value, new RegExp(`take_9 .*ended by ${endedBy || 'nothing'}, not by the stop`));
  }
});

// Published splitmix64 vectors: the seed 1234567 of Rosetta Code ("Pseudo-random
// numbers/Splitmix64"), the seed 0 of the reference implementation's users.
test('splitmix64 gives the published values', () => {
  const take = (seed, n) => {
    const next = splitmix64(seed);
    return Array.from({ length: n }, () => next());
  };
  assert.deepEqual(take(1234567n, 5), [6457827717110365317n, 3203168211198807973n, 9817491932198370423n,
    4593380528125082431n, 16408922859458223821n]);
  assert.deepEqual(take(0n, 3), [0xe220a8397b1dcdafn, 0x6e789e6aa1b965f4n, 0x06c45d188009454fn]);
});

test('the kill time is a function of the seed, inside [after, seconds)', () => {
  // 0xe220a8397b1dcdaf / 2^64 = 0.883311...: 5 + 0.883311 * 15 = 18.249...
  assert.equal(killTime(0n, 5, 20), 18.249);
  const seen = new Set();
  for (let seed = 0n; seed < 2000n; seed += 1n) {
    const at = killTime(seed, 5, 20);
    assert.ok(at >= 5 && at < 20, `${seed}: ${at}`);
    assert.equal(killTime(seed, 5, 20), at);
    seen.add(Math.floor(at));
  }
  assert.equal(seen.size, 15, 'every second of the range is drawn');
});

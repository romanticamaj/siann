#!/usr/bin/env node
// Regenerates native/libs/realtime/tests/fixtures/midi_input_offsets.json
// (m6b-midi-input).
//
// Reference implementation of where a MIDI input event lands (architecture spec,
// "MIDI", MIDI input, Time): the callback it is delivered in and its sample offset
// there, from the host times alone. The arithmetic is this script's own, in BigInt,
// not the native code's.
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_FILE = path.join(__dirname, '..', 'native', 'libs', 'realtime', 'tests', 'fixtures', 'midi_input_offsets.json');
const ROWS = [[48000, 64], [48000, 256], [48000, 1024], [44100, 256]];
const CALLBACKS = 12;
const SECOND = 1000000000n;

// When callback `k` starts.
function callbackTime(rate, frames, k) {
  return (BigInt(k) * BigInt(frames) * SECOND) / BigInt(rate);
}

// The event of host time `time`, handed over before callback `pushed`.
function land(rate, frames, time, pushed) {
  let callback = pushed;
  while (time >= callbackTime(rate, frames, callback)) callback += 1;
  // The first callback has none before it: one period earlier, rounded down.
  const now = callbackTime(rate, frames, callback);
  const before = callback > 0 ? callbackTime(rate, frames, callback - 1) : now - (BigInt(frames) * SECOND) / BigInt(rate);
  if (time < before) return { callback, offset: 0, late: true };
  // To the nearest sample, a half up: floor((2 * delta * rate + 1 s) / 2 s).
  const offset = (2n * (time - before) * BigInt(rate) + SECOND) / (2n * SECOND);
  const last = BigInt(frames) - 1n;
  return { callback, offset: Number(offset > last ? last : offset), late: false };
}

function row([rate, frames]) {
  const at = (k) => callbackTime(rate, frames, k);
  const samples = (n) => (BigInt(n) * SECOND) / BigInt(rate);
  // [host time, the callback before which the device handed it over]
  const scripted = [
    [at(0) - samples(5), 0], // in the period before the first callback
    [at(0) - 1n, 0],
    [at(1), 1], // at the callback's own time: it waits for the next one
    [at(1) + samples(1), 2],
    [at(1) + samples(frames / 2) + 3n, 2],
    [at(2) - 1n, 2], // rounds to the block's end: the last frame
    [at(2) + samples(7) + SECOND / BigInt(2 * rate) - 2n, 3], // just under half a sample
    [at(2) + samples(7) + SECOND / BigInt(2 * rate) + 2n, 3], // just over
    [at(3) - samples(3), 5], // two blocks late
    [at(4) + samples(11), 5],
    [at(6) + samples(2), 5], // stamped ahead of the callback it was there for
    [at(8) - samples(frames) - 40n, 8], // just late
    [at(8) - samples(1), 8],
    [at(10) + samples(frames - 1), 11],
  ];
  const events = scripted.map(([time, pushed], i) => {
    const { callback, offset, late } = land(rate, frames, time, pushed);
    return { time: String(time), pushed, data1: i + 1, callback, offset, late };
  });
  return {
    sampleRate: rate,
    blockFrames: frames,
    callbackTimes: Array.from({ length: CALLBACKS }, (_, k) => String(at(k))),
    events,
  };
}

function build() {
  return { generator: 'scripts/generate-midi-input-fixtures.js', rows: ROWS.map(row) };
}

function serialize(fixture) {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true });
  fs.writeFileSync(FIXTURE_FILE, serialize(build()));
  console.log(`wrote ${path.relative(process.cwd(), FIXTURE_FILE)}`);
}

module.exports = { FIXTURE_FILE, build, callbackTime, land, serialize };

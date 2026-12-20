// The MIDI input timing fixture (native/libs/realtime/tests/fixtures/
// midi_input_offsets.json, m6b-midi-input; architecture spec, "MIDI", MIDI input)
// that siann-realtime's midi_input_test reproduces must stay what its generator
// writes, and the generator must keep the rules a hand can check.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const generator = require('../scripts/generate-midi-input-fixtures');

const fixture = generator.build();

test('the committed MIDI input fixture equals the generator output', () => {
  const committed = fs.readFileSync(generator.FIXTURE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, generator.serialize(fixture));
});

test('the fixture covers 64, 256 and 1024 frames, late and waiting events', () => {
  assert.deepEqual(fixture.rows.filter((r) => r.sampleRate === 48000).map((r) => r.blockFrames), [64, 256, 1024]);
  for (const row of fixture.rows) {
    assert.ok(row.events.some((e) => e.late && e.offset === 0));
    assert.ok(row.events.some((e) => e.callback > e.pushed));
    assert.ok(row.events.some((e) => e.offset === row.blockFrames - 1));
    assert.ok(row.events.every((e) => e.offset >= 0 && e.offset < row.blockFrames));
  }
});

test('an offset is the event\'s distance from the callback before, by hand', () => {
  // 48 kHz, 64 frames: a callback every 1,333,333.3 ns, a sample is 20,833.3 ns.
  assert.deepEqual(generator.land(48000, 64, 1333333n + 20833n, 2), { callback: 2, offset: 1, late: false });
  assert.deepEqual(generator.land(48000, 64, 1333333n + 10416n, 2), { callback: 2, offset: 0, late: false });
  assert.deepEqual(generator.land(48000, 64, 1333333n + 10417n, 2), { callback: 2, offset: 1, late: false });
  assert.deepEqual(generator.land(48000, 64, 1333333n, 1), { callback: 2, offset: 0, late: false });
  assert.deepEqual(generator.land(48000, 64, 1333332n, 2), { callback: 2, offset: 0, late: true });
});

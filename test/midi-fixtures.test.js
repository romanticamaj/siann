// The MIDI playback fixture (fixtures/midi/playback.json, m6b-midi-graph;
// architecture spec, "MIDI", MIDI playback) that siann-graph's midi_source_test and
// siann-engine's plugin_graph_test reproduce must stay what its generator writes,
// and the generator must keep the rules a hand can check.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const generator = require('../scripts/generate-midi-fixtures');
const { segmentsOf, toAudio } = require('../scripts/generate-time-fixtures');

const fixture = generator.build();
const keyOf = ([, status, data1]) => `${status & 15}:${data1}`;
const isOn = ([, status, , data2]) => (status & 0xf0) === 0x90 && data2 > 0;
const isOff = ([, status, , data2]) => (status & 0xf0) === 0x80 || ((status & 0xf0) === 0x90 && data2 === 0);

test('the committed MIDI playback fixture equals the generator output', () => {
  const committed = fs.readFileSync(generator.FIXTURE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, generator.serialize(generator.build()));
  assert.deepEqual(JSON.parse(committed), fixture);
});

test('the fixture\'s samples agree with the time fixtures\' reference conversion', () => {
  const tempo = fixture.tempoPoints.map((p) => [Number(p.ticks), p.milliBpm]);
  const segments = segmentsOf(tempo);
  for (let tick = 0; tick < 5000; tick += 7) {
    assert.equal(generator.tickToSample(tempo, tick, fixture.sampleRate),
      Number(toAudio(segments, tick, fixture.sampleRate)), `tick ${tick}`);
  }
  // By hand: 120 BPM until tick 1000, so tick 37 is 37 * 22050 / 1920 = 424.9 samples.
  assert.equal(fixture.events[0][0], 425);
});

test('every note ends, a muted clip is absent and a cut note ends at its clip\'s end', () => {
  const held = new Set();
  for (const event of fixture.events) {
    if (isOn(event)) held.add(keyOf(event));
    if (isOff(event)) held.delete(keyOf(event));
    assert.notEqual(event[2], 30, 'the muted clip');
  }
  assert.equal(held.size, 0);
  const tempo = fixture.tempoPoints.map((p) => [Number(p.ticks), p.milliBpm]);
  const end = generator.tickToSample(tempo, 37 + 1920, fixture.sampleRate);
  const atEnd = fixture.events.filter(([sample]) => sample === end);
  assert.deepEqual(atEnd, [[end, 0x80, 72, 0], [end, 0x89, 72, 0], [end, 0x90, 72, 70]]);
});

test('the blocks are the events at each block size', () => {
  assert.deepEqual(Object.keys(fixture.blocks).map(Number), generator.BLOCK_SIZES);
  for (const [size, list] of Object.entries(fixture.blocks)) {
    assert.deepEqual(list.map(([block, offset, ...message]) => [block * Number(size) + offset, ...message]), fixture.events);
    assert.ok(list.every(([, offset]) => offset >= 0 && offset < Number(size)));
  }
});

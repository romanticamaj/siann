// The red clip of a recording (m5b-ui-recording; UI redesign 3.5, 5.2;
// docs/schemas/protocol-engine-v0.md, "Recording": startFrame is the timeline
// frame the take lands on, null until its first captured frame; a committed
// take's clip is clp_<takeId>):
//
// - one growing clip per take while recording, from its startFrame to the
//   playhead (never shorter than nothing), none for a take whose startFrame
//   is still null (the count-in) and none once its committed clip is in the
//   document;
// - in a loop recording (m6b-ui-loop-record; "Loop recording" there: the range
//   [left, right) repeats, pass 1 begins where the take starts and every later
//   one at left) the clip is the running pass; a take that went on after an
//   overflow begins at its own start in the pass it began in;
// - while the recording commits, each take's last pass stays as it ended until
//   the document holds its clip;
// - the live waveform: the peaks of the track's input meter (input:<trackId>)
//   gathered into columns of WAVE_FRAMES frames from the take's start, the
//   loudest per column, ignored before the start or without the meter; it
//   starts again at each wrap.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { MeterFrame, MeterLegend } from '../../src/renderer/model/meter-frames';
import { LiveWaveform, RecordingFeed, WAVE_FRAMES, recordingClips } from '../../src/renderer/model/record-clip';
import type { RecordState, Take } from '../../src/renderer/model/record';

const take = (takeId: string, trackId: string, startFrame: string | null, more: Partial<Take> = {}): Take => ({ takeId, trackId, startFrame, durableFrames: '0', pass: 1, firstPass: 1, endedBy: null, overflows: null, ...more });

const state = (recording: boolean, takes: RecordState['takes'], more: Partial<RecordState> = {}): RecordState => ({ recording, committing: false, armed: takes.map((t) => t.trackId), loop: null, takes, ...more });

test('one clip per take from its startFrame to the playhead while recording', () => {
  const s = state(true, [take('take_1', 'trk_1', '96000'), take('take_2', 'trk_2', '96000')]);
  assert.deepEqual(recordingClips(s, 144000n, () => false), [
    { takeId: 'take_1', trackId: 'trk_1', start: 96000n, end: 144000n },
    { takeId: 'take_2', trackId: 'trk_2', start: 96000n, end: 144000n },
  ]);
  // A playhead before the start (pre-roll) draws nothing yet, not a negative clip.
  assert.deepEqual(recordingClips(s, 90000n, () => false).map((c) => c.end - c.start), [0n, 0n]);
});

// A recording from the project start, its latency compensated: the engine
// names the take's start a few frames before 0 and trims the clip at 0.
test('a take that starts before the timeline is drawn from 0', () => {
  const early = take('take_1', 'trk_1', '-512');
  assert.deepEqual(recordingClips(state(true, [early]), 48000n, () => false), [{ takeId: 'take_1', trackId: 'trk_1', start: 0n, end: 48000n }]);
  const loop = { left: '48000', right: '144000' };
  assert.equal(recordingClips(state(true, [{ ...early, pass: 2 }], { loop }), 60000n, () => false)[0]!.start, 48000n);
  const ended = { ...early, endedBy: 'stop', durableFrames: '24512' };
  assert.deepEqual(recordingClips(state(false, [ended], { committing: true }), null, () => false), [{ takeId: 'take_1', trackId: 'trk_1', start: 0n, end: 24000n }]);
  // 512 + 144000 frames to the right locator, then half a pass.
  const wrapped = { ...early, endedBy: 'stop', durableFrames: String(512 + 144000 + 48000), pass: 2 };
  assert.deepEqual(recordingClips(state(false, [wrapped], { committing: true, loop }), null, () => false), [{ takeId: 'take_1', trackId: 'trk_1', start: 48000n, end: 96000n }]);
  const feed = feedOf(state(true, [early]));
  feed.frame(WAVE_FRAMES + 5, 0.5);
  assert.equal(feed.feed.columns('take_1').length, 2);
});

test('no clip during the count-in (startFrame null), without a playhead, or when not recording', () => {
  assert.deepEqual(recordingClips(state(true, [take('take_1', 'trk_1', null)]), 1000n, () => false), []);
  assert.deepEqual(recordingClips(state(true, [take('take_1', 'trk_1', '0')]), null, () => false), []);
  assert.deepEqual(recordingClips(state(false, [take('take_1', 'trk_1', '0')]), 1000n, () => false), []);
  assert.deepEqual(recordingClips(null, 1000n, () => false), []);
});

test('replaced by the committed clip clp_<takeId> once the document has it', () => {
  const s = state(true, [take('take_1', 'trk_1', '0'), take('take_2', 'trk_2', '0')]);
  const committed = new Set(['clp_take_1']);
  assert.deepEqual(recordingClips(s, 4800n, (id) => committed.has(id)).map((c) => c.takeId), ['take_2']);
});

const LEGEND: MeterLegend = { epoch: '3', entities: ['master', 'track:trk_1', 'input:trk_1'] };
const frame = (at: number, peak: number, epoch = '3'): MeterFrame => ({
  epoch,
  engineTimestampMicros: '0',
  playheadSamples: String(at),
  playing: true,
  entries: [
    { entityIndex: 0, channels: 2, peak: [0.9, 0.9], rms: [0.5, 0.5] },
    { entityIndex: 2, channels: 1, peak: [peak], rms: [peak / 2] },
  ],
});

test('the waveform gathers the input meter\'s peaks into columns from the take\'s start', () => {
  const wave = new LiveWaveform();
  const start = 96000n;
  wave.add('take_1', 'trk_1', start, frame(96000 + 10, 0.2), LEGEND);
  wave.add('take_1', 'trk_1', start, frame(96000 + 20, 0.6), LEGEND);
  wave.add('take_1', 'trk_1', start, frame(96000 + WAVE_FRAMES + 5, 0.3), LEGEND);
  // Three columns later, a gap is silence.
  wave.add('take_1', 'trk_1', start, frame(96000 + 3 * WAVE_FRAMES + 5, 0.4), LEGEND);
  const columns = wave.columns('take_1');
  assert.equal(columns.length, 4);
  assert.ok(Math.abs(columns[0]! - 0.6) < 1e-6, 'the loudest of the column');
  assert.ok(Math.abs(columns[1]! - 0.3) < 1e-6);
  assert.equal(columns[2], 0);
  assert.ok(Math.abs(columns[3]! - 0.4) < 1e-6);
  // The master's peak is not the track's input.
  assert.ok(columns.every((v) => v < 0.9));
});

test('frames before the start, of another epoch, or without the track\'s input meter add nothing', () => {
  const wave = new LiveWaveform();
  wave.add('take_1', 'trk_1', 96000n, frame(95000, 0.8), LEGEND);
  wave.add('take_1', 'trk_1', 96000n, frame(97000, 0.8, '4'), LEGEND);
  wave.add('take_1', 'trk_2', 96000n, frame(97000, 0.8), LEGEND);
  assert.deepEqual([...wave.columns('take_1')], []);
  wave.add('take_1', 'trk_1', 96000n, frame(97000, 0.5), LEGEND);
  assert.equal(wave.columns('take_1').length, 1);
  // A finished take is forgotten.
  wave.retain(new Set());
  assert.deepEqual([...wave.columns('take_1')], []);
});

// ---- a loop recording (m6b-ui-loop-record): [96000, 288000), as in protocol-engine-v0.md.

const LOOP = { left: '96000', right: '288000' };

test('in a loop recording the clip is the running pass: from the take\'s start in pass 1, from the left locator after it, to the playhead', () => {
  const at = (pass: number, playhead: bigint, start = '120000') => recordingClips(state(true, [take('take_1', 'trk_1', start, { pass })], { loop: LOOP }), playhead, () => false);
  assert.deepEqual(at(1, 200000n), [{ takeId: 'take_1', trackId: 'trk_1', start: 120000n, end: 200000n }]);
  assert.deepEqual(at(2, 200000n), [{ takeId: 'take_1', trackId: 'trk_1', start: 96000n, end: 200000n }]);
  assert.deepEqual(at(3, 96000n), [{ takeId: 'take_1', trackId: 'trk_1', start: 96000n, end: 96000n }]);
  // A recording that began before the range: pass 1 from there.
  assert.deepEqual(at(1, 100000n, '48000'), [{ takeId: 'take_1', trackId: 'trk_1', start: 48000n, end: 100000n }]);
  // The playhead wrapped and the pass is still the old one: never a negative clip.
  assert.deepEqual(at(1, 100000n).map((c) => c.end - c.start), [0n]);
});

test('a take that went on after an overflow begins at its own start in the pass it began in, at the left locator afterwards', () => {
  const overflowed = take('take_1', 'trk_1', '96000', { pass: 2, endedBy: 'overflow', durableFrames: '240128', overflows: '12' });
  const clips = (pass: number) => recordingClips(state(true, [overflowed, take('take_2', 'trk_1', '150000', { pass, firstPass: 3 })], { loop: LOOP }), 200000n, () => false);
  assert.deepEqual(clips(3), [{ takeId: 'take_2', trackId: 'trk_1', start: 150000n, end: 200000n }]);
  assert.deepEqual(clips(4), [{ takeId: 'take_2', trackId: 'trk_1', start: 96000n, end: 200000n }]);
});

test('while the recording commits an ended take keeps the place of its last pass, until the document holds its clip or committing is over', () => {
  const ended = (more: Partial<Take>) => [take('take_1', 'trk_1', '120000', { endedBy: 'stop', overflows: '0', ...more })];
  const frozen = (takes: readonly Take[], more: Partial<RecordState> = {}) => recordingClips(state(false, takes, { committing: true, ...more }), null, () => false).map((c) => [c.start, c.end]);
  // No loop: what was captured, from its start.
  assert.deepEqual(frozen(ended({ durableFrames: '48000' })), [[120000n, 168000n]]);
  // A loop, stopped in pass 1: 168000 frames reach the right locator exactly.
  assert.deepEqual(frozen(ended({ durableFrames: '48000' }), { loop: LOOP }), [[120000n, 168000n]]);
  assert.deepEqual(frozen(ended({ durableFrames: '168000' }), { loop: LOOP }), [[120000n, 288000n]]);
  // In pass 3: 168000 + 192000 + 30000 frames end 30000 past the left locator.
  assert.deepEqual(frozen(ended({ durableFrames: '390000', pass: 3 }), { loop: LOOP }), [[96000n, 126000n]]);
  // Nothing captured, nothing drawn.
  assert.deepEqual(frozen([take('take_1', 'trk_1', null, { endedBy: 'stop' })]), []);
  assert.deepEqual(frozen(ended({ durableFrames: '0' })), []);
  // The committed clip replaces it, and the end of committing takes it away.
  assert.deepEqual(recordingClips(state(false, ended({ durableFrames: '48000' }), { committing: true }), null, (id) => id === 'clp_take_1'), []);
  assert.deepEqual(recordingClips(state(false, ended({ durableFrames: '48000' })), 200000n, () => false), []);
});

test('the waveform starts again with each pass; a frame of an older pass adds nothing', () => {
  const wave = new LiveWaveform();
  wave.add('take_1', 'trk_1', 120000n, frame(120000 + 5 * WAVE_FRAMES, 0.75), LEGEND, 1);
  assert.equal(wave.columns('take_1').length, 6);
  wave.add('take_1', 'trk_1', 96000n, frame(96000 + WAVE_FRAMES, 0.25), LEGEND, 2);
  assert.deepEqual([...wave.columns('take_1')], [0, 0.25], 'counted from the pass\'s start');
  wave.add('take_1', 'trk_1', 120000n, frame(120000 + 7 * WAVE_FRAMES, 0.75), LEGEND, 1);
  assert.equal(wave.columns('take_1').length, 2);
});

function feedOf(initial: RecordState) {
  let current: RecordState | null = initial;
  let latest: MeterFrame | null = null;
  let told = 0;
  const entities: Record<string, unknown> = {};
  const listeners = { store: new Set<() => void>(), realtime: new Set<() => void>(), model: new Set<() => void>() };
  const source = (set: Set<() => void>) => (fn: () => void) => {
    set.add(fn);
    return () => void set.delete(fn);
  };
  const feed = new RecordingFeed(
    { getSnapshot: () => current, subscribe: source(listeners.store) },
    { latest: () => latest, legend: () => LEGEND, subscribe: source(listeners.realtime) },
    { getSnapshot: () => ({ entities }), subscribe: source(listeners.model) },
  );
  feed.subscribe(() => (told += 1));
  return {
    feed,
    told: () => told,
    state(next: RecordState) {
      current = next;
      for (const fn of listeners.store) fn();
    },
    frame(at: number, peak: number) {
      latest = frame(at, peak);
      for (const fn of listeners.realtime) fn();
    },
    commit(clipId: string) {
      entities[`clip:${clipId}`] = {};
      for (const fn of listeners.model) fn();
    },
  };
}

const running = (pass: number) => state(true, [take('take_1', 'trk_1', '120000', { pass })], { loop: LOOP });

test('the feed restarts the waveform at the wrap it sees, before or after the engine\'s tick names the pass, and tells nobody per frame', () => {
  for (const order of ['frame first', 'tick first'] as const) {
    const t = feedOf(running(1));
    t.frame(120000 + 10, 0.75);
    t.frame(287000, 0.75);
    assert.equal(t.feed.columns('take_1').length, Math.floor(167000 / WAVE_FRAMES) + 1, order);
    assert.equal(t.told(), 0, 'frames emit nothing');
    if (order === 'tick first') {
      t.state(running(2));
      t.frame(287900, 0.75); // still the end of pass 1
    }
    t.frame(96000 + WAVE_FRAMES, 0.25);
    assert.deepEqual([...t.feed.columns('take_1')], [0, 0.25], order);
    assert.deepEqual(t.feed.clips(97200n).map((c) => [c.start, c.end]), [[96000n, 97200n]], `${order}: the clip is pass 2's`);
    t.state(running(2));
    // The second wrap, seen and named in either order too.
    t.frame(280000, 0.5);
    if (order === 'tick first') t.state(running(3));
    t.frame(96000, 0.125);
    if (order === 'frame first') t.state(running(3));
    assert.deepEqual([...t.feed.columns('take_1')], [0.125], order);
  }
});

test('the feed keeps the last pass and its waveform while the recording commits, until the clip is in the document', () => {
  const t = feedOf(running(1));
  t.frame(120000 + 10, 0.5);
  t.state(state(false, [take('take_1', 'trk_1', '120000', { endedBy: 'stop', durableFrames: '48000' })], { committing: true, loop: LOOP }));
  assert.deepEqual(t.feed.clips(null).map((c) => [c.start, c.end]), [[120000n, 168000n]]);
  assert.deepEqual([...t.feed.columns('take_1')], [0.5]);
  t.commit('clp_take_1');
  assert.deepEqual(t.feed.clips(null), []);
  // The next recording counts its passes from 1 again.
  t.state(state(false, []));
  t.state(state(true, [take('take_2', 'trk_1', '120000')], { loop: LOOP }));
  t.frame(130000, 0.5);
  assert.deepEqual(t.feed.clips(140000n).map((c) => c.start), [120000n]);
});

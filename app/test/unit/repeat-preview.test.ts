// Where Repeat's copies go (m5c-ui-feedback-window; UI redesign 3.2 and 11.1;
// the arrange mockup's dialogs, section 12): 1 to 64 copies, Up and Down step
// the count, the copies' range from the first copy's start to the last copy's
// end in the ruler's bar.beat.sixteenth, and the overlap warning for a copy
// that meets another clip of the same track. Positions are worked out by hand
// here: an empty tempo map is 120 BPM, so at 48 kHz a beat (a quarter) is
// 24000 frames, a sixteenth 6000 and a 4/4 bar 96000.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_REPEAT } from '../../src/renderer/timeline/edit-commands';
import { parseRepeatCount, repeatPreview, stepRepeatCount } from '../../src/renderer/timeline/repeat-preview';
import { clip, media, snapshotOf, track } from './support/timeline';

const BEAT = 24000;
const BAR = 4 * BEAT;
const SIXTEENTH = 6000;

// Bar 13, beat 3 (1-based): 12 bars and 2 beats from 0. 14 beats long.
const START = 12 * BAR + 2 * BEAT;
const LENGTH = 14 * BEAT;

function session(others: Array<[string, string, number, number]> = []) {
  return snapshotOf(
    ['trk_a', 'trk_b'],
    [track('trk_a'), track('trk_b')],
    [media('med', String(100 * BAR))],
    [clip('clp_sel', 'trk_a', 'med', String(START), '0', String(LENGTH)), ...others.map(([id, trackId, at, len]) => clip(id, trackId, 'med', String(at), '0', String(len)))],
  );
}

test('Repeat makes 1 to 64 copies', () => {
  assert.equal(MAX_REPEAT, 64);
  assert.equal(parseRepeatCount('1'), 1);
  assert.equal(parseRepeatCount(' 64 '), 64);
  for (const bad of ['0', '65', '99', '-1', '2.5', '', 'x']) assert.equal(parseRepeatCount(bad), null, bad);
});

test('Up and Down step the count within 1 to 64', () => {
  assert.equal(stepRepeatCount(3, 1), 4);
  assert.equal(stepRepeatCount(3, -1), 2);
  assert.equal(stepRepeatCount(1, -1), 1);
  assert.equal(stepRepeatCount(64, 1), 64);
});

test('the copies go right after the selection: the first copy\'s start to the last copy\'s end', () => {
  // Copy 1 starts at the selection's end: 13.3.1 + 14 beats = 64 beats = bar 17, beat 1.
  const one = repeatPreview(session(), ['clp_sel'], 1);
  assert.deepEqual(one, { count: 1, first: '17.1.1', last: '20.3.1', overlap: null });
  // Three copies end at START + 4 × 14 beats = 106 beats = bar 27, beat 3.
  const three = repeatPreview(session(), ['clp_sel'], 3);
  assert.deepEqual(three, { count: 3, first: '17.1.1', last: '27.3.1', overlap: null });
  assert.equal((START + 4 * LENGTH) / BEAT, 106);
});

test('a sixteenth is the third part', () => {
  // A selection one sixteenth long at bar 1: the copy runs 1.1.2 to 1.1.3.
  const snapshot = snapshotOf(['t'], [track('t')], [media('m', '480000')], [clip('c', 't', 'm', '0', '0', String(SIXTEENTH))]);
  assert.deepEqual(repeatPreview(snapshot, ['c'], 1), { count: 1, first: '1.1.2', last: '1.1.3', overlap: null });
});

test('a copy that meets another clip of the same track is a warning, with where that clip starts', () => {
  // A clip on trk_a from bar 19 (inside copy 1, 17.1.1 to 20.3.1).
  const overlapping = session([['clp_b', 'trk_a', 18 * BAR, 2 * BAR]]);
  assert.deepEqual(repeatPreview(overlapping, ['clp_sel'], 1)!.overlap, { trackId: 'trk_a', at: '19.1.1' });
  // On another track it is no overlap.
  assert.equal(repeatPreview(session([['clp_b', 'trk_b', 18 * BAR, 2 * BAR]]), ['clp_sel'], 3)!.overlap, null);
  // A clip that starts where the last copy ends only touches it.
  assert.equal(repeatPreview(session([['clp_b', 'trk_a', START + 2 * LENGTH, BAR]]), ['clp_sel'], 1)!.overlap, null);
  // Met only by the third copy.
  const far = session([['clp_far', 'trk_a', START + 3 * LENGTH + BEAT, BAR]]);
  assert.equal(repeatPreview(far, ['clp_sel'], 2)!.overlap, null);
  assert.ok(repeatPreview(far, ['clp_sel'], 3)!.overlap);
});

test('no selection, no preview', () => {
  assert.equal(repeatPreview(session(), [], 3), null);
  assert.equal(repeatPreview(session(), ['clp_gone'], 3), null);
});

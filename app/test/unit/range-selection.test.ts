// The Range Selection tool's range (m6a-ui-tools; UI redesign 3.2, "The Range
// Selection tool"): a drag gives a range of time over the tracks between the
// lane under the press and the lane under the pointer, both frames snapped as
// an edit's single frame (snap.ts's snapperFor, the identity with Ctrl), never
// before 0; a range of zero length is none. pruneRange drops the tracks a
// session no longer has, and a range without tracks is gone. The expected
// frames are worked out by hand from the tempo map (120 BPM at 48 kHz: a beat
// is 24000 frames, a bar 96000).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pruneRange, rangeFromDrag, rangeLength } from '../../src/renderer/timeline/range';
import type { TempoPoint } from '../../src/renderer/model/document';
import { snapperFor } from '../../src/renderer/timeline/snap';

const ORDER = ['trk_a', 'trk_b', 'trk_c', 'trk_d'];
const TEMPO: readonly TempoPoint[] = [];
// Beat grid at 48 kHz, 120 BPM: snapped frames are multiples of 24000.
const beat = snapperFor({ on: true, grid: 'beat', type: 'grid' }, 100, TEMPO, 48000);
const free = snapperFor({ on: true, grid: 'beat', type: 'grid' }, 100, TEMPO, 48000, true);

test('a drag gives the snapped frames, earliest first, over the lanes between the two pointers', () => {
  const range = rangeFromDrag(ORDER, { frame: 50_000n, trackId: 'trk_b' }, { frame: 13_000n, trackId: 'trk_d' }, beat);
  assert.deepEqual(range, { start: 24_000n, end: 48_000n, trackIds: ['trk_b', 'trk_c', 'trk_d'] });
  assert.equal(rangeLength(range!), 24_000n);
  // Upwards: the same lanes, in track order.
  const up = rangeFromDrag(ORDER, { frame: 13_000n, trackId: 'trk_c' }, { frame: 70_000n, trackId: 'trk_a' }, beat);
  assert.deepEqual(up, { start: 24_000n, end: 72_000n, trackIds: ['trk_a', 'trk_b', 'trk_c'] });
  // One lane.
  assert.deepEqual(rangeFromDrag(ORDER, { frame: 0n, trackId: 'trk_c' }, { frame: 30_000n, trackId: 'trk_c' }, beat)?.trackIds, ['trk_c']);
});

test('Ctrl (no snap) keeps the frames as dragged; nothing goes before 0', () => {
  assert.deepEqual(rangeFromDrag(ORDER, { frame: 13_001n, trackId: 'trk_a' }, { frame: 50_003n, trackId: 'trk_a' }, free), {
    start: 13_001n,
    end: 50_003n,
    trackIds: ['trk_a'],
  });
  assert.equal(rangeFromDrag(ORDER, { frame: -500n, trackId: 'trk_a' }, { frame: 900n, trackId: 'trk_a' }, free)?.start, 0n);
});

test('a range of zero length, or with a track the session does not have, is none', () => {
  // Both ends snap to 24000.
  assert.equal(rangeFromDrag(ORDER, { frame: 20_000n, trackId: 'trk_a' }, { frame: 30_000n, trackId: 'trk_b' }, beat), null);
  assert.equal(rangeFromDrag(ORDER, { frame: 5n, trackId: 'trk_a' }, { frame: 5n, trackId: 'trk_a' }, free), null);
  assert.equal(rangeFromDrag(ORDER, { frame: 0n, trackId: 'trk_x' }, { frame: 96_000n, trackId: 'trk_a' }, beat), null);
});

test('pruneRange drops removed tracks; no track left is no range; the range itself when nothing changed', () => {
  const range = { start: 0n, end: 96_000n, trackIds: ['trk_b', 'trk_c'] };
  assert.equal(pruneRange(range, ORDER), range);
  assert.deepEqual(pruneRange(range, ['trk_a', 'trk_c']), { start: 0n, end: 96_000n, trackIds: ['trk_c'] });
  assert.equal(pruneRange(range, ['trk_a']), null);
  assert.equal(pruneRange(null, ORDER), null);
});

// Editing an automation lane's points (m6a-ui-automation; UI redesign 3.2,
// "Automation lanes"): adding, moving, a segment's drag and the removal, a
// point strictly between its neighbours and at or after frame 0, and the one
// command each release sends: automation.set_points with the whole list, or
// automation.add_lane {read: true} on a row without a lane. Each result is
// applied by support/apply.ts, which holds the engine's rules.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MINUS_INFINITY_MILLI_DB, positionOfValue } from '../../src/renderer/timeline/automation-lanes';
import { addPoint, laneCommand, movePoints, moveSegment, removePoints, shiftValue } from '../../src/renderer/timeline/lane-edit';
import { appliedLanes } from './support/apply';
import { lane, sampleSnapshot, withLanes } from './support/timeline';

const TARGET = { ref: 'track:trk_a', param: 'pan' };
const P = (points: ReadonlyArray<readonly [string, number]>) => points.map(([position, value]) => ({ position, value }));
const POINTS = P([['100', 0], ['200', 1000], ['300', 2000]]);

test('a point is added in its place, clamped at frame 0 and the last frame; at a taken frame it sets that point', () => {
  assert.deepEqual(addPoint([], 'pan', 50n, 12.4), { points: P([['50', 12]]), position: '50' });
  assert.deepEqual(addPoint(POINTS, 'pan', 250n, 5), { points: P([['100', 0], ['200', 1000], ['250', 5], ['300', 2000]]), position: '250' });
  assert.deepEqual(addPoint(POINTS, 'pan', -20n, 5).points[0], { position: '0', value: 5 });
  assert.equal(addPoint(POINTS, 'pan', 1n << 50n, 5).position, String(1n << 42n));
  assert.deepEqual(addPoint(POINTS, 'pan', 200n, -7), { points: P([['100', 0], ['200', -7], ['300', 2000]]), position: '200' });
  assert.equal(addPoint(POINTS, 'pan', 400n, 99_999).points[3]!.value, 10_000, 'clamped to the target\'s range');
});

test('a moved point stays one frame short of its neighbours and at or after frame 0', () => {
  const moved = (ids: string[], delta: bigint) => movePoints(POINTS, 'pan', new Set(ids), delta, 0);
  assert.deepEqual(moved(['200'], 30n), { points: P([['100', 0], ['230', 1000], ['300', 2000]]), selected: ['230'] });
  assert.deepEqual(moved(['200'], 500n).selected, ['299']);
  assert.deepEqual(moved(['200'], -500n).selected, ['101']);
  assert.deepEqual(moved(['100'], -500n).selected, ['0']);
  // A group keeps its distances: the tightest neighbour clamps it as a whole.
  assert.deepEqual(moved(['100', '200'], 500n), { points: P([['199', 0], ['299', 1000], ['300', 2000]]), selected: ['199', '299'] });
  assert.deepEqual(moved(['100', '300'], 500n).selected, ['199', '399']);
  assert.deepEqual(moved(['100', '200', '300'], 1n << 60n).points[2]!.position, String(1n << 42n));
});

test('values move by height: the fader\'s travel for gain, linear for pan; without a vertical move they stay exact', () => {
  const half = movePoints(POINTS, 'pan', new Set(['100', '300']), 0n, 0.25);
  assert.deepEqual(half.points.map((p) => p.value), [5000, 1000, 7000]);
  assert.deepEqual(movePoints(POINTS, 'pan', new Set(['300']), 0n, 5).points[2]!.value, 10_000);
  const gain = P([['0', -12_000], ['10', 13_337]]);
  const still = movePoints(gain, 'gain', new Set(['0', '10']), 4n, 0);
  assert.deepEqual(still.points.map((p) => p.value), [-12_000, 13_337], 'a gain above the fader\'s top is kept by a move in time');
  assert.equal(positionOfValue('gain', shiftValue('gain', -12_000, 0.25)), 0.75);
  assert.equal(shiftValue('gain', -12_000, -1), MINUS_INFINITY_MILLI_DB);
  assert.equal(shiftValue('slot', 500_000, 0.1), 600_000);
});

test('a segment\'s drag moves its two points in value only', () => {
  assert.deepEqual(moveSegment(POINTS, 'pan', 1, 0.1), P([['100', 0], ['200', 3000], ['300', 4000]]));
});

test('removing points keeps the others', () => {
  assert.deepEqual(removePoints(POINTS, new Set(['100', '300'])), P([['200', 1000]]));
  assert.deepEqual(removePoints(POINTS, new Set(['100', '200', '300'])), []);
});

test('the command: set_points with the whole list on a lane, add_lane read true without one, null when nothing changed', () => {
  const empty = sampleSnapshot();
  const drawn = addPoint([], 'pan', 50n, 5).points;
  const add = laneCommand(empty, TARGET, drawn, 'lane_0011223344556677')!;
  assert.deepEqual(add, {
    commands: [{ op: 'automation.add_lane', laneId: 'lane_0011223344556677', target: TARGET, points: P([['50', 5]]), read: true }],
    expectedRevision: 'r7',
  });
  const one = appliedLanes(empty, add.commands as never);
  assert.deepEqual(one.automationLanes[0]!.points, drawn);
  assert.equal(one.automationLanes[0]!.read, undefined, 'it reads');
  assert.equal(laneCommand(empty, TARGET, [], 'x'), null, 'no empty lane is made');
  assert.equal(laneCommand(empty, TARGET, drawn, null), null, 'no id, no command');

  // On a lane: its own id, the whole list, its read flag left alone.
  const snapshot = withLanes(empty, [lane('lane_old', TARGET.ref, 'pan', [['100', 0], ['200', 1000], ['300', 2000]], false)]);
  const edited = movePoints(POINTS, 'pan', new Set(['200']), 5000n, 0.1).points;
  const set = laneCommand(snapshot, TARGET, edited, null)!;
  assert.deepEqual(set.commands, [{ op: 'automation.set_points', laneId: 'lane_old', points: edited }]);
  const after = appliedLanes(snapshot, set.commands as never);
  assert.deepEqual(after.automationLanes[0]!.points, edited);
  assert.equal(after.automationLanes[0]!.read, false);
  assert.equal(laneCommand(snapshot, TARGET, P([['100', 0], ['200', 1000], ['300', 2000]]), null), null, 'unchanged');
  // Removing the last point leaves the lane.
  const bare = laneCommand(snapshot, TARGET, [], null)!;
  assert.deepEqual(appliedLanes(snapshot, bare.commands as never).automationLanes[0]!.points, []);
});

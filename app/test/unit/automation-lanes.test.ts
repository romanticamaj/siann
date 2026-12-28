// The automation lanes' rows and curve (m6a-ui-automation; UI redesign 3.2,
// "Automation lanes"; architecture spec, "Automation", Lanes and evaluation):
// the rows of a track in order, the lane tops with open lanes under the
// tracks, a value's height and back per kind of target (the fader taper for
// gain and level, linear for pan and a slot's millionths, minus infinity at
// the bottom), the value at a frame under the segment rule, the drawn curve
// and the hit test. The expected numbers are worked out here from the spec.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BusEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import {
  LANE_INSET,
  MINUS_INFINITY_MILLI_DB,
  POINT_RADIUS,
  clampValue,
  cursorValueText,
  curvePoints,
  laneHit,
  laneRows,
  laneValueAt,
  positionOfValue,
  scaleMarks,
  valueOfPosition,
  valueToY,
  visiblePoints,
  yToValue,
  type LaneKind,
} from '../../src/renderer/timeline/automation-lanes';
import { AUTOMATION_LANE_HEIGHT, DEFAULT_LANE_HEIGHT, LANE_ADD_HEIGHT, LANES_TOP, laneRowAt, laneRowTop, laneTops, lanesHeight, rowsHeightOf, trackAt, type Viewport } from '../../src/renderer/timeline/geometry';
import { lane, sampleSnapshot, track, withLanes } from './support/timeline';

const VIEW: Viewport = { framesPerPixel: 100, scrollFrames: '0', rulerHeight: 20, lanesTop: LANES_TOP, laneHeight: DEFAULT_LANE_HEIGHT, width: 1000, height: 600 };
const ROW = { y: 200, height: DEFAULT_LANE_HEIGHT };

function rigged(): { snapshot: Snapshot; track: TrackEntity } {
  const t: TrackEntity = { ...track('trk_a'), sends: ['snd_2', 'snd_1'], inserts: ['slt_1'] } as TrackEntity;
  const base = sampleSnapshot();
  const buses = [{ schema: 'siann.entity.bus.v1', id: 'bus_v', name: 'Verb' }, { schema: 'siann.entity.bus.v1', id: 'bus_d', name: 'Delay' }] as unknown as BusEntity[];
  const sends = [
    { schema: 'siann.entity.send.v1', id: 'snd_1', trackId: 'trk_a', busId: 'bus_v', levelMilliDb: 0 },
    { schema: 'siann.entity.send.v1', id: 'snd_2', trackId: 'trk_a', busId: 'bus_d', levelMilliDb: 0 },
  ] as unknown as SendEntity[];
  const slot = { schema: 'siann.entity.plugin_slot.v1', id: 'slt_1', trackId: 'trk_a', name: 'Comp', format: 'clap' } as unknown as PluginSlotEntity;
  const entities = {
    ...base.entities,
    'track:trk_a': t,
    ...Object.fromEntries(buses.map((b) => [`bus:${b.id}`, b])),
    ...Object.fromEntries(sends.map((s) => [`send:${s.id}`, s])),
    'plugin_slot:slt_1': slot,
  };
  return { snapshot: { ...base, entities, buses, sends, pluginSlots: [slot] } as Snapshot, track: t };
}

test('the rows: Volume and Pan always, then the sends\' level lanes in sends order, then the slots\' lanes in chain order', () => {
  const { snapshot, track: t } = rigged();
  assert.deepEqual(laneRows(snapshot, t).map((r) => [r.key, r.kind, r.lane]), [
    ['track:trk_a/gain', 'gain', null],
    ['track:trk_a/pan', 'pan', null],
  ]);
  const lanes = [
    lane('a1', 'plugin_slot:slt_1', '7'),
    lane('a2', 'send:snd_1', 'level'),
    lane('a3', 'track:trk_a', 'pan', [['0', 5]]),
    lane('a4', 'send:snd_2', 'level'),
    lane('a5', 'track:trk_b', 'gain'),
    lane('a6', 'bus:bus_v', 'gain'),
  ];
  const rows = laneRows(withLanes(snapshot, lanes), t);
  assert.deepEqual(rows.map((r) => [r.key, r.kind, r.lane?.id ?? null]), [
    ['track:trk_a/gain', 'gain', null],
    ['track:trk_a/pan', 'pan', 'a3'],
    ['send:snd_2/level', 'level', 'a4'],
    ['send:snd_1/level', 'level', 'a2'],
    ['plugin_slot:slt_1/7', 'slot', 'a1'],
  ]);
  assert.deepEqual(rows.map((r) => r.name), [
    { kind: 'gain' },
    { kind: 'pan' },
    { kind: 'level', bus: 'Delay' },
    { kind: 'level', bus: 'Verb' },
    { kind: 'slot', slot: 'Comp', param: '7' },
  ]);
});

// m5c-ui-clips-automation (UI redesign 11.1, "The lane header and the rows"):
// a row is 72 px (18 --space) whatever the track's height, and after a track's
// rows one 24 px add row (6 --space).
test('open rows stand under their track, 72 px each, then the 24 px add row, and the tracks below move down', () => {
  assert.equal(AUTOMATION_LANE_HEIGHT, 72);
  assert.equal(LANE_ADD_HEIGHT, 24);
  const order = ['trk_b', 'trk_a'];
  const view: Viewport = { ...VIEW, laneRows: { trk_b: 2 }, laneHeights: { trk_b: 96 }, scrollY: 10 };
  const top = LANES_TOP - 10;
  assert.equal(rowsHeightOf('trk_b', view), 2 * 72 + 24);
  assert.equal(rowsHeightOf('trk_a', view), 0, 'closed: no rows, no add row');
  assert.equal(rowsHeightOf('trk_c', { ...view, laneRows: { trk_c: 0 } }), 24, 'open with every row closed: the add row alone');
  assert.deepEqual(laneTops(order, view), [top, top + 96 + 2 * 72 + 24]);
  assert.equal(lanesHeight(order, view), 96 + 2 * 72 + 24 + DEFAULT_LANE_HEIGHT);
  assert.equal(laneRowTop(order, 'trk_b', 1, view), top + 96 + 72);
  assert.equal(laneRowTop(order, 'trk_b', 2, view), top + 96 + 144, 'the add row follows the last row');
  assert.equal(laneRowAt(order, top + 95, view), null, 'the track\'s own lane');
  assert.deepEqual(laneRowAt(order, top + 96, view), { trackId: 'trk_b', index: 0, y: top + 96, height: 72, pad: false });
  assert.deepEqual(laneRowAt(order, top + 96 + 72, view), { trackId: 'trk_b', index: 1, y: top + 96 + 72, height: 72, pad: false });
  assert.deepEqual(laneRowAt(order, top + 96 + 144 + 3, view), { trackId: 'trk_b', index: 2, y: top + 96 + 144, height: 24, pad: true });
  assert.equal(laneRowAt(order, top + 96 + 144 + 24, view), null, 'the next track');
  assert.equal(laneRowAt(order, LANES_TOP - 1, { ...view, scrollY: 100 }), null, 'never under the ruler');
  // A row belongs to its track for a drop or a range.
  assert.equal(trackAt(sampleSnapshot(), top + 96 + 5, view), 'trk_b');
  assert.equal(trackAt(sampleSnapshot(), top + 96 + 144 + 24 + 5, view), 'trk_a');
});

test('the scale: +6, 0, -12 and -40 dB on the taper for gain and level, R C L for pan, 100 50 0 % for a slot', () => {
  const box = { y: 100, height: 72 };
  const marks = (kind: LaneKind) => scaleMarks(kind, box).map((m) => [m.label, Math.round(m.y * 100) / 100]);
  const y = (kind: LaneKind, value: number) => Math.round(valueToY(kind, value, box) * 100) / 100;
  assert.deepEqual(marks('gain'), [['+6', y('gain', 6000)], ['0', y('gain', 0)], ['-12', y('gain', -12000)], ['-40', y('gain', -40000)]]);
  assert.deepEqual(marks('level'), marks('gain'));
  // +6 dB is the top of the travel, the inset below the row's edge.
  assert.equal(scaleMarks('gain', box)[0]!.y, 100 + LANE_INSET);
  assert.ok(scaleMarks('gain', box).every((m, i, all) => i === 0 || m.y > all[i - 1]!.y), 'downwards');
  assert.deepEqual(marks('pan'), [['R', 100 + LANE_INSET], ['C', 136], ['L', 172 - LANE_INSET]]);
  assert.deepEqual(marks('slot'), [['100 %', 100 + LANE_INSET], ['50 %', 136], ['0 %', 172 - LANE_INSET]]);
});

test('the value at the cursor: the lane\'s value there, else the parameter\'s own document value', () => {
  const base = sampleSnapshot();
  const tr = { ...track('trk_a'), gainMilliDb: -4200, pan: -2500 } as TrackEntity;
  const snapshot = { ...base, entities: { ...base.entities, 'track:trk_a': tr } } as Snapshot;
  const withGain = withLanes(snapshot, [lane('l1', 'track:trk_a', 'gain', [['0', 0], ['1000', -6000]])]);
  const rows = laneRows(withGain, tr);
  assert.equal(cursorValueText(withGain, rows[0]!, 500n), '-3.0 dB', 'between the points');
  assert.equal(cursorValueText(withGain, rows[0]!, 5000n), '-6.0 dB', 'held after the last');
  assert.equal(cursorValueText(withGain, rows[1]!, 500n), 'L25', 'no points: the track\'s pan');
  assert.equal(cursorValueText(snapshot, laneRows(snapshot, tr)[0]!, 0n), '-4.2 dB', 'no lane: the track\'s gain');
});

test('positions: the fader taper for gain and level, linear for pan and a slot, the ends exact', () => {
  for (const kind of ['gain', 'level'] as const) {
    assert.equal(positionOfValue(kind, MINUS_INFINITY_MILLI_DB), 0);
    assert.equal(positionOfValue(kind, 0), 0.75);
    assert.equal(positionOfValue(kind, 6000), 1);
    assert.equal(positionOfValue(kind, 24_000), 1, 'above the fader\'s top pins there');
    assert.equal(valueOfPosition(kind, 0), MINUS_INFINITY_MILLI_DB);
    assert.equal(valueOfPosition(kind, 0.5), -12_000);
    assert.equal(valueOfPosition(kind, 1), 6000);
  }
  assert.equal(positionOfValue('pan', -10_000), 0);
  assert.equal(positionOfValue('pan', 0), 0.5);
  assert.equal(valueOfPosition('pan', 0.75), 5000);
  assert.equal(positionOfValue('slot', 250_000), 0.25);
  assert.equal(valueOfPosition('slot', 1 / 3), 333_333, 'an integer');
  for (const kind of ['gain', 'level', 'pan', 'slot'] as const) {
    assert.equal(valueOfPosition(kind, -1), valueOfPosition(kind, 0), `${kind}: clamped below`);
    assert.equal(valueOfPosition(kind, 2), valueOfPosition(kind, 1), `${kind}: clamped above`);
  }
});

test('a value stands in its row between the insets, and a height gives it back', () => {
  const inner = ROW.height - 2 * LANE_INSET;
  assert.ok(LANE_INSET >= POINT_RADIUS, 'a point at an end stays inside its row');
  assert.equal(valueToY('pan', 10_000, ROW), ROW.y + LANE_INSET);
  assert.equal(valueToY('pan', -10_000, ROW), ROW.y + ROW.height - LANE_INSET);
  assert.equal(valueToY('gain', 0, ROW), ROW.y + LANE_INSET + inner * 0.25);
  assert.equal(yToValue('gain', ROW.y + LANE_INSET + inner * 0.25, ROW), 0);
  assert.equal(yToValue('gain', ROW.y - 50, ROW), 6000);
  assert.equal(yToValue('gain', ROW.y + 500, ROW), MINUS_INFINITY_MILLI_DB);
  assert.equal(yToValue('pan', ROW.y + ROW.height / 2, ROW), 0);
});

test('a value is clamped to its target\'s range as an integer', () => {
  assert.equal(clampValue('gain', 30_000), 24_000);
  assert.equal(clampValue('gain', -144_001), MINUS_INFINITY_MILLI_DB);
  assert.equal(clampValue('level', -12_000.4), -12_000);
  assert.equal(clampValue('pan', 10_001), 10_000);
  assert.equal(clampValue('slot', -3), 0);
});

const P = (points: ReadonlyArray<readonly [string, number]>) => points.map(([position, value]) => ({ position, value }));

test('the value at a frame: a hold before the first and after the last, linear between, in dB for gain, in amplitude at minus infinity', () => {
  const gain = P([['100', -12_000], ['200', 0]]);
  assert.equal(laneValueAt('gain', gain, 0n), -12_000);
  assert.equal(laneValueAt('gain', gain, 100n), -12_000);
  assert.equal(laneValueAt('gain', gain, 150n), -6000);
  assert.equal(laneValueAt('gain', gain, 999n), 0);
  assert.equal(laneValueAt('pan', P([['0', -10_000], ['4', 10_000]]), 1n), -5000);
  // From silence to 0 dB, half way is half the amplitude: 20 log10(0.5) dB.
  const fade = P([['0', MINUS_INFINITY_MILLI_DB], ['100', 0]]);
  assert.ok(Math.abs(laneValueAt('gain', fade, 50n)! - 20_000 * Math.log10(0.5)) < 1e-6);
  assert.equal(laneValueAt('gain', fade, 0n), MINUS_INFINITY_MILLI_DB);
  assert.equal(laneValueAt('gain', P([['0', MINUS_INFINITY_MILLI_DB], ['10', MINUS_INFINITY_MILLI_DB]]), 5n), MINUS_INFINITY_MILLI_DB);
  assert.equal(laneValueAt('gain', [], 5n), null);
});

test('the curve runs across the whole view: held at both ends, through every point, bent by the taper and by a fade from silence', () => {
  assert.deepEqual(curvePoints('gain', [], ROW, VIEW), []);
  const one = curvePoints('pan', P([['20000', 0]]), ROW, VIEW);
  assert.equal(one[0]!.x, 0);
  assert.equal(one.at(-1)!.x, VIEW.width);
  assert.ok(one.every((p) => p.y === valueToY('pan', 0, ROW)), 'one point is a flat line');
  const points = P([['10000', -10_000], ['30000', 10_000]]);
  const two = curvePoints('pan', points, ROW, VIEW);
  assert.ok(two.some((p) => p.x === 100 && p.y === valueToY('pan', -10_000, ROW)));
  assert.ok(two.some((p) => p.x === 300 && p.y === valueToY('pan', 10_000, ROW)));
  for (const kind of ['gain', 'pan'] as LaneKind[]) {
    const segment = kind === 'gain' ? P([['10000', -50_000], ['30000', 6000], ['60000', MINUS_INFINITY_MILLI_DB]]) : points;
    const curve = curvePoints(kind, segment, ROW, VIEW);
    for (let i = 1; i < curve.length; i += 1) assert.ok(curve[i]!.x >= curve[i - 1]!.x, 'left to right');
    // Between two drawn points the line stays within a pixel of the value.
    for (let x = 0; x <= VIEW.width; x += 7) {
      const at = curve.findIndex((p) => p.x >= x);
      const b = curve[at]!;
      const a = at > 0 ? curve[at - 1]! : b;
      const y = b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
      const exact = valueToY(kind, laneValueAt(kind, segment, BigInt(x * VIEW.framesPerPixel))!, ROW);
      assert.ok(Math.abs(y - exact) <= 1, `${kind} at ${x}: ${y} and ${exact}`);
    }
  }
});

test('only the points in view are walked, and many points in one pixel draw a bounded curve', () => {
  const many = P(Array.from({ length: 60_000 }, (_, i) => [String(i * 10), i % 2 === 0 ? -10_000 : 10_000] as const));
  assert.deepEqual(visiblePoints(many, { ...VIEW, scrollFrames: '1000', width: 2 }), { from: 100, to: 121 }, 'frames 1000 to 1200');
  const curve = curvePoints('pan', many, ROW, VIEW);
  assert.ok(curve.length <= VIEW.width * 4 + 4, String(curve.length));
  const ys = curve.map((p) => p.y);
  assert.equal(Math.min(...ys), valueToY('pan', 10_000, ROW));
  assert.equal(Math.max(...ys), valueToY('pan', -10_000, ROW));
});

test('the hit test: the nearest point, then a segment between two points, else the row', () => {
  const points = P([['10000', 0], ['30000', 0], ['30400', 0]]);
  const y = valueToY('pan', 0, ROW);
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 101, y + 2), { part: 'point', index: 0 });
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 303, y), { part: 'point', index: 2 }, 'the nearer of two');
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 200, y - 2), { part: 'segment', index: 0 });
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 200, y - 15), { part: 'row' });
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 20, y), { part: 'row' }, 'the hold before the first point');
  assert.deepEqual(laneHit('pan', points, ROW, VIEW, 600, y), { part: 'row' }, 'the hold after the last');
  assert.deepEqual(laneHit('pan', [], ROW, VIEW, 200, y), { part: 'row' });
});

// The automation lanes in the event display (m6a-ui-automation; UI redesign
// 3.2, "Automation lanes"; architecture spec, "Automation", Lanes and
// evaluation): the rows of a track, a value's height in its row and back, the
// value at a frame, the drawn curve and what a pointer is over.
//
// The value is drawn on the fader taper (mixer/taper.ts) for gain and level
// and linearly for pan and a slot's millionths. Between two points the engine
// is linear in the target's unit, in amplitude where one end is minus
// infinity; before the first and after the last point the value holds.
// Positions end at 2^42, so they are exact as numbers here. Pure.

import { formatDb, formatPan } from '../format';
import { MINUS_INFINITY_MILLI_DB, milliDbToPosition, positionToMilliDb } from '../mixer/taper';
import { laneOn, targetKey, type AutomationTarget } from '../model/automation';
import type { AutomationLaneEntity, BusEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { REPEAT_RADIUS, type Viewport } from './geometry';

export { MINUS_INFINITY_MILLI_DB };

// A point is draw()'s disc, the repeat handle's; the inset keeps one at
// either end of the range inside its row.
export const POINT_RADIUS = REPEAT_RADIUS;
export const LANE_INSET = 4;
// How near a press takes a point, and a segment.
const POINT_HIT_PX = 5;
const SEGMENT_HIT_PX = 4;

export type LaneKind = 'gain' | 'level' | 'pan' | 'slot';
export type LanePoint = AutomationLaneEntity['points'][number];

export type LaneName =
  | { readonly kind: 'gain' }
  | { readonly kind: 'pan' }
  | { readonly kind: 'level'; readonly bus: string }
  | { readonly kind: 'slot'; readonly slot: string; readonly param: string };

export interface LaneRow {
  readonly key: string;
  readonly target: AutomationTarget;
  readonly kind: LaneKind;
  // null: no lane yet; the first point drawn makes it.
  readonly lane: AutomationLaneEntity | null;
  readonly name: LaneName;
}

export interface RowBox {
  readonly y: number;
  readonly height: number;
}

const NO_POINTS: readonly LanePoint[] = Object.freeze([]);
export const rowPoints = (row: LaneRow): readonly LanePoint[] => row.lane?.points ?? NO_POINTS;

// The rows of an open track: Volume and Pan always, then the level lanes of
// its sends in their order, then its slots' lanes in chain order.
export function laneRows(snapshot: Snapshot, track: TrackEntity): LaneRow[] {
  const ref = `track:${track.id}`;
  const own = (param: 'gain' | 'pan'): LaneRow => {
    const target = { ref, param };
    return { key: targetKey(target), target, kind: param, lane: laneOn(snapshot, target), name: { kind: param } };
  };
  const rows = [own('gain'), own('pan')];
  for (const id of track.sends ?? []) {
    const target = { ref: `send:${id}`, param: 'level' };
    const lane = laneOn(snapshot, target);
    if (!lane) continue;
    const send = snapshot.entities[`send:${id}`] as SendEntity | undefined;
    const bus = send ? (snapshot.entities[`bus:${send.busId}`] as BusEntity | undefined) : undefined;
    rows.push({ key: targetKey(target), target, kind: 'level', lane, name: { kind: 'level', bus: bus?.name ?? id } });
  }
  for (const id of track.inserts ?? []) {
    const ref = `plugin_slot:${id}`;
    const slot = snapshot.entities[ref] as PluginSlotEntity | undefined;
    for (const lane of snapshot.automationLanes) {
      if (lane.target.ref !== ref) continue;
      const { param } = lane.target;
      rows.push({ key: targetKey(lane.target), target: lane.target, kind: 'slot', lane, name: { kind: 'slot', slot: slot?.name ?? id, param } });
    }
  }
  return rows;
}

// The rows of each track whose lanes are open, by track id; `rowsOf` gives a
// track's shown rows (automation-rows.ts's shownRows over the stored list,
// m5c-ui-clips-automation), laneRows when absent.
export function openLaneRows(
  snapshot: Snapshot | null,
  open: readonly string[],
  rowsOf: (snapshot: Snapshot, track: TrackEntity) => readonly LaneRow[] = laneRows,
): ReadonlyMap<string, readonly LaneRow[]> {
  const rows = new Map<string, readonly LaneRow[]>();
  for (const id of open) {
    const track = snapshot?.entities[`track:${id}`] as TrackEntity | undefined;
    if (snapshot && track) rows.set(id, rowsOf(snapshot, track));
  }
  return rows;
}

// How many each has, as the geometry takes it (Viewport.laneRows).
export const rowCounts = (rows: ReadonlyMap<string, readonly LaneRow[]>): Readonly<Record<string, number>> => Object.fromEntries([...rows].map(([id, list]) => [id, list.length]));

const PAN_MAX = 10_000;
const SLOT_MAX = 1_000_000;
const GAIN_MIN_MILLI_DB = -144_000;
const GAIN_MAX_MILLI_DB = 24_000;

const unit = (position: number): number => Math.min(1, Math.max(0, position));
const isGain = (kind: LaneKind): boolean => kind === 'gain' || kind === 'level';

// A value as a fraction of the row's travel, 0 at the bottom.
export function positionOfValue(kind: LaneKind, value: number): number {
  if (isGain(kind)) return milliDbToPosition(value);
  return kind === 'pan' ? unit((value + PAN_MAX) / (2 * PAN_MAX)) : unit(value / SLOT_MAX);
}

// And back, as the integer the document stores.
export function valueOfPosition(kind: LaneKind, position: number): number {
  const p = unit(position);
  if (isGain(kind)) return clampValue(kind, positionToMilliDb(p));
  return kind === 'pan' ? Math.round(p * 2 * PAN_MAX) - PAN_MAX : Math.round(p * SLOT_MAX);
}

// An integer within the target's range; a gain under -144 dB is silence.
export function clampValue(kind: LaneKind, value: number): number {
  if (isGain(kind)) return value < GAIN_MIN_MILLI_DB ? MINUS_INFINITY_MILLI_DB : Math.round(Math.min(GAIN_MAX_MILLI_DB, value));
  const [low, high] = kind === 'pan' ? [-PAN_MAX, PAN_MAX] : [0, SLOT_MAX];
  return Math.round(Math.min(high, Math.max(low, value)));
}

// A value as a drag's tooltip shows it, the same in every locale.
export function laneValueText(kind: LaneKind, value: number): string {
  if (isGain(kind)) return formatDb(value);
  return kind === 'pan' ? formatPan(value) : `${(value / 10_000).toFixed(1)} %`;
}

const travel = (row: RowBox): number => row.height - 2 * LANE_INSET;

export function valueToY(kind: LaneKind, value: number, row: RowBox): number {
  return row.y + LANE_INSET + travel(row) * (1 - positionOfValue(kind, value));
}

export function yToValue(kind: LaneKind, y: number, row: RowBox): number {
  return valueOfPosition(kind, 1 - (y - row.y - LANE_INSET) / travel(row));
}

// A vertical movement of dy pixels as a fraction of the travel, up positive.
export const travelOf = (dy: number, row: RowBox): number => -dy / travel(row);

// The value at the fraction `t` of a segment from a to b.
function between(kind: LaneKind, a: number, b: number, t: number): number {
  if (a === b || t <= 0) return a;
  if (t >= 1) return b;
  if (isGain(kind) && (a === MINUS_INFINITY_MILLI_DB || b === MINUS_INFINITY_MILLI_DB)) {
    const [end, share] = a === MINUS_INFINITY_MILLI_DB ? [b, t] : [a, 1 - t];
    return end + 20_000 * Math.log10(share);
  }
  return a + (b - a) * t;
}

// The index of the first point after (or at, with `at`) a frame.
function firstFrom(points: readonly LanePoint[], frame: number, at: boolean): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const position = Number(points[mid]!.position);
    if (at ? position >= frame : position > frame) high = mid;
    else low = mid + 1;
  }
  return low;
}

function valueAt(kind: LaneKind, points: readonly LanePoint[], frame: number): number {
  const next = firstFrom(points, frame, false);
  if (next === 0) return points[0]!.value;
  const a = points[next - 1]!;
  const b = points[next];
  if (!b) return a.value;
  const start = Number(a.position);
  return between(kind, a.value, b.value, (frame - start) / (Number(b.position) - start));
}

// The engine's value of the lane at a frame, or null without points.
export function laneValueAt(kind: LaneKind, points: readonly LanePoint[], frame: bigint): number | null {
  return points.length === 0 ? null : valueAt(kind, points, Number(frame));
}

// The points from the view's first frame to its last: [from, to).
export function visiblePoints(points: readonly LanePoint[], view: Viewport): { readonly from: number; readonly to: number } {
  const start = Number(view.scrollFrames);
  return { from: firstFrom(points, start, true), to: firstFrom(points, start + view.width * view.framesPerPixel, false) };
}

export const pointX = (point: LanePoint, view: Viewport): number => (Number(point.position) - Number(view.scrollFrames)) / view.framesPerPixel;

export interface CurvePoint {
  readonly x: number;
  readonly y: number;
}

// The curve across the whole view as line ends: each point in view, and on a
// gain's segments, which the taper bends, every pixel between them. A pixel
// column holding more than four keeps its first, highest, lowest and last.
export function curvePoints(kind: LaneKind, points: readonly LanePoint[], row: RowBox, view: Viewport): CurvePoint[] {
  if (points.length === 0) return [];
  const out: CurvePoint[] = [];
  let column: CurvePoint[] = [];
  const flush = () => {
    if (column.length > 4) {
      let low = 0;
      let high = 0;
      column.forEach((p, i) => {
        if (p.y < column[low]!.y) low = i;
        if (p.y > column[high]!.y) high = i;
      });
      const keep = [...new Set([0, low, high, column.length - 1])].sort((a, b) => a - b);
      out.push(...keep.map((i) => column[i]!));
    } else out.push(...column);
    column = [];
  };
  const push = (x: number, value: number) => {
    if (column.length > 0 && Math.floor(column[0]!.x) !== Math.floor(x)) flush();
    column.push({ x, y: valueToY(kind, value, row) });
  };
  const start = Number(view.scrollFrames);
  const valueOf = (x: number) => valueAt(kind, points, start + x * view.framesPerPixel);
  const { from, to } = visiblePoints(points, view);
  // The pixels strictly between two line ends, on a segment the taper bends.
  const bend = (after: number, before: number, index: number) => {
    if (!isGain(kind) || index === 0 || index === points.length || points[index - 1]!.value === points[index]!.value) return;
    for (let x = Math.floor(after) + 1; x < before; x += 1) push(x, valueOf(x));
  };
  let last = 0;
  push(0, valueOf(0));
  for (let i = from; i < to; i += 1) {
    const x = pointX(points[i]!, view);
    bend(last, x, i);
    push(x, points[i]!.value);
    last = x;
  }
  bend(last, view.width, to);
  push(view.width, valueOf(view.width));
  flush();
  return out;
}

export type LaneHit = { readonly part: 'point'; readonly index: number } | { readonly part: 'segment'; readonly index: number } | { readonly part: 'row' };

// What a press at (x, y) in the row is on: the nearest point in reach, then
// the line between two points (`index` the first of them), else the row.
export function laneHit(kind: LaneKind, points: readonly LanePoint[], row: RowBox, view: Viewport, x: number, y: number): LaneHit {
  const frameAt = (at: number) => Number(view.scrollFrames) + at * view.framesPerPixel;
  let nearest: { index: number; distance: number } | null = null;
  const end = firstFrom(points, frameAt(x + POINT_HIT_PX), false);
  for (let i = firstFrom(points, frameAt(x - POINT_HIT_PX), true); i < end; i += 1) {
    const distance = Math.hypot(pointX(points[i]!, view) - x, valueToY(kind, points[i]!.value, row) - y);
    if (distance <= POINT_HIT_PX && (!nearest || distance < nearest.distance)) nearest = { index: i, distance };
  }
  if (nearest) return { part: 'point', index: nearest.index };
  const next = firstFrom(points, frameAt(x), false);
  if (next === 0 || next === points.length) return { part: 'row' };
  // A steep line is taken by its height a little to either side, too.
  const left = Math.max(x - SEGMENT_HIT_PX, pointX(points[next - 1]!, view));
  const right = Math.min(x + SEGMENT_HIT_PX, pointX(points[next]!, view));
  const ys = [left, x, right].map((at) => valueToY(kind, valueAt(kind, points, frameAt(at)), row));
  const near = y >= Math.min(...ys) - SEGMENT_HIT_PX && y <= Math.max(...ys) + SEGMENT_HIT_PX;
  return near ? { part: 'segment', index: next - 1 } : { part: 'row' };
}

// The row's scale (m5c-ui-clips-automation; UI redesign 11.1, "Rows and the
// lane header"; automation-a's .gl lines): for gain and level +6, 0, -12 and
// -40 dB on the fader taper; for pan R, C and L; for a slot 100 %, 50 % and
// 0 %. Top to bottom, at their values' heights.
export interface ScaleMark {
  readonly label: string;
  readonly y: number;
}

const GAIN_MARKS: ReadonlyArray<readonly [string, number]> = [['+6', 6000], ['0', 0], ['-12', -12000], ['-40', -40000]];
const PAN_MARKS: ReadonlyArray<readonly [string, number]> = [['R', PAN_MAX], ['C', 0], ['L', -PAN_MAX]];
const SLOT_MARKS: ReadonlyArray<readonly [string, number]> = [['100 %', SLOT_MAX], ['50 %', SLOT_MAX / 2], ['0 %', 0]];

export function scaleMarks(kind: LaneKind, row: RowBox): ScaleMark[] {
  const marks = isGain(kind) ? GAIN_MARKS : kind === 'pan' ? PAN_MARKS : SLOT_MARKS;
  return marks.map(([label, value]) => ({ label, y: valueToY(kind, value, row) }));
}

// The value at the cursor in a lane header (automation-a's .l2 "At cursor"):
// the lane's value at the frame; without points the target's own value (a
// track's gain or pan, a send's level); a slot's parameter without points has
// none to show.
export function cursorValueText(snapshot: Snapshot, row: LaneRow, frame: bigint): string {
  const value = laneValueAt(row.kind, rowPoints(row), frame);
  if (value !== null) return laneValueText(row.kind, value);
  const own = ownValue(snapshot, row);
  return own === null ? '—' : laneValueText(row.kind, own);
}

function ownValue(snapshot: Snapshot, row: LaneRow): number | null {
  const entity = snapshot.entities[row.target.ref] as { readonly gainMilliDb?: number; readonly pan?: number; readonly levelMilliDb?: number } | undefined;
  if (!entity) return null;
  if (row.kind === 'gain') return entity.gainMilliDb ?? 0;
  if (row.kind === 'pan') return entity.pan ?? 0;
  if (row.kind === 'level') return entity.levelMilliDb ?? 0;
  return null;
}

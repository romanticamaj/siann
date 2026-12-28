// Editing an automation lane's points (m6a-ui-automation; UI redesign 3.2,
// "Automation lanes"): what a press, a drag and Delete make of the list, and
// the one command a release sends. Points stay in order, at distinct frames
// from 0 to 2^42, whatever the pointer does; values follow the row's height.

import { laneOn, type AutomationTarget } from '../model/automation';
import type { Snapshot } from '../model/read-model';
import { clampValue, laneValueAt, positionOfValue, travelOf, valueOfPosition, type LaneKind, type LanePoint, type LaneRow, type RowBox } from './automation-lanes';
import type { TimelineCommand } from './commands';

const MAX_POSITION = 1n << 42n;

const clampFrame = (frame: bigint): bigint => (frame < 0n ? 0n : frame > MAX_POSITION ? MAX_POSITION : frame);

// A point at `frame`; at a point's own frame it sets that point.
export function addPoint(points: readonly LanePoint[], kind: LaneKind, frame: bigint, value: number): { readonly points: LanePoint[]; readonly position: string } {
  const at = clampFrame(frame);
  const point = { position: at.toString(), value: clampValue(kind, value) };
  const index = points.findIndex((p) => BigInt(p.position) >= at);
  const next = [...points];
  if (index < 0) next.push(point);
  else next.splice(index, next[index]!.position === point.position ? 1 : 0, point);
  return { points: next, position: point.position };
}

// A click on a segment (m5c-ui-clips-automation; UI redesign 11.1, "A click
// adds a point"): a point at the frame with the curve's value there, so the
// shape does not change.
export function segmentPoint(points: readonly LanePoint[], kind: LaneKind, frame: bigint): { readonly points: LanePoint[]; readonly position: string } {
  return addPoint(points, kind, frame, laneValueAt(kind, points, frame) ?? 0);
}

// A value moved by a fraction of the row's travel; exact without one.
export function shiftValue(kind: LaneKind, value: number, dPosition: number): number {
  return dPosition === 0 ? value : valueOfPosition(kind, positionOfValue(kind, value) + dPosition);
}

// The selected points moved as a group: each stays one frame short of an
// unselected neighbour, so the tightest one holds them all.
export function movePoints(
  points: readonly LanePoint[],
  kind: LaneKind,
  selected: ReadonlySet<string>,
  delta: bigint,
  dPosition: number,
): { readonly points: LanePoint[]; readonly selected: string[] } {
  let low = -MAX_POSITION;
  let high = MAX_POSITION;
  points.forEach((point, i) => {
    if (!selected.has(point.position)) return;
    const at = BigInt(point.position);
    const before = points[i - 1];
    const after = points[i + 1];
    const least = before ? (selected.has(before.position) ? null : BigInt(before.position) + 1n - at) : -at;
    const most = after ? (selected.has(after.position) ? null : BigInt(after.position) - 1n - at) : MAX_POSITION - at;
    if (least !== null && least > low) low = least;
    if (most !== null && most < high) high = most;
  });
  const by = delta < low ? low : delta > high ? high : delta;
  const moved: string[] = [];
  const next = points.map((point) => {
    if (!selected.has(point.position)) return point;
    const position = (BigInt(point.position) + by).toString();
    moved.push(position);
    return { position, value: shiftValue(kind, point.value, dPosition) };
  });
  return { points: next, selected: moved };
}

// A segment's drag: its two points, in value only.
export function moveSegment(points: readonly LanePoint[], kind: LaneKind, index: number, dPosition: number): LanePoint[] {
  return points.map((point, i) => (i === index || i === index + 1 ? { position: point.position, value: shiftValue(kind, point.value, dPosition) } : point));
}

export function removePoints(points: readonly LanePoint[], selected: ReadonlySet<string>): LanePoint[] {
  return points.filter((point) => !selected.has(point.position));
}

// The command that gives the target these points: the whole list on its lane,
// or a reading lane `newLaneId` with them. null when nothing changes.
export function laneCommand(snapshot: Snapshot, target: AutomationTarget, points: readonly LanePoint[], newLaneId: string | null): TimelineCommand | null {
  const lane = laneOn(snapshot, target);
  const list = points.map(({ position, value }) => ({ position, value }));
  if (lane) {
    const same = lane.points.length === list.length && lane.points.every((p, i) => p.position === list[i]!.position && p.value === list[i]!.value);
    return same ? null : { commands: [{ op: 'automation.set_points', laneId: lane.id, points: list }], expectedRevision: snapshot.revision };
  }
  if (list.length === 0 || newLaneId === null) return null;
  return { commands: [{ op: 'automation.add_lane', laneId: newLaneId, target, points: list, read: true }], expectedRevision: snapshot.revision };
}

// An open gesture on a lane row: what was pressed, and the pointer so far.
export interface LaneDrag {
  readonly row: LaneRow;
  readonly box: RowBox;
  readonly snapshot: Snapshot;
  // The points the gesture began on; a drawn point is among them already.
  readonly points: readonly LanePoint[];
  readonly grabbed: { readonly part: 'points'; readonly positions: ReadonlySet<string>; readonly at: string } | { readonly part: 'segment'; readonly index: number };
  // The Draw tool placed a point with the press: the release commits it without a move too.
  readonly drawn: boolean;
  // Where a segment was pressed (m5c-ui-clips-automation): released there,
  // within DRAG_THRESHOLD_PX, the press adds a point on the curve.
  readonly at?: bigint;
  readonly startX: number;
  readonly startY: number;
  dx: number;
  dy: number;
  noSnap: boolean;
  moved: boolean;
}

export interface LaneDragged {
  readonly points: readonly LanePoint[];
  // The selected points' frames after the drag (empty for a segment's).
  readonly selected: readonly string[];
  // The point the tooltip shows: the one under the pointer, or a segment's first.
  readonly shown: LanePoint;
}

// What a lane drag ends in so far. `time` is the pointer's travel in frames,
// 0 while it moved up or down only, so a vertical drag keeps a point's frame;
// the grabbed point snaps and the others keep their distance to it.
export function laneDragged(drag: LaneDrag, time: bigint, snap: (frame: bigint) => bigint): LaneDragged {
  const { kind } = drag.row;
  const height = drag.moved ? travelOf(drag.dy, drag.box) : 0;
  if (drag.grabbed.part === 'segment') {
    if (!drag.moved && drag.at !== undefined) {
      const added = segmentPoint(drag.points, kind, drag.at);
      return { points: added.points, selected: [added.position], shown: added.points.find((p) => p.position === added.position)! };
    }
    const points = moveSegment(drag.points, kind, drag.grabbed.index, height);
    return { points, selected: [], shown: points[drag.grabbed.index]! };
  }
  const { positions, at } = drag.grabbed;
  const from = BigInt(at);
  const delta = drag.moved && time !== 0n ? clampFrame(snap(clampFrame(from + time))) - from : 0n;
  const { points, selected } = movePoints(drag.points, kind, positions, delta, height);
  return { points, selected, shown: points[drag.points.findIndex((p) => p.position === at)]! };
}

// The Range Selection tool's range (m6a-ui-tools; UI redesign spec 3.2, "The
// Range Selection tool"): a span of time over contiguous tracks, from a drag.
// Both frames are snapped as an edit's single frame is (the caller's Snapper:
// snap.ts snapperFor, the identity with Ctrl), never before 0, and the tracks
// are every lane from the one under the press to the one under the pointer,
// in track order. A range of zero length is none. Framework-free.

import type { Snapper } from './snap';

export interface TimeRange {
  // The first frame of the range and the frame after its last.
  readonly start: bigint;
  readonly end: bigint;
  // Its tracks, in track order.
  readonly trackIds: readonly string[];
}

// One end of the drag: the frame under the pointer and the track of its lane.
export interface RangePoint {
  readonly frame: bigint;
  readonly trackId: string;
}

export function rangeFromDrag(order: readonly string[], from: RangePoint, to: RangePoint, snap: Snapper): TimeRange | null {
  const a = order.indexOf(from.trackId);
  const b = order.indexOf(to.trackId);
  if (a < 0 || b < 0) return null;
  const clamp = (frame: bigint) => {
    const snapped = snap(frame < 0n ? 0n : frame);
    return snapped < 0n ? 0n : snapped;
  };
  const x = clamp(from.frame);
  const y = clamp(to.frame);
  const start = x < y ? x : y;
  const end = x < y ? y : x;
  if (end <= start) return null;
  return { start, end, trackIds: order.slice(Math.min(a, b), Math.max(a, b) + 1) };
}

export function rangeLength(range: TimeRange): bigint {
  return range.end - range.start;
}

// The range on a session whose tracks may have changed: the tracks it no
// longer has are dropped, and without any track there is no range. The same
// object when nothing changed.
export function pruneRange(range: TimeRange | null, order: readonly string[]): TimeRange | null {
  if (!range) return null;
  const present = new Set(order);
  const kept = range.trackIds.filter((id) => present.has(id));
  if (kept.length === range.trackIds.length) return range;
  return kept.length === 0 ? null : { ...range, trackIds: kept };
}

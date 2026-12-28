// Where the event display's drag tooltip goes (UI redesign 11.1, "The drag
// tooltip and a muted clip"): TOOLTIP_GAP right of and below the pointer,
// and inside its container wherever the pointer is. A box that would cross
// the right edge goes to the pointer's left, one that would cross the bottom
// edge above it; with room on neither side it is held at the edge. Pure, so
// TimelineCanvas measures and this decides.

export const TOOLTIP_GAP = 12;

interface Point {
  readonly x: number;
  readonly y: number;
}
interface Size {
  readonly width: number;
  readonly height: number;
}

function along(pointer: number, size: number, room: number): number {
  const after = pointer + TOOLTIP_GAP;
  const before = pointer - TOOLTIP_GAP - size;
  const at = after + size <= room ? after : before >= 0 ? before : after;
  return Math.round(Math.max(0, Math.min(at, room - size)));
}

// The tooltip's top left corner in its container's coordinates.
export function tooltipAt(pointer: Point, size: Size, bounds: Size): Point {
  return { x: along(pointer.x, size.width, bounds.width), y: along(pointer.y, size.height, bounds.height) };
}

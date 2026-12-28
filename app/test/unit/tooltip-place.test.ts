// Where the event display's drag tooltip goes (m5c-ui-clips-automation; UI
// redesign 11.1, "The drag tooltip and a muted clip"): 12 px right of and
// below the pointer, and inside its container whatever the pointer's place.
// At the right edge it goes to the pointer's left, at the bottom above it;
// a box wider than the room on both sides is held at the nearer edge.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TOOLTIP_GAP, tooltipAt } from '../../src/renderer/timeline/tooltip-place';

const BOUNDS = { width: 800, height: 400 };
const SIZE = { width: 150, height: 40 };

test('with room, the tooltip is the gap right of and below the pointer', () => {
  assert.equal(TOOLTIP_GAP, 12);
  assert.deepEqual(tooltipAt({ x: 100, y: 100 }, SIZE, BOUNDS), { x: 112, y: 112 });
});

test('a tooltip that would cross the right edge goes to the pointer\'s left', () => {
  // 700 + 12 + 150 = 862 > 800.
  assert.deepEqual(tooltipAt({ x: 700, y: 100 }, SIZE, BOUNDS), { x: 700 - 12 - 150, y: 112 });
  // The last place it fits on the right: 638 + 12 + 150 = 800.
  assert.deepEqual(tooltipAt({ x: 638, y: 100 }, SIZE, BOUNDS), { x: 650, y: 112 });
  assert.deepEqual(tooltipAt({ x: 639, y: 100 }, SIZE, BOUNDS), { x: 639 - 162, y: 112 });
});

test('a tooltip that would cross the bottom edge goes above the pointer', () => {
  assert.deepEqual(tooltipAt({ x: 100, y: 380 }, SIZE, BOUNDS), { x: 112, y: 380 - 12 - 40 });
  assert.deepEqual(tooltipAt({ x: 790, y: 395 }, SIZE, BOUNDS), { x: 790 - 162, y: 395 - 52 });
});

test('the box is inside the container at every pointer, also one past the edges or in a container too small to flip in', () => {
  for (const bounds of [BOUNDS, { width: 200, height: 60 }, { width: 100, height: 30 }]) {
    for (let x = -40; x <= bounds.width + 40; x += 7) {
      for (let y = -40; y <= bounds.height + 40; y += 7) {
        const at = tooltipAt({ x, y }, SIZE, bounds);
        assert.ok(at.x >= 0 && at.y >= 0, `${x},${y} in ${bounds.width}: not before the start`);
        if (SIZE.width <= bounds.width) assert.ok(at.x + SIZE.width <= bounds.width, `${x},${y} in ${bounds.width}: right edge`);
        if (SIZE.height <= bounds.height) assert.ok(at.y + SIZE.height <= bounds.height, `${x},${y} in ${bounds.height}: bottom edge`);
      }
    }
  }
  // No room on either side of the pointer: held at the edge, whole numbers.
  assert.deepEqual(tooltipAt({ x: 100.4, y: 30.6 }, SIZE, { width: 200, height: 60 }), { x: 50, y: 20 });
});

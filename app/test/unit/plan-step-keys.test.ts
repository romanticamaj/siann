// The keyboard path of plans-a (m5c-ui-plans; UI redesign 11.1, "Keys"):
// Alt+Down / Alt+Up move to a step and put the focus on it, and Space ticks
// the focused step. plans/step-focus.ts holds the two pure parts: which
// element of a step row takes the focus (its tick, or its target button when
// the tick cannot change now), and which key ticks (Space alone). Space is
// not a right-zone binding: the window's Space (transport.toggle) still
// plays from anywhere else in the zone, and the step's tick handles the key
// itself before the window's listener sees it (Shell.tsx skips an event
// whose default was prevented). The e2e is keymap.spec.ts (g).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CUBASE_PRESET } from '../../src/renderer/keys/preset-cubase';
import { focusStep, ticksOnKey } from '../../src/renderer/plans/step-focus';

const key = (code: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  code,
  key: code === 'Space' ? ' ' : code,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

test('Space alone ticks; with a modifier, or another key, it does not', () => {
  assert.equal(ticksOnKey(key('Space')), true);
  for (const mods of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) assert.equal(ticksOnKey(key('Space', mods)), false, JSON.stringify(mods));
  for (const code of ['Enter', 'KeyA', 'ArrowDown']) assert.equal(ticksOnKey(key(code)), false, code);
});

test('Space stays the window\'s transport key: no right-zone binding takes it from the zone', () => {
  const space = CUBASE_PRESET.filter((b) => b.chord === 'Space');
  assert.deepEqual(space.map((b) => `${b.scope}:${b.commandId}`), ['window:transport.toggle']);
});

// A fake step list: each row a [tick enabled?, has tick?] pair.
function list(rows: ReadonlyArray<{ tick?: 'on' | 'disabled' | 'none' }>) {
  const focused: string[] = [];
  const el = (name: string) => ({ focus: () => focused.push(name) });
  const root = {
    querySelectorAll(selector: string) {
      assert.equal(selector, '[data-part="plan-steps"] > [data-part-item="plan-step"]');
      return rows.map((row, index) => ({
        querySelector(inner: string) {
          if (inner === 'button.cb:not(:disabled)') return row.tick === 'on' || row.tick === undefined ? el(`tick-${index}`) : null;
          if (inner === 'button.go') return el(`go-${index}`);
          return null;
        },
      }));
    },
  };
  return { root, focused };
}

test('focusStep puts the focus on the step\'s tick, or on its target button when the tick cannot change', () => {
  const { root, focused } = list([{}, { tick: 'disabled' }, { tick: 'none' }]);
  assert.equal(focusStep(root, 0), true);
  assert.equal(focusStep(root, 1), true);
  assert.equal(focusStep(root, 2), true);
  assert.deepEqual(focused, ['tick-0', 'go-1', 'go-2']);
  assert.equal(focusStep(root, 3), false, 'no such step');
  assert.equal(focusStep(null, 0), false, 'no list');
});

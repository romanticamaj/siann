// The monitor button's long press (m5c-ui-record-path; UI redesign 11.1): held
// 500 ms it opens the menu and the release sends no toggle; released before,
// it is a click. On an injected clock, no wall-clock sleep.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LONG_PRESS_MS, LongPress } from '../../src/renderer/shell/long-press';
import { FakeScheduler } from './support/fakes';

test('a press held 500 ms opens the menu once and its release is no click', () => {
  assert.equal(LONG_PRESS_MS, 500);
  const clock = new FakeScheduler();
  let opened = 0;
  const press = new LongPress(clock.schedule, () => (opened += 1));
  press.down();
  assert.equal(clock.pending().length, 1);
  clock.fire(500);
  assert.equal(opened, 1);
  assert.equal(press.up(), false, 'the release after a long press sends no toggle');
});

test('a short press is a click and opens nothing; a cancelled press is forgotten', () => {
  const clock = new FakeScheduler();
  let opened = 0;
  const press = new LongPress(clock.schedule, () => (opened += 1));
  press.down();
  assert.equal(press.up(), true);
  assert.equal(clock.pending().length, 0, 'the timer is cancelled');
  assert.equal(opened, 0);
  press.down();
  press.cancel();
  assert.equal(clock.pending().length, 0);
  assert.equal(opened, 0);
  // The next press starts afresh.
  press.down();
  assert.equal(press.up(), true);
});

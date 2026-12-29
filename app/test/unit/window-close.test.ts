// The shell's side of the feedback window (m5c-ui-feedback-window; UI
// redesign 11.1; architecture spec, "Process model"): the IPC handlers of the
// engine's state and Retry answer only the window's own page, and the
// window's close while the renderer records asks the renderer and waits for
// the answer at most a bounded time, so a wedged renderer still quits. Fake
// scheduler, no Electron.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { engineIpcHandlers } from '../../src/main/engine-ipc';
import { CLOSE_ANSWER_MS, WindowCloseGuard } from '../../src/main/close-guard';

class FakeScheduler {
  readonly timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  readonly schedule = (fn: () => void, ms: number): (() => void) => {
    const timer = { fn, ms, cancelled: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  live() {
    return this.timers.filter((t) => !t.cancelled);
  }
  fire(): void {
    const timer = this.live()[0]!;
    timer.cancelled = true;
    timer.fn();
  }
}

const OWN = { sender: 'window' };
const OTHER = { sender: 'stranger' };

test("the engine's state and Retry answer the window's own page only", () => {
  let retries = 0;
  const handlers = engineIpcHandlers({
    fromApp: (event) => (event as typeof OWN).sender === 'window',
    supervisor: { state: () => ({ kind: 'restarting', inMs: 4000, attempt: 3, code: 1, signal: null, stderr: ['x'] }), retryNow: () => void (retries += 1) },
  });
  assert.deepEqual(handlers.state(OWN), { kind: 'restarting', inMs: 4000, attempt: 3, code: 1, signal: null, stderr: ['x'] });
  assert.equal(handlers.state(OTHER), null);
  handlers.retry(OTHER);
  assert.equal(retries, 0, 'another sender cannot restart the engine');
  handlers.retry(OWN);
  assert.equal(retries, 1);
});

function rig(recording: boolean) {
  const scheduler = new FakeScheduler();
  const calls: string[] = [];
  const state = { recording };
  const guard = new WindowCloseGuard({
    schedule: scheduler.schedule,
    recording: () => state.recording,
    ask: () => void calls.push('ask'),
    close: () => void calls.push('close'),
  });
  const closeEvent = () => {
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    guard.onClose(event);
    return event.prevented;
  };
  return { scheduler, calls, state, guard, closeEvent };
}

test('a close while nothing records goes through without a question', () => {
  const r = rig(false);
  assert.equal(r.closeEvent(), false);
  assert.deepEqual(r.calls, []);
  assert.equal(r.scheduler.live().length, 0);
});

test('a close while recording is held and asked; Stop and close closes, Keep recording keeps the window', () => {
  const r = rig(true);
  assert.equal(r.closeEvent(), true, 'held');
  assert.deepEqual(r.calls, ['ask']);
  assert.equal(r.scheduler.live()[0]!.ms, CLOSE_ANSWER_MS);
  // A second close while the question is open is held without asking again.
  assert.equal(r.closeEvent(), true);
  assert.deepEqual(r.calls, ['ask']);
  r.guard.answer(false);
  assert.equal(r.scheduler.live().length, 0, 'the wait is cancelled');
  assert.deepEqual(r.calls, ['ask']);
  // Asked again, and this time Stop and close.
  assert.equal(r.closeEvent(), true);
  r.guard.answer(true);
  assert.deepEqual(r.calls, ['ask', 'ask', 'close']);
  // The close it starts goes through.
  assert.equal(r.closeEvent(), false);
});

test('the wait for the answer is bounded: a wedged renderer still closes', () => {
  assert.equal(CLOSE_ANSWER_MS, 5000);
  const r = rig(true);
  r.closeEvent();
  r.scheduler.fire();
  assert.deepEqual(r.calls, ['ask', 'close']);
  assert.equal(r.closeEvent(), false);
  // A late answer changes nothing.
  r.guard.answer(false);
  assert.deepEqual(r.calls, ['ask', 'close']);
});

test('an answer without a question is ignored', () => {
  const r = rig(true);
  r.guard.answer(true);
  assert.deepEqual(r.calls, []);
});

test('the window says it shows the question: the bound is lifted and the user answers in their own time', () => {
  const r = rig(true);
  r.closeEvent();
  r.guard.shown();
  assert.equal(r.scheduler.live().length, 0);
  // Another close while the question is up stays held.
  assert.equal(r.closeEvent(), true);
  r.guard.answer(true);
  assert.deepEqual(r.calls, ['ask', 'close']);
});

test('shown without a question is ignored', () => {
  const r = rig(true);
  r.guard.shown();
  assert.equal(r.closeEvent(), true);
  assert.equal(r.scheduler.live().length, 1);
});

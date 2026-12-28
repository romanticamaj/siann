// Which plan the card shows after a decision, and when the Apply shortcut may
// run (m5c-ui-plans, the review at landing; UI redesign 11.1): a plan that
// was selected and is now decided (applied, rejected or undone) leaves the
// card empty until the user picks another, so a second press never lands on
// a plan the user did not choose; with nothing selected the card is the
// newest waiting plan. The shortcut (plans.primary, Ctrl+Return) ignores a
// key repeat and needs a fresh press: one that follows a release, also after
// the card's plan changed while the key was held.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CommandRegistry } from '../../src/renderer/keys/commands';
import { NO_NAMES as NAMES } from '../../src/renderer/plans/describe';
import { groupsOf } from '../../src/renderer/plans/history';
import { APPLY_SETTLE_MS, ApplyArm, cardPlan, SettleGate } from '../../src/renderer/plans/selection';
import { entry, hashOf } from './support/plans';

const A = hashOf('a');
const B = hashOf('b');
const C = hashOf('c');

test('a selected plan that is decided leaves the card empty: it never jumps to another waiting plan', () => {
  for (const decided of ['applied', 'rejected', 'rolled_back']) {
    const plans = [entry(A, decided), entry(B, 'validated'), entry(C, 'validated')];
    assert.equal(cardPlan(plans, A), undefined, decided);
  }
  const plans = [entry(A, 'validated'), entry(B, 'validated')];
  assert.equal(cardPlan(plans, A)?.hash, A, 'the selected plan while it waits');
  assert.equal(cardPlan([entry(A, 'approved'), entry(B, 'validated')], A)?.hash, A, 'approved still waits');
});

test('nothing selected, or a selection the store does not hold: the newest waiting plan', () => {
  const plans = [entry(A, 'applied'), entry(B, 'validated'), entry(C, 'validated')];
  assert.equal(cardPlan(plans, null)?.hash, C);
  assert.equal(cardPlan(plans, hashOf('9'))?.hash, C, 'a plan that has not arrived yet');
  assert.equal(cardPlan([entry(A, 'applied')], null), undefined);
});

test('the groups with a decided selection: no card, every waiting plan a row to pick, no position', () => {
  const plans = [entry(A, 'applied'), entry(B, 'validated'), entry(C, 'validated')];
  const groups = groupsOf(plans, A, { heard: 'main', preview: null }, 0, new Map(), 'en', NAMES);
  assert.equal(groups.card, undefined);
  assert.deepEqual(groups.waiting.map((row) => row.hash), [C, B]);
  assert.equal(groups.waitingCount, 2);
  assert.equal(groups.cardPosition, null);
  assert.deepEqual(groups.history.map((row) => row.hash), [A]);
});

// plans-a's "第 1 份": the waiting plans are numbered by arrival, the oldest
// No. 1, whichever is on the card (the review of 2026-12-28).
test('the card\'s place counts the waiting plans by arrival: the oldest is No. 1', () => {
  const plans = [entry(A, 'applied'), entry(B, 'validated'), entry(C, 'validated')];
  const at = (selected: string | null) => groupsOf(plans, selected, { heard: 'main', preview: null }, 0, new Map(), 'en', NAMES).cardPosition;
  assert.equal(at(B), 1, 'the first to arrive');
  assert.equal(at(C), 2);
  assert.equal(at(null), 2, 'the default card is the newest, the last to arrive');
  // The rows under the card stay newest first.
  const three = [entry(A, 'validated'), entry(B, 'validated'), entry(C, 'validated')];
  const groups = groupsOf(three, A, { heard: 'main', preview: null }, 0, new Map(), 'en', NAMES);
  assert.equal(groups.cardPosition, 1);
  assert.deepEqual(groups.waiting.map((row) => row.hash), [C, B]);
});

test('the Apply shortcut ignores a key repeat', () => {
  const arm = new ApplyArm();
  assert.equal(arm.press(A, false), true, 'the first press');
  assert.equal(arm.press(A, true), false, 'held: a repeat');
  assert.equal(arm.press(A, true), false);
  arm.release();
  assert.equal(arm.press(A, true), false, 'a repeat is never a press');
  assert.equal(arm.press(A, false), true);
});

test('after the shown plan changes, Apply needs a fresh press: a release first', () => {
  const arm = new ApplyArm();
  assert.equal(arm.press(A, false), true);
  // The card moves to B while the key is still down: nothing runs on B, repeat flag or not.
  arm.show(B);
  assert.equal(arm.press(B, true), false);
  assert.equal(arm.press(B, false), false, 'no release seen since the press on A');
  arm.release();
  assert.equal(arm.press(B, false), true, 'a fresh press');
  // A press that found nothing to run still holds the key: a plan arriving under it is not applied.
  arm.release();
  assert.equal(arm.press(null, false), true);
  arm.show(C);
  assert.equal(arm.press(C, true), false);
  arm.release();
  assert.equal(arm.press(C, false), true);
});

test('a command handler is told whether the key is a repeat', () => {
  const registry = new CommandRegistry();
  const seen: Array<boolean | undefined> = [];
  registry.register('right', 'plans.primary', (context) => {
    seen.push(context?.repeat);
    return true;
  });
  registry.run('right', 'plans.primary', { repeat: true });
  registry.run('right', 'plans.primary', { repeat: false });
  registry.run('right', 'plans.primary');
  assert.deepEqual(seen, [true, false, undefined]);
});

// A plan that has just taken the card cannot be applied at once (the review
// at landing, 2026-12-25): a click or a key aimed at what was there before
// must not land on it. Apply is off for APPLY_SETTLE_MS after the card's plan
// changes, by a timer the gate is given (a controlled one here, no sleep).
class FakeTimers {
  now = 0;
  readonly #pending = new Map<number, { at: number; run: () => void }>();
  #next = 1;
  set = (run: () => void, ms: number): number => {
    const handle = this.#next++;
    this.#pending.set(handle, { at: this.now + ms, run });
    return handle;
  };
  clear = (handle: unknown): void => {
    this.#pending.delete(handle as number);
  };
  advance(ms: number): void {
    this.now += ms;
    for (const [handle, timer] of [...this.#pending]) {
      if (timer.at > this.now) continue;
      this.#pending.delete(handle);
      timer.run();
    }
  }
  get pending(): number {
    return this.#pending.size;
  }
}

test('Apply settles for 600 ms after the card\'s plan changes, for any change of the shown hash', () => {
  assert.equal(APPLY_SETTLE_MS, 600);
  const timers = new FakeTimers();
  let settled = 0;
  const gate = new SettleGate(timers, () => (settled += 1));
  assert.equal(gate.settling(null), false, 'no card: nothing to hold back');
  // A plan arrives on the empty card: settling before show() ran, and until the time is up.
  assert.equal(gate.settling(A), true, 'at the render that first shows it');
  gate.show(A);
  timers.advance(APPLY_SETTLE_MS - 1);
  assert.equal(gate.settling(A), true);
  assert.equal(settled, 0);
  timers.advance(1);
  assert.equal(gate.settling(A), false);
  assert.equal(settled, 1, 'the listener is told once, to draw the button enabled');
  // The same plan shown again changes nothing.
  gate.show(A);
  assert.equal(timers.pending, 0);
  // Another plan takes the card: the time starts again, and again if it changes under way.
  gate.show(B);
  assert.equal(gate.settling(B), true);
  timers.advance(400);
  gate.show(C);
  timers.advance(400);
  assert.equal(gate.settling(C), true, '400 ms after C, not 800 after B');
  assert.equal(timers.pending, 1, 'one timer');
  timers.advance(200);
  assert.equal(gate.settling(C), false);
  assert.equal(gate.settling(B), true, 'only the plan that settled');
  // The card emptied and the same plan back: it settles anew.
  gate.show(null);
  assert.equal(gate.settling(C), true);
  gate.show(C);
  gate.dispose();
  assert.equal(timers.pending, 0);
  // Disposed and shown to again (an effect run twice): it settles, it is not stuck.
  gate.show(C);
  assert.equal(timers.pending, 1);
  timers.advance(APPLY_SETTLE_MS);
  assert.equal(gate.settling(C), false);
});


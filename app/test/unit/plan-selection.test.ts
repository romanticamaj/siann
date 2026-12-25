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
import { ApplyArm, cardPlan } from '../../src/renderer/plans/selection';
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

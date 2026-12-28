// The audition's keys (m5b-ui-audition; UI redesign 3.6, 4.3, 4.5 C4):
// Shift+A (audition.flip, window scope) hears the other side while a plan is
// auditioned and declines otherwise, so the key keeps its default; Ctrl+Return
// (Mod+Enter in the preset: Cmd+Return on macOS) with the right zone focused
// (plans.primary) runs the selected plan's primary action, Approve N of M,
// Apply or Merge, when it can run. Neither fires while a text field has the
// focus, and neither takes a key Cubase gives to another command.
// Since m5c-ui-plans (UI redesign 3.6, 11.1) Shift+A is the card's A/B: from
// the original it previews the card's ticked steps (audition.preview), from a
// preview or a branch it goes back; Ctrl+Return runs Apply N / M or Apply;
// Alt+Down / Alt+Up step through the plan and Escape stops a preview, in the
// right zone only.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { COMMAND_IDS, CommandRegistry } from '../../src/renderer/keys/commands';
import { chordOf, resolveKey, type KeyInput } from '../../src/renderer/keys/dispatcher';
import { CUBASE_PRESET } from '../../src/renderer/keys/preset-cubase';
import { PlanStore } from '../../src/renderer/model/plan-store';
import { actionSet, primaryAction, type Audition } from '../../src/renderer/plans/actions';
import { selection } from '../../src/renderer/plans/diff';
import { flipAction, flipTarget } from '../../src/renderer/plans/hearing';
import { BRANCH, entry, hashOf, MIX_STEPS, planObject } from './support/plans';

const NONE = { ctrl: false, alt: false, shift: false, meta: false };
const input = (patch: Partial<KeyInput>): KeyInput => ({ code: 'KeyA', key: 'a', modifiers: NONE, targetIsTextField: false, focusedZone: 'project', platform: 'other', ...patch });

test('the command ids and the preset rows', () => {
  assert.ok(COMMAND_IDS.includes('audition.flip'));
  assert.ok(COMMAND_IDS.includes('plans.primary'));
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.commandId === 'audition.flip'), [{ chord: 'Shift+A', commandId: 'audition.flip', scope: 'window' }]);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.commandId === 'plans.primary'), [{ chord: 'Mod+Enter', commandId: 'plans.primary', scope: 'right' }]);
  // No other row takes these chords; Enter and NumpadEnter keep theirs.
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.chord === 'Shift+A').map((b) => b.commandId), ['audition.flip']);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.chord === 'Mod+Enter').map((b) => b.commandId), ['plans.primary']);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.chord === 'Enter' && b.scope !== 'right').map((b) => b.commandId), ['focus.enterZone']);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.chord === 'NumpadEnter').map((b) => b.commandId), ['transport.start']);
  // Cubase's Select None is Ctrl+Shift+A (research 7.2): not taken by the
  // audition; it is edit.selectNone's (m5b-ui-edit-more).
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.chord === 'Mod+Shift+A').map((b) => b.commandId), ['edit.selectNone']);
});

test('Alt+Down and Alt+Up step through the plan, and Escape stops a preview, in the right zone only (m5c-ui-plans)', () => {
  for (const id of ['plans.stepNext', 'plans.stepPrev', 'plans.stopListening'] as const) assert.ok(COMMAND_IDS.includes(id), id);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.commandId === 'plans.stepNext'), [{ chord: 'Alt+ArrowDown', commandId: 'plans.stepNext', scope: 'right' }]);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.commandId === 'plans.stepPrev'), [{ chord: 'Alt+ArrowUp', commandId: 'plans.stepPrev', scope: 'right' }]);
  assert.deepEqual(CUBASE_PRESET.filter((b) => b.commandId === 'plans.stopListening'), [{ chord: 'Escape', commandId: 'plans.stopListening', scope: 'right' }]);
  const down = input({ code: 'ArrowDown', key: 'ArrowDown', modifiers: { ...NONE, alt: true }, focusedZone: 'right' });
  const up = input({ code: 'ArrowUp', key: 'ArrowUp', modifiers: { ...NONE, alt: true }, focusedZone: 'right' });
  assert.equal(chordOf(down), 'Alt+ArrowDown');
  assert.equal(resolveKey(down, CUBASE_PRESET)?.commandId, 'plans.stepNext');
  assert.equal(resolveKey(up, CUBASE_PRESET)?.commandId, 'plans.stepPrev');
  for (const focusedZone of ['project', 'left', 'lower'] as const) {
    assert.notEqual(resolveKey({ ...down, focusedZone }, CUBASE_PRESET)?.commandId, 'plans.stepNext', focusedZone);
    assert.notEqual(resolveKey({ ...up, focusedZone }, CUBASE_PRESET)?.commandId, 'plans.stepPrev', focusedZone);
  }
  assert.equal(resolveKey({ ...down, targetIsTextField: true }, CUBASE_PRESET), null);
  const escape = input({ code: 'Escape', key: 'Escape', focusedZone: 'right' });
  assert.equal(resolveKey(escape, CUBASE_PRESET)?.commandId, 'plans.stopListening');
  // Elsewhere Escape keeps its commands.
  assert.equal(resolveKey({ ...escape, focusedZone: 'project' }, CUBASE_PRESET)?.commandId, 'edit.cancel');
  assert.equal(resolveKey({ ...escape, focusedZone: 'left' }, CUBASE_PRESET)?.commandId, 'focus.zoneRoot');
  // A declining stop leaves the key to the window's command.
  const registry = new CommandRegistry();
  registry.register('right', 'plans.stopListening', () => false);
  assert.equal(registry.run('right', 'plans.stopListening'), false);
});

test('Shift+A resolves from every zone, and not in a text field', () => {
  const press = input({ code: 'KeyA', key: 'A', modifiers: { ...NONE, shift: true } });
  assert.equal(chordOf(press), 'Shift+A');
  for (const focusedZone of ['project', 'left', 'lower', 'right'] as const) {
    assert.equal(resolveKey({ ...press, focusedZone }, CUBASE_PRESET)?.commandId, 'audition.flip', focusedZone);
  }
  assert.equal(resolveKey({ ...press, targetIsTextField: true }, CUBASE_PRESET), null);
  // A bare A is nothing.
  assert.equal(resolveKey(input({}), CUBASE_PRESET), null);
});

test('Ctrl+Return (Cmd+Return on macOS) runs the primary from the right zone only, and not in a text field', () => {
  const win = input({ code: 'Enter', key: 'Enter', modifiers: { ...NONE, ctrl: true }, focusedZone: 'right' });
  const mac = input({ code: 'Enter', key: 'Enter', modifiers: { ...NONE, meta: true }, focusedZone: 'right', platform: 'mac' });
  for (const key of [win, mac]) {
    assert.equal(chordOf(key), 'Mod+Enter');
    assert.equal(resolveKey(key, CUBASE_PRESET)?.commandId, 'plans.primary');
    for (const focusedZone of ['project', 'left', 'lower'] as const) assert.equal(resolveKey({ ...key, focusedZone }, CUBASE_PRESET), null, focusedZone);
    assert.equal(resolveKey({ ...key, targetIsTextField: true }, CUBASE_PRESET), null);
  }
  // The numpad's Enter with Ctrl is not the chord.
  assert.notEqual(resolveKey({ ...win, code: 'NumpadEnter' }, CUBASE_PRESET)?.commandId, 'plans.primary');
});

function heardStore(heard: string | null, proposed = true, preview: { plan: string; steps: number[] } | null = null): PlanStore {
  const store = new PlanStore({ now: () => 0 });
  store.fromList({
    plans: [planObject(hashOf('1'), 'validated', MIX_STEPS), ...(proposed ? [planObject(hashOf('2'), 'approved', MIX_STEPS, { proposalBranch: BRANCH })] : [])],
  });
  store.setHeard(heard, preview);
  return store;
}

test('flipTarget: a heard branch flips to main, main to the open proposal; nothing without one or with the side unknown', () => {
  assert.equal(flipTarget(heardStore(BRANCH).getSnapshot()), 'main');
  assert.equal(flipTarget(heardStore('main').getSnapshot()), BRANCH);
  assert.equal(flipTarget(heardStore('main', false).getSnapshot()), null);
  assert.equal(flipTarget(heardStore(null).getSnapshot()), null);
  // A heard branch no held plan owns still flips to main.
  assert.equal(flipTarget(heardStore('p9', false).getSnapshot()), 'main');
});

test('flipAction: from the original, the card\'s ticked steps are previewed; from a preview, back to the original (m5c-ui-plans)', () => {
  const store = heardStore('main', false);
  const plan = store.getSnapshot().plans[0]!;
  // Every step ticked: the whole plan, no steps.
  assert.deepEqual(flipAction(store.getSnapshot(), { plan, ticked: null }), { kind: 'listen', plan: plan.hash });
  // A subset: those steps.
  assert.deepEqual(flipAction(store.getSnapshot(), { plan, ticked: new Set([0, 2]) }), { kind: 'listen', plan: plan.hash, steps: [0, 2] });
  // Nothing ticked: nothing to hear.
  assert.equal(flipAction(store.getSnapshot(), { plan, ticked: new Set() }), null);
  // A preview heard: back to the original.
  const heard = heardStore('preview', false, { plan: plan.hash, steps: [0, 2] });
  assert.deepEqual(flipAction(heard.getSnapshot(), { plan, ticked: new Set([0, 2]) }), { kind: 'hear', side: 'main' });
  // A stale card is not heard; the side unknown declines.
  const stale = heardStore('main', false);
  stale.fromList({ plans: [planObject(hashOf('1'), 'validated', MIX_STEPS, { stale: [{ ref: 'track:trk_keys', change: 'modified' }] })] });
  stale.setHeard('main');
  assert.equal(flipAction(stale.getSnapshot(), { plan: stale.getSnapshot().plans[0], ticked: null }), null);
  assert.equal(flipAction(heardStore(null, false).getSnapshot(), { plan, ticked: null }), null);
  // A branch plan on the card flips to its branch.
  const branch = heardStore('main');
  assert.deepEqual(flipAction(branch.getSnapshot(), { plan: branch.getSnapshot().plans[1], ticked: null }), { kind: 'hear', side: BRANCH });
});

test('a registered handler that declines leaves the key to its default', () => {
  const registry = new CommandRegistry();
  registry.register('window', 'audition.flip', () => false);
  assert.equal(registry.run('window', 'audition.flip'), false);
});

const MAIN: Audition = { heard: 'main', preview: null };

test('primaryAction: the primary when it can run, else nothing', () => {
  const all = selection(null, MIX_STEPS.length);
  const validated = actionSet(entry(hashOf('1'), 'validated'), MAIN, all);
  assert.equal(primaryAction(validated, () => true)?.id, 'apply');
  assert.equal(primaryAction(validated, () => false), null, 'the engine lacks its methods');
  const none = actionSet(entry(hashOf('1'), 'validated'), MAIN, selection(new Set(), MIX_STEPS.length));
  assert.equal(primaryAction(none, () => true), null, 'nothing ticked');
  const stale = actionSet(entry(hashOf('1'), 'validated', MIX_STEPS, { stale: [{ ref: 'track:trk_keys', change: 'modified' }] }), MAIN, all);
  assert.equal(primaryAction(stale, () => true), null, 'stale');
  assert.equal(primaryAction(actionSet(entry(hashOf('2'), 'approved'), MAIN, all), () => true)?.id, 'apply');
  assert.equal(primaryAction(actionSet(entry(hashOf('2'), 'approved', MIX_STEPS, { proposalBranch: BRANCH }), { heard: BRANCH, preview: null }, all), () => true)?.id, 'apply');
  // An applied plan's Undo this plan is not Ctrl+Return's.
  assert.equal(primaryAction(actionSet(entry(hashOf('3'), 'applied'), MAIN, all), () => true), null);
});

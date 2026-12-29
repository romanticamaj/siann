// The Undo offer (m5c-ui-feedback-window; UI redesign 11.1, "What is not
// asked"): a removal raises one done message with Undo, offered only while
// that action's revision is main's head and the edit guard allows undo. Any
// later session.changed, the edit guard and a reconnect drop the button and
// keep the sentence, so at most one message offers Undo, and it can never undo
// someone else's revision. One press is one session.undo.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Locale } from '../../src/renderer/i18n/locale';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { offerClipsRemoved, removeWithUndo, UndoOffer } from '../../src/renderer/model/undo-offer';

class Head {
  revision: string | null = 'r10';
  readonly listeners = new Set<() => void>();
  getSnapshot = () => (this.revision === null ? null : { revision: this.revision });
  subscribe = (l: () => void) => (this.listeners.add(l), () => void this.listeners.delete(l));
  set(revision: string): void {
    this.revision = revision;
    for (const l of [...this.listeners]) l();
  }
}

class Guard {
  allowed = true;
  readonly listeners = new Set<() => void>();
  canUndo = () => this.allowed;
  subscribe = (l: () => void) => (this.listeners.add(l), () => void this.listeners.delete(l));
  set(allowed: boolean): void {
    this.allowed = allowed;
    for (const l of [...this.listeners]) l();
  }
}

function rig() {
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const head = new Head();
  const guard = new Guard();
  let undos = 0;
  const offer = new UndoOffer({ toasts, head, guard, undo: () => void (undos += 1), locale: (): Locale => 'en' });
  const line = (text: string) => (_locale: Locale) => text;
  const shown = () => toasts.getSnapshot().map((m) => [m.text, m.kind, m.action ? m.action.label('en') : null]);
  return { toasts, head, guard, offer, line, shown, undos: () => undos };
}

test('a removal offers Undo while its revision is the head; one press is one undo', () => {
  const r = rig();
  r.offer.offer('r11', r.line('Removed track “Vox”'));
  r.head.set('r11');
  assert.deepEqual(r.shown(), [['Removed track “Vox”', 'done', 'Undo']]);
  r.toasts.act(r.toasts.getSnapshot()[0]!.id);
  assert.equal(r.undos(), 1);
  // The message went with the press: a second press has nothing to press.
  assert.deepEqual(r.shown(), []);
});

test('the offer waits for its revision when the result came before session.changed', () => {
  const r = rig();
  r.offer.offer('r11', r.line('Removed'));
  assert.equal(r.shown()[0]![2], 'Undo', 'offered before the event arrives');
  r.head.set('r11');
  assert.equal(r.shown()[0]![2], 'Undo');
});

test('any later session.changed drops the button and keeps the sentence', () => {
  const r = rig();
  r.offer.offer('r11', r.line('Removed'));
  r.head.set('r11');
  r.head.set('r12');
  assert.deepEqual(r.shown(), [['Removed', 'done', null]]);
  // Undo back to r11 does not bring it back: it would undo someone else's revision.
  r.head.set('r11');
  assert.deepEqual(r.shown(), [['Removed', 'done', null]]);
});

test('a head already past the revision when it is offered: no button at all', () => {
  const r = rig();
  r.head.set('r12');
  r.offer.offer('r11', r.line('Removed'));
  assert.deepEqual(r.shown(), [['Removed', 'done', null]]);
});

test('the edit guard and a reconnect drop the button', () => {
  const r = rig();
  r.offer.offer('r11', r.line('A'));
  r.head.set('r11');
  r.guard.set(false);
  assert.deepEqual(r.shown(), [['A', 'done', null]]);
  r.guard.set(true);
  assert.deepEqual(r.shown(), [['A', 'done', null]], 'not offered again');
  r.offer.offer('r12', r.line('B'));
  r.head.set('r12');
  r.offer.reconnected();
  assert.deepEqual(r.shown().at(-1), ['B', 'done', null]);
});

test('a guard that does not allow undo when it is offered: no button', () => {
  const r = rig();
  r.guard.set(false);
  r.offer.offer('r11', r.line('A'));
  assert.deepEqual(r.shown(), [['A', 'done', null]]);
});

test('a second removal replaces the first offer: at most one message offers Undo', () => {
  const r = rig();
  r.offer.offer('r11', r.line('First'));
  r.head.set('r11');
  r.offer.offer('r12', r.line('Second'));
  r.head.set('r12');
  assert.deepEqual(r.shown(), [
    ['First', 'done', null],
    ['Second', 'done', 'Undo'],
  ]);
});

test('a press after the head moved undoes nothing', () => {
  const r = rig();
  r.offer.offer('r11', r.line('A'));
  r.head.set('r11');
  const id = r.toasts.getSnapshot()[0]!.id;
  const action = r.toasts.getSnapshot()[0]!.action!;
  r.head.set('r12');
  action.run();
  assert.equal(r.undos(), 0);
  r.toasts.act(id);
  assert.equal(r.undos(), 0);
});

// command.execute's result names its revision as {id} (protocol-v1): the
// offer reads the id, as it reads a bare string.
test('removeWithUndo sends the command and offers Undo on the revision the result names', async () => {
  for (const revision of [{ id: 'r11', parent: 'r10' }, 'r11']) {
    const r = rig();
    const sent: unknown[] = [];
    const client = { execute: async (commands: readonly unknown[]) => (sent.push(commands), { revision }) };
    assert.equal(removeWithUndo(client, r.offer, { commands: [{ op: 'track.remove', trackId: 'trk_a' }] }, () => ({ text: 'Removed track “Vox”', detail: '' })), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [[{ op: 'track.remove', trackId: 'trk_a' }]]);
    assert.deepEqual(r.shown(), [['Removed track “Vox”', 'done', 'Undo']], JSON.stringify(revision));
  }
  assert.equal(removeWithUndo({ execute: async () => ({}) }, null, null, () => ({ text: '', detail: '' })), false);
});

// Delete, Ctrl+X and the Erase tool all end here (the event display's onClipsRemoved).
test('clips removed by Delete, Cut or the Erase tool raise the one done message with Undo', () => {
  const r = rig();
  offerClipsRemoved(r.offer, { count: 1, revision: 'r11' });
  r.head.set('r11');
  assert.deepEqual(r.shown(), [['Deleted 1 clip', 'done', 'Undo']]);
  // A second removal (an Erase click after a Cut): the first keeps its sentence, only the last offers Undo.
  offerClipsRemoved(r.offer, { count: 3, revision: 'r12' });
  r.head.set('r12');
  assert.deepEqual(r.shown(), [['Deleted 1 clip', 'done', null], ['Deleted 3 clips', 'done', 'Undo']]);
  r.toasts.act(r.toasts.getSnapshot()[1]!.id);
  assert.equal(r.undos(), 1);
  // Without an offer (a test's timeline) nothing is raised.
  offerClipsRemoved(null, { count: 1, revision: 'r13' });
});

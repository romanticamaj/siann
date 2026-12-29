// The send menus' models (m5c-ui-sends; UI redesign 3.4, 11.1; mix-ai
// report 3A, mockup sends-a and dialogs): what the empty send slot's menu
// offers (the buses in busOrder, then "Add bus and send" last, absent
// without bus.add, and then the only item with no bus), and what a send's
// own menu offers (on | post, pre | 0 dB, type the level | remove), with the
// hints written by keys/chord-label.ts. The 0 dB item is a gesture, as the
// level's Ctrl-click is, not a command; on, pre, post and remove are
// commands, which the edit guard holds.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { formatModifier, keyOf } from '../../src/renderer/keys/chord-label';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { addSendItems, runSendMenuItem, sendMenuItems, sendValueText } from '../../src/renderer/mixer/send-menu';
import type { TimelineCommand } from '../../src/renderer/timeline/commands';
import { bus, busSnapshot, send } from './support/buses';
import { track } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const NO_BUS_ADD: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'bus.add') };

test('the empty slot\'s menu: the buses in busOrder, then add-bus-and-send last', () => {
  const snap = busSnapshot([bus('bus_v', 'Verb'), bus('bus_d', 'Delay')], [], [track('trk_a')]);
  assert.deepEqual(addSendItems(snap, capabilitySelector(FULL)), [
    { kind: 'bus', busId: 'bus_v', name: 'Verb' },
    { kind: 'bus', busId: 'bus_d', name: 'Delay' },
    { kind: 'addBus' },
  ]);
});

test('with no bus in the project add-bus-and-send is the first and only item', () => {
  assert.deepEqual(addSendItems(busSnapshot([], [], [track('trk_a')]), capabilitySelector(FULL)), [{ kind: 'addBus' }]);
});

test('without bus.add the item is absent; with no bus either the list is empty', () => {
  const snap = busSnapshot([bus('bus_v', 'Verb')], [], [track('trk_a')]);
  assert.deepEqual(addSendItems(snap, capabilitySelector(NO_BUS_ADD)), [{ kind: 'bus', busId: 'bus_v', name: 'Verb' }]);
  assert.deepEqual(addSendItems(busSnapshot([], [], [track('trk_a')]), capabilitySelector(NO_BUS_ADD)), []);
});

test('a send\'s menu: on | post, pre | 0 dB, type | remove, with the roles and the checked ones', () => {
  const items = sendMenuItems(send('snd_1', 'trk_a', 'bus_v', -6000, false, true), { guarded: false }, 'other');
  assert.deepEqual(
    items.map((i) => [i.id, i.group, i.role, i.checked ?? null, i.disabled]),
    [
      ['on', 0, 'menuitemcheckbox', true, false],
      ['post', 1, 'menuitemradio', true, false],
      ['pre', 1, 'menuitemradio', false, false],
      ['zero', 2, 'menuitem', null, false],
      ['type', 2, 'menuitem', null, false],
      ['remove', 3, 'menuitem', null, false],
    ],
  );
  // A pre-fader send that is off: pre checked, on unchecked; exactly one radio checked.
  const pre = sendMenuItems(send('snd_1', 'trk_a', 'bus_v', 0, true, false), { guarded: false }, 'other');
  assert.equal(pre.find((i) => i.id === 'on')!.checked, false);
  assert.deepEqual(pre.filter((i) => i.role === 'menuitemradio').map((i) => [i.id, i.checked]), [['post', false], ['pre', true]]);
});

test('while a proposal is heard on, post, pre and remove are disabled; 0 dB and typing are gestures and stay', () => {
  const items = sendMenuItems(send('snd_1', 'trk_a', 'bus_v'), { guarded: true }, 'other');
  assert.deepEqual(items.filter((i) => i.disabled).map((i) => i.id), ['on', 'post', 'pre', 'remove']);
  assert.deepEqual(items.filter((i) => !i.disabled).map((i) => i.id), ['zero', 'type']);
});

test('the hints: the dot, the modifier of a Ctrl-click, a double-click, and Delete from the key table', () => {
  for (const platform of ['other', 'mac'] as const) {
    const items = sendMenuItems(send('snd_1', 'trk_a', 'bus_v'), { guarded: false }, platform);
    const hint = (id: string) => items.find((i) => i.id === id)!.hint;
    assert.deepEqual(hint('on'), { kind: 'text', label: 'send.menu.onHint' });
    assert.deepEqual(hint('post'), null);
    assert.deepEqual(hint('zero'), { kind: 'text', label: 'send.menu.zeroHint', params: { key: formatModifier('Mod', platform) } });
    assert.deepEqual(hint('type'), { kind: 'text', label: 'send.menu.typeHint' });
    assert.deepEqual(hint('remove'), { kind: 'key', text: keyOf('edit.delete', platform) });
    assert.notEqual(keyOf('edit.delete', platform), '');
  }
});

test('0 dB is one gesture on the send\'s level, not a command; on, pre, post and remove are one command each', () => {
  const snap = busSnapshot([bus('bus_v', 'Verb')], [send('snd_1', 'trk_a', 'bus_v', -6000, false, true)], [{ ...track('trk_a'), sends: ['snd_1'] }]);
  const calls: string[] = [];
  const sent: TimelineCommand[] = [];
  let typing = 0;
  const deps = {
    snapshot: () => snap,
    execute: (command: TimelineCommand) => void sent.push(command),
    gestures: {
      begin: (ref: string, field: string) => void calls.push(`begin ${ref} ${field}`),
      move: (value: number) => void calls.push(`move ${value}`),
      end: () => void calls.push('end'),
    },
    type: () => void (typing += 1),
  };
  runSendMenuItem('zero', 'snd_1', deps);
  assert.deepEqual(calls, ['begin send:snd_1 levelMilliDb', 'move 0', 'end']);
  assert.equal(sent.length, 0, 'no command for 0 dB');
  runSendMenuItem('type', 'snd_1', deps);
  assert.equal(typing, 1);
  for (const id of ['on', 'pre', 'post', 'remove'] as const) runSendMenuItem(id, 'snd_1', deps);
  assert.deepEqual(sent.map((c) => c.commands), [
    [{ op: 'send.set_enabled', sendId: 'snd_1', enabled: false }],
    [{ op: 'send.set_pre', sendId: 'snd_1', pre: true }],
    // Already post: nothing to send.
    [{ op: 'send.remove', sendId: 'snd_1' }],
  ]);
});

// UI redesign 11.1 (b): the Channel zone writes a send's value whole, "Pre -12.0 dB"
// (channel-a: "前 −12.0 dB", "−6.0 dB"); the strip's narrow slot keeps sends-a's short form.
test('the whole value: one decimal at every level and the unit; the short form has neither', () => {
  assert.equal(sendValueText(-12000, true), '-12.0 dB');
  assert.equal(sendValueText(-6000, true), '-6.0 dB');
  assert.equal(sendValueText(3500, true), '+3.5 dB');
  assert.equal(sendValueText(0, true), '0.0 dB');
  assert.equal(sendValueText(-12000), '-12');
  assert.equal(sendValueText(-6000), '-6.0');
});

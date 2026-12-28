// The ruler's menu (m5c-ui-toolbar-ruler; UI redesign 11.1, "The ruler's
// menu"; ruler-markers' contextmenu): a header with the position under the
// pointer in the ruler's form, then Move cursor here, Set left locator here
// and Set right locator here (each with its mouse gesture), a separator, Add
// marker here. An item whose engine method is missing is absent; a locator
// item that would not leave left < right, or the left one without locators,
// is disabled with its reason; Add marker is held by the edit guard. Each
// item builds one request or one command list at the snapshot's revision.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { rulerMenuAction, rulerMenuHeader, rulerMenuItems, type RulerMenuInput } from '../../src/renderer/timeline/ruler-menu';
import { snapshotOf } from './support/timeline';

const en = translator('en');
const zh = translator('zh-Hant');
// 120 BPM at 48 kHz: a bar is 96000 frames, a beat 24000, a sixteenth 6000.
const bar = (n: number) => BigInt((n - 1) * 96000);
const ALL = { markers: true, locators: true, locate: true };

function input(over: Partial<RulerMenuInput> = {}): RulerMenuInput {
  return { frame: bar(9), locators: { left: bar(5), right: bar(13) }, tempo: [], sampleRate: 48000, gates: ALL, guard: null, ...over };
}

const ids = (i: RulerMenuInput) => rulerMenuItems(i, en, 'other').map((item) => item.id);
const item = (i: RulerMenuInput, id: string, t = en) => rulerMenuItems(i, t, 'other').find((x) => x.id === id)!;

test('the four items in the mockup\'s order, the separator before Add marker, each gesture in its kbd', () => {
  const items = rulerMenuItems(input(), en, 'other');
  assert.deepEqual(items.map((x) => x.id), ['locate', 'left', 'right', 'marker']);
  assert.deepEqual(items.map((x) => x.group), [0, 0, 0, 1]);
  assert.deepEqual(items.map((x) => en(x.label)), ['Move cursor here', 'Set left locator here', 'Set right locator here', 'Add marker here']);
  assert.deepEqual(items.map((x) => x.key), ['', 'Ctrl+click', 'Alt+click', '']);
  assert.deepEqual(rulerMenuItems(input(), en, 'mac').map((x) => x.key), ['', '\u2318+click', '\u2325+click', '']);
  assert.deepEqual(rulerMenuItems(input(), zh, 'other').map((x) => x.key), ['', 'Ctrl+按一下', 'Alt+按一下', '']);
  assert.ok(items.every((x) => !x.disabled && x.reason === null));
});

test('the header reads the position in the ruler\'s form, rounded down to the sixteenth', () => {
  assert.equal(rulerMenuHeader(input(), en), 'Position 9');
  assert.equal(rulerMenuHeader(input({ frame: bar(9) + 24000n }), en), 'Position 9.2');
  assert.equal(rulerMenuHeader(input({ frame: bar(9) + 24000n + 12000n }), en), 'Position 9.2.3');
  assert.equal(rulerMenuHeader(input({ frame: bar(9) + 24000n + 12000n + 5999n }), en), 'Position 9.2.3', 'rounded down');
  assert.equal(rulerMenuHeader(input({ frame: bar(9) + 24000n + 12000n }), zh), '位置 9.2.3');
  assert.doesNotMatch(rulerMenuHeader(input({ frame: 777n }), en), /\.\d{3}/, 'no tick count');
});

test('without locators the left item is disabled with its reason; the right one sets 0 to the frame', () => {
  const none = input({ locators: null });
  assert.equal(item(none, 'left').disabled, true);
  assert.equal(item(none, 'left').reason, 'Set the right locator first');
  assert.equal(item(none, 'right').disabled, false);
  const snapshot = snapshotOf([], [], [], [], 'r12');
  assert.deepEqual(rulerMenuAction('right', none, snapshot, 'mk_x'), {
    kind: 'locators',
    range: { left: 0n, right: bar(9) },
    command: { expectedRevision: 'r12', commands: [{ op: 'session.set_locators', left: '0', right: String(bar(9)) }] },
  });
  assert.equal(rulerMenuAction('left', none, snapshot, 'mk_x'), null, 'a disabled item builds nothing');
});

test('a locator item that would not leave left < right is disabled with its reason', () => {
  // At or past the right locator: the left one cannot go there.
  for (const frame of [bar(13), bar(14)]) {
    const at = input({ frame });
    assert.equal(item(at, 'left').disabled, true, String(frame));
    assert.equal(item(at, 'left').reason, 'The left locator must stay before the right one');
    assert.equal(item(at, 'right').disabled, false);
  }
  // At or before the left locator: the right one cannot go there.
  for (const frame of [bar(5), bar(2)]) {
    const at = input({ frame });
    assert.equal(item(at, 'right').disabled, true, String(frame));
    assert.equal(item(at, 'right').reason, 'The right locator must stay after the left one');
    assert.equal(item(at, 'left').disabled, false);
  }
  assert.equal(item(input({ frame: bar(14) }), 'left', zh).reason, '左定位點必須在右定位點之前');
});

test('each item builds one request or one command list', () => {
  const snapshot = snapshotOf([], [], [], [], 'r3');
  const at = input({ frame: bar(9) + 6000n });
  assert.deepEqual(rulerMenuAction('locate', at, snapshot, 'mk_1'), { kind: 'locate', frame: bar(9) + 6000n });
  assert.deepEqual(rulerMenuAction('left', at, snapshot, 'mk_1'), {
    kind: 'locators',
    range: { left: bar(9) + 6000n, right: bar(13) },
    command: { expectedRevision: 'r3', commands: [{ op: 'session.set_locators', left: String(bar(9) + 6000n), right: String(bar(13)) }] },
  });
  assert.deepEqual(rulerMenuAction('right', at, snapshot, 'mk_1'), {
    kind: 'locators',
    range: { left: bar(5), right: bar(9) + 6000n },
    command: { expectedRevision: 'r3', commands: [{ op: 'session.set_locators', left: String(bar(5)), right: String(bar(9) + 6000n) }] },
  });
  assert.deepEqual(rulerMenuAction('marker', at, snapshot, 'mk_1'), {
    kind: 'execute',
    command: { expectedRevision: 'r3', commands: [{ op: 'marker.add', markerId: 'mk_1', position: String(bar(9) + 6000n) }] },
  });
});

test('an item whose engine method is missing is absent; the edit guard holds Add marker', () => {
  assert.deepEqual(ids(input({ gates: { ...ALL, markers: false } })), ['locate', 'left', 'right']);
  assert.deepEqual(ids(input({ gates: { ...ALL, locators: false } })), ['locate', 'marker']);
  assert.deepEqual(ids(input({ gates: { ...ALL, locate: false } })), ['left', 'right', 'marker']);
  assert.deepEqual(ids(input({ gates: { markers: false, locators: false, locate: false } })), []);
  const guarded = input({ guard: 'A proposal is heard' });
  assert.equal(item(guarded, 'marker').disabled, true);
  assert.equal(item(guarded, 'marker').reason, 'A proposal is heard');
  assert.equal(item(guarded, 'locate').disabled, false, 'the cursor is no edit');
  assert.equal(item(guarded, 'left').disabled, false, 'the locators are not held');
  assert.equal(rulerMenuAction('marker', guarded, snapshotOf([], [], [], []), 'mk_1'), null);
});

// Which automation rows a track shows (m5c-ui-clips-automation; UI redesign
// 11.1, "Which rows a track shows"): absent a stored list, 3.2's rows (Volume,
// Pan, then the lanes on the track's sends and slots); the first close, change
// or add stores the list and from then on it alone decides; a key whose target
// is gone is skipped; the parameter menu and the add menu list Volume, Pan and
// each send's level under "Channel", then under each slot's name the
// parameters that have a lane, by id. Expected values are worked out here from
// the spec text.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BusEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { translator } from '../../src/renderer/i18n/t';
import { addMenuItems, addRowKey, changeRowKeys, closeRowKeys, defaultRowKeys, paramMenuItems, rowOfKey, shownRows } from '../../src/renderer/timeline/automation-rows';
import { lane, sampleSnapshot, track, withLanes } from './support/timeline';

const t = translator('en');

function rigged(): { snapshot: Snapshot; track: TrackEntity } {
  const tr: TrackEntity = { ...track('trk_a'), sends: ['snd_1', 'snd_2'], inserts: ['slt_1'] } as TrackEntity;
  const base = sampleSnapshot();
  const buses = [{ schema: 'siann.entity.bus.v1', id: 'bus_v', name: 'Verb' }, { schema: 'siann.entity.bus.v1', id: 'bus_d', name: 'Delay' }] as unknown as BusEntity[];
  const sends = [
    { schema: 'siann.entity.send.v1', id: 'snd_1', trackId: 'trk_a', busId: 'bus_v', levelMilliDb: -6000 },
    { schema: 'siann.entity.send.v1', id: 'snd_2', trackId: 'trk_a', busId: 'bus_d', levelMilliDb: 0 },
  ] as unknown as SendEntity[];
  const slot = { schema: 'siann.entity.plugin_slot.v1', id: 'slt_1', trackId: 'trk_a', name: 'Comp', format: 'clap' } as unknown as PluginSlotEntity;
  const entities = {
    ...base.entities,
    'track:trk_a': tr,
    ...Object.fromEntries(buses.map((b) => [`bus:${b.id}`, b])),
    ...Object.fromEntries(sends.map((s) => [`send:${s.id}`, s])),
    'plugin_slot:slt_1': slot,
  };
  const snapshot = { ...base, entities, buses, sends, pluginSlots: [slot] } as Snapshot;
  return { snapshot: withLanes(snapshot, [lane('l_lvl', 'send:snd_2', 'level', [['0', -3000]]), lane('l_thr', 'plugin_slot:slt_1', 'threshold', [['0', 500_000]])]), track: tr };
}

const GAIN = 'track:trk_a/gain';
const PAN = 'track:trk_a/pan';
const LVL1 = 'send:snd_1/level';
const LVL2 = 'send:snd_2/level';
const THR = 'plugin_slot:slt_1/threshold';

test('without a stored list the rows are 3.2\'s: Volume, Pan, the send lanes, the slot lanes', () => {
  const { snapshot, track: tr } = rigged();
  assert.deepEqual(defaultRowKeys(snapshot, tr), [GAIN, PAN, LVL2, THR]);
  assert.deepEqual(shownRows(snapshot, tr, undefined).map((r) => r.key), [GAIN, PAN, LVL2, THR]);
});

test('a stored list alone decides, in its order; a key whose target is gone is skipped', () => {
  const { snapshot, track: tr } = rigged();
  assert.deepEqual(shownRows(snapshot, tr, [PAN, LVL1]).map((r) => [r.key, r.kind, r.lane?.id ?? null]), [
    [PAN, 'pan', null],
    [LVL1, 'level', null],
  ]);
  // A send of another track, a slot not on the track, a bad param, nonsense: skipped.
  assert.deepEqual(shownRows(snapshot, tr, [GAIN, 'send:snd_9/level', 'plugin_slot:slt_9/x', 'track:trk_a/mute', 'track:trk_b/gain', 'nonsense', THR]).map((r) => r.key), [GAIN, THR]);
  // An empty list shows no row: every row was closed.
  assert.deepEqual(shownRows(snapshot, tr, []), []);
  // A lane made later on a target not in the list is not shown.
  const later = withLanes(snapshot, [...snapshot.automationLanes, lane('l_g', 'track:trk_a', 'gain', [['0', 0]])]);
  assert.deepEqual(shownRows(later, tr, [PAN]).map((r) => r.key), [PAN]);
});

test('a row of a key carries its target, its kind, its lane and its name', () => {
  const { snapshot, track: tr } = rigged();
  const level = rowOfKey(snapshot, tr, LVL2)!;
  assert.deepEqual(level.target, { ref: 'send:snd_2', param: 'level' });
  assert.equal(level.kind, 'level');
  assert.equal(level.lane?.id, 'l_lvl');
  assert.deepEqual(level.name, { kind: 'level', bus: 'Delay' });
  assert.deepEqual(rowOfKey(snapshot, tr, THR)!.name, { kind: 'slot', slot: 'Comp', param: 'threshold' });
  assert.equal(rowOfKey(snapshot, tr, 'send:snd_9/level'), null);
});

test('close removes the row, change replaces it in place, add appends; nothing doubles', () => {
  assert.deepEqual(closeRowKeys([GAIN, PAN, LVL2], PAN), [GAIN, LVL2]);
  assert.deepEqual(closeRowKeys([GAIN], PAN), [GAIN]);
  assert.deepEqual(changeRowKeys([GAIN, PAN, LVL2], PAN, LVL1), [GAIN, LVL1, LVL2]);
  assert.deepEqual(changeRowKeys([GAIN, PAN], PAN, GAIN), [GAIN, PAN], 'a key another row shows is not taken twice');
  assert.deepEqual(addRowKey([GAIN], LVL1), [GAIN, LVL1]);
  assert.deepEqual(addRowKey([GAIN, LVL1], LVL1), [GAIN, LVL1]);
});

test('the parameter menu: Channel with Volume, Pan and each send\'s level, then each slot\'s lanes; its own checked, other rows\' left out', () => {
  const { snapshot, track: tr } = rigged();
  const items = paramMenuItems(snapshot, tr, [GAIN, PAN, LVL2], PAN, { sends: true }, t);
  assert.deepEqual(
    items.map((i) => [i.id, i.text, i.head ?? null, i.role, i.checked === true]),
    [
      [PAN, 'Pan', 'Channel', 'menuitemradio', true],
      [LVL1, 'Send: Verb level', null, 'menuitemradio', false],
      [THR, 'threshold', 'Comp', 'menuitemradio', false],
    ],
  );
  // Without the sends feature no send level is offered.
  assert.deepEqual(paramMenuItems(snapshot, tr, [GAIN], GAIN, { sends: false }, t).map((i) => i.id), [GAIN, PAN, THR]);
  // A group is one menu group, a separator between them.
  assert.ok(items[0]!.group !== items[2]!.group);
});

test('the add menu lists what is not shown; with everything shown it is empty', () => {
  const { snapshot, track: tr } = rigged();
  assert.deepEqual(addMenuItems(snapshot, tr, [GAIN, PAN], { sends: true }, t).map((i) => [i.id, i.head ?? null, i.role]), [
    [LVL1, 'Channel', 'menuitem'],
    [LVL2, null, 'menuitem'],
    [THR, 'Comp', 'menuitem'],
  ]);
  assert.deepEqual(addMenuItems(snapshot, tr, [GAIN, PAN, LVL1, LVL2, THR], { sends: true }, t), []);
});

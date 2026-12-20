// The items of a track header's menu (m5c-ui-add-track; UI redesign 11.1):
// what works today with its key from the preset, an item left out where
// engine.capabilities lacks its commands, and nothing that needs the engine
// (moving, colour) or is not planned (splitting by channel).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { keyOf } from '../../src/renderer/keys/chord-label';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { trackMenuItems } from '../../src/renderer/timeline/track-menu';

const FULL = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as Capabilities;
const without = (...commands: string[]) => capabilitySelector({ ...FULL, commands: (FULL.commands ?? []).filter((c) => !commands.includes(c)) });
const idsOf = (items: ReturnType<typeof trackMenuItems>) => items.map((item) => item.id);
const state = { lanesOpen: false, guarded: false };

test('rename, add below, duplicate, show automation and remove, in the mockup\'s order and groups', () => {
  const items = trackMenuItems(capabilitySelector(FULL), state);
  assert.deepEqual(idsOf(items), ['rename', 'addBelow', 'duplicate', 'automation', 'remove']);
  assert.deepEqual(items.map((item) => item.group), [0, 0, 0, 1, 2]);
});

test('each item carries its command\'s key from the preset; duplicate and automation have none', () => {
  const items = trackMenuItems(capabilitySelector(FULL), state, 'other');
  assert.deepEqual(items.map((item) => [item.id, item.key]), [
    ['rename', keyOf('track.rename', 'other')],
    ['addBelow', keyOf('track.add', 'other')],
    ['duplicate', ''],
    ['automation', ''],
    ['remove', keyOf('track.removeSelected', 'other')],
  ]);
  assert.deepEqual(items.map((item) => item.key), ['F2', 'T', '', '', 'Shift+Delete']);
});

test('show automation is checked while the track\'s lanes are open', () => {
  const checked = (lanesOpen: boolean) => trackMenuItems(capabilitySelector(FULL), { ...state, lanesOpen }).find((i) => i.id === 'automation')!.checked;
  assert.equal(checked(false), false);
  assert.equal(checked(true), true);
  assert.equal(trackMenuItems(capabilitySelector(FULL), state).find((i) => i.id === 'rename')!.checked, undefined);
});

test('an item whose command the engine does not list is absent', () => {
  assert.deepEqual(idsOf(trackMenuItems(without('track.rename'), state)), ['addBelow', 'duplicate', 'automation', 'remove']);
  assert.deepEqual(idsOf(trackMenuItems(without('track.add'), state)), ['rename', 'automation', 'remove']);
  assert.deepEqual(idsOf(trackMenuItems(without('clip.place'), state)), ['rename', 'addBelow', 'automation', 'remove']);
  assert.deepEqual(idsOf(trackMenuItems(without('track.remove'), state)), ['rename', 'addBelow', 'duplicate', 'automation']);
  const noLanes = capabilitySelector({ ...FULL, features: { ...FULL.features, automationLanes: false } });
  assert.deepEqual(idsOf(trackMenuItems(noLanes, state)), ['rename', 'addBelow', 'duplicate', 'remove']);
  assert.deepEqual(trackMenuItems(capabilitySelector(null), state), []);
});

test('while a proposal is heard every item but the automation view is disabled', () => {
  const items = trackMenuItems(capabilitySelector(FULL), { ...state, guarded: true });
  assert.deepEqual(items.filter((item) => item.disabled).map((item) => item.id), ['rename', 'addBelow', 'duplicate', 'remove']);
});

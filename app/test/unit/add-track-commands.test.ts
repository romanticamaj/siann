// Adding tracks from the panel (m5c-ui-add-track; UI redesign 3.3, 11.1, 5A):
// the input offered first, the inputs of several tracks and the line that
// names them, the one command list of an add (tracks or buses), the names, the
// choice remembered for the next time, and the duplicate of a track.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { BusEntity, ClipEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import {
  addedTrackIds,
  addTracksCommand,
  chosenInput,
  clampCount,
  copyName,
  duplicateLeavesOut,
  duplicateTrackCommand,
  firstFreeInput,
  inputsForCount,
  inputsHint,
  nextChoice,
  rememberChoice,
  type AddTrackChoice,
} from '../../src/renderer/timeline/add-track';
import { clip, lane, media, snapshotOf, track, withLanes } from './support/timeline';

const en = translator('en');
const zhHant = translator('zh-Hant');

const mono = (port: number) => ({ port, channels: 1 as const });
const stereo = (port: number) => ({ port, channels: 2 as const });
const bus = (id: string, name: string): BusEntity => ({ schema: 'siann.entity.bus.v1', id, name, channels: 2, gainMilliDb: 0, pan: 0, mute: false, solo: false });

function session(tracks: readonly TrackEntity[], options: { buses?: readonly BusEntity[]; sends?: readonly SendEntity[]; clips?: readonly ClipEntity[]; slots?: readonly PluginSlotEntity[] } = {}): Snapshot {
  const base = snapshotOf(tracks.map((t) => t.id), tracks, [media('med_sq', '48000')], options.clips ?? []);
  const entities = { ...base.entities };
  for (const b of options.buses ?? []) entities[`bus:${b.id}`] = b;
  for (const s of options.sends ?? []) entities[`send:${s.id}`] = s;
  for (const s of options.slots ?? []) entities[`plugin_slot:${s.id}`] = s;
  return { ...base, entities, buses: options.buses ?? [], busOrder: (options.buses ?? []).map((b) => b.id), sends: options.sends ?? [], pluginSlots: options.slots ?? [] };
}

const withInput = (id: string, port: number, channels: number): TrackEntity => ({ ...track(id), input: { port, channels } });
const choice = (patch: Partial<AddTrackChoice> = {}): AddTrackChoice => ({ kind: 'audio', channels: 1, output: null, name: '', count: 1, after: null, ...patch });
function ids() {
  let t = 0;
  let b = 0;
  let c = 0;
  let s = 0;
  return { trackId: () => `trk_n${++t}`, busId: () => `bus_n${++b}`, clipId: () => `clp_n${++c}`, sendId: () => `snd_n${++s}` };
}
const add = (snapshot: Snapshot, patch: Partial<AddTrackChoice> = {}, open: number | null = null, t = en) => addTracksCommand(snapshot, choice(patch), open, ids(), t);

test('the input offered first is the first port of that width no track\'s input shares a channel with', () => {
  assert.deepEqual(firstFreeInput(session([]), 4, 1), mono(0));
  assert.deepEqual(firstFreeInput(session([withInput('trk_a', 0, 1)]), 4, 1), mono(1));
  // A stereo input on 1/2 uses both.
  assert.deepEqual(firstFreeInput(session([withInput('trk_a', 0, 2)]), 4, 1), mono(2));
  assert.deepEqual(firstFreeInput(session([withInput('trk_a', 0, 2)]), 4, 2), stereo(2));
  // A mono input on 2 uses half of 1/2, so the pair is not free.
  assert.deepEqual(firstFreeInput(session([withInput('trk_a', 1, 1)]), 4, 2), stereo(2));
  // A gap before a used port is taken first.
  assert.deepEqual(firstFreeInput(session([withInput('trk_a', 1, 1)]), 4, 1), mono(0));
});

test('with every port in use the first port is offered; without an open input none is', () => {
  const full = session([withInput('trk_a', 0, 1), withInput('trk_b', 1, 1)]);
  assert.deepEqual(firstFreeInput(full, 2, 1), mono(0));
  assert.deepEqual(firstFreeInput(full, 2, 2), stereo(0));
  assert.equal(firstFreeInput(session([]), null, 1), null);
  assert.equal(firstFreeInput(session([]), 0, 1), null);
  assert.equal(firstFreeInput(session([]), 1, 2), null, 'one channel holds no pair');
});

test('the choice\'s input: the first free one until one is chosen, none when none was chosen', () => {
  const s = session([withInput('trk_a', 0, 1)]);
  assert.deepEqual(chosenInput(s, choice(), 4), mono(1));
  assert.deepEqual(chosenInput(s, choice({ input: mono(3) }), 4), mono(3));
  assert.equal(chosenInput(s, choice({ input: null }), 4), null);
  // A port of the other width, or past the open input, is no choice any more.
  assert.deepEqual(chosenInput(s, choice({ channels: 2, input: mono(3) }), 4), stereo(2));
  assert.deepEqual(chosenInput(s, choice({ input: mono(3) }), 2), mono(1));
  assert.equal(chosenInput(s, choice({ kind: 'bus' }), 4), null);
});

test('several tracks take the next inputs, one or two channels further; past the open input none', () => {
  assert.deepEqual(inputsForCount(mono(0), 1, 3, 4), [mono(0), mono(1), mono(2)]);
  assert.deepEqual(inputsForCount(mono(2), 1, 4, 4), [mono(2), mono(3), null, null]);
  assert.deepEqual(inputsForCount(stereo(0), 2, 3, 4), [stereo(0), stereo(2), null]);
  assert.deepEqual(inputsForCount(null, 1, 2, 4), [null, null]);
  assert.deepEqual(inputsForCount(mono(0), 1, 2, null), [null, null]);
});

test('the line beside the count names the inputs several tracks take', () => {
  assert.equal(inputsHint([mono(0)], en), '', 'one track: the input is shown already');
  assert.equal(inputsHint([null, null], en), '');
  assert.equal(inputsHint([mono(0), mono(1), mono(2)], en), 'Inputs in order: 1 to 3');
  assert.equal(inputsHint([mono(2), null], en), 'Inputs in order: 3');
  assert.equal(inputsHint([stereo(0), stereo(2), null], en), 'Inputs in order: 1/2, 3/4');
  assert.equal(inputsHint([stereo(0), stereo(2), stereo(4)], en), 'Inputs in order: 1/2 to 5/6');
  assert.equal(inputsHint([mono(0), mono(1)], zhHant), '輸入依序遞增：1 到 2');
  assert.equal(inputsHint([stereo(0), stereo(2)], zhHant), '輸入依序遞增：1/2、3/4');
});

test('one track: track.add with its channels and place, then its input and its output, on the snapshot\'s revision', () => {
  const s = session([track('trk_a'), track('trk_b')], { buses: [bus('bus_1', 'Drums')] });
  const command = add(s, { output: 'bus_1', after: 'trk_a' }, 2);
  assert.equal(command.expectedRevision, 'r7');
  assert.deepEqual(command.commands, [
    { op: 'track.add', trackId: 'trk_n1', name: 'Audio 1', channels: 1, index: 1 },
    { op: 'track.set_input', trackId: 'trk_n1', input: mono(0) },
    { op: 'track.set_output', trackId: 'trk_n1', output: { busId: 'bus_1' } },
  ]);
  assert.deepEqual(addedTrackIds(command), ['trk_n1']);
  // No input and the master: nothing to set.
  assert.deepEqual(add(s, { input: null, channels: 2 }, 2).commands, [{ op: 'track.add', trackId: 'trk_n1', name: 'Audio 1', channels: 2, index: 2 }]);
});

test('several tracks are one command list below the selected track, or at the end without one', () => {
  const s = session([track('trk_a'), track('trk_b')]);
  const command = add(s, { channels: 2, count: 3, name: 'Gtr', after: 'trk_a' }, 4);
  assert.deepEqual(command.commands, [
    { op: 'track.add', trackId: 'trk_n1', name: 'Gtr 1', channels: 2, index: 1 },
    { op: 'track.set_input', trackId: 'trk_n1', input: stereo(0) },
    { op: 'track.add', trackId: 'trk_n2', name: 'Gtr 2', channels: 2, index: 2 },
    { op: 'track.set_input', trackId: 'trk_n2', input: stereo(2) },
    { op: 'track.add', trackId: 'trk_n3', name: 'Gtr 3', channels: 2, index: 3 },
  ]);
  assert.deepEqual(addedTrackIds(command), ['trk_n1', 'trk_n2', 'trk_n3']);
  const indexes = (c: { commands: readonly Record<string, unknown>[] }) => c.commands.filter((op) => op.op === 'track.add').map((op) => op.index);
  assert.deepEqual(indexes(add(s, { count: 2 })), [2, 3]);
  assert.deepEqual(indexes(add(s, { count: 2, after: 'trk_gone' })), [2, 3], 'an unknown selected track: at the end');
});

test('the count stays between 1 and 16', () => {
  assert.deepEqual([0, -3, Number.NaN, 1, 2.9, 16, 400].map(clampCount), [1, 1, 1, 1, 2, 16, 16]);
  assert.equal(add(session([]), { count: 400 }).commands.length, 16);
});

test('names: the next free default names when empty; a typed one as it is, numbered for several', () => {
  const names = (c: { commands: readonly Record<string, unknown>[] }) => c.commands.filter((op) => 'name' in op).map((op) => op.name);
  const s = session([{ ...track('trk_a'), name: 'Audio 2' }]);
  assert.deepEqual(names(add(s, { count: 3 })), ['Audio 1', 'Audio 3', 'Audio 4']);
  assert.deepEqual(names(add(s, { name: '  Vox  ' })), ['Vox']);
  assert.deepEqual(names(add(s, { name: 'Vox', count: 2 })), ['Vox 1', 'Vox 2']);
  assert.deepEqual(names(add(s, { count: 2 }, null, zhHant)), ['音訊 1', '音訊 2']);
});

test('buses: bus.add with the bus names, an output when it is not the master, no channels, no input, no track', () => {
  const s = session([track('trk_a')], { buses: [bus('bus_1', 'Bus 1')] });
  const command = add(s, { kind: 'bus', channels: 1, input: mono(0), count: 2, output: 'bus_1', after: 'trk_a' }, 4);
  assert.deepEqual(command.commands, [
    { op: 'bus.add', busId: 'bus_n1', name: 'Bus 2' },
    { op: 'bus.set_output', busId: 'bus_n1', output: { busId: 'bus_1' } },
    { op: 'bus.add', busId: 'bus_n2', name: 'Bus 3' },
    { op: 'bus.set_output', busId: 'bus_n2', output: { busId: 'bus_1' } },
  ]);
  assert.deepEqual(addedTrackIds(command), []);
  assert.deepEqual(add(s, { kind: 'bus', name: 'Reverb' }).commands, [{ op: 'bus.add', busId: 'bus_n1', name: 'Reverb' }]);
});

test('the choice remembered: type, channels, output and "No input"; the name, count and input start again', () => {
  const s = session([withInput('trk_a', 0, 1)], { buses: [bus('bus_1', 'Drums')] });
  const last = choice({ channels: 2, output: 'bus_1', name: 'Gtr', count: 3, input: stereo(0), after: 'trk_a' });
  const stored = rememberChoice(last);
  assert.deepEqual(stored, { kind: 'audio', channels: 2, output: 'bus_1', noInput: false });
  const next = nextChoice(s, stored, 'trk_a');
  assert.deepEqual(next, { kind: 'audio', channels: 2, output: 'bus_1', name: '', count: 1, after: 'trk_a' });
  assert.deepEqual(chosenInput(s, next, 4), stereo(2), 'worked out again');
  const none = nextChoice(s, rememberChoice(choice({ input: null })), null);
  assert.equal(none.input, null);
  // A bus this project does not have: the master.
  assert.equal(nextChoice(session([]), stored, null).output, null);
});

function rich(): Snapshot {
  const source: TrackEntity = {
    ...track('trk_a'),
    name: 'Vox',
    channels: 1,
    gainMilliDb: -3000,
    pan: 2500,
    mute: true,
    solo: true,
    input: { port: 1, channels: 1 },
    monitor: 'auto',
    output: { busId: 'bus_1' },
    notes: 'take 2',
    sends: ['snd_1', 'snd_2'],
    inserts: ['slt_1'],
  };
  const send = (id: string, patch: Partial<SendEntity>): SendEntity => ({ schema: 'siann.entity.send.v1', id, trackId: 'trk_a', busId: 'bus_1', levelMilliDb: 0, pre: false, enabled: true, ...patch }) as SendEntity;
  const faded: ClipEntity = { ...clip('clp_1', 'trk_a', 'med_sq', '4800', '10', '24000'), gainMilliDb: -600, fadeIn: { length: '480', curve: 'linear' }, muted: true, lane: 2 } as ClipEntity;
  const slot: PluginSlotEntity = { schema: 'siann.entity.plugin_slot.v1', id: 'slt_1', trackId: 'trk_a', format: 'clap', uid: 'x', name: 'X', path: '/x', bypass: false };
  return session([source, track('trk_b')], {
    buses: [bus('bus_1', 'Drums')],
    sends: [send('snd_1', { levelMilliDb: -6000, pre: true }), send('snd_2', { enabled: false })],
    clips: [faded, clip('clp_2', 'trk_b', 'med_sq', '0', '0', '100')],
    slots: [slot],
  });
}

test('an engine that cannot set an output: a remembered bus is left out of the command list', () => {
  const choice = { kind: 'audio', channels: 1, output: 'bus_1', name: 'A', count: 1, after: null, input: null } as const;
  const ops = (canOutput: boolean) => addTracksCommand(rich(), choice, null, ids(), en, canOutput).commands.map((c) => c.op);
  assert.deepEqual(ops(true), ['track.add', 'track.set_output']);
  assert.deepEqual(ops(false), ['track.add']);
});

test('duplicate: the track below its source with its settings, clips and sends, in one command list', () => {
  const command = duplicateTrackCommand(rich(), 'trk_a', ids(), 'Vox copy')!;
  assert.equal(command.expectedRevision, 'r7');
  assert.deepEqual(command.commands, [
    { op: 'track.add', trackId: 'trk_n1', name: 'Vox copy', channels: 1, index: 1 },
    { op: 'track.set_gain', trackId: 'trk_n1', gainMilliDb: -3000 },
    { op: 'track.set_pan', trackId: 'trk_n1', pan: 2500 },
    { op: 'track.set_mute', trackId: 'trk_n1', mute: true },
    { op: 'track.set_solo', trackId: 'trk_n1', solo: true },
    { op: 'track.set_input', trackId: 'trk_n1', input: { port: 1, channels: 1 } },
    { op: 'track.set_monitor', trackId: 'trk_n1', monitor: 'auto' },
    { op: 'track.set_output', trackId: 'trk_n1', output: { busId: 'bus_1' } },
    { op: 'track.set_notes', trackId: 'trk_n1', notes: 'take 2' },
    { op: 'clip.place', clipId: 'clp_n1', trackId: 'trk_n1', mediaId: 'med_sq', position: { domain: 'audio', value: '4800' }, sourceStart: '10', length: '24000', gainMilliDb: -600, lane: 2 },
    { op: 'clip.set_fade', clipId: 'clp_n1', fadeIn: { length: '480', curve: 'linear' } },
    { op: 'clip.set_mute', clipId: 'clp_n1', muted: true },
    { op: 'send.add', sendId: 'snd_n1', trackId: 'trk_n1', busId: 'bus_1', levelMilliDb: -6000, pre: true },
    { op: 'send.add', sendId: 'snd_n2', trackId: 'trk_n1', busId: 'bus_1', levelMilliDb: 0, pre: false, enabled: false },
  ]);
  // A plain track: the add alone.
  assert.deepEqual(duplicateTrackCommand(session([track('trk_a')]), 'trk_a', ids(), 'A copy')!.commands, [{ op: 'track.add', trackId: 'trk_n1', name: 'A copy', channels: 2, index: 1 }]);
  assert.equal(duplicateTrackCommand(rich(), 'trk_gone', ids(), 'x'), null);
});

test('duplicate: what is left out is said: a plugin or an automation lane of the track or its slot', () => {
  assert.equal(duplicateLeavesOut(rich(), 'trk_a'), true, 'a plugin');
  assert.equal(duplicateLeavesOut(rich(), 'trk_b'), false);
  const automated = withLanes(session([track('trk_a'), track('trk_b')]), [lane('lane_1', 'track:trk_a', 'gain', [])]);
  assert.equal(duplicateLeavesOut(automated, 'trk_a'), true, 'a lane');
  assert.equal(duplicateLeavesOut(automated, 'trk_b'), false);
});

test('a copy\'s name: "copy", then numbered while it is taken', () => {
  const named = (...names: string[]) => session(names.map((name, i) => ({ ...track(`trk_${i}`), name })));
  assert.equal(copyName(named('Vox'), 'Vox', en), 'Vox copy');
  assert.equal(copyName(named('Vox', 'Vox copy'), 'Vox', en), 'Vox copy 2');
  assert.equal(copyName(named('Vox', 'Vox copy', 'Vox copy 2'), 'Vox', en), 'Vox copy 3');
  assert.equal(copyName(named('人聲'), '人聲', zhHant), '人聲 副本');
});

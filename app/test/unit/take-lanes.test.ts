// Takes in lanes (m6b-ui-take-lanes; UI redesign 3.5 (a) to (e)): the lanes
// of a track are its clips' Clip.lane values (pass n of a loop recording on
// lane n - 1, lane 0 shared with ordinary clips, sparse lanes, a pass cut in
// two by an overflow is two clips on one lane). A take clip overlaps in time
// a clip of its track on another lane. Choosing is clip.set_mute; Keep the
// chosen one is clip.remove and clip.set_lane; Takes to tracks is track.add,
// clip.move, clip.set_lane and clip.set_mute. Each builder gives one command
// list (one command.execute, one revision) at the snapshot's revision, or null
// when nothing would change. The expected entities come from support/apply.ts,
// the protocol's rules worked out on their own.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ClipEntity } from '../../src/renderer/model/document';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import {
  chooseClipCommand,
  chooseLaneCommand,
  hasTakeLanes,
  isTakeClip,
  keepChosenCommand,
  loopTakesMessage,
  stepTake,
  takeLaneGates,
  takeLaneRows,
  takesToTracksCommand,
  takeTitle,
} from '../../src/renderer/timeline/take-lanes';
import { applyClipCommands } from './support/apply';
import { clip, media, snapshotOf, track } from './support/timeline';

const on = (c: ClipEntity, over: Partial<ClipEntity>): ClipEntity => ({ ...c, ...over });

// A three-pass loop recording on trk_v over frames 96000 to 192000: the first
// pass on lane 0 (muted), the second on lane 1 (muted), the third on lane 2
// (heard), as the engine commits it; an ordinary clip before it on lane 0;
// trk_o has no lanes.
function threePasses(over: Record<string, Partial<ClipEntity>> = {}) {
  const at = (c: ClipEntity) => on(c, over[c.id] ?? {});
  return snapshotOf(
    ['trk_o', 'trk_v'],
    [track('trk_o'), { ...track('trk_v'), name: 'Vox', channels: 1 }],
    [media('med_t', '400000'), media('med_v', '96000')],
    [
      at(clip('clp_o', 'trk_o', 'med_v', '0', '0', '96000')),
      at(clip('clp_verse', 'trk_v', 'med_v', '0', '0', '96000')),
      at(on(clip('clp_t', 'trk_v', 'med_t', '96000', '0', '96000'), { muted: true })),
      at(on(clip('clp_t_2', 'trk_v', 'med_t', '96000', '96000', '96000'), { muted: true, lane: 1 })),
      at(on(clip('clp_t_3', 'trk_v', 'med_t', '96000', '192000', '96000'), { lane: 2 })),
    ],
  );
}

const muted = (clips: Map<string, ClipEntity>) => [...clips.values()].filter((c) => c.muted).map((c) => c.id).sort();

// ---- (a) rows and take clips

test('a track without a clip on a lane above 0 has no take lanes, and none of its clips is a take clip', () => {
  const snapshot = threePasses();
  assert.equal(hasTakeLanes(snapshot, 'trk_o'), false);
  assert.deepEqual(takeLaneRows(snapshot, 'trk_o'), []);
  assert.equal(isTakeClip(snapshot, 'clp_o'), false);
  assert.equal(hasTakeLanes(snapshot, 'trk_missing'), false);
});

test('one row per lane in use, in lane order; lane 0 holds pass 1 and the ordinary clips; on and used follow the heard take', () => {
  const snapshot = threePasses();
  assert.equal(hasTakeLanes(snapshot, 'trk_v'), true);
  const rows = takeLaneRows(snapshot, 'trk_v');
  assert.deepEqual(
    rows.map((r) => [r.lane, r.clipIds, r.takeClipIds, r.on, r.used]),
    [
      [0, ['clp_verse', 'clp_t'], ['clp_t'], false, false],
      [1, ['clp_t_2'], ['clp_t_2'], false, false],
      [2, ['clp_t_3'], ['clp_t_3'], true, true],
    ],
  );
  // The span of the lane in the info line's length format (120 bpm at 48 kHz: 96000 frames are a bar).
  assert.deepEqual(rows.map((r) => r.length), ['2.0.0.0', '1.0.0.0', '1.0.0.0']);
  assert.equal(isTakeClip(snapshot, 'clp_verse'), false, 'the ordinary clip overlaps nothing on another lane');
  assert.equal(isTakeClip(snapshot, 'clp_t'), true);
  assert.equal(isTakeClip(snapshot, 'clp_t_3'), true);
});

test('sparse lanes give only the rows in use, and a pass cut in two is two clips of one row', () => {
  const snapshot = snapshotOf(
    ['trk_v'],
    [track('trk_v')],
    [media('med_t', '400000')],
    [
      on(clip('clp_a', 'trk_v', 'med_t', '0', '0', '48000'), { lane: 1, muted: true }),
      on(clip('clp_a2', 'trk_v', 'med_t', '48000', '48000', '48000'), { lane: 1, muted: true }),
      on(clip('clp_b', 'trk_v', 'med_t', '0', '96000', '96000'), { lane: 4 }),
    ],
  );
  const rows = takeLaneRows(snapshot, 'trk_v');
  assert.deepEqual(rows.map((r) => [r.lane, r.clipIds]), [
    [1, ['clp_a', 'clp_a2']],
    [4, ['clp_b']],
  ]);
  assert.equal(rows[0]!.on, false);
  assert.equal(rows[1]!.used, true);
});

test('a clip that only touches another lane\'s clip at its end is no take clip', () => {
  const snapshot = snapshotOf(
    ['trk_v'],
    [track('trk_v')],
    [media('med_t', '400000')],
    [clip('clp_a', 'trk_v', 'med_t', '0', '0', '48000'), on(clip('clp_b', 'trk_v', 'med_t', '48000', '0', '48000'), { lane: 1 })],
  );
  assert.equal(isTakeClip(snapshot, 'clp_a'), false);
  assert.equal(isTakeClip(snapshot, 'clp_b'), false);
  assert.equal(hasTakeLanes(snapshot, 'trk_v'), true, 'a lane above 0 is enough for the lanes');
});

// ---- (b) choosing (acceptance 3)

test('choosing a muted take clip unmutes it and mutes each unmuted clip of the track that overlaps it, in one list', () => {
  const snapshot = threePasses();
  const chosen = chooseClipCommand(snapshot, 'clp_t_2');
  assert.ok(chosen);
  assert.equal(chosen.expectedRevision, 'r7');
  assert.deepEqual(chosen.commands, [
    { op: 'clip.set_mute', clipId: 'clp_t_2', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_t_3', muted: true },
  ]);
  assert.deepEqual(muted(applyClipCommands(snapshot, chosen.commands)), ['clp_t', 'clp_t_3']);
});

test('choosing the heard take, an ordinary clip or an unknown clip sends nothing', () => {
  const snapshot = threePasses();
  assert.equal(chooseClipCommand(snapshot, 'clp_t_3'), null);
  assert.equal(chooseClipCommand(snapshot, 'clp_verse'), null);
  assert.equal(chooseClipCommand(snapshot, 'clp_none'), null);
});

test('choosing a lane chooses each of its take clips and leaves its other clips alone', () => {
  const snapshot = threePasses();
  const lane0 = chooseLaneCommand(snapshot, 'trk_v', 0);
  assert.ok(lane0);
  assert.deepEqual(lane0.commands, [
    { op: 'clip.set_mute', clipId: 'clp_t', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_t_3', muted: true },
  ]);
  assert.equal(chooseLaneCommand(snapshot, 'trk_v', 2), null, 'the heard lane: nothing changes');
  assert.equal(chooseLaneCommand(snapshot, 'trk_v', 7), null, 'a lane not in use');
});

test('two loop recordings on one track: a lane is chosen in each group in one list', () => {
  const snapshot = snapshotOf(
    ['trk_v'],
    [track('trk_v')],
    [media('med_a', '400000'), media('med_b', '400000')],
    [
      on(clip('clp_a', 'trk_v', 'med_a', '0', '0', '48000'), { muted: true }),
      on(clip('clp_a_2', 'trk_v', 'med_a', '0', '48000', '48000'), { lane: 1 }),
      on(clip('clp_b', 'trk_v', 'med_b', '96000', '0', '48000'), { muted: true }),
      on(clip('clp_b_2', 'trk_v', 'med_b', '96000', '48000', '48000'), { lane: 1 }),
    ],
  );
  const chosen = chooseLaneCommand(snapshot, 'trk_v', 0);
  assert.ok(chosen);
  assert.deepEqual(chosen.commands, [
    { op: 'clip.set_mute', clipId: 'clp_a', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_b', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_a_2', muted: true },
    { op: 'clip.set_mute', clipId: 'clp_b_2', muted: true },
  ]);
  const rows = takeLaneRows(snapshot, 'trk_v');
  assert.deepEqual(rows.map((r) => [r.on, r.used]), [
    [false, false],
    [true, true],
  ]);
});

test('a pass cut in two by an overflow is chosen whole, and a lane with one of two pieces heard is on and not used', () => {
  const snapshot = snapshotOf(
    ['trk_v'],
    [track('trk_v')],
    [media('med_t', '400000')],
    [
      clip('clp_a', 'trk_v', 'med_t', '0', '0', '96000'),
      on(clip('clp_b', 'trk_v', 'med_t', '0', '0', '48000'), { lane: 1, muted: true }),
      on(clip('clp_b2', 'trk_v', 'med_t', '48000', '48000', '48000'), { lane: 1 }),
    ],
  );
  const rows = takeLaneRows(snapshot, 'trk_v');
  assert.deepEqual(rows.map((r) => [r.lane, r.on, r.used]), [
    [0, true, true],
    [1, true, false],
  ]);
  const chosen = chooseLaneCommand(snapshot, 'trk_v', 1);
  assert.ok(chosen);
  assert.deepEqual(chosen.commands, [
    { op: 'clip.set_mute', clipId: 'clp_b', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_a', muted: true },
  ]);
  assert.deepEqual(muted(applyClipCommands(snapshot, chosen.commands)), ['clp_a']);
});

// ---- (c) Up and Down

test('Up and Down with one take clip selected choose the overlapping clip on the nearest lane and move the selection', () => {
  const snapshot = threePasses();
  const up = stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: ['clp_t_3'], open: true, direction: -1 });
  assert.ok(up);
  assert.equal(up.select, 'clp_t_2');
  assert.deepEqual(up.command?.commands, [
    { op: 'clip.set_mute', clipId: 'clp_t_2', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_t_3', muted: true },
  ]);
  const down = stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: ['clp_t'], open: false, direction: 1 });
  assert.equal(down?.select, 'clp_t_2');
  // Clamped at the ends: the key is taken and nothing is sent.
  const bottom = stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: ['clp_t_3'], open: true, direction: 1 });
  assert.deepEqual(bottom, { command: null, select: 'clp_t_3' });
});

test('Up and Down without a take clip selected step the lanes of the selected track while they are open', () => {
  const snapshot = threePasses();
  const up = stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: [], open: true, direction: -1 });
  assert.deepEqual(up?.command?.commands, [
    { op: 'clip.set_mute', clipId: 'clp_t_2', muted: false },
    { op: 'clip.set_mute', clipId: 'clp_t_3', muted: true },
  ]);
  assert.equal(up?.select, null);
  assert.deepEqual(stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: [], open: true, direction: 1 }), { command: null, select: null }, 'clamped after the last lane');
  assert.equal(stepTake(snapshot, { trackId: 'trk_v', selectedClipIds: [], open: false, direction: -1 }), null, 'closed lanes leave the key');
  assert.equal(stepTake(snapshot, { trackId: 'trk_o', selectedClipIds: [], open: true, direction: -1 }), null, 'no lanes leave the key');
  assert.equal(stepTake(snapshot, { trackId: null, selectedClipIds: ['clp_verse'], open: true, direction: -1 }), null, 'an ordinary clip leaves the key');
});

// ---- (d) Keep the chosen one (acceptance 4)

test('Keep the chosen one removes the muted take clips and puts every other clip on lane 0, media untouched', () => {
  const snapshot = threePasses();
  const kept = keepChosenCommand(snapshot, 'trk_v');
  assert.ok(kept);
  assert.equal(kept.expectedRevision, 'r7');
  assert.deepEqual(kept.commands, [
    { op: 'clip.remove', clipId: 'clp_t' },
    { op: 'clip.remove', clipId: 'clp_t_2' },
    { op: 'clip.set_lane', clipId: 'clp_t_3', lane: 0 },
  ]);
  const after = applyClipCommands(snapshot, kept.commands);
  assert.deepEqual([...after.values()].filter((c) => c.trackId === 'trk_v').map((c) => [c.id, c.lane ?? 0, c.muted ?? false]), [
    ['clp_t_3', 0, false],
    ['clp_verse', 0, false],
  ]);
  assert.ok(kept.commands.every((c) => !String(c.op).startsWith('media.')), 'the media stays');
  assert.equal(keepChosenCommand(snapshot, 'trk_o'), null);
});

test('Keep the chosen one leaves a group in which nothing is heard as it is', () => {
  const snapshot = threePasses({ clp_t_3: { muted: true } });
  assert.equal(keepChosenCommand(snapshot, 'trk_v'), null);
});

// ---- (e) Takes to tracks (acceptance 4)

test('Takes to tracks adds a track per lane above 0 after the track and moves each lane\'s clips onto it, unmuted on lane 0', () => {
  const snapshot = threePasses();
  const ids = ['trk_00000000000000a1', 'trk_00000000000000a2'];
  let n = 0;
  const split = takesToTracksCommand(snapshot, 'trk_v', () => ids[n++]!, (take) => `Vox Take ${take}`);
  assert.ok(split);
  assert.equal(split.expectedRevision, 'r7');
  assert.deepEqual(split.commands, [
    { op: 'track.add', trackId: 'trk_00000000000000a1', name: 'Vox Take 2', channels: 1, index: 2 },
    { op: 'clip.move', clipId: 'clp_t_2', position: { domain: 'audio', value: '96000' }, trackId: 'trk_00000000000000a1' },
    { op: 'clip.set_lane', clipId: 'clp_t_2', lane: 0 },
    { op: 'clip.set_mute', clipId: 'clp_t_2', muted: false },
    { op: 'track.add', trackId: 'trk_00000000000000a2', name: 'Vox Take 3', channels: 1, index: 3 },
    { op: 'clip.move', clipId: 'clp_t_3', position: { domain: 'audio', value: '96000' }, trackId: 'trk_00000000000000a2' },
    { op: 'clip.set_lane', clipId: 'clp_t_3', lane: 0 },
    { op: 'clip.set_mute', clipId: 'clp_t', muted: false },
  ]);
  const clips = applyClipCommands(snapshot, split.commands.filter((c) => c.op !== 'track.add'));
  assert.deepEqual([...clips.values()].map((c) => [c.id, c.trackId, c.lane ?? 0, c.muted ?? false]), [
    ['clp_o', 'trk_o', 0, false],
    ['clp_t', 'trk_v', 0, false],
    ['clp_t_2', 'trk_00000000000000a1', 0, false],
    ['clp_t_3', 'trk_00000000000000a2', 0, false],
    ['clp_verse', 'trk_v', 0, false],
  ]);
  assert.ok(split.commands.every((c) => !String(c.op).startsWith('media.')), 'the media stays');
  assert.equal(takesToTracksCommand(snapshot, 'trk_o', () => 'trk_x', String), null);
});

// ---- the message when the lanes open by themselves (takes-a's status line)

test('when the lanes open by themselves the message counts the rows and names the heard take, the last one that is on', () => {
  assert.deepEqual(loopTakesMessage(threePasses(), 'trk_v'), { n: 3, take: 3 });
  // The heard take is the lane plus one, whichever lane holds it.
  const second = threePasses({ clp_t_2: { muted: undefined }, clp_t_3: { muted: true } });
  assert.deepEqual(loopTakesMessage(second, 'trk_v'), { n: 3, take: 2 });
  // Nothing heard: the count alone.
  const none = threePasses({ clp_t_3: { muted: true } });
  assert.deepEqual(loopTakesMessage(none, 'trk_v'), { n: 3, take: null });
  // A track without take lanes has no message.
  assert.equal(loopTakesMessage(threePasses(), 'trk_o'), null);
});

// ---- the clip's title and the gates

test('a take clip\'s title names its take, with the menu mark while the lanes are closed', () => {
  const t = (key: string, params?: Record<string, unknown>) => (key === 'takes.take' ? `Take ${String(params?.n)}` : key);
  assert.equal(takeTitle('Vox rec', 2, false, t as never), 'Vox rec · Take 3');
  assert.equal(takeTitle('Vox rec', 0, true, t as never), 'Vox rec · Take 1 ▾');
});

test('the gates: features.clipLanes with clip.set_mute; Keep also needs clip.remove and clip.set_lane; Takes to tracks track.add, clip.move and clip.set_lane', () => {
  const all = ['clip.set_mute', 'clip.remove', 'clip.set_lane', 'track.add', 'clip.move'];
  const can = (commands: readonly string[], lanes = true) => takeLaneGates(capabilitySelector({ methods: ['command.execute'], commands, features: lanes ? { clipLanes: true } : {} }));
  assert.deepEqual(can(all), { lanes: true, keep: true, split: true });
  assert.deepEqual(can(all, false), { lanes: false, keep: false, split: false });
  assert.deepEqual(can(all.filter((c) => c !== 'clip.set_mute')), { lanes: false, keep: false, split: false });
  assert.deepEqual(can(all.filter((c) => c !== 'clip.remove')), { lanes: true, keep: false, split: true });
  assert.deepEqual(can(all.filter((c) => c !== 'track.add')), { lanes: true, keep: true, split: false });
  assert.deepEqual(can(all.filter((c) => c !== 'clip.set_lane')), { lanes: true, keep: false, split: false });
});

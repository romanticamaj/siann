// The range operations (m6a-ui-tools; UI redesign 3.2, "The Range Selection
// tool"): Split Range, Crop, Delete Time, Cut Time and Insert Silence, each
// one TimelineCommand (one command.execute, one revision) at the snapshot's
// revision, composed of clip.trim, clip.place, clip.move and clip.remove, with
// clip.set_fade and clip.set_mute for the pieces. Only the audio-domain clips
// of the range's tracks change. The expected entities are worked out by hand
// and checked through support/apply.ts, which applies a command list as the
// engine's document does (the trim's fade rule included), not by the builders
// under test.
//
// The range is frames 48000 to 96000 (48000 long) over every track but
// trk_other. One clip per case:
//   c_in    trk_in     56000-80000   inside
//   c_left  trk_left   24000-72000   over the start
//   c_right trk_right  72000-120000  over the end
//   c_both  trk_both   24000-120000  over both edges
//   c_out   trk_out    0-24000       before the range
//   c_late  trk_out    120000-144000 after the range
//   c_other trk_other  24000-120000  over both edges, outside the range's tracks
//   c_music trk_music  a music-domain clip

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import type { ClipEntity, ClipFade } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { TimelineCommand } from '../../src/renderer/timeline/commands';
import type { TimeRange } from '../../src/renderer/timeline/range';
import { cropCommand, cutTimeCommand, deleteTimeCommand, insertSilenceCommand, splitRangeCommand } from '../../src/renderer/timeline/range-commands';
import { applyClipCommands } from './support/apply';
import { clip, media, snapshotOf, track } from './support/timeline';

const TRACKS = ['trk_in', 'trk_left', 'trk_right', 'trk_both', 'trk_out', 'trk_other', 'trk_music'];
const RANGE: TimeRange = { start: 48_000n, end: 96_000n, trackIds: ['trk_in', 'trk_left', 'trk_right', 'trk_both', 'trk_out', 'trk_music'] };

function music(id: string, trackId: string): ClipEntity {
  return { ...clip(id, trackId, 'med', '0', '0', '480000'), position: { domain: 'music', value: '7680' } };
}

function session(over: Record<string, Partial<ClipEntity>> = {}): Snapshot {
  const at = (c: ClipEntity) => ({ ...c, gainMilliDb: -1500, ...(over[c.id] ?? {}) }) as ClipEntity;
  return snapshotOf(
    TRACKS,
    TRACKS.map(track),
    [media('med', '480000')],
    [
      at(clip('c_in', 'trk_in', 'med', '56000', '0', '24000')),
      at(clip('c_left', 'trk_left', 'med', '24000', '10000', '48000')),
      at(clip('c_right', 'trk_right', 'med', '72000', '20000', '48000')),
      at(clip('c_both', 'trk_both', 'med', '24000', '0', '96000')),
      at(clip('c_out', 'trk_out', 'med', '0', '0', '24000')),
      at(clip('c_late', 'trk_out', 'med', '120000', '200000', '24000')),
      at(clip('c_other', 'trk_other', 'med', '24000', '0', '96000')),
      at(music('c_music', 'trk_music')),
    ],
  );
}

function ids() {
  let n = 0;
  return () => `clp_new${(n += 1)}`;
}

// Each clip as "track@position src+length", sorted; fades, mute and take lane after.
function layout(clips: Map<string, ClipEntity>): string[] {
  return [...clips.values()]
    .map((c) => {
      const fades = `${c.fadeIn ? ` in${c.fadeIn.length}` : ''}${c.fadeOut ? ` out${c.fadeOut.length}` : ''}${c.muted ? ' muted' : ''}${c.lane === undefined ? '' : ` lane${c.lane}`}`;
      return `${c.trackId}@${c.position.domain === 'audio' ? '' : 'music:'}${c.position.value} ${c.sourceStart}+${c.length}${fades}`;
    })
    .sort();
}

function after(snapshot: Snapshot, command: TimelineCommand | null): string[] {
  assert.ok(command, 'a command');
  assert.equal(command.expectedRevision, snapshot.revision);
  return layout(applyClipCommands(snapshot, command.commands));
}

const UNTOUCHED = ['trk_other@24000 0+96000', 'trk_music@music:7680 0+480000'];

function expectLayout(actual: string[], expected: string[]): void {
  assert.deepEqual(actual, [...expected, ...UNTOUCHED].sort());
}

// The ops a command list uses, once each.
function ops(command: TimelineCommand | null): string[] {
  return [...new Set((command?.commands ?? []).map((c) => String((c as { op: string }).op)))].sort();
}

// The clips a command list names.
function named(command: TimelineCommand | null): Set<string> {
  return new Set((command?.commands ?? []).map((c) => String((c as { clipId: string }).clipId)));
}

const lin = (length: string): ClipFade => ({ length, curve: 'linear' });

describe('splitRangeCommand', () => {
  test('splits every clip that strictly crosses an edge, a clip over both into three; inside, outside, other tracks and music untouched', () => {
    const snapshot = session();
    const command = splitRangeCommand(snapshot, RANGE, ids());
    expectLayout(after(snapshot, command), [
      'trk_in@56000 0+24000',
      'trk_left@24000 10000+24000',
      'trk_left@48000 34000+24000',
      'trk_right@72000 20000+24000',
      'trk_right@96000 44000+24000',
      'trk_both@24000 0+24000',
      'trk_both@48000 24000+48000',
      'trk_both@96000 72000+24000',
      'trk_out@0 0+24000',
      'trk_out@120000 200000+24000',
    ]);
    assert.deepEqual(ops(command), ['clip.place', 'clip.trim']);
    for (const id of ['c_in', 'c_out', 'c_late', 'c_other', 'c_music']) assert.ok(!named(command).has(id), id);
    // Every piece keeps the clip's media and volume.
    const placed = command!.commands.filter((c) => (c as { op: string }).op === 'clip.place') as Array<Record<string, unknown>>;
    for (const place of placed) {
      assert.equal(place.mediaId, 'med');
      assert.equal(place.gainMilliDb, -1500);
    }
  });

  test('fades: the first piece keeps the fade in, the last the fade out, a middle piece none', () => {
    const snapshot = session({ c_both: { fadeIn: lin('6000'), fadeOut: lin('8000') } });
    const result = after(snapshot, splitRangeCommand(snapshot, RANGE, ids()));
    assert.ok(result.includes('trk_both@24000 0+24000 in6000'));
    assert.ok(result.includes('trk_both@48000 24000+48000'));
    assert.ok(result.includes('trk_both@96000 72000+24000 out8000'));
  });

  test('a muted clip\'s new pieces are muted; an unmuted clip\'s get no clip.set_mute', () => {
    const muted = session({ c_both: { muted: true } });
    const result = after(muted, splitRangeCommand(muted, RANGE, ids()));
    for (const piece of ['trk_both@24000 0+24000 muted', 'trk_both@48000 24000+48000 muted', 'trk_both@96000 72000+24000 muted']) assert.ok(result.includes(piece), piece);
    assert.ok(!ops(splitRangeCommand(session(), RANGE, ids())).includes('clip.set_mute'));
  });

  // m6b-clip-lane
  test('a clip\'s new pieces stay on its take lane; a lane 0 clip\'s get no lane', () => {
    const taken = session({ c_both: { lane: 4 } });
    const result = after(taken, splitRangeCommand(taken, RANGE, ids()));
    for (const piece of ['trk_both@24000 0+24000 lane4', 'trk_both@48000 24000+48000 lane4', 'trk_both@96000 72000+24000 lane4']) assert.ok(result.includes(piece), piece);
    assert.ok(splitRangeCommand(session(), RANGE, ids())!.commands.every((c) => !('lane' in c)));
  });

  test('nothing crosses an edge: null', () => {
    assert.equal(splitRangeCommand(session(), { start: 0n, end: 24_000n, trackIds: ['trk_out', 'trk_in'] }, ids()), null);
    assert.equal(splitRangeCommand(session(), { ...RANGE, trackIds: ['trk_music'] }, ids()), null);
  });
});

describe('cropCommand', () => {
  test('trims every clip that reaches past the range to the range; inside and outside untouched', () => {
    const snapshot = session();
    const command = cropCommand(snapshot, RANGE);
    expectLayout(after(snapshot, command), [
      'trk_in@56000 0+24000',
      'trk_left@48000 34000+24000',
      'trk_right@72000 20000+24000',
      'trk_both@48000 24000+48000',
      'trk_out@0 0+24000',
      'trk_out@120000 200000+24000',
    ]);
    assert.deepEqual(ops(command), ['clip.move', 'clip.trim']);
    // The trimmed clips keep their ids.
    assert.deepEqual([...named(command)].sort(), ['c_both', 'c_left', 'c_right']);
  });

  test('fades: a cut start loses the fade in, a kept end keeps its whole fade out', () => {
    const snapshot = session({ c_left: { fadeIn: lin('20000'), fadeOut: lin('20000') }, c_right: { fadeIn: lin('5000'), fadeOut: lin('5000') } });
    const result = after(snapshot, cropCommand(snapshot, RANGE));
    assert.ok(result.includes('trk_left@48000 34000+24000 out20000'), result.join('\n'));
    assert.ok(result.includes('trk_right@72000 20000+24000 in5000'), result.join('\n'));
  });

  test('a muted clip stays muted, no clip.set_mute is sent; nothing reaches past: null', () => {
    const snapshot = session({ c_both: { muted: true } });
    const command = cropCommand(snapshot, RANGE);
    assert.ok(after(snapshot, command).includes('trk_both@48000 24000+48000 muted'));
    assert.ok(!ops(command).includes('clip.set_mute'));
    assert.equal(cropCommand(session(), { ...RANGE, trackIds: ['trk_in', 'trk_out'] }), null);
  });
});

describe('deleteTimeCommand', () => {
  test('takes the range out and closes the gap: inside removed, edges cut, later clips left by its length', () => {
    const snapshot = session();
    const command = deleteTimeCommand(snapshot, RANGE, ids());
    expectLayout(after(snapshot, command), [
      'trk_left@24000 10000+24000',
      'trk_right@48000 44000+24000',
      'trk_both@24000 0+24000',
      'trk_both@48000 72000+24000',
      'trk_out@0 0+24000',
      'trk_out@72000 200000+24000',
    ]);
    assert.ok(command!.commands.some((c) => (c as { op: string; clipId: string }).op === 'clip.remove' && (c as { clipId: string }).clipId === 'c_in'));
    assert.ok(!named(command).has('c_other') && !named(command).has('c_out'));
  });

  test('fades and mute: the left part keeps the fade in, the right part the fade out; a muted clip\'s new piece is muted', () => {
    const snapshot = session({ c_both: { fadeIn: lin('3000'), fadeOut: lin('4000'), muted: true } });
    const result = after(snapshot, deleteTimeCommand(snapshot, RANGE, ids()));
    assert.ok(result.includes('trk_both@24000 0+24000 in3000 muted'), result.join('\n'));
    assert.ok(result.includes('trk_both@48000 72000+24000 out4000 muted'), result.join('\n'));
  });

  test('nothing in or after the range: null', () => {
    assert.equal(deleteTimeCommand(session(), { start: 150_000n, end: 160_000n, trackIds: ['trk_in', 'trk_left'] }, ids()), null);
  });
});

describe('cutTimeCommand', () => {
  test('Delete Time\'s list, and the parts inside the range as a clipboard from the range\'s start', () => {
    const snapshot = session();
    const cut = cutTimeCommand(snapshot, RANGE, ids());
    assert.ok(cut);
    const deleted = deleteTimeCommand(snapshot, RANGE, ids());
    assert.deepEqual(cut.command, deleted);
    assert.ok(cut.clipboard);
    assert.equal(cut.clipboard.origin, 48_000n);
    const items = cut.clipboard.items.map((i) => `${i.trackId} +${i.offset} ${i.sourceStart}+${i.length} ${i.gainMilliDb}`).sort();
    assert.deepEqual(items, ['trk_both +0 24000+48000 -1500', 'trk_in +8000 0+24000 -1500', 'trk_left +0 34000+24000 -1500', 'trk_right +24000 20000+24000 -1500']);
  });

  test('a piece keeps a fade only on the clip\'s own end, and its mute', () => {
    const snapshot = session({ c_in: { fadeIn: lin('1000'), fadeOut: lin('2000'), muted: true }, c_both: { fadeIn: lin('1000'), fadeOut: lin('2000') } });
    const cut = cutTimeCommand(snapshot, RANGE, ids());
    const inside = cut!.clipboard!.items.find((i) => i.trackId === 'trk_in')!;
    assert.deepEqual([inside.fadeIn, inside.fadeOut, inside.muted], [lin('1000'), lin('2000'), true]);
    const middle = cut!.clipboard!.items.find((i) => i.trackId === 'trk_both')!;
    assert.deepEqual([middle.fadeIn, middle.fadeOut, middle.muted], [undefined, undefined, undefined]);
  });

  // m6b-clip-lane
  test('a piece keeps the clip\'s take lane; a lane 0 clip\'s piece has none', () => {
    const cut = cutTimeCommand(session({ c_in: { lane: 4 } }), RANGE, ids());
    const item = (trackId: string) => cut!.clipboard!.items.find((i) => i.trackId === trackId)!;
    assert.equal(item('trk_in').lane, 4);
    assert.equal('lane' in item('trk_both'), false);
  });

  test('nothing to cut or move: null; later clips alone move with no clipboard', () => {
    assert.equal(cutTimeCommand(session(), { start: 150_000n, end: 160_000n, trackIds: ['trk_in'] }, ids()), null);
    const gap = cutTimeCommand(session(), { start: 100_000n, end: 110_000n, trackIds: ['trk_out'] }, ids());
    assert.ok(gap);
    assert.equal(gap.clipboard, null);
    assert.ok(after(session(), gap.command).includes('trk_out@110000 200000+24000'));
  });
});

describe('insertSilenceCommand', () => {
  test('splits a clip over the start and moves everything at or after the start right by the length', () => {
    const snapshot = session();
    const command = insertSilenceCommand(snapshot, RANGE, ids());
    expectLayout(after(snapshot, command), [
      'trk_in@104000 0+24000',
      'trk_left@24000 10000+24000',
      'trk_left@96000 34000+24000',
      'trk_right@120000 20000+48000',
      'trk_both@24000 0+24000',
      'trk_both@96000 24000+72000',
      'trk_out@0 0+24000',
      'trk_out@168000 200000+24000',
    ]);
    assert.ok(!named(command).has('c_other') && !named(command).has('c_music') && !named(command).has('c_out'));
  });

  test('fades and mute follow the split rule', () => {
    const snapshot = session({ c_left: { fadeIn: lin('3000'), fadeOut: lin('4000'), muted: true } });
    const result = after(snapshot, insertSilenceCommand(snapshot, RANGE, ids()));
    assert.ok(result.includes('trk_left@24000 10000+24000 in3000 muted'), result.join('\n'));
    assert.ok(result.includes('trk_left@96000 34000+24000 out4000 muted'), result.join('\n'));
  });

  test('nothing at or after the start: null', () => {
    assert.equal(insertSilenceCommand(session(), { start: 200_000n, end: 210_000n, trackIds: ['trk_in', 'trk_left'] }, ids()), null);
  });
});

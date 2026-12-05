// Clip mute (m6a-ui-tools on m6a-engine-clip-mute; UI redesign 3.2, "The
// Mute tool"): Shift+M mutes, Shift+U unmutes and Alt+M toggles each selected
// clip; the Mute tool's click toggles the clicked clip and its drag sets every
// clip it crosses to the state the first one took. Each is one TimelineCommand
// (one command.execute) of clip.set_mute {clipId, muted} at the snapshot's
// revision, one per clip that changes, null when none does. The muted flag is
// present (true) only while a clip is muted (architecture spec, clip mute).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ClipEntity } from '../../src/renderer/model/document';
import { clipMuteCommand, muteToolClick, muteToolDrag } from '../../src/renderer/timeline/edit-commands';
import { applyClipCommands } from './support/apply';
import { clip, media, snapshotOf, track } from './support/timeline';

function session() {
  const muted = (c: ClipEntity): ClipEntity => ({ ...c, muted: true });
  return snapshotOf(
    ['trk_a', 'trk_b'],
    [track('trk_a'), track('trk_b')],
    [media('med', '480000')],
    [
      clip('c1', 'trk_a', 'med', '0', '0', '24000'),
      muted(clip('c2', 'trk_a', 'med', '24000', '0', '24000')),
      clip('c3', 'trk_b', 'med', '0', '0', '24000'),
      muted(clip('c4', 'trk_b', 'med', '24000', '0', '24000')),
      { ...clip('c_music', 'trk_b', 'med', '0', '0', '24000'), position: { domain: 'music', value: '0' } },
    ],
  );
}

test('Shift+M mutes each selected clip not muted yet, in one list at the revision', () => {
  const snapshot = session();
  const command = clipMuteCommand(snapshot, ['c1', 'c2', 'c3'], 'mute');
  assert.deepEqual(command, {
    expectedRevision: 'r7',
    commands: [
      { op: 'clip.set_mute', clipId: 'c1', muted: true },
      { op: 'clip.set_mute', clipId: 'c3', muted: true },
    ],
  });
  const after = applyClipCommands(snapshot, command!.commands);
  assert.deepEqual(['c1', 'c2', 'c3', 'c4'].map((id) => after.get(id)!.muted === true), [true, true, true, true]);
});

test('Shift+U unmutes each selected muted clip; Alt+M toggles each', () => {
  const snapshot = session();
  assert.deepEqual(clipMuteCommand(snapshot, ['c1', 'c2', 'c4'], 'unmute')?.commands, [
    { op: 'clip.set_mute', clipId: 'c2', muted: false },
    { op: 'clip.set_mute', clipId: 'c4', muted: false },
  ]);
  assert.deepEqual(clipMuteCommand(snapshot, ['c1', 'c2'], 'toggle')?.commands, [
    { op: 'clip.set_mute', clipId: 'c1', muted: true },
    { op: 'clip.set_mute', clipId: 'c2', muted: false },
  ]);
});

test('nothing changes, nothing selected, unknown or music-domain clips: null', () => {
  const snapshot = session();
  assert.equal(clipMuteCommand(snapshot, ['c2', 'c4'], 'mute'), null);
  assert.equal(clipMuteCommand(snapshot, ['c1', 'c3'], 'unmute'), null);
  assert.equal(clipMuteCommand(snapshot, [], 'toggle'), null);
  assert.equal(clipMuteCommand(snapshot, ['nope', 'c_music'], 'toggle'), null);
  // A clip named twice is set once.
  assert.equal(clipMuteCommand(snapshot, ['c1', 'c1'], 'mute')?.commands.length, 1);
});

test('the Mute tool\'s click toggles the clicked clip', () => {
  const snapshot = session();
  assert.deepEqual(muteToolClick(snapshot, 'c1')?.commands, [{ op: 'clip.set_mute', clipId: 'c1', muted: true }]);
  assert.deepEqual(muteToolClick(snapshot, 'c2')?.commands, [{ op: 'clip.set_mute', clipId: 'c2', muted: false }]);
  assert.equal(muteToolClick(snapshot, 'nope'), null);
});

test('the Mute tool\'s drag sets every clip crossed to the state the first took; clips already there are left out', () => {
  const snapshot = session();
  // c1 was unmuted: the drag mutes; c2 and c4 are muted already.
  assert.deepEqual(muteToolDrag(snapshot, 'c1', ['c1', 'c2', 'c3', 'c4'])?.commands, [
    { op: 'clip.set_mute', clipId: 'c1', muted: true },
    { op: 'clip.set_mute', clipId: 'c3', muted: true },
  ]);
  // c2 was muted: the drag unmutes.
  assert.deepEqual(muteToolDrag(snapshot, 'c2', ['c2', 'c3', 'c4'])?.commands, [
    { op: 'clip.set_mute', clipId: 'c2', muted: false },
    { op: 'clip.set_mute', clipId: 'c4', muted: false },
  ]);
  // The first clip is in the list even when the touched list omits it.
  assert.deepEqual(muteToolDrag(snapshot, 'c3', ['c1'])?.commands.map((c) => (c as { clipId: string }).clipId), ['c3', 'c1']);
  assert.equal(muteToolDrag(snapshot, 'nope', ['c1']), null);
});

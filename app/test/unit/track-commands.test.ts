// The track list's commands (m5-ui-arrange; UI redesign spec 3.3): a new
// track's id (a client-chosen trk_ id of 16 lowercase hex digits, as clip ids
// are chosen) and its default names, the catalog's with the next free numbers
// (the add itself is add-track-commands.test.ts); a rename sends
// track.rename with the snapshot's revision, and nothing when the name is
// empty or unchanged. Framework-free.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { newTrackId, nextTrackNames, renameTrackCommand } from '../../src/renderer/timeline/track-commands';
import { sampleSnapshot, snapshotOf, track } from './support/timeline';

const name = (n: number) => translator('en')('track.defaultName', { n: String(n) });

test('a new track id is trk_ and 16 lowercase hex digits, different each time', () => {
  const ids = new Set(Array.from({ length: 20 }, () => newTrackId()));
  assert.equal(ids.size, 20);
  for (const id of ids) assert.match(id, /^trk_[0-9a-f]{16}$/);
});

test('the default name takes the next free number', () => {
  assert.equal(name(1), 'Audio 1');
  const empty = snapshotOf([], [], [], []);
  assert.deepEqual(nextTrackNames(empty, name, 1), ['Audio 1']);
  const taken = snapshotOf(['a', 'b'], [{ ...track('a'), name: 'Audio 1' }, { ...track('b'), name: 'Audio 3' }], [], []);
  assert.deepEqual(nextTrackNames(taken, name, 3), ['Audio 2', 'Audio 4', 'Audio 5']);
  const zh = (n: number) => translator('zh-Hant')('track.defaultName', { n: String(n) });
  assert.notDeepEqual(nextTrackNames(empty, zh, 1), ['Audio 1']);
});

test('track.rename, trimmed; nothing for an empty or unchanged name or an unknown track', () => {
  const snapshot = sampleSnapshot();
  assert.deepEqual(renameTrackCommand(snapshot, 'trk_a', '  Bass  '), {
    expectedRevision: 'r7',
    commands: [{ op: 'track.rename', trackId: 'trk_a', name: 'Bass' }],
  });
  assert.equal(renameTrackCommand(snapshot, 'trk_a', 'trk_a'), null, 'unchanged');
  assert.equal(renameTrackCommand(snapshot, 'trk_a', '   '), null, 'empty');
  assert.equal(renameTrackCommand(snapshot, 'trk_a', ''), null, 'empty');
  assert.equal(renameTrackCommand(snapshot, 'trk_gone', 'X'), null, 'unknown track');
});

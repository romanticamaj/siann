// A clip's title (m5-ui-port-arrange-canvas; UI redesign 3.0 and 10.7): the
// media's name (media.name, m5b-engine-project-media) without the audio file
// extension an import leaves on it (3.0, decided 2026-12-27: Cubase's event
// shows the file's name without the extension), and the media id when the
// media has none or its entity is missing. One function, which the event
// display draws in the clip's title strip and m5-ui-port-toolbar's info line
// reuses.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { clipTitle, mutedTitle, withoutAudioExtension } from '../../src/renderer/timeline/clip-title';
import { clip, media, snapshotOf, track } from './support/timeline';

test('the title is the media name, else the media id', () => {
  const named = { ...media('med_vox', '48000'), name: 'Chorus A · take 3' };
  const unnamed = media('med_kick', '48000');
  const clips = [clip('clp_1', 'trk_a', 'med_vox', '0', '0', '100'), clip('clp_2', 'trk_a', 'med_kick', '0', '0', '100'), clip('clp_3', 'trk_a', 'med_gone', '0', '0', '100')];
  const snapshot = snapshotOf(['trk_a'], [track('trk_a')], [named, unnamed], clips);
  assert.equal(clipTitle(snapshot, clips[0]!), 'Chorus A · take 3');
  assert.equal(clipTitle(snapshot, clips[1]!), 'med_kick', 'no name: the id');
  assert.equal(clipTitle(snapshot, clips[2]!), 'med_gone', 'no media entity: the id');
  // An empty name is no name.
  const empty = snapshotOf(['trk_a'], [track('trk_a')], [{ ...unnamed, name: '' }], [clips[1]!]);
  assert.equal(clipTitle(empty, clips[1]!), 'med_kick');
  // A rename shows in the next snapshot.
  const renamed = snapshotOf(['trk_a'], [track('trk_a')], [{ ...named, name: 'Hook' }, unnamed], clips);
  assert.equal(clipTitle(renamed, clips[0]!), 'Hook');
});

test('an imported file\'s title drops its audio extension', () => {
  const named = (name: string) => {
    const clips = [clip('clp_1', 'trk_a', 'med_kick', '0', '0', '100')];
    return clipTitle(snapshotOf(['trk_a'], [track('trk_a')], [{ ...media('med_kick', '48000'), name }], clips), clips[0]!);
  };
  assert.equal(named('kick.wav'), 'kick');
  assert.equal(named('voxLead.wav'), 'voxLead');
  assert.equal(named('Pad.FLAC'), 'Pad', 'whatever the case');
  assert.equal(named('Snare top.aiff'), 'Snare top');
  // Only the last extension goes, and only an audio file's.
  assert.equal(named('kick.take2.wav'), 'kick.take2');
  assert.equal(named('Hook v1.2'), 'Hook v1.2');
  assert.equal(named('Mr. Brightside'), 'Mr. Brightside');
  assert.equal(named('notes.txt'), 'notes.txt');
  assert.equal(named('Riser'), 'Riser');
  // A name that is nothing but the extension stays whole.
  assert.equal(named('.wav'), '.wav');
  assert.equal(named('wav'), 'wav');

  for (const ext of ['wav', 'wave', 'bwf', 'w64', 'rf64', 'flac', 'aif', 'aiff', 'aifc', 'caf', 'mp3', 'm4a', 'aac', 'ogg', 'opus']) {
    assert.equal(withoutAudioExtension(`a.${ext}`), 'a', ext);
  }
});

// m5c-ui-clips-automation (UI redesign 11.1, "The drag tooltip and a muted
// clip"): a muted clip's title reads "<title> · Muted" in the track's own row.
test('a muted clip\'s title says so, in every locale; an unmuted one keeps its title', () => {
  assert.equal(mutedTitle('Riser', true, translator('en')), 'Riser · Muted');
  assert.equal(mutedTitle('Riser', true, translator('zh-Hant')), 'Riser · 已靜音');
  assert.equal(mutedTitle('Riser', true, translator('zh-Hans')), 'Riser · 已静音');
  assert.equal(mutedTitle('Riser', false, translator('en')), 'Riser');
});

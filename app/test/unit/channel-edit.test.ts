// The e button of a track strip and of the Inspector (m5b-ui-editor-channel;
// UI redesign 3.4, 10.11): Cubase's Edit Channel Settings, which in SIANN is
// the Channel zone. e on a strip selects that track and shows the Channel
// zone on it; it is lit while the zone shows that track, and pressed again
// hides the zone. The Inspector's e does the same for the selected track.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { channelLit, channelSubject, editChannel, editMaster, masterLit } from '../../src/renderer/mixer/channel-edit';

test('e on another track\'s strip selects it and shows the zone', () => {
  assert.deepEqual(editChannel({ trackId: 'trk_2', selectedTrackId: 'trk_1', channelVisible: true }), { select: 'trk_2', zone: 'show', subject: 'track' });
  assert.deepEqual(editChannel({ trackId: 'trk_2', selectedTrackId: null, channelVisible: false }), { select: 'trk_2', zone: 'show', subject: 'track' });
});

test('e on the shown track hides the zone and keeps the selection', () => {
  assert.deepEqual(editChannel({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: true }), { select: null, zone: 'hide', subject: 'track' });
});

test('e on the selected track with the zone hidden selects it alone and shows the zone', () => {
  assert.deepEqual(editChannel({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: false }), { select: 'trk_1', zone: 'show', subject: 'track' });
});

test('lit: the zone is shown and its track is this one', () => {
  assert.equal(channelLit({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: true }), true);
  assert.equal(channelLit({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: false }), false);
  assert.equal(channelLit({ trackId: 'trk_2', selectedTrackId: 'trk_1', channelVisible: true }), false);
  assert.equal(channelLit({ trackId: 'trk_2', selectedTrackId: null, channelVisible: true }), false);
});

test('the Inspector\'s e with no track selected does nothing', () => {
  assert.equal(editChannel({ trackId: null, selectedTrackId: null, channelVisible: true }), null);
  assert.equal(channelLit({ trackId: null, selectedTrackId: null, channelVisible: true }), false);
});

// m6c-ui-master-channel (UI redesign 3.4, "The Channel zone has a subject";
// 10.11, 28): the zone's subject is the primary selected track or the master.
// The master's e shows the master without changing the track selection, is
// lit while the zone shows it, and pressed lit hides the zone; a track's e
// then moves the zone to its track and leaves it shown.

test('the master\'s e with the zone hidden, or showing a track: the zone shows the master; the selection stays', () => {
  assert.deepEqual(editMaster({ subject: 'track', channelVisible: false }), { zone: 'show', subject: 'master' });
  assert.deepEqual(editMaster({ subject: 'track', channelVisible: true }), { zone: 'show', subject: 'master' });
  // A master subject with the zone hidden (pure: the app gives the subject back to the track on hiding): shown on the master.
  assert.deepEqual(editMaster({ subject: 'master', channelVisible: false }), { zone: 'show', subject: 'master' });
  assert.equal('select' in editMaster({ subject: 'track', channelVisible: true }), false, 'no track is selected');
});

test('the master\'s e pressed while lit hides the zone and gives the subject back to the selected track', () => {
  assert.deepEqual(editMaster({ subject: 'master', channelVisible: true }), { zone: 'hide', subject: 'track' });
});

test('the master\'s e is lit while the zone is shown on the master', () => {
  assert.equal(masterLit({ subject: 'master', channelVisible: true }), true);
  assert.equal(masterLit({ subject: 'master', channelVisible: false }), false);
  assert.equal(masterLit({ subject: 'track', channelVisible: true }), false);
});

test('a track\'s e while the zone shows the master: the zone moves to that track and stays shown', () => {
  // The selected track's own e would hide a zone showing it; showing the master, it shows the track.
  assert.deepEqual(editChannel({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: true, subject: 'master' }), { select: 'trk_1', zone: 'show', subject: 'track' });
  assert.deepEqual(editChannel({ trackId: 'trk_2', selectedTrackId: 'trk_1', channelVisible: true, subject: 'master' }), { select: 'trk_2', zone: 'show', subject: 'track' });
});

test('no track\'s e is lit while the zone shows the master', () => {
  assert.equal(channelLit({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: true, subject: 'master' }), false);
  assert.equal(channelLit({ trackId: 'trk_1', selectedTrackId: 'trk_1', channelVisible: true, subject: 'track' }), true);
});

test('hiding the zone any way gives the subject back to the selected track, so it reopens there', () => {
  // A key, the top bar's zone button, the zone's close control or a small window: the zone is hidden.
  assert.equal(channelSubject({ subject: 'master', channelVisible: false }), 'track');
  assert.equal(channelSubject({ subject: 'track', channelVisible: false }), 'track');
  // Shown, the subject stays.
  assert.equal(channelSubject({ subject: 'master', channelVisible: true }), 'master');
  assert.equal(channelSubject({ subject: 'track', channelVisible: true }), 'track');
});

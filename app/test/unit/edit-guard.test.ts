// The edit guard (m5b-ui-audition; UI redesign 4.5 C5): one predicate in the
// renderer. While a proposal is heard, structural edits are disabled until
// command.execute can target the branch: clip, marker and import commands,
// record, and track mute, solo, rename, pan, add and remove sent as track.*
// commands. The locators, the tempo, undo and redo, and fader gestures (which
// the engine commits onto the side heard) stay enabled. The reason is one
// catalog key, in every locale.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { en } from '../../src/renderer/i18n/en';
import { zhHans } from '../../src/renderer/i18n/zh-Hans';
import { zhHant } from '../../src/renderer/i18n/zh-Hant';
import { GUARD_REASON, isStructural, structuralBlocked } from '../../src/renderer/model/edit-guard';

test('structural edits are blocked only while a branch is heard', () => {
  assert.equal(structuralBlocked('p1'), true);
  assert.equal(structuralBlocked('main'), false);
  assert.equal(structuralBlocked(null), false, 'an unknown side (no engine, no auditioner) blocks nothing');
});

// m5c-ui-plans: a plan preview (audition.preview) is heard as "preview";
// command.execute would commit onto the project while the sound is the plan's,
// so structural edits are blocked while it is heard, with words that say how
// to end it.
test('structural edits are blocked while a plan preview is heard, and the reason says to stop listening', () => {
  assert.equal(structuralBlocked('preview'), true);
  assert.equal(en[GUARD_REASON], 'Not while listening to a plan: stop listening to edit');
  for (const catalog of [en, zhHant, zhHans]) assert.doesNotMatch(catalog[GUARD_REASON], /proposal|提案/i);
});

test('the table of structural ops', () => {
  const structural = [
    'clip.place',
    'clip.move',
    'clip.trim',
    'clip.remove',
    'clip.set_gain',
    'clip.set_fade',
    // m6a-ui-tools: the Mute tool and Shift+M / Shift+U / Alt+M commit onto main.
    'clip.set_mute',
    // m6b-clip-lane: a take lane commits onto main.
    'clip.set_lane',
    'track.add',
    'track.remove',
    'track.rename',
    'track.set_mute',
    'track.set_solo',
    'track.set_pan',
    // m5b-ui-notepad (UI redesign 4.5 C5; 10.11, 24): a track's notes commit onto main, as track.rename does.
    'track.set_notes',
    'marker.add',
    'marker.move',
    'marker.remove',
    'media.import',
    // m5b-ui-media: a media's rename and removal commit onto main, as track.rename does.
    'media.rename',
    'media.remove',
    'transport.record',
    // m5b-ui-recording (10.11, 22): the input and the monitor commit onto main, as track.set_mute does.
    'track.set_input',
    'track.set_monitor',
    // m5b-ui-inserts-master: an insert, its removal and its bypass commit onto main.
    'plugin.instantiate',
    'plugin.insert',
    'plugin.remove',
    'plugin.set_bypass',
    // m5b-ui-sends-buses (4.5 C5; 10.11, 25): every bus and send command and the output commit onto main.
    'bus.add',
    'bus.remove',
    'bus.rename',
    'bus.set_gain',
    'bus.set_pan',
    'bus.set_mute',
    'bus.set_solo',
    'bus.set_output',
    'send.add',
    'send.remove',
    'send.set_level',
    'send.set_pre',
    'send.set_enabled',
    'track.set_output',
    // m6a-ui-automation (4.5 C5): R and an edited lane commit onto main; arming W commits nothing.
    // m5c-ui-export: the project's name is the document's.
    'session.rename',
    'automation.add_lane',
    'automation.set_points',
    'automation.set_read',
    'automation.remove_lane',
    // m6b-midi-model: a MIDI clip and a track's MIDI input commit onto main, as clip.* and track.set_input do.
    'midi_clip.place',
    'midi_clip.move',
    'midi_clip.remove',
    'midi_clip.set_events',
    'midi_clip.set_mute',
    'track.set_midi_input',
    // m6c-groups-vca: every VCA and group command commits onto main, as bus.* does.
    'vca.add',
    'vca.remove',
    'vca.rename',
    'vca.set_gain',
    'vca.set_mute',
    'group.add',
    'group.remove',
    'group.rename',
    'group.set_members',
    'group.set_vca',
    'group.adjust_gain',
    'group.set_mute',
    'group.set_solo',
    // m6c-ui-master-channel: the master's M commits onto main, as a bus's M does.
    'master.set_mute',
  ];
  // A plugin's editor window, the registry and an approval change no session.
  for (const op of ['plugin.open_editor', 'plugin.close_editor', 'plugin.registry', 'plugin.approve', 'master.set_gain']) assert.equal(isStructural(op), false, op);
  for (const op of structural) assert.equal(isStructural(op), true, op);
  const free = ['session.set_locators', 'session.set_tempo', 'tempo.set', 'session.undo', 'session.redo', 'gesture.begin', 'gesture.update', 'gesture.end', 'gesture.cancel', 'transport.locate', 'transport.play', 'audition.hear', 'proposal.merge', 'record.arm', 'automation.arm'];
  for (const op of free) assert.equal(isStructural(op), false, op);
});

test('the reason is one catalog key with a text in every locale', () => {
  assert.equal(GUARD_REASON, 'guard.structural');
  for (const catalog of [en, zhHant, zhHans] as const) {
    const text = (catalog as Record<string, unknown>)[GUARD_REASON];
    assert.equal(typeof text, 'string');
    assert.ok((text as string).length > 0);
  }
  assert.notEqual(zhHant[GUARD_REASON], en[GUARD_REASON]);
});

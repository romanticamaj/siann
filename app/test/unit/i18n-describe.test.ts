// Catalog-built wording per locale (m5-ui-i18n, m5-ui-plan-panel; UI redesign
// spec 6.2 and P1-5): plan step descriptions for every op of the engine's
// command set, engine error codes, toast messages, plurals and relative times.
// Steps name tracks by their names, clips by their track and position (in the
// position display's primary format, Bars+Beats by default, from the frame
// string, the root's tempo map and sample rate), plugins by their names,
// and never by an id; a track or clip made by an earlier step of the same plan
// is named from that step. dB and pan go through format.ts and are
// byte-identical across locales; text an agent wrote is passed through.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatMilliDb, formatPan } from '../../src/renderer/format';
import { errorText, KNOWN_ERROR_CODES, pushRefusal, refusalLine, refusalMessage } from '../../src/renderer/i18n/errors';
import { LOCALES, type Locale } from '../../src/renderer/i18n/locale';
import { planArrivedMessage } from '../../src/renderer/i18n/messages';
import { plural, relativeTime, translator } from '../../src/renderer/i18n/t';
import { describePlan, describeStep, type StepNames } from '../../src/renderer/plans/describe';
import { isolateName as n } from '../../src/renderer/plans/isolate';

const NAMES: StepNames = {
  track: (id) => ({ trk_a: 'Lead', trk_v: 'Vox BG 主唱', trk_k: 'Keys' } as Record<string, string>)[id],
  clip: (id) => ({ clp_1: { trackId: 'trk_k', position: '72000' } } as Record<string, { trackId: string; position: string }>)[id],
  slot: (id) => ({ slt_1: { trackId: 'trk_k', name: 'Pro-Q 3' } } as Record<string, { trackId: string; name: string }>)[id],
  // m5b-ui-markers: a position marker 3 named Chorus and an unnamed cycle marker 1.
  marker: (id) => ({ mk_3: { number: 3, name: 'Chorus', cycle: false }, mk_c: { number: 1, name: '', cycle: true } } as Record<string, { number: number; name: string; cycle: boolean }>)[id],
  sampleRate: 48000,
  // m5b-ui-sends-buses: a bus by its name, a send by its track and bus.
  bus: (id) => ({ bus_v: 'Verb', bus_d: 'Delay 雙' } as Record<string, string>)[id],
  send: (id) => ({ snd_1: { trackId: 'trk_k', busId: 'bus_v' } } as Record<string, { trackId: string; busId: string }>)[id],
};

const STEPS = {
  add: { op: 'track.add', trackId: 'trk_b', name: 'Bass', channels: 2 },
  remove: { op: 'track.remove', trackId: 'trk_a' },
  removeUnknown: { op: 'track.remove', trackId: 'trk_x' },
  rename: { op: 'track.rename', trackId: 'trk_a', name: 'FX Riser' },
  gain: { op: 'track.set_gain', trackId: 'trk_v', gainMilliDb: -6000 },
  gainUnknown: { op: 'track.set_gain', trackId: 'trk_x', gainMilliDb: -600 },
  pan: { op: 'track.set_pan', trackId: 'trk_a', pan: -2500 },
  panCentre: { op: 'track.set_pan', trackId: 'trk_a', pan: 0 },
  panRight: { op: 'track.set_pan', trackId: 'trk_a', pan: 4000 },
  mute: { op: 'track.set_mute', trackId: 'trk_a', mute: true },
  unmute: { op: 'track.set_mute', trackId: 'trk_a', mute: false },
  solo: { op: 'track.set_solo', trackId: 'trk_a', solo: true },
  unsolo: { op: 'track.set_solo', trackId: 'trk_a', solo: false },
  inputMono: { op: 'track.set_input', trackId: 'trk_a', input: { port: 3, channels: 1 } },
  inputStereo: { op: 'track.set_input', trackId: 'trk_a', input: { port: 2, channels: 2 } },
  inputClear: { op: 'track.set_input', trackId: 'trk_a', input: null },
  monitorOff: { op: 'track.set_monitor', trackId: 'trk_a', monitor: 'off' },
  monitorAuto: { op: 'track.set_monitor', trackId: 'trk_a', monitor: 'auto' },
  monitorInput: { op: 'track.set_monitor', trackId: 'trk_a', monitor: 'input' },
  notes: { op: 'track.set_notes', trackId: 'trk_v', notes: 'Double the chorus 1234\nkeep trk_a breaths' },
  notesClear: { op: 'track.set_notes', trackId: 'trk_v', notes: '' },
  explode: { op: 'track.explode', trackId: 'trk_k' },
  place: {
    op: 'clip.place',
    clipId: 'clp_new',
    trackId: 'trk_k',
    mediaId: 'med_1',
    position: { domain: 'audio', value: '96000' },
    sourceStart: '0',
    length: '48000',
  },
  move: { op: 'clip.move', clipId: 'clp_1', position: { domain: 'audio', value: '12000' } },
  moveTrack: { op: 'clip.move', clipId: 'clp_1', trackId: 'trk_a', position: { domain: 'audio', value: '24000' } },
  trim: { op: 'clip.trim', clipId: 'clp_1', sourceStart: '0', length: '120000' },
  clipRemove: { op: 'clip.remove', clipId: 'clp_1' },
  clipRemoveUnknown: { op: 'clip.remove', clipId: 'clp_9' },
  clipGain: { op: 'clip.set_gain', clipId: 'clp_1', gainMilliDb: -3000 },
  // m5b-ui-fades: lengths in ms at the root's rate (48 kHz: 480 frames are 10 ms).
  fadeIn: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '480', curve: 'linear' } },
  fadeOut: { op: 'clip.set_fade', clipId: 'clp_1', fadeOut: { length: '8640', curve: 'equal_power' } },
  fades: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '576', curve: 'linear' }, fadeOut: { length: '8640', curve: 'linear' } },
  fadeInRemove: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '0', curve: 'linear' } },
  fadeOutRemove: { op: 'clip.set_fade', clipId: 'clp_1', fadeOut: { length: '0', curve: 'equal_power' } },
  fadesRemove: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '0', curve: 'linear' }, fadeOut: { length: '0', curve: 'linear' } },
  fadeInRemoveOut: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '480', curve: 'linear' }, fadeOut: { length: '0', curve: 'linear' } },
  fadeOutRemoveIn: { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '0', curve: 'linear' }, fadeOut: { length: '960', curve: 'linear' } },
  mediaAdd: { op: 'media.add', mediaId: 'med_2', contentHash: 'sha256:' + 'a'.repeat(64), format: 'wav', channels: 2, sampleRate: 48000, frames: '480000' },
  mediaRemove: { op: 'media.remove', mediaId: 'med_1' },
  mediaRename: { op: 'media.rename', mediaId: 'med_1', name: 'Kick Loop.wav' },
  mediaUnname: { op: 'media.rename', mediaId: 'med_1', name: null },
  insert: {
    op: 'plugin.insert',
    trackId: 'trk_k',
    index: 0,
    slotId: 'slt_new',
    descriptor: { format: 'clap', uid: 'com.example.eq', name: 'Fine EQ' },
    stateBlob: null,
  },
  pluginRemove: { op: 'plugin.remove', slotId: 'slt_1' },
  bypass: { op: 'plugin.set_bypass', slotId: 'slt_1', bypass: true },
  unbypass: { op: 'plugin.set_bypass', slotId: 'slt_1', bypass: false },
  sessionRename: { op: 'session.rename', name: 'Night Drive' },
  tempo: { op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: 128000 }] },
  tempoMap: { op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: 120000 }, { ticks: '7680', milliBpm: 96500 }] },
  // m5b-ui-sends-buses: the fourteen bus, send and routing commands (protocol-engine-v0, "Buses and sends").
  busAdd: { op: 'bus.add', busId: 'bus_n', name: 'Hall' },
  busRemove: { op: 'bus.remove', busId: 'bus_v' },
  busRemoveUnknown: { op: 'bus.remove', busId: 'bus_x' },
  busRename: { op: 'bus.rename', busId: 'bus_v', name: 'Plate' },
  busGain: { op: 'bus.set_gain', busId: 'bus_v', gainMilliDb: -6000 },
  busPan: { op: 'bus.set_pan', busId: 'bus_v', pan: -2500 },
  busMute: { op: 'bus.set_mute', busId: 'bus_v', mute: true },
  busUnmute: { op: 'bus.set_mute', busId: 'bus_v', mute: false },
  busSolo: { op: 'bus.set_solo', busId: 'bus_v', solo: true },
  busUnsolo: { op: 'bus.set_solo', busId: 'bus_v', solo: false },
  busOutput: { op: 'bus.set_output', busId: 'bus_v', output: { busId: 'bus_d' } },
  busOutputMaster: { op: 'bus.set_output', busId: 'bus_v', output: null },
  sendAdd: { op: 'send.add', sendId: 'snd_n', trackId: 'trk_a', busId: 'bus_v', levelMilliDb: 0, pre: false },
  sendRemove: { op: 'send.remove', sendId: 'snd_1' },
  sendRemoveUnknown: { op: 'send.remove', sendId: 'snd_x' },
  sendLevel: { op: 'send.set_level', sendId: 'snd_1', levelMilliDb: -12000 },
  sendPre: { op: 'send.set_pre', sendId: 'snd_1', pre: true },
  sendPost: { op: 'send.set_pre', sendId: 'snd_1', pre: false },
  sendOn: { op: 'send.set_enabled', sendId: 'snd_1', enabled: true },
  sendOff: { op: 'send.set_enabled', sendId: 'snd_1', enabled: false },
  trackOutput: { op: 'track.set_output', trackId: 'trk_a', output: { busId: 'bus_v' } },
  trackOutputMaster: { op: 'track.set_output', trackId: 'trk_a', output: null },
  // m5b-ui-markers: positions in the primary format (384000 frames are bar 5 at 120 BPM).
  markerAdd: { op: 'marker.add', markerId: 'mk_new', position: '384000', name: 'Verse' },
  markerAddUnnamed: { op: 'marker.add', markerId: 'mk_new', position: '384000' },
  cycleAdd: { op: 'marker.add', markerId: 'mk_new', position: '384000', length: '384000', name: 'Loop' },
  cycleAddUnnamed: { op: 'marker.add', markerId: 'mk_new', position: '384000', length: '384000' },
  markerMove: { op: 'marker.move', markerId: 'mk_3', position: '768000' },
  cycleResize: { op: 'marker.move', markerId: 'mk_c', position: '96000', length: '96000' },
  markerRename: { op: 'marker.rename', markerId: 'mk_3', name: 'Outro' },
  markerRemove: { op: 'marker.remove', markerId: 'mk_3' },
  markerRemoveUnknown: { op: 'marker.remove', markerId: 'mk_x' },
  // m6c-ui-master-channel: the master's mute and a slot on the master.
  masterMute: { op: 'master.set_mute', muted: true },
  masterUnmute: { op: 'master.set_mute', muted: false },
  masterInsert: { op: 'plugin.insert', master: true, index: 0, slotId: 'slt_m', descriptor: { format: 'clap', uid: 'org.test.lim', name: 'Limiter' }, stateBlob: null },
  unknown: { op: 'track.set_colour', trackId: 'trk_a', colour: '#ff0000' },
} as const satisfies Record<string, Record<string, unknown>>;

type StepName = keyof typeof STEPS;

const describe = (locale: Locale, step: StepName) => describeStep(STEPS[step], translator(locale), NAMES);

test('English wording for every op the engine accepts, and a generic line for an unknown one', () => {
  const expected: Record<StepName, string> = {
    add: `Add track ${n('Bass')}`,
    remove: `Remove ${n('Lead')}`,
    removeUnknown: 'Remove a track',
    rename: `Rename ${n('Lead')} to ${n('FX Riser')}`,
    gain: `Set ${n('Vox BG 主唱')} volume to ${formatMilliDb(-6000)}`,
    gainUnknown: `Set a track volume to ${formatMilliDb(-600)}`,
    pan: `Pan ${n('Lead')} to L25`,
    panCentre: `Pan ${n('Lead')} to C`,
    panRight: `Pan ${n('Lead')} to R40`,
    mute: `Mute ${n('Lead')}`,
    unmute: `Unmute ${n('Lead')}`,
    solo: `Solo ${n('Lead')}`,
    unsolo: `Unsolo ${n('Lead')}`,
    inputMono: `Record ${n('Lead')} from input 4`,
    inputStereo: `Record ${n('Lead')} from inputs 3-4`,
    inputClear: `Clear the input of ${n('Lead')}`,
    monitorOff: `Turn monitoring off on ${n('Lead')}`,
    monitorAuto: `Set ${n('Lead')} to auto monitoring`,
    monitorInput: `Monitor the input of ${n('Lead')}`,
    notes: `Edit the notes of ${n('Vox BG 主唱')}`,
    notesClear: `Clear the notes of ${n('Vox BG 主唱')}`,
    explode: `Split ${n('Keys')} into one track per channel`,
    place: `Place a clip on ${n('Keys')} at 2.1.000`,
    move: `Move a clip on ${n('Keys')} to 1.1.960`,
    moveTrack: `Move a clip on ${n('Keys')} to ${n('Lead')} at 1.2.000`,
    trim: `Trim a clip on ${n('Keys')} to 2.5 s`,
    clipRemove: `Remove a clip on ${n('Keys')} at 1.4.000`,
    clipRemoveUnknown: 'Remove a clip',
    clipGain: `Set the volume of a clip on ${n('Keys')} to ${formatMilliDb(-3000)}`,
    fadeIn: `Set the fade in of a clip on ${n('Keys')} to 10 ms`,
    fadeOut: `Set the fade out of a clip on ${n('Keys')} to 180 ms`,
    fades: `Set the fades of a clip on ${n('Keys')} to 12 ms in and 180 ms out`,
    fadeInRemove: `Remove the fade in of a clip on ${n('Keys')}`,
    fadeOutRemove: `Remove the fade out of a clip on ${n('Keys')}`,
    fadesRemove: `Remove the fades of a clip on ${n('Keys')}`,
    fadeInRemoveOut: `Set the fade in of a clip on ${n('Keys')} to 10 ms and remove its fade out`,
    fadeOutRemoveIn: `Remove the fade in of a clip on ${n('Keys')} and set its fade out to 20 ms`,
    mediaAdd: 'Add an audio file to the pool',
    mediaRemove: 'Remove an audio file from the pool',
    mediaRename: `Rename an audio file in the pool to ${n('Kick Loop.wav')}`,
    mediaUnname: 'Clear the name of an audio file in the pool',
    insert: `Insert ${n('Fine EQ')} on ${n('Keys')}`,
    pluginRemove: `Remove ${n('Pro-Q 3')} on ${n('Keys')}`,
    bypass: `Bypass ${n('Pro-Q 3')} on ${n('Keys')}`,
    unbypass: `Turn ${n('Pro-Q 3')} on ${n('Keys')} back on`,
    sessionRename: `Rename the session to ${n('Night Drive')}`,
    tempo: 'Set the tempo to 128 BPM',
    tempoMap: 'Set a tempo map with 2 changes',
    busAdd: `Add bus ${n('Hall')}`,
    busRemove: `Remove bus ${n('Verb')}`,
    busRemoveUnknown: 'Remove a bus',
    busRename: `Rename bus ${n('Verb')} to ${n('Plate')}`,
    busGain: `Set bus ${n('Verb')} volume to ${formatMilliDb(-6000)}`,
    busPan: `Pan bus ${n('Verb')} to L25`,
    busMute: `Mute bus ${n('Verb')}`,
    busUnmute: `Unmute bus ${n('Verb')}`,
    busSolo: `Solo bus ${n('Verb')}`,
    busUnsolo: `Unsolo bus ${n('Verb')}`,
    busOutput: `Route bus ${n('Verb')} to ${n('Delay 雙')}`,
    busOutputMaster: `Route bus ${n('Verb')} to the master`,
    sendAdd: `Send ${n('Lead')} to ${n('Verb')}`,
    sendRemove: `Remove the send from ${n('Keys')} to ${n('Verb')}`,
    sendRemoveUnknown: 'Remove a send',
    sendLevel: `Set the send from ${n('Keys')} to ${n('Verb')} to ${formatMilliDb(-12000)}`,
    sendPre: `Make the send from ${n('Keys')} to ${n('Verb')} pre-fader`,
    sendPost: `Make the send from ${n('Keys')} to ${n('Verb')} post-fader`,
    sendOn: `Turn on the send from ${n('Keys')} to ${n('Verb')}`,
    sendOff: `Turn off the send from ${n('Keys')} to ${n('Verb')}`,
    trackOutput: `Route ${n('Lead')} to ${n('Verb')}`,
    trackOutputMaster: `Route ${n('Lead')} to the master`,
    markerAdd: `Add marker ${n('Verse')} at 5.1.000`,
    markerAddUnnamed: 'Add a marker at 5.1.000',
    cycleAdd: `Add cycle marker ${n('Loop')} from 5.1.000 to 9.1.000`,
    cycleAddUnnamed: 'Add a cycle marker from 5.1.000 to 9.1.000',
    markerMove: `Move marker 3 ${n('Chorus')} to 9.1.000`,
    cycleResize: 'Set cycle marker 1 to 2.1.000 – 3.1.000',
    markerRename: `Rename marker 3 ${n('Chorus')} to ${n('Outro')}`,
    markerRemove: `Remove marker 3 ${n('Chorus')}`,
    markerRemoveUnknown: 'Remove a marker',
    masterMute: 'Mute the master',
    masterUnmute: 'Unmute the master',
    masterInsert: `Insert ${n('Limiter')} on the master`,
    unknown: 'Change (details below)',
  };
  for (const [step, text] of Object.entries(expected)) assert.equal(describe('en', step as StepName), text, step);
});

// m5b-ui-markers: a marker an earlier step adds or renames is named from it; positions are byte-identical.
test('a marker made or renamed by an earlier step is named from it; marker positions are the same in every locale', () => {
  const t = translator('en');
  const plan = [
    { op: 'marker.add', markerId: 'mk_new', position: '0', name: 'Bridge' },
    { op: 'marker.move', markerId: 'mk_new', position: '96000' },
    { op: 'marker.rename', markerId: 'mk_3', name: 'Outro' },
    { op: 'marker.remove', markerId: 'mk_3' },
    { op: 'marker.add', markerId: 'mk_num', position: '0', number: 5 },
    { op: 'marker.remove', markerId: 'mk_num' },
  ];
  assert.deepEqual(describePlan(plan, t, NAMES), [
    `Add marker ${n('Bridge')} at 1.1.000`,
    `Move marker ${n('Bridge')} to 2.1.000`,
    `Rename marker 3 ${n('Chorus')} to ${n('Outro')}`,
    // A rename in the plan does not hide the name the user sees now.
    `Remove marker 3 ${n('Chorus')}`,
    'Add a marker at 1.1.000',
    'Remove marker 5',
  ]);
  for (const locale of LOCALES) {
    assert.ok(describe(locale, 'markerAdd').includes('5.1.000') && describe(locale, 'markerAdd').includes(n('Verse')), locale);
    assert.ok(describe(locale, 'cycleAdd').includes('9.1.000'), locale);
  }
});

test('a track, clip or plugin made by an earlier step of the plan is named from that step', () => {
  const t = translator('en');
  const plan = [
    { op: 'track.add', trackId: 'trk_pad', name: 'Pad', channels: 2 },
    { op: 'track.set_gain', trackId: 'trk_pad', gainMilliDb: -9000 },
    { op: 'clip.place', clipId: 'clp_p', trackId: 'trk_pad', mediaId: 'med_1', position: { domain: 'audio', value: '0' }, sourceStart: '0', length: '48000' },
    { op: 'clip.move', clipId: 'clp_p', position: { domain: 'audio', value: '48000' } },
    { op: 'plugin.insert', trackId: 'trk_pad', index: 0, slotId: 'slt_p', descriptor: { format: 'clap', uid: 'u', name: 'Verb' }, stateBlob: null },
    { op: 'plugin.set_bypass', slotId: 'slt_p', bypass: true },
  ];
  assert.deepEqual(describePlan(plan, t, NAMES), [
    `Add track ${n('Pad')}`,
    `Set ${n('Pad')} volume to ${formatMilliDb(-9000)}`,
    `Place a clip on ${n('Pad')} at 1.1.000`,
    `Move a clip on ${n('Pad')} to 1.3.000`,
    `Insert ${n('Verb')} on ${n('Pad')}`,
    `Bypass ${n('Verb')} on ${n('Pad')}`,
  ]);
  // Without a sample rate a position is not invented.
  const noRate: StepNames = { ...NAMES, sampleRate: undefined };
  assert.equal(describeStep(STEPS.move, t, noRate), `Move a clip on ${n('Keys')} to a new position`);
});

// UI redesign spec 7, P1-5: positions in plan wording follow the position
// display's primary format (m5-ui-transport): Bars+Beats through root.tempo,
// or Seconds as the display shows them. Lengths stay in seconds.
test('positions follow the primary display format and the tempo map', () => {
  const t = translator('en');
  const seconds: StepNames = { ...NAMES, timeFormat: 'seconds' };
  assert.equal(describeStep(STEPS.place, t, seconds), `Place a clip on ${n('Keys')} at 00:00:02.000`);
  assert.equal(describeStep(STEPS.move, t, seconds), `Move a clip on ${n('Keys')} to 00:00:00.250`);
  assert.equal(describeStep(STEPS.clipRemove, t, seconds), `Remove a clip on ${n('Keys')} at 00:00:01.500`);
  assert.equal(describeStep(STEPS.trim, t, seconds), `Trim a clip on ${n('Keys')} to 2.5 s`);
  // At 60 BPM a quarter is a second: 2 s is beat 3 of bar 1.
  const slow: StepNames = { ...NAMES, tempo: [{ ticks: '0', milliBpm: 60_000 }] };
  assert.equal(describeStep(STEPS.place, t, slow), `Place a clip on ${n('Keys')} at 1.3.000`);
  assert.equal(describeStep(STEPS.place, t, { ...slow, timeFormat: 'bars' }), `Place a clip on ${n('Keys')} at 1.3.000`);
});

test('no step description shows an entity id, a raw pan value or a milli-dB integer', () => {
  const ids = ['trk_a', 'trk_b', 'trk_v', 'trk_k', 'trk_x', 'trk_pad', 'clp_1', 'clp_9', 'clp_new', 'med_1', 'med_2', 'slt_1', 'slt_new', 'com.example.eq', 'bus_v', 'bus_d', 'bus_n', 'bus_x', 'snd_1', 'snd_n', 'snd_x', 'mk_new', 'mk_3', 'mk_c', 'mk_x'];
  for (const locale of LOCALES) {
    for (const step of Object.keys(STEPS) as StepName[]) {
      const text = describe(locale, step);
      for (const id of ids) assert.ok(!text.includes(id), `${locale} ${step}: ${text} shows ${id}`);
      // No integer of four or more digits (milli-dB, pan units, frames, milliBpm).
      assert.ok(!/\d{4,}/.test(text), `${locale} ${step}: ${text}`);
      assert.ok(!text.includes('{'), `${locale} ${step}: ${text} (raw JSON or a placeholder)`);
    }
  }
});

test('Chinese step descriptions use the glossary terms', () => {
  const terms: Record<'zh-Hant' | 'zh-Hans', Partial<Record<StepName, string>>> = {
    'zh-Hant': { add: '音軌', removeUnknown: '音軌', gain: '音量', pan: '聲相', mute: '靜音', unmute: '靜音', solo: '獨奏', unsolo: '獨奏', move: '片段', clipRemove: '片段', insert: '外掛', tempo: '速度', inputMono: '輸入', inputClear: '輸入', monitorOff: '監聽', monitorAuto: '監聽', monitorInput: '監聽', notes: '記事本', notesClear: '記事本', fadeIn: '淡入', fadeOut: '淡出', fades: '淡出', fadeInRemove: '淡入', fadesRemove: '淡入', fadeOutRemoveIn: '淡出', busAdd: '匯流排', busRemoveUnknown: '匯流排', busGain: '音量', busPan: '聲相', sendAdd: '傳送', sendLevel: '傳送', sendRemoveUnknown: '傳送', busOutputMaster: '主輸出', trackOutputMaster: '主輸出', markerAdd: '標記', cycleAdd: '循環標記', markerMove: '標記', cycleResize: '循環標記', markerRename: '標記', markerRemoveUnknown: '標記', masterMute: '主輸出', masterUnmute: '靜音', masterInsert: '主輸出' },
    'zh-Hans': { add: '音轨', removeUnknown: '音轨', gain: '音量', pan: '声像', mute: '静音', unmute: '静音', solo: '独奏', unsolo: '独奏', move: '片段', clipRemove: '片段', insert: '插件', tempo: '速度', inputMono: '输入', inputClear: '输入', monitorOff: '监听', monitorAuto: '监听', monitorInput: '监听', notes: '记事本', notesClear: '记事本', fadeIn: '淡入', fadeOut: '淡出', fades: '淡出', fadeInRemove: '淡入', fadesRemove: '淡入', fadeOutRemoveIn: '淡出', busAdd: '总线', busRemoveUnknown: '总线', busGain: '音量', busPan: '声像', sendAdd: '发送', sendLevel: '发送', sendRemoveUnknown: '发送', busOutputMaster: '主输出', trackOutputMaster: '主输出', markerAdd: '标记', cycleAdd: '循环标记', markerMove: '标记', cycleResize: '循环标记', markerRename: '标记', markerRemoveUnknown: '标记', masterMute: '主输出', masterUnmute: '静音', masterInsert: '主输出' },
  };
  for (const [locale, table] of Object.entries(terms) as Array<['zh-Hant' | 'zh-Hans', Record<string, string>]>) {
    for (const [step, term] of Object.entries(table)) {
      const text = describe(locale, step as StepName);
      assert.ok(text.includes(term), `${locale} ${step}: ${text} lacks ${term}`);
      assert.notEqual(text, describe('en', step as StepName), `${locale} ${step}`);
    }
    for (const step of Object.keys(STEPS) as StepName[]) {
      const text = describe(locale, step);
      assert.ok(/\p{Script=Han}/u.test(text), `${locale} ${step}: ${text}`);
    }
  }
});

test('dB, pan values, positions and agent-written names are byte-identical across locales', () => {
  for (const locale of LOCALES) {
    assert.ok(describe(locale, 'gain').includes(formatMilliDb(-6000)), locale);
    assert.ok(describe(locale, 'gain').includes('Vox BG 主唱'), locale);
    assert.ok(describe(locale, 'pan').includes(formatPan(-2500)), locale);
    assert.ok(describe(locale, 'panRight').includes('R40'), locale);
    assert.ok(describe(locale, 'move').includes('1.1.960'), locale);
    assert.ok(describe(locale, 'rename').includes('FX Riser'), locale);
    assert.ok(describe(locale, 'add').includes('Bass'), locale);
    assert.ok(describe(locale, 'insert').includes('Fine EQ'), locale);
    assert.ok(describe(locale, 'mediaRename').includes('Kick Loop.wav'), locale);
    assert.ok(describe(locale, 'notes').includes('Vox BG 主唱'), locale);
    // m5b-ui-fades: the fade lengths read "<n> ms" in every locale.
    assert.ok(describe(locale, 'fadeIn').includes('10 ms'), locale);
    assert.ok(describe(locale, 'fades').includes('12 ms') && describe(locale, 'fades').includes('180 ms'), locale);
  }
});

// m5b-ui-fades (10.11, 23): a clip.set_fade step names its clip and its
// lengths; a malformed one (no side, a bad length) is the generic line, and
// without the root's rate the lengths are not guessed.
test('a fade step names the clip and its lengths in ms; a malformed one is the generic line', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const generic = describe(locale, 'unknown');
    assert.equal(describeStep({ op: 'clip.set_fade', clipId: 'clp_1' }, t, NAMES), generic, `${locale}: no side`);
    assert.equal(describeStep({ op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '-1', curve: 'linear' } }, t, NAMES), generic, `${locale}: a bad length`);
    const fadeIn = describe(locale, 'fadeIn');
    assert.ok(fadeIn.includes(n('Keys')), `${locale}: ${fadeIn}`);
    assert.ok(!fadeIn.includes('clp_1') && !fadeIn.includes('480'), `${locale}: ${fadeIn}`);
    const noRate = describeStep(STEPS.fadeIn, t, { ...NAMES, sampleRate: undefined });
    assert.ok(!noRate.includes(' ms'), `${locale}: ${noRate}`);
    assert.notEqual(noRate, generic, locale);
  }
});

// m5b-engine-track-notes: a notes step names the track and never prints the
// notes themselves (free text an agent wrote, shown in the diff, not the sentence).
test('a set-notes and a clear-notes step name the track and never print the notes', () => {
  for (const locale of LOCALES) {
    const set = describe(locale, 'notes');
    const clear = describe(locale, 'notesClear');
    assert.notEqual(set, clear, locale);
    for (const text of [set, clear]) {
      assert.ok(text.includes(n('Vox BG 主唱')), `${locale}: ${text}`);
      assert.ok(!text.includes('chorus') && !text.includes('breaths') && !text.includes('\n'), `${locale}: ${text}`);
    }
    // A malformed step (notes not a string) falls back to the generic line.
    assert.equal(describeStep({ ...STEPS.notes, notes: 42 }, translator(locale), NAMES), describe(locale, 'unknown'), locale);
  }
});

// The codes the renderer meets (session-client, timeline, plan review) and the
// rest of docs/schemas/protocol-*.md.
const CODES = [
  'revision_mismatch',
  'plan_stale',
  'invalid_state',
  'already_exists',
  'session_mismatch',
  'disconnected',
  'audition_budget_exceeded',
  // A preview whose ticked step needs an unticked one (m5c-ui-plans; protocol-engine-v0.md).
  'audition_step_dependency',
  'not_found',
  'invalid_params',
  'internal_error',
  'not_supported',
  'nothing_to_undo',
  'nothing_to_redo',
  'session_locked',
  'media_missing',
  'device_open_failed',
  'device_lost',
  'no_device',
  'plugin_not_approved',
  'gesture_open',
  'queue_full',
  'lease_expired',
  'invalid_name',
  // The plugin codes an insert slot and the picker show (m5b-ui-inserts-master; protocol-plugins-v0.md).
  'plugin_not_registered',
  'plugin_not_found',
  'plugin_load_failed',
  'plugin_missing',
  'editor_failed',
  'no_plugin_host',
  // The "ask the agent" box's refusals (m5b-ui-composer).
  'agent_busy',
  'agent_not_connected',
  'invalid_request_text',
  // The Notepad's refusal (m5b-ui-notepad; protocol-engine-v0.md track.set_notes).
  'invalid_notes',
  // A bus routed into a loop (m5b-ui-sends-buses; protocol-engine-v0, "Buses and sends").
  'routing_cycle',
  // A typed tempo the tempo map refuses (m5b-ui-keymap; session.set_tempo).
  'invalid_tempo',
  // A lane's edit and an armed target (m6a-ui-automation; protocol-automation-v0.md).
  'invalid_lane_points',
  'lane_target_taken',
  'too_many_armed',
  'too_many_points',
  // The codes of "Recording" (m6b-ui-loop-record; protocol-engine-v0.md).
  'nothing_armed',
  'track_recording',
  'no_input',
  'take_not_found',
  'take_has_no_audio',
  'scope_denied',
];

test('engine error codes: catalog text in Chinese, the engine\'s own message in English', () => {
  assert.deepEqual([...KNOWN_ERROR_CODES].sort(), [...CODES].sort());
  const seen = new Map<string, string>();
  for (const code of CODES) {
    const engine = `engine says ${code}`;
    assert.equal(errorText(code, engine, 'en'), engine, code);
    assert.notEqual(errorText(code, '', 'en'), '', `${code}: English text when the engine sent none`);
    for (const locale of ['zh-Hant', 'zh-Hans'] as const) {
      const text = errorText(code, engine, locale);
      assert.notEqual(text, engine, `${locale} ${code}`);
      assert.ok(/\p{Script=Han}/u.test(text), `${locale} ${code}: ${text}`);
      assert.ok(!seen.has(`${locale}${text}`), `${locale} ${code} repeats ${seen.get(`${locale}${text}`)}`);
      seen.set(`${locale}${text}`, code);
    }
  }
  assert.notEqual(errorText('plan_stale', 'x', 'zh-Hant'), errorText('plan_stale', 'x', 'zh-Hans'));
});

test('an unknown error code shows the engine\'s English message in every locale', () => {
  for (const locale of LOCALES) assert.equal(errorText('brand_new_code', 'something went wrong', locale), 'something went wrong', locale);
});

// UI redesign 6.2: the refusal line keeps the protocol code in front in every
// locale; a refusal without a code is the message alone.
test('the refusal line is "<code>: <text>" in every locale', () => {
  const engine = 'Entities changed: track:trk_v';
  for (const locale of LOCALES) {
    assert.equal(refusalLine('plan_stale', engine, locale), `plan_stale: ${errorText('plan_stale', engine, locale)}`, locale);
    assert.equal(refusalLine('plan_stale', engine, locale, ' (trk_v)'), `plan_stale: ${errorText('plan_stale', engine, locale)} (trk_v)`, locale);
    assert.equal(refusalLine('brand_new_code', 'boom', locale), 'brand_new_code: boom', locale);
    assert.equal(refusalLine(null, 'socket closed', locale), 'socket closed', locale);
  }
  assert.equal(refusalLine('plan_stale', engine, 'en'), `plan_stale: ${engine}`);
  assert.equal(refusalLine('plan_stale', engine, 'zh-Hant'), `plan_stale: ${translator('zh-Hant')('error.plan_stale')}`);
});

test('toast messages per locale: a plan arrived (the reconnect message names no revision: i18n-wording.test.ts)', () => {
  assert.equal(planArrivedMessage('en', { steps: 1 }), 'A plan with 1 step arrived');
  assert.equal(planArrivedMessage('en', { steps: 5 }), 'A plan with 5 steps arrived');
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) {
    const arrived = planArrivedMessage(locale, { steps: 5 });
    assert.ok(arrived.includes('5') && /\p{Script=Han}/u.test(arrived), `${locale}: ${arrived}`);
  }
  assert.ok(planArrivedMessage('zh-Hant', { steps: 5 }).includes('計畫'));
  assert.ok(planArrivedMessage('zh-Hans', { steps: 5 }).includes('计划'));
});

test('plural goes through Intl.PluralRules', () => {
  const forms = { one: 'one', other: 'other' };
  assert.equal(plural('en', 1, forms), 'one');
  assert.equal(plural('en', 0, forms), 'other');
  assert.equal(plural('en', 2, forms), 'other');
  // Chinese has no plural forms: always other.
  assert.equal(plural('zh-Hant', 1, forms), 'other');
  assert.equal(plural('zh-Hans', 1, forms), 'other');
  const t = translator('en');
  assert.equal(t('plans.steps', { count: 1 }), '1 change');
  assert.equal(t('plans.steps', { count: 3 }), '3 changes');
});

test('relativeTime goes through Intl.RelativeTimeFormat with an injected now', () => {
  const now = Date.UTC(2026, 10, 13, 12, 0, 0);
  assert.equal(relativeTime(now - 30_000, now, 'en'), '30 seconds ago');
  assert.equal(relativeTime(now - 5 * 60_000, now, 'en'), '5 minutes ago');
  assert.equal(relativeTime(now - 3 * 3_600_000, now, 'en'), '3 hours ago');
  assert.equal(relativeTime(now - 2 * 86_400_000, now, 'en'), '2 days ago');
  assert.equal(relativeTime(now - 86_400_000, now, 'en'), 'yesterday');
  assert.equal(relativeTime(now, now, 'en'), 'now');
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) {
    const tag = locale === 'zh-Hant' ? 'zh-TW' : 'zh-CN';
    const expected = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(-5, 'minute');
    assert.equal(relativeTime(now - 5 * 60_000, now, locale), expected, locale);
    assert.ok(/\p{Script=Han}/u.test(expected), expected);
  }
  assert.notEqual(relativeTime(now - 5 * 60_000, now, 'zh-Hant'), relativeTime(now - 5 * 60_000, now, 'en'));
});

// A refusal as a message (m5c-ui-feedback-window; UI redesign 11.1, "Kinds
// and order"; the mix-ai report, section 8, "錯誤訊息以代碼開頭"): what
// happened first, the code small in the detail line, never at the start.
test('a refusal message leads with what happened and puts the code in the small line', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const known = refusalMessage('no_device', 'no audio device is running', locale);
    assert.equal(known.text, errorText('no_device', 'no audio device is running', locale), locale);
    assert.ok(!known.text.includes('no_device'), locale);
    assert.deepEqual(known.options, { kind: 'error', detail: 'no_device' }, locale);
    assert.equal(known.reword('zh-Hant'), errorText('no_device', 'no audio device is running', 'zh-Hant'));
    const unknown = refusalMessage('brand_new_code', 'boom', locale);
    assert.equal(unknown.text, 'boom');
    assert.deepEqual(unknown.options, { kind: 'error', detail: 'brand_new_code' });
    const bare = refusalMessage(null, 'socket closed', locale);
    assert.equal(bare.text, 'socket closed');
    assert.deepEqual(bare.options, { kind: 'error' });
    // Nothing left to undo or redo is said, as a notice that leaves.
    for (const code of ['nothing_to_undo', 'nothing_to_redo']) {
      const quiet = refusalMessage(code, '', locale);
      assert.deepEqual(quiet.options, { kind: 'notice' }, code);
      assert.equal(quiet.text, errorText(code, '', locale));
    }
  }
  const pushed: unknown[] = [];
  pushRefusal({ push: (...args: unknown[]) => pushed.push(args) }, 'no_device', 'gone', 'en');
  assert.equal((pushed[0] as unknown[])[0], 'gone');
  assert.deepEqual((pushed[0] as unknown[])[2], { kind: 'error', detail: 'no_device' });
});

// The card a blocked Record or record enable opens (m5c-ui-record-path; UI
// redesign 11.1, "From plugged in to recording"; audio-setup/report.md,
// module 5): one reason and one action per case, from the decisions of 11.1,
// in every locale; null for the blocks that keep their tooltip alone.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { Locale } from '../../src/renderer/i18n/locale';
import type { TrackEntity } from '../../src/renderer/model/document';
import { armCard, cardOptions, cardTarget, recordCard, type CardContext } from '../../src/renderer/model/record-card';
import { armCase, recordCase } from '../../src/renderer/model/record';
import { snapshotOf, track } from './support/timeline';

const LOCALES: readonly Locale[] = ['en', 'zh-Hant', 'zh-Hans'];

const vox = (): TrackEntity => ({ ...track('trk_a'), name: 'Vox Lead', channels: 1, input: { port: 0, channels: 1 } });
const keys = (): TrackEntity => ({ ...track('trk_b'), name: 'Keys', channels: 2 });
const synth = (): TrackEntity => ({ ...track('trk_s'), name: 'Synth', kind: 'instrument' });

function ctx(patch: Partial<CardContext> = {}, locale: Locale = 'en', tracks: TrackEntity[] = [vox(), keys()]): CardContext {
  return { t: translator(locale), snapshot: snapshotOf(tracks.map((t) => t.id), tracks, [], []), selectedTrack: null, device: 'Scarlett 4i4 USB', open: 4, studioSetup: true, ...patch };
}

test('Record with no device: "Cannot record yet", no device is running, and Open Studio Setup', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const card = recordCard('noDevice', ctx({}, locale));
    assert.deepEqual(card, { kind: 'noDevice', title: t('record.card.title'), text: t('record.card.noDevice'), action: { kind: 'studioSetup', label: t('record.card.studioSetup') } }, locale);
  }
  assert.equal(translator('zh-Hant')('record.card.title'), '還不能錄音');
  assert.equal(translator('zh-Hant')('record.card.studioSetup'), '開啟工作室設定');
});

test('Record with no input open names the running device, never an id or a code', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const card = recordCard('noInput', ctx({}, locale))!;
    assert.equal(card.kind, 'noInput');
    assert.equal(card.title, t('record.card.title'));
    assert.equal(card.text, t('record.card.noInput', { device: 'Scarlett 4i4 USB' }));
    assert.deepEqual(card.action, { kind: 'studioSetup', label: t('record.card.studioSetup') });
    assert.ok(card.text.includes('Scarlett 4i4 USB'), locale);
    assert.ok(!/ASIO\/|no_input|_/.test(card.text), `${locale}: ${card.text}`);
  }
  // A device whose name is not known is "the audio device", not its id.
  const unnamed = recordCard('noInput', ctx({ device: null }))!;
  assert.equal(unnamed.text, translator('en')('record.card.noInput', { device: translator('en')('status.theDevice') }));
});

test('Record with nothing armed arms the selected audio track, by its name', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const card = recordCard('nothingArmed', ctx({ selectedTrack: 'trk_b' }, locale));
    assert.deepEqual(card, { kind: 'nothingArmed', title: t('record.card.title'), text: t('record.card.nothingArmed'), action: { kind: 'arm', trackId: 'trk_b', label: t('record.card.arm', { track: 'Keys' }) } }, locale);
  }
  assert.equal(translator('zh-Hant')('record.card.arm', { track: '音訊 1' }), '啟用「音訊 1」的錄音');
});

test('nothing armed without a selection arms the first audio track in track order; a selected bus or instrument track is skipped', () => {
  assert.deepEqual(recordCard('nothingArmed', ctx())!.action, { kind: 'arm', trackId: 'trk_a', label: translator('en')('record.card.arm', { track: 'Vox Lead' }) });
  // A bus id is not a track; an instrument track is not an audio track.
  assert.equal(cardTarget(ctx().snapshot, 'bus_1')?.id, 'trk_a');
  const withSynth = ctx({ selectedTrack: 'trk_s' }, 'en', [synth(), keys(), vox()]);
  assert.equal(cardTarget(withSynth.snapshot, 'trk_s')?.id, 'trk_b', 'the first audio track in track order, past the instrument');
  assert.equal(recordCard('nothingArmed', withSynth)!.action?.kind, 'arm');
});

// An engine without engine.devices or engine.select_device has no Studio
// Setup (UI redesign 3.0, 11.2: a part whose engine feature is missing is
// left out), so the cards that would open it carry their reason alone.
test('without Studio Setup the no-device and no-input cards have no action, for Record and for record enable', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const none = ctx({ studioSetup: false }, locale);
    assert.deepEqual(recordCard('noDevice', none), { kind: 'noDevice', title: t('record.card.title'), text: t('record.card.noDevice'), action: null }, locale);
    assert.deepEqual(recordCard('noInput', none), { kind: 'noInput', title: t('record.card.title'), text: t('record.card.noInput', { device: 'Scarlett 4i4 USB' }), action: null }, locale);
    assert.equal(armCard('noDevice', 'trk_a', none)?.action, null);
    assert.equal(armCard('noInput', 'trk_a', none)?.action, null);
    // The other cards do not need it.
    assert.equal(recordCard('nothingArmed', none)?.action?.kind, 'arm');
    assert.equal(armCard('noTrackInput', 'trk_a', ctx({ studioSetup: false }, locale, [{ ...vox(), input: undefined } as TrackEntity]))?.action?.kind, 'input');
  }
});

test('nothing armed with no audio track: the action adds a track', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const empty = recordCard('nothingArmed', ctx({}, locale, []));
    assert.deepEqual(empty?.action, { kind: 'addTrack', label: t('record.card.addTrack') }, locale);
    assert.deepEqual(recordCard('nothingArmed', ctx({}, locale, [synth()]))?.action, { kind: 'addTrack', label: t('record.card.addTrack') });
  }
});

test('record enable on a track without an input lists the open input\'s ports, the track\'s width first, and a choice arms', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const mono = armCard('noTrackInput', 'trk_a', ctx({}, locale, [{ ...vox(), input: undefined } as TrackEntity, keys()]))!;
    assert.equal(mono.kind, 'trackInput');
    assert.equal(mono.title, t('record.card.trackInputTitle', { track: 'Vox Lead' }));
    assert.equal(mono.text, t('record.card.trackInput'));
    const action = mono.action;
    assert.equal(action?.kind, 'input');
    if (action?.kind !== 'input') continue;
    assert.equal(action.trackId, 'trk_a');
    assert.equal(action.label, t('record.card.inputs', { track: 'Vox Lead' }));
    assert.deepEqual(
      action.options.map((o) => [o.number, o.label]),
      [
        ['1', t('io.in', { n: '1' })],
        ['2', t('io.in', { n: '2' })],
        ['3', t('io.in', { n: '3' })],
        ['4', t('io.in', { n: '4' })],
        ['1/2', t('io.inPair', { first: '1', second: '2' })],
        ['3/4', t('io.inPair', { first: '3', second: '4' })],
      ],
    );
    // m5c-ui-io-names: each option reads its device channel's level.
    assert.deepEqual(action.options.map((o) => o.ref), ['device_input:0', 'device_input:1', 'device_input:2', 'device_input:3', 'device_input:0', 'device_input:2']);
    // The engine meters each channel mono: a stereo option's second bar reads its second channel.
    assert.deepEqual(action.options.map((o) => o.pair), [null, null, null, null, 'device_input:1', 'device_input:3']);
  }
  // m5c-ui-io-names: with the device's names, the options carry them (portName, 11.1).
  const named = cardOptions(2, 1, translator('en'), { open: 2, driver: ['Fake In 1', 'Fake In 2'], side: { names: { '0': 'Vox mic' } } });
  assert.deepEqual(named.map((o) => o.label), ['Vox mic', 'Fake In 2', 'Vox mic + Fake In 2']);
  // A stereo track: the pairs first.
  const stereo = armCard('noTrackInput', 'trk_b', ctx())!;
  assert.ok(stereo.action?.kind === 'input');
  if (stereo.action?.kind === 'input') assert.deepEqual(stereo.action.options.map((o) => o.port), [{ port: 0, channels: 2 }, { port: 2, channels: 2 }, { port: 0, channels: 1 }, { port: 1, channels: 1 }, { port: 2, channels: 1 }, { port: 3, channels: 1 }]);
  assert.deepEqual(cardOptions(null, 1, translator('en')), []);
  assert.equal(translator('zh-Hant')('record.card.trackInputTitle', { track: '音訊 1' }), '「音訊 1」還沒有輸入');
  assert.equal(translator('zh-Hant')('record.card.trackInput'), '選一個輸入，就會同時啟用錄音。');
});

test('a track whose input is beyond the open input gets the input card with its own sentence', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const far = { ...vox(), input: { port: 6, channels: 2 } } as TrackEntity;
    const card = armCard('inputUnavailable', 'trk_a', ctx({}, locale, [far, keys()]))!;
    assert.equal(card.kind, 'trackInput');
    assert.equal(card.title, t('record.card.unavailableTitle', { track: 'Vox Lead' }));
    assert.equal(card.text, t('record.card.unavailable', { input: t('input.stereo', { first: '7', second: '8' }) }));
    assert.notEqual(card.text, t('record.card.trackInput'));
    assert.ok(card.action?.kind === 'input' && card.action.options[0]!.port.channels === 1, 'the track is mono: the mono ports first');
  }
});

test('record enable under no device or no input open gets Record\'s card for that case', () => {
  for (const locale of LOCALES) {
    assert.deepEqual(armCard('noDevice', 'trk_a', ctx({}, locale)), recordCard('noDevice', ctx({}, locale)));
    assert.deepEqual(armCard('noInput', 'trk_a', ctx({}, locale)), recordCard('noInput', ctx({}, locale)));
  }
});

test('recording, the edit guard, committing, a lost connection and no block open no card', () => {
  for (const block of ['recording', 'disconnected', null] as const) assert.equal(armCard(block, 'trk_a', ctx()), null, String(block));
  for (const block of ['guard', 'committing', 'disconnected', null] as const) assert.equal(recordCard(block, ctx()), null, String(block));
  // The cases the keys and the buttons open a card for.
  assert.deepEqual(['noDevice', 'noInput', 'noTrackInput', 'inputUnavailable', 'recording', 'disconnected', null].map((b) => armCase(b as never)), ['noDevice', 'noInput', 'trackInput', 'trackInput', null, null, null]);
  assert.deepEqual(['noDevice', 'noInput', 'nothingArmed', 'guard', 'committing', 'disconnected', null].map((b) => recordCase(b as never)), ['noDevice', 'noInput', 'nothingArmed', null, null, null, null]);
});

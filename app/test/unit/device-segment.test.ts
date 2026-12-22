// The status bar's device segment (m5c-ui-status-first-run; UI redesign 11.1;
// audio-setup report, module 4, mockup `status-bar`): one pure function from
// engine.status, engine.devices, the project's rate and the macOS deferred
// input to what the segment shows, in each of its states: running, no input,
// converting the rate, dropouts, lost, cannot open and none, and a media code.
// No engine code is ever part of what it shows, in any of the three catalogs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Locale } from '../../src/renderer/i18n/locale';
import { translator } from '../../src/renderer/i18n/t';
import { deviceSegment, type DeviceSegment } from '../../src/renderer/model/device-segment';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { parseEngineStatus, type EngineStatus } from '../../src/renderer/model/engine-status';
import { FAKE, row, SHARED, statusOf, WINDOWS } from './support/devices';

const LOCALES: readonly Locale[] = ['en', 'zh-Hant', 'zh-Hans'];
const CODES = ['device_lost', 'device_open_failed', 'no_device', 'no_audio_backend', 'media_missing', 'load_failed', 'decode_failed', 'held_by_other'];

const list = (rows: readonly unknown[]) => ({ devices: parseDevices({ devices: rows }), last: null });
const WIN = list(WINDOWS.devices);
const status = (value: unknown): EngineStatus => parseEngineStatus(value)!;

// Everything the segment shows, as one string.
function shown(segment: DeviceSegment): string {
  return [segment.lead, segment.rate, segment.buffer, segment.latency, ...segment.tags, segment.title, segment.rest, segment.xruns, segment.hint, segment.tooltip].join(' ');
}

function noCode(segment: DeviceSegment, locale: Locale): void {
  for (const code of CODES) assert.ok(!shown(segment).includes(code), `${locale}: ${code} in ${shown(segment)}`);
}

test('running: kind · name · kHz / buffer · ms, the name from engine.devices, the id split as a fallback', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const running = deviceSegment(status(statusOf('Windows Audio/Speakers (Realtek)', 'Windows Audio/Microphone (Realtek)')), WIN, 48000, false, t);
    assert.equal(running.state, 'running');
    assert.equal(running.tone, null);
    assert.equal(running.dot, null);
    assert.equal(running.lead, `${t('setup.kind.shared')} · Speakers (Realtek) · `);
    // The kind's part of the lead, which a small window leaves out (UI redesign 11.2).
    assert.equal(running.kind, `${t('setup.kind.shared')} · `);
    assert.equal(running.rate, '48 kHz');
    assert.equal(running.buffer, '256');
    assert.equal(running.latency, '10.7 ms');
    assert.deepEqual(running.tags, []);
    assert.equal(running.xruns, '0');
    assert.equal(running.dropouts, false);
    assert.equal(running.hint, '');
    // The tooltip is the whole line, which the bar may shorten (UI redesign 11.2), then what a click does.
    assert.equal(running.tooltip, `${t('setup.kind.shared')} · Speakers (Realtek) · 48 kHz / 256 · 10.7 ms\n${t('status.openSetup')}`);
    const untagged = deviceSegment(status(statusOf('Windows Audio/Speakers (Realtek)', null)), WIN, 44100, false, t);
    assert.equal(untagged.tooltip, `${t('setup.kind.shared')} · Speakers (Realtek) · 48 kHz / 256 · ${untagged.latency} · ${t('status.tag.noInput')} · ${t('status.tag.converting', { khz: '44.1' })}\n${t('status.openSetup')}`);
    noCode(running, locale);
    // Not listed: the id's type and name; ASIO is joint, so no input is no tag.
    const scarlett = deviceSegment(status(statusOf('ASIO/Scarlett 4i4', null)), WIN, 48000, false, t);
    assert.equal(scarlett.lead, 'ASIO · Scarlett 4i4 · ');
    assert.equal(scarlett.kind, 'ASIO · ');
    assert.deepEqual(scarlett.tags, []);
    // fake: shown once, not "fake · fake".
    const fake = deviceSegment(status(statusOf('fake', 'fake')), list([FAKE({ current: true })]), 48000, false, t);
    assert.equal(fake.lead, 'fake · ');
    assert.equal(fake.kind, '');
  }
});

test('no input: a tag, but not on a joint device nor while an input waits for the first record enable', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const speakers = status(statusOf('Windows Audio/Speakers (Realtek)', null));
    const plain = deviceSegment(speakers, WIN, 48000, false, t);
    assert.equal(plain.state, 'running');
    assert.deepEqual(plain.tags, [t('status.tag.noInput')]);
    assert.equal(deviceSegment(speakers, WIN, 48000, true, t).tags.length, 0, 'pending on macOS');
    assert.equal(deviceSegment(status(statusOf('ASIO/Focusrite USB ASIO', null)), WIN, 48000, false, t).tags.length, 0, 'joint');
    noCode(plain, locale);
  }
});

test('converting the rate: a tag with the project\'s kHz', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const running = statusOf('Windows Audio/Speakers (Realtek)', 'Windows Audio/Microphone (Realtek)');
    const segment = deviceSegment(status({ ...running, device: { ...running.device, sampleRate: 44100 } }), WIN, 48000, false, t);
    assert.equal(segment.rate, '44.1 kHz');
    assert.deepEqual(segment.tags, [t('status.tag.converting', { khz: '48' })]);
    // Unknown project rate: no tag.
    assert.equal(deviceSegment(status(statusOf('fake', 'fake')), WIN, null, false, t).tags.length, 0);
    noCode(segment, locale);
  }
});

test('dropouts: more than zero xruns is a warning with the larger-buffer hint', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const segment = deviceSegment(status(statusOf('fake', 'fake', { xruns: '7' })), WIN, 48000, false, t);
    assert.equal(segment.state, 'running');
    assert.equal(segment.xruns, '7');
    assert.equal(segment.dropouts, true);
    assert.equal(segment.hint, t('status.xrunsHint'));
    noCode(segment, locale);
  }
});

test('lost: the current entry\'s name, disconnected, reconnecting, in the warning colour with a pulsing dot', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const rows = [row(SHARED, 'Speakers (Realtek)', { isDefault: true }), row('ASIO', 'Scarlett 4i4', { current: true })];
    const segment = deviceSegment(status({ device: null, deviceError: { code: 'device_lost', message: 'the device went away' }, xruns: '3' }), list(rows), 48000, false, t);
    assert.equal(segment.state, 'lost');
    assert.equal(segment.tone, 'warn');
    assert.equal(segment.dot, 'warn pulse');
    assert.equal(segment.title, t('status.lost.title', { device: 'Scarlett 4i4' }));
    assert.equal(segment.rest, t('status.lost.rest'));
    assert.equal(segment.tooltip, `${segment.title} · ${segment.rest}\n${t('status.openSetup')}`);
    noCode(segment, locale);
    // Not listed any more: the last current entry the list had.
    const gone = deviceSegment(status({ device: null, deviceError: { code: 'device_lost', message: '' } }), { devices: parseDevices({ devices: [rows[0]] }), last: parseDevices({ devices: [rows[1]] })[0]! }, 48000, false, t);
    assert.equal(gone.title, t('status.lost.title', { device: 'Scarlett 4i4' }));
    // Nothing known: the catalog's words.
    const unknown = deviceSegment(status({ device: null, deviceError: { code: 'device_lost', message: '' } }), { devices: null, last: null }, 48000, false, t);
    assert.equal(unknown.title, t('status.lost.title', { device: t('status.theDevice') }));
  }
});

test('cannot open: device_open_failed and any unknown code, in the error colour', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    for (const code of ['device_open_failed', 'held_by_other']) {
      const segment = deviceSegment(status({ device: null, deviceError: { code, message: 'in use' } }), list([row('ASIO', 'Scarlett 4i4', { current: true })]), 48000, false, t);
      assert.equal(segment.state, 'failed', code);
      assert.equal(segment.tone, 'err');
      assert.equal(segment.dot, 'err');
      assert.equal(segment.title, t('status.failed.title', { device: 'Scarlett 4i4' }));
      assert.equal(segment.rest, t('status.failed.rest'));
      noCode(segment, locale);
    }
  }
});

test('none: no_device, no_audio_backend, or an empty device list', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const cases: Array<[EngineStatus, ReturnType<typeof list>]> = [
      [status({ device: null, deviceError: { code: 'no_device', message: 'none' } }), WIN],
      [status({ device: null, deviceError: { code: 'no_audio_backend', message: 'core build' } }), list([])],
      // The engine runs the fake device, but the computer lists none.
      [status(statusOf('fake', null)), list([])],
    ];
    for (const [engine, devices] of cases) {
      const segment = deviceSegment(engine, devices, 48000, false, t);
      assert.equal(segment.state, 'none');
      assert.equal(segment.tone, 'err');
      assert.equal(segment.dot, 'err');
      assert.equal(segment.title, t('status.none.title'));
      assert.equal(segment.rest, t('status.none.rest'));
      noCode(segment, locale);
    }
    // A list not read yet is no empty list.
    assert.equal(deviceSegment(status(statusOf('fake', null)), { devices: null, last: null }, 48000, false, t).state, 'running');
  }
});

test('a media code is not the device\'s fault: the project\'s audio cannot start, in the error colour', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    for (const code of ['media_missing', 'media_hash_mismatch', 'media_mismatch', 'unsupported_media', 'decode_failed', 'too_large', 'load_failed']) {
      const segment = deviceSegment(status({ device: null, deviceError: { code, message: 'trk_a.wav' } }), WIN, 48000, false, t);
      assert.equal(segment.state, 'media', code);
      assert.equal(segment.tone, 'err');
      assert.equal(segment.title, t('status.media.title'));
      assert.equal(segment.rest, t('status.media.rest'));
      noCode(segment, locale);
      assert.ok(!shown(segment).includes(code), code);
    }
  }
});

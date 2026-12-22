// The rate and the buffer size of Studio Setup (m5c-ui-setup-complete; UI
// redesign 11.1, the second phase's list; UX review audio-setup/report.md,
// module 1): what each control is (a read-only figure, a fixed value with who
// sets it, a row of radios or a list), the round trip of each buffer size
// (measured for the open size, estimated for the others), and the remembered
// values a selection carries. Pure functions over engine.devices' running
// entry and engine.status' device.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseDevices, type AudioDevice } from '../../src/renderer/model/device-groups';
import { bufferControl, rateControl, roundTripOf, ROW_MAX, withSettings, withoutSent, afterOpen } from '../../src/renderer/model/device-settings';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { DETAILS, EXCLUSIVE, LOW, row, SHARED, statusOf, type DeviceRow } from './support/devices';

const device = (type: string, patch: Partial<DeviceRow> = {}): AudioDevice => parseDevices({ devices: [row(type, 'Dev', { current: true, ...DETAILS[type], ...patch })] })[0]!;
const running = (values: { sampleRate?: number; bufferFrames?: number } = {}, input: string | null = 'x') => parseEngineStatus(statusOf('x', input, {}, values))!.device!;
const config = { config: true, platform: 'other' as const };

test('an engine without features.deviceConfig, or no device running: both are read-only figures, as in the first phase', () => {
  const asio = device('ASIO');
  assert.deepEqual(rateControl(asio, running(), { config: false, platform: 'other' }), { kind: 'figure' });
  assert.deepEqual(bufferControl(asio, running(), { config: false, platform: 'other' }), { kind: 'figure' });
  assert.deepEqual(rateControl(asio, null, config), { kind: 'figure' });
  assert.deepEqual(bufferControl(null, running(), config), { kind: 'figure' });
});

test('ASIO: the rate is a list of the device\'s own rates, the six sizes a row', () => {
  const asio = device('ASIO');
  assert.deepEqual(rateControl(asio, running(), config), { kind: 'list', value: 48000, values: [44100, 48000, 88200, 96000] });
  assert.deepEqual(bufferControl(asio, running({ bufferFrames: 128 }), config), { kind: 'row', value: 128, values: [32, 64, 128, 256, 512, 1024] });
});

test('six sizes are a row, seven a list', () => {
  assert.equal(ROW_MAX, 6);
  const six = device('fake', { bufferSizes: [64, 128, 256, 512, 1024, 2048] });
  const seven = device('fake', { bufferSizes: [32, 64, 128, 256, 512, 1024, 2048] });
  assert.equal(bufferControl(six, running(), config).kind, 'row');
  assert.equal(bufferControl(seven, running(), config).kind, 'list');
  assert.equal(bufferControl(device(EXCLUSIVE), running({ bufferFrames: 480 }), config).kind, 'list');
});

test('a size the device opened at that it does not list (a driver that rounds) is still shown as chosen', () => {
  const asio = device('ASIO');
  const control = bufferControl(asio, running({ bufferFrames: 100 }), config);
  assert.equal(control.kind === 'list' && control.value, 100);
  assert.ok(control.kind === 'list' && control.values.includes(100));
});

test('Windows audio sets its own rate whatever it lists, and its one size: both fixed by Windows', () => {
  const shared = device(SHARED);
  assert.deepEqual(rateControl(shared, running(), config), { kind: 'fixed', value: 48000, by: 'windows' });
  assert.deepEqual(bufferControl(shared, running({ bufferFrames: 480 }), config), { kind: 'fixed', value: 480, by: 'windows' });
  // Low latency mode lists one rate: fixed, by Windows too; its sizes are a row.
  assert.deepEqual(rateControl(device(LOW), running(), config), { kind: 'fixed', value: 48000, by: 'windows' });
  assert.equal(bufferControl(device(LOW), running(), config).kind, 'row');
});

test('one size with a control panel is set in the panel; macOS and others say who sets it', () => {
  assert.deepEqual(bufferControl(device('ASIO', { bufferSizes: [256] }), running(), config), { kind: 'fixed', value: 256, by: 'panel' });
  assert.deepEqual(rateControl(device('ASIO', { sampleRates: [48000] }), running(), config), { kind: 'fixed', value: 48000, by: 'panel' });
  assert.deepEqual(bufferControl(device('CoreAudio', { bufferSizes: [512] }), running({ bufferFrames: 512 }), { config: true, platform: 'mac' }), { kind: 'fixed', value: 512, by: 'mac' });
  assert.deepEqual(rateControl(device('ALSA', { sampleRates: null, bufferSizes: null, hasControlPanel: false }), running(), config), { kind: 'fixed', value: 48000, by: 'device' });
  assert.deepEqual(bufferControl(device('ALSA', { sampleRates: null, bufferSizes: null, hasControlPanel: null }), running(), config), { kind: 'fixed', value: 256, by: 'device' });
});

test('the round trip of a size: measured for the open one, estimated for another, none when not positive', () => {
  // 256 each way at 48 kHz: 512 frames, 10.7 ms, measured.
  const at = running({ bufferFrames: 256 });
  assert.deepEqual(roundTripOf(256, at), { frames: 512, ms: 512 / 48, estimate: false });
  // Another size n: measured + 2 x (n - 256) frames at the running rate.
  assert.deepEqual(roundTripOf(128, at), { frames: 256, ms: 256 / 48, estimate: true });
  assert.deepEqual(roundTripOf(1024, at), { frames: 2048, ms: 2048 / 48, estimate: true });
  // A device whose latency is not twice its buffer: the difference is the same.
  const asio = parseEngineStatus({ device: { id: 'a', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 300, outputLatencyFrames: 340, input: null } })!.device!;
  assert.equal(roundTripOf(128, asio)!.frames, 640 - 256);
  // Not positive: no figure.
  const lean = parseEngineStatus({ device: { id: 'a', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 0, outputLatencyFrames: 40, input: null } })!.device!;
  assert.equal(roundTripOf(64, lean), null);
});

const SETTINGS = { 'ASIO/Focusrite USB ASIO': { sampleRate: 44100, bufferFrames: 128 }, [`${SHARED}/Speakers`]: { sampleRate: 44100, bufferFrames: 480 }, 'fake': { bufferFrames: 512 } };

test('withSettings adds the device\'s remembered values; a selection of a device with none is unchanged', () => {
  const devices = parseDevices({ devices: [row('ASIO', 'Focusrite USB ASIO'), row(SHARED, 'Speakers'), row('fake', 'fake')] });
  assert.deepEqual(withSettings({ output: 'ASIO/Focusrite USB ASIO', input: 'ASIO/Focusrite USB ASIO' }, SETTINGS, devices), { output: 'ASIO/Focusrite USB ASIO', input: 'ASIO/Focusrite USB ASIO', sampleRate: 44100, bufferFrames: 128 });
  assert.deepEqual(withSettings({ output: 'fake', input: null }, SETTINGS, devices), { output: 'fake', input: null, bufferFrames: 512 });
  assert.deepEqual(withSettings({ output: 'gone', input: null }, SETTINGS, devices), { output: 'gone', input: null });
});

test('withSettings sends no value that is fixed: Windows audio\'s rate, or a device that lists one value', () => {
  const devices = parseDevices({ devices: [row(SHARED, 'Speakers', { current: true, ...DETAILS[SHARED] }), row('fake', 'fake', { current: true, ...DETAILS.fake, bufferSizes: [256] })] });
  // Windows audio: the rate never; its one size neither.
  assert.deepEqual(withSettings({ output: `${SHARED}/Speakers`, input: null }, SETTINGS, devices), { output: `${SHARED}/Speakers`, input: null });
  assert.deepEqual(withSettings({ output: 'fake', input: null }, SETTINGS, devices), { output: 'fake', input: null });
  // A device that does not run has no details: its remembered values are sent, but never Windows audio's rate.
  const idle = parseDevices({ devices: [row(SHARED, 'Speakers')] });
  assert.deepEqual(withSettings({ output: `${SHARED}/Speakers`, input: null }, SETTINGS, idle), { output: `${SHARED}/Speakers`, input: null, bufferFrames: 480 });
});

test('after an open: a value asked and opened is remembered, one opened at another value is dropped', () => {
  assert.deepEqual(afterOpen({ output: 'a', input: null, sampleRate: 44100, bufferFrames: 128 }, { sampleRate: 44100, bufferFrames: 128 }, {}), { sampleRate: 44100, bufferFrames: 128 });
  assert.deepEqual(afterOpen({ output: 'a', input: null, bufferFrames: 100 }, { sampleRate: 48000, bufferFrames: 128 }, { sampleRate: 44100, bufferFrames: 100 }), { sampleRate: 44100 });
  assert.equal(afterOpen({ output: 'a', input: null, bufferFrames: 100 }, { sampleRate: 48000, bufferFrames: 128 }, { bufferFrames: 100 }), null);
  // Nothing asked: what is remembered stays.
  assert.deepEqual(afterOpen({ output: 'a', input: null }, { sampleRate: 48000, bufferFrames: 128 }, { bufferFrames: 64 }), { bufferFrames: 64 });
  // A refused value: withoutSent drops what was sent.
  assert.equal(withoutSent({ output: 'a', input: null, sampleRate: 44100, bufferFrames: 128 }, { sampleRate: 44100, bufferFrames: 128 }), null);
  assert.deepEqual(withoutSent({ output: 'a', input: null, bufferFrames: 2048 }, { sampleRate: 96000, bufferFrames: 2048 }), { sampleRate: 96000 });
});

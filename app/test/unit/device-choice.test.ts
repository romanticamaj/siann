// The device at connect (m5c-ui-device-choice; architecture spec, "Frontend";
// UI redesign 11.1), on a fake engine that answers engine.devices,
// engine.status and engine.select_device: the kept choice is selected once
// per connection and only when it is not what runs; a missing or refused
// device is said and never overwrites the kept choice; the first start opens
// an input on Windows and Linux at once, on macOS at the first record enable
// or monitor; a refused input leaves the output running.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Capabilities } from '../../src/renderer/model/capabilities';
import { DeviceChoice, type DeviceNotice } from '../../src/renderer/model/device-choice';
import type { DeviceSelection } from '../../src/renderer/model/device-groups';
import type { DeviceSettings } from '../../src/renderer/model/device-settings';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { MAC, NO_DEVICE, ONLY_FAKE, row, SHARED, statusOf, WINDOWS, type DeviceRow } from './support/devices';

const CAPS: Capabilities = { methods: ['engine.devices', 'engine.select_device', 'engine.status'] };
const SPEAKERS = `${SHARED}/Speakers (Realtek)`;
const MIC = `${SHARED}/Microphone (Realtek)`;
const ASIO = 'ASIO/Focusrite USB ASIO';

interface Options {
  devices?: { devices: DeviceRow[] };
  status?: unknown;
  kept?: DeviceSelection | null;
  // The record's remembered values per device (m5c-ui-setup-complete).
  settings?: Record<string, DeviceSettings>;
  platform?: 'mac' | 'other';
  refuse?: (params: { id: string; inputId?: string; sampleRate?: number; bufferFrames?: number }) => ProtocolError | null;
  // The device opens at another size than asked (a driver that rounds).
  rounds?: (asked: number) => number;
  // The engine opens the output, and no channel of the input.
  silent?: boolean;
  caps?: Capabilities;
  // macOS's microphone permission: the answer, or absent for none asked.
  microphone?: boolean;
}

function rig(options: Options = {}) {
  const selects: Array<Record<string, unknown>> = [];
  const saved: DeviceSelection[] = [];
  const settingsSaved: Array<[string, DeviceSettings | null]> = [];
  const notices: DeviceNotice[] = [];
  const opening: boolean[] = [];
  const listeners = new Set<() => void>();
  const first = { devices: options.devices ?? WINDOWS, status: options.status ?? statusOf('default', null) };
  let devices: { devices: DeviceRow[] } = first.devices;
  let status: unknown = first.status;
  let state = { status: 'connected', connections: 1, capabilities: options.caps ?? CAPS };
  let refreshed = 0;
  const client = {
    request: async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === 'engine.devices') return devices;
      if (method === 'engine.status') return status;
      assert.equal(method, 'engine.select_device');
      selects.push(params);
      const chosen = params as { id: string; inputId?: string; sampleRate?: number; bufferFrames?: number };
      const refusal = options.refuse?.(chosen);
      if (refusal) {
        status = NO_DEVICE;
        throw refusal;
      }
      const bufferFrames = chosen.bufferFrames === undefined ? undefined : (options.rounds?.(chosen.bufferFrames) ?? chosen.bufferFrames);
      status = statusOf(chosen.id, options.silent ? null : (chosen.inputId ?? null), {}, { ...(chosen.sampleRate ? { sampleRate: chosen.sampleRate } : {}), ...(bufferFrames ? { bufferFrames } : {}) });
      devices = { devices: devices.devices.map((d) => ({ ...d, current: d.id === chosen.id })) };
      return (status as { device: unknown }).device;
    },
    getState: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  let checks = 0;
  let asked = 0;
  const choice = new DeviceChoice({
    client: client as never,
    store: {
      load: async () => (options.kept || options.settings ? { output: options.kept?.output ?? null, input: options.kept?.input ?? null, settings: options.settings ?? {} } : null),
      save: (next) => void saved.push(next),
      saveSettings: (id, values) => void settingsSaved.push([id, values]),
    },
    platform: options.platform ?? 'other',
    onNotice: (notice) => notices.push(notice),
    onCheck: () => void (checks += 1),
    onOpening: (on) => opening.push(on),
    refresh: async () => void (refreshed += 1),
    ...(options.microphone === undefined
      ? {}
      : {
          microphone: async () => {
            asked += 1;
            return options.microphone === true;
          },
        }),
  });
  return {
    choice,
    selects,
    saved,
    settingsSaved,
    notices,
    opening,
    refreshed: () => refreshed,
    checks: () => checks,
    asked: () => asked,
    running: () => (status as { device: { id: string } | null }).device?.id ?? null,
    // The engine restarted: its default runs again.
    restart() {
      devices = first.devices;
      status = first.status;
    },
    set(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      for (const fn of [...listeners]) fn();
    },
  };
}

test('each connection clears the notice of the one before, once', async () => {
  const r = rig({ kept: { output: ASIO, input: ASIO } });
  r.choice.start();
  await r.choice.settled();
  assert.equal(r.checks(), 1);
  r.set({ connections: 2 });
  await r.choice.settled();
  assert.equal(r.checks(), 2);
});

const refused = (code = 'device_open_failed') => new ProtocolError(code, 'held by another application');

test('a kept choice that is listed is selected once the engine is connected, and not again while it runs', async () => {
  const r = rig({ kept: { output: ASIO, input: ASIO } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: ASIO, inputId: ASIO }]);
  assert.deepEqual(r.opening, [true, false]);
  assert.equal(r.refreshed(), 1, 'the window reads engine.status at once');
  // State changes of the same connection do nothing; a reconnect finds it running.
  r.set({});
  await r.choice.settled();
  r.set({ connections: 2 });
  await r.choice.settled();
  assert.equal(r.selects.length, 1);
  assert.deepEqual([r.notices, r.saved], [[], []]);
  // A restarted engine is on its default: the kept choice again.
  r.restart();
  r.set({ connections: 3 });
  await r.choice.settled();
  assert.equal(r.selects.length, 2);
});

test('a kept choice without an input is selected without one, and nothing is sent when it is what runs', async () => {
  const r = rig({ kept: { output: SPEAKERS, input: null } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, []);
  const other = rig({ kept: { output: SPEAKERS, input: null }, status: statusOf('default', MIC) });
  other.choice.start();
  await other.choice.settled();
  assert.deepEqual(other.selects, [{ id: SPEAKERS }]);
});

test('a kept output that is missing: the default under the first start\'s rule, a notice with its name, the kept choice untouched', async () => {
  const r = rig({ kept: { output: 'ASIO/Scarlett 4i4', input: 'ASIO/Scarlett 4i4' } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: SPEAKERS, inputId: MIC }]);
  assert.deepEqual(r.notices, [{ reason: 'missing', role: 'output', device: 'Scarlett 4i4', used: 'Speakers (Realtek)' }]);
  assert.deepEqual(r.saved, []);
});

test('a kept input that is missing: the kept output alone, the same notice, the kept choice untouched', async () => {
  const r = rig({ kept: { output: ASIO, input: 'ASIO/Gone' } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: ASIO }]);
  assert.deepEqual(r.notices, [{ reason: 'missing', role: 'input', device: 'Gone', used: 'Focusrite USB ASIO' }]);
  assert.deepEqual(r.saved, []);
});

test('a kept device the engine refuses: back to the device that ran, said, never kept', async () => {
  const r = rig({ kept: { output: ASIO, input: ASIO }, refuse: (p) => (p.id === ASIO ? refused() : null) });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: ASIO, inputId: ASIO }, { id: ASIO }, { id: SPEAKERS }]);
  assert.deepEqual(r.notices, [
    { reason: 'refused', role: 'output', device: 'Focusrite USB ASIO', used: 'Speakers (Realtek)', code: 'device_open_failed', message: 'held by another application', retry: { output: ASIO, input: ASIO } },
  ]);
  assert.deepEqual(r.saved, []);
  assert.deepEqual(r.opening, [true, false]);
});

test('the first start on Windows and Linux opens an input of the default output\'s kind, once, and keeps nothing', async () => {
  const r = rig();
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: SPEAKERS, inputId: MIC }]);
  assert.deepEqual([r.saved, r.notices, r.choice.pending()], [[], [], false]);
  // The fake device is its own input.
  const fake = rig({ devices: ONLY_FAKE, status: statusOf('fake', null) });
  fake.choice.start();
  await fake.choice.settled();
  assert.deepEqual(fake.selects, [{ id: 'fake', inputId: 'fake' }]);
});

test('the first start sends nothing without an input to open, with one open, without a device, or while recording', async () => {
  const none = { devices: [row(SHARED, 'Speakers', { isDefault: true, current: true })] };
  const cases: Options[] = [
    { devices: none },
    { status: statusOf('default', MIC) },
    { status: NO_DEVICE },
    { status: statusOf('default', null, { recording: true }) },
    { kept: { output: ASIO, input: ASIO }, status: statusOf('default', null, { recording: true }) },
    { caps: { methods: ['engine.status'] } },
  ];
  for (const options of cases) {
    const r = rig(options);
    r.choice.start();
    await r.choice.settled();
    assert.deepEqual(r.selects, [], JSON.stringify(options));
    assert.deepEqual(r.notices, []);
  }
});

test('a refused input leaves the output running: one more selection without it, and it is said', async () => {
  const r = rig({ refuse: (p) => (p.inputId ? refused() : null) });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: SPEAKERS, inputId: MIC }, { id: SPEAKERS }]);
  assert.equal(r.running(), SPEAKERS);
  assert.deepEqual(r.notices.map((n) => [n.reason, n.role, n.device, n.used]), [['refused', 'input', 'Microphone (Realtek)', 'Speakers (Realtek)']]);
  // An input that opened no channel is said too; the output already runs.
  const silent = rig({ silent: true });
  silent.choice.start();
  await silent.choice.settled();
  assert.equal(silent.selects.length, 1);
  assert.deepEqual(silent.notices.map((n) => [n.reason, n.role, n.device]), [['silent', 'input', 'Microphone (Realtek)']]);
});

test('macOS: nothing is sent at the first start; the input opens once, when it is asked for', async () => {
  const r = rig({ platform: 'mac', devices: MAC });
  let heard = 0;
  r.choice.subscribe(() => (heard += 1));
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, []);
  assert.equal(r.choice.pending(), true);
  await Promise.all([r.choice.open(), r.choice.open()]);
  assert.deepEqual(r.selects, [{ id: 'CoreAudio/MacBook Pro Speakers', inputId: 'CoreAudio/MacBook Pro Microphone' }]);
  assert.equal(r.choice.pending(), false);
  assert.ok(heard >= 2, 'the record controls hear both changes');
  await r.choice.open();
  assert.equal(r.selects.length, 1);
  assert.deepEqual(r.saved, []);
});

test('macOS: a refused input is not asked for again, and the output runs', async () => {
  const r = rig({ platform: 'mac', devices: MAC, refuse: (p) => (p.inputId ? refused() : null) });
  r.choice.start();
  await r.choice.settled();
  await r.choice.open();
  assert.deepEqual(r.selects.at(-1), { id: 'CoreAudio/MacBook Pro Speakers' });
  assert.equal(r.choice.pending(), false);
  assert.equal(r.notices.length, 1);
});

test('macOS: a kept "None" is the user\'s choice and is never overridden; a kept input is selected at connect', async () => {
  const none = rig({ platform: 'mac', devices: MAC, kept: { output: 'CoreAudio/MacBook Pro Speakers', input: null } });
  none.choice.start();
  await none.choice.settled();
  assert.deepEqual([none.selects, none.choice.pending()], [[], false]);
  const scarlett = 'CoreAudio/Scarlett 4i4';
  const kept = rig({ platform: 'mac', devices: MAC, kept: { output: scarlett, input: scarlett } });
  kept.choice.start();
  await kept.choice.settled();
  assert.deepEqual(kept.selects, [{ id: scarlett, inputId: scarlett }]);
});

test('only keep() writes the kept choice, and it ends a deferred input', async () => {
  const r = rig({ platform: 'mac', devices: MAC });
  r.choice.start();
  await r.choice.settled();
  r.choice.keep({ output: 'CoreAudio/Scarlett 4i4', input: null });
  assert.deepEqual(r.saved, [{ output: 'CoreAudio/Scarlett 4i4', input: null }]);
  assert.equal(r.choice.pending(), false);
});

// m5c-ui-status-first-run (architecture spec, "Frontend", the microphone on
// macOS): the deferred input asks macOS for the microphone first; a refusal
// opens no input and raises the `microphone` notice; Windows and Linux never
// ask. The start view reads what waits and whether a choice is kept.
test('macOS: the deferred input asks for the microphone first; a refusal opens nothing and raises the microphone notice', async () => {
  const refusedMic = rig({ platform: 'mac', devices: MAC, microphone: false });
  refusedMic.choice.start();
  await refusedMic.choice.settled();
  assert.deepEqual(refusedMic.choice.waiting(), { output: 'CoreAudio/MacBook Pro Speakers', input: 'CoreAudio/MacBook Pro Microphone' });
  await refusedMic.choice.open();
  assert.equal(refusedMic.asked(), 1);
  assert.deepEqual(refusedMic.selects, []);
  assert.equal(refusedMic.choice.pending(), false);
  assert.equal(refusedMic.choice.waiting(), null);
  assert.deepEqual(refusedMic.notices.map((n) => n.reason), ['microphone']);
  assert.equal(refusedMic.notices[0]!.device, 'MacBook Pro Microphone');
  assert.deepEqual(refusedMic.saved, []);
  const granted = rig({ platform: 'mac', devices: MAC, microphone: true });
  granted.choice.start();
  await granted.choice.settled();
  await granted.choice.open();
  assert.equal(granted.asked(), 1);
  assert.deepEqual(granted.selects, [{ id: 'CoreAudio/MacBook Pro Speakers', inputId: 'CoreAudio/MacBook Pro Microphone' }]);
});

test('Windows and Linux never ask for the microphone', async () => {
  const r = rig({ microphone: false });
  r.choice.start();
  await r.choice.settled();
  await r.choice.open();
  assert.equal(r.asked(), 0);
  assert.equal(r.selects.length, 1);
  assert.equal(r.choice.waiting(), null);
});

test('kept() says whether a choice was kept, once the store answered', async () => {
  const fresh = rig();
  assert.equal(fresh.choice.kept(), null);
  fresh.choice.start();
  await fresh.choice.settled();
  assert.equal(fresh.choice.kept(), false);
  fresh.choice.keep({ output: SPEAKERS, input: MIC });
  assert.equal(fresh.choice.kept(), true);
  const kept = rig({ kept: { output: SPEAKERS, input: MIC } });
  kept.choice.start();
  await kept.choice.settled();
  assert.equal(kept.choice.kept(), true);
  assert.equal(ASIO.length > 0, true);
});

// m5c-ui-setup-complete (architecture spec, "Frontend", the device at connect):
// a selection carries the device's remembered rate and buffer size; the kept
// device is selected again when it runs at other values; a refused value is
// dropped with the device open (one more selection without the values); an
// open at another value than asked drops that value; SIANN's own selections
// carry the values and write nothing.

test('the kept device running at another buffer is selected with the remembered values; running at them, nothing is sent', async () => {
  const kept = { output: 'fake', input: 'fake' };
  const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', 'fake'), kept, settings: { fake: { sampleRate: 44100, bufferFrames: 128 } } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 44100, bufferFrames: 128 }]);
  assert.deepEqual([r.saved, r.settingsSaved, r.notices], [[], [], []]);
  // A reconnect finds it running at them: nothing.
  r.set({ connections: 2 });
  await r.choice.settled();
  assert.equal(r.selects.length, 1);
  const already = rig({ devices: ONLY_FAKE, status: statusOf('fake', 'fake', {}, { sampleRate: 44100, bufferFrames: 128 }), kept, settings: { fake: { sampleRate: 44100, bufferFrames: 128 } } });
  already.choice.start();
  await already.choice.settled();
  assert.deepEqual(already.selects, []);
  // The remembered values are what settingsOf answers.
  assert.deepEqual(already.choice.settingsOf('fake'), { sampleRate: 44100, bufferFrames: 128 });
  assert.deepEqual(already.choice.settingsOf('other'), {});
});

test('a remembered value the device refuses is dropped with the device open, through the store', async () => {
  const kept = { output: 'fake', input: 'fake' };
  const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', null), kept, settings: { fake: { bufferFrames: 2048 } }, refuse: (p) => (p.bufferFrames === 2048 ? refused('device_open_failed') : null) });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', bufferFrames: 2048 }, { id: 'fake', inputId: 'fake' }]);
  assert.equal(r.running(), 'fake');
  assert.deepEqual(r.settingsSaved, [['fake', null]]);
  assert.deepEqual(r.choice.settingsOf('fake'), {});
  assert.deepEqual(r.saved, [], 'the choice itself is not rewritten');
  // The next connection sends nothing more: the value is gone.
  r.set({ connections: 2 });
  await r.choice.settled();
  assert.equal(r.selects.length, 2);
});

test('refused with and without the values: the device is the cause, the values are kept and the device that ran returns with its own', async () => {
  const kept = { output: ASIO, input: ASIO };
  const settings = { [ASIO]: { bufferFrames: 64 }, [SPEAKERS]: { bufferFrames: 480 } };
  const r = rig({ kept, settings, refuse: (p) => (p.id === ASIO ? refused() : null) });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [
    { id: ASIO, inputId: ASIO, bufferFrames: 64 },
    { id: ASIO, inputId: ASIO },
    { id: ASIO, bufferFrames: 64 },
    { id: SPEAKERS, bufferFrames: 480 },
  ]);
  assert.deepEqual(r.settingsSaved, []);
  assert.deepEqual(r.notices.map((n) => [n.reason, n.role, n.used]), [['refused', 'output', 'Speakers (Realtek)']]);
  // Retry is the device choice: Studio Setup reads the values from the record again, as remembered.
  assert.deepEqual(r.notices[0]!.retry, { output: ASIO, input: ASIO });
});

test('a media code or the engine going away drops nothing', async () => {
  for (const code of ['media_missing', 'disconnected']) {
    const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', null), kept: { output: 'fake', input: 'fake' }, settings: { fake: { bufferFrames: 128 } }, refuse: () => refused(code) });
    r.choice.start();
    await r.choice.settled();
    assert.deepEqual(r.selects[0], { id: 'fake', inputId: 'fake', bufferFrames: 128 }, code);
    assert.ok(!r.selects.slice(1).some((p) => p.bufferFrames === undefined && p.inputId === 'fake'), `${code}: no retry without the values`);
    assert.deepEqual(r.settingsSaved, [], code);
  }
});

test('an open at another value than asked drops that value, so a reconnect sends nothing', async () => {
  const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', 'fake'), kept: { output: 'fake', input: 'fake' }, settings: { fake: { sampleRate: 44100, bufferFrames: 100 } }, rounds: () => 128 });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 44100, bufferFrames: 100 }]);
  assert.deepEqual(r.settingsSaved, [['fake', { sampleRate: 44100 }]]);
  r.set({ connections: 2 });
  await r.choice.settled();
  assert.equal(r.selects.length, 1);
});

test('the first start\'s selection carries the default device\'s remembered values and writes nothing', async () => {
  const r = rig({ settings: { [SPEAKERS]: { bufferFrames: 480 } }, rounds: () => 512 });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, [{ id: SPEAKERS, inputId: MIC, bufferFrames: 480 }]);
  assert.deepEqual([r.saved, r.settingsSaved], [[], []]);
  // A kept output that is missing: the fallback carries its values too, and writes nothing.
  const missing = rig({ kept: { output: 'ASIO/Gone', input: null }, settings: { [SPEAKERS]: { bufferFrames: 480 } }, refuse: (p) => (p.bufferFrames ? refused() : null) });
  missing.choice.start();
  await missing.choice.settled();
  assert.deepEqual(missing.selects[0], { id: SPEAKERS, inputId: MIC, bufferFrames: 480 });
  assert.deepEqual(missing.settingsSaved, []);
});

test('nothing is sent while recording, remembered values or not', async () => {
  const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', 'fake', { recording: true }), kept: { output: 'fake', input: 'fake' }, settings: { fake: { bufferFrames: 128 } } });
  r.choice.start();
  await r.choice.settled();
  assert.deepEqual(r.selects, []);
});

test('keepSettings writes through the store and is what the next selection carries', async () => {
  const r = rig({ devices: ONLY_FAKE, status: statusOf('fake', 'fake'), kept: { output: 'fake', input: 'fake' } });
  r.choice.start();
  await r.choice.settled();
  r.choice.keepSettings('fake', { bufferFrames: 512 });
  assert.deepEqual(r.settingsSaved, [['fake', { bufferFrames: 512 }]]);
  assert.deepEqual(r.choice.settingsOf('fake'), { bufferFrames: 512 });
  r.choice.keepSettings('fake', null);
  assert.deepEqual(r.choice.settingsOf('fake'), {});
});

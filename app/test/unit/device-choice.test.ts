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
  platform?: 'mac' | 'other';
  refuse?: (params: { id: string; inputId?: string }) => ProtocolError | null;
  // The engine opens the output, and no channel of the input.
  silent?: boolean;
  caps?: Capabilities;
}

function rig(options: Options = {}) {
  const selects: Array<Record<string, unknown>> = [];
  const saved: DeviceSelection[] = [];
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
      const chosen = params as { id: string; inputId?: string };
      const refusal = options.refuse?.(chosen);
      if (refusal) {
        status = NO_DEVICE;
        throw refusal;
      }
      status = statusOf(chosen.id, options.silent ? null : (chosen.inputId ?? null));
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
  const choice = new DeviceChoice({
    client: client as never,
    store: { load: async () => options.kept ?? null, save: (next) => void saved.push(next) },
    platform: options.platform ?? 'other',
    onNotice: (notice) => notices.push(notice),
    onCheck: () => void (checks += 1),
    onOpening: (on) => opening.push(on),
    refresh: async () => void (refreshed += 1),
  });
  return {
    choice,
    selects,
    saved,
    notices,
    opening,
    refreshed: () => refreshed,
    checks: () => checks,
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

// The toast store (m5-ui-connection; UI redesign spec 1.6 and 4.5 C8):
// framework-free, with the auto-dismiss on an injected scheduler (no timers,
// no wall clock). A reconnect of the connection phase pushes the catalog's
// "reconnected" message with the recovered revision, in the UI locale.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { reconnectedMessage } from '../../src/renderer/i18n/messages';
import type { Locale } from '../../src/renderer/i18n/locale';
import type { PhaseState } from '../../src/renderer/model/connection-phase';
import { translator } from '../../src/renderer/i18n/t';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { announceDeviceChanges, announceReconnects, TOAST_MS, ToastStore } from '../../src/renderer/shell/toast-store';

class FakeScheduler {
  readonly timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  readonly schedule = (fn: () => void, ms: number): (() => void) => {
    const timer = { fn, ms, cancelled: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  live() {
    return this.timers.filter((t) => !t.cancelled);
  }
  fireAll(): void {
    for (const timer of this.live()) {
      timer.cancelled = true;
      timer.fn();
    }
  }
}

test('push shows a toast, dismiss removes it and cancels its timer', () => {
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule });
  let notified = 0;
  store.subscribe(() => (notified += 1));
  const a = store.push('first');
  const b = store.push('second');
  assert.notEqual(a, b);
  assert.deepEqual(
    store.getSnapshot().map((t) => t.text),
    ['first', 'second'],
  );
  assert.equal(scheduler.live().length, 2);
  assert.ok(scheduler.live().every((t) => t.ms === TOAST_MS));
  store.dismiss(a);
  assert.deepEqual(
    store.getSnapshot().map((t) => t.text),
    ['second'],
  );
  assert.equal(scheduler.live().length, 1, "the dismissed toast's timer is cancelled");
  // Dismissing twice is harmless.
  store.dismiss(a);
  assert.equal(notified, 3);
});

test('a toast dismisses itself when its time is up', () => {
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule, durationMs: 1234 });
  store.push('gone soon');
  assert.equal(scheduler.live()[0]!.ms, 1234);
  const snapshot = store.getSnapshot();
  assert.equal(store.getSnapshot(), snapshot, 'the snapshot is stable between changes');
  scheduler.fireAll();
  assert.deepEqual(store.getSnapshot(), []);
});

// m5c-ui-device-choice: the start-up notice's way into Studio Setup.
test('a toast can carry one action, which runs and dismisses it', () => {
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule });
  let ran = 0;
  store.push('plain');
  const id = store.push('missing', undefined, { label: () => 'Studio Setup', run: () => (ran += 1) });
  assert.deepEqual(store.getSnapshot().map((t) => t.action?.label('en')), [undefined, 'Studio Setup']);
  store.act(id);
  assert.equal(ran, 1);
  assert.deepEqual(store.getSnapshot().map((t) => t.text), ['plain']);
  store.act(id);
  assert.equal(ran, 1, 'a toast that went runs nothing');
});

class FakePhases {
  state: PhaseState = { phase: 'starting', connectedBefore: false, pending: null, reconnect: null };
  readonly listeners = new Set<() => void>();
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  set(state: PhaseState): void {
    this.state = state;
    for (const l of [...this.listeners]) l();
  }
}

for (const [locale, expected] of [
  ['en', 'Reconnected at r42'],
  ['zh-Hant', '已在 r42 重新連線'],
  ['zh-Hans', '已在 r42 重新连接'],
] as const) {
  test(`a reconnect pushes the reconnected message with the recovered revision (${locale})`, () => {
    const scheduler = new FakeScheduler();
    const store = new ToastStore({ schedule: scheduler.schedule });
    const phases = new FakePhases();
    const off = announceReconnects(phases, store, (revision) => reconnectedMessage(locale as Locale, { revision }));
    // The first connection announces nothing.
    phases.set({ phase: 'online', connectedBefore: true, pending: null, reconnect: null });
    assert.deepEqual(store.getSnapshot(), []);
    phases.set({ phase: 'offline', connectedBefore: true, pending: null, reconnect: null });
    phases.set({ phase: 'online', connectedBefore: true, pending: null, reconnect: { revision: 'r42', count: 1 } });
    assert.deepEqual(
      store.getSnapshot().map((t) => t.text),
      [expected],
    );
    // The same reconnect seen again (another phase notification) is not repeated.
    phases.set({ ...phases.state });
    assert.equal(store.getSnapshot().length, 1);
    off();
    assert.equal(phases.listeners.size, 0);
  });
}

// m5c-ui-status-first-run (UI redesign 11.1; audio-setup report, module 4): a
// device lost while it ran, and its return, each raise one toast with a Studio
// Setup button, worded in the UI locale and re-worded on a language switch.
test('a device lost while it ran and its return each raise one toast with a Studio Setup button', () => {
  const scheduler = new FakeScheduler();
  const toasts = new ToastStore({ schedule: scheduler.schedule });
  const listeners = new Set<() => void>();
  let snapshot = parseEngineStatus({ device: { id: 'ASIO/Scarlett 4i4', sampleRate: 48000, bufferFrames: 128, inputLatencyFrames: 128, outputLatencyFrames: 128 }, xruns: '0' });
  const status = { getSnapshot: () => snapshot, subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)) };
  const devices = { getSnapshot: () => ({ devices: parseDevices({ devices: [{ id: 'ASIO/Scarlett 4i4', type: 'ASIO', name: 'Scarlett 4i4', current: true }] }), last: null }), subscribe: () => () => undefined };
  let opened = 0;
  let locale: Locale = 'en';
  announceDeviceChanges(status, devices, toasts, { locale: () => locale, openSetup: () => (opened += 1) });
  const set = (value: unknown) => {
    snapshot = parseEngineStatus(value);
    for (const listener of [...listeners]) listener();
  };
  const t = translator('en');
  set({ device: null, deviceError: { code: 'device_lost', message: 'gone' }, xruns: '0' });
  assert.equal(toasts.getSnapshot().length, 1);
  const lost = toasts.getSnapshot()[0]!;
  assert.equal(lost.text, t('setup.toast.lost', { device: 'Scarlett 4i4' }));
  assert.equal(lost.reword?.('zh-Hant'), translator('zh-Hant')('setup.toast.lost', { device: 'Scarlett 4i4' }));
  assert.equal(lost.action?.label('en'), t('setup.title'));
  assert.ok(!lost.text.includes('device_lost'));
  // Still lost, polled again: nothing more.
  set({ device: null, deviceError: { code: 'device_lost', message: 'gone' }, xruns: '1' });
  assert.equal(toasts.getSnapshot().length, 1);
  set({ device: { id: 'ASIO/Scarlett 4i4', sampleRate: 48000, bufferFrames: 128, inputLatencyFrames: 128, outputLatencyFrames: 128 }, xruns: '0' });
  assert.equal(toasts.getSnapshot().length, 2);
  const back = toasts.getSnapshot()[1]!;
  assert.equal(back.text, t('setup.toast.back', { device: 'Scarlett 4i4' }));
  toasts.act(back.id);
  assert.equal(opened, 1);
  // A device that never ran (cannot open) and the engine going away raise none.
  locale = 'zh-Hant';
  set({ device: null, deviceError: { code: 'device_open_failed', message: 'held' }, xruns: '0' });
  snapshot = null;
  for (const listener of [...listeners]) listener();
  assert.equal(toasts.getSnapshot().length, 1);
});

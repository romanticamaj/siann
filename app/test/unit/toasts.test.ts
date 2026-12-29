// The toast store (m5-ui-connection; UI redesign spec 1.6 and 4.5 C8):
// framework-free, with the auto-dismiss on an injected scheduler (no timers,
// no wall clock). A reconnect of the connection phase pushes the catalog's
// "reconnected" message with the recovered revision, in the UI locale.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Locale } from '../../src/renderer/i18n/locale';
import type { PhaseState } from '../../src/renderer/model/connection-phase';
import { translator } from '../../src/renderer/i18n/t';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { announceDeviceChanges, announceReconnects, HISTORY_MAX, MAX_TOASTS, TOAST_MS, ToastStore } from '../../src/renderer/shell/toast-store';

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
  const id = store.push('missing', undefined, { action: { label: () => 'Studio Setup', run: () => (ran += 1) } });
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

// m5c-ui-feedback-window (UI redesign 11.1, 4.5 C8): a reconnect raises one
// done message that says the engine is back and whether the project is where
// the window last saw it, in the UI locale, reworded on a language switch,
// and never with a revision number (that is in About's diagnostics).
class FakeModel {
  revision: string | null = null;
  readonly listeners = new Set<() => void>();
  getSnapshot = () => (this.revision === null ? null : { revision: this.revision });
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  set(revision: string): void {
    this.revision = revision;
    for (const l of [...this.listeners]) l();
  }
}

for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
  test(`a reconnect raises a done message: back where it was, or back with the last change missing (${locale})`, () => {
    const scheduler = new FakeScheduler();
    const store = new ToastStore({ schedule: scheduler.schedule });
    const phases = new FakePhases();
    const model = new FakeModel();
    const t = translator(locale);
    const off = announceReconnects(phases, store, { model, locale: () => locale });
    // The first connection announces nothing.
    phases.set({ phase: 'online', connectedBefore: true, pending: null, reconnect: null });
    model.set('r41');
    model.set('r42');
    assert.deepEqual(store.getSnapshot(), []);
    phases.set({ phase: 'offline', connectedBefore: true, pending: null, reconnect: null });
    phases.set({ phase: 'online', connectedBefore: true, pending: null, reconnect: { revision: 'r42', count: 1 } });
    assert.deepEqual(store.getSnapshot().map((m) => [m.kind, m.text]), [['done', t('toast.engineBack')]]);
    assert.equal(store.getSnapshot()[0]!.reword?.('en'), translator('en')('toast.engineBack'));
    assert.ok(!/r42/.test(store.getSnapshot()[0]!.text), 'no revision number');
    // The same reconnect seen again (another phase notification) is not repeated.
    phases.set({ ...phases.state });
    assert.equal(store.getSnapshot().length, 1);
    // The window had seen r43, the engine came back at r42: the last change may be missing.
    model.set('r43');
    phases.set({ phase: 'offline', connectedBefore: true, pending: null, reconnect: phases.state.reconnect });
    model.set('r42');
    phases.set({ phase: 'online', connectedBefore: true, pending: null, reconnect: { revision: 'r42', count: 2 } });
    assert.deepEqual(store.getSnapshot().map((m) => [m.kind, m.text]).at(-1), ['notice', t('toast.engineBackMoved')]);
    off();
    assert.equal(phases.listeners.size, 0);
    assert.equal(model.listeners.size, 0);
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

// m5c-ui-feedback-window (UI redesign 11.1; mix-ai report, section 8, 8A):
// four kinds; an error has no timer and stays until it is closed; the others
// leave after 8 s; at most four show, the oldest that is not an error leaving
// first and errors past four folded into one line; every message goes to the
// history (the last 50, newest first, with its kind and time); the history's
// unread count resets when the list opens.

class Clock {
  ms = Date.UTC(2026, 11, 29, 6, 30, 0);
  now = () => this.ms;
}

test('a message has one of four kinds, notice when none is given', () => {
  const store = new ToastStore({ schedule: new FakeScheduler().schedule });
  store.push('plain');
  for (const kind of ['assistant', 'done', 'notice', 'error'] as const) store.push(kind, undefined, { kind });
  assert.deepEqual(store.getSnapshot().map((m) => m.kind).slice(-4), ['assistant', 'done', 'notice', 'error']);
  assert.equal(store.getHistory().entries.at(-1)!.kind, 'notice');
});

test('an error has no timer and survives durationMs; the other kinds leave after 8 s', () => {
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule });
  assert.equal(TOAST_MS, 8000);
  store.push('refused', undefined, { kind: 'error', detail: 'invalid_params' });
  assert.equal(scheduler.live().length, 0, 'no timer for an error');
  store.push('done', undefined, { kind: 'done' });
  store.push('heads up', undefined, { kind: 'notice' });
  store.push('a plan', undefined, { kind: 'assistant' });
  assert.deepEqual(scheduler.live().map((s) => s.ms), [8000, 8000, 8000]);
  scheduler.fireAll();
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['refused']);
  assert.equal(store.getSnapshot()[0]!.detail, 'invalid_params');
  store.dismiss(store.getSnapshot()[0]!.id);
  assert.deepEqual(store.getSnapshot(), []);
});

test('at most four show: the oldest that is not an error leaves first', () => {
  assert.equal(MAX_TOASTS, 4);
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule });
  store.push('e1', undefined, { kind: 'error' });
  store.push('d1', undefined, { kind: 'done' });
  store.push('e2', undefined, { kind: 'error' });
  store.push('n1', undefined, { kind: 'notice' });
  store.push('d2', undefined, { kind: 'done' });
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['e1', 'e2', 'n1', 'd2']);
  assert.equal(store.getFolded(), 0);
  store.push('a1', undefined, { kind: 'assistant' });
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['e1', 'e2', 'd2', 'a1']);
  // The timers of the messages that left are cancelled.
  assert.equal(scheduler.live().length, 2);
});

test('errors past four fold into one line; a closed one lets the next show', () => {
  const store = new ToastStore({ schedule: new FakeScheduler().schedule });
  for (const n of [1, 2, 3, 4, 5, 6]) store.push(`e${n}`, undefined, { kind: 'error' });
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['e3', 'e4', 'e5', 'e6']);
  assert.equal(store.getFolded(), 2);
  // A done message still shows (it is newest), and one more error folds.
  store.push('d', undefined, { kind: 'done' });
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['e4', 'e5', 'e6', 'd']);
  assert.equal(store.getFolded(), 3);
  store.dismiss(store.getSnapshot()[0]!.id);
  assert.deepEqual(store.getSnapshot().map((m) => m.text), ['e3', 'e5', 'e6', 'd']);
  assert.equal(store.getFolded(), 2);
});

test('every message lands in the history: the last 50, newest first, with its kind and the injected time', () => {
  const clock = new Clock();
  const scheduler = new FakeScheduler();
  const store = new ToastStore({ schedule: scheduler.schedule, now: clock.now });
  assert.equal(HISTORY_MAX, 50);
  store.push('first', undefined, { kind: 'done' });
  clock.ms += 60_000;
  store.push('second', undefined, { kind: 'error' });
  scheduler.fireAll();
  store.dismiss(store.getSnapshot()[0]!.id);
  const history = store.getHistory();
  assert.deepEqual(history.entries.map((e) => [e.text, e.kind, e.at]), [
    ['second', 'error', clock.ms],
    ['first', 'done', clock.ms - 60_000],
  ]);
  for (let n = 0; n < 60; n += 1) store.push(`m${n}`);
  assert.equal(store.getHistory().entries.length, 50);
  assert.equal(store.getHistory().entries[0]!.text, 'm59');
  assert.equal(store.getHistory().entries.at(-1)!.text, 'm10');
});

test('the history keeps the reword, so a language switch rewords it', () => {
  const store = new ToastStore({ schedule: new FakeScheduler().schedule });
  const line = (locale: Locale) => translator(locale)('toast.engineBack');
  store.push(line('en'), line, { kind: 'done', detail: (locale: Locale) => translator(locale)('toast.detailsInAbout') });
  const entry = store.getHistory().entries[0]!;
  assert.equal(entry.reword?.('zh-Hant'), translator('zh-Hant')('toast.engineBack'));
  assert.equal(typeof entry.detail === 'function' ? entry.detail('zh-Hans') : entry.detail, translator('zh-Hans')('toast.detailsInAbout'));
});

test("the history's unread count counts the messages since the list was last opened, and opening resets it", () => {
  const store = new ToastStore({ schedule: new FakeScheduler().schedule });
  assert.equal(store.getHistory().unread, 0);
  store.push('a');
  store.push('b', undefined, { kind: 'error' });
  assert.equal(store.getHistory().unread, 2);
  const before = store.getHistory();
  assert.equal(store.getHistory(), before, 'the history snapshot is stable between changes');
  store.openList();
  assert.equal(store.isListOpen(), true);
  assert.equal(store.getHistory().unread, 0);
  // A message raised while the list is open is read.
  store.push('c');
  assert.equal(store.getHistory().unread, 0);
  store.closeList();
  assert.equal(store.isListOpen(), false);
  store.push('d');
  assert.equal(store.getHistory().unread, 1);
});

test('an action can be dropped from a message that keeps its sentence', () => {
  const store = new ToastStore({ schedule: new FakeScheduler().schedule });
  const id = store.push('Removed', undefined, { kind: 'done', action: { label: () => 'Undo', run: () => undefined } });
  store.dropAction(id);
  assert.equal(store.getSnapshot()[0]!.action, undefined);
  assert.equal(store.getSnapshot()[0]!.text, 'Removed');
});

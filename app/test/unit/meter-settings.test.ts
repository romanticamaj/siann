// The Meter tab's settings (m5c-ui-media-meter; UI redesign 11.1, "The Meter
// tab" (a), (b), (d)): the loudness target (-14, -16 or -23 LUFS, -14 by
// default), reset when playback starts (on by default) and the peak hold
// (1.5 s, or until reset), kept on this computer in localStorage under
// siann.meter.v1 and never sent to the engine. A bad or missing value falls
// back to its default, field by field.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_METER_SETTINGS, METER_KEY, MeterSettingsStore, parseMeterSettings, serialiseMeterSettings, TARGETS } from '../../src/renderer/model/meter-settings';

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

test('the defaults: -14 LUFS, reset on play on, the timed hold', () => {
  assert.equal(METER_KEY, 'siann.meter.v1');
  assert.deepEqual(DEFAULT_METER_SETTINGS, { target: -14, resetOnPlay: true, hold: 'timed' });
  assert.deepEqual(TARGETS, [-14, -16, -23]);
  assert.deepEqual(parseMeterSettings(null), DEFAULT_METER_SETTINGS);
});

test('parse and serialise round-trip; bad values fall back field by field', () => {
  const kept = { target: -23, resetOnPlay: false, hold: 'reset' } as const;
  assert.deepEqual(parseMeterSettings(serialiseMeterSettings(kept)), kept);
  assert.deepEqual(JSON.parse(serialiseMeterSettings(kept)), { target: -23, resetOnPlay: false, hold: 'reset' });
  assert.deepEqual(parseMeterSettings('{'), DEFAULT_METER_SETTINGS);
  assert.deepEqual(parseMeterSettings('[]'), DEFAULT_METER_SETTINGS);
  assert.deepEqual(parseMeterSettings(JSON.stringify({ target: -18, resetOnPlay: 'no', hold: 2 })), DEFAULT_METER_SETTINGS);
  assert.deepEqual(parseMeterSettings(JSON.stringify({ target: -16 })), { ...DEFAULT_METER_SETTINGS, target: -16 });
  assert.deepEqual(parseMeterSettings(JSON.stringify({ hold: 'reset', resetOnPlay: false })), { target: -14, resetOnPlay: false, hold: 'reset' });
});

test('the store reads the storage once, writes every change and notifies', () => {
  const storage = new MemoryStorage();
  storage.setItem(METER_KEY, JSON.stringify({ target: -16, resetOnPlay: true, hold: 'timed' }));
  const store = new MeterSettingsStore(storage);
  assert.equal(store.getSnapshot().target, -16);
  let calls = 0;
  const off = store.subscribe(() => (calls += 1));
  store.set({ target: -23 });
  store.set({ hold: 'reset' });
  assert.equal(calls, 2);
  assert.deepEqual(JSON.parse(storage.getItem(METER_KEY)!), { target: -23, resetOnPlay: true, hold: 'reset' });
  const before = store.getSnapshot();
  store.set({ target: -23 });
  assert.equal(store.getSnapshot(), before, 'an unchanged value keeps the snapshot');
  assert.equal(calls, 2);
  off();
  // Without storage (a plain tab with it blocked) the defaults hold in memory.
  const bare = new MeterSettingsStore(null);
  bare.set({ resetOnPlay: false });
  assert.equal(bare.getSnapshot().resetOnPlay, false);
});

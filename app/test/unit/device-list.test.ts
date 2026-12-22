// The device list (m5c-ui-status-first-run; architecture spec, "Frontend",
// "The device list"; Protocol v0 item 39): engine.devices read at each
// connection, again at every engine.devices_changed (which also reads
// engine.status again) and on demand; nothing is kept from an earlier
// connection, and an answer that comes back after the connection changed is
// dropped. The last entry the engine marked current is remembered, so a lost
// device keeps its name once it leaves the list.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DeviceListStore } from '../../src/renderer/model/device-list';
import { FAKE, row, SHARED } from './support/devices';

class FakeClient {
  state = { status: 'disconnected' as 'connecting' | 'connected' | 'disconnected', connections: 0, capabilities: { methods: ['engine.devices'], features: {} } as { methods: string[]; features: Record<string, unknown> } | null };
  readonly listeners = new Set<() => void>();
  readonly events = new Map<string, Set<() => void>>();
  readonly pending: Array<{ method: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];

  getState() {
    return this.state;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onEvent(type: string, listener: () => void) {
    if (!this.events.has(type)) this.events.set(type, new Set());
    this.events.get(type)!.add(listener);
    return () => this.events.get(type)!.delete(listener);
  }
  request(method: string): Promise<unknown> {
    return new Promise((resolve, reject) => this.pending.push({ method, resolve, reject }));
  }
  connect(): void {
    this.state = { ...this.state, status: 'connected', connections: this.state.connections + 1 };
    for (const listener of [...this.listeners]) listener();
  }
  drop(): void {
    this.state = { ...this.state, status: 'disconnected' };
    for (const listener of [...this.listeners]) listener();
  }
  emit(type: string): void {
    for (const listener of [...(this.events.get(type) ?? [])]) listener();
  }
  answer(rows: unknown[]): void {
    const next = this.pending.shift();
    assert.ok(next, 'a request is waiting');
    assert.equal(next.method, 'engine.devices');
    next.resolve({ devices: rows });
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the list is read at connect, again on engine.devices_changed with engine.status, and forgotten while disconnected', async () => {
  const client = new FakeClient();
  let refreshed = 0;
  const store = new DeviceListStore({ client, onChanged: () => (refreshed += 1) });
  let notified = 0;
  store.subscribe(() => (notified += 1));
  assert.equal(store.getSnapshot().devices, null);
  assert.equal(client.pending.length, 0, 'nothing is asked before a connection');

  client.connect();
  assert.equal(client.pending.length, 1);
  client.answer([FAKE({ current: true })]);
  await settle();
  assert.deepEqual(store.getSnapshot().devices?.map((d) => d.id), ['fake']);
  assert.equal(store.getSnapshot().last?.id, 'fake');
  assert.ok(notified > 0);

  client.emit('engine.devices_changed');
  assert.equal(client.pending.length, 1, 'the event reads the list again');
  client.answer([FAKE({ current: true }), row(SHARED, 'Speakers (Realtek)')]);
  await settle();
  assert.deepEqual(store.getSnapshot().devices?.map((d) => d.id), ['fake', `${SHARED}/Speakers (Realtek)`]);
  assert.equal(refreshed, 1, 'and engine.status');

  // On demand.
  const asked = store.refresh();
  client.answer([row(SHARED, 'Speakers (Realtek)')]);
  assert.deepEqual((await asked)?.map((d) => d.id), [`${SHARED}/Speakers (Realtek)`]);
  // The last current entry stays known after it left the list.
  assert.equal(store.getSnapshot().last?.id, 'fake');

  client.drop();
  assert.equal(store.getSnapshot().devices, null);
  store.destroy();
});

test('a reconnect reads the list again, and an answer from the earlier connection is dropped', async () => {
  const client = new FakeClient();
  const store = new DeviceListStore({ client });
  client.connect();
  const early = client.pending.shift()!;
  client.drop();
  client.connect();
  assert.equal(client.pending.length, 1, 'the new connection asks again');
  early.resolve({ devices: [row('ASIO', 'Old')] });
  await settle();
  assert.equal(store.getSnapshot().devices, null, 'the earlier connection\'s answer is not taken');
  client.answer([FAKE({ current: true })]);
  await settle();
  assert.deepEqual(store.getSnapshot().devices?.map((d) => d.id), ['fake']);
  // Of two reads, the later answer wins even when the earlier comes back last.
  void store.refresh();
  void store.refresh();
  const [first, second] = client.pending.splice(0, 2);
  second!.resolve({ devices: [row('ASIO', 'New')] });
  await settle();
  first!.resolve({ devices: [row('ASIO', 'Stale')] });
  await settle();
  assert.deepEqual(store.getSnapshot().devices?.map((d) => d.id), ['ASIO/New']);
  store.destroy();
});

test('an engine that does not list engine.devices is never asked, and a failed read keeps the list', async () => {
  const client = new FakeClient();
  client.state.capabilities = { methods: ['engine.status'], features: {} };
  const store = new DeviceListStore({ client });
  client.connect();
  assert.equal(client.pending.length, 0);
  client.state.capabilities = { methods: ['engine.devices'], features: {} };
  client.drop();
  client.connect();
  client.answer([FAKE({ current: true })]);
  await settle();
  const asked = store.refresh();
  client.pending.shift()!.reject(new Error('disconnected'));
  assert.equal(await asked, null);
  assert.deepEqual(store.getSnapshot().devices?.map((d) => d.id), ['fake']);
  store.destroy();
});

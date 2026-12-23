// The main output pair (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
// levels", the main output; architecture spec, "Frontend"): the engine keeps
// the pair it plays the master on (mainOutput.wanted) only while its process
// lives, so after each device open whose kept pair differs from it the app
// sends that pair once with engine.set_main_output. Not when they are equal,
// not to an engine without features.mainOutput. The mark is on the pair that
// plays (mainOutput.first), which differs from wanted while the engine falls
// back to 1/2. Choosing a pair sends it and keeps it for that device only.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseEngineStatus, type EngineStatus } from '../../src/renderer/model/engine-status';
import { IoNamesStore } from '../../src/renderer/model/io-names-store';
import { MainOutputKeeper, mainPair } from '../../src/renderer/model/main-output';
import type { IoEntry } from '../../src/renderer/model/io-names';
import { IO_CAPS, IoClient, settle } from './support/io-client';

function source<V>(value: V) {
  const listeners = new Set<() => void>();
  return {
    value,
    getSnapshot: () => value,
    subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    set(next: V) {
      value = next;
      this.value = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

const statusOf = (id: string, first: number, wanted: number, outputChannels = 4): EngineStatus =>
  parseEngineStatus({ device: { id, sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 0, outputLatencyFrames: 0, outputChannels, mainOutput: { first, wanted } }, xruns: '0' })!;

function rig(kept: Record<string, IoEntry>, status: EngineStatus | null, caps = IO_CAPS) {
  const client = new IoClient(caps);
  const statusSource = source<EngineStatus | null>(status);
  const list = source({ devices: null, last: null });
  const keeps: Array<[string, IoEntry | null]> = [];
  const names = new IoNamesStore({
    status: statusSource,
    list,
    bridge: { load: async () => kept, keep: async (id, entry) => void keeps.push([id, entry]) },
  });
  const keeper = new MainOutputKeeper({ client, status: statusSource, names });
  return { client, statusSource, names, keeper, keeps };
}

const sets = (client: IoClient) => client.of('engine.set_main_output').map((s) => s.params.first);

test('the kept pair is sent once after the device opens when it differs from wanted', async () => {
  const { client, statusSource } = rig({ fake: { outputs: { names: {}, main: 2 } } }, statusOf('fake', 0, 0));
  await settle();
  await settle();
  assert.deepEqual(sets(client), [2]);
  // The engine answers; the next status says so; nothing more is sent.
  statusSource.set(statusOf('fake', 2, 2));
  await settle();
  assert.deepEqual(sets(client), [2]);
  // The same device on the same connection: once only, even if wanted moved back.
  statusSource.set(statusOf('fake', 0, 0));
  await settle();
  assert.deepEqual(sets(client), [2]);
  // A new connection is a new open: once more.
  client.reconnect();
  await settle();
  assert.deepEqual(sets(client), [2, 2]);
});

test('nothing is sent when the kept pair equals wanted, when nothing is kept and wanted is 1/2, or without features.mainOutput', async () => {
  for (const [kept, status, caps] of [
    [{ fake: { outputs: { names: {}, main: 2 } } }, statusOf('fake', 2, 2), IO_CAPS],
    [{}, statusOf('fake', 0, 0), IO_CAPS],
    [{ other: { outputs: { names: {}, main: 2 } } }, statusOf('fake', 0, 0), IO_CAPS],
    [{ fake: { outputs: { names: {}, main: 2 } } }, statusOf('fake', 0, 0), { ...IO_CAPS, features: {} }],
  ] as const) {
    const { client } = rig(kept as Record<string, IoEntry>, status, caps);
    await settle();
    await settle();
    assert.deepEqual(sets(client), [], JSON.stringify(kept));
  }
});

test('a device with no kept pair counts as 1/2: wanted carried over from another device is sent back to 0', async () => {
  // Device A keeps 3/4 and the engine plays it; B keeps nothing.
  const { client, statusSource } = rig({ fake: { outputs: { names: {}, main: 2 } } }, statusOf('fake', 2, 2));
  await settle();
  assert.deepEqual(sets(client), []);
  // engine.select_device keeps wanted, so B opens on 3/4.
  statusSource.set(statusOf('ASIO/B', 2, 2, 8));
  await settle();
  assert.deepEqual(sets(client), [0]);
  // Back to A: its own pair once more.
  statusSource.set(statusOf('fake', 0, 0));
  await settle();
  assert.deepEqual(sets(client), [0, 2]);
});

test('another device opened: its own kept pair is sent', async () => {
  const { client, statusSource } = rig({ fake: { outputs: { names: {}, main: 2 } }, 'ASIO/X': { outputs: { names: {}, main: 4 } } }, statusOf('fake', 2, 2));
  await settle();
  assert.deepEqual(sets(client), []);
  statusSource.set(statusOf('ASIO/X', 0, 0, 8));
  await settle();
  assert.deepEqual(sets(client), [4]);
});

test('the mark is on the pair that plays: first, which is 1/2 while the engine falls back', () => {
  assert.equal(mainPair(statusOf('fake', 0, 2)), 0);
  assert.equal(mainPair(statusOf('fake', 2, 2)), 2);
  // An engine without mainOutput: no mark.
  assert.equal(mainPair(parseEngineStatus({ device: { id: 'fake', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 0, outputLatencyFrames: 0 }, xruns: '0' })), null);
  assert.equal(mainPair(null), null);
});

test('choosing a pair sends it and keeps it for that device only', async () => {
  const { client, keeper, keeps, names } = rig({ 'ASIO/X': { outputs: { names: {}, main: 4 } } }, statusOf('fake', 0, 0));
  await settle();
  client.answers['engine.set_main_output'] = { mainOutput: { first: 2, wanted: 2 } };
  assert.equal(await keeper.choose(2), true);
  assert.deepEqual(sets(client), [2]);
  assert.deepEqual(keeps, [['fake', { outputs: { names: {}, main: 2 } }]]);
  assert.equal(names.getSnapshot().outputs?.main, 2);
  // A refusal keeps nothing.
  client.answers['engine.set_main_output'] = new Error('invalid_params');
  assert.equal(await keeper.choose(6), false);
  assert.equal(keeps.length, 1);
});

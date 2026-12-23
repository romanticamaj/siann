// Levels without arming (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
// levels", levels only while shown; architecture spec, "Frontend"): one
// counted asker of engine.input_meters. Studio Setup's input rows, an open
// input menu and the record-path input card each hold it while they show;
// {enabled: true} goes with the first holder and {enabled: false} with the
// last, it asks again after a reconnect while one still holds it, it sends
// nothing to an engine without features.inputMeters, and a refusal is
// swallowed (the bars stay idle).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { InputLevels } from '../../src/renderer/model/input-levels';
import { IO_CAPS, IoClient, settle } from './support/io-client';

const enabled = (client: IoClient) => client.of('engine.input_meters').map((s) => s.params.enabled);

test('the first holder asks with enabled true, the last release with enabled false; holders between send nothing', async () => {
  const client = new IoClient(IO_CAPS);
  const levels = new InputLevels({ client });
  const setup = levels.hold();
  const menu = levels.hold();
  await settle();
  assert.deepEqual(enabled(client), [true]);
  setup();
  await settle();
  assert.deepEqual(enabled(client), [true]);
  menu();
  await settle();
  assert.deepEqual(enabled(client), [true, false]);
  // A release called twice counts once.
  menu();
  await settle();
  assert.deepEqual(enabled(client), [true, false]);
  assert.equal(levels.held(), false);
});

test('nothing is sent to an engine without features.inputMeters or without the method, nor while disconnected', async () => {
  for (const caps of [{ ...IO_CAPS, features: {} }, { ...IO_CAPS, methods: ['engine.status'] }, null]) {
    const client = new IoClient(caps);
    const levels = new InputLevels({ client });
    levels.hold()();
    await settle();
    assert.deepEqual(client.sent, [], JSON.stringify(caps));
  }
  const offline = new IoClient(IO_CAPS, false);
  const levels = new InputLevels({ client: offline });
  const release = levels.hold();
  await settle();
  assert.deepEqual(offline.sent, []);
  // It asks once the connection comes, while still held.
  offline.set({ status: 'connected', connections: 1 });
  await settle();
  assert.deepEqual(enabled(offline), [true]);
  release();
  await settle();
  assert.deepEqual(enabled(offline), [true, false]);
});

test('a reconnect while held asks again: the engine counts per connection', async () => {
  const client = new IoClient(IO_CAPS);
  const levels = new InputLevels({ client });
  const release = levels.hold();
  await settle();
  client.reconnect();
  await settle();
  assert.deepEqual(enabled(client), [true, true]);
  // A state change without a new connection asks nothing more.
  client.set({});
  await settle();
  assert.deepEqual(enabled(client), [true, true]);
  release();
  await settle();
  assert.deepEqual(enabled(client), [true, true, false]);
  // Released: a reconnect asks nothing.
  client.reconnect();
  await settle();
  assert.deepEqual(enabled(client), [true, true, false]);
});

test('a refusal is swallowed: no throw, no retry, and the release still sends false', async () => {
  const client = new IoClient(IO_CAPS);
  client.answers['engine.input_meters'] = new Error('invalid_state');
  const levels = new InputLevels({ client });
  const release = levels.hold();
  await settle();
  release();
  await settle();
  assert.deepEqual(enabled(client), [true, false]);
});

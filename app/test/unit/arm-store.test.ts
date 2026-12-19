// The arm state (m6a-ui-automation; protocol-automation-v0.md): ArmStore reads
// automation.arm_state at each connection and sync, follows automation.armed
// (the whole state, whoever armed), drops an arm_state answer older than an
// event, is empty while the engine is away and after a session is opened, and
// reports an automation.pass_ended that committed nothing once. The real
// SessionClient against a fake socket.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { refusalLine } from '../../src/renderer/i18n/errors';
import { ArmStore, parseArmState, passRefusalLine, type PassEnded } from '../../src/renderer/model/arm-store';
import { SessionClient } from '../../src/renderer/model/session-client';
import { FakeScheduler, FakeSocket, settle, until, type Message } from './support/fakes';
import { sequence } from './support/sequence';

const ENDPOINT = { port: 4100, token: 'tok' };
const SEQUENCE = sequence();
const SYNC = SEQUENCE.sync;
const BASE = Number(SEQUENCE.base.seq);
const SESSION = SEQUENCE.sessionId;
const GAIN = { target: { ref: 'track:trk_1', param: 'gain' }, mode: 'touch', trim: false };
const PAN = { target: { ref: 'track:trk_1', param: 'pan' }, mode: 'latch', trim: true };

interface Engine {
  armed: unknown[];
  hold: boolean;
  held: Message[];
  methods?: string[];
}

function connect(engine: Engine) {
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const client = new SessionClient({
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      socket.handler = (message) => {
        if (message.type === 'auth') {
          socket.deliver({ type: 'auth', ok: true, sessionId: SESSION, revision: SEQUENCE.base.revision, seq: SEQUENCE.base.seq });
          return;
        }
        const reply = (result: unknown) => socket.deliver({ requestId: message.requestId, ok: true, result });
        if (message.method === 'engine.capabilities') reply({ methods: engine.methods ?? ['automation.arm', 'automation.arm_state', 'session.sync'], features: {} });
        else if (message.method === 'session.sync') {
          const cursor = message.params?.cursor;
          reply(cursor === undefined ? SYNC[0] : SYNC[SYNC.findIndex((c) => c.next === cursor) + 1]);
        } else if (message.method === 'automation.arm_state') {
          if (engine.hold) engine.held.push(message);
          else reply({ armed: engine.armed });
        }
      };
      sockets.push(socket);
      queueMicrotask(() => socket.onopen?.());
      return socket;
    },
    currentEndpoint: async () => ENDPOINT,
    schedule: scheduler.schedule,
  });
  const refused: PassEnded[] = [];
  const store = new ArmStore(client, { onPassRefused: (pass) => refused.push(pass) });
  client.connect(ENDPOINT);
  return { client, store, refused, scheduler, socket: () => sockets[sockets.length - 1]!, sockets };
}

// An event that arrives during the first session.sync waits for it: the state is read before and after.
const synced = (t: ReturnType<typeof connect>) => until(() => t.client.getState().syncCount > 0, 'the first sync');

const event = (seq: number, type: string, fields: Record<string, unknown>) => ({ schema: 'siann.event.v1', seq: String(BASE + seq), sessionId: SESSION, type, ...fields });

test('parses the arm state; anything else is null', () => {
  assert.deepEqual(parseArmState({ armed: [GAIN, PAN] }), [GAIN, PAN]);
  assert.deepEqual(parseArmState({ armed: [] }), []);
  for (const bad of [null, {}, { armed: 'x' }, { armed: [{ mode: 'touch' }] }, { armed: [{ ...GAIN, mode: 'trim' }] }]) assert.equal(parseArmState(bad), null, JSON.stringify(bad));
});

test('read at connect, replaced by automation.armed, emptied when the engine goes and read again on the next connection', async () => {
  const engine: Engine = { armed: [GAIN], hold: false, held: [] };
  const t = connect(engine);
  assert.equal(t.store.getSnapshot(), null);
  await until(() => t.store.getSnapshot() !== null, 'the arm state');
  assert.deepEqual(t.store.getSnapshot(), [GAIN]);
  await synced(t);
  await settle();
  let heard = 0;
  t.store.subscribe(() => (heard += 1));
  t.socket().deliver(event(1, 'automation.armed', { armed: [GAIN, PAN] }));
  await settle();
  assert.deepEqual(t.store.getSnapshot(), [GAIN, PAN], 'another connection\'s arm shows');
  assert.equal(heard, 1);
  engine.armed = [];
  const before = t.sockets.length;
  t.socket().serverClose();
  assert.equal(t.store.getSnapshot(), null, 'nothing is armed while the engine is away');
  t.scheduler.fire(250);
  await until(() => t.sockets.length > before, 'a second connection');
  await until(() => t.store.getSnapshot() !== null, 'the arm state read again');
  assert.deepEqual(t.store.getSnapshot(), []);
});

test('an arm_state answer asked before a newer automation.armed is dropped', async () => {
  const engine: Engine = { armed: [], hold: true, held: [] };
  const t = connect(engine);
  await synced(t);
  await until(() => engine.held.length > 1, 'automation.arm_state before and after the sync');
  t.socket().deliver(event(1, 'automation.armed', { armed: [PAN] }));
  await settle();
  for (const request of engine.held) t.socket().deliver({ requestId: request.requestId, ok: true, result: { armed: [] } });
  await settle();
  assert.deepEqual(t.store.getSnapshot(), [PAN]);
});

test('an engine without automation.arm_state is never asked', async () => {
  const engine: Engine = { armed: [GAIN], hold: false, held: [], methods: ['session.sync'] };
  const t = connect(engine);
  await until(() => t.client.getState().status === 'connected' && t.client.getState().capabilities !== null, 'connected');
  await settle();
  assert.equal(t.store.getSnapshot(), null);
  assert.ok(!t.socket().sent.some((m) => (m as Message).method === 'automation.arm_state'));
});

test('a pass that committed nothing because of an error is reported, a committed or an empty one is not', async () => {
  const t = connect({ armed: [GAIN], hold: false, held: [] });
  await synced(t);
  const pass = { target: GAIN.target, laneId: 'lane_1', mode: 'touch', trim: false, captured: 4, thinned: 2 };
  t.socket().deliver(event(1, 'automation.pass_ended', { ...pass, committed: 'r12' }));
  await settle();
  assert.equal(t.refused.length, 0);
  t.socket().deliver(event(2, 'automation.pass_ended', { ...pass, committed: null, error: { code: 'too_many_points', message: 'more than 65536 points' } }));
  await settle();
  assert.equal(t.refused.length, 1);
  assert.deepEqual(t.refused[0]!.target, GAIN.target);
  assert.equal(passRefusalLine(t.refused[0]!, 'en'), refusalLine('too_many_points', 'more than 65536 points', 'en'));
  // Without an error the toast still says that nothing was written.
  t.socket().deliver(event(3, 'automation.pass_ended', { ...pass, committed: null }));
  await settle();
  assert.equal(t.refused.length, 2);
  assert.ok(passRefusalLine(t.refused[1]!, 'en').length > 0);
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) assert.notEqual(passRefusalLine(t.refused[1]!, locale), passRefusalLine(t.refused[1]!, 'en'), locale);
});

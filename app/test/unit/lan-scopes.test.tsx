// A LAN client's scope in the renderer (m7-lan-mode; architecture spec,
// siann-protocol, M7 amendments (m7-lan-mode), item 7; protocol-lan-v0.md,
// Scopes, last paragraph): engine.capabilities on a LAN connection answers
// lan {clientId, scope}, and the renderer hides what the scope denies as it
// does for a reduced capabilities fixture: the methods the scope table
// (LAN_SCOPE_ROWS, held against kLanScopes by test/protocol-parity.test.js)
// does not grant leave `methods`, so every gate that reads them (has,
// command, the transport bar, the record host, ...) renders nothing for
// them. A connection without lan (the loopback UI token) keeps every
// method. The server's check is what holds: this only hides.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { LAN_SCOPE_ROWS, lanScopeAllows, scopedCapabilities } from '../../src/renderer/model/lan-scopes';
import { SessionClient } from '../../src/renderer/model/session-client';
import { Capable, CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { FakeScheduler, FakeSocket, until } from './support/fakes';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const lan = (scope: string): Capabilities => ({ ...FULL, lan: { clientId: 'lan_00000001', scope } });

test('the scope table names every method of the full fixture once', () => {
  const rows = new Map<string, number>();
  for (const [method] of LAN_SCOPE_ROWS) rows.set(method, (rows.get(method) ?? 0) + 1);
  for (const method of FULL.methods ?? []) assert.equal(rows.get(method), 1, `${method} has one row`);
});

test('read_only keeps the queries and drops transport, gestures, plans and commands', () => {
  const can = capabilitySelector(scopedCapabilities(lan('read_only')));
  for (const method of ['session.sync', 'session.fetch', 'engine.status', 'engine.capabilities', 'plan.list']) assert.ok(can.has(method), method);
  for (const method of ['transport.play', 'transport.stop', 'transport.locate', 'gesture.begin', 'plan.submit', 'plan.approve', 'command.execute', 'session.save']) {
    assert.ok(!can.has(method), method);
  }
  assert.ok(!can.command('track.add'), 'no command without command.execute');
});

test('operate adds transport, gestures and the plan author\'s verbs, not what decides', () => {
  const can = capabilitySelector(scopedCapabilities(lan('operate')));
  for (const method of ['transport.play', 'transport.stop', 'transport.locate', 'gesture.begin', 'gesture.end', 'plan.submit', 'audition.hear']) assert.ok(can.has(method), method);
  for (const method of ['plan.approve', 'plan.apply', 'command.execute', 'session.undo', 'session.save', 'record.arm', 'transport.record']) {
    assert.ok(!can.has(method), method);
  }
});

test('approve keeps everything but the host-path and MCP-only methods', () => {
  const can = capabilitySelector(scopedCapabilities(lan('approve')));
  for (const method of ['transport.play', 'plan.approve', 'command.execute', 'session.save', 'lan.pairing_start']) assert.ok(can.has(method), method);
  assert.ok(can.command('track.add'));
  for (const method of ['session.open', 'session.create', 'media.import', 'plugin.open_editor', 'engine.open_control_panel', 'agent.next_request']) {
    assert.ok(!can.has(method), method);
  }
});

test('without lan, or with a scope the renderer does not know, nothing is hidden or everything is', () => {
  assert.equal(scopedCapabilities(FULL), FULL, 'the loopback UI token: unchanged');
  assert.deepEqual(capabilitySelector(scopedCapabilities(lan('root'))).has('session.sync'), false, 'an unknown scope grants nothing');
  // lan.revoke of the caller's own clientId is allowed at any scope, as the server does.
  assert.ok(lanScopeAllows('read_only', 'lan.revoke'));
  // A method in no row is denied below approve.
  assert.ok(!lanScopeAllows('operate', 'planted.method'));
  assert.ok(lanScopeAllows('approve', 'planted.method'));
});

test('Capable hides a control the scope denies', () => {
  const render = (capabilities: Capabilities, children: ReactNode) =>
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={capabilities}>
        <Capable method="transport.play">{children}</Capable>
      </CapabilitiesContext.Provider>,
    );
  assert.match(render(scopedCapabilities(lan('operate')), <button>play</button>), /play/);
  assert.equal(render(scopedCapabilities(lan('read_only')), <button>play</button>), '');
});

test('the session client keeps the capabilities a LAN connection\'s scope grants', async () => {
  const scheduler = new FakeScheduler();
  const sockets: FakeSocket[] = [];
  const client = new SessionClient({
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      socket.handler = (message) => {
        if (message.type === 'auth') {
          queueMicrotask(() =>
            socket.deliver({ type: 'auth', ok: true, sessionId: 'ses_0000000000000001', revision: 'r1', seq: '1', meters: null, about: FULL.about, lan: { clientId: 'lan_00000001', scope: 'read_only' } }),
          );
          return;
        }
        if (message.method === 'engine.capabilities') queueMicrotask(() => socket.deliver({ requestId: message.requestId, ok: true, result: lan('read_only') }));
      };
      sockets.push(socket);
      return socket;
    },
    currentEndpoint: async () => ({ port: 1, token: 'tok' }),
    schedule: scheduler.schedule,
  });
  client.connect({ port: 1, token: 'tok' });
  sockets[0]!.onopen?.();
  await until(() => client.getState().capabilities !== null, 'the capabilities');
  const methods = client.getState().capabilities!.methods!;
  assert.ok(methods.includes('session.sync'));
  assert.ok(!methods.includes('transport.play'), 'transport.play is hidden from read_only');
  assert.deepEqual(client.getState().capabilities!.lan, { clientId: 'lan_00000001', scope: 'read_only' });
});

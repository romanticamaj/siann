// The protocol client that feeds the read model (protocol-events-v1.md,
// "Client read model"; spec "Process model": a renderer that keeps a read
// model resyncs on reconnect as in Protocol v0 item 11). A fake socket and a
// fake scheduler: no network, no timers, no wall clock. The fake server
// answers from fixtures/protocol/read-model-sequence.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { SyncChunk } from '../../src/renderer/model/document';
import {
  COMMITTING,
  ProtocolError,
  REQUEST_KINDS,
  SessionClient,
  type AgentRequest,
  type ClientState,
  type EngineEndpoint,
  type SessionClientOptions,
  type SocketLike,
} from '../../src/renderer/model/session-client';
import { sequence, type SequenceStep } from './support/sequence';

const seq = sequence();
const SESSION = seq.sessionId;

type Message = Record<string, unknown> & { requestId?: string; method?: string; params?: Record<string, unknown> };

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Message[] = [];
  closedByClient = false;
  handler: ((message: Message) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string): void {
    const message = JSON.parse(data) as Message;
    this.sent.push(message);
    this.handler?.(message);
  }
  close(): void {
    this.closedByClient = true;
  }
  deliver(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  serverClose(): void {
    this.onclose?.();
  }
  requests(method: string): Message[] {
    return this.sent.filter((m) => m.method === method);
  }
}

interface Timer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
  fired: boolean;
}

class FakeScheduler {
  readonly timers: Timer[] = [];
  readonly schedule = (fn: () => void, ms: number): (() => void) => {
    const timer: Timer = { fn, ms, cancelled: false, fired: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  pending(): Timer[] {
    return this.timers.filter((t) => !t.cancelled && !t.fired);
  }
  fire(ms: number): void {
    const matching = this.pending().filter((t) => t.ms === ms);
    assert.equal(matching.length, 1, `one pending ${ms} ms timer`);
    matching[0]!.fired = true;
    matching[0]!.fn();
  }
}

// Lets promise chains (WebCrypto digests, the client's queue) run: polls a
// condition across event-loop turns. WebCrypto digests finish on the thread pool,
// so a slow runner needs more turns: it gives up only after 2000 turns and 10 s.
async function until(condition: () => boolean, what: string): Promise<void> {
  const start = performance.now();
  for (let i = 0; i < 2000 || performance.now() - start < 10_000; i += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

// A document as session.sync chunks of 2 (the server's order: root, media,
// tracks, clips, plugin slots, each in id order).
function chunksOf(document: SequenceStep['document'], revision: string, seqText: string, documentHash: string): SyncChunk[] {
  const order: Array<[string, Record<string, unknown>]> = [['root', document.root]];
  for (const table of ['media', 'tracks', 'clips', 'pluginSlots'] as const) {
    for (const row of [...document[table]].sort((a, b) => (a.id < b.id ? -1 : 1))) order.push([table, row]);
  }
  const chunks: SyncChunk[] = [];
  for (let i = 0; i < order.length; i += 2) {
    const chunk: Record<string, unknown> = { media: [], tracks: [], clips: [] };
    for (const [table, row] of order.slice(i, i + 2)) {
      if (table === 'root') chunk.root = row;
      else ((chunk[table] ??= []) as unknown[]).push(row);
    }
    const end = Math.min(i + 2, order.length);
    chunks.push({
      revision,
      seq: seqText,
      documentHash,
      entities: order.length,
      meters: null,
      chunk: chunk as SyncChunk['chunk'],
      next: end < order.length ? `sync_9:${end}` : null,
    });
  }
  return chunks;
}

interface ServerScript {
  sessionId: string;
  authSeq: string;
  // The chunks the next session.sync serves.
  sync: SyncChunk[];
  fetch: (params: Record<string, unknown>) => Message;
  holdSync: boolean;
  held: Array<() => void>;
  // The next this-many session.sync starts answer internal_error.
  failSyncs: number;
  other: (message: Message) => Message | null;
  // The auth reply's about, when a test needs another one.
  about?: Message;
}

// The engine's side of one connection.
function serve(socket: FakeSocket, script: ServerScript): void {
  let pinned: SyncChunk[] = [];
  socket.handler = (message) => {
    const reply = (body: Message) => queueMicrotask(() => socket.deliver({ requestId: message.requestId, ...body }));
    if (message.type === 'auth') {
      queueMicrotask(() =>
        socket.deliver({
          type: 'auth',
          ok: message.token === 'tok',
          sessionId: script.sessionId,
          revision: script.sync[0]?.revision ?? 'r0',
          documentHash: script.sync[0]?.documentHash,
          seq: script.authSeq,
          meters: null,
          about: script.about ?? { name: 'siann-engine', version: '0.1.0', license: 'GPL-2.0-or-later', source: { commit: 'f'.repeat(40) } },
        }),
      );
      return;
    }
    if (message.sessionId !== script.sessionId) {
      reply({ ok: false, error: { code: 'session_mismatch', message: 'wrong session' } });
      return;
    }
    if (message.method === 'session.sync') {
      const cursor = message.params?.cursor as string | undefined;
      if (!cursor && script.failSyncs > 0) {
        script.failSyncs -= 1;
        reply({ ok: false, error: { code: 'internal_error', message: 'transient' } });
        return;
      }
      if (!cursor) pinned = script.sync;
      const index = cursor ? pinned.findIndex((_, i) => i > 0 && pinned[i - 1]!.next === cursor) : 0;
      const answer = () => reply({ ok: true, result: pinned[index] as unknown as Message });
      if (script.holdSync && !cursor) script.held.push(answer);
      else answer();
      return;
    }
    if (message.method === 'session.fetch') {
      reply(script.fetch(message.params ?? {}));
      return;
    }
    const other = script.other(message);
    if (other) reply(other);
  };
}

// Answers session.fetch from the fixture: the step whose event revision it names.
function fixtureFetch(params: Record<string, unknown>): Message {
  const step = seq.steps.find((s) => s.event.revision === params.revision);
  if (!step) return { ok: false, error: { code: 'revision_unavailable', message: 'not kept' } };
  assert.deepEqual(params.refs, step.fetch.params.refs);
  return { ok: true, result: step.fetch.result as unknown as Message };
}

function rig(overrides: Partial<ServerScript> = {}, options: Partial<Pick<SessionClientOptions, 'environment'>> = {}) {
  const scheduler = new FakeScheduler();
  const sockets: FakeSocket[] = [];
  let endpoint: EngineEndpoint | null = { port: 1, token: 'tok' };
  const script: ServerScript = {
    sessionId: SESSION,
    authSeq: seq.base.seq,
    sync: seq.sync as unknown as SyncChunk[],
    fetch: fixtureFetch,
    holdSync: false,
    held: [],
    failSyncs: 0,
    other: () => null,
    ...overrides,
  };
  const states: ClientState[] = [];
  const client = new SessionClient({
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      serve(socket, script);
      return socket;
    },
    currentEndpoint: async () => endpoint,
    schedule: scheduler.schedule,
    ...options,
  });
  client.subscribe(() => states.push(client.getState()));
  const last = () => sockets[sockets.length - 1]!;
  const setEndpoint = (next: EngineEndpoint | null) => {
    endpoint = next;
  };
  return { client, scheduler, sockets, script, states, last, setEndpoint };
}

async function connected(r: ReturnType<typeof rig>, endpoint: EngineEndpoint = { port: 1, token: 'tok' }): Promise<FakeSocket> {
  r.client.connect(endpoint);
  const socket = r.last();
  socket.onopen?.();
  await until(() => r.client.getState().status === 'connected', 'connected');
  return socket;
}

async function synced(r: ReturnType<typeof rig>): Promise<FakeSocket> {
  const socket = await connected(r);
  await until(() => r.client.model.getSnapshot() !== null, 'the first sync');
  return socket;
}

const event = (i: number) => structuredClone(seq.steps[i]!.event);

test('(1) connect authenticates with events, syncs every chunk at one revision and takes the sync seq', async () => {
  const r = rig();
  r.client.connect({ port: 4711, token: 'tok' });
  const socket = r.last();
  assert.equal(socket.url, 'ws://127.0.0.1:4711/');
  assert.equal(r.client.getState().status, 'connecting');
  socket.onopen?.();
  assert.deepEqual(socket.sent[0], { type: 'auth', token: 'tok', events: true });
  await until(() => r.client.model.getSnapshot() !== null, 'the sync');
  const syncs = socket.requests('session.sync');
  assert.deepEqual(syncs.map((m) => m.params), [{}, { cursor: 'sync_1:2' }, { cursor: 'sync_1:4' }, { cursor: 'sync_1:6' }]);
  for (const m of syncs) assert.equal(m.sessionId, SESSION);
  const snapshot = r.client.model.getSnapshot()!;
  assert.equal(snapshot.revision, seq.base.revision);
  assert.equal(snapshot.documentHash, seq.base.documentHash);
  const state = r.client.getState();
  assert.equal(state.status, 'connected');
  assert.equal(state.sessionId, SESSION);
  assert.equal(state.lastSeq, seq.base.seq);
  assert.equal(state.syncCount, 1);
  assert.equal(state.about?.name, 'siann-engine');
});

test('(2) a session.changed in sequence fetches at the event revision and applies the delta', async () => {
  const r = rig();
  const socket = await synced(r);
  for (let i = 0; i < seq.steps.length; i += 1) {
    socket.deliver(event(i));
    await until(() => r.client.model.getSnapshot()!.revision === seq.steps[i]!.event.revision, `step ${i}`);
    assert.equal(r.client.model.getSnapshot()!.documentHash, seq.steps[i]!.documentHash);
    assert.equal(r.client.getState().lastSeq, seq.steps[i]!.event.seq);
  }
  const fetches = socket.requests('session.fetch');
  assert.deepEqual(fetches.map((m) => m.params), seq.steps.map((s) => s.fetch.params));
  assert.equal(r.client.getState().syncCount, 1, 'no sync for an in-sequence stream');
  assert.equal(r.client.model.getSnapshot()!.entities['track:trk_3'], undefined);
});

test('(3) an event with seq <= lastSeq is ignored', async () => {
  const r = rig();
  const socket = await synced(r);
  socket.deliver(event(0));
  await until(() => r.client.getState().lastSeq === '8', 'step 0');
  const applied = r.client.model.getSnapshot();
  socket.deliver(event(0));
  socket.deliver({ ...event(1), seq: '5' });
  await settle();
  assert.equal(socket.requests('session.fetch').length, 1);
  assert.equal(r.client.model.getSnapshot(), applied);
  assert.equal(r.client.getState().syncCount, 1);
});

test('(4) a gap syncs once; events that arrive during the sync are buffered and filtered by its seq', async () => {
  const r = rig();
  const socket = await synced(r);
  // The engine is at step 1 (seq 9) when it pins the sync.
  const step1 = seq.steps[1]!;
  r.script.sync = chunksOf(step1.document, step1.event.revision, step1.event.seq, step1.documentHash);
  r.script.holdSync = true;
  socket.deliver(event(1)); // seq 9 after lastSeq 7: a gap
  await until(() => r.script.held.length === 1, 'the gap sync');
  socket.deliver(event(0)); // seq 8, older than the sync: dropped afterwards
  socket.deliver(event(2)); // seq 10: applied after the sync
  await settle();
  assert.equal(socket.requests('session.fetch').length, 0, 'nothing is applied while the sync runs');
  r.script.holdSync = false;
  r.script.held.shift()!();
  await until(() => r.client.model.getSnapshot()!.revision === seq.steps[2]!.event.revision, 'step 2 after the sync');
  assert.equal(r.client.model.getSnapshot()!.documentHash, seq.steps[2]!.documentHash);
  assert.equal(socket.requests('session.sync').filter((m) => !m.params?.cursor).length, 2, 'the first sync and exactly one more');
  assert.deepEqual(socket.requests('session.fetch').map((m) => m.params?.revision), ['r6']);
  assert.equal(r.client.getState().lastSeq, '10');
  assert.equal(r.client.getState().syncCount, 2);
});

test('(5) a fetch answering revision_unavailable syncs instead', async () => {
  const step0 = seq.steps[0]!;
  const r = rig({ fetch: () => ({ ok: false, error: { code: 'revision_unavailable', message: 'pruned' } }) });
  const socket = await synced(r);
  r.script.sync = chunksOf(step0.document, step0.event.revision, step0.event.seq, step0.documentHash);
  socket.deliver(event(0));
  await until(() => r.client.getState().syncCount === 2, 'the resync');
  assert.equal(r.client.model.getSnapshot()!.documentHash, step0.documentHash);
  assert.equal(r.client.getState().lastSeq, '8');
});

test('(6) a delta whose recomputed documentHash differs from the event syncs (a divergent model is never trusted)', async () => {
  const step0 = seq.steps[0]!;
  const r = rig({
    fetch: (params) => {
      const answer = structuredClone(fixtureFetch(params)) as { ok: true; result: { entities: Array<{ entity?: { name?: string } }> } };
      const trackAnswer = answer.result.entities.find((e) => e.entity?.name === 'Vox')!;
      trackAnswer.entity!.name = 'Tampered';
      return answer as unknown as Message;
    },
  });
  const socket = await synced(r);
  const base = r.client.model.getSnapshot();
  r.script.sync = chunksOf(step0.document, step0.event.revision, step0.event.seq, step0.documentHash);
  r.script.holdSync = true;
  socket.deliver(event(0));
  await until(() => r.script.held.length === 1, 'the resync');
  assert.equal(r.client.model.getSnapshot(), base, 'the divergent delta was not applied');
  r.script.holdSync = false;
  r.script.held.shift()!();
  await until(() => r.client.getState().syncCount === 2, 'the resync');
  const snapshot = r.client.model.getSnapshot()!;
  assert.equal(snapshot.documentHash, step0.documentHash);
  assert.equal((snapshot.entities['track:trk_3'] as { name: string }).name, 'Vox');
});

test('(7) session.opened syncs the new session and later requests carry its id', async () => {
  const r = rig();
  const socket = await synced(r);
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  // The new session's sync is pinned at the event's seq.
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  socket.deliver({ schema: 'siann.event.v1', seq: '8', sessionId: NEW, revision: 'r3', type: 'session.opened', documentHash: seq.base.documentHash });
  await until(() => r.client.getState().syncCount === 2, 'the sync of the opened session');
  assert.equal(r.client.getState().sessionId, NEW);
  const syncs = socket.requests('session.sync');
  assert.ok(syncs.slice(4).every((m) => m.sessionId === NEW));
  // Later events and requests belong to the new session.
  socket.deliver({ ...event(1), seq: '9', sessionId: NEW, revision: 'r4', documentHash: seq.base.documentHash, changedIds: [] });
  await until(() => r.client.getState().lastSeq === '9', 'the next event');
  const status = r.client.request('engine.status', {});
  const sent = socket.sent[socket.sent.length - 1]!;
  assert.equal(sent.sessionId, NEW);
  socket.deliver({ requestId: sent.requestId, ok: true, result: { device: null } });
  assert.deepEqual(await status, { device: null });
});

test('(8) a reconnect syncs only when it missed events or reached another engine', async () => {
  const r = rig();
  const first = await synced(r);
  const syncRequests = () => r.sockets.reduce((n, s) => n + s.requests('session.sync').filter((m) => !m.params?.cursor).length, 0);
  assert.equal(syncRequests(), 1);

  // The engine closes the socket: disconnected, and a retry is scheduled.
  first.serverClose();
  assert.equal(r.client.getState().status, 'disconnected');
  assert.equal(r.scheduler.pending().length, 1);
  // The shell announces an endpoint (onChange): same session, no missed event.
  await connected(r, { port: 2, token: 'tok' });
  assert.equal(r.scheduler.pending().length, 0, 'the connect cancelled the retry');
  await settle();
  assert.equal(syncRequests(), 1, 'auth seq == lastSeq and the same session: no sync');
  assert.equal(r.client.getState().syncCount, 1);

  // Missed events while away: auth seq > lastSeq.
  r.last().serverClose();
  r.script.authSeq = '9';
  r.script.sync = chunksOf(seq.steps[1]!.document, 'r5', '9', seq.steps[1]!.documentHash);
  await connected(r, { port: 3, token: 'tok' });
  await until(() => r.client.getState().syncCount === 2, 'the sync after missed events');
  assert.equal(r.client.model.getSnapshot()!.documentHash, seq.steps[1]!.documentHash);
  assert.equal(r.client.getState().lastSeq, '9');

  // An engine restart: a new session id (its seq starts again), through the
  // scheduled retry, which asks the shell for the current endpoint.
  r.last().serverClose();
  r.script.sessionId = 'ses_00000000000000aa';
  r.script.authSeq = '0';
  r.script.sync = chunksOf(seq.steps[1]!.document, 'r5', '0', seq.steps[1]!.documentHash);
  r.setEndpoint({ port: 5, token: 'tok' });
  r.scheduler.fire(250);
  await until(() => r.sockets.length === 4 && r.last().url === 'ws://127.0.0.1:5/', 'the retry');
  r.last().onopen?.();
  await until(() => r.client.getState().syncCount === 3, 'the sync of the restarted engine');
  assert.equal(r.client.getState().sessionId, 'ses_00000000000000aa');
  assert.equal(r.client.getState().lastSeq, '0');
  // Events of the new engine continue from its seq.
  r.last().deliver({ ...event(0), seq: '1', sessionId: 'ses_00000000000000aa', revision: 'r6', documentHash: seq.steps[1]!.documentHash, changedIds: [] });
  await until(() => r.client.getState().lastSeq === '1', 'an event of the new engine');
});

test('(9) every request settles once by a unique requestId; status follows the socket', async () => {
  const r = rig();
  const socket = await synced(r);
  const a = r.client.request('engine.status', {});
  const b = r.client.request('engine.about', {});
  const [ma, mb] = socket.sent.slice(-2);
  socket.deliver({ requestId: mb!.requestId, ok: true, result: { which: 'b' } });
  socket.deliver({ requestId: ma!.requestId, ok: false, error: { code: 'internal_error', message: 'boom' } });
  socket.deliver({ requestId: ma!.requestId, ok: true, result: { which: 'late duplicate' } });
  assert.deepEqual(await b, { which: 'b' });
  await assert.rejects(a, (e: unknown) => e instanceof ProtocolError && e.code === 'internal_error');
  const ids = socket.sent.filter((m) => m.requestId !== undefined).map((m) => m.requestId);
  assert.equal(new Set(ids).size, ids.length, 'requestIds are unique');
  // Two clients never share an id (the server's idempotency cache is per session).
  const other = rig();
  const otherSocket = await synced(other);
  const otherIds = new Set(otherSocket.sent.map((m) => m.requestId).filter(Boolean));
  assert.ok(ids.every((id) => !otherIds.has(id)));

  // A request in flight when the socket closes is rejected.
  const pending = r.client.request('engine.status', {});
  socket.serverClose();
  await assert.rejects(pending, (e: unknown) => e instanceof ProtocolError && e.code === 'disconnected');
  await assert.rejects(r.client.request('engine.status', {}), (e: unknown) => e instanceof ProtocolError && e.code === 'disconnected');
  const statuses = r.states.map((s) => s.status).filter((s, i, all) => i === 0 || all[i - 1] !== s);
  assert.deepEqual(statuses, ['connecting', 'connected', 'disconnected']);
  // A failed authentication is disconnected too, and so is a null endpoint.
  const bad = rig();
  bad.client.connect({ port: 9, token: 'wrong' });
  bad.last().onopen?.();
  await until(() => bad.client.getState().status === 'disconnected', 'auth refused');
  bad.client.connect(null);
  assert.equal(bad.client.getState().status, 'disconnected');
  // The same endpoint again does not reconnect a live socket.
  const same = rig();
  same.client.connect({ port: 1, token: 'tok' });
  same.client.connect({ port: 1, token: 'tok' });
  assert.equal(same.sockets.length, 1);
});

test('(10) execute sends the commands with expectedRevision and leaves the snapshot to session.changed', async () => {
  const commands = [{ op: 'track.add', id: 'trk_3', name: 'Vox' }];
  const r = rig({
    other: (message) =>
      message.method === 'command.execute'
        ? { ok: true, result: { revision: { id: 'r4', parents: ['r3'], documentHash: seq.steps[0]!.documentHash, diff: ['track:trk_3'] } } }
        : null,
  });
  const socket = await synced(r);
  const before = r.client.model.getSnapshot();
  const result = (await r.client.execute(commands, 'r3')) as { revision: { id: string } };
  assert.equal(result.revision.id, 'r4');
  const sent = socket.requests('command.execute')[0]!;
  assert.deepEqual(sent.params, { commands });
  assert.equal(sent.expectedRevision, 'r3');
  assert.equal(sent.sessionId, SESSION);
  assert.equal(r.client.model.getSnapshot(), before, 'no optimistic structural change');
  socket.deliver(event(0));
  await until(() => r.client.model.getSnapshot()!.revision === 'r4', 'the session.changed');
  assert.ok(r.client.model.getSnapshot()!.entities['track:trk_3']);
  // Without expectedRevision the envelope has none; an error rejects.
  r.script.other = () => ({ ok: false, error: { code: 'revision_mismatch', message: 'head moved' } });
  await assert.rejects(r.client.execute(commands), (e: unknown) => e instanceof ProtocolError && e.code === 'revision_mismatch');
  assert.equal(socket.requests('command.execute')[1]!.expectedRevision, undefined);
});

test('(11) a failed sync after an engine restart never leaves the seq of the old engine filtering the new engine', async () => {
  const r = rig();
  const first = await synced(r);
  first.deliver(event(0));
  first.deliver(event(1));
  await until(() => r.client.getState().lastSeq === '9', 'the old engine at seq 9');
  const NEW = 'ses_00000000000000aa';
  const newSync = () => r.last().requests('session.sync').filter((m) => !m.params?.cursor).length;

  // The restart: a new session whose seq starts again, and whose first sync fails.
  first.serverClose();
  r.script.sessionId = NEW;
  r.script.authSeq = '0';
  r.script.sync = chunksOf(seq.steps[1]!.document, 'r5', '0', seq.steps[1]!.documentHash);
  r.script.failSyncs = 1;
  await connected(r, { port: 2, token: 'tok' });
  await until(() => r.client.getState().error !== null, 'the failed sync');
  await settle();
  assert.equal(r.client.getState().sessionId, NEW);
  assert.equal(r.client.getState().lastSeq, null, 'the model is not in step with the new session');
  assert.equal(r.client.getState().syncCount, 1);

  // An event of the new engine (seq 1, below the old lastSeq 9) is not dropped:
  // the model is behind, so it syncs and then applies the event.
  r.last().deliver({ ...event(0), seq: '1', sessionId: NEW, revision: 'r6', documentHash: seq.steps[1]!.documentHash, changedIds: [] });
  await until(() => r.client.getState().lastSeq === '1', 'an event of the new engine');
  assert.equal(r.client.getState().syncCount, 2);
  assert.equal(r.client.getState().error, null);
  assert.equal(r.client.model.getSnapshot()!.documentHash, seq.steps[1]!.documentHash);
  assert.equal(newSync(), 2, 'the failed sync and the one the event started');
  // The event's sync succeeded: the scheduled retry was cancelled.
  assert.equal(r.scheduler.pending().length, 0);
});

test('(12) a failed sync retries under a backoff without waiting for an event', async () => {
  const r = rig({ failSyncs: 2 });
  await connected(r);
  await until(() => r.client.getState().error !== null, 'the failed first sync');
  await settle();
  assert.equal(r.client.model.getSnapshot(), null);
  assert.equal(r.client.getState().lastSeq, null);
  // The first retry: 250 ms; it fails again, so the next waits twice as long.
  r.scheduler.fire(250);
  await until(() => r.last().requests('session.sync').length === 2, 'the first retry');
  await settle();
  assert.equal(r.client.model.getSnapshot(), null);
  r.scheduler.fire(500);
  await until(() => r.client.model.getSnapshot() !== null, 'the second retry');
  assert.equal(r.client.getState().syncCount, 1);
  assert.equal(r.client.getState().lastSeq, seq.base.seq);
  assert.equal(r.client.getState().error, null);
  assert.equal(r.scheduler.pending().length, 0, 'no retry after a sync that succeeded');

  // A retry pending when the socket closes is cancelled with the connection.
  const s = rig({ failSyncs: 1 });
  const socket = await connected(s);
  await until(() => s.scheduler.pending().length === 1, 'the scheduled retry');
  socket.serverClose();
  const pending = s.scheduler.pending();
  assert.equal(pending.length, 1, 'only the reconnect remains');
  assert.equal(pending[0]!.ms, 250);
  s.scheduler.fire(250);
  await until(() => s.sockets.length === 2, 'the reconnect');
  s.last().onopen?.();
  await until(() => s.client.model.getSnapshot() !== null, 'the sync on the new connection');
  assert.equal(s.sockets[0]!.requests('session.sync').length, 1, 'the closed connection never retried');
});

test('(13) a resync drops an ended gesture whose commit it never saw; a held one stays only in the same session', async () => {
  const r = rig();
  const socket = await synced(r);
  const model = r.client.model;
  const step1 = seq.steps[1]!;
  const gainIn = (document: SequenceStep['document']) =>
    (document.tracks.find((t) => t.id === 'trk_1') as unknown as { gainMilliDb: number }).gainMilliDb;
  const shownGain = () => (model.select('track:trk_1') as unknown as { gainMilliDb: number }).gainMilliDb;

  // The fader is released; its gesture.end commit is lost in a gap.
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-9000);
  model.endGesture();
  r.script.sync = chunksOf(step1.document, step1.event.revision, step1.event.seq, step1.documentHash);
  socket.deliver(event(1)); // seq 9 after lastSeq 7: a gap
  await until(() => r.client.getState().syncCount === 2, 'the gap sync');
  assert.equal(model.getView().gesture, null, 'the sync is the engine truth: no ended overlay on top of it');
  assert.equal(shownGain(), gainIn(step1.document));

  // A held fader survives a gap sync of the same session.
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-7000);
  r.script.sync = chunksOf(step1.document, 'r9', '12', step1.documentHash);
  socket.deliver({ ...event(1), seq: '12', revision: 'r9', changedIds: [] });
  await until(() => r.client.getState().syncCount === 3, 'the second gap sync');
  assert.equal(shownGain(), -7000);

  // session.opened: another session, so the held gesture goes too.
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(step1.document, 'r3', '13', step1.documentHash);
  socket.deliver({ schema: 'siann.event.v1', seq: '13', sessionId: NEW, revision: 'r3', type: 'session.opened', documentHash: step1.documentHash });
  await until(() => r.client.getState().syncCount === 4, 'the sync of the opened session');
  assert.equal(model.getView().gesture, null);
  assert.equal(shownGain(), gainIn(step1.document));
});

test('(14) a gap that swallows session.opened adopts the event sessionId and syncs the new session', async () => {
  const r = rig();
  const socket = await synced(r);
  const NEW = 'ses_0000000000000bee';
  // session.open at seq 8: its session.opened is dropped from the outbox, so
  // the client still names the old session when the next event arrives.
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  socket.deliver({ ...event(1), seq: '9', sessionId: NEW, revision: 'r4', documentHash: seq.base.documentHash, changedIds: [] });
  await until(() => r.client.getState().lastSeq === '9', 'the sync of the new session and then the event');
  assert.equal(r.client.getState().sessionId, NEW);
  assert.equal(r.client.getState().syncCount, 2);
  assert.equal(r.client.getState().error, null);
  const syncs = socket.requests('session.sync');
  assert.ok(syncs.slice(4).length > 0 && syncs.slice(4).every((m) => m.sessionId === NEW), 'the gap sync names the new session');
  assert.equal(r.scheduler.pending().length, 0, 'no retry of a stale sync');
  // Later events and requests belong to the new session.
  socket.deliver({ ...event(1), seq: '10', sessionId: NEW, revision: 'r5', documentHash: seq.base.documentHash, changedIds: [] });
  await until(() => r.client.getState().lastSeq === '10', 'the next event');
  const status = r.client.request('engine.status', {});
  const sent = socket.sent[socket.sent.length - 1]!;
  assert.equal(sent.sessionId, NEW);
  socket.deliver({ requestId: sent.requestId, ok: true, result: { device: null } });
  assert.deepEqual(await status, { device: null });
});

test('(15) a sync answering session_mismatch re-authenticates for the current session instead of retrying the stale id', async () => {
  const r = rig({ failSyncs: 1 });
  const first = await connected(r);
  await until(() => r.scheduler.pending().length === 1, 'the scheduled retry');
  // The server switched sessions and no event told the client.
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  r.scheduler.fire(250);
  await until(() => r.sockets.length === 2, 'the re-authentication');
  assert.equal(first.closedByClient, true);
  assert.equal(first.requests('session.sync').filter((m) => m.sessionId === SESSION).length, 2, 'the stale id is sent once more, never again');
  r.last().onopen?.();
  await until(() => r.client.model.getSnapshot() !== null, 'the sync of the current session');
  assert.equal(r.client.getState().sessionId, NEW);
  assert.equal(r.client.getState().lastSeq, '8');
  assert.equal(r.client.getState().error, null);
  assert.ok(r.last().requests('session.sync').every((m) => m.sessionId === NEW));
  assert.equal(r.scheduler.pending().length, 0);
});

test('(16) a request answering session_mismatch rejects with it and re-authenticates, so later requests name the current session', async () => {
  const r = rig();
  const first = await synced(r);
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  r.script.other = (message) => (message.method === 'engine.status' ? { ok: true, result: { device: null } } : null);
  // The command was meant for the old session: it is not resent to the new one.
  await assert.rejects(r.client.request('engine.status', {}), (e: unknown) => e instanceof ProtocolError && e.code === 'session_mismatch');
  await until(() => r.sockets.length === 2, 'the re-authentication');
  assert.equal(first.closedByClient, true);
  r.last().onopen?.();
  await until(() => r.client.getState().syncCount === 2, 'the sync of the current session');
  assert.equal(r.client.getState().sessionId, NEW);
  const status = r.client.request('engine.status', {});
  assert.equal(r.last().sent[r.last().sent.length - 1]!.sessionId, NEW);
  assert.deepEqual(await status, { device: null });
});

// m5-plan-review (protocol-events-v1.md, plan.changed and audition.changed):
// events that are not session.changed reach onEvent listeners in seq order and
// leave the model alone.
test('(17) onEvent listeners receive plan.changed and audition.changed in seq order, also after a gap sync', async () => {
  const r = rig();
  const socket = await synced(r);
  const seen: string[] = [];
  const off = r.client.onEvent('plan.changed', (e) => seen.push(`${e.seq} plan ${String(e.plan)} ${String(e.state)}`));
  r.client.onEvent('audition.changed', (e) => seen.push(`${e.seq} heard ${String(e.heard)}`));
  const before = r.client.model.getSnapshot();
  const envelope = { schema: 'siann.event.v1', sessionId: SESSION, revision: seq.base.revision };
  socket.deliver({ ...envelope, seq: '8', type: 'plan.changed', plan: 'sha256:aa', state: 'validated' });
  socket.deliver({ ...envelope, seq: '9', type: 'audition.changed', heard: 'p1' });
  socket.deliver({ ...envelope, seq: '9', type: 'audition.changed', heard: 'p1' }); // a repeat: ignored
  await until(() => r.client.getState().lastSeq === '9', 'both events');
  assert.deepEqual(seen, ['8 plan sha256:aa validated', '9 heard p1']);
  assert.equal(r.client.model.getSnapshot(), before, 'the model is untouched');
  assert.equal(socket.requests('session.fetch').length, 0);

  // A gap: the client syncs, then hands over the event that follows the sync's seq.
  r.script.sync = chunksOf(seq.base.document, seq.base.revision, '10', seq.base.documentHash);
  socket.deliver({ ...envelope, seq: '11', type: 'plan.changed', plan: 'sha256:bb', state: 'approved' });
  await until(() => r.client.getState().lastSeq === '11', 'the event after the sync');
  assert.equal(r.client.getState().syncCount, 2);
  assert.deepEqual(seen.slice(2), ['11 plan sha256:bb approved']);

  off();
  socket.deliver({ ...envelope, seq: '12', type: 'plan.changed', plan: 'sha256:cc', state: 'rejected' });
  await until(() => r.client.getState().lastSeq === '12', 'the next event');
  assert.equal(seen.length, 3, 'an unsubscribed listener hears nothing');
});

test('(18) a session.changed reaches onEvent listeners once the model has applied it', async () => {
  const r = rig();
  const socket = await synced(r);
  const revisions: string[] = [];
  r.client.onEvent('session.changed', () => revisions.push(r.client.model.getSnapshot()!.revision));
  socket.deliver(event(0));
  await until(() => revisions.length === 1, 'the listener');
  assert.deepEqual(revisions, [seq.steps[0]!.event.revision]);
});

// m5b-engine-plan-metadata: a plan.changed with the metadata and the note, and an
// agent.changed, are events the read model does not model. The client advances
// lastSeq past them, hands them to their listeners, and changes nothing else.
test('(18b) plan.changed with metadata and agent.changed advance lastSeq and leave the model as it was', async () => {
  const r = rig();
  const socket = await synced(r);
  const before = r.client.model.getSnapshot();
  const seen: string[] = [];
  r.client.onEvent('plan.changed', (e) => seen.push(`${e.seq} ${String(e.title)} ${String(e.rejectionNote)}`));
  r.client.onEvent('agent.changed', (e) => seen.push(`${e.seq} ${(e.agent as { name: string }).name}`));
  const [plan, agent] = seq.unmodelled.events;
  socket.deliver(plan);
  socket.deliver(agent);
  await until(() => r.client.getState().lastSeq === agent!.seq, 'lastSeq past the agent.changed');
  assert.deepEqual(seen, ['8 Lower the drums Too much; try -3 dB', '9 mix-assistant']);
  assert.equal(r.client.model.getSnapshot(), before);
  assert.equal(socket.requests('session.fetch').length, 0);
  assert.equal(r.client.getState().syncCount, 1, 'no gap, no sync');
});

// m5b-engine-agent-requests (Protocol v0 item 32): the composer's calls and event.
test('(18c) agent.request, agent.cancel_request and agent.requests go out as typed calls; agent.request_changed reaches a listener', async () => {
  const agentId = 'agt_00c0ffee00c0ffee';
  const request: AgentRequest = {
    id: 'arq_00c0ffee',
    agentId,
    text: 'Lower the drums',
    context: { selection: { tracks: ['trk_1'], clips: [] }, locators: null, cursor: '0', headRevision: 'r3' },
    state: 'pending',
    createdAt: '2026-11-15T10:00:00Z',
  };
  const r = rig({
    other: (message) => {
      if (message.method === 'agent.request') return { ok: true, result: { request } };
      if (message.method === 'agent.cancel_request') return { ok: true, result: { request: { ...request, state: 'cancelled' } } };
      if (message.method === 'agent.requests') return { ok: true, result: { requests: [request] } };
      return null;
    },
  });
  const socket = await synced(r);
  const before = r.client.model.getSnapshot();

  assert.deepEqual(await r.client.agentRequest(agentId, 'Lower the drums', { tracks: ['trk_1'], clips: [] }), request);
  assert.deepEqual(socket.requests('agent.request')[0]!.params, {
    agentId,
    text: 'Lower the drums',
    selection: { tracks: ['trk_1'], clips: [] },
  });
  await r.client.agentRequest(agentId, 'Hi');
  assert.deepEqual(socket.requests('agent.request')[1]!.params, { agentId, text: 'Hi' }, 'no selection, no param');
  const cancelled = await r.client.cancelAgentRequest('arq_00c0ffee');
  assert.equal(cancelled.state, 'cancelled');
  assert.deepEqual(socket.requests('agent.cancel_request')[0]!.params, { request: 'arq_00c0ffee' });
  assert.deepEqual(await r.client.agentRequests(), [request]);
  assert.deepEqual(socket.requests('agent.requests')[0]!.params, {});

  // A full queue rejects with agent_busy, for the box to show.
  r.script.other = () => ({ ok: false, error: { code: 'agent_busy', message: '16 open requests' } });
  await assert.rejects(r.client.agentRequest(agentId, 'one more'), (e: unknown) => e instanceof ProtocolError && e.code === 'agent_busy');

  const seen: string[] = [];
  r.client.onEvent('agent.request_changed', (e) => seen.push(`${e.seq} ${(e.request as AgentRequest).state}`));
  const next = (BigInt(r.client.getState().lastSeq!) + 1n).toString();
  socket.deliver({
    schema: 'siann.event.v1',
    seq: next,
    sessionId: SESSION,
    revision: 'r3',
    type: 'agent.request_changed',
    request: { ...request, state: 'taken' },
  });
  await until(() => r.client.getState().lastSeq === next, 'lastSeq past the agent.request_changed');
  assert.deepEqual(seen, [`${next} taken`]);
  assert.equal(r.client.model.getSnapshot(), before, 'a request changes nothing in the model');
});

test('(19) a request while disconnected is refused before the socket, sends no frame and is recorded', async () => {
  const r = rig();
  // Before any connection.
  await assert.rejects(r.client.execute([{ op: 'track.add', trackId: 'trk_9', name: 'x', channels: 2 }]), (error: unknown) => {
    assert.ok(error instanceof ProtocolError);
    assert.equal(error.code, 'disconnected');
    return true;
  });
  const socket = await synced(r);
  const sentBefore = socket.sent.length;
  // The engine goes away (the crash scenario): every control's request is refused.
  socket.serverClose();
  assert.equal(r.client.getState().status, 'disconnected');
  await assert.rejects(r.client.request('plan.approve', { plan: 'sha256:aa' }), /not connected/);
  await assert.rejects(r.client.request('gesture.begin', { target: 'track:trk_1/gain' }), /not connected/);
  assert.equal(socket.sent.length, sentBefore, 'no frame reached the socket');
  assert.deepEqual(r.client.refused(), [{ method: 'command.execute' }, { method: 'plan.approve' }, { method: 'gesture.begin' }]);
});

// m5-ui-alignment-chrome (UI redesign 10.2): the fidelity run's environment
// (app/test/fidelity/manifest.json, SIANN_FIDELITY_ENVIRONMENT under
// SIANN_SHELL_TEST=1) answers engine.status's device and the about's name,
// version, licence and commit field by field; the source URL stays the
// engine's, so the "source" link stays. Without it nothing changes.
const ENVIRONMENT = {
  device: { id: 'ASIO/Scarlett 4i4', sampleRate: 48000, bufferFrames: 128, inputLatencyFrames: 128, outputLatencyFrames: 128 },
  engineAbout: { name: 'siann-engine', version: '0.1.0', license: 'AGPL-3.0-or-later', source: { commit: '308d846'.padEnd(40, '0'), dirty: false } },
};
const ENGINE_ABOUT = { name: 'siann-engine', version: '0.3.0', license: 'GPL-2.0-or-later', source: { url: 'https://example.invalid/siann', commit: 'f'.repeat(40), dirty: true } };
const ENGINE_STATUS = {
  device: { id: 'fake', sampleRate: 44100, bufferFrames: 256, inputLatencyFrames: 0, outputLatencyFrames: 256, input: { id: 'fake', channels: 2, latencyFrames: 256 } },
  playing: false,
  xruns: '0',
};
const statusServer = (message: Message): Message | null => (message.method === 'engine.status' ? { ok: true, result: structuredClone(ENGINE_STATUS) as unknown as Message } : null);

test('(20) the fidelity environment answers the device of engine.status and the about field by field; without it nothing changes', async () => {
  const withEnv = rig({ about: ENGINE_ABOUT, other: statusServer }, { environment: ENVIRONMENT });
  await connected(withEnv);
  assert.deepEqual(withEnv.client.getState().about, {
    name: 'siann-engine',
    version: '0.1.0',
    license: 'AGPL-3.0-or-later',
    source: { url: 'https://example.invalid/siann', commit: ENVIRONMENT.engineAbout.source.commit, dirty: false },
  });
  const status = (await withEnv.client.request('engine.status', {})) as typeof ENGINE_STATUS;
  // The engine's fields the environment does not name stay: the open input (m5b-ui-recording).
  assert.deepEqual(status.device, { ...ENVIRONMENT.device, input: ENGINE_STATUS.device.input });
  assert.equal(status.xruns, '0', 'the rest of the answer is the engine\'s');
  assert.equal(status.playing, false);

  const plain = rig({ about: ENGINE_ABOUT, other: statusServer });
  await connected(plain);
  assert.deepEqual(plain.client.getState().about, ENGINE_ABOUT);
  assert.deepEqual(await plain.client.request('engine.status', {}), ENGINE_STATUS);
});

test('(21) the session epoch counts session.opened and an adopted sessionId, never a reconnect (m5b-ui-project)', async () => {
  const r = rig();
  assert.equal(r.client.getState().epoch, 0, 'no session opened yet');
  const socket = await synced(r);
  assert.equal(r.client.getState().epoch, 0, 'the first sync is not an epoch');
  // session.opened (New or Open): one epoch.
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  socket.deliver({ schema: 'siann.event.v1', seq: '8', sessionId: NEW, revision: 'r3', type: 'session.opened', documentHash: seq.base.documentHash });
  await until(() => r.client.getState().syncCount === 2, 'the sync of the opened session');
  assert.equal(r.client.getState().epoch, 1, 'session.opened (with its new id) is one epoch, not two');
  // An event naming another session (its session.opened lost in a gap): one more.
  const OTHER = 'ses_000000000000c0de';
  r.script.sessionId = OTHER;
  r.script.sync = chunksOf(seq.base.document, 'r3', '9', seq.base.documentHash);
  socket.deliver({ ...event(1), seq: '10', sessionId: OTHER, revision: 'r4', documentHash: seq.base.documentHash, changedIds: [] });
  await until(() => r.client.getState().sessionId === OTHER && r.client.getState().syncCount === 3, 'the adopted session');
  assert.equal(r.client.getState().epoch, 2);
  // A reconnect to a restarted engine (a new session id in the auth reply) is not an epoch.
  socket.serverClose();
  r.script.sessionId = 'ses_00000000000000aa';
  r.script.authSeq = '0';
  r.script.sync = chunksOf(seq.base.document, 'r3', '0', seq.base.documentHash);
  await connected(r, { port: 2, token: 'tok' });
  await until(() => r.client.getState().syncCount === 4, 'the sync of the restarted engine');
  assert.equal(r.client.getState().sessionId, 'ses_00000000000000aa');
  assert.equal(r.client.getState().epoch, 2, 'an engine restart keeps the epoch: the selection stays');
});

// The race of project.spec (a) on macOS CI: a gap sync the engine accepted
// for the old session just before it ran session.open is answered with the
// opened session's snapshot, past session.opened's seq. The event then still
// names a session the client does not, and must count as the epoch (the
// saved mark, the selection and the view reset on it), not be dropped as old.
test('(22) session.opened after a sync that already answered with the opened session still makes the epoch and adopts its id', async () => {
  const r = rig();
  const socket = await synced(r);
  const before = r.client.getState();
  const NEW = 'ses_0000000000000bee';
  // The gap sync is accepted for the old session; the engine answers it after the open (seq 11), at seq 12.
  r.script.sync = chunksOf(seq.base.document, 'r3', '12', seq.base.documentHash);
  socket.deliver({ ...event(1), seq: '10' });
  await until(() => r.client.getState().lastSeq === '12', 'the sync answered past the open');
  assert.equal(r.client.getState().epoch, before.epoch, 'nothing told the client yet');
  // Now the engine serves NEW, and session.opened (seq 11) arrives.
  r.script.sessionId = NEW;
  socket.deliver({ schema: 'siann.event.v1', seq: '11', sessionId: NEW, revision: 'r3', type: 'session.opened', documentHash: seq.base.documentHash });
  await until(() => r.client.getState().sessionId === NEW && r.client.getState().syncCount === before.syncCount + 2, 'the opened session adopted and synced');
  assert.equal(r.client.getState().epoch, before.epoch + 1, 'one epoch');
  assert.ok(socket.requests('session.sync').at(-1)!.sessionId === NEW, 'the sync names the opened session');
  assert.equal(r.client.getState().error, null);
});

// The engine answers a request while its pump runs and sends the pump's
// events at its end (protocol_server.cpp, pump: deliver, then events.flush),
// so a request that still names the old session is answered session_mismatch
// before session.opened reaches the client. The re-authentication closes the
// socket that event arrives on: the auth reply naming another session than
// the one the client held is then the epoch.
test('(23) a session_mismatch answered before session.opened still makes the epoch: the re-authentication names another session', async () => {
  const r = rig();
  const first = await synced(r);
  const before = r.client.getState();
  const NEW = 'ses_0000000000000bee';
  r.script.sessionId = NEW;
  r.script.sync = chunksOf(seq.base.document, 'r3', '8', seq.base.documentHash);
  await assert.rejects(r.client.request('engine.status', {}), (e: unknown) => e instanceof ProtocolError && e.code === 'session_mismatch');
  await until(() => r.sockets.length === 2, 'the re-authentication');
  // The event of the open, on the socket the client has left: never read.
  first.deliver({ schema: 'siann.event.v1', seq: '8', sessionId: NEW, revision: 'r3', type: 'session.opened', documentHash: seq.base.documentHash });
  r.last().onopen?.();
  await until(() => r.client.getState().syncCount === before.syncCount + 1, 'the sync of the opened session');
  assert.equal(r.client.getState().sessionId, NEW);
  assert.equal(r.client.getState().epoch, before.epoch + 1, 'the session the engine switched to is one epoch');
  assert.ok(
    r.states.every((s) => s.sessionId !== NEW || s.epoch === before.epoch + 1),
    'the client never names the opened session under the old epoch',
  );
  // The same session again in a later auth reply (a plain reconnect) is no epoch.
  r.last().serverClose();
  r.scheduler.fire(250);
  await until(() => r.sockets.length === 3, 'the reconnect');
  r.last().onopen?.();
  await until(() => r.client.getState().status === 'connected', 'connected again');
  await settle();
  assert.equal(r.client.getState().epoch, before.epoch + 1);
});

// The engine's side of session.create and session.open for the races below:
// the idempotency cache keyed by requestId and checked before the revision
// (Protocol v0 items 2 and 5), then expectedRevision against the head, then
// the run, counted. The cache is the served session's.
function projectEngine(r: ReturnType<typeof rig>) {
  const engine = { cache: new Map<string, Message>(), head: 'r1', runs: 0 };
  r.script.other = (message) => {
    if (message.method === 'engine.status') return { ok: true, result: { device: null } };
    if (message.method !== 'session.create' && message.method !== 'session.open') return null;
    const cached = engine.cache.get(message.requestId!);
    if (cached) return cached;
    if (message.expectedRevision !== undefined && message.expectedRevision !== engine.head) {
      return { ok: false, error: { code: 'revision_mismatch', message: `expected revision ${String(message.expectedRevision)} but the head is ${engine.head}` } };
    }
    engine.runs += 1;
    return { ok: false, error: { code: 'already_exists', message: 'something already exists at this path' } };
  };
  return engine;
}

const mismatch = (e: unknown) => e instanceof ProtocolError && e.code === 'session_mismatch';

// The transport thread refuses a stale sessionId as soon as serveNew set the
// new one, while the command thread has not yet delivered session.create's
// own answer (protocol_server.cpp, onMessage and serveNew): the mismatch of a
// poll can come first, and the re-authentication closes the socket the
// create's answer is on. The engine did create the project and serves it.
for (const method of ['session.create', 'session.open'] as const) {
  test(`(24) a ${method} whose answer is lost to the re-authentication resolves with the engine's cached answer for the session it serves`, async () => {
    const r = rig();
    const first = await synced(r);
    const before = r.client.getState();
    const engine = projectEngine(r);
    const NEW = 'ses_0000000000000bee';
    const params = method === 'session.create' ? { path: 'C:/projects/New.siann', name: 'New' } : { path: 'C:/projects/New.siann' };
    const answer = { sessionId: NEW, revision: 'r1', documentHash: seq.base.documentHash };
    // The request reaches the engine, which runs it; its answer is never read.
    first.handler = null;
    const pending = r.client.request(method, params);
    let settled = false;
    pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    const sent = first.sent[first.sent.length - 1]!;
    assert.equal(sent.method, method);
    engine.cache.set(sent.requestId!, { ok: true, result: answer });
    r.script.sessionId = NEW;
    r.script.sync = chunksOf(seq.base.document, 'r1', '8', seq.base.documentHash);
    // A poll that still names the old session is refused before that answer.
    serve(first, r.script);
    await assert.rejects(r.client.request('engine.status', {}), mismatch);
    await until(() => r.sockets.length === 2, 'the re-authentication');
    await settle();
    assert.equal(settled, false, 'the request waits for the new connection instead of failing as disconnected');
    r.last().onopen?.();
    assert.deepEqual(await pending, answer);
    const again = r.last().requests(method);
    assert.equal(again.length, 1, 'asked once on the new connection');
    assert.equal(again[0]!.requestId, sent.requestId, 'the same requestId: the idempotency cache answers it');
    assert.equal(again[0]!.sessionId, NEW, 'naming the session the auth reply named');
    assert.equal(again[0]!.expectedRevision, 'r0', 'with a revision no head has, so a miss runs nothing');
    assert.deepEqual(again[0]!.params, params);
    assert.equal(engine.runs, 0, 'nothing ran a second time');
    await until(() => r.client.getState().syncCount === before.syncCount + 1, 'the sync of the created session');
    assert.equal(r.client.getState().sessionId, NEW);
    assert.equal(r.client.getState().epoch, before.epoch + 1);
  });
}

test('(25) a lost session.create rejects as disconnected, and runs nothing, when the engine does not serve what it asked for', async () => {
  const lose = async (r: ReturnType<typeof rig>) => {
    const first = await synced(r);
    const engine = projectEngine(r);
    first.handler = null;
    const pending = r.client.request('session.create', { path: 'C:/projects/New.siann', name: 'New' });
    const outcome: Promise<{ result?: unknown; error?: unknown }> = pending.then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    const sent = first.sent[first.sent.length - 1]!;
    r.script.sessionId = 'ses_0000000000000bee';
    r.script.sync = chunksOf(seq.base.document, 'r1', '8', seq.base.documentHash);
    serve(first, r.script);
    await assert.rejects(r.client.request('engine.status', {}), mismatch);
    await until(() => r.sockets.length === 2, 'the re-authentication');
    return { engine, sent, outcome };
  };
  const disconnected = (o: { result?: unknown; error?: unknown }) => o.error instanceof ProtocolError && o.error.code === 'disconnected';

  // (a) Another client's session.open switched the session: the create was
  // refused itself (session_mismatch, never cached), so the cache misses and
  // the revision that no head has stops it before it runs.
  {
    const r = rig();
    const { engine, sent, outcome } = await lose(r);
    r.last().onopen?.();
    assert.ok(disconnected(await outcome), 'a miss is the disconnected it was before');
    assert.equal(engine.runs, 0, 'the create did not run against a session the user never saw');
    assert.equal(r.last().requests('session.create')[0]!.requestId, sent.requestId);
    // The next request of the window is unaffected.
    assert.deepEqual(await r.client.request('engine.status', {}), { device: null });
  }
  // (b) An answer for another session than the one served is never taken.
  {
    const r = rig();
    const { engine, sent, outcome } = await lose(r);
    engine.cache.set(sent.requestId!, { ok: true, result: { sessionId: 'ses_000000000000c0de', revision: 'r1', documentHash: seq.base.documentHash } });
    r.last().onopen?.();
    assert.ok(disconnected(await outcome));
  }
  // (c) The engine's own refusal of the create, cached, is the answer.
  {
    const r = rig();
    const { engine, sent, outcome } = await lose(r);
    engine.cache.set(sent.requestId!, { ok: false, error: { code: 'already_exists', message: 'something already exists at this path' } });
    r.last().onopen?.();
    const o = await outcome;
    assert.ok(o.error instanceof ProtocolError && o.error.code === 'already_exists');
  }
  // (d) The new connection closes before it authenticates: disconnected, once.
  {
    const r = rig();
    const { outcome } = await lose(r);
    r.last().serverClose();
    assert.ok(disconnected(await outcome));
  }
  // (e) Any other request of the old session is not carried over.
  {
    const r = rig();
    const first = await synced(r);
    projectEngine(r);
    first.handler = null;
    const save = r.client.request('session.save', {}).then(
      () => null,
      (error: unknown) => error,
    );
    r.script.sessionId = 'ses_0000000000000bee';
    r.script.sync = chunksOf(seq.base.document, 'r1', '8', seq.base.documentHash);
    serve(first, r.script);
    await assert.rejects(r.client.request('engine.status', {}), mismatch);
    const error = await save;
    assert.ok(error instanceof ProtocolError && error.code === 'disconnected');
    r.last().onopen?.();
    await until(() => r.client.getState().status === 'connected', 'connected');
    await settle();
    assert.equal(r.last().requests('session.save').length, 0, 'a request that named the old session is never sent to the new one');
  }
});

// The disconnect banner's witness (m5c-ui-feedback-window; UI redesign 11.1):
// a command or a gesture unanswered at the loss may be missing. A gesture's
// end commits a revision as command.execute does, so both are counted; a
// request that commits nothing is not.
test('(26) unansweredAtLoss counts command.execute and gesture.end unanswered when the connection is lost', async () => {
  const r = rig();
  const socket = await synced(r);
  socket.handler = null;
  const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
  void quiet(r.client.request('command.execute', { expectedRevision: 'r1', commands: [] }));
  void quiet(r.client.request('gesture.end', { target: { ref: 'track:t1', param: 'gain' }, value: -3000 }));
  void quiet(r.client.request('engine.status', {}));
  socket.serverClose();
  await settle();
  assert.equal(r.client.unansweredAtLoss(), 2);
});

// Fix round 2 and the landing (UI redesign 11.1; acceptance 1: "nothing is
// lost" only for what the engine confirmed): every request that commits a
// revision counts, not only command.execute and gesture.end: Apply
// (plan.apply), a merged proposal, an applied plan's Undo (plan.rollback),
// Undo and Redo, an inserted plugin (plugin.instantiate commits plugin.insert
// inside the request, Protocol plugins v0), a recovered take's Keep, and every
// request that ends a recording or an automation write pass, which then
// commits: transport.stop, transport.record, transport.locate ("ends it the
// same way", Protocol engine v0), automation.arm (a disarm) and gesture.cancel
// (Protocol automation v0, "Passes"), engine.select_device (it stops the
// transport), session.open and session.create (they commit into the old
// session first). Reads and the transport's other moves do not.
test('(27) unansweredAtLoss counts every request that commits a revision, and no read', async () => {
  const committing = [
    'plan.apply',
    'proposal.merge',
    'plan.rollback',
    'session.undo',
    'session.redo',
    'plugin.instantiate',
    'record.recover_take',
    'transport.stop',
    'transport.record',
    'transport.locate',
    'automation.arm',
    'gesture.cancel',
    'engine.select_device',
    'session.open',
    'session.create',
  ];
  for (const method of committing) {
    const r = rig();
    const socket = await synced(r);
    socket.handler = null;
    void r.client.request(method, {}).catch(() => undefined);
    void r.client.request('engine.status', {}).catch(() => undefined);
    void r.client.request('transport.play', {}).catch(() => undefined);
    void r.client.request('session.save', {}).catch(() => undefined);
    void r.client.request('job.status', { jobId: 'job_1' }).catch(() => undefined);
    socket.serverClose();
    await settle();
    assert.equal(r.client.unansweredAtLoss(), 1, method);
  }
});

// Every request the app sends is classified (REQUEST_KINDS), from the
// protocol documents (docs/schemas/protocol-*.md): the test reads the app's
// sources for every protocol method they name (the methods of
// engine.capabilities, fixtures/capabilities-full.json, which
// test/protocol-parity.test.js keeps equal to the engine's table and the
// documents), so a request added later fails here until it is classified.
test('(28) every protocol method the app names is classified as committing, ending, a job or neither', () => {
  const app = path.resolve(__dirname, '..', '..', '..');
  const methods = new Set<string>((JSON.parse(fs.readFileSync(path.join(app, 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as { methods: string[] }).methods);
  const named = new Set<string>();
  // model/lan-scopes.ts sends nothing: it is the engine's scope table (every method beside the
  // scope that grants it, m7-lan-mode), which names methods the app never asks for.
  const TABLES = new Set(['lan-scopes.ts']);
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(entry.name) && !TABLES.has(entry.name)) for (const match of fs.readFileSync(file, 'utf8').matchAll(/['"`]([a-z_]+\.[a-z_]+)['"`]/g)) if (methods.has(match[1]!)) named.add(match[1]!);
    }
  };
  walk(path.join(app, 'src'));
  assert.ok(named.size > 40, 'the sources were read');
  const unclassified = [...named].filter((method) => !(method in REQUEST_KINDS)).sort();
  assert.deepEqual(unclassified, [], 'classify each in REQUEST_KINDS (model/session-client.ts) from its protocol document');
  const stale = Object.keys(REQUEST_KINDS).filter((method) => !methods.has(method)).sort();
  assert.deepEqual(stale, [], 'only protocol methods are classified: a command goes through command.execute');
});

// The classification itself, listed: what the protocol documents say commits.
test('(29) the requests that commit, that end a recording or a pass, and that answer with a job', () => {
  const of = (kind: string) => Object.keys(REQUEST_KINDS).filter((method) => REQUEST_KINDS[method] === kind).sort();
  // A revision inside the request (Protocol core v0; gestures v0; plugins v0, "plugin.instantiate").
  assert.deepEqual(of('commits'), ['command.execute', 'gesture.end', 'plan.apply', 'plan.rollback', 'plugin.instantiate', 'proposal.merge', 'session.redo', 'session.undo']);
  // What a running recording or write pass leaves is committed (Protocol engine v0, "Recording"; automation v0, "Passes").
  assert.deepEqual(of('ends'), ['automation.arm', 'engine.select_device', 'gesture.cancel', 'session.create', 'session.open', 'transport.locate', 'transport.record', 'transport.stop']);
  // The reply is a job, polled with job.status (Protocol core v0, "job.status"; engine v0, "media.import" and "record.recover_take").
  assert.deepEqual(of('job'), ['media.import', 'record.recover_take', 'render.start']);
  // Unanswered, a committing or ending request may be missing; so may a Keep, whose reply says whether its job was taken.
  assert.deepEqual([...COMMITTING].sort(), [...of('commits'), ...of('ends'), 'record.recover_take'].sort());
  for (const method of ['engine.status', 'session.save', 'session.sync', 'session.fetch', 'transport.play', 'plan.approve', 'plan.reject', 'proposal.discard', 'audition.preview', 'gesture.begin', 'gesture.update', 'job.status', 'plugin.approve']) {
    assert.equal(REQUEST_KINDS[method], 'none', method);
    assert.ok(!COMMITTING.has(method), method);
  }
});

// The record state and its actions (m5b-ui-recording; UI redesign 3.1, 3.5;
// 10.11, 18 and 21; docs/schemas/protocol-engine-v0.md, "Recording";
// protocol-events-v1.md, "record.changed" and the auth reply's and
// session.sync's pendingTakes):
//
// - RecordStore reads engine.status at each connection and sync, follows
//   record.changed (whoever armed: another connection's change shows) and the
//   results of the transport and record methods; an engine.status asked before
//   a newer event is dropped; forgotten while the engine is away.
// - An early end (endedBy overflow, disk or device) is reported once per take.
// - The session client keeps pendingTakes from the auth reply and replaces it
//   with each sync's.
// - RecordController sends one record.arm per toggle, one transport.record per
//   Record, one track.set_input and one track.set_monitor per choice, and
//   record.recover_take for Keep and Discard (Keep is a job, polled until it
//   ends; m6b-commit-off-thread); it says why a control is
//   disabled (no device, no input, nothing armed, recording) and sends nothing
//   then; a refusal becomes one toast.
//
// - A loop recording (m6b-ui-loop-record): the state carries committing, loop and
//   each take's pass; while committing Record and the In selector of a track
//   whose take commits are blocked; a recording that went on after an overflow
//   is reported once per track when it ends, with the length of the gap, and is
//   no early end. Without features.loopRecording none of it is read.
//
// Runs the real SessionClient against a fake socket for the store, and a fake
// client for the controller.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { refusalText } from '../../src/renderer/i18n/errors';
import { translator } from '../../src/renderer/i18n/t';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { TrackEntity } from '../../src/renderer/model/document';
import { parseEngineStatus, type EngineStatus } from '../../src/renderer/model/engine-status';
import { parsePendingTakes } from '../../src/renderer/model/pending-takes';
import {
  type DeferredInput,
  RecordController,
  RecordStore,
  bindRecordCommands,
  earlyEndLine,
  nextMonitor,
  parseRecordState,
  recordGates,
  continuedLine,
  type ContinuedGap,
} from '../../src/renderer/model/record';
import { RecordingFeed } from '../../src/renderer/model/record-clip';
import { ProtocolError, SessionClient, type ClientState, type EventMessage } from '../../src/renderer/model/session-client';
import { FakeScheduler, FakeSocket, settle, until, type Message } from './support/fakes';
import { sequence } from './support/sequence';
import { snapshotOf, track } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;

const ENDPOINT = { port: 4100, token: 'tok' };
const CAPS = { methods: ['engine.status', 'record.arm', 'transport.record', 'record.recover_take', 'session.sync'], features: { recording: true } };
const SEQUENCE = sequence();
const SYNC = SEQUENCE.sync;
const BASE = Number(SEQUENCE.base.seq);
const SESSION = SEQUENCE.sessionId;

const PENDING = [{ takeId: 'take_a1', trackId: 'trk_1', channels: 1, sampleRate: 48000, startFrame: '96000', endedBy: 'device', overflows: '0' }];

interface Engine {
  status: { recording: boolean; armed: string[] };
  pendingAuth: unknown;
  pendingSync: unknown;
  held: Message[];
  hold: boolean;
}

function connect(engine: Engine, onEarlyEnd?: (takeId: string, endedBy: string) => void, caps: unknown = CAPS) {
  const sockets: FakeSocket[] = [];
  const scheduler = new FakeScheduler();
  const client = new SessionClient({
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      socket.handler = (message) => {
        if (message.type === 'auth') {
          socket.deliver({ type: 'auth', ok: true, sessionId: SESSION, revision: SEQUENCE.base.revision, seq: SEQUENCE.base.seq, pendingTakes: engine.pendingAuth });
          return;
        }
        const reply = (result: unknown) => socket.deliver({ requestId: message.requestId, ok: true, result });
        if (message.method === 'engine.capabilities') reply(caps);
        else if (message.method === 'session.sync') {
          const cursor = message.params?.cursor;
          const chunk = cursor === undefined ? SYNC[0] : SYNC[SYNC.findIndex((c) => c.next === cursor) + 1];
          reply(cursor === undefined ? { ...chunk, pendingTakes: engine.pendingSync } : chunk);
        } else if (message.method === 'engine.status') {
          if (engine.hold) engine.held.push(message);
          else reply({ device: null, cycle: false, click: { enabled: false, gainMilliDb: -12000 }, ...engine.status });
        }
      };
      sockets.push(socket);
      queueMicrotask(() => socket.onopen?.());
      return socket;
    },
    currentEndpoint: async () => ENDPOINT,
    schedule: scheduler.schedule,
  });
  const store = new RecordStore(client, { onEarlyEnd: (take) => onEarlyEnd?.(take.takeId, take.endedBy ?? '') });
  client.connect(ENDPOINT);
  return { client, store, sockets, socket: () => sockets[sockets.length - 1]!, scheduler };
}

const changed = (seq: number, state: Record<string, unknown>) => ({
  schema: 'siann.event.v1',
  seq: String(BASE + seq),
  sessionId: SESSION,
  type: 'record.changed',
  recording: false,
  armed: [],
  takes: [],
  ...state,
});

test('parses the record state of record.arm, a transport result, engine.status and record.changed; anything else is null', () => {
  const take = { takeId: 'take_1', trackId: 'trk_1', startFrame: null, durableFrames: '0' };
  assert.deepEqual(parseRecordState({ recording: true, armed: ['trk_1'], takes: [take] }), {
    recording: true,
    committing: false,
    armed: ['trk_1'],
    loop: null,
    takes: [{ ...take, pass: 1, firstPass: 1, endedBy: null, overflows: null }],
  });
  // A transport result and engine.status carry no takes: null, kept by the store.
  assert.deepEqual(parseRecordState({ playing: true, position: '0', cycle: false, recording: false, armed: [] }), { recording: false, committing: false, armed: [], loop: null, takes: null });
  // A loop recording's fields (protocol-events-v1.md, record.changed in the third pass).
  const loop = { left: '96000', right: '288000' };
  const third = parseRecordState({ recording: true, committing: false, armed: ['trk_1'], loop, takes: [{ takeId: 'take_3f2a', trackId: 'trk_1', startFrame: '96000', durableFrames: '408000', pass: 3 }] });
  assert.deepEqual(third?.loop, loop);
  assert.equal(third?.takes?.[0]?.pass, 3);
  assert.equal(parseRecordState({ recording: false, committing: true, armed: [], takes: [] })?.committing, true);
  assert.equal(parseRecordState({ recording: true, armed: [], loop: { left: 96000, right: 'x' }, takes: [] })?.loop, null, 'a malformed loop is none');
  assert.equal(parseRecordState({ playing: true, cycle: false }), null);
  assert.equal(parseRecordState({ recording: 'yes', armed: [] }), null);
  assert.equal(parseRecordState({ recording: true, armed: [3] }), null);
  assert.equal(parseRecordState(null), null);
});

test('parses pendingTakes: a list of takes, null without the field', () => {
  assert.deepEqual(parsePendingTakes(PENDING), [{ takeId: 'take_a1', trackId: 'trk_1', channels: 1, sampleRate: 48000, startFrame: '96000', endedBy: 'device', overflows: '0' }]);
  assert.deepEqual(parsePendingTakes([{ takeId: 'take_b', trackId: null, channels: 2, sampleRate: 44100, startFrame: null }]), [
    { takeId: 'take_b', trackId: null, channels: 2, sampleRate: 44100, startFrame: null, endedBy: null, overflows: null },
  ]);
  assert.deepEqual(parsePendingTakes([{ trackId: 'x' }, 4]), []);
  assert.equal(parsePendingTakes(undefined), null);
});

test('seeded from engine.status at connect, then kept by record.changed and by results', async () => {
  const engine: Engine = { status: { recording: false, armed: ['trk_2'] }, pendingAuth: [], pendingSync: [], held: [], hold: false };
  const t = connect(engine);
  assert.equal(t.store.getSnapshot(), null);
  await until(() => t.store.getSnapshot() !== null, 'the first engine.status');
  assert.deepEqual(t.store.getSnapshot(), { recording: false, committing: false, armed: ['trk_2'], loop: null, takes: [] });
  // Another connection arms trk_1: the event says so.
  t.socket().deliver(changed(1, { armed: ['trk_1', 'trk_2'] }));
  await until(() => t.store.getSnapshot()?.armed.length === 2, 'record.changed');
  // A recording starts; the take's first frame arrives later.
  t.store.apply({ playing: true, position: '96000', cycle: false, click: { enabled: false, gainMilliDb: -12000 }, recording: true, armed: ['trk_1', 'trk_2'] });
  assert.equal(t.store.getSnapshot()?.recording, true);
  const take = { takeId: 'take_1', trackId: 'trk_1', startFrame: '96000', durableFrames: '0' };
  t.socket().deliver(changed(2, { recording: true, armed: ['trk_1', 'trk_2'], takes: [take] }));
  await until(() => t.store.getSnapshot()?.takes.length === 1, 'the take');
  // A result without takes keeps them.
  t.store.apply({ recording: true, armed: ['trk_1', 'trk_2'], playing: true, cycle: false });
  assert.equal(t.store.getSnapshot()?.takes[0]?.startFrame, '96000');
  let notified = 0;
  t.store.subscribe(() => (notified += 1));
  t.store.apply({ recording: true, armed: ['trk_1', 'trk_2'], takes: [take] });
  assert.equal(notified, 0, 'the same state tells nobody');
});

test('an engine.status asked before a newer record.changed is dropped; forgotten while away, read again after a reconnect', async () => {
  const engine: Engine = { status: { recording: false, armed: [] }, pendingAuth: [], pendingSync: [], held: [], hold: true };
  const t = connect(engine);
  await until(() => engine.held.length === 1, 'engine.status asked');
  t.socket().deliver(changed(1, { armed: ['trk_1'] }));
  await until(() => t.store.getSnapshot()?.armed[0] === 'trk_1', 'record.changed');
  t.socket().deliver({ requestId: engine.held[0]!.requestId, ok: true, result: { device: null, cycle: false, click: { enabled: false, gainMilliDb: 0 }, recording: false, armed: [] } });
  await settle();
  assert.deepEqual(t.store.getSnapshot()?.armed, ['trk_1']);
  engine.hold = false;
  engine.status = { recording: true, armed: ['trk_3'] };
  t.socket().serverClose();
  assert.equal(t.store.getSnapshot(), null);
  t.scheduler.fire(250);
  await until(() => t.store.getSnapshot()?.armed[0] === 'trk_3', 'the reconnect read');
  assert.equal(t.store.getSnapshot()?.recording, true);
});

test('an early end is reported once per take, with its reason; a stop is not', async () => {
  const ends: string[] = [];
  const engine: Engine = { status: { recording: true, armed: ['trk_1', 'trk_2'] }, pendingAuth: [], pendingSync: [], held: [], hold: false };
  const t = connect(engine, (takeId, endedBy) => ends.push(`${takeId}:${endedBy}`));
  await until(() => t.store.getSnapshot() !== null, 'engine.status');
  const ended = (endedBy: string, takeId: string, trackId: string) => ({ takeId, trackId, startFrame: '0', durableFrames: '48000', endedBy, overflows: '12' });
  t.socket().deliver(changed(1, { recording: false, armed: ['trk_1', 'trk_2'], takes: [ended('overflow', 'take_1', 'trk_1'), ended('overflow', 'take_2', 'trk_2')] }));
  await until(() => ends.length === 2, 'the early ends');
  // The same end again (another record.changed) is not reported twice.
  t.socket().deliver(changed(2, { recording: false, armed: [], takes: [ended('overflow', 'take_1', 'trk_1'), ended('overflow', 'take_2', 'trk_2')] }));
  await settle();
  assert.deepEqual(ends, ['take_1:overflow', 'take_2:overflow']);
  t.socket().deliver(changed(3, { recording: false, armed: [], takes: [ended('stop', 'take_3', 'trk_1')] }));
  await settle();
  assert.equal(ends.length, 2, 'a stop is no early end');
  // Each reason has its line, in every locale.
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t2 = translator(locale);
    const lines = ['overflow', 'disk', 'device'].map((reason) => earlyEndLine({ takeId: 'take_9', trackId: 'trk_1', startFrame: '0', durableFrames: '0', pass: 1, firstPass: 1, endedBy: reason, overflows: '3' }, 'Vox', t2));
    assert.equal(new Set(lines).size, 3, `${locale}: three reasons`);
    for (const line of lines) assert.ok(line.includes('Vox'), `${locale}: names the track: ${line}`);
  }
});

test('the session client keeps pendingTakes from the auth reply and replaces it with each sync\'s', async () => {
  const engine: Engine = { status: { recording: false, armed: [] }, pendingAuth: PENDING, pendingSync: PENDING, held: [], hold: false };
  const t = connect(engine);
  await until(() => (t.client.getState().pendingTakes ?? []).length === 1, 'the auth reply\'s pendingTakes');
  assert.equal(t.client.getState().pendingTakes?.[0]?.takeId, 'take_a1');
  await until(() => t.client.getState().syncCount === 1, 'the first sync');
  // A gap's sync lists none any more.
  engine.pendingSync = [];
  t.socket().deliver({ schema: 'siann.event.v1', seq: String(BASE + 5), sessionId: SESSION, type: 'plan.changed' });
  await until(() => t.client.getState().pendingTakes?.length === 0, 'the sync\'s pendingTakes');
});

// ---- the controller, on a fake client.

interface Sent {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const DEVICE = { id: 'fake', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 256, outputLatencyFrames: 256, input: { id: 'fake', channels: 2, latencyFrames: 256 } };

function rig(options: { tracks?: TrackEntity[]; status?: EngineStatus | null; caps?: Capabilities; answer?: (method: string, params: Record<string, unknown>) => unknown; pending?: unknown; blocked?: () => boolean; engineStatus?: unknown; deferred?: (setStatus: (next: EngineStatus | null) => void) => DeferredInput } = {}) {
  const sent: Sent[] = [];
  const toasts: string[] = [];
  const toastDetails: Array<string | undefined> = [];
  const early: string[] = [];
  const continued: ContinuedGap[] = [];
  const tracks = options.tracks ?? [{ ...track('trk_1'), input: { port: 0, channels: 1 } }, track('trk_2')];
  const snapshot = snapshotOf(tracks.map((t) => t.id), tracks, [], []);
  const listeners = new Set<() => void>();
  const events = new Map<string, Set<(event: EventMessage) => void>>();
  let state: ClientState = {
    status: 'connected',
    sessionId: 'ses_1',
    revision: 'r1',
    about: null,
    lastSeq: '1',
    syncCount: 1,
    connections: 1,
    error: null,
    legend: null,
    capabilities: options.caps ?? FULL,
    epoch: 0,
    pendingTakes: parsePendingTakes(options.pending ?? []) ?? [],
  };
  const request = async (method: string, params: Record<string, unknown>) => {
    // The store's own engine.status reads are not the controller's requests.
    if (method !== 'engine.status') sent.push({ method, params });
    const result = method === 'engine.status' ? (options.engineStatus ?? {}) : (options.answer?.(method, params) ?? {});
    if (result instanceof Error) throw result;
    return result;
  };
  const client = {
    request,
    execute: (commands: readonly unknown[]) => request('command.execute', { commands }),
    getState: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    onEvent: (type: string, fn: (event: EventMessage) => void) => {
      if (!events.has(type)) events.set(type, new Set());
      events.get(type)!.add(fn);
      return () => void events.get(type)!.delete(fn);
    },
  };
  const scheduler = new FakeScheduler();
  let status = options.status === undefined ? parseEngineStatus({ device: DEVICE }) : options.status;
  const store = new RecordStore(client, { onEarlyEnd: (take) => early.push(`${take.takeId}:${take.endedBy}`), onContinued: (gap) => continued.push(gap) });
  const controller = new RecordController({
    client,
    model: { getSnapshot: () => snapshot },
    store,
    status: { getSnapshot: () => status, subscribe: () => () => undefined },
    capabilities: () => capabilitySelector(client.getState().capabilities),
    toasts: {
      push: (text: string, _reword?: unknown, options?: { detail?: unknown }) => {
        toastDetails.push(typeof options?.detail === 'string' ? options.detail : undefined);
        return toasts.push(text);
      },
    },
    locale: () => 'en',
    schedule: scheduler.schedule,
    ...(options.blocked ? { blocked: options.blocked } : {}),
    ...(options.deferred ? { deferredInput: options.deferred((next) => (status = next)) } : {}),
  });
  return {
    sent,
    toasts,
    toastDetails,
    early,
    continued,
    scheduler,
    store,
    controller,
    set(patch: Partial<ClientState>) {
      state = { ...state, ...patch };
      for (const fn of [...listeners]) fn();
    },
    emit(type: string, fields: Record<string, unknown>) {
      for (const fn of [...(events.get(type) ?? [])]) fn({ schema: 'siann.event.v1', seq: '9', type, ...fields });
    },
  };
}

test('the gates: record enable and Record need features.recording and the methods, monitor features.monitoring and track.set_monitor, the input track.set_input', () => {
  assert.deepEqual(recordGates(capabilitySelector(FULL)), { record: true, monitor: true, input: true });
  const without = { ...FULL, features: { ...FULL.features, recording: false, monitoring: false } };
  assert.deepEqual(recordGates(capabilitySelector(without)), { record: false, monitor: false, input: false });
  const noMonitor = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'track.set_monitor') };
  assert.equal(recordGates(capabilitySelector(noMonitor)).monitor, false);
  const noArm = { ...FULL, methods: (FULL.methods ?? []).filter((m) => m !== 'record.arm') };
  assert.equal(recordGates(capabilitySelector(noArm)).record, false);
  assert.deepEqual(recordGates(capabilitySelector(null)), { record: false, monitor: false, input: false });
});

test('arming sends one record.arm per toggle and follows the answer; disarming likewise', async () => {
  const r = rig({ answer: (method, params) => (method === 'record.arm' ? { recording: false, armed: params.armed ? [params.trackId] : [], takes: [] } : {}) });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_1'), null);
  assert.equal(r.controller.toggleArm('trk_1'), true);
  await settle();
  assert.deepEqual(r.sent, [{ method: 'record.arm', params: { trackId: 'trk_1', armed: true } }]);
  assert.equal(r.controller.isArmed('trk_1'), true);
  assert.equal(r.controller.toggleArm('trk_1'), true);
  await settle();
  assert.deepEqual(r.sent.at(-1), { method: 'record.arm', params: { trackId: 'trk_1', armed: false } });
  assert.equal(r.controller.isArmed('trk_1'), false);
});

// macOS's first start (m5c-ui-device-choice; UI redesign 11.1): no input is open
// and one waits for the first record enable or monitor.
function deferral(opens: boolean) {
  let pending = true;
  let opened = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    opened: () => opened,
    release: () => release(),
    hook: (setStatus: (next: EngineStatus | null) => void) => ({
      pending: () => pending,
      open: async () => {
        opened += 1;
        await gate;
        pending = false;
        if (opens) setStatus(parseEngineStatus({ device: DEVICE }));
      },
      subscribe: () => () => undefined,
    }),
  };
}
const NO_INPUT = parseEngineStatus({ device: { ...DEVICE, input: null } });
const armAnswer = (method: string, params: Record<string, unknown>) => (method === 'record.arm' ? { recording: false, armed: [params.trackId], takes: [] } : {});

test('a deferred input: the first record enable opens it, then arms; a second click while it opens sends nothing', async () => {
  const d = deferral(true);
  const r = rig({ status: NO_INPUT, deferred: d.hook, answer: armAnswer });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_1'), null, 'the control is live: it opens the input');
  assert.equal(r.controller.recordBlock(), 'nothingArmed');
  assert.equal(r.controller.toggleArm('trk_1'), true);
  assert.equal(r.controller.toggleArm('trk_1'), false);
  assert.deepEqual([d.opened(), r.sent.length], [1, 0]);
  d.release();
  await settle();
  assert.deepEqual(r.sent, [{ method: 'record.arm', params: { trackId: 'trk_1', armed: true } }]);
  assert.equal(d.opened(), 1);
});

// Since m5c-ui-record-path (UI redesign 11.1, macOS): the track takes the
// first free port of its width and is armed, one press.
test('a deferred input on a track without one: the input opens, the track takes the first free port of its width, then arms', async () => {
  const d = deferral(true);
  const r = rig({ status: NO_INPUT, deferred: d.hook });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_2'), null);
  r.controller.toggleArm('trk_2');
  d.release();
  await settle();
  assert.deepEqual(r.sent.map((s) => s.method), ['command.execute', 'record.arm']);
  assert.deepEqual((r.sent[0]!.params.commands as Array<{ op: string; trackId: string }>).map((c) => [c.op, c.trackId]), [['track.set_input', 'trk_2']]);
  assert.deepEqual(r.sent[1]!.params, { trackId: 'trk_2', armed: true });
});

test('a deferred input that does not open: nothing arms, and the reason is the missing input', async () => {
  const d = deferral(false);
  const r = rig({ status: NO_INPUT, deferred: d.hook });
  r.store.apply({ recording: false, armed: [], takes: [] });
  r.controller.toggleArm('trk_1');
  d.release();
  await settle();
  assert.deepEqual(r.sent, []);
  assert.equal(r.controller.armBlock('trk_1'), 'noInput');
});

test('a deferred input: monitoring on opens it and sets the monitor; monitoring off does not', async () => {
  const d = deferral(true);
  const r = rig({ status: NO_INPUT, deferred: d.hook, tracks: [track('trk_1'), { ...track('trk_2'), monitor: 'input' } as TrackEntity] });
  assert.equal(r.controller.toggleMonitor('trk_2'), true);
  await settle();
  assert.equal(d.opened(), 0);
  assert.equal(r.controller.toggleMonitor('trk_1'), true);
  d.release();
  await settle();
  assert.equal(d.opened(), 1);
  assert.deepEqual(r.sent.map((s) => s.params), [
    { commands: [{ op: 'track.set_monitor', trackId: 'trk_2', monitor: 'off' }] },
    { commands: [{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'input' }] },
  ]);
});

test('arming is blocked, with the reason, and sends nothing: no device, no input open, a track without an input or beyond the open one, recording', async () => {
  const noDevice = rig({ status: parseEngineStatus({ device: null, deviceError: { code: 'no_device' } }) });
  noDevice.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(noDevice.controller.armBlock('trk_1'), 'noDevice');
  const noInput = rig({ status: parseEngineStatus({ device: { ...DEVICE, input: null } }) });
  noInput.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(noInput.controller.armBlock('trk_1'), 'noInput');
  const r = rig({ tracks: [{ ...track('trk_1'), input: { port: 2, channels: 2 } }, track('trk_2')] });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_2'), 'noTrackInput');
  assert.equal(r.controller.armBlock('trk_1'), 'inputUnavailable');
  assert.equal(r.controller.toggleArm('trk_2'), false);
  const recording = rig();
  recording.store.apply({ recording: true, armed: ['trk_1'], takes: [] });
  assert.equal(recording.controller.armBlock('trk_1'), 'recording');
  assert.equal(recording.controller.toggleArm('trk_1'), false);
  const disconnected = rig();
  disconnected.set({ status: 'disconnected' });
  assert.equal(disconnected.controller.armBlock('trk_1'), 'disconnected');
  await settle();
  for (const each of [noDevice, noInput, r, recording, disconnected]) assert.deepEqual(each.sent, []);
});

test('Record sends transport.record on and off, and is blocked with the reason: no device, no input, nothing armed', async () => {
  const r = rig({ answer: (method, params) => (method === 'transport.record' ? { playing: true, position: '0', cycle: false, click: { enabled: false, gainMilliDb: -12000 }, recording: params.enabled, armed: ['trk_1'] } : {}) });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.recordBlock(), 'nothingArmed');
  assert.equal(r.controller.toggleRecord(), false);
  r.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.toggleRecord(), true);
  await settle();
  assert.deepEqual(r.sent, [{ method: 'transport.record', params: { enabled: true } }]);
  assert.equal(r.store.getSnapshot()?.recording, true);
  // While recording, Record ends the take (and playback goes on).
  assert.equal(r.controller.toggleRecord(), true);
  await settle();
  assert.deepEqual(r.sent.at(-1), { method: 'transport.record', params: { enabled: false } });
  const noInput = rig({ status: parseEngineStatus({ device: { ...DEVICE, input: null } }) });
  noInput.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  assert.equal(noInput.controller.recordBlock(), 'noInput');
  const noDevice = rig({ status: parseEngineStatus({ device: null }) });
  noDevice.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  assert.equal(noDevice.controller.recordBlock(), 'noDevice');
});

test('a refused arm or Record is one toast: what happened, then the engine\'s code small', async () => {
  const r = rig({ answer: () => new ProtocolError('no_input', 'no input is open') });
  r.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  r.controller.toggleRecord();
  await settle();
  assert.deepEqual(r.toasts, [refusalText('no_input', 'no input is open', 'en')]);
  assert.ok(!r.toasts[0]!.startsWith('no_input'), 'the text never leads with the code');
  assert.deepEqual(r.toastDetails, ['no_input']);
});

test('the input and the monitor are one command.execute each, from the document', async () => {
  const r = rig({ tracks: [{ ...track('trk_1'), input: { port: 0, channels: 1 } }, { ...track('trk_2'), monitor: 'auto' } as TrackEntity] });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.setInput('trk_1', { port: 0, channels: 2 }), true);
  assert.equal(r.controller.setInput('trk_1', null), true);
  // The input already set sends nothing.
  assert.equal(r.controller.setInput('trk_1', { port: 0, channels: 1 }), false);
  assert.equal(r.controller.toggleMonitor('trk_1'), true);
  assert.equal(r.controller.toggleMonitor('trk_2'), true);
  await settle();
  assert.deepEqual(
    r.sent.map((s) => s.params.commands),
    [
      [{ op: 'track.set_input', trackId: 'trk_1', input: { port: 0, channels: 2 } }],
      [{ op: 'track.set_input', trackId: 'trk_1', input: null }],
      [{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'input' }],
      [{ op: 'track.set_monitor', trackId: 'trk_2', monitor: 'off' }],
    ],
  );
  assert.equal(nextMonitor('off'), 'input');
  assert.equal(nextMonitor('input'), 'off');
  assert.equal(nextMonitor('auto'), 'off');
  // A recorded track's input cannot change while it records (track_recording).
  const recording = rig();
  recording.store.apply({ recording: true, armed: ['trk_1'], takes: [] });
  assert.equal(recording.controller.inputBlock('trk_1'), 'recording');
  assert.equal(recording.controller.setInput('trk_1', null), false);
  assert.equal(recording.controller.inputBlock('trk_2'), null);
});

test('pending takes: Keep and Discard are record.recover_take, and a decided take leaves the list', async () => {
  const two = [...PENDING, { takeId: 'take_b2', trackId: 'trk_2', channels: 2, sampleRate: 48000, startFrame: '0' }];
  const r = rig({ pending: two, answer: (method, params) => (method === 'record.recover_take' ? (params.accept ? { revision: 'r9' } : { takeId: params.takeId, trashed: true }) : {}) });
  assert.deepEqual(r.controller.pendingTakes().map((p) => p.takeId), ['take_a1', 'take_b2']);
  let told = 0;
  r.controller.subscribePending(() => (told += 1));
  assert.equal(await r.controller.recoverTake('take_a1', true), true);
  assert.equal(await r.controller.recoverTake('take_b2', false), true);
  assert.deepEqual(r.sent, [
    { method: 'record.recover_take', params: { takeId: 'take_a1', accept: true } },
    { method: 'record.recover_take', params: { takeId: 'take_b2', accept: false } },
  ]);
  assert.deepEqual(r.controller.pendingTakes(), []);
  assert.ok(told >= 2);
  // A take being recorded now is not offered.
  const live = rig({ pending: PENDING });
  live.store.apply({ recording: true, armed: ['trk_1'], takes: [{ takeId: 'take_a1', trackId: 'trk_1', startFrame: null, durableFrames: '0' }] });
  assert.deepEqual(live.controller.pendingTakes(), []);
});

test('Keep follows the job: the take stays listed while job.status says queued or running, and leaves once it is done', async () => {
  const states = ['queued', 'running', 'done'];
  const r = rig({
    pending: PENDING,
    answer: (method) => (method === 'record.recover_take' ? { jobId: 'job_4', kind: 'record.recover_take', state: 'queued' } : { jobId: 'job_4', kind: 'record.recover_take', state: states.shift(), result: { revision: { id: 'r9' }, takeId: 'take_a1' } }),
  });
  let ended: boolean | null = null;
  void r.controller.recoverTake('take_a1', true).then((ok) => (ended = ok));
  await settle();
  assert.deepEqual(r.sent, [{ method: 'record.recover_take', params: { takeId: 'take_a1', accept: true } }], 'the first poll waits for its timer');
  for (const left of [2, 1]) {
    r.scheduler.fire(100);
    await settle();
    assert.deepEqual(r.sent.at(-1), { method: 'job.status', params: { jobId: 'job_4' } });
    assert.equal(states.length, left);
    assert.equal(ended, null);
    assert.deepEqual(r.controller.pendingTakes().map((p) => p.takeId), ['take_a1']);
  }
  r.scheduler.fire(100);
  await settle();
  assert.equal(ended, true);
  assert.deepEqual(r.controller.pendingTakes(), []);
  assert.equal(r.scheduler.pending().length, 0);
  assert.equal(r.toasts.length, 0);
});

// The disconnect banner's witness (m5c-ui-feedback-window; UI redesign 11.1):
// an accepted Keep is a job (Protocol engine v0, "record.recover_take": "An
// accept is a job, as media.import is"), in flight from the reply that names
// it until job.status says it ended. Unanswered it is not one yet (the
// client counts it, COMMITTING), and a Discard never is.
test('recovering counts an accepted Keep as a job in flight until its job ends, done or failed', async () => {
  for (const end of ['done', 'failed']) {
    const states = ['running', end];
    let reply: (() => void) | null = null;
    const r = rig({
      pending: PENDING,
      answer: (method, params) => {
        if (method === 'record.recover_take' && params.accept === false) return { takeId: params.takeId, trashed: true };
        if (method === 'record.recover_take') return new Promise((resolve) => (reply = () => resolve({ jobId: 'job_4', kind: 'record.recover_take', state: 'queued' })));
        return { jobId: 'job_4', kind: 'record.recover_take', state: states.shift(), error: { code: 'io_error', message: 'x' } };
      },
    });
    assert.equal(r.controller.recovering, 0);
    void r.controller.recoverTake('take_a1', true);
    await settle();
    assert.equal(r.controller.recovering, 0, 'unanswered: not a job yet');
    reply!();
    await settle();
    assert.equal(r.controller.recovering, 1, 'accepted: a job in flight');
    assert.equal(await r.controller.recoverTake('take_b2', false), true);
    assert.equal(r.controller.recovering, 1, 'a Discard is answered at once and is no job');
    r.scheduler.fire(100);
    await settle();
    assert.equal(r.controller.recovering, 1, 'still running');
    r.scheduler.fire(100);
    await settle();
    assert.equal(r.controller.recovering, 0, `ended ${end}`);
  }
});

test('a Keep whose job fails keeps the take listed and says why once; so does a job.status that is refused', async () => {
  const reply = { jobId: 'job_4', kind: 'record.recover_take', state: 'queued' };
  const failed = rig({
    pending: PENDING,
    answer: (method) => (method === 'record.recover_take' ? reply : { ...reply, state: 'failed', error: { code: 'invalid_state', message: 'not now' } }),
  });
  const keep = failed.controller.recoverTake('take_a1', true);
  await settle();
  failed.scheduler.fire(100);
  assert.equal(await keep, false);
  assert.deepEqual(failed.toasts, [refusalText('invalid_state', 'not now', 'en')]);
  assert.deepEqual(failed.controller.pendingTakes().map((p) => p.takeId), ['take_a1']);

  const refused = rig({ pending: PENDING, answer: (method) => (method === 'record.recover_take' ? reply : new ProtocolError('not_found', 'no such job')) });
  const gone = refused.controller.recoverTake('take_a1', true);
  await settle();
  refused.scheduler.fire(100);
  assert.equal(await gone, false);
  assert.equal(refused.toasts.length, 1);
  assert.deepEqual(refused.controller.pendingTakes().map((p) => p.takeId), ['take_a1']);
});

test('the edit guard (4.5 C5; 10.11, 22): while a proposal is heard starting Record, the input, the monitor and Keep send nothing and the keys decline; a stop, record enable and Discard go', async () => {
  let heard = true;
  const two = [...PENDING, { takeId: 'take_b2', trackId: 'trk_2', channels: 2, sampleRate: 48000, startFrame: '0' }];
  const r = rig({
    blocked: () => heard,
    pending: two,
    answer: (method, params) =>
      method === 'record.arm'
        ? { recording: false, armed: params.armed ? [params.trackId] : [], takes: [] }
        : method === 'transport.record'
          ? { playing: Boolean(params.enabled), position: '0', cycle: false, click: { enabled: false, gainMilliDb: -12000 }, recording: params.enabled, armed: ['trk_1'] }
          : method === 'record.recover_take'
            ? params.accept
              ? { revision: 'r9' }
              : { takeId: params.takeId, trashed: true }
            : {},
  });
  r.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  assert.equal(r.controller.guarded(), true);
  assert.equal(r.controller.recordBlock(), 'guard', 'Record says the guard is why');
  assert.equal(r.controller.toggleRecord(), false);
  assert.equal(r.controller.inputBlock('trk_1'), 'guard');
  assert.equal(r.controller.setInput('trk_1', null), false);
  assert.equal(r.controller.toggleMonitor('trk_1'), false);
  assert.equal(await r.controller.recoverTake('take_a1', true), false, 'Keep commits onto main');
  const commands = new CommandRegistry();
  const off = bindRecordCommands(commands, r.controller, { selectedTrack: () => 'trk_2' });
  assert.equal(commands.run('window', 'transport.record'), false, 'Num * and Ctrl+Shift+R decline');
  await settle();
  assert.equal(r.sent.length, 0, 'nothing sent');
  assert.equal(r.toasts.length, 0, 'no toast');
  // Record enable is engine state (no revision holds it), and Discard moves files to the trash: both go.
  assert.equal(r.controller.armBlock('trk_2'), 'noTrackInput');
  assert.equal(r.controller.toggleArm('trk_1'), true);
  assert.equal(await r.controller.recoverTake('take_b2', false), true);
  await settle();
  assert.deepEqual(
    r.sent.map((s) => s.method),
    ['record.arm', 'record.recover_take'],
  );
  assert.deepEqual(r.controller.pendingTakes().map((p) => p.takeId), ['take_a1'], 'the kept take is still pending');
  // A recording that runs is stopped, guard or not.
  r.store.apply({ recording: true, armed: ['trk_1'], takes: [] });
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.toggleRecord(), true);
  await settle();
  assert.deepEqual(r.sent.at(-1), { method: 'transport.record', params: { enabled: false } });
  // With main heard everything goes again.
  heard = false;
  r.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  assert.equal(r.controller.guarded(), false);
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.inputBlock('trk_1'), null);
  assert.equal(commands.run('window', 'transport.record'), true);
  assert.equal(r.controller.setInput('trk_1', null), true);
  assert.equal(r.controller.toggleMonitor('trk_1'), true);
  assert.equal(await r.controller.recoverTake('take_a1', true), true);
  await settle();
  assert.deepEqual(r.sent.slice(-4).map((s) => (s.method === 'command.execute' ? (s.params.commands as Array<{ op: string }>)[0]!.op : s.method)), ['transport.record', 'track.set_input', 'track.set_monitor', 'record.recover_take']);
  off();
});

test('R arms the selected track (project scope) and Num * / Ctrl+Shift+R toggle Record (window); each declines when it would send nothing', async () => {
  const r = rig({ answer: (method, params) => (method === 'record.arm' ? { recording: false, armed: params.armed ? [params.trackId] : [], takes: [] } : {}) });
  r.store.apply({ recording: false, armed: [], takes: [] });
  const commands = new CommandRegistry();
  let selected: string | null = null;
  const off = bindRecordCommands(commands, r.controller, { selectedTrack: () => selected });
  assert.equal(commands.run('project', 'track.recordEnable'), false, 'no track selected');
  selected = 'trk_1';
  assert.equal(commands.run('project', 'track.recordEnable'), true);
  await settle();
  assert.deepEqual(r.sent, [{ method: 'record.arm', params: { trackId: 'trk_1', armed: true } }]);
  assert.equal(commands.run('window', 'transport.record'), true);
  await settle();
  assert.deepEqual(r.sent.at(-1), { method: 'transport.record', params: { enabled: true } });
  off();
  assert.equal(commands.run('window', 'transport.record'), false);
});

// ---- loop recording in the app (m6b-ui-loop-record).

const LOOP = { left: '96000', right: '288000' };
const NO_LOOP_CAPS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-no-loop-recording.json'), 'utf8')) as Capabilities;
const wireTake = (takeId: string, trackId: string, startFrame: string | null, durableFrames: string, more: Record<string, unknown> = {}) => ({ takeId, trackId, startFrame, durableFrames, pass: 1, ...more });
const over = { endedBy: 'overflow', overflows: '12' };
const stop = { endedBy: 'stop', overflows: '0' };

test('the store carries committing, loop and pass; a transport result keeps them, and the ended loop stays known while committing', () => {
  const r = rig();
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: LOOP, takes: [wireTake('take_1', 'trk_1', '96000', '0', { pass: 3 })] });
  assert.deepEqual(r.store.getSnapshot()?.loop, LOOP);
  assert.equal(r.store.getSnapshot()?.takes[0]?.pass, 3);
  r.store.apply({ playing: true, position: '0', cycle: true, recording: true, armed: ['trk_1'] });
  assert.deepEqual(r.store.getSnapshot()?.loop, LOOP, 'a transport result names no loop');
  r.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '96000', '400000', { pass: 3, ...stop })] });
  assert.equal(r.store.getSnapshot()?.committing, true);
  assert.deepEqual(r.store.getSnapshot()?.loop, LOOP, 'the takes that commit were cut by it');
  r.store.apply({ playing: false, position: '0', cycle: true, recording: false, armed: ['trk_1'] });
  assert.equal(r.store.getSnapshot()?.committing, true, 'a transport result does not say it ended');
  r.emit('record.changed', { recording: false, committing: false, armed: ['trk_1'], loop: null, takes: [] });
  assert.equal(r.store.getSnapshot()?.committing, false);
  assert.equal(r.store.getSnapshot()?.loop, null);
});

// The engine answers transport.record before it publishes record.changed
// (protocol_server.cpp, syncRecordState): the result names neither the takes
// nor committing.
test('a result that says the recording ended waits for the state with its takes: no state between them is neither recording nor committing', async () => {
  const r = rig({ answer: (method) => (method === 'transport.record' ? { playing: true, position: '140000', cycle: true, recording: false, armed: ['trk_1'] } : {}) });
  const feed = new RecordingFeed(r.store, null, { getSnapshot: () => ({ entities: {} }), subscribe: () => () => undefined });
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: LOOP, takes: [wireTake('take_1', 'trk_1', '96000', '0')] });
  const seen: Array<{ busy: boolean; clips: number }> = [];
  const off = r.store.subscribe(() => seen.push({ busy: r.store.getSnapshot()!.recording || r.store.getSnapshot()!.committing, clips: feed.clips(140000n).length }));
  assert.equal(r.controller.toggleRecord(), true);
  await settle();
  assert.equal(feed.clips(140000n).length, 1, 'the red clip stays');
  assert.equal(r.controller.inputBlock('trk_1'), 'recording', 'the input waits too');
  // A second press in between starts nothing.
  r.controller.toggleRecord();
  await settle();
  assert.deepEqual(r.sent.map((s) => s.params), [{ enabled: false }, { enabled: false }]);
  r.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '96000', '44000', stop)] });
  assert.deepEqual([r.store.getSnapshot()?.recording, r.store.getSnapshot()?.committing], [false, true]);
  assert.deepEqual(feed.clips(150000n), [{ takeId: 'take_1', trackId: 'trk_1', start: 96000n, end: 140000n }]);
  assert.ok(seen.length > 0 && seen.every((s) => s.busy && s.clips === 1), JSON.stringify(seen));
  off();
  r.emit('record.changed', { recording: false, committing: false, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '96000', '44000', stop)] });
  assert.deepEqual([r.store.getSnapshot()?.recording, r.store.getSnapshot()?.committing], [false, false]);
  feed.destroy();
});

test('an engine.status after a sync ends a recording whose record.changed was missed', async () => {
  const r = rig({ engineStatus: { recording: false, armed: ['trk_1'] } });
  await settle();
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '0', '0')] });
  r.store.apply({ playing: true, cycle: false, recording: false, armed: ['trk_1'] });
  assert.equal(r.store.getSnapshot()?.recording, true);
  r.set({ syncCount: 2 });
  await settle();
  assert.equal(r.store.getSnapshot()?.recording, false);
});

// The events a sync covers are never handed over and engine.status has no
// committing, so a commit that ended under a sync is told by nothing.
test('a sync ends committing: the record.changed it covers is never seen, and Record and the input are free again', async () => {
  const committing = { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '0', '48000', stop)] };
  const r = rig({ engineStatus: { recording: false, armed: ['trk_1'] } });
  await settle();
  r.emit('record.changed', { ...committing, recording: true, committing: false, loop: LOOP, takes: [wireTake('take_1', 'trk_1', '0', '0')] });
  r.emit('record.changed', committing);
  assert.equal(r.controller.recordBlock(), 'committing');
  // Not a sync: a new revision of the same model.
  r.set({ revision: 'r2' });
  assert.equal(r.controller.recordBlock(), 'committing');
  r.set({ syncCount: 2 });
  // A transport result before the engine.status answer drops that answer, and not the end of the commit.
  r.store.apply({ playing: false, position: '0', cycle: false, recording: false, armed: ['trk_1'] });
  await settle();
  assert.equal(r.store.getSnapshot()?.committing, false);
  assert.equal(r.store.getSnapshot()?.loop, null);
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.inputBlock('trk_1'), null);
  assert.deepEqual([r.early, r.continued], [[], []]);
  // An engine that still commits says so with its next record.changed.
  r.emit('record.changed', committing);
  assert.equal(r.controller.recordBlock(), 'committing');
});

test('a gap over the record.changed that ends a commit, through the real client', async () => {
  const engine: Engine = { status: { recording: false, armed: ['trk_1'] }, pendingAuth: [], pendingSync: [], held: [], hold: false };
  const t = connect(engine, undefined, { ...CAPS, features: { recording: true, loopRecording: true } });
  await until(() => t.store.getSnapshot() !== null, 'engine.status');
  t.socket().deliver(changed(1, { committing: true, armed: ['trk_1'], takes: [wireTake('take_1', 'trk_1', '0', '48000', stop)] }));
  await until(() => t.store.getSnapshot()?.committing === true, 'the commit');
  const syncs = t.client.getState().syncCount;
  t.socket().deliver({ schema: 'siann.event.v1', seq: String(BASE + 5), sessionId: SESSION, type: 'plan.changed' });
  await until(() => t.client.getState().syncCount === syncs + 1, 'the sync');
  await settle();
  assert.equal(t.store.getSnapshot()?.committing, false);
});

test('a take\'s first pass: 1 for a track\'s first take, the pass a continuation take is first seen in', () => {
  const r = rig();
  const first = () => r.store.getSnapshot()?.takes.map((t) => t.firstPass);
  const changed = (takes: unknown[]) => r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: LOOP, takes });
  // This window saw the recording only from its third pass on.
  changed([wireTake('take_1', 'trk_1', '96000', '0', { pass: 3 })]);
  assert.deepEqual(first(), [1]);
  const ended = wireTake('take_1', 'trk_1', '96000', '390000', { pass: 3, ...over });
  // Its first frame is not in yet: neither is the pass it begins in.
  changed([ended, wireTake('take_2', 'trk_1', null, '0', { pass: 3 })]);
  changed([ended, wireTake('take_2', 'trk_1', '99000', '0', { pass: 4 })]);
  assert.deepEqual(first(), [1, 4]);
  changed([ended, wireTake('take_2', 'trk_1', '99000', '0', { pass: 5 })]);
  assert.deepEqual(first(), [1, 4]);
});

test('while a recording commits Record and the input of its tracks are blocked and send nothing; record enable is free; all go again when it ends', async () => {
  const r = rig({ tracks: [{ ...track('trk_1'), input: { port: 0, channels: 1 } }, { ...track('trk_2'), input: { port: 1, channels: 1 } }] });
  const state = (committing: boolean) => ({ recording: false, committing, armed: ['trk_1'], loop: null, takes: [wireTake('take_1', 'trk_1', '0', '48000', stop)] });
  r.emit('record.changed', state(true));
  assert.equal(r.controller.recordBlock(), 'committing');
  assert.equal(r.controller.inputBlock('trk_1'), 'committing');
  assert.equal(r.controller.inputBlock('trk_2'), null, 'no take of it commits');
  assert.equal(r.controller.armBlock('trk_1'), null);
  assert.equal(r.controller.armBlock('trk_2'), null);
  assert.equal(r.controller.toggleRecord(), false);
  assert.equal(r.controller.setInput('trk_1', null), false);
  await settle();
  assert.equal(r.sent.length, 0);
  assert.equal(r.toasts.length, 0);
  r.emit('record.changed', state(false));
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.inputBlock('trk_1'), null);
  assert.equal(r.controller.toggleRecord(), true);
  assert.equal(r.controller.setInput('trk_1', null), true);
  await settle();
  assert.deepEqual(r.sent.map((s) => s.method), ['transport.record', 'command.execute']);
});

test('a recording that went on after an overflow is reported once, when it ends, with its gap (protocol-engine-v0.md\'s example)', () => {
  const r = rig();
  const ended = wireTake('take_3f2a', 'trk_1', '96000', '240128', over);
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [ended, wireTake('take_9c41', 'trk_1', null, '0')] });
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [ended, wireTake('take_9c41', 'trk_1', '339200', '48000')] });
  assert.deepEqual([r.early, r.continued], [[], []], 'nothing at the overflow');
  // A transport result ends it without its takes; record.changed has them.
  r.store.apply({ playing: true, position: '400000', cycle: false, recording: false, armed: ['trk_1'] });
  assert.deepEqual(r.continued, []);
  const done = { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [ended, wireTake('take_9c41', 'trk_1', '339200', '60000', stop)] };
  r.emit('record.changed', done);
  // 96000 + 240128 = 336128; the new take begins at 339200.
  assert.deepEqual(r.continued, [{ trackId: 'trk_1', gapFrames: '3072', gaps: 1 }]);
  r.emit('record.changed', done);
  r.emit('record.changed', { ...done, committing: false });
  assert.equal(r.continued.length, 1, 'once');
  assert.deepEqual(r.early, []);
});

// [96000, 288000): L = 192000. The place a take ends at, the pass it ends in and
// the pass the next one begins in are counted by hand from the spec's cut rule
// (architecture, "Loop recording").
test('the gaps of a loop recording count the passes between a take\'s end and the next one\'s start, summed per track', () => {
  const r = rig();
  const takes = (last: Record<string, unknown>) => [
    // Pass 1 is 192000 frames, 48000 more end at 144000 in pass 2.
    wireTake('take_a', 'trk_1', '96000', '240000', { pass: 2, ...over }),
    // From 147072 in pass 2 (a gap of 3072) to 286000 in the same pass.
    wireTake('take_b', 'trk_1', '147072', '138928', { pass: 2, ...over }),
    // From 98000 in pass 3: 2000 to the right locator and 2000 past the left one,
    // a gap of 4000. 300000 frames from there cross one wrap and end in pass 4.
    wireTake('take_c', 'trk_1', '98000', '300000', { pass: 4, ...last }),
    // The other track's take ends exactly at the right locator, its next begins 500 into pass 2.
    wireTake('take_d', 'trk_2', '100000', '188000', { pass: 1, ...over }),
    wireTake('take_e', 'trk_2', '96500', '1000', { pass: 2, ...last }),
  ];
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1', 'trk_2'], loop: LOOP, takes: takes({}) });
  r.emit('record.changed', { recording: false, committing: true, armed: ['trk_1', 'trk_2'], loop: null, takes: takes(stop) });
  assert.deepEqual(r.continued, [
    { trackId: 'trk_1', gapFrames: '7072', gaps: 2 },
    { trackId: 'trk_2', gapFrames: '500', gaps: 1 },
  ]);
  assert.deepEqual(r.early, []);
});

test('an overflow nothing follows is an early end, as disk and device are: at the take limit, and when the take that went on captured nothing', () => {
  const r = rig();
  const first = wireTake('take_1', 'trk_1', '0', '48000', over);
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', '50000', '1000', over)] });
  assert.deepEqual(r.early, ['take_2:overflow'], 'the last take of the track overflowed and none follows');
  r.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', '50000', '1000', over)] });
  assert.deepEqual(r.early, ['take_2:overflow']);
  assert.deepEqual(r.continued, [{ trackId: 'trk_1', gapFrames: '2000', gaps: 1 }]);

  const empty = rig();
  empty.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', null, '0')] });
  assert.deepEqual(empty.early, []);
  empty.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', null, '0', stop)] });
  assert.deepEqual([empty.early, empty.continued], [['take_1:overflow'], []]);

  const disk = rig();
  disk.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', '50000', '0')] });
  disk.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [first, wireTake('take_2', 'trk_1', '50000', '4800', { endedBy: 'disk', overflows: '0' })] });
  assert.deepEqual(disk.early, ['take_2:disk']);
  assert.equal(disk.continued.length, 1);
});

test('a recording whose end this window did not see is not reported as continued', () => {
  const r = rig();
  r.emit('record.changed', { recording: false, committing: false, armed: [], loop: null, takes: [wireTake('take_1', 'trk_1', '0', '48000', over), wireTake('take_2', 'trk_1', '50000', '1000', stop)] });
  assert.deepEqual([r.early, r.continued], [[], []]);
});

test('the line of a continued recording names the track and the length of the gap in every locale', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const line = continuedLine('Vox', { trackId: 'trk_1', gapFrames: '3072', gaps: 1 }, 48000, translator(locale));
    assert.ok(line.includes('Vox'), `${locale}: ${line}`);
    // 3072 frames at 48 kHz.
    assert.ok(line.includes('64 ms'), `${locale}: ${line}`);
  }
});

test('without features.loopRecording the state is M5b\'s: no committing, no loop, pass 1, and an overflow is an early end at once', () => {
  const r = rig({ caps: NO_LOOP_CAPS });
  const takes = [wireTake('take_1', 'trk_1', '96000', '240128', { pass: 2, ...over }), wireTake('take_2', 'trk_1', '147072', '0', { pass: 2 })];
  r.emit('record.changed', { recording: true, committing: false, armed: ['trk_1'], loop: LOOP, takes });
  assert.equal(r.store.getSnapshot()?.loop, null);
  assert.deepEqual(r.store.getSnapshot()?.takes.map((t) => [t.pass, t.firstPass]), [[1, 1], [1, 1]]);
  assert.deepEqual(r.early, ['take_1:overflow']);
  r.emit('record.changed', { recording: false, committing: true, armed: ['trk_1'], loop: null, takes: [takes[0], { ...takes[1], ...stop, durableFrames: '4800' }] });
  assert.equal(r.store.getSnapshot()?.committing, false);
  assert.equal(r.controller.recordBlock(), null);
  assert.equal(r.controller.inputBlock('trk_1'), null);
  assert.deepEqual([r.early, r.continued], [['take_1:overflow'], []]);
});

// ---- the record path (m5c-ui-record-path; UI redesign 11.1, "From plugged in to recording").

const monoTrack = (id: string, input?: { port: number; channels: number }) => ({ ...track(id), channels: 1, ...(input ? { input } : {}) }) as TrackEntity;
const ARM_OR_SET = (method: string, params: Record<string, unknown>) => (method === 'record.arm' ? { recording: false, armed: [params.trackId], takes: [] } : {});
const commandsOf = (sent: Array<{ method: string; params: Record<string, unknown> }>) => sent.map((s) => (s.method === 'command.execute' ? s.params.commands : s.method));

test('choosing an input on the card sends one track.set_input and, after it succeeded, one record.arm', async () => {
  const r = rig({ tracks: [monoTrack('trk_1', { port: 0, channels: 1 }), monoTrack('trk_3')], answer: ARM_OR_SET });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_3'), 'noTrackInput');
  assert.equal(r.controller.chooseInputAndArm('trk_3', { port: 1, channels: 1 }), true);
  await settle();
  assert.deepEqual(commandsOf(r.sent), [[{ op: 'track.set_input', trackId: 'trk_3', input: { port: 1, channels: 1 } }], 'record.arm']);
  assert.deepEqual(r.sent.at(-1), { method: 'record.arm', params: { trackId: 'trk_3', armed: true } });
  assert.equal(r.controller.isArmed('trk_3'), true);
  assert.deepEqual(r.toasts, []);
});

test('a refused input sends no arm and raises one toast; under the edit guard nothing is sent', async () => {
  const r = rig({ tracks: [monoTrack('trk_1', { port: 0, channels: 1 }), monoTrack('trk_3')], answer: (method) => (method === 'command.execute' ? new ProtocolError('stale_revision', 'stale') : {}) });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.chooseInputAndArm('trk_3', { port: 1, channels: 1 }), true);
  await settle();
  assert.deepEqual(r.sent.map((s) => s.method), ['command.execute']);
  assert.deepEqual(r.toasts, [refusalText('stale_revision', 'stale', 'en')]);
  const guarded = rig({ tracks: [monoTrack('trk_3')], blocked: () => true, answer: ARM_OR_SET });
  guarded.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(guarded.controller.chooseInputAndArm('trk_3', { port: 1, channels: 1 }), false);
  await settle();
  assert.deepEqual([guarded.sent, guarded.toasts], [[], []]);
});

// macOS's waiting input opened with `channels` inputs.
function deferralOf(channels: number) {
  let pending = true;
  let opened = 0;
  return {
    opened: () => opened,
    hook: (setStatus: (next: EngineStatus | null) => void) => ({
      pending: () => pending,
      open: async () => {
        opened += 1;
        pending = false;
        setStatus(parseEngineStatus({ device: { ...DEVICE, input: { id: 'fake', channels, latencyFrames: 256 } } }));
      },
      subscribe: () => () => undefined,
    }),
  };
}

test('macOS: a record enable on a track without an input opens the waiting input, sets the first free port of its width, then arms', async () => {
  const d = deferralOf(2);
  const r = rig({ status: NO_INPUT, deferred: d.hook, tracks: [monoTrack('trk_1', { port: 0, channels: 1 }), monoTrack('trk_3')], answer: ARM_OR_SET });
  r.store.apply({ recording: false, armed: [], takes: [] });
  assert.equal(r.controller.armBlock('trk_3'), null, 'the press opens the input');
  assert.equal(r.controller.toggleArm('trk_3'), true);
  await settle();
  assert.equal(d.opened(), 1);
  assert.deepEqual(commandsOf(r.sent), [[{ op: 'track.set_input', trackId: 'trk_3', input: { port: 1, channels: 1 } }], 'record.arm']);
  assert.deepEqual(r.sent.at(-1)?.params, { trackId: 'trk_3', armed: true });
});

test('macOS: with no port of the track\'s width, or under the edit guard, nothing is sent and the input card is reported', async () => {
  const d = deferralOf(1);
  const stereo = { ...track('trk_9'), name: 'Pad', channels: 2 } as TrackEntity;
  const r = rig({ status: NO_INPUT, deferred: d.hook, tracks: [stereo], answer: ARM_OR_SET });
  r.store.apply({ recording: false, armed: [], takes: [] });
  const blocked: unknown[] = [];
  const off = r.controller.onBlocked((card, anchor) => blocked.push([card, anchor]));
  assert.equal(r.controller.toggleArm('trk_9'), true);
  await settle();
  assert.deepEqual(r.sent, []);
  assert.deepEqual(blocked, [['trackInput', { button: 'arm', trackId: 'trk_9' }]]);
  off();
  let heard = true;
  const g = deferralOf(2);
  const guarded = rig({ status: NO_INPUT, deferred: g.hook, tracks: [monoTrack('trk_3')], blocked: () => heard, answer: ARM_OR_SET });
  guarded.store.apply({ recording: false, armed: [], takes: [] });
  const seen: unknown[] = [];
  guarded.controller.onBlocked((card) => seen.push(card));
  guarded.controller.toggleArm('trk_3');
  await settle();
  assert.deepEqual([guarded.sent, seen], [[], ['trackInput']]);
  heard = false;
});

test('setMonitor sends one track.set_monitor for off, auto and input, nothing for the mode already set, and is held by the edit guard', async () => {
  let heard = false;
  const r = rig({ tracks: [monoTrack('trk_1', { port: 0, channels: 1 }), { ...monoTrack('trk_2'), monitor: 'auto' } as TrackEntity], blocked: () => heard });
  assert.equal(r.controller.setMonitor('trk_1', 'auto'), true);
  assert.equal(r.controller.setMonitor('trk_1', 'input'), true);
  assert.equal(r.controller.setMonitor('trk_2', 'off'), true);
  assert.equal(r.controller.setMonitor('trk_1', 'off'), false, 'trk_1 is off in the document');
  assert.equal(r.controller.setMonitor('trk_2', 'auto'), false, 'trk_2 is auto already');
  assert.equal(r.controller.setMonitor('trk_x', 'input'), false, 'no such track');
  heard = true;
  assert.equal(r.controller.setMonitor('trk_1', 'input'), false);
  await settle();
  assert.deepEqual(commandsOf(r.sent), [
    [{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'auto' }],
    [{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'input' }],
    [{ op: 'track.set_monitor', trackId: 'trk_2', monitor: 'off' }],
  ]);
  // The click keeps its toggle: off to input, input or auto to off.
  heard = false;
  r.sent.length = 0;
  assert.equal(r.controller.toggleMonitor('trk_1'), true);
  assert.equal(r.controller.toggleMonitor('trk_2'), true);
  await settle();
  assert.deepEqual(commandsOf(r.sent), [[{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'input' }], [{ op: 'track.set_monitor', trackId: 'trk_2', monitor: 'off' }]]);
  const without = rig({ caps: { ...FULL, features: { ...FULL.features, monitoring: false } } });
  assert.equal(without.controller.setMonitor('trk_1', 'input'), false);
});

test('setMonitor tells its caller whether the engine accepted the mode: after the command, after a refusal, and when the guard holds it once the input opened', async () => {
  const answers: boolean[] = [];
  const r = rig({ tracks: [monoTrack('trk_1', { port: 0, channels: 1 })] });
  assert.equal(r.controller.setMonitor('trk_1', 'input', (ok) => answers.push(ok)), true);
  assert.equal(answers.length, 0, 'not before the engine answered');
  await settle();
  assert.deepEqual(answers, [true]);
  const refusing = rig({ tracks: [monoTrack('trk_1', { port: 0, channels: 1 })], answer: (method) => (method === 'command.execute' ? new ProtocolError('invalid_params', 'no') : {}) });
  assert.equal(refusing.controller.setMonitor('trk_1', 'input', (ok) => answers.push(ok)), true);
  await settle();
  assert.deepEqual(answers, [true, false]);
  assert.equal(refusing.toasts.length, 1);
  // Nothing sent: no answer.
  assert.equal(r.controller.setMonitor('trk_x', 'input', (ok) => answers.push(ok)), false);
  await settle();
  assert.deepEqual(answers, [true, false]);
  // macOS: the guard came while the input opened, so nothing is sent.
  let heard = false;
  const d = deferralOf(2);
  const waiting = rig({ status: NO_INPUT, deferred: d.hook, tracks: [monoTrack('trk_1')], blocked: () => heard });
  assert.equal(waiting.controller.setMonitor('trk_1', 'input', (ok) => answers.push(ok)), true);
  heard = true;
  await settle();
  assert.deepEqual(answers, [true, false, false]);
  assert.deepEqual(commandsOf(waiting.sent), []);
});

test('setMonitor opens the waiting input first for auto and input, and not for off', async () => {
  const d = deferralOf(2);
  const r = rig({ status: NO_INPUT, deferred: d.hook, tracks: [monoTrack('trk_1'), { ...monoTrack('trk_2'), monitor: 'input' } as TrackEntity] });
  assert.equal(r.controller.setMonitor('trk_2', 'off'), true);
  await settle();
  assert.equal(d.opened(), 0);
  assert.equal(r.controller.setMonitor('trk_1', 'auto'), true);
  await settle();
  assert.equal(d.opened(), 1);
  assert.deepEqual(commandsOf(r.sent), [[{ op: 'track.set_monitor', trackId: 'trk_2', monitor: 'off' }], [{ op: 'track.set_monitor', trackId: 'trk_1', monitor: 'auto' }]]);
});

test('R and Num * open the card at their button when a card case blocks them, and still decline for the other blocks', async () => {
  const blocked: unknown[] = [];
  const onBlocked = (card: string, anchor: unknown) => void blocked.push([card, anchor]);
  // Nothing armed: Record's card; a track without an input: record enable's.
  const r = rig();
  r.store.apply({ recording: false, armed: [], takes: [] });
  const commands = new CommandRegistry();
  let selected: string | null = 'trk_2';
  const off = bindRecordCommands(commands, r.controller, { selectedTrack: () => selected, onBlocked });
  assert.equal(commands.run('window', 'transport.record'), true);
  assert.equal(commands.run('project', 'track.recordEnable'), true);
  assert.deepEqual(blocked, [
    ['nothingArmed', { button: 'record' }],
    ['trackInput', { button: 'arm', trackId: 'trk_2' }],
  ]);
  selected = null;
  assert.equal(commands.run('project', 'track.recordEnable'), false, 'no track selected');
  off();
  // No device and no input open: the same cards for both keys.
  for (const [status, card] of [[parseEngineStatus({ device: null }), 'noDevice'], [NO_INPUT, 'noInput']] as const) {
    const each = rig({ status });
    each.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
    const seen: unknown[] = [];
    const c = new CommandRegistry();
    bindRecordCommands(c, each.controller, { selectedTrack: () => 'trk_1', onBlocked: (k) => void seen.push(k) });
    assert.equal(c.run('window', 'transport.record'), true);
    assert.equal(c.run('project', 'track.recordEnable'), true);
    assert.deepEqual(seen, [card, card]);
  }
  // Recording keeps record enable's tooltip alone; the guard keeps Record's: both decline, and no card.
  const recording = rig();
  recording.store.apply({ recording: true, armed: ['trk_1'], takes: [] });
  const guarded = rig({ blocked: () => true });
  guarded.store.apply({ recording: false, armed: ['trk_1'], takes: [] });
  const none: unknown[] = [];
  const c1 = new CommandRegistry();
  bindRecordCommands(c1, recording.controller, { selectedTrack: () => 'trk_1', onBlocked: (k) => void none.push(k) });
  const c2 = new CommandRegistry();
  bindRecordCommands(c2, guarded.controller, { selectedTrack: () => 'trk_1', onBlocked: (k) => void none.push(k) });
  assert.equal(c1.run('project', 'track.recordEnable'), false);
  assert.equal(c2.run('window', 'transport.record'), false);
  assert.deepEqual(none, []);
  await settle();
  for (const each of [r, recording, guarded]) assert.deepEqual(each.sent, []);
});

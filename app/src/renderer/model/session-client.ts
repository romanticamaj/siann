// The renderer's protocol client (docs/schemas/protocol-events-v1.md, "Client
// read model"). It authenticates on the engine's command socket with
// events: true, fills the ReadModel with session.sync, advances it with
// session.changed deltas fetched at each event's revision, and resyncs on a
// gap, on revision_unavailable, on a delta that does not hash to the event's
// documentHash, on session.opened, and on a reconnect that missed events or
// reached another engine. Every event envelope names the current session, so
// an event of another session (its session.opened lost in a gap) is adopted
// before the sync; a session_mismatch that no queued event explains
// re-authenticates, since the auth reply is what names the current session.
// The engine answers requests before it sends the events of the same pump, so
// that mismatch can come before the session.opened it follows from, and the
// re-authentication closes the socket the event is on: an auth reply after a
// mismatch that names another session than the one held is the epoch instead.
// A session.create or session.open unanswered at that mismatch may be what
// switched the session: it is asked again on the new connection from the
// engine's idempotency cache, in a way that cannot run it (#askAgain).
// Structural changes are never optimistic: execute() resolves with the
// engine's answer and leaves the model to session.changed.
//
// After each auth it asks engine.capabilities once (UI redesign spec 3.0) and
// keeps the last answer across reconnects. Under SIANN_SHELL_TEST=1 alone a
// test may hand it the answer to use instead (`capabilities`, from
// SIANN_TEST_CAPABILITIES; m5-ui-loop-click), to run the app against an
// engine that lacks methods. On a LAN connection the answer's lan.scope
// hides what that scope denies (lan-scopes.ts; m7-lan-mode).
//
// Framework-free: the socket factory, the endpoint source (the shell's
// preload bridge, read in index.tsx) and the reconnect scheduler are injected.

import type { FetchedEntity, SessionChanged, SyncChunk } from './document';
import { isCapabilities, type Capabilities } from './capabilities';
import { scopedCapabilities } from './lan-scopes';
import { isMeterLegend, type MeterLegend } from './meter-frames';
import { parsePendingTakes, type PendingTake } from './pending-takes';
import { ReadModel, ReadModelError } from './read-model';

export interface EngineEndpoint {
  readonly port: number;
  readonly token: string;
  // The served UI in a plain tab (m7-lan-mode; protocol-lan-v0.md, Served UI):
  // the page's own https origin, whose LAN listener it connects to over wss.
  // Absent: the shell's loopback engine on 127.0.0.1:<port>.
  readonly origin?: string;
}

// The URL of a path on the endpoint's engine: ws/http on the loopback, or
// wss/https on the origin of the served UI.
export function endpointUrl(endpoint: EngineEndpoint, path: string, kind: 'ws' | 'http'): string {
  if (endpoint.origin !== undefined) {
    const host = endpoint.origin.replace(/^https:\/\//, '');
    return `${kind === 'ws' ? 'wss' : 'https'}://${host}${path}`;
  }
  return `${kind}://127.0.0.1:${endpoint.port}${path}`;
}

// The part of the browser WebSocket the client uses.
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface AboutInfo {
  readonly name?: string;
  readonly version?: string;
  readonly license?: string;
  readonly source?: { readonly url?: string; readonly commit?: string; readonly dirty?: boolean };
}

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface ClientState {
  readonly status: ConnectionStatus;
  readonly sessionId: string | null;
  // The auth reply's head revision (the snapshot's is the model's).
  readonly revision: string | null;
  readonly about: AboutInfo | null;
  // The seq of the last event the model reflects (decimal string).
  readonly lastSeq: string | null;
  // Completed session.sync replacements of the model.
  readonly syncCount: number;
  // WebSocket opens since this client was made: a page reload starts it again at 0.
  readonly connections: number;
  // The last failure that left the model behind, for people; not stable.
  readonly error: string | null;
  // The meter legend of the realtime channel (protocol-events-v1.md,
  // "meters.legend"): from the auth reply, replaced by each sync's `meters` and
  // each meters.legend event applied in order; null before the engine has one.
  readonly legend: MeterLegend | null;
  // engine.capabilities, asked once per connection after auth (UI redesign
  // spec 3.0); the last known value is kept across a reconnect, null before
  // the first answer.
  readonly capabilities: Capabilities | null;
  // The session epoch (m5b-ui-project): counts the sessions the engine opened
  // while this client listened, from session.opened (New, Open) or an event
  // that names another session (its session.opened lost in a gap), or from
  // the auth reply of the re-authentication a session_mismatch forced, when it
  // names another session than the one held (its session.opened was on the
  // socket that re-authentication closed). Any other reconnect, even to a
  // restarted engine with a new session id, is not one: what the window keeps
  // per session (selection, view) resets on an epoch.
  readonly epoch: number;
  // The pending takes (m5b-ui-recording; protocol-events-v1.md): from the
  // auth reply, replaced by each sync's; absent before the first answer that
  // carries them (an engine before m5b-engine-record never does).
  readonly pendingTakes?: readonly PendingTake[];
}

export interface SessionClientOptions {
  createSocket: (url: string) => SocketLike;
  currentEndpoint: () => Promise<EngineEndpoint | null>;
  schedule: (fn: () => void, ms: number) => () => void;
  model?: ReadModel;
  reconnectMs?: number;
  // The first delay before a failed session.sync is tried again; each further
  // failure doubles it, up to SYNC_RETRY_MAX_MS.
  syncRetryMs?: number;
  // The status before the first connect (the renderer shows connecting).
  initialStatus?: ConnectionStatus;
  // Test only (index.tsx passes it under SIANN_SHELL_TEST=1 alone): the
  // engine.capabilities answer to use in place of the engine's.
  capabilities?: Capabilities;
  // Test only, the same way (the fidelity run's SIANN_FIDELITY_ENVIRONMENT;
  // UI redesign 10.2): the device of engine.status and the about's name,
  // version, licence and commit, answered in place of the engine's, field by
  // field. The source URL stays the engine's.
  environment?: TestEnvironment;
  // The engine refused the token of the auth frame (invalid_token): the served
  // UI forgets its LAN token and shows the pairing screen (m7-lan-mode).
  onAuthRefused?: (code: string) => void;
}

export interface TestEnvironment {
  readonly device?: Record<string, unknown>;
  readonly engineAbout?: AboutInfo;
}

// The about with the environment's fields over the engine's.
function aboutWith(about: AboutInfo | null, environment: TestEnvironment | undefined): AboutInfo | null {
  const over = environment?.engineAbout;
  if (!over) return about;
  const base = about ?? {};
  const source = { ...(base.source ?? {}), ...(over.source ?? {}) };
  if (base.source?.url !== undefined) source.url = base.source.url;
  else delete (source as { url?: string }).url;
  return { ...base, ...over, source };
}

// A request from the user to a connected agent (m5b-engine-agent-requests,
// protocol-engine-v0.md "Agent requests"): engine state, never a revision.
export type AgentRequestState = 'pending' | 'taken' | 'answered' | 'declined' | 'cancelled' | 'expired';

export interface AgentRequestSelection {
  readonly tracks: readonly string[];
  readonly clips: readonly string[];
}

export interface AgentRequest {
  readonly id: string;
  readonly agentId: string;
  readonly text: string;
  readonly context: {
    readonly selection: AgentRequestSelection;
    readonly locators: unknown;
    readonly cursor: string | null;
    readonly headRevision: string;
  };
  readonly state: AgentRequestState;
  readonly plan?: string;
  readonly message?: string;
  readonly createdAt: string;
}

export class ProtocolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly step?: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export const RECONNECT_MS = 250;
export const SYNC_RETRY_MS = 250;
export const SYNC_RETRY_MAX_MS = 8000;
// The refused requests refused() keeps (background polls add one each).
export const REFUSED_KEPT = 256;
// The requests sent() keeps.
export const SENT_KEPT = 1024;
// A well-formed revision id that no session has as its head (ids start at r1).
// The engine answers a duplicate requestId from its idempotency cache before it
// compares expectedRevision, and answers revision_mismatch without running the
// method when they differ (Protocol v0 items 2 and 5): a duplicate sent with
// this revision reads the cached answer and never runs.
export const NO_HEAD_REVISION = 'r0';
// The methods that make the engine serve another session.
const SERVES_ANOTHER: ReadonlySet<string> = new Set(['session.create', 'session.open']);

// A request that went out on a socket: its method and params.
export interface SentRequest {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

// A request the engine answered: null for ok, else the error's code.
export interface AnsweredRequest extends SentRequest {
  readonly code: string | null;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  readonly sent: SentRequest;
  // The session the request named.
  sessionId: string | null;
  // Asked again after a re-authentication (#askAgain): only the cached answer
  // for the session now served settles it ok.
  again?: boolean;
}

// A request whose answer was on the socket a re-authentication closed.
interface Lost {
  readonly requestId: string;
  readonly pending: Pending;
}

export interface EventMessage {
  readonly schema: string;
  readonly seq: string;
  readonly sessionId?: string;
  readonly type: string;
  readonly [field: string]: unknown;
}

type Work = { kind: 'sync' } | { kind: 'event'; event: EventMessage };

// One authenticated socket: its pending requests and its ordered work queue.
interface Connection {
  readonly socket: SocketLike;
  readonly endpoint: EngineEndpoint;
  readonly pending: Map<string, Pending>;
  readonly queue: Work[];
  // The requests carried over from the connection before, until the auth reply.
  readonly lost: Lost[];
  sessionId: string | null;
  authenticated: boolean;
  draining: boolean;
  closed: boolean;
  // A scheduled retry of a failed session.sync (its cancel), and the failures
  // since the last sync that succeeded.
  syncRetry: (() => void) | null;
  syncFailures: number;
}

function randomPrefix(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isEvent(message: Record<string, unknown>): message is EventMessage {
  return message.schema === 'siann.event.v1' && typeof message.seq === 'string' && typeof message.type === 'string';
}

// Whether `result` (session.create's or session.open's) names `sessionId`.
function servedBy(result: unknown, sessionId: string | null): boolean {
  return result !== null && typeof result === 'object' && (result as { sessionId?: unknown }).sessionId === sessionId;
}

// Every protocol method the app sends, by what it does to the document
// (docs/schemas/protocol-*.md; test/unit/session-client.test.ts (28) fails on
// a method the sources name that is not here):
//   commits  a revision inside the request: command.execute, a gesture's end,
//            Apply, a merge, an applied plan's Undo, Undo and Redo (Protocol
//            core v0, gestures v0), and plugin.instantiate, a job that runs
//            inside the request and commits plugin.insert (Protocol plugins v0).
//   ends     what a running recording or automation write pass leaves is
//            committed: transport.stop, transport.record and transport.locate
//            end a recording (Protocol engine v0, "Recording") and a pass;
//            a disarm (automation.arm) and gesture.cancel end a pass (Protocol
//            automation v0, "Passes"); engine.select_device stops the
//            transport; session.open and session.create commit both into the
//            session being left.
//   job      the reply names a job, polled with job.status: media.import (its
//            end commits media.add), render.start (a file, nothing committed)
//            and an accepted record.recover_take (its end commits the take).
//   none     reads, engine state and what is neither a revision nor a job:
//            session.save writes the checkpoint of a head that exists.
export type RequestKind = 'commits' | 'ends' | 'job' | 'none';

export const REQUEST_KINDS: Readonly<Record<string, RequestKind>> = Object.freeze({
  'agent.cancel_request': 'none',
  'agent.request': 'none',
  'agent.requests': 'none',
  'audition.hear': 'none',
  'audition.preview': 'none',
  'audition.take': 'none',
  'automation.arm': 'ends',
  'automation.arm_state': 'none',
  'command.execute': 'commits',
  'engine.capabilities': 'none',
  'engine.devices': 'none',
  'engine.input_meters': 'none',
  'engine.open_control_panel': 'none',
  'engine.select_device': 'ends',
  'engine.set_main_output': 'none',
  'engine.status': 'none',
  'engine.test_tone': 'none',
  'gesture.begin': 'none',
  'gesture.cancel': 'ends',
  'gesture.end': 'commits',
  'gesture.hold': 'none',
  'gesture.update': 'none',
  'job.status': 'none',
  'media.import': 'job',
  'meter.reset_loudness': 'none',
  'plan.apply': 'commits',
  'plan.approve': 'none',
  'plan.list': 'none',
  'plan.preview': 'none',
  'plan.reject': 'none',
  'plan.rollback': 'commits',
  'plan.status': 'none',
  'plugin.approve': 'none',
  'plugin.close_editor': 'none',
  'plugin.instantiate': 'commits',
  'plugin.open_editor': 'none',
  'plugin.registry': 'none',
  'proposal.discard': 'none',
  'proposal.merge': 'commits',
  'record.arm': 'none',
  'record.recover_take': 'job',
  'render.start': 'job',
  'session.create': 'ends',
  'session.fetch': 'none',
  'session.inspect': 'none',
  'session.open': 'ends',
  'session.redo': 'commits',
  'session.save': 'none',
  'session.sync': 'none',
  'session.undo': 'commits',
  'transport.locate': 'ends',
  'transport.play': 'none',
  'transport.record': 'ends',
  'transport.set_click': 'none',
  'transport.set_count_in': 'none',
  'transport.set_cycle': 'none',
  'transport.set_preroll': 'none',
  'transport.set_punch': 'none',
  'transport.stop': 'ends',
});

// The requests one of which, unanswered at a loss, may be missing (the
// disconnect banner, model/loss-report.ts): those that commit, those that end
// a recording or a pass, and a pending take's Keep, whose reply says whether
// its job was taken (answered, it is a job: RecordController.recovering). A
// file's import and an export are counted as jobs from the moment they are
// asked for (MediaImporter, the export job), so their requests are not here.
export const COMMITTING: ReadonlySet<string> = new Set([
  ...Object.keys(REQUEST_KINDS).filter((method) => REQUEST_KINDS[method] === 'commits' || REQUEST_KINDS[method] === 'ends'),
  'record.recover_take',
]);

function seqOf(text: string): bigint | null {
  return /^\d{1,20}$/.test(text) ? BigInt(text) : null;
}

export class SessionClient {
  readonly model: ReadModel;
  readonly #options: SessionClientOptions;
  readonly #prefix = randomPrefix();
  readonly #listeners = new Set<() => void>();
  readonly #eventListeners = new Map<string, Set<(event: EventMessage) => void>>();
  #nextId = 0;
  #connection: Connection | null = null;
  #retry: (() => void) | null = null;
  // The COMMITTING requests unanswered when the last connection was lost.
  #unansweredAtLoss = 0;
  #state: ClientState = {
    status: 'disconnected',
    sessionId: null,
    revision: null,
    about: null,
    lastSeq: null,
    syncCount: 0,
    connections: 0,
    error: null,
    legend: null,
    capabilities: null,
    epoch: 0,
  };
  #lastSeq: bigint | null = null;
  readonly #refused: Array<{ readonly method: string }> = [];
  readonly #sent: Array<SentRequest> = [];
  readonly #answered: Array<AnsweredRequest> = [];
  // The session the model's snapshot belongs to.
  #modelSessionId: string | null = null;
  // The session a request named when session_mismatch forced the
  // re-authentication, until an auth reply answers which one is served now.
  #staleSessionId: string | null = null;

  constructor(options: SessionClientOptions) {
    this.#options = options;
    this.model = options.model ?? new ReadModel();
    if (options.initialStatus) this.#state = Object.freeze({ ...this.#state, status: options.initialStatus });
  }

  getState(): ClientState {
    return this.#state;
  }

  // The engine the authenticated command socket is on (the realtime channel
  // opens beside it), or null.
  endpoint(): EngineEndpoint | null {
    const connection = this.#connection;
    return connection && !connection.closed && connection.authenticated ? connection.endpoint : null;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // Listens to events of one type once the client has taken them in, in seq
  // order: a session.changed after the model applied it, any other type as
  // it advances lastSeq (plan.changed, audition.changed, ...). An event a
  // gap's sync covered is never handed over; a listener that keeps state
  // from events re-reads it after each sync (syncCount).
  onEvent(type: string, listener: (event: EventMessage) => void): () => void {
    let listeners = this.#eventListeners.get(type);
    if (!listeners) {
      listeners = new Set();
      this.#eventListeners.set(type, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  // The engine's port while a connection is open, else null: the Plans
  // tab's MCP address (m5c-ui-plans; the engine serves POST /v0/mcp on it).
  port(): number | null {
    const current = this.#connection;
    return current && !current.closed ? current.endpoint.port : null;
  }

  // Connects to the endpoint the shell announces (its preload bridge's
  // current() and onChange, read in index.tsx). The same endpoint again leaves a live socket alone unless
  // forced; null disconnects.
  connect(next: EngineEndpoint | null, force = false): void {
    this.#connect(next, force, []);
  }

  // `lost`: the requests the new connection asks again once authenticated.
  #connect(next: EngineEndpoint | null, force: boolean, lost: Lost[]): void {
    const current = this.#connection;
    if (!force && current && !current.closed && next && next.port === current.endpoint.port && next.token === current.endpoint.token) {
      return;
    }
    if (this.#retry) {
      this.#retry();
      this.#retry = null;
    }
    if (current) {
      this.#drop(current);
      current.socket.close();
    }
    if (!next) {
      this.#update({ status: 'disconnected' });
      return;
    }
    const socket = this.#options.createSocket(endpointUrl(next, '/', 'ws'));
    const connection: Connection = {
      socket,
      endpoint: next,
      pending: new Map(),
      queue: [],
      lost,
      sessionId: null,
      authenticated: false,
      draining: false,
      closed: false,
      syncRetry: null,
      syncFailures: 0,
    };
    this.#connection = connection;
    this.#update({ status: 'connecting' });
    socket.onopen = () => {
      if (this.#connection !== connection) return;
      this.#update({ connections: this.#state.connections + 1 });
      socket.send(JSON.stringify({ type: 'auth', token: next.token, events: true }));
    };
    socket.onmessage = (event) => {
      if (this.#connection !== connection || typeof event.data !== 'string') return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message && typeof message === 'object') this.#receive(connection, message as Record<string, unknown>);
    };
    socket.onclose = () => {
      if (this.#connection !== connection) return;
      this.#unansweredAtLoss = [...connection.pending.values()].filter((p) => COMMITTING.has(p.sent.method)).length;
      this.#drop(connection);
      this.#connection = null;
      this.#update({ status: 'disconnected' });
      this.#scheduleReconnect();
    };
  }

  // How many requests that commit a revision (COMMITTING) were unanswered
  // when the connection was last lost (the disconnect banner's sentence, model/loss-report.ts).
  unansweredAtLoss(): number {
    return this.#unansweredAtLoss;
  }

  // Retry in a plain tab (m5c-ui-feedback-window): the wait before the next
  // attempt is skipped and the client connects now.
  reconnectNow(): void {
    if (this.#connection && !this.#connection.closed) return;
    if (this.#retry) {
      this.#retry();
      this.#retry = null;
    }
    void this.#options.currentEndpoint().then((next) => this.connect(next, true));
  }

  close(): void {
    if (this.#retry) {
      this.#retry();
      this.#retry = null;
    }
    const connection = this.#connection;
    this.#connection = null;
    if (connection) {
      this.#drop(connection);
      connection.socket.close();
    }
    this.#update({ status: 'disconnected' });
  }

  // One protocol request on the command socket; settles once with its result
  // or a ProtocolError carrying the error code.
  request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> {
    const connection = this.#connection;
    if (!connection || connection.closed || !connection.authenticated || connection.sessionId === null) {
      if (this.#refused.length >= REFUSED_KEPT) this.#refused.shift();
      this.#refused.push(Object.freeze({ method }));
      return Promise.reject(new ProtocolError('disconnected', 'not connected to an engine'));
    }
    const device = this.#options.environment?.device;
    if (method === 'engine.status' && device) {
      return this.#send(connection, method, params, expectedRevision).then((result) =>
        result !== null && typeof result === 'object' && (result as { device?: unknown }).device !== null
          ? // Field by field: the engine's own fields the environment does not name (the open input, m5b-ui-recording) stay.
            { ...(result as Record<string, unknown>), device: { ...((result as { device?: object }).device ?? {}), ...device } }
          : result,
      );
    }
    return this.#send(connection, method, params, expectedRevision);
  }

  // The requests refused as disconnected before they reached a socket, oldest
  // first (the last REFUSED_KEPT): what the connection e2e counts to prove
  // that no control tried to send while the engine was away (m5-ui-connection).
  refused(): ReadonlyArray<{ readonly method: string }> {
    return [...this.#refused];
  }

  // The requests sent on a socket, oldest first (the last SENT_KEPT): what
  // the transport e2e counts to prove that a key sent nothing (m5-ui-transport).
  sent(): ReadonlyArray<SentRequest> {
    return [...this.#sent];
  }

  // The requests the engine answered, oldest first (the last SENT_KEPT), each
  // with its error code (null: ok): what the locator e2e reads to prove that
  // no session.set_locators was answered invalid_locators (m5-ui-loop-click).
  answered(): ReadonlyArray<AnsweredRequest> {
    return [...this.#answered];
  }

  // command.execute. The model changes only when the session.changed of the
  // commit arrives.
  execute(commands: readonly unknown[], expectedRevision?: string): Promise<unknown> {
    return this.request('command.execute', { commands }, expectedRevision);
  }

  // agent.request: queues `text` for a connected agent with the selected track
  // and clip ids (the engine stamps the rest of the context); rejects with
  // agent_busy, agent_not_connected or invalid_request_text. The request's later
  // states arrive as agent.request_changed events (onEvent).
  async agentRequest(agentId: string, text: string, selection?: AgentRequestSelection): Promise<AgentRequest> {
    const params: Record<string, unknown> = { agentId, text };
    if (selection) params.selection = { tracks: [...selection.tracks], clips: [...selection.clips] };
    const result = (await this.request('agent.request', params)) as { request: AgentRequest };
    return result.request;
  }

  // agent.cancel_request: the user withdraws an open request.
  async cancelAgentRequest(request: string): Promise<AgentRequest> {
    const result = (await this.request('agent.cancel_request', { request })) as { request: AgentRequest };
    return result.request;
  }

  // agent.requests: the open requests, then the last closed ones.
  async agentRequests(): Promise<readonly AgentRequest[]> {
    const result = (await this.request('agent.requests', {})) as { requests: AgentRequest[] };
    return result.requests;
  }

  // meter.reset_loudness (m5b-ui-meter): restarts the master's integrated
  // loudness; engine state, no revision and no event.
  async resetLoudness(): Promise<void> {
    await this.request('meter.reset_loudness', {});
  }

  #send(connection: Connection, method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> {
    if (connection.closed) return Promise.reject(new ProtocolError('disconnected', 'the connection closed'));
    this.#nextId += 1;
    const requestId = `req_${this.#prefix}_${this.#nextId}`;
    const envelope: Record<string, unknown> = { requestId, sessionId: connection.sessionId, method, params };
    if (expectedRevision !== undefined) envelope.expectedRevision = expectedRevision;
    const sent: SentRequest = Object.freeze({ method, params });
    if (this.#sent.length >= SENT_KEPT) this.#sent.shift();
    this.#sent.push(sent);
    return new Promise((resolve, reject) => {
      connection.pending.set(requestId, { resolve, reject, sessionId: connection.sessionId, sent });
      connection.socket.send(JSON.stringify(envelope));
    });
  }

  #receive(connection: Connection, message: Record<string, unknown>): void {
    if (message.type === 'auth' && !connection.authenticated) {
      this.#authenticated(connection, message);
      return;
    }
    if (typeof message.requestId === 'string') {
      const pending = connection.pending.get(message.requestId);
      if (!pending) return;
      connection.pending.delete(message.requestId);
      const answer = message.ok === true ? null : String((message.error as { code?: unknown } | undefined)?.code ?? 'internal_error');
      if (this.#answered.length >= SENT_KEPT) this.#answered.shift();
      this.#answered.push(Object.freeze({ ...pending.sent, code: answer }));
      const error = (message.error ?? {}) as { code?: string; message?: string; step?: number; data?: unknown };
      if (pending.again && (message.ok === true ? !servedBy(message.result, connection.sessionId) : error.code === 'revision_mismatch')) {
        // The cache does not hold this request's answer for the session served
        // (the engine never ran it, or serves another session since): what the
        // closed socket made of it.
        pending.reject(new ProtocolError('disconnected', 'the connection closed'));
      } else if (message.ok === true) {
        pending.resolve(message.result);
      } else {
        pending.reject(new ProtocolError(error.code ?? 'internal_error', error.message ?? '', error.step, error.data));
        if (error.code === 'session_mismatch') this.#sessionStale(connection, pending.sessionId);
      }
      return;
    }
    if (connection.authenticated && isEvent(message)) {
      connection.queue.push({ kind: 'event', event: message });
      void this.#drain(connection);
    }
  }

  #authenticated(connection: Connection, reply: Record<string, unknown>): void {
    if (reply.ok !== true || typeof reply.sessionId !== 'string') {
      this.#rejectLost(connection);
      this.#update({ status: 'disconnected' });
      const code = (reply.error as { code?: unknown } | undefined)?.code;
      if (typeof code === 'string') this.#options.onAuthRefused?.(code);
      return;
    }
    connection.authenticated = true;
    connection.sessionId = reply.sessionId;
    this.#askAgain(connection);
    // Another session (an engine restart starts its seq again): the old seq
    // means nothing here and must not filter this engine's events, so until a
    // sync of this session lands the model is behind and every event syncs.
    if (this.#modelSessionId !== reply.sessionId) this.#behind();
    // The engine opened another session while this client listened, and its
    // session.opened was lost with the socket the mismatch closed: one epoch,
    // in the same step as the id, so nothing kept for the old session is ever
    // seen under the new one.
    const stale = this.#staleSessionId;
    this.#staleSessionId = null;
    const opened = stale !== null && stale !== reply.sessionId;
    this.#update({
      status: 'connected',
      sessionId: reply.sessionId,
      epoch: this.#state.epoch + (opened ? 1 : 0),
      revision: typeof reply.revision === 'string' ? reply.revision : null,
      about: aboutWith((reply.about as AboutInfo | undefined) ?? null, this.#options.environment),
      legend: isMeterLegend(reply.meters) ? reply.meters : null,
      pendingTakes: parsePendingTakes(reply.pendingTakes) ?? [],
    });
    // What this engine can do, once per connection; a failure keeps the last answer.
    this.#send(connection, 'engine.capabilities', {}).then(
      (result) => {
        // A LAN connection's scope hides what it denies (lan-scopes.ts).
        const answer = this.#options.capabilities ?? result;
        if (this.#connection === connection && !connection.closed && isCapabilities(answer)) this.#update({ capabilities: scopedCapabilities(answer) });
      },
      () => undefined,
    );
    // Protocol v0 item 11: a client that missed events, or reached another
    // engine (a restart has a new session id and starts its seq again), syncs.
    const authSeq = typeof reply.seq === 'string' ? seqOf(reply.seq) : null;
    const upToDate =
      this.model.getSnapshot() !== null &&
      this.#modelSessionId === reply.sessionId &&
      authSeq !== null &&
      this.#lastSeq === authSeq;
    if (!upToDate) {
      connection.queue.push({ kind: 'sync' });
      void this.#drain(connection);
    }
  }

  // Runs the connection's work in arrival order, one item at a time, so events
  // that arrive during a sync wait for it and are then filtered by its seq.
  async #drain(connection: Connection): Promise<void> {
    if (connection.draining) return;
    connection.draining = true;
    try {
      while (!connection.closed && connection.queue.length > 0) {
        const work = connection.queue.shift()!;
        if (work.kind === 'sync') await this.#sync(connection);
        else await this.#event(connection, work.event);
      }
    } finally {
      connection.draining = false;
    }
  }

  async #event(connection: Connection, event: EventMessage): Promise<void> {
    const at = seqOf(event.seq);
    if (at === null) return;
    // session.opened naming another session is never old: a sync the engine
    // accepted for the old session just before it opened the new one is
    // answered with the new session past this seq, and dropping the event
    // would leave the client naming the old id with no epoch (the saved mark,
    // the selection and the view would carry over into the opened session).
    const opensAnother = event.type === 'session.opened' && typeof event.sessionId === 'string' && event.sessionId !== connection.sessionId;
    if (this.#lastSeq !== null && at <= this.#lastSeq && !opensAnother) return;
    let adopted = false;
    if (typeof event.sessionId === 'string' && event.sessionId !== connection.sessionId) {
      // Every envelope names the current session: a session.opened lost in a
      // gap leaves the client naming the old one, which the engine refuses
      // (session_mismatch). Adopt the new id; the model is of another session,
      // so it is behind and the sync below replaces it.
      connection.sessionId = event.sessionId;
      this.#update({ sessionId: event.sessionId, epoch: this.#state.epoch + 1 });
      this.#behind();
      adopted = true;
    }
    if (event.type === 'session.opened') {
      // One epoch per opened session, whether or not its id was adopted above.
      if (!adopted) this.#update({ epoch: this.#state.epoch + 1 });
      await this.#sync(connection);
      return;
    }
    if (this.#lastSeq === null || at > this.#lastSeq + 1n) {
      // A gap (or no model yet): replace the model, then look at this event
      // again against the sync's seq.
      await this.#sync(connection);
      if (!connection.closed && this.#lastSeq !== null && at === this.#lastSeq + 1n) await this.#event(connection, event);
      return;
    }
    if (event.type !== 'session.changed') {
      if (event.type === 'meters.legend' && isMeterLegend(event)) {
        this.#update({ legend: { epoch: event.epoch, entities: event.entities } });
      }
      this.#advance(at);
      this.#emit(event);
      return;
    }
    const changed = event as unknown as SessionChanged;
    const refs = changed.changedIds.filter((c) => c.change !== 'removed').map((c) => c.ref);
    let fetched: readonly FetchedEntity[] = [];
    try {
      if (refs.length > 0) {
        const result = (await this.#send(connection, 'session.fetch', { refs, revision: changed.revision })) as {
          entities: FetchedEntity[];
        };
        fetched = result.entities;
      }
      if (connection.closed) return;
      await this.model.applyChanged(changed, fetched);
      this.#advance(at);
      this.#emit(event);
    } catch (error) {
      if (connection.closed) return;
      if (error instanceof ProtocolError && error.code === 'disconnected') return;
      // revision_unavailable, a divergent hash, or any delta the model refuses:
      // never trust a model that left the engine's; replace it.
      const known = error instanceof ReadModelError || error instanceof ProtocolError;
      this.#update({ error: known ? `${(error as { code: string }).code}: ${(error as Error).message}` : String(error) });
      await this.#sync(connection);
    }
  }

  async #sync(connection: Connection): Promise<void> {
    const sessionId = connection.sessionId;
    try {
      const chunks: SyncChunk[] = [];
      let cursor: string | null = null;
      for (;;) {
        const chunk = (await this.#send(connection, 'session.sync', cursor === null ? {} : { cursor })) as SyncChunk;
        chunks.push(chunk);
        if (chunk.next === null || chunk.next === undefined) break;
        cursor = chunk.next;
      }
      if (connection.closed) return;
      const snapshot = await this.model.fromSync(chunks, sessionId);
      if (connection.closed) return;
      this.#modelSessionId = sessionId;
      this.#lastSeq = seqOf(snapshot.seq);
      connection.syncFailures = 0;
      if (connection.syncRetry) {
        connection.syncRetry();
        connection.syncRetry = null;
      }
      const meters = chunks[0]?.meters;
      const pending = parsePendingTakes((chunks[0] as { pendingTakes?: unknown } | undefined)?.pendingTakes);
      this.#update({
        lastSeq: snapshot.seq,
        syncCount: this.#state.syncCount + 1,
        error: null,
        legend: isMeterLegend(meters) ? meters : null,
        ...(pending ? { pendingTakes: pending } : {}),
      });
    } catch (error) {
      if (connection.closed) return;
      // The model is not known to be in step: the next event syncs instead of
      // being filtered by a stale seq, and a retry runs without waiting for one.
      this.#behind();
      this.#update({ error: error instanceof Error ? `${(error as { code?: string }).code ?? 'error'}: ${error.message}` : String(error) });
      this.#scheduleSyncRetry(connection);
    }
  }

  // A request naming `sentId` was session_mismatch: the server serves another
  // session. If the client has adopted it since, or a queued event names it
  // (that event adopts it in order), nothing more is needed; otherwise only a
  // new auth reply names the current session, so re-authenticate (the sync of
  // the new connection replaces the model), and that reply naming another
  // session than `sentId` is the epoch its lost session.opened would have
  // been. Never resend the stale id.
  // A session.create or session.open still unanswered at that moment may be
  // the request that switched the session (the engine's transport thread
  // refuses the stale id as soon as the new one is set, before the command
  // thread delivers the answer), so it is carried to the new connection
  // (#askAgain) instead of failing as disconnected over a project the engine
  // serves. Every other pending request named the old session and fails.
  #sessionStale(connection: Connection, sentId: string | null): void {
    if (connection.closed || this.#connection !== connection || connection.sessionId !== sentId) return;
    const explained = connection.queue.some(
      (work) => work.kind === 'event' && typeof work.event.sessionId === 'string' && work.event.sessionId !== sentId,
    );
    if (explained) return;
    this.#staleSessionId = sentId;
    const lost: Lost[] = [];
    for (const [requestId, pending] of connection.pending) {
      if (SERVES_ANOTHER.has(pending.sent.method)) lost.push({ requestId, pending });
    }
    for (const { requestId } of lost) connection.pending.delete(requestId);
    this.#connect(connection.endpoint, true, lost);
  }

  // Asks for the answers of the requests carried over a re-authentication:
  // the same requestId, the session the auth reply named, and a revision no
  // head has. The engine's idempotency cache is the served session's and is
  // read before the revision, so the answer is the original one when the
  // request is what opened the session served now, and revision_mismatch with
  // nothing run otherwise: a request is never run a second time, nor against
  // a session the user did not see.
  #askAgain(connection: Connection): void {
    for (const { requestId, pending } of connection.lost.splice(0)) {
      connection.pending.set(requestId, { ...pending, sessionId: connection.sessionId, again: true });
      if (this.#sent.length >= SENT_KEPT) this.#sent.shift();
      this.#sent.push(pending.sent);
      connection.socket.send(
        JSON.stringify({
          requestId,
          sessionId: connection.sessionId,
          method: pending.sent.method,
          params: pending.sent.params,
          expectedRevision: NO_HEAD_REVISION,
        }),
      );
    }
  }

  #rejectLost(connection: Connection): void {
    for (const { pending } of connection.lost.splice(0)) pending.reject(new ProtocolError('disconnected', 'the connection closed'));
  }

  #behind(): void {
    this.#lastSeq = null;
    this.#update({ lastSeq: null });
  }

  #scheduleSyncRetry(connection: Connection): void {
    if (connection.syncRetry || connection.closed) return;
    const first = this.#options.syncRetryMs ?? SYNC_RETRY_MS;
    const delay = Math.min(first * 2 ** connection.syncFailures, SYNC_RETRY_MAX_MS);
    connection.syncFailures += 1;
    connection.syncRetry = this.#options.schedule(() => {
      connection.syncRetry = null;
      if (connection.closed || this.#connection !== connection || this.#lastSeq !== null) return;
      connection.queue.push({ kind: 'sync' });
      void this.#drain(connection);
    }, delay);
  }

  #advance(at: bigint): void {
    this.#lastSeq = at;
    this.#update({ lastSeq: at.toString() });
  }

  #emit(event: EventMessage): void {
    const listeners = this.#eventListeners.get(event.type);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (error) {
        // A listener's failure must not stop the client's queue.
        this.#update({ error: `listener: ${String(error)}` });
      }
    }
  }

  #drop(connection: Connection): void {
    connection.closed = true;
    connection.queue.length = 0;
    if (connection.syncRetry) {
      connection.syncRetry();
      connection.syncRetry = null;
    }
    this.#rejectLost(connection);
    const pending = [...connection.pending.values()];
    connection.pending.clear();
    for (const p of pending) p.reject(new ProtocolError('disconnected', 'the connection closed'));
  }

  #scheduleReconnect(): void {
    if (this.#retry) return;
    this.#retry = this.#options.schedule(() => {
      this.#retry = null;
      void this.#options.currentEndpoint().then((next) => this.connect(next, true));
    }, this.#options.reconnectMs ?? RECONNECT_MS);
  }

  #update(patch: Partial<ClientState>): void {
    const next = { ...this.#state, ...patch };
    const changed = (Object.keys(patch) as Array<keyof ClientState>).some((key) => this.#state[key] !== next[key]);
    if (!changed) return;
    this.#state = Object.freeze(next);
    for (const listener of [...this.#listeners]) listener();
  }
}

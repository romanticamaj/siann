// What the status bar shows of engine.status (UI redesign spec 2.1, "Status
// bar": device and latency, xruns; 3.0: "the status bar shows xruns, which
// engine.status has"; docs/schemas/protocol-engine-v0.md). engine.status has
// no event, so the store asks it once the client is connected and
// engine.capabilities lists the method, then every ENGINE_STATUS_POLL_MS on
// the injected scheduler. The answer is forgotten when the engine goes away
// (null: unknown), and an answer from an earlier connection is dropped.
//
// The DSP load (m5b-ui-meter; protocol-engine-v0.md, load {average, peak})
// changes with every poll, so it is not part of the snapshot React reads
// (spec 5.6: no commit while playing): getLoad() and subscribeLoad() publish
// it on a channel of its own, for the top bar to write through refs, and only
// for an engine that lists features.load.

import type { SessionClient } from './session-client';

export const ENGINE_STATUS_POLL_MS = 1000;

export interface EngineDevice {
  readonly id: string;
  readonly sampleRate: number;
  readonly bufferFrames: number;
  readonly inputLatencyFrames: number;
  readonly outputLatencyFrames: number;
  // The open input (m5b-engine-record), null while none is open: its id, the
  // channels the device opened and its latency in frames (Studio Setup,
  // m5b-ui-project).
  readonly input: EngineInput | null;
  // m5c-ui-io-names: the output's channel count and the main pair the master
  // plays on (first, 0-based and even) against the pair asked for (wanted);
  // absent on an engine that does not report them.
  readonly outputChannels?: number;
  readonly mainOutput?: MainOutput;
}

export interface MainOutput {
  readonly first: number;
  readonly wanted: number;
}

const even = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value % 2 === 0;

function parseMainOutput(value: unknown): MainOutput | null {
  if (value === null || typeof value !== 'object') return null;
  const { first, wanted } = value as Record<string, unknown>;
  return even(first) && even(wanted) ? Object.freeze({ first, wanted }) : null;
}

export interface EngineInput {
  readonly id: string;
  readonly channels: number;
  readonly latencyFrames: number;
}

function parseInput(value: unknown): EngineInput | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string') return null;
  return Object.freeze({ id: raw.id, channels: finite(raw.channels) ?? 0, latencyFrames: finite(raw.latencyFrames) ?? 0 });
}

export interface EngineStatus {
  // null when no device runs; deviceError then says why: its code, and the
  // engine's message for Studio Setup's Details (m5c-ui-status-first-run).
  readonly device: EngineDevice | null;
  readonly deviceError: { readonly code: string; readonly message: string } | null;
  // The deadline-miss count, a decimal string as the engine reports it.
  readonly xruns: string | null;
  // One row per plugin slot of the heard document (m5b-ui-inserts-master;
  // docs/schemas/protocol-plugins-v0.md, "engine.status plugins[]").
  readonly plugins: readonly PluginStatus[];
  // What a monitored input takes from the device input to the output, in
  // session frames; null while no input is open (m5b-engine-monitoring; shown
  // by m5c-ui-record-path as the monitoring latency).
  readonly monitorRoundTripFrames: number | null;
}

// A slot's plugin as engine.status reports it: running or missing, and the
// engine's error (a missing plugin's reason, or state_missing).
export interface PluginStatus {
  readonly slotId: string;
  readonly trackId: string | null;
  readonly busId: string | null;
  readonly format: string;
  readonly uid: string;
  readonly state: string;
  readonly error: { readonly code: string; readonly message: string } | null;
  // The running instance applies parameter automation at the sample (m6a-precision).
  readonly sampleAccurateParameters?: true;
}

function parsePlugins(value: unknown): readonly PluginStatus[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const out: PluginStatus[] = [];
  for (const row of value) {
    if (row === null || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.slotId !== 'string') continue;
    const e = r.error as { code?: unknown; message?: unknown } | null | undefined;
    out.push(
      Object.freeze({
        slotId: r.slotId,
        trackId: typeof r.trackId === 'string' ? r.trackId : null,
        busId: typeof r.busId === 'string' ? r.busId : null,
        format: typeof r.format === 'string' ? r.format : '',
        uid: typeof r.uid === 'string' ? r.uid : '',
        state: typeof r.state === 'string' ? r.state : '',
        error: e && typeof e.code === 'string' ? Object.freeze({ code: e.code, message: typeof e.message === 'string' ? e.message : '' }) : null,
        ...((r.capabilities as { sampleAccurateParameters?: unknown } | null | undefined)?.sampleAccurateParameters === true ? { sampleAccurateParameters: true as const } : {}),
      }),
    );
  }
  return Object.freeze(out);
}

// The row of a slot, or null when engine.status has none (or is unknown).
export function pluginOf(status: EngineStatus | null, slotId: string): PluginStatus | null {
  return status?.plugins.find((p) => p.slotId === slotId) ?? null;
}

// engine.status's load: fractions of the device period (can exceed 1).
export interface EngineLoad {
  readonly average: number;
  readonly peak: number;
}

// The load channel, apart from the snapshot (no React subscription).
export interface EngineLoadSource {
  getLoad(): EngineLoad | null;
  subscribeLoad(listener: () => void): () => void;
}

export interface EngineStatusSource {
  getSnapshot(): EngineStatus | null;
  subscribe(listener: () => void): () => void;
  // The load channel (m5b-ui-meter); absent on a source that has none.
  getLoad?(): EngineLoad | null;
  subscribeLoad?(listener: () => void): () => void;
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function parseEngineStatus(value: unknown): EngineStatus | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  let device: EngineDevice | null = null;
  if (raw.device !== null && typeof raw.device === 'object') {
    const d = raw.device as Record<string, unknown>;
    const sampleRate = finite(d.sampleRate);
    if (typeof d.id === 'string' && sampleRate !== null && sampleRate > 0) {
      device = Object.freeze({
        id: d.id,
        sampleRate,
        bufferFrames: finite(d.bufferFrames) ?? 0,
        inputLatencyFrames: finite(d.inputLatencyFrames) ?? 0,
        outputLatencyFrames: finite(d.outputLatencyFrames) ?? 0,
        input: parseInput(d.input),
        ...(typeof d.outputChannels === 'number' && Number.isInteger(d.outputChannels) && d.outputChannels >= 0 ? { outputChannels: d.outputChannels } : {}),
        ...((main) => (main ? { mainOutput: main } : {}))(parseMainOutput(d.mainOutput)),
      });
    }
  }
  const error = raw.deviceError as { code?: unknown; message?: unknown } | null | undefined;
  const deviceError = error && typeof error.code === 'string' ? Object.freeze({ code: error.code, message: typeof error.message === 'string' ? error.message : '' }) : null;
  return Object.freeze({ device, deviceError, xruns: typeof raw.xruns === 'string' ? raw.xruns : null, plugins: parsePlugins(raw.plugins), monitorRoundTripFrames: typeof raw.monitorRoundTripFrames === 'number' && Number.isFinite(raw.monitorRoundTripFrames) && raw.monitorRoundTripFrames >= 0 ? raw.monitorRoundTripFrames : null });
}

// load {average, peak} of an engine.status answer, or null without one.
export function parseEngineLoad(value: unknown): EngineLoad | null {
  if (value === null || typeof value !== 'object') return null;
  const load = (value as Record<string, unknown>).load;
  if (load === null || typeof load !== 'object') return null;
  const average = finite((load as Record<string, unknown>).average);
  const peak = finite((load as Record<string, unknown>).peak);
  return average === null || peak === null ? null : Object.freeze({ average, peak });
}

export interface EngineStatusStoreOptions {
  readonly client: SessionClient;
  readonly schedule: (fn: () => void, ms: number) => () => void;
  readonly intervalMs?: number;
}

export class EngineStatusStore implements EngineStatusSource, EngineLoadSource {
  readonly #client: SessionClient;
  readonly #schedule: (fn: () => void, ms: number) => () => void;
  readonly #interval: number;
  readonly #listeners = new Set<() => void>();
  readonly #loadListeners = new Set<() => void>();
  readonly #off: () => void;
  #snapshot: EngineStatus | null = null;
  #load: EngineLoad | null = null;
  // The connection being polled (the client's connection count), or null.
  #polling: number | null = null;
  #timer: (() => void) | null = null;
  // The newest poll: it alone schedules the next one (refresh() starts one early).
  #turn = 0;

  constructor(options: EngineStatusStoreOptions) {
    this.#client = options.client;
    this.#schedule = options.schedule;
    this.#interval = options.intervalMs ?? ENGINE_STATUS_POLL_MS;
    this.#off = this.#client.subscribe(() => this.#check());
    this.#check();
  }

  getSnapshot(): EngineStatus | null {
    return this.#snapshot;
  }

  // A slot's plugin row in the latest answer (m5b-ui-inserts-master).
  plugin(slotId: string): PluginStatus | null {
    return pluginOf(this.getSnapshot(), slotId);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // Asks now, ahead of the next poll (m5c-ui-device-choice: after a device
  // selection); resolves once the snapshot has the answer. Nothing while
  // engine.status is not being polled.
  async refresh(): Promise<void> {
    if (this.#polling === null) return;
    this.#timer?.();
    this.#timer = null;
    await this.#poll(this.#polling);
  }

  getLoad(): EngineLoad | null {
    return this.#load;
  }

  subscribeLoad(listener: () => void): () => void {
    this.#loadListeners.add(listener);
    return () => {
      this.#loadListeners.delete(listener);
    };
  }

  destroy(): void {
    this.#off();
    this.#stop();
    this.#listeners.clear();
    this.#loadListeners.clear();
  }

  #listsLoad(): boolean {
    return this.#client.getState().capabilities?.features?.load === true;
  }

  #pollable(): boolean {
    const state = this.#client.getState();
    const methods = state.capabilities?.methods;
    return state.status === 'connected' && Array.isArray(methods) && methods.includes('engine.status');
  }

  #check(): void {
    const state = this.#client.getState();
    if (!this.#pollable()) {
      this.#stop();
      if (state.status !== 'connected') {
        this.#set(null);
        this.#setLoad(null);
      }
      return;
    }
    if (this.#polling === state.connections) return;
    this.#stop();
    this.#polling = state.connections;
    void this.#poll(state.connections);
  }

  #stop(): void {
    this.#polling = null;
    this.#timer?.();
    this.#timer = null;
  }

  #poll(connection: number): Promise<void> {
    const current = () => this.#polling === connection;
    this.#turn += 1;
    const turn = this.#turn;
    return this.#client.request('engine.status', {}).then(
      (result) => {
        if (!current()) return;
        this.#set(parseEngineStatus(result));
        this.#setLoad(this.#listsLoad() ? parseEngineLoad(result) : null);
      },
      () => undefined,
    ).finally(() => {
      if (!current() || turn !== this.#turn) return;
      this.#timer = this.#schedule(() => {
        this.#timer = null;
        if (current()) void this.#poll(connection);
      }, this.#interval);
    });
  }

  // An answer that reads the same keeps the snapshot and tells nobody, so a
  // poll causes no React commit (UI redesign spec 5.6).
  #set(snapshot: EngineStatus | null): void {
    if (snapshot === this.#snapshot) return;
    if (snapshot && this.#snapshot && JSON.stringify(snapshot) === JSON.stringify(this.#snapshot)) return;
    this.#snapshot = snapshot;
    for (const listener of [...this.#listeners]) listener();
  }

  // The load channel's own: a load that reads the same tells nobody.
  #setLoad(load: EngineLoad | null): void {
    const before = this.#load;
    if (load === before || (load && before && load.average === before.average && load.peak === before.peak)) return;
    this.#load = load;
    for (const listener of [...this.#loadListeners]) listener();
  }
}

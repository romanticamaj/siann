// Recording over the session client (m5b-ui-recording; UI redesign 3.1, 3.3,
// 3.5; 10.11, 16 to 21; docs/schemas/protocol-engine-v0.md, "Recording" and
// "Monitoring"; protocol-events-v1.md, "record.changed").
//
// - RecordStore holds the record state the engine says: `recording`, the
//   armed track ids and the takes of the current (or last) recording. It is
//   read from engine.status after each auth and each session.sync (a gap's
//   sync covers events the client never hands over), then kept by
//   record.changed (published to every connection, whoever armed) and by the
//   result of each transport and record method. An engine.status asked
//   before a newer event or result is dropped; a result without takes keeps
//   the takes. With features.loopRecording a result that says the recording
//   ended does not end it here: the record.changed that follows does, with the
//   takes as they ended and committing. Null while the engine is away. An early end of a take (endedBy
//   overflow, disk or device) is reported once (onEarlyEnd).
// - Loop recording (m6b-ui-loop-record; the architecture spec, "Loop
//   recording"), while the engine lists features.loopRecording: the state also
//   has `committing`, the `loop` that repeats and each take's `pass`. An
//   overflow after which the track records on in a new take is no early end:
//   it is reported once per track when the recording ends (onContinued), with
//   the length of what is missing. A session.sync ends committing: the
//   record.changed that said so may be one it covers. Without the feature the store says no
//   committing, no loop and pass 1 whatever the engine sends, so everything
//   over it behaves as it did after M5b.
// - RecordController sends what a button or a key asks: one record.arm per
//   toggle, one transport.record per Record (on while stopped, off while
//   recording), one command.execute of track.set_input or track.set_monitor
//   per choice, record.recover_take for Keep and Discard. Keep is a job
//   (m6b-commit-off-thread): its job.status is polled until it ends, and the
//   take stays listed until then. Nothing is
//   optimistic. It says why a control is disabled (armBlock, recordBlock,
//   inputBlock) and sends nothing then; a refusal becomes one toast. While
//   the edit guard holds (a proposal is heard; UI redesign 4.5 C5; 10.11, 22)
//   starting Record, the input, the monitor and Keep send nothing; a stop,
//   record enable and Discard commit nothing onto main and go.
// - bindRecordCommands registers R (the selected track, project zone) and Num *
//   / Ctrl+Shift+R (window); each declines when it would send nothing.
// Framework-free.

import type { ToastOptions } from '../shell/toast-store';
import { pushRefusal } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import type { T } from '../i18n/t';
import type { CommandRegistry } from '../keys/commands';
import { formatMs } from '../timeline/fades';
import { capabilitySelector, type CapabilitySelector } from './capabilities';
import type { TrackEntity } from './document';
import type { EngineStatusSource } from './engine-status';
import { firstFreeInput, inputAvailable, inputCommand, sameInput, type InputPort } from './input-ports';
import { POLL_MS } from './media-import';
import type { PendingTake } from './pending-takes';
import type { Snapshot } from './read-model';
import type { EventMessage, SessionClient } from './session-client';

export interface Take {
  readonly takeId: string;
  readonly trackId: string;
  // The timeline frame it lands on (a decimal string), null until its first captured frame.
  readonly startFrame: string | null;
  readonly durableFrames: string;
  // The pass of a loop recording the playhead is in, from 1; once the take
  // ended, the pass of its last frame. 1 in any other recording.
  readonly pass: number;
  // The pass it began in: 1 for a track's first take, the one it was first
  // seen in for a take that went on after an overflow (the store's, not on the wire).
  readonly firstPass: number;
  // Present once the recording ended: stop, overflow, disk or device.
  readonly endedBy: string | null;
  readonly overflows: string | null;
}

// The range a loop recording repeats, decimal frames.
export interface RecordLoop {
  readonly left: string;
  readonly right: string;
}

export interface RecordState {
  readonly recording: boolean;
  // From a recording's end until its takes are one revision.
  readonly committing: boolean;
  readonly armed: readonly string[];
  // Of the running recording, and of the one that commits; null without one.
  readonly loop: RecordLoop | null;
  readonly takes: readonly Take[];
}

export const EARLY_ENDS: readonly string[] = ['overflow', 'disk', 'device'];

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const passOf = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : 1);

const FRAME = /^\d+$/;
// Where a take starts, in frames: before 0 by the latency it was compensated
// for when the recording started at 0; the engine trims its clip there.
export const TAKE_START = /^-?\d+$/;

function parseLoop(value: unknown): RecordLoop | null {
  const { left, right } = (value ?? {}) as { left?: unknown; right?: unknown };
  return typeof left === 'string' && FRAME.test(left) && typeof right === 'string' && FRAME.test(right) ? Object.freeze({ left, right }) : null;
}

function parseTakes(value: unknown): Take[] | null {
  if (!Array.isArray(value)) return null;
  const out: Take[] = [];
  for (const row of value) {
    if (row === null || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.takeId !== 'string' || typeof r.trackId !== 'string') continue;
    out.push(
      Object.freeze({
        takeId: r.takeId,
        trackId: r.trackId,
        startFrame: text(r.startFrame),
        durableFrames: text(r.durableFrames) ?? '0',
        pass: passOf(r.pass),
        firstPass: passOf(r.pass),
        endedBy: text(r.endedBy),
        overflows: text(r.overflows),
      }),
    );
  }
  return out;
}

type ParsedState = Omit<RecordState, 'takes'> & { readonly takes: readonly Take[] | null };

// The record state out of record.arm's result, record.changed, a transport
// method's result or engine.status; takes is null where the answer has none (a
// transport result, engine.status), and committing and loop then say nothing.
// Null without both `recording` and `armed`.
export function parseRecordState(value: unknown): ParsedState | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.recording !== 'boolean' || !Array.isArray(raw.armed) || !raw.armed.every((id) => typeof id === 'string')) return null;
  return { recording: raw.recording, committing: raw.committing === true, armed: [...(raw.armed as string[])], loop: parseLoop(raw.loop), takes: parseTakes(raw.takes) };
}

// A take's captured frames on the timeline: where its last pass begins and
// ends, and the wraps its frames crossed (the architecture spec, "Loop
// recording": its first pass runs from its start to the right locator, every
// later one from the left). Null for a take without a frame.
export function takeSpan(take: Take, loop: RecordLoop | null): { readonly start: bigint; readonly end: bigint; readonly wraps: number } | null {
  if (take.startFrame === null || !TAKE_START.test(take.startFrame) || !FRAME.test(take.durableFrames)) return null;
  const start = BigInt(take.startFrame);
  const frames = BigInt(take.durableFrames);
  if (frames === 0n) return null;
  const whole = { start, end: start + frames, wraps: 0 };
  if (!loop) return whole;
  const left = BigInt(loop.left);
  const right = BigInt(loop.right);
  const length = right - left;
  const rest = frames - (right - start);
  if (length <= 0n || start >= right || rest <= 0n) return whole;
  const wraps = (rest + length - 1n) / length;
  return { start: left, end: left + rest - (wraps - 1n) * length, wraps: Number(wraps) };
}

// What is missing from a track whose recording went on after an overflow:
// the frames between each of its takes and the next, summed.
export interface ContinuedGap {
  readonly trackId: string;
  readonly gapFrames: string;
  readonly gaps: number;
}

function continuedGaps(takes: readonly Take[], loop: RecordLoop | null): ContinuedGap[] {
  const length = loop ? BigInt(loop.right) - BigInt(loop.left) : 0n;
  const found = new Map<string, { last: { end: bigint; pass: number } | null; gap: bigint; gaps: number }>();
  for (const take of takes) {
    const span = takeSpan(take, loop);
    if (!span) continue;
    const track = found.get(take.trackId) ?? { last: null, gap: 0n, gaps: 0 };
    if (track.last) {
      track.gap += BigInt(take.startFrame!) - track.last.end + BigInt(take.pass - span.wraps - track.last.pass) * length;
      track.gaps += 1;
    }
    track.last = { end: span.end, pass: take.pass };
    found.set(take.trackId, track);
  }
  return [...found].filter(([, t]) => t.gaps > 0).map(([trackId, t]) => ({ trackId, gapFrames: String(t.gap > 0n ? t.gap : 0n), gaps: t.gaps }));
}

export interface RecordStateSource {
  getSnapshot(): RecordState | null;
  subscribe(listener: () => void): () => void;
}

type StoreClient = Pick<SessionClient, 'request' | 'subscribe' | 'getState' | 'onEvent'>;

export interface RecordStoreOptions {
  // A take ended early (endedBy overflow, disk or device), once per take.
  readonly onEarlyEnd?: (take: Take) => void;
  // A recording whose end the store saw went on after an overflow, once per track.
  readonly onContinued?: (gap: ContinuedGap) => void;
}

const sameState = (a: RecordState, b: RecordState) => JSON.stringify(a) === JSON.stringify(b);

export class RecordStore implements RecordStateSource {
  readonly #client: StoreClient;
  readonly #options: RecordStoreOptions;
  readonly #listeners = new Set<() => void>();
  readonly #offs: Array<() => void> = [];
  readonly #reported = new Set<string>();
  #snapshot: RecordState | null = null;
  #version = 0;
  #read: string | null = null;
  // A recording was seen running and its end has not been told yet.
  #live = false;
  // The loop of the last recording: its ended state no longer names it.
  #loop: RecordLoop | null = null;

  constructor(client: StoreClient, options: RecordStoreOptions = {}) {
    this.#client = client;
    this.#options = options;
    this.#offs.push(client.subscribe(() => this.#check()));
    this.#offs.push(client.onEvent('record.changed', (event: EventMessage) => this.apply(event)));
    this.#check();
  }

  getSnapshot(): RecordState | null {
    return this.#snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // A method's result or an event: the engine's record state now.
  apply(value: unknown): void {
    const next = parseRecordState(value);
    if (!next) return;
    this.#version += 1;
    // A result comes before the record.changed of what it did and does not say
    // whether the takes commit: the recording stands until that event (or, when
    // a gap lost it, the engine.status after the sync).
    const ending = next.takes === null && !next.recording && this.#snapshot?.recording === true && this.#loopRecording();
    this.#set(ending ? { ...next, recording: true } : next);
  }

  destroy(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  #check(): void {
    const state = this.#client.getState();
    if (state.status !== 'connected') {
      this.#read = null;
      this.#set(null);
      return;
    }
    const methods = state.capabilities?.methods;
    if (!Array.isArray(methods) || !methods.includes('engine.status')) return;
    const key = `${state.connections}:${state.syncCount}`;
    if (key === this.#read) return;
    const connection = this.#read === null || this.#read.split(':')[0] !== String(state.connections);
    this.#read = key;
    if (connection) this.#set(null);
    // The sync may cover the record.changed that ended the commit, and
    // engine.status has no committing: it is not kept, or nothing would end it.
    // While the engine still commits it refuses Record itself.
    else if (this.#snapshot?.committing) this.#set({ ...this.#snapshot, committing: false, loop: null });
    const asked = this.#version;
    this.#client.request('engine.status', {}).then(
      (result) => {
        if (this.#read === key && this.#version === asked) this.#set(parseRecordState(result));
      },
      () => undefined,
    );
  }

  #set(next: ReturnType<typeof parseRecordState>): void {
    const merged = next ? this.#merge(next) : null;
    if (!merged) this.#live = false;
    else if (merged.recording) this.#live = true;
    // An answer without takes cannot end a recording for the report below.
    const ended = this.#live && merged !== null && !merged.recording && next?.takes != null;
    if (ended) this.#live = false;
    if (merged === this.#snapshot || (merged && this.#snapshot && sameState(merged, this.#snapshot))) return;
    this.#snapshot = merged;
    if (merged) {
      const loopRecording = this.#loopRecording();
      for (const [index, take] of merged.takes.entries()) {
        if (take.endedBy === null || !EARLY_ENDS.includes(take.endedBy) || this.#reported.has(take.takeId)) continue;
        // The track records on: a take follows, which once all is over must have a frame.
        if (loopRecording && take.endedBy === 'overflow' && merged.takes.slice(index + 1).some((t) => t.trackId === take.trackId && (merged.recording || takeSpan(t, null) !== null))) continue;
        this.#reported.add(take.takeId);
        this.#options.onEarlyEnd?.(take);
      }
      if (loopRecording && ended) for (const gap of continuedGaps(merged.takes, this.#loop)) this.#options.onContinued?.(gap);
    }
    for (const listener of [...this.#listeners]) listener();
  }

  #loopRecording(): boolean {
    return capabilitySelector(this.#client.getState().capabilities).feature('loopRecording');
  }

  // The state with what the answer does not say kept from the last one.
  #merge(next: ParsedState): RecordState {
    const before = this.#snapshot;
    const on = this.#loopRecording();
    if (next.takes && next.recording) this.#loop = on ? next.loop : null;
    const committing = on && (next.takes ? next.committing : before?.committing === true);
    const loop = next.takes ? (next.recording || committing ? this.#loop : null) : (before?.loop ?? null);
    const takes = next.takes?.map((take, index, all) => {
      if (!on) return Object.freeze({ ...take, pass: 1, firstPass: 1 });
      const known = before?.takes.find((t) => t.takeId === take.takeId);
      const first = !all.slice(0, index).some((t) => t.trackId === take.trackId);
      return Object.freeze({ ...take, firstPass: first ? 1 : known && known.startFrame !== null ? known.firstPass : take.pass });
    });
    return Object.freeze({ recording: next.recording, committing, armed: Object.freeze([...next.armed]), loop, takes: Object.freeze(takes ?? before?.takes ?? []) });
  }
}

// The toast of an early end: the track and the reason.
export function earlyEndLine(take: Take, trackName: string, t: T): string {
  const key = take.endedBy === 'overflow' ? 'record.ended.overflow' : take.endedBy === 'disk' ? 'record.ended.disk' : 'record.ended.device';
  return t(key, { track: trackName, frames: take.overflows ?? '0' });
}

// The toast of a recording that went on after an overflow: the track and what is missing.
export function continuedLine(trackName: string, gap: ContinuedGap, sampleRate: number, t: T): string {
  return t('record.continued', { track: trackName, time: formatMs(gap.gapFrames, sampleRate) });
}

// The meter a slot of `ref` reads: an armed track's input while the legend has it.
export function armedMeterRef(ref: string, armed: readonly string[], has: (ref: string) => boolean): string {
  if (!ref.startsWith('track:')) return ref;
  const id = ref.slice('track:'.length);
  return armed.includes(id) && has(`input:${id}`) ? `input:${id}` : ref;
}

export type MonitorMode = 'off' | 'auto' | 'input';

export function monitorOf(track: Pick<TrackEntity, 'monitor'> | null | undefined): MonitorMode {
  return track?.monitor === 'auto' || track?.monitor === 'input' ? track.monitor : 'off';
}

// The tracks that monitor their input (protocol-engine-v0 "Monitoring"): monitor
// input, or auto on an armed track. While the transport is stopped the engine
// runs the graph for them, so their track meters read live (m5b-ui-recording).
export function monitoredTracks(tracks: Iterable<Pick<TrackEntity, 'id' | 'monitor'>>, armed: readonly string[]): string[] {
  const ids: string[] = [];
  for (const track of tracks) {
    const mode = monitorOf(track);
    if (mode === 'input' || (mode === 'auto' && armed.includes(track.id))) ids.push(track.id);
  }
  return ids;
}

// A click on the monitor button: off to input, input or auto to off (10.11, 16).
export function nextMonitor(mode: MonitorMode): MonitorMode {
  return mode === 'off' ? 'input' : 'off';
}

export interface RecordGates {
  // Record enable and Record.
  readonly record: boolean;
  readonly monitor: boolean;
  readonly input: boolean;
}

// What the controls need of engine.capabilities (UI redesign 3.0).
export function recordGates(can: CapabilitySelector): RecordGates {
  const recording = can.feature('recording');
  return {
    record: recording && can.has('record.arm') && can.has('transport.record'),
    monitor: can.feature('monitoring') && can.command('track.set_monitor'),
    input: recording && can.command('track.set_input'),
  };
}

export type ArmBlock = 'disconnected' | 'noDevice' | 'noInput' | 'noTrackInput' | 'inputUnavailable' | 'recording';
// `guard`: a proposal is heard (the edit guard, UI redesign 4.5 C5; 10.11, 22).
// `committing`: the last recording is not a revision yet (m6b-ui-loop-record).
export type RecordBlock = 'disconnected' | 'guard' | 'committing' | 'noDevice' | 'noInput' | 'nothingArmed';
export type InputBlock = 'recording' | 'committing' | 'guard';

// The blocks that open a card (m5c-ui-record-path; UI redesign 11.1,
// model/record-card.ts); every other one keeps its tooltip alone.
export type CardCase = 'noDevice' | 'noInput' | 'nothingArmed' | 'trackInput';
// The button a card opens at: the transport's Record, or a track's record enable.
export type CardAnchor = { readonly button: 'record' } | { readonly button: 'arm'; readonly trackId: string };

export function armCase(block: ArmBlock | null): CardCase | null {
  if (block === 'noDevice' || block === 'noInput') return block;
  if (block === 'noTrackInput' || block === 'inputUnavailable') return 'trackInput';
  return null;
}

export function recordCase(block: RecordBlock | null): CardCase | null {
  return block === 'noDevice' || block === 'noInput' || block === 'nothingArmed' ? block : null;
}

// The track hears its input: monitor input, or auto while armed.
export function isMonitoring(mode: MonitorMode, armed: boolean): boolean {
  return mode === 'input' || (mode === 'auto' && armed);
}

export interface RecordToasts {
  push(text: string, reword?: (locale: Locale) => string, options?: ToastOptions): number;
}

// An input that waits for the first record enable or monitor (macOS's first
// start, m5c-ui-device-choice; model/device-choice.ts): open() opens it and
// resolves once engine.status says what it did.
export interface DeferredInput {
  pending(): boolean;
  open(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export interface RecordControllerOptions {
  readonly client: Pick<SessionClient, 'request' | 'execute' | 'getState' | 'subscribe'>;
  readonly model: { getSnapshot(): Snapshot | null; subscribe?(listener: () => void): () => void };
  readonly store: RecordStore;
  readonly status: EngineStatusSource;
  readonly capabilities: () => CapabilitySelector;
  readonly toasts: RecordToasts;
  readonly locale: () => Locale;
  // Runs fn once after ms; returns a cancel (tests inject a fake clock).
  readonly schedule: (fn: () => void, ms: number) => () => void;
  // A transport method's result, for the transport state (cycle, click, punch ...).
  readonly onTransportResult?: (result: unknown) => void;
  // True while the edit guard holds (a proposal is heard; model/edit-guard.ts):
  // starting Record, the input, the monitor and Keep commit onto main and send
  // nothing then. A stop, record enable and Discard commit nothing onto main.
  readonly blocked?: () => boolean;
  readonly deferredInput?: DeferredInput;
}

export class RecordController {
  readonly #options: RecordControllerOptions;
  readonly #decided = new Set<string>();
  readonly #pendingListeners = new Set<() => void>();
  // Accepted Keeps whose job has not ended.
  #recovering = 0;
  readonly #blockedListeners = new Set<(card: CardCase, anchor: CardAnchor) => void>();
  // The deferred input is being opened: another click waits for it.
  #openingInput = false;

  constructor(options: RecordControllerOptions) {
    this.#options = options;
  }

  get store(): RecordStore {
    return this.#options.store;
  }

  get status(): EngineStatusSource {
    return this.#options.status;
  }

  gates(): RecordGates {
    return recordGates(this.#options.capabilities());
  }

  // Anything the blocks read changed: the record state, engine.status or the connection.
  subscribe(listener: () => void): () => void {
    const offs = [this.store.subscribe(listener), this.status.subscribe(listener), this.#options.client.subscribe(listener)];
    const deferred = this.#options.deferredInput;
    if (deferred) offs.push(deferred.subscribe(listener));
    return () => offs.forEach((off) => off());
  }

  // No input is open, and the first record enable or monitor opens one.
  #inputWaits(): boolean {
    return this.#options.deferredInput?.pending() === true && !this.status.getSnapshot()?.device?.input;
  }

  // Opens the waiting input, then runs `then` (which checks again what blocks it).
  #withInput(then: () => void): boolean {
    if (this.#openingInput) return false;
    this.#openingInput = true;
    void this.#options.deferredInput!.open().finally(() => {
      this.#openingInput = false;
      then();
    });
    return true;
  }

  // The document, for the cards (m5c-ui-record-path).
  snapshot(): Snapshot | null {
    return this.#options.model.getSnapshot();
  }

  subscribeModel(listener: () => void): () => void {
    return this.#options.model.subscribe?.(listener) ?? (() => undefined);
  }

  recording(): boolean {
    return this.store.getSnapshot()?.recording === true;
  }

  // True while the edit guard holds (a proposal is heard).
  guarded(): boolean {
    return this.#options.blocked?.() === true;
  }

  isArmed(trackId: string): boolean {
    return this.store.getSnapshot()?.armed.includes(trackId) === true;
  }

  // The open input's channels, or null without an input (or a device).
  openChannels(): number | null {
    const input = this.status.getSnapshot()?.device?.input ?? null;
    return input ? input.channels : null;
  }

  #track(trackId: string): TrackEntity | null {
    const entity = this.#options.model.getSnapshot()?.entities[`track:${trackId}`] as TrackEntity | undefined;
    return entity?.schema === 'siann.entity.track.v1' ? entity : null;
  }

  #deviceBlock(): 'disconnected' | 'noDevice' | 'noInput' | null {
    if (this.#options.client.getState().status !== 'connected') return 'disconnected';
    const status = this.status.getSnapshot();
    if (status && !status.device) return 'noDevice';
    if (status && !status.device?.input && !this.#inputWaits()) return 'noInput';
    return null;
  }

  // Why record enable cannot toggle now, or null.
  armBlock(trackId: string): ArmBlock | null {
    const device = this.#deviceBlock();
    if (device) return device;
    if (this.recording()) return 'recording';
    if (this.isArmed(trackId)) return null;
    // The click opens the input first; what the track lacks is said after it.
    if (this.#inputWaits()) return null;
    const track = this.#track(trackId);
    if (!track?.input) return 'noTrackInput';
    const open = this.openChannels();
    if (open !== null && !inputAvailable(track.input, open)) return 'inputUnavailable';
    return null;
  }

  // Why Record cannot start now, or null (stopping is never blocked while connected).
  recordBlock(): RecordBlock | null {
    if (this.#options.client.getState().status !== 'connected') return 'disconnected';
    if (this.recording()) return null;
    if (this.guarded()) return 'guard';
    if (this.store.getSnapshot()?.committing) return 'committing';
    const device = this.#deviceBlock();
    if (device) return device;
    if ((this.store.getSnapshot()?.armed.length ?? 0) === 0) return 'nothingArmed';
    return null;
  }

  // Why the input cannot change now (a track being recorded, or whose take commits, keeps it: track_recording; the edit guard).
  inputBlock(trackId: string): InputBlock | null {
    const state = this.store.getSnapshot();
    if (state?.recording && (state.armed.includes(trackId) || state.takes.some((t) => t.trackId === trackId && t.endedBy === null))) return 'recording';
    if (state?.committing && state.takes.some((t) => t.trackId === trackId)) return 'committing';
    if (this.guarded()) return 'guard';
    return null;
  }

  toggleArm(trackId: string): boolean {
    if (!this.gates().record || this.armBlock(trackId) !== null) return false;
    if (!this.isArmed(trackId) && this.#inputWaits()) {
      return this.#withInput(() => {
        if (this.isArmed(trackId)) return;
        const block = this.armBlock(trackId);
        if (block === null) this.#arm(trackId);
        else if (block === 'noTrackInput') this.#takeFirstFree(trackId);
      });
    }
    this.#arm(trackId);
    return true;
  }

  #arm(trackId: string): void {
    void this.#request('record.arm', { trackId, armed: !this.isArmed(trackId) }, (result) => this.store.apply(result));
  }

  toggleRecord(): boolean {
    if (!this.gates().record || this.recordBlock() !== null) return false;
    void this.#request('transport.record', { enabled: !this.recording() }, (result) => {
      this.store.apply(result);
      this.#options.onTransportResult?.(result);
    });
    return true;
  }

  setInput(trackId: string, input: InputPort | null): boolean {
    if (!this.gates().input || this.inputBlock(trackId) !== null) return false;
    const track = this.#track(trackId);
    if (!track || sameInput(track.input, input)) return false;
    void this.#execute([inputCommand(trackId, input)]);
    return true;
  }

  // macOS: the input opened at a record enable of a track without an input.
  // The track takes the first free port of its width (add-track's rule) and is
  // armed, one action; with no such port, or under the edit guard, its card.
  #takeFirstFree(trackId: string): void {
    const track = this.#track(trackId);
    if (!track) return;
    const port = firstFreeInput(this.#options.model.getSnapshot()?.tracks ?? [], this.openChannels(), track.channels === 2 ? 2 : 1);
    if (port === null || !this.chooseInputAndArm(trackId, port)) this.#blocked('trackInput', { button: 'arm', trackId });
  }

  #blocked(card: CardCase, anchor: CardAnchor): void {
    for (const listener of [...this.#blockedListeners]) listener(card, anchor);
  }

  // A card case found after the click (macOS: the input opened and the track has no port of its width).
  onBlocked(listener: (card: CardCase, anchor: CardAnchor) => void): () => void {
    this.#blockedListeners.add(listener);
    return () => this.#blockedListeners.delete(listener);
  }

  // The input card's choice: one track.set_input and, once it succeeded, one
  // record.arm {armed: true}; a refusal is one toast and arms nothing.
  chooseInputAndArm(trackId: string, input: InputPort): boolean {
    const gates = this.gates();
    if (!gates.input || !gates.record || this.guarded() || this.inputBlock(trackId) !== null || this.recording()) return false;
    if (!this.#track(trackId)) return false;
    void this.#execute([inputCommand(trackId, input)]).then((ok) => {
      if (ok && !this.isArmed(trackId)) void this.#request('record.arm', { trackId, armed: true }, (result) => this.store.apply(result));
    });
    return true;
  }

  // One track.set_monitor (nothing for the mode already set); auto and input
  // open the waiting input first. The edit guard holds it. True: something
  // was started; `done` then says whether the engine accepted the mode (false
  // for a refusal, or when the guard came while the input opened).
  setMonitor(trackId: string, monitor: MonitorMode, done?: (accepted: boolean) => void): boolean {
    if (!this.gates().monitor || this.guarded()) return false;
    const track = this.#track(trackId);
    if (!track || monitorOf(track) === monitor) return false;
    const send = () => void this.#execute([{ op: 'track.set_monitor', trackId, monitor }]).then((ok) => done?.(ok));
    if (monitor !== 'off' && this.#inputWaits()) {
      return this.#withInput(() => {
        if (!this.guarded()) send();
        else done?.(false);
      });
    }
    send();
    return true;
  }

  // The button's click: off to input, input or auto to off.
  toggleMonitor(trackId: string): boolean {
    const track = this.#track(trackId);
    return track !== null && this.setMonitor(trackId, nextMonitor(monitorOf(track)));
  }

  // The pending takes not yet decided here and not being recorded.
  pendingTakes(): readonly PendingTake[] {
    const live = new Set((this.store.getSnapshot()?.takes ?? []).filter((t) => t.endedBy === null).map((t) => t.takeId));
    return (this.#options.client.getState().pendingTakes ?? []).filter((take) => !this.#decided.has(take.takeId) && !live.has(take.takeId));
  }

  subscribePending(listener: () => void): () => void {
    this.#pendingListeners.add(listener);
    const offs = [this.#options.client.subscribe(listener), this.store.subscribe(listener)];
    return () => {
      this.#pendingListeners.delete(listener);
      for (const off of offs) off();
    };
  }

  // The accepted Keeps whose job has not ended: jobs in flight for the
  // disconnect banner's witness (model/loss-report.ts). A Keep not answered
  // yet is the client's to count (session-client.ts, COMMITTING).
  get recovering(): number {
    return this.#recovering;
  }

  // Keep (accept) or Discard a pending take; resolves true when the engine took
  // it, which for Keep is the end of the job it answers with. Keep commits the take onto main, so the edit guard holds it.
  async recoverTake(takeId: string, accept: boolean): Promise<boolean> {
    if (accept && this.guarded()) return false;
    let jobId: unknown;
    let ok = await this.#request('record.recover_take', { takeId, accept }, (result) => {
      jobId = (result as { jobId?: unknown } | null)?.jobId;
    });
    if (ok && typeof jobId === 'string') {
      this.#recovering += 1;
      try {
        ok = await this.#jobDone(jobId);
      } finally {
        this.#recovering -= 1;
      }
    }
    if (ok) {
      this.#decided.add(takeId);
      for (const listener of [...this.#pendingListeners]) listener();
    }
    return ok;
  }

  // Polls a job until it ends: true when it is done; a failure becomes one toast.
  async #jobDone(jobId: string): Promise<boolean> {
    for (;;) {
      await new Promise<void>((resolve) => void this.#options.schedule(resolve, POLL_MS));
      let status: unknown = null;
      const answered = await this.#request('job.status', { jobId }, (result) => {
        status = result;
      });
      if (!answered) return false;
      const { state, error } = (status ?? {}) as { state?: unknown; error?: { code?: unknown; message?: unknown } };
      if (state === 'done') return true;
      if (state === 'queued' || state === 'running') continue;
      this.#refused(Object.assign(new Error(String(error?.message ?? '')), { code: error?.code }));
      return false;
    }
  }

  async #request(method: string, params: Record<string, unknown>, onResult?: (result: unknown) => void): Promise<boolean> {
    try {
      const result = await this.#options.client.request(method, params);
      onResult?.(result);
      return true;
    } catch (error) {
      this.#refused(error);
      return false;
    }
  }

  async #execute(commands: readonly unknown[]): Promise<boolean> {
    try {
      await this.#options.client.execute(commands);
      return true;
    } catch (error) {
      this.#refused(error);
      return false;
    }
  }

  #refused(error: unknown): void {
    const code = (error as { code?: unknown }).code;
    const message = error instanceof Error ? error.message : String(error);
    const known = typeof code === 'string' ? code : null;
    pushRefusal(this.#options.toasts, known, message, this.#options.locale());
  }
}

export interface RecordBindings {
  // The primary selected track, or null.
  readonly selectedTrack: () => string | null;
  // A card case blocks R or Record: the card at its button (m5c-ui-record-path).
  readonly onBlocked?: (card: CardCase, anchor: CardAnchor) => void;
}

export function bindRecordCommands(commands: CommandRegistry, controller: RecordController, bindings: RecordBindings): () => void {
  const offs = [
    commands.register('project', 'track.recordEnable', () => {
      const id = bindings.selectedTrack();
      if (id === null) return false;
      if (controller.toggleArm(id)) return true;
      const card = controller.gates().record ? armCase(controller.armBlock(id)) : null;
      if (card === null || !bindings.onBlocked) return false;
      bindings.onBlocked(card, { button: 'arm', trackId: id });
      return true;
    }),
    commands.register('window', 'transport.record', () => {
      if (controller.toggleRecord()) return true;
      const card = controller.gates().record ? recordCase(controller.recordBlock()) : null;
      if (card === null || !bindings.onBlocked) return false;
      bindings.onBlocked(card, { button: 'record' });
      return true;
    }),
  ];
  return () => offs.forEach((off) => off());
}

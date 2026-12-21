// The red clip of a recording (m5b-ui-recording; UI redesign 3.5, 5.2): one
// growing clip per take while recording, from the take's startFrame (null
// until its first captured frame, so nothing is drawn during a count-in) to
// the playhead, until the document holds the committed clip clp_<takeId>.
// Its live waveform is the track's input meter (input:<trackId> in the meter
// legend) gathered from the realtime frames into columns of WAVE_FRAMES
// frames from the take's start, the loudest peak per column. The event
// display's overlay draws both at display rate, outside React.
// In a loop recording (m6b-ui-loop-record) the clip is the running pass: from
// the left locator in every pass after the one the take began in, its waveform
// begun again at each wrap. While the recording commits the last pass of each
// take stays as it ended, until the document holds its clip.
// Framework-free.

import type { MeterFrame, MeterLegend } from './meter-frames';
import { TAKE_START, takeSpan, type RecordState, type RecordStateSource, type Take } from './record';

// One waveform column: 25 ms at 48 kHz.
export const WAVE_FRAMES = 1200;

export interface RecordingClip {
  readonly takeId: string;
  readonly trackId: string;
  readonly start: bigint;
  readonly end: bigint;
}

// A take that records and has its first frame.
function running(take: Take): take is Take & { readonly startFrame: string } {
  return take.endedBy === null && take.startFrame !== null && TAKE_START.test(take.startFrame);
}

// The clip of a take that starts before the timeline begins at 0.
const onTimeline = (frame: bigint): bigint => (frame < 0n ? 0n : frame);

// Where the pass a running take is in begins.
function passStart(take: Take & { readonly startFrame: string }, state: RecordState, pass: number): bigint {
  return onTimeline(BigInt(state.loop && pass > take.firstPass ? state.loop.left : take.startFrame));
}

// `passOf` is the pass a running take is in (the record state's when absent).
export function recordingClips(
  state: RecordState | null,
  playhead: bigint | null,
  committed: (clipId: string) => boolean,
  passOf: (take: Take) => number = (take) => take.pass,
): RecordingClip[] {
  const out: RecordingClip[] = [];
  if (state?.committing && !state.recording) {
    for (const take of state.takes) {
      const span = take.endedBy === null || committed(`clp_${take.takeId}`) ? null : takeSpan(take, state.loop);
      if (span) out.push({ takeId: take.takeId, trackId: take.trackId, start: onTimeline(span.start), end: onTimeline(span.end) });
    }
    return out;
  }
  if (!state?.recording || playhead === null) return out;
  for (const take of state.takes) {
    if (!running(take) || committed(`clp_${take.takeId}`)) continue;
    const start = passStart(take, state, passOf(take));
    out.push({ takeId: take.takeId, trackId: take.trackId, start, end: playhead > start ? playhead : start });
  }
  return out;
}

export class LiveWaveform {
  // Of each take, the pass it is in and that pass's columns.
  readonly #passes = new Map<string, { readonly pass: number; readonly columns: number[] }>();

  // A realtime frame's reading of the track's input meter into the column of
  // the take's pass, which begins at `start`. A later pass drops the one before.
  add(takeId: string, trackId: string, start: bigint, frame: MeterFrame, legend: MeterLegend | null, pass = 1): void {
    if (!legend || frame.epoch !== legend.epoch || !/^\d+$/.test(frame.playheadSamples)) return;
    const index = legend.entities.indexOf(`input:${trackId}`);
    if (index < 0) return;
    const entry = frame.entries.find((e) => e.entityIndex === index);
    if (!entry) return;
    const at = BigInt(frame.playheadSamples);
    if (at < start) return;
    const column = Number((at - start) / BigInt(WAVE_FRAMES));
    let peak = 0;
    for (const value of entry.peak) if (value > peak) peak = value;
    let held = this.#passes.get(takeId);
    if (held && held.pass > pass) return;
    if (!held || held.pass < pass) {
      held = { pass, columns: [] };
      this.#passes.set(takeId, held);
    }
    const { columns } = held;
    while (columns.length <= column) columns.push(0);
    if (peak > columns[column]!) columns[column] = peak;
  }

  columns(takeId: string): readonly number[] {
    return this.#passes.get(takeId)?.columns ?? [];
  }

  // Forgets every take but these.
  retain(takeIds: ReadonlySet<string>): void {
    for (const id of [...this.#passes.keys()]) if (!takeIds.has(id)) this.#passes.delete(id);
  }
}

// The read model as the feed reads it: the document's entities, and a change.
export interface RecordingModel {
  getSnapshot(): { readonly entities: Readonly<Record<string, unknown>> } | null;
  subscribe(listener: () => void): () => void;
}

export interface RecordingRealtime {
  latest(): MeterFrame | null;
  legend(): MeterLegend | null;
  subscribe(listener: () => void): () => void;
}

// What the event display's overlay draws while recording: the red clips of
// the record store at a playhead, each take's waveform fed by the realtime
// frames as they arrive (no React), and a change of the record state or of
// the document (the committed clip replaces the red one).
export class RecordingFeed {
  readonly #store: RecordStateSource;
  readonly #model: RecordingModel;
  readonly #wave = new LiveWaveform();
  readonly #offs: Array<() => void> = [];
  readonly #listeners = new Set<() => void>();
  #frame: MeterFrame | null = null;
  // The pass of a loop recording by the wraps the realtime frames show, which
  // the engine's tick names a moment earlier or later; and the last frame's playhead.
  #pass = 1;
  #at: bigint | null = null;

  constructor(store: RecordStateSource, realtime: RecordingRealtime | null, model: RecordingModel) {
    this.#store = store;
    this.#model = model;
    this.#offs.push(store.subscribe(() => this.#stateChanged()));
    this.#offs.push(model.subscribe(() => this.#emit()));
    if (realtime) this.#offs.push(realtime.subscribe(() => this.#frameArrived(realtime)));
  }

  clips(playhead: bigint | null): RecordingClip[] {
    const entities = this.#model.getSnapshot()?.entities;
    return recordingClips(this.#store.getSnapshot(), playhead, (clipId) => entities?.[`clip:${clipId}`] !== undefined, (take) => this.#passOf(take));
  }

  columns(takeId: string): readonly number[] {
    return this.#wave.columns(takeId);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  destroy(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  #passOf(take: Take): number {
    return Math.max(take.pass, this.#pass);
  }

  #stateChanged(): void {
    const state = this.#store.getSnapshot();
    // A take that ended is drawn again while the recording commits.
    const kept = state?.recording || state?.committing ? state.takes : [];
    this.#wave.retain(new Set(kept.map((t) => t.takeId)));
    if (!state?.recording || !state.loop) {
      this.#pass = 1;
      this.#at = null;
    }
    this.#emit();
  }

  // Counts a wrap of a loop recording: the playhead is before the last frame's.
  #followLoop(state: RecordState, frame: MeterFrame, takes: readonly Take[]): void {
    if (!state.loop || takes.length === 0 || !/^\d+$/.test(frame.playheadSamples)) return;
    const at = BigInt(frame.playheadSamples);
    if (this.#at !== null && at < this.#at) {
      this.#pass = Math.max(this.#pass + 1, ...takes.map((t) => t.pass));
      // Also what the tick's new pass already took from the end of the old one.
      this.#wave.retain(new Set(state.takes.filter((t) => t.endedBy !== null).map((t) => t.takeId)));
    }
    this.#at = at;
  }

  #frameArrived(realtime: RecordingRealtime): void {
    const frame = realtime.latest();
    if (!frame || frame === this.#frame) return;
    this.#frame = frame;
    const state = this.#store.getSnapshot();
    if (!state?.recording) return;
    const legend = realtime.legend();
    const takes = state.takes.filter(running);
    this.#followLoop(state, frame, takes);
    for (const take of takes) {
      const pass = this.#passOf(take);
      this.#wave.add(take.takeId, take.trackId, passStart(take, state, pass), frame, legend, pass);
    }
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

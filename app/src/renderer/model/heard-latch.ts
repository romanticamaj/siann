// A test hook's latch over the realtime frames (m5b-cubase-walkthrough):
// armed with a meter, a playhead position and a level, it records whether a
// frame carried that meter at or above the level while its playhead stood at
// the position. It reads each frame as it arrives, so a short window (a
// two-bar count-in at 240 BPM lasts two seconds) is caught whatever the
// runner's speed: a poll from the test, or the meter canvas, which takes only
// the newest frame per animation frame, can miss it.
//
// A frame is read with the legend of its own epoch. The frames and the
// meters.legend event come on two sockets, in either order (realtime-client.ts),
// so a frame can arrive before the legend of its epoch: the latch keeps it
// and reads it once that legend has come, instead of dropping it.
//
// Framework-free; under SIANN_SHELL_TEST=1 the renderer exposes it as
// window.__siannTransport.latch / latched.

import type { MeterEntry, MeterFrame, MeterLegend } from './meter-frames';

export interface HeardLatchSource {
  subscribe(listener: () => void): () => void;
  // The frame just received (the newest of any epoch).
  playhead(): MeterFrame | null;
  legend(): MeterLegend | null;
}

export interface HeardLatchReading {
  // A frame at the position carried the meter at or above the level.
  readonly heard: boolean;
  // Frames since arm(), and those of them at the position.
  readonly frames: number;
  readonly framesAt: number;
  // The loudest peak (linear) the meter had in a frame at the position.
  readonly loudestAt: number;
  // Of the frames at the position: those at or above the level, those read
  // after the legend of their epoch came, those still waiting for it, and
  // those whose legend does not list the meter or that carry no entry for it.
  readonly framesHeard: number;
  readonly framesLate: number;
  readonly framesWaiting: number;
  readonly framesUnmetered: number;
}

interface Armed {
  readonly ref: string;
  readonly at: string;
  readonly level: number;
  frames: number;
  framesAt: number;
  loudestAt: number;
  framesHeard: number;
  framesLate: number;
  framesUnmetered: number;
  heard: boolean;
  // Frames at the position whose epoch's legend has not come yet, oldest first.
  waiting: MeterFrame[];
}

// Frames kept for a legend that has not come (about ten seconds of frames).
const WAITING_KEPT = 1024;
// Legends kept by epoch, newest last.
const LEGENDS_KEPT = 8;

function loudest(entry: MeterEntry): number {
  let peak = 0;
  for (const value of entry.peak) if (value > peak) peak = value;
  return peak;
}

export class HeardLatch {
  readonly #source: HeardLatchSource;
  #armed: Armed | null = null;
  #unsubscribe: (() => void) | null = null;
  // The legends seen, by epoch: the last one of each epoch.
  readonly #legends = new Map<string, MeterLegend>();

  constructor(source: HeardLatchSource) {
    this.#source = source;
  }

  // Starts again: `ref` a meter of the legend ("input:<trackId>"), `at` the
  // playhead in samples, `level` linear.
  arm(ref: string, at: string, level: number): void {
    this.#armed = {
      ref,
      at,
      level,
      frames: 0,
      framesAt: 0,
      loudestAt: 0,
      framesHeard: 0,
      framesLate: 0,
      framesUnmetered: 0,
      heard: false,
      waiting: [],
    };
    this.#legends.clear();
    this.#remember();
    this.#unsubscribe ??= this.#source.subscribe(() => this.#frame());
  }

  // What the latch has seen since arm(), or null when it is not armed.
  read(): HeardLatchReading | null {
    const armed = this.#armed;
    if (!armed) return null;
    // A legend may have come since the last frame.
    this.#remember();
    this.#drain(armed);
    return {
      heard: armed.heard,
      frames: armed.frames,
      framesAt: armed.framesAt,
      loudestAt: armed.loudestAt,
      framesHeard: armed.framesHeard,
      framesLate: armed.framesLate,
      framesWaiting: armed.waiting.length,
      framesUnmetered: armed.framesUnmetered,
    };
  }

  disarm(): void {
    this.#armed = null;
    this.#legends.clear();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #frame(): void {
    const armed = this.#armed;
    const frame = this.#source.playhead();
    if (!armed || !frame) return;
    this.#remember();
    this.#drain(armed);
    armed.frames += 1;
    if (frame.playheadSamples !== armed.at) return;
    armed.framesAt += 1;
    const legend = this.#legends.get(frame.epoch);
    if (legend) {
      this.#read(armed, frame, legend);
      return;
    }
    if (armed.waiting.length >= WAITING_KEPT) armed.waiting.shift();
    armed.waiting.push(frame);
  }

  // The source's legend, under its epoch.
  #remember(): void {
    const legend = this.#source.legend();
    if (!legend) return;
    this.#legends.delete(legend.epoch);
    this.#legends.set(legend.epoch, legend);
    while (this.#legends.size > LEGENDS_KEPT) this.#legends.delete(this.#legends.keys().next().value!);
  }

  // The waiting frames whose epoch's legend has come.
  #drain(armed: Armed): void {
    if (armed.waiting.length === 0) return;
    const still: MeterFrame[] = [];
    for (const frame of armed.waiting) {
      const legend = this.#legends.get(frame.epoch);
      if (!legend) {
        still.push(frame);
        continue;
      }
      armed.framesLate += 1;
      this.#read(armed, frame, legend);
    }
    armed.waiting = still;
  }

  #read(armed: Armed, frame: MeterFrame, legend: MeterLegend): void {
    const index = legend.entities.indexOf(armed.ref);
    const entry = index < 0 ? undefined : frame.entries.find((e) => e.entityIndex === index);
    if (!entry) {
      armed.framesUnmetered += 1;
      return;
    }
    const peak = loudest(entry);
    if (peak > armed.loudestAt) armed.loudestAt = peak;
    if (peak >= armed.level) {
      armed.heard = true;
      armed.framesHeard += 1;
    }
  }
}

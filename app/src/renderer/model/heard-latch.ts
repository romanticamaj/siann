// A test hook's latch over the realtime frames (m5b-cubase-walkthrough):
// armed with a meter, a playhead position and a level, it records whether a
// frame carried that meter at or above the level while its playhead stood at
// the position. It reads each frame as it arrives, so a short window (a
// two-bar count-in at 240 BPM lasts two seconds) is caught whatever the
// runner's speed: a poll from the test, or the meter canvas, which takes only
// the newest frame per animation frame, can miss it.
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
}

interface Armed {
  readonly ref: string;
  readonly at: string;
  readonly level: number;
  frames: number;
  framesAt: number;
  loudestAt: number;
  heard: boolean;
}

function loudest(entry: MeterEntry): number {
  let peak = 0;
  for (const value of entry.peak) if (value > peak) peak = value;
  return peak;
}

export class HeardLatch {
  readonly #source: HeardLatchSource;
  #armed: Armed | null = null;
  #unsubscribe: (() => void) | null = null;

  constructor(source: HeardLatchSource) {
    this.#source = source;
  }

  // Starts again: `ref` a meter of the legend ("input:<trackId>"), `at` the
  // playhead in samples, `level` linear.
  arm(ref: string, at: string, level: number): void {
    this.#armed = { ref, at, level, frames: 0, framesAt: 0, loudestAt: 0, heard: false };
    this.#unsubscribe ??= this.#source.subscribe(() => this.#frame());
  }

  // What the latch has seen since arm(), or null when it is not armed.
  read(): HeardLatchReading | null {
    const armed = this.#armed;
    return armed ? { heard: armed.heard, frames: armed.frames, framesAt: armed.framesAt, loudestAt: armed.loudestAt } : null;
  }

  disarm(): void {
    this.#armed = null;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #frame(): void {
    const armed = this.#armed;
    const frame = this.#source.playhead();
    if (!armed || !frame) return;
    armed.frames += 1;
    if (frame.playheadSamples !== armed.at) return;
    armed.framesAt += 1;
    const legend = this.#source.legend();
    if (!legend || frame.epoch !== legend.epoch) return;
    const index = legend.entities.indexOf(armed.ref);
    const entry = index < 0 ? undefined : frame.entries.find((e) => e.entityIndex === index);
    if (!entry) return;
    const peak = loudest(entry);
    if (peak > armed.loudestAt) armed.loudestAt = peak;
    if (peak >= armed.level) armed.heard = true;
  }
}

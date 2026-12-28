// The level bars (m5c-ui-io-names; UX review audio-setup/report.md, the .lvl
// of modules 2, 3 and 5; UI redesign 5.6): one animation frame loop over the
// meter store writes each shown bar's width, its hold tick and its dB figure
// straight to the DOM, as the strip meters draw their canvases. React renders
// a bar once (`span.lvl > i, u` or `i, i`) and hands its elements here
// through a ref; a level never causes a React commit. The loop runs only
// while a bar is shown, and a ref the legend does not hold reads as an idle
// bar (`.lvl.idle`, no bar, no figure).

import { createContext, useCallback, useContext, useRef } from 'react';

import { FLOOR_DB } from '../mixer/peak-hold';
import { milliDbToPosition } from '../mixer/taper';
import type { MeterReading } from '../model/meter-store';

export interface LevelElement {
  readonly style: { width: string; left: string; visibility?: string };
  textContent: string | null;
  readonly classList: { toggle(name: string, force?: boolean): boolean };
}

export interface LevelTarget {
  readonly ref: string;
  // A pair of mono entries (a linked input, a stereo option): the second
  // bar's own ref; the first bar reads `ref`. Absent: `ref` is one entry with
  // both channels (master) or a mono bar.
  readonly pair?: string | null;
  // The `.lvl` itself (idle while its ref is not metered).
  readonly root: LevelElement;
  // One bar (the louder channel's), or a stereo pair's two.
  readonly bars: readonly LevelElement[];
  readonly hold?: LevelElement | null;
  readonly figure?: LevelElement | null;
}

export interface LevelMeters {
  sync(): boolean;
  advance(dtSeconds: number, frame?: number): void;
  read(ref: string): MeterReading | null;
}

export interface LevelFrames {
  request(callback: (time: number) => void): number;
  cancel(handle: number): void;
}

// The strip meter's scale: 0 at the floor, 1 at full scale.
export function levelFraction(db: number): number {
  if (!(db > FLOOR_DB)) return 0;
  return milliDbToPosition(Math.round(db * 1000));
}

// The figure beside the Inspector's bar: whole dB, -inf for silence.
export function levelFigure(db: number): string {
  if (!(db > FLOOR_DB)) return '-inf';
  const whole = Math.round(db);
  return String(whole === 0 ? 0 : whole);
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(1)}%`;

export class LevelBars {
  readonly #meters: LevelMeters;
  readonly #frames: LevelFrames;
  readonly #targets = new Set<LevelTarget>();
  #handle: number | null = null;
  #last: number | null = null;

  constructor(meters: LevelMeters, frames: LevelFrames) {
    this.#meters = meters;
    this.#frames = frames;
  }

  add(target: LevelTarget): () => void {
    this.#targets.add(target);
    this.#write(target);
    if (this.#handle === null) this.#handle = this.#frames.request(this.#tick);
    return () => {
      this.#targets.delete(target);
      LevelBars.#clear(target);
      if (this.#targets.size === 0 && this.#handle !== null) {
        this.#frames.cancel(this.#handle);
        this.#handle = null;
        this.#last = null;
      }
    };
  }

  #tick = (time: number): void => {
    this.#handle = null;
    if (this.#targets.size === 0) return;
    this.#meters.sync();
    // The whole time since the last frame, however late this one is (MixerMeters).
    const dt = this.#last === null ? 0 : Math.max(0, (time - this.#last) / 1000);
    this.#last = time;
    this.#meters.advance(dt, time);
    for (const target of this.#targets) this.#write(target);
    this.#handle = this.#frames.request(this.#tick);
  };

  // A bar off the loop (its track disarmed, another track selected) is
  // idle: nothing else clears what the loop wrote, since React renders the
  // bar and the figure without children.
  static #clear(target: LevelTarget): void {
    target.root.classList.toggle('idle', true);
    if (target.figure) target.figure.textContent = '';
    for (const bar of target.bars) bar.style.width = percent(0);
    if (target.hold) {
      target.hold.style.left = percent(0);
      target.hold.style.visibility = 'hidden';
    }
  }

  #write(target: LevelTarget): void {
    if (target.pair) {
      this.#writePair(target, target.pair);
      return;
    }
    const reading = this.#meters.read(target.ref);
    target.root.classList.toggle('idle', reading === null);
    if (target.figure) target.figure.textContent = levelFigure(reading?.hold ?? FLOOR_DB);
    if (!reading) return;
    if (target.bars.length > 1) target.bars.forEach((bar, i) => (bar.style.width = percent(levelFraction(reading.channels[i]?.level ?? FLOOR_DB))));
    else if (target.bars[0]) target.bars[0].style.width = percent(levelFraction(Math.max(reading.channels[0].level, reading.channels[1].level)));
    if (target.hold) {
      // No tick at the floor: a silent port shows an empty bar.
      target.hold.style.left = percent(levelFraction(reading.hold));
      target.hold.style.visibility = reading.hold > FLOOR_DB ? '' : 'hidden';
    }
  }

  #writePair(target: LevelTarget, pair: string): void {
    const first = this.#meters.read(target.ref);
    const second = this.#meters.read(pair);
    target.root.classList.toggle('idle', first === null && second === null);
    if (target.figure) target.figure.textContent = levelFigure(Math.max(first?.hold ?? FLOOR_DB, second?.hold ?? FLOOR_DB));
    if (first === null && second === null) return;
    [first, second].forEach((reading, i) => {
      const bar = target.bars[i];
      if (bar) bar.style.width = percent(levelFraction(loudest(reading)));
    });
  }
}

// A pair of mono entries: each bar its own channel's (louder side of a mono
// entry, which carries it in both); idle only while neither is metered.
function loudest(reading: MeterReading | null): number {
  return reading ? Math.max(reading.channels[0].level, reading.channels[1].level) : FLOOR_DB;
}

const browserFrames: LevelFrames = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export function levelBars(meters: LevelMeters, frames: LevelFrames = browserFrames): LevelBars {
  return new LevelBars(meters, frames);
}

// The app's one writer (App.tsx provides it over the meter store); null in
// a test render and where no meter store runs, and the bars stay idle.
export const LevelBarsContext = createContext<LevelBars | null>(null);

// A ref callback for a `.lvl`: its <i> bars, its <u> tick and the figure in
// the given sibling, written while it is mounted.
export function useLevelRef(ref: string | null, figureOf?: (root: HTMLElement) => HTMLElement | null, pair: string | null = null): (el: HTMLElement | null) => void {
  const bars = useContext(LevelBarsContext);
  const off = useRef<(() => void) | null>(null);
  return useCallback(
    (el: HTMLElement | null) => {
      off.current?.();
      off.current = null;
      if (!el || !bars || ref === null) return;
      const target: LevelTarget = {
        ref,
        pair,
        root: el,
        bars: Array.from(el.querySelectorAll('i')),
        hold: el.querySelector('u'),
        figure: figureOf?.(el) ?? null,
      };
      off.current = bars.add(target);
    },
    [bars, ref, figureOf, pair],
  );
}

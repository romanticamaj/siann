// The top bar's DSP load (m5b-ui-meter, m5c-ui-media-meter; UI redesign 2.1,
// UR-14, 11.1 "The DSP panel"): the bar's width, the percentage and the
// tooltip (the peak) follow engine.status's load {average, peak} from the
// once-a-second poll. The load changes with every poll, so it never passes
// through React (spec 5.6: no commit while playing): bindDspLoad writes them
// through the elements' refs from the EngineStatusStore's load channel. The
// button's data-state is 'warn' above 80 % average load and 'err' once the
// dropouts (engine.status xruns) rose above the count last seen with the DSP
// panel open (XrunLatch, wired to the status poll and to the panel by
// bindDspDropouts); shell.css colours the bar from it. Framework-free.

import { formatLoadPercent, loadBarWidth } from '../format';
import type { EngineLoad, EngineLoadSource } from '../model/engine-status';

// Above this average load the bar takes the warning colour.
export const DSP_WARN = 0.8;

export type DspState = 'warn' | 'err' | null;

export function dspState(average: number, latched: boolean): DspState {
  if (latched) return 'err';
  return average > DSP_WARN ? 'warn' : null;
}

export interface DspStateTarget {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

export function writeDspState(root: DspStateTarget, state: DspState): void {
  if (state === null) root.removeAttribute('data-state');
  else root.setAttribute('data-state', state);
}

export interface DspLoadTargets {
  // button.dsp: the tooltip and the state.
  readonly root: DspStateTarget & { title: string };
  // .bar[role=meter]: the value for assistive technology.
  readonly meter: { setAttribute(name: string, value: string): void };
  // .bar > i
  readonly bar: { readonly style: { width: string } };
  // .num
  readonly num: { textContent: string | null };
}

// Writes the load now and on every change; returns the unbinding.
export function bindDspLoad(source: EngineLoadSource, targets: DspLoadTargets, peakTooltip: (percent: string) => string, latched: () => boolean = () => false): () => void {
  let shown: EngineLoad | null | undefined;
  const write = () => {
    const load = source.getLoad();
    if (shown !== undefined && load === shown) return;
    shown = load;
    const average = load?.average ?? 0;
    targets.bar.style.width = loadBarWidth(average);
    targets.num.textContent = formatLoadPercent(average);
    targets.root.title = load ? peakTooltip(formatLoadPercent(load.peak)) : '';
    targets.meter.setAttribute('aria-valuenow', String(average > 0 ? Math.round(average * 100) : 0));
    writeDspState(targets.root, dspState(average, latched()));
  };
  write();
  return source.subscribeLoad(write);
}

// Whether the dropouts rose since the panel was last open. The first count
// seen is the baseline; opening the panel (acknowledge) takes the next count
// seen as the new one, and a count lower than the baseline (a new engine)
// is a new baseline too. While the panel is open (panel(true)) every count
// seen is the baseline, since the panel shows it: the baseline is "the count
// last seen with the panel open" (11.1), and closing the panel leaves
// nothing latched for a count that rose while it was open.
export class XrunLatch {
  #baseline: bigint | null = null;
  #pending = true;
  #latched = false;
  #open = false;

  get latched(): boolean {
    return this.#latched;
  }

  observe(xruns: string | null): boolean {
    if (xruns === null || !/^\d+$/.test(xruns)) return this.#latched;
    const count = BigInt(xruns);
    if (this.#open || this.#pending || this.#baseline === null || count < this.#baseline) {
      this.#baseline = count;
      this.#pending = false;
      this.#latched = false;
      return false;
    }
    if (count > this.#baseline) this.#latched = true;
    return this.#latched;
  }

  acknowledge(): void {
    this.#pending = true;
    this.#latched = false;
  }

  // The panel opens or closes: both acknowledge.
  panel(open: boolean): void {
    this.#open = open;
    this.acknowledge();
  }
}

export interface DspDropoutsSource {
  getSnapshot(): { readonly xruns: string | null } | null;
  subscribe(listener: () => void): () => void;
  getLoad?(): EngineLoad | null;
}

export interface DspDropouts {
  // The DSP panel opened or closed.
  panel(open: boolean): void;
  latched(): boolean;
  off(): void;
}

// The dropouts' side of the button's data-state: every status the source
// reports is observed, a rise writes 'err', and the panel opening or closing
// acknowledges (the count then in the status is the new baseline) and writes
// the state without it. The one wiring of XrunLatch to the panel: TopBar's
// DspLoad calls panel() wherever it sets the panel's state.
export function bindDspDropouts(source: DspDropoutsSource, root: DspStateTarget, latch: XrunLatch = new XrunLatch()): DspDropouts {
  const count = () => source.getSnapshot()?.xruns ?? null;
  const write = () => writeDspState(root, dspState(source.getLoad?.()?.average ?? 0, latch.latched));
  const observe = () => {
    const before = latch.latched;
    if (latch.observe(count()) !== before) write();
  };
  observe();
  const off = source.subscribe(observe);
  return {
    panel(open: boolean): void {
      latch.panel(open);
      latch.observe(count());
      write();
    },
    latched: () => latch.latched,
    off,
  };
}

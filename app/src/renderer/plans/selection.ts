// Which plan the Plans tab's card shows (m5-ui-port-plans; UI redesign 10.10,
// P1-13 notes; m5c-ui-plans, 11.1): the card is for a plan that waits for the
// user (validated or approved). The selected plan while it waits. A selected
// plan that is decided (applied, rejected or undone) leaves the card empty
// until the user picks another: the card never moves by itself to a plan the
// user did not choose, so a second press of Apply cannot land on one (the
// review at landing, 2026-12-25). With nothing selected (the first load,
// after a reconnect) or a selection the store does not hold yet, the newest
// waiting plan, a non-stale one first; none when no plan waits (the decided
// plans are history rows). `plans` is in submission order, so the newest is
// the last.
//
// ApplyArm is the guard of the Apply shortcut (plans.primary, Ctrl+Return):
// a key repeat never runs it, and a press runs only after a release, so a
// held key applies nothing more, whatever plan the card shows by then.

import type { PlanEntry } from '../model/plan-store';

export const waiting = (plan: PlanEntry) => plan.state === 'validated' || plan.state === 'approved';

export function defaultSelection(plans: readonly PlanEntry[]): string | null {
  const newestFirst = [...plans].reverse();
  const pick = newestFirst.find((p) => waiting(p) && p.stale.length === 0) ?? newestFirst.find(waiting);
  return pick?.hash ?? null;
}

// The plan on the card: the selected one while it waits, none once it is
// decided; the default when nothing the store holds is selected.
export function cardPlan(plans: readonly PlanEntry[], selected: string | null): PlanEntry | undefined {
  const chosen = selected !== null ? plans.find((p) => p.hash === selected) : undefined;
  if (chosen) return waiting(chosen) ? chosen : undefined;
  const hash = defaultSelection(plans);
  return hash !== null ? plans.find((p) => p.hash === hash) : undefined;
}

// The Apply shortcut's guard. press() is a keydown of the chord and answers
// whether it may run; release() is a keyup (or the window losing the focus);
// show() is the card's plan at each render. A repeat is never a press. A
// press is fresh when a release came since the last one; when the card's plan
// changes while the key is held, the arm stays off until that release.
export class ApplyArm {
  #shown: string | null = null;
  #held = false;
  #armed = true;

  show(shown: string | null): void {
    if (shown === this.#shown) return;
    this.#shown = shown;
    if (this.#held) this.#armed = false;
  }

  press(shown: string | null, repeat: boolean): boolean {
    this.show(shown);
    if (repeat || this.#held || !this.#armed) return false;
    this.#held = true;
    return true;
  }

  release(): void {
    this.#held = false;
    this.#armed = true;
  }
}

// How long Apply stays off after the card's plan changes (the review at
// landing, 2026-12-25): a plan that has just taken the card, by arriving or
// by any other change of the shown hash, cannot be applied by a click or a
// key that was aimed at what was there before.
export const APPLY_SETTLE_MS = 600;

export interface SettleTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

// The settle time of the card. settling(shown) is asked at each render: true
// until `shown` has been on the card for APPLY_SETTLE_MS, so the render that
// first shows a plan already has Apply off. show(shown) starts the time when
// the card's plan changes (an effect calls it) and onSettle is called when it
// is up. No card settles nothing.
export class SettleGate {
  readonly #timers: SettleTimers;
  readonly #onSettle: () => void;
  #shown: string | null = null;
  #settled: string | null = null;
  #timer: unknown = null;

  constructor(timers: SettleTimers, onSettle: () => void) {
    this.#timers = timers;
    this.#onSettle = onSettle;
  }

  settling(shown: string | null): boolean {
    return shown !== null && shown !== this.#settled;
  }

  show(shown: string | null): void {
    if (shown === this.#shown) return;
    this.#shown = shown;
    this.#settled = null;
    this.#stop();
    if (shown === null) return;
    this.#timer = this.#timers.set(() => {
      this.#timer = null;
      this.#settled = shown;
      this.#onSettle();
    }, APPLY_SETTLE_MS);
  }

  // The panel is going: no timer is left. A gate shown to again starts anew
  // (React runs an effect's cleanup and the effect again in development).
  dispose(): void {
    this.#stop();
    this.#shown = null;
    this.#settled = null;
  }

  #stop(): void {
    if (this.#timer === null) return;
    this.#timers.clear(this.#timer);
    this.#timer = null;
  }
}

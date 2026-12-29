// The shell's engine restart state in the renderer (m5c-ui-feedback-window;
// architecture spec, "The restart state"): the supervisor's state as the
// preload bridge passes it, when it arrived, and the last exit (its code,
// signal and stderr) for About's diagnostics. A plain browser tab has no
// bridge: the snapshot stays null and the banner reconnects without a
// countdown.

import type { EngineState } from '../../main/supervisor';

export interface EngineStateSnapshot {
  readonly state: EngineState | null;
  // When it arrived, on the store's clock.
  readonly receivedAt: number;
}

export interface EngineExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stderr: string;
}

export interface EngineStateBridge {
  state?(): Promise<EngineState | null>;
  onState?(callback: (state: EngineState) => void): void;
  retry?(): void;
}

export class EngineStateStore {
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  #snapshot: EngineStateSnapshot | null = null;
  #exit: EngineExit | null = null;

  constructor(bridge: EngineStateBridge | null, now: () => number = Date.now) {
    this.#now = now;
    if (!bridge?.onState) return;
    this.#snapshot = { state: null, receivedAt: now() };
    bridge.onState((state) => this.set(state));
    void bridge.state?.().then((state) => {
      if (state && this.#snapshot?.state === null) this.set(state);
    });
  }

  getSnapshot = (): EngineStateSnapshot | null => this.#snapshot;

  // The last exit the supervisor reported, or null.
  lastExit = (): EngineExit | null => this.#exit;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  set(state: EngineState): void {
    this.#snapshot = { state, receivedAt: this.#now() };
    if (state.kind === 'restarting' || state.kind === 'gave-up') this.#exit = { code: state.code, signal: state.signal, stderr: state.stderr.join('\n') };
    for (const listener of [...this.#listeners]) listener();
  }
}

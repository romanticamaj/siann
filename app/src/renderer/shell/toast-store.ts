// The toasts of the window (UI redesign spec 1.6, 4.4 and 4.5 C8; Toasts.tsx
// draws them). Framework-free: a toast is pushed with its text (already worded
// in the UI locale) and dismisses itself after durationMs on the injected
// scheduler, or earlier by its close button; at most MAX_TOASTS are visible
// (the oldest goes). The reconnect toast comes from announceReconnects; the
// new-plan toast of m5-ui-plan-panel (plans/arrivals.ts) pushes here too and
// passes a reword so a language switch re-words a toast already shown. A toast
// can carry one action (m5c-ui-device-choice: the way into Studio Setup).

import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import type { PhaseState } from '../model/connection-phase';
import type { DeviceListSource } from '../model/device-list';
import { currentDevice, deviceName } from '../model/device-groups';
import type { EngineStatus } from '../model/engine-status';

export interface ToastAction {
  readonly label: (locale: Locale) => string;
  readonly run: () => void;
}

export interface Toast {
  readonly id: number;
  // The line as worded when it was raised.
  readonly text: string;
  // The same line in another locale, so a language switch re-words it.
  readonly reword?: (locale: Locale) => string;
  readonly action?: ToastAction;
}

export interface ToastStoreOptions {
  // Runs fn after ms; returns a cancel function (setTimeout by default).
  readonly schedule?: (fn: () => void, ms: number) => () => void;
  readonly durationMs?: number;
}

// Long enough to read a revision id and move the eyes to it.
export const TOAST_MS = 8000;
export const MAX_TOASTS = 3;

const defaultSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

export class ToastStore {
  readonly #schedule: (fn: () => void, ms: number) => () => void;
  readonly #durationMs: number;
  readonly #listeners = new Set<() => void>();
  readonly #timers = new Map<number, () => void>();
  #toasts: readonly Toast[] = Object.freeze([]);
  #nextId = 0;

  constructor(options: ToastStoreOptions = {}) {
    this.#schedule = options.schedule ?? defaultSchedule;
    this.#durationMs = options.durationMs ?? TOAST_MS;
  }

  getSnapshot = (): readonly Toast[] => this.#toasts;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  push(text: string, reword?: (locale: Locale) => string, action?: ToastAction): number {
    this.#nextId += 1;
    const id = this.#nextId;
    const toasts: Toast[] = [...this.#toasts, Object.freeze({ id, text, ...(reword ? { reword } : {}), ...(action ? { action } : {}) })];
    for (const dropped of toasts.splice(0, Math.max(0, toasts.length - MAX_TOASTS))) this.#cancel(dropped.id);
    this.#set(toasts);
    this.#timers.set(
      id,
      this.#schedule(() => {
        this.#timers.delete(id);
        this.dismiss(id);
      }, this.#durationMs),
    );
    return id;
  }

  // Runs a toast's action and dismisses it.
  act(id: number): void {
    const action = this.#toasts.find((toast) => toast.id === id)?.action;
    if (!action) return;
    this.dismiss(id);
    action.run();
  }

  dismiss(id: number): void {
    this.#cancel(id);
    if (!this.#toasts.some((toast) => toast.id === id)) return;
    this.#set(this.#toasts.filter((toast) => toast.id !== id));
  }

  #cancel(id: number): void {
    const cancel = this.#timers.get(id);
    if (!cancel) return;
    this.#timers.delete(id);
    cancel();
  }

  #set(toasts: readonly Toast[]): void {
    this.#toasts = Object.freeze(toasts);
    for (const listener of [...this.#listeners]) listener();
  }
}

// What announceReconnects reads of the connection phase.
export interface PhaseSource {
  getSnapshot(): PhaseState;
  subscribe(listener: () => void): () => void;
}

// Pushes one toast per reconnect, worded by `message` with the recovered
// revision (spec 4.5 C8). The first connection announces nothing.
export function announceReconnects(phases: PhaseSource, toasts: ToastStore, message: (revision: string) => string): () => void {
  let announced = phases.getSnapshot().reconnect?.count ?? 0;
  return phases.subscribe(() => {
    const reconnect = phases.getSnapshot().reconnect;
    if (!reconnect || reconnect.count === announced) return;
    announced = reconnect.count;
    toasts.push(message(reconnect.revision));
  });
}

// What announceDeviceChanges reads of engine.status.
export interface StatusSource {
  getSnapshot(): EngineStatus | null;
  subscribe(listener: () => void): () => void;
}

// One toast when a running device is lost (device_lost) and one when it runs
// again (m5c-ui-status-first-run; UI redesign 11.1), each with a Studio Setup
// button, in the UI locale and re-worded on a language switch. A device that
// never ran, or the engine going away, raises none.
export function announceDeviceChanges(
  status: StatusSource,
  devices: DeviceListSource,
  toasts: ToastStore,
  options: { readonly locale: () => Locale; readonly openSetup: () => void },
): () => void {
  const action: ToastAction = { label: (locale) => translator(locale)('setup.title'), run: options.openSetup };
  const nameOf = (snapshot: EngineStatus): string | null => {
    const list = devices.getSnapshot().devices ?? [];
    const id = snapshot.device?.id;
    if (!id) return null;
    return list.find((d) => d.id === id)?.name ?? currentDevice(list)?.name ?? deviceName(id, list);
  };
  const say = (key: 'setup.toast.lost' | 'setup.toast.back', device: string) => {
    const line = (locale: Locale) => translator(locale)(key, { device });
    toasts.push(line(options.locale()), line, action);
  };
  const first = status.getSnapshot();
  let running = first?.device ? (nameOf(first) ?? '') : null;
  let lost: string | null = null;
  return status.subscribe(() => {
    const snapshot = status.getSnapshot();
    if (snapshot?.device) {
      const name = nameOf(snapshot) ?? '';
      if (lost !== null) say('setup.toast.back', name);
      lost = null;
      running = name;
      return;
    }
    if (snapshot?.deviceError?.code === 'device_lost') {
      if (running !== null && lost === null) {
        lost = running;
        say('setup.toast.lost', running);
      }
      running = null;
      return;
    }
    // Another error, or no answer (the engine went away): the loss is over without a return.
    if (snapshot) lost = null;
    running = null;
  });
}

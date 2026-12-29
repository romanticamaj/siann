// The window's messages (UI redesign 1.6, 4.4, 4.5 C8 and 11.1; the mix-ai
// report, section 8, 8A; Toasts.tsx draws them at the lower edge of the
// project area). Framework-free: a message is pushed with its text, already
// worded in the UI locale, and a kind: assistant (the AI assistant's plans
// and requests only), done, notice or error. A done, notice or assistant
// message leaves after durationMs on the injected scheduler; an error stays
// until its close button. At most MAX_TOASTS show: the oldest that is not an
// error (and not the newest) leaves first, and errors past that fold into
// one line (getFolded). A message may carry a reword (a language switch
// re-words it), a detail (what to do, or a code, small) and one action.
// Every message also lands in the history, "Recent messages": the last
// HISTORY_MAX, newest first, with kind and time (the injected clock), whose
// unread count is what was raised since the list was last opened.

import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import type { PhaseState } from '../model/connection-phase';
import type { DeviceListSource } from '../model/device-list';
import { currentDevice, deviceName } from '../model/device-groups';
import type { EngineStatus } from '../model/engine-status';

export type ToastKind = 'assistant' | 'done' | 'notice' | 'error';

export interface ToastAction {
  readonly label: (locale: Locale) => string;
  readonly run: () => void;
}

// A detail as worded when raised, or worded in any locale.
export type ToastDetail = string | ((locale: Locale) => string);

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  // The line as worded when it was raised.
  readonly text: string;
  // The same line in another locale, so a language switch re-words it.
  readonly reword?: (locale: Locale) => string;
  readonly detail?: ToastDetail;
  readonly action?: ToastAction;
}

export interface ToastOptions {
  readonly kind?: ToastKind;
  readonly detail?: ToastDetail;
  readonly action?: ToastAction;
}

export interface HistoryEntry {
  readonly id: number;
  readonly kind: ToastKind;
  readonly text: string;
  readonly reword?: (locale: Locale) => string;
  readonly detail?: ToastDetail;
  // Milliseconds since the epoch, from the injected clock.
  readonly at: number;
}

export interface ToastHistory {
  // Newest first.
  readonly entries: readonly HistoryEntry[];
  readonly unread: number;
}

export interface ToastStoreOptions {
  // Runs fn after ms; returns a cancel function (setTimeout by default).
  readonly schedule?: (fn: () => void, ms: number) => () => void;
  readonly durationMs?: number;
  readonly now?: () => number;
}

export const TOAST_MS = 8000;
export const MAX_TOASTS = 4;
export const HISTORY_MAX = 50;

const defaultSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

// A message's line and detail in a locale.
export function toastText(message: { readonly text: string; readonly reword?: (locale: Locale) => string }, locale: Locale): string {
  return message.reword ? message.reword(locale) : message.text;
}

export function toastDetail(message: { readonly detail?: ToastDetail }, locale: Locale): string {
  const detail = message.detail;
  return detail === undefined ? '' : typeof detail === 'string' ? detail : detail(locale);
}

export class ToastStore {
  readonly #schedule: (fn: () => void, ms: number) => () => void;
  readonly #durationMs: number;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #timers = new Map<number, () => void>();
  // Every message still up, oldest first; the newest MAX_TOASTS show.
  #live: readonly Toast[] = [];
  #shown: readonly Toast[] = Object.freeze([]);
  #history: ToastHistory = Object.freeze({ entries: Object.freeze([]), unread: 0 });
  #listOpen = false;
  #nextId = 0;

  constructor(options: ToastStoreOptions = {}) {
    this.#schedule = options.schedule ?? defaultSchedule;
    this.#durationMs = options.durationMs ?? TOAST_MS;
    this.#now = options.now ?? Date.now;
  }

  // The messages that show, oldest first.
  getSnapshot = (): readonly Toast[] => this.#shown;

  // The errors past MAX_TOASTS that fold into one line.
  getFolded = (): number => this.#live.length - this.#shown.length;

  getHistory = (): ToastHistory => this.#history;

  isListOpen = (): boolean => this.#listOpen;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  push(text: string, reword?: (locale: Locale) => string, options: ToastOptions = {}): number {
    this.#nextId += 1;
    const id = this.#nextId;
    const kind = options.kind ?? 'notice';
    const toast: Toast = Object.freeze({
      id,
      kind,
      text,
      ...(reword ? { reword } : {}),
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
      ...(options.action ? { action: options.action } : {}),
    });
    const live = [...this.#live, toast];
    // The oldest message that is not an error, nor the one just raised, leaves first.
    while (live.length > MAX_TOASTS) {
      const at = live.findIndex((m, i) => m.kind !== 'error' && i < live.length - 1);
      if (at < 0) break;
      this.#cancel(live[at]!.id);
      live.splice(at, 1);
    }
    const entry: HistoryEntry = Object.freeze({
      id,
      kind,
      text,
      ...(reword ? { reword } : {}),
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
      at: this.#now(),
    });
    this.#history = Object.freeze({
      entries: Object.freeze([entry, ...this.#history.entries].slice(0, HISTORY_MAX)),
      unread: this.#listOpen ? 0 : this.#history.unread + 1,
    });
    if (kind !== 'error') {
      this.#timers.set(
        id,
        this.#schedule(() => {
          this.#timers.delete(id);
          this.dismiss(id);
        }, this.#durationMs),
      );
    }
    this.#set(live);
    return id;
  }

  // Runs a message's action and dismisses it.
  act(id: number): void {
    const action = this.#live.find((toast) => toast.id === id)?.action;
    if (!action) return;
    this.dismiss(id);
    action.run();
  }

  // The message keeps its sentence and loses its button (Undo after a later change).
  dropAction(id: number): void {
    const at = this.#live.findIndex((toast) => toast.id === id);
    if (at < 0 || !this.#live[at]!.action) return;
    const { action: _gone, ...rest } = this.#live[at]!;
    const live = [...this.#live];
    live[at] = Object.freeze(rest);
    this.#set(live);
  }

  dismiss(id: number): void {
    this.#cancel(id);
    if (!this.#live.some((toast) => toast.id === id)) return;
    this.#set(this.#live.filter((toast) => toast.id !== id));
  }

  // Recent messages opens: what was raised is read.
  openList(): void {
    if (this.#listOpen && this.#history.unread === 0) return;
    this.#listOpen = true;
    this.#history = Object.freeze({ entries: this.#history.entries, unread: 0 });
    this.#notify();
  }

  closeList(): void {
    if (!this.#listOpen) return;
    this.#listOpen = false;
    this.#notify();
  }

  #cancel(id: number): void {
    const cancel = this.#timers.get(id);
    if (!cancel) return;
    this.#timers.delete(id);
    cancel();
  }

  #set(live: readonly Toast[]): void {
    this.#live = live;
    this.#shown = Object.freeze(live.slice(Math.max(0, live.length - MAX_TOASTS)));
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

// What announceReconnects reads of the connection phase.
export interface PhaseSource {
  getSnapshot(): PhaseState;
  subscribe(listener: () => void): () => void;
}

// What announceReconnects reads of the read model: the revision the window saw.
export interface RevisionSource {
  getSnapshot(): { readonly revision: string } | null;
  subscribe(listener: () => void): () => void;
}

function revisionNumber(revision: string | null | undefined): number | null {
  const m = revision ? /^r(\d+)$/.exec(revision) : null;
  return m ? Number(m[1]) : null;
}

// One done message per reconnect (UI redesign 4.5 C8, 11.1): the engine is
// back, and the project is where the window last saw it; when the engine came
// back at an earlier revision than the window had seen before the loss, a
// notice that the last change may be missing. Never a revision number. The
// first connection announces nothing.
export function announceReconnects(
  phases: PhaseSource,
  toasts: ToastStore,
  options: { readonly model: RevisionSource; readonly locale: () => Locale },
): () => void {
  let announced = phases.getSnapshot().reconnect?.count ?? 0;
  let online = phases.getSnapshot().phase === 'online';
  let seen: string | null = options.model.getSnapshot()?.revision ?? null;
  let atLoss: string | null = null;
  const offModel = options.model.subscribe(() => {
    if (online) seen = options.model.getSnapshot()?.revision ?? seen;
  });
  const offPhases = phases.subscribe(() => {
    const state = phases.getSnapshot();
    const nowOnline = state.phase === 'online';
    if (online && !nowOnline) atLoss = seen;
    online = nowOnline;
    const reconnect = state.reconnect;
    if (!reconnect || reconnect.count === announced) return;
    announced = reconnect.count;
    const back = revisionNumber(reconnect.revision);
    const before = revisionNumber(atLoss);
    const moved = back !== null && before !== null && back < before;
    const key = moved ? 'toast.engineBackMoved' : 'toast.engineBack';
    const line = (locale: Locale) => translator(locale)(key);
    toasts.push(line(options.locale()), line, { kind: moved ? 'notice' : 'done', detail: (locale: Locale) => translator(locale)('toast.detailsInAbout') });
    seen = reconnect.revision;
  });
  return () => {
    offModel();
    offPhases();
  };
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
    toasts.push(line(options.locale()), line, { kind: key === 'setup.toast.lost' ? 'error' : 'done', action });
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

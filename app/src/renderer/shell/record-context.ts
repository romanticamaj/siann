// The recording controller for the zones (m5b-ui-recording): the track
// headers, the strips, the Inspector and the transport read the record state
// and send through it. Null where the app has none (a test that renders a
// zone alone): no recording control is rendered then and each box stays
// empty, as on an engine without features.recording (UI redesign 3.0).
//
// The record path (m5c-ui-record-path; UI redesign 11.1): the host also
// carries the one card that is open (RecordCards: a blocked button's card or
// the monitoring notice, at its button), what the cards' actions open
// (Studio Setup, the add-track panel), the selected track and the running
// device's name the cards name, and whether the notice may show.

import { createContext, useContext, useSyncExternalStore } from 'react';

import type { EngineStatusSource } from '../model/engine-status';
import type { CardAnchor, MonitorMode, RecordController } from '../model/record';
import type { MonitorNotice } from './layout';

// Where a card opens: a blocked button's, or the monitor button's notice.
export type CardAt = CardAnchor | { readonly button: 'monitor'; readonly trackId: string };

export interface OpenCard {
  readonly at: CardAt;
  readonly kind: 'card' | 'notice';
  // The button it opened at (the one clicked), or null for a key: the layer finds it.
  readonly element: HTMLElement | null;
}

export interface RecordCardsOptions {
  // Whether the notice may show at all (siann.layout.v1's monitorNotice).
  readonly notice?: () => MonitorNotice;
}

// One card at a time. The notice shows once per run (this store lives as
// long as the window) and never once the user said so.
export class RecordCards {
  readonly #listeners = new Set<() => void>();
  readonly #options: RecordCardsOptions;
  #open: OpenCard | null = null;
  #noticeShown = false;

  constructor(options: RecordCardsOptions = {}) {
    this.#options = options;
  }

  getSnapshot = (): OpenCard | null => this.#open;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  open(at: CardAt, kind: OpenCard['kind'] = 'card', element: HTMLElement | null = null): void {
    if (kind === 'notice') this.#noticeShown = true;
    this.#set({ at, kind, element });
  }

  close(): void {
    if (this.#open !== null) this.#set(null);
  }

  // The notice may show now: asked for, and not yet shown in this run.
  wantsNotice(): boolean {
    return !this.#noticeShown && (this.#options.notice?.() ?? 'ask') === 'ask';
  }

  #set(next: OpenCard | null): void {
    this.#open = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

// The notice a press of the monitor button asked for (UI redesign 11.1: not
// a mode set by a plan or another connection). It is due only when the mode
// that follows on that track is the one the press requested; a refusal of
// the press, another mode or another track ends the wait.
export class NoticeRequest {
  #wait: { readonly id: number; readonly trackId: string; readonly from: MonitorMode; readonly to: MonitorMode } | null = null;
  #ids = 0;

  // A press sent `to` for a track whose mode was `from`; the id names it to refused().
  request(trackId: string, from: MonitorMode, to: MonitorMode): number {
    this.#ids += 1;
    this.#wait = { id: this.#ids, trackId, from, to };
    return this.#ids;
  }

  // The engine refused that press.
  refused(id: number): void {
    if (this.#wait?.id === id) this.#wait = null;
  }

  // The shown track's mode as the document has it: true when the notice is due.
  report(trackId: string, mode: MonitorMode): boolean {
    const wait = this.#wait;
    if (!wait) return false;
    if (wait.trackId === trackId && mode === wait.from) return false;
    this.#wait = null;
    return wait.trackId === trackId && mode === wait.to;
  }
}

export interface RecordHost {
  readonly controller: RecordController;
  readonly status: EngineStatusSource;
  readonly cards?: RecordCards;
  // The cards' actions: Studio Setup and the add-track panel (the command T runs).
  // Absent on an engine without Studio Setup: nothing then offers to open it.
  readonly onStudioSetup?: () => void;
  readonly onAddTrack?: () => void;
  // The primary selected track, for the nothing-armed card.
  readonly selectedTrack?: () => string | null;
  // The running device's listed name, for the no-input card.
  readonly deviceName?: () => string | null;
  // "Don't remind again".
  readonly neverNotice?: () => void;
  // The long press's clock (tests inject one).
  readonly schedule?: (fn: () => void, ms: number) => () => void;
}

export const RecordContext = createContext<RecordHost | null>(null);

export function useRecordHost(): RecordHost | null {
  return useContext(RecordContext);
}

const none = () => () => undefined;

// A value of the controller, re-read whenever the record state, engine.status
// or the connection changes; a primitive, so an unchanged value commits nothing.
export function useRecordValue<T extends string | number | boolean | null>(host: RecordHost | null, read: (controller: RecordController) => T, fallback: T): T {
  return useSyncExternalStore(
    host ? (listener) => host.controller.subscribe(listener) : none,
    () => (host ? read(host.controller) : fallback),
    () => (host ? read(host.controller) : fallback),
  );
}

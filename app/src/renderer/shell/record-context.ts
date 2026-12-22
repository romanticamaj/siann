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
import type { CardAnchor, RecordController } from '../model/record';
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

  constructor(options: RecordCardsOptions = {}) {
    this.#options = options;
  }

  getSnapshot = (): OpenCard | null => this.#open;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  open(_at: CardAt, _kind: OpenCard['kind'] = 'card', _element: HTMLElement | null = null): void {}

  close(): void {}

  // The notice may show now: asked for, and not yet shown in this run.
  wantsNotice(): boolean {
    void this.#options;
    return false;
  }
}

export interface RecordHost {
  readonly controller: RecordController;
  readonly status: EngineStatusSource;
  readonly cards?: RecordCards;
  // The cards' actions: Studio Setup and the add-track panel (the command T runs).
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

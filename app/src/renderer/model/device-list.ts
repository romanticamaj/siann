// The device list (m5c-ui-status-first-run; architecture spec, "Frontend",
// the device list; Protocol v0 item 39, engine.devices_changed): engine.devices
// read once the client is connected and engine.capabilities lists it, again at
// every engine.devices_changed (which also reads engine.status again, through
// onChanged: a device that left or came back changes both), and on demand
// (Studio Setup's Rescan, its opening). Nothing is kept from an earlier
// connection: the list is null (unknown) while disconnected, and an answer to
// a read made before the connection changed, or before a later read, is
// dropped. The last entry the engine marked current is remembered across
// reads, so a lost device keeps its name once the engine stops listing it.

import { parseDevices, type AudioDevice } from './device-groups';
import type { DeviceListView } from './device-segment';

export type { DeviceListView } from './device-segment';

export interface DeviceListSource {
  getSnapshot(): DeviceListView;
  subscribe(listener: () => void): () => void;
}

interface ListClientState {
  readonly status: string;
  readonly connections: number;
  readonly capabilities: { readonly methods?: readonly string[] } | null;
}

export interface DeviceListClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  getState?(): ListClientState;
  subscribe?(listener: () => void): () => void;
  onEvent?(type: string, listener: () => void): () => void;
}

export interface DeviceListOptions {
  readonly client: DeviceListClient;
  // Called after an engine.devices_changed (EngineStatusStore.refresh).
  readonly onChanged?: () => void;
}

const UNKNOWN: DeviceListView = Object.freeze({ devices: null, last: null });

export class DeviceListStore implements DeviceListSource {
  readonly #client: DeviceListClient;
  readonly #onChanged: (() => void) | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #offs: Array<() => void> = [];
  #view: DeviceListView = UNKNOWN;
  // The connection the list belongs to (its count), and the latest read.
  #connection: number | null = null;
  #turn = 0;

  constructor(options: DeviceListOptions) {
    this.#client = options.client;
    this.#onChanged = options.onChanged;
    if (this.#client.subscribe) this.#offs.push(this.#client.subscribe(() => this.#follow()));
    if (this.#client.onEvent)
      this.#offs.push(
        this.#client.onEvent('engine.devices_changed', () => {
          void this.refresh();
          this.#onChanged?.();
        }),
      );
    this.#follow();
  }

  getSnapshot = (): DeviceListView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // Reads engine.devices now; the list it answers, or null when the read failed or was overtaken.
  async refresh(): Promise<readonly AudioDevice[] | null> {
    const connection = this.#connection;
    const turn = ++this.#turn;
    let devices: AudioDevice[];
    try {
      devices = parseDevices(await this.#client.request('engine.devices', {}));
    } catch {
      // The engine went away, or refused: the list stays as it was.
      return null;
    }
    if (turn !== this.#turn || connection !== this.#connection) return null;
    const current = devices.find((d) => d.current) ?? null;
    this.#set({ devices, last: current ?? this.#view.last });
    return devices;
  }

  destroy(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  // A new connection reads the list; a lost one forgets it.
  #follow(): void {
    const state = this.#client.getState?.();
    if (!state) {
      // A client without a state (a test's, Studio Setup's own): every read counts.
      this.#connection ??= 0;
      return;
    }
    if (state.status !== 'connected') {
      if (this.#connection !== null) {
        this.#connection = null;
        this.#turn += 1;
        this.#set(UNKNOWN);
      }
      return;
    }
    if (this.#connection === state.connections) return;
    if (!(state.capabilities?.methods ?? []).includes('engine.devices')) return;
    this.#connection = state.connections;
    this.#view = UNKNOWN;
    void this.refresh();
  }

  #set(view: DeviceListView): void {
    this.#view = Object.freeze({ ...view });
    for (const listener of [...this.#listeners]) listener();
  }
}

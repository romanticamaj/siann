// The main output pair (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
// levels", the main output; architecture spec, "Frontend"). The engine plays
// the master on the pair engine.set_main_output asked for (engine.status
// device.mainOutput.wanted) only while its process lives, and on 1/2 while
// that pair is not open (first != wanted). The pair the user chose is kept
// per device with the names (io-names-store.ts), so after each device open (a
// new connection, or another device) whose kept pair differs from wanted the
// keeper sends it once; a device with no kept pair counts as keeping 1/2.
// Choosing a pair in Studio Setup sends it and keeps it for that device.
// Nothing is sent to an engine without features.mainOutput.

import { capabilitySelector, type Capabilities } from './capabilities';
import type { EngineStatus } from './engine-status';
import type { IoNamesStore } from './io-names-store';

interface Source<V> {
  getSnapshot(): V;
  subscribe(listener: () => void): () => void;
}

export interface MainOutputClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  getState(): { readonly status: string; readonly connections: number; readonly capabilities: Capabilities | null };
  subscribe(listener: () => void): () => void;
}

export interface MainOutputOptions {
  readonly client: MainOutputClient;
  readonly status: Source<EngineStatus | null>;
  readonly names: Pick<IoNamesStore, 'getSnapshot' | 'subscribe' | 'outputsOf' | 'setMain'>;
}

// The pair the master plays on, where the mark goes; null without one.
export function mainPair(status: EngineStatus | null): number | null {
  return status?.device?.mainOutput?.first ?? null;
}

export function mainOutputAvailable(capabilities: Capabilities | null): boolean {
  const can = capabilitySelector(capabilities);
  return can.has('engine.set_main_output') && can.feature('mainOutput');
}

export class MainOutputKeeper {
  readonly #client: MainOutputClient;
  readonly #status: Source<EngineStatus | null>;
  readonly #names: MainOutputOptions['names'];
  // The open the kept pair was checked for: "<connection> <output id>".
  #sentFor: string | null = null;

  constructor(options: MainOutputOptions) {
    this.#client = options.client;
    this.#status = options.status;
    this.#names = options.names;
    const check = () => this.#check();
    this.#client.subscribe(check);
    this.#status.subscribe(check);
    this.#names.subscribe(check);
    check();
  }

  // Sends the pair and keeps it for the device that runs; false when refused.
  async choose(first: number): Promise<boolean> {
    try {
      await this.#client.request('engine.set_main_output', { first });
    } catch {
      return false;
    }
    this.#names.setMain(first);
    return true;
  }

  #check(): void {
    const state = this.#client.getState();
    const device = this.#status.getSnapshot()?.device ?? null;
    const view = this.#names.getSnapshot();
    if (state.status !== 'connected' || !device?.mainOutput || !view.loaded || view.outputId === null) return;
    const key = `${state.connections} ${view.outputId}`;
    if (this.#sentFor === key) return;
    this.#sentFor = key;
    if (!mainOutputAvailable(state.capabilities)) return;
    // A device with no kept pair keeps 1/2: the engine carries wanted across
    // engine.select_device, and another device's pair must not play here.
    const kept = this.#names.outputsOf(view.outputId)?.main ?? 0;
    if (kept === device.mainOutput.wanted) return;
    void this.#client.request('engine.set_main_output', { first: kept }).catch(() => undefined);
  }
}

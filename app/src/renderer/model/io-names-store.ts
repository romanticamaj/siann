// The names of this computer's inputs and outputs (m5c-ui-io-names; UI
// redesign 11.1, "Names, pairs and levels"; architecture spec, "Process
// model", the record's `io` object). Holds the entries the shell keeps per
// device, loaded once through the bridge, and what the running device says:
// the open input's id and channel count (engine.status device.input), the
// output's id (the device list's current entry, else engine.status's id,
// which may be `default`) and channel count, and the driver's channel names
// (engine.devices). A rename, a link and the main pair change the entry of
// the device that runs and are kept through the bridge (a plain browser tab
// keeps them for the page only). It takes no client: a name never reaches the
// engine or the document.

import type { T } from '../i18n/t';
import { currentDevice } from './device-groups';
import type { DeviceListView } from './device-list';
import type { EngineStatus } from './engine-status';
import { linkPair, renamePort, unlinkPair, withMain, type DriverNames, type IoEntry, type IoSide, type PortNaming, type Side } from './io-names';

export interface IoBridge {
  // The kept entries by device id (unchecked), or null when nothing is kept.
  load(): Promise<Readonly<Record<string, unknown>> | null>;
  keep(id: string, entry: IoEntry | null): Promise<unknown> | unknown;
}

interface Source<V> {
  getSnapshot(): V;
  subscribe(listener: () => void): () => void;
}

export interface IoNamesOptions {
  readonly status: Source<EngineStatus | null>;
  readonly list: Source<DeviceListView>;
  readonly bridge?: IoBridge | null;
}

export interface IoView {
  // The kept entries have been read (a plain tab: at once).
  readonly loaded: boolean;
  readonly inputId: string | null;
  readonly outputId: string | null;
  readonly inputCount: number | null;
  readonly outputCount: number | null;
  readonly inputNames: DriverNames;
  readonly outputNames: DriverNames;
  readonly inputs?: IoSide | undefined;
  readonly outputs?: IoSide | undefined;
}

const DEFAULT_OUTPUTS = 2;

const sideOf = (value: unknown): IoSide | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as { names?: unknown; pairs?: unknown; main?: unknown };
  const names: Record<string, string> = {};
  if (raw.names && typeof raw.names === 'object') for (const [k, v] of Object.entries(raw.names as Record<string, unknown>)) if (/^\d+$/.test(k) && typeof v === 'string' && v.trim()) names[k] = v.trim();
  const even = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n % 2 === 0;
  const pairs = Array.isArray(raw.pairs) && raw.pairs.every(even) ? (raw.pairs as number[]) : undefined;
  return { names, ...(pairs ? { pairs } : {}), ...(even(raw.main) ? { main: raw.main } : {}) };
};

const entryOf = (value: unknown): IoEntry => {
  if (value === null || typeof value !== 'object') return {};
  const raw = value as { inputs?: unknown; outputs?: unknown };
  const inputs = sideOf(raw.inputs);
  const outputs = sideOf(raw.outputs);
  return { ...(inputs ? { inputs } : {}), ...(outputs ? { outputs } : {}) };
};

const emptySide = (side: IoSide | undefined) => !side || (Object.keys(side.names).length === 0 && side.pairs === undefined && side.main === undefined);

export class IoNamesStore {
  readonly #status: Source<EngineStatus | null>;
  readonly #list: Source<DeviceListView>;
  readonly #bridge: IoBridge | null;
  readonly #listeners = new Set<() => void>();
  #entries: Record<string, IoEntry> = {};
  #loaded: boolean;
  #view: IoView;

  constructor(options: IoNamesOptions) {
    this.#status = options.status;
    this.#list = options.list;
    this.#bridge = options.bridge ?? null;
    this.#loaded = this.#bridge === null;
    this.#view = this.#make();
    this.#status.subscribe(() => this.#update());
    this.#list.subscribe(() => this.#update());
    if (this.#bridge) {
      void this.#bridge
        .load()
        .then((kept) => {
          for (const [id, value] of Object.entries(kept ?? {})) this.#entries[id] = entryOf(value);
        })
        .catch(() => undefined)
        .finally(() => {
          this.#loaded = true;
          this.#update();
        });
    }
  }

  getSnapshot = (): IoView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  // What a port's name is made of, for the open input.
  naming(): PortNaming {
    const view = this.#view;
    return { open: view.inputCount, driver: view.inputNames, side: view.inputs };
  }

  // The kept output side of a device (the main pair of main-output.ts).
  outputsOf(id: string): IoSide | undefined {
    return this.#entries[id]?.outputs;
  }

  rename(side: Side, channel: number, name: string): void {
    this.#change(side, (kept) => renamePort(kept, channel, name));
  }

  link(side: Side, first: number, t: T): void {
    this.#change(side, (kept, count) => linkPair(side, count, kept, first, t));
  }

  unlink(side: Side, first: number, t: T): void {
    this.#change(side, (kept, count) => unlinkPair(side, count, kept, first, t));
  }

  setMain(first: number): void {
    this.#change('outputs', (kept) => withMain(kept, first));
  }

  #change(side: Side, next: (kept: IoSide | undefined, count: number) => IoSide): void {
    const view = this.#view;
    const id = side === 'inputs' ? view.inputId : view.outputId;
    const count = side === 'inputs' ? view.inputCount : view.outputCount;
    if (id === null || count === null) return;
    const entry = this.#entries[id] ?? {};
    const changed = next(entry[side], count);
    const updated: IoEntry = { ...entry, [side]: changed };
    const kept: IoEntry = { ...(emptySide(updated.inputs) ? {} : { inputs: updated.inputs }), ...(emptySide(updated.outputs) ? {} : { outputs: updated.outputs }) };
    delete this.#entries[id];
    if (kept.inputs || kept.outputs) this.#entries[id] = kept;
    void Promise.resolve(this.#bridge?.keep(id, kept.inputs || kept.outputs ? kept : null)).catch(() => undefined);
    this.#update();
  }

  #make(): IoView {
    const status = this.#status.getSnapshot();
    const device = status?.device ?? null;
    const devices = this.#list.getSnapshot().devices ?? [];
    const running = currentDevice(devices);
    const inputId = device?.input?.id ?? null;
    const outputId = device ? (running?.id ?? device.id) : null;
    const inputEntry = inputId === null ? null : (devices.find((d) => d.id === inputId) ?? null);
    const outputCount = device ? (device.outputChannels ?? running?.outputChannels ?? DEFAULT_OUTPUTS) : null;
    return {
      loaded: this.#loaded,
      inputId,
      outputId,
      inputCount: device?.input ? device.input.channels : null,
      outputCount,
      inputNames: inputEntry?.inputChannelNames ?? null,
      outputNames: running?.outputChannelNames ?? null,
      inputs: inputId === null ? undefined : this.#entries[inputId]?.inputs,
      outputs: outputId === null ? undefined : this.#entries[outputId]?.outputs,
    };
  }

  #update(): void {
    const next = this.#make();
    if (JSON.stringify(next) === JSON.stringify(this.#view)) return;
    this.#view = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

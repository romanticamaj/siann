// The audio device at connect (m5c-ui-device-choice; architecture spec,
// "Frontend", "The device at connect"; UI redesign 11.1). Once per engine
// connection, with the kept choice of the shell's record (audio-device.json)
// and the engine's own engine.devices and engine.status:
//
// - a kept choice that is listed is selected, only when it is not what runs;
// - a kept device that is missing leaves the engine on its default (a missing
//   output) or the output without an input (a missing input), with a notice;
// - without a kept choice (the first start) an input of the default output's
//   kind is opened with it; on macOS only at the first record enable or
//   monitor (pending(), open()), so the system asks for the microphone then;
// - a refused input is dropped with one more selection, so the output runs; a
//   refused output goes back to the device that ran, with a notice.
//
// On macOS the waiting input asks the system for the microphone first
// (m5c-ui-status-first-run; the shell's audio.askMicrophone): a refusal opens
// nothing and raises the `microphone` notice; Windows and Linux never ask.
//
// Nothing is sent while the engine records. Only keep() writes the record:
// what this class selects by itself is never kept, so a missing device comes
// back once it is connected again.
//
// m5c-ui-setup-complete (architecture spec, "Frontend"): the record also
// remembers a rate and a buffer size per device (settingsOf, keepSettings).
// Every selection carries its device's remembered values (withSettings), and
// the kept choice is selected again when the running device runs at other
// values. A selection with values that is refused is sent once more without
// them: opened, the values were the cause and are dropped; refused too, the
// device is, and the refusal path above runs, the device that ran going back
// with its own values. An open at another value than asked drops that value.
// A media code or `disconnected` drops nothing. Only the kept choice's
// selection writes: SIANN's own (the first start, the fallback) carry the
// values and write nothing.

import { currentDevice, defaultInput, deviceName, parseDevices, type AudioDevice, type DeviceSelection } from './device-groups';
import { afterOpen, asksValues, bare, sameSettings, withSettings, withoutSent, type DeviceSettings, type DeviceSettingsMap } from './device-settings';
import { MEDIA_CODES } from './device-segment';
import { parseEngineStatus } from './engine-status';
import type { SessionClient } from './session-client';

const METHODS = ['engine.devices', 'engine.select_device', 'engine.status'];

export interface DeviceNotice {
  // Not listed; refused by the engine; opened without a channel (an input);
  // macOS refused the microphone (an input).
  readonly reason: 'missing' | 'refused' | 'silent' | 'microphone';
  readonly role: 'output' | 'input';
  // Names, never ids.
  readonly device: string;
  // The output that runs, or null when none does.
  readonly used: string | null;
  // The refusal, and what Retry selects: the devices alone, since Studio
  // Setup's Retry reads the remembered values again.
  readonly code?: string;
  readonly message?: string;
  readonly retry?: DeviceSelection;
}

// What the store reads: the kept choice (output null: none) and the values remembered per device.
export interface StoredAudio {
  readonly output: string | null;
  readonly input: string | null;
  readonly settings?: DeviceSettingsMap;
}

export interface DeviceChoiceStore {
  load(): Promise<StoredAudio | null>;
  save(choice: DeviceSelection): void;
  // A device's remembered values, or null to forget them (m5c-ui-setup-complete).
  saveSettings?(id: string, values: DeviceSettings | null): void;
}

export interface DeviceChoiceOptions {
  readonly client: Pick<SessionClient, 'request' | 'getState' | 'subscribe'>;
  readonly store: DeviceChoiceStore;
  readonly platform: 'mac' | 'other';
  readonly onNotice: (notice: DeviceNotice) => void;
  // A connection's check begins: a notice of an earlier one no longer holds.
  readonly onCheck: () => void;
  // True while a selection of this class is under way.
  readonly onOpening: (opening: boolean) => void;
  // Reads engine.status again for the window, after a selection.
  readonly refresh: () => Promise<void>;
  // macOS: asks for the microphone; resolves to whether it is allowed.
  readonly microphone?: () => Promise<boolean>;
}

export interface Refusal {
  readonly code: string;
  readonly message: string;
}

export function refusalOf(error: unknown): Refusal {
  const code = (error as { code?: unknown } | null)?.code;
  return { code: typeof code === 'string' ? code : 'internal_error', message: error instanceof Error ? error.message : String(error) };
}

type Requester = { request(method: string, params: Record<string, unknown>): Promise<unknown> };

export interface Opened {
  // An input opened.
  readonly input: boolean;
  // What the device opened at, as the result says; null when it does not.
  readonly sampleRate: number | null;
  readonly bufferFrames: number | null;
}

// One engine.select_device, with the rate and buffer size it asks.
export async function selectDevice(client: Requester, choice: DeviceSelection): Promise<Opened> {
  const result = await client.request('engine.select_device', {
    id: choice.output,
    ...(choice.input !== null ? { inputId: choice.input } : {}),
    ...(choice.sampleRate !== undefined ? { sampleRate: choice.sampleRate } : {}),
    ...(choice.bufferFrames !== undefined ? { bufferFrames: choice.bufferFrames } : {}),
  });
  const device = parseEngineStatus({ device: result })?.device ?? null;
  return { input: (device?.input ?? null) !== null, sampleRate: device?.sampleRate ?? null, bufferFrames: device?.bufferFrames ?? null };
}

// A refusal the values cannot have caused: the session's media, or the engine gone.
export const valuesInnocent = (code: string) => code === 'disconnected' || MEDIA_CODES.has(code);

interface Plan {
  readonly target: DeviceSelection;
  // What ran before, or null.
  readonly before: DeviceSelection | null;
  readonly devices: readonly AudioDevice[];
  // The kept choice's selection, which writes what it learns of the values.
  readonly kept?: boolean;
}

export class DeviceChoice {
  readonly #options: DeviceChoiceOptions;
  readonly #listeners = new Set<() => void>();
  #connection: number | null = null;
  #work: Promise<void> = Promise.resolve();
  #deferred: Plan | null = null;
  #opening: Promise<void> | null = null;
  // Whether the record held a choice at the last connection; null before.
  #kept: boolean | null = null;
  // The values remembered per device, as the store read them and as kept since.
  #settings: Record<string, DeviceSettings> | null = null;

  constructor(options: DeviceChoiceOptions) {
    this.#options = options;
  }

  start(): void {
    this.#options.client.subscribe(() => this.#check());
    this.#check();
  }

  // Resolves when the work of the connections so far is done.
  settled(): Promise<void> {
    return this.#work;
  }

  // An input waits for the first record enable or monitor (macOS).
  pending(): boolean {
    return this.#deferred !== null;
  }

  // The selection that waits (macOS), or null.
  waiting(): DeviceSelection | null {
    return this.#deferred?.target ?? null;
  }

  // Whether a choice of the user is kept; null until the record was read.
  kept(): boolean | null {
    return this.#kept;
  }

  // Opens the waiting input, once; resolves when the window knows the result.
  open(): Promise<void> {
    if (this.#opening) return this.#opening;
    const plan = this.#deferred;
    if (!plan) return Promise.resolve();
    this.#opening = this.#openWaiting(plan).finally(() => {
      this.#opening = null;
      this.#defer(null);
    });
    return this.#opening;
  }

  // The user's choice, after the engine opened it.
  keep(choice: DeviceSelection): void {
    this.#options.store.save(bare(choice));
    this.#kept = true;
    this.#defer(null);
  }

  // A device's remembered rate and buffer size ({} when none).
  settingsOf(id: string): DeviceSettings {
    return this.#settings?.[id] ?? {};
  }

  // Remembers a device's values, or forgets them (null); written through the store.
  keepSettings(id: string, values: DeviceSettings | null): void {
    const settings = (this.#settings ??= {});
    if (sameSettings(settings[id], values)) return;
    if (values === null) delete settings[id];
    else settings[id] = values;
    this.#options.store.saveSettings?.(id, values);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #check(): void {
    const state = this.#options.client.getState();
    const methods = state.capabilities?.methods;
    if (state.status !== 'connected' || state.connections === this.#connection) return;
    if (!Array.isArray(methods) || !METHODS.every((method) => methods.includes(method))) return;
    const connection = state.connections;
    this.#connection = connection;
    this.#defer(null);
    this.#work = this.#work.then(() => this.#run(connection)).catch(() => undefined);
  }

  async #run(connection: number): Promise<void> {
    const { client, store, onNotice, onCheck } = this.#options;
    onCheck();
    const stored = await store.load();
    const kept: DeviceSelection | null = stored && stored.output !== null ? { output: stored.output, input: stored.input } : null;
    // Read once: after that this class keeps them as it writes them.
    if (this.#settings === null) this.#settings = { ...stored?.settings };
    if (this.#kept !== true) this.#kept = kept !== null;
    const [list, answer] = await Promise.all([client.request('engine.devices', {}), client.request('engine.status', {})]);
    const state = client.getState();
    if (state.status !== 'connected' || state.connections !== connection) return;
    if ((answer as { recording?: unknown } | null)?.recording === true) return;
    const devices = parseDevices(list);
    const current = currentDevice(devices);
    const device = parseEngineStatus(answer)?.device ?? null;
    const input = device?.input?.id ?? null;
    const before = device && current ? { output: current.id, input } : null;
    if (!kept) return this.#firstStart(devices, before);
    if (!devices.some((d) => d.id === kept.output && d.outputChannels !== 0)) {
      await this.#firstStart(devices, before);
      onNotice({ reason: 'missing', role: 'output', device: deviceName(kept.output, devices), used: before ? deviceName(before.output, devices) : null });
      return;
    }
    const gone = kept.input !== null && !devices.some((d) => d.id === kept.input && d.inputChannels !== 0);
    const target = withSettings(gone ? { output: kept.output, input: null } : kept, this.#settings ?? {}, devices);
    // The engine retries the device it was given by itself, so a current entry that has not opened yet counts as well.
    const other = (asked: number | undefined, runs: number | undefined) => asked !== undefined && asked !== runs;
    const values = other(target.sampleRate, device?.sampleRate) || other(target.bufferFrames, device?.bufferFrames);
    if (current?.id !== target.output || input !== target.input || values) await this.#select({ target, before: before && withSettings(before, this.#settings ?? {}, devices), devices, kept: true });
    if (gone) onNotice({ reason: 'missing', role: 'input', device: deviceName(kept.input!, devices), used: deviceName(kept.output, devices) });
  }

  async #firstStart(devices: readonly AudioDevice[], before: DeviceSelection | null): Promise<void> {
    if (!before || before.input !== null) return;
    const input = defaultInput(devices, before.output);
    if (input === null) return;
    const plan: Plan = { target: withSettings({ output: before.output, input }, this.#settings ?? {}, devices), before: withSettings(before, this.#settings ?? {}, devices), devices };
    if (this.#options.platform === 'mac') this.#defer(plan);
    else await this.#select(plan);
  }

  // macOS asks for the microphone before the waiting input opens.
  async #openWaiting(plan: Plan): Promise<void> {
    const ask = this.#options.microphone;
    if (this.#options.platform === 'mac' && ask && plan.target.input !== null) {
      const allowed = await ask().catch(() => false);
      if (!allowed) {
        const name = (id: string) => deviceName(id, plan.devices);
        this.#options.onNotice({ reason: 'microphone', role: 'input', device: name(plan.target.input!), used: name(plan.target.output) });
        return;
      }
    }
    await this.#select(plan);
  }

  // Selects the plan's target, and what must run instead when it is refused.
  async #select(plan: Plan): Promise<void> {
    const { onNotice, onOpening, refresh } = this.#options;
    onOpening(true);
    let notice: DeviceNotice | null = null;
    try {
      notice = await this.#attempt(plan);
      await refresh();
    } finally {
      onOpening(false);
    }
    if (notice) onNotice(notice);
  }

  async #attempt({ target, before, devices, kept }: Plan): Promise<DeviceNotice | null> {
    const name = (id: string) => deviceName(id, devices);
    const open = async (choice: DeviceSelection): Promise<Opened & { refusal: Refusal | null }> => {
      try {
        return { ...(await selectDevice(this.#options.client, choice)), refusal: null };
      } catch (error) {
        return { input: false, sampleRate: null, bufferFrames: null, refusal: refusalOf(error) };
      }
    };
    const silent = (opened: Opened) => (target.input !== null && !opened.input ? ({ reason: 'silent', role: 'input', device: name(target.input), used: name(target.output) } as const) : null);
    const first = await open(target);
    if (!first.refusal) {
      // A driver that opened at another value than asked: that value is dropped.
      if (kept && asksValues(target)) this.keepSettings(target.output, afterOpen(target, first, this.settingsOf(target.output)));
      return silent(first);
    }
    let refusal: Refusal = first.refusal;
    // The engine went away: the next connection starts over.
    if (refusal.code === 'disconnected') return null;
    // The values may be what the device refuses: once more without them.
    if (asksValues(target) && !valuesInnocent(refusal.code)) {
      const plain = await open(bare(target));
      if (!plain.refusal) {
        if (kept) this.keepSettings(target.output, withoutSent(target, this.settingsOf(target.output)));
        return silent(plain);
      }
      refusal = plain.refusal;
      if (refusal.code === 'disconnected') return null;
    }
    if (target.input !== null) {
      const second = await open({ ...target, input: null });
      if (!second.refusal) return { reason: 'refused', role: 'input', device: name(target.input), used: name(target.output), ...refusal, retry: bare(target) };
      refusal = second.refusal;
      if (refusal.code === 'disconnected') return null;
    }
    const back = before && before.output !== target.output ? await open(before) : null;
    const used = back && !back.refusal ? name(before!.output) : null;
    return { reason: 'refused', role: 'output', device: name(target.output), used, ...refusal, retry: bare(target) };
  }

  #defer(plan: Plan | null): void {
    if (plan === this.#deferred) return;
    this.#deferred = plan;
    for (const listener of [...this.#listeners]) listener();
  }
}

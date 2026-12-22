// Studio Setup's model (m5c-ui-device-choice; UI redesign 11.1, 11.2;
// docs/schemas/protocol-engine-v0.md, engine.devices, engine.select_device,
// engine.status). A choice is one engine.select_device {id, inputId?}, sent at
// once; until it is answered, and while the window selects a device by itself
// (model/device-choice.ts, hold()), the controls are locked and another choice
// is ignored. Choosing while the engine records asks first, since opening a
// device ends the recording.
//
// A refusal goes back to the device that ran: the engine.devices entry marked
// current (engine.status may name it `default`, which engine.select_device
// answers not_found) with the input engine.status names, both read before the
// choice; nothing is sent back when no device ran. The banner then names both
// devices, gives the reason in words, and keeps the engine's code and message
// for Details. A choice the engine opened is kept (DeviceChoice.keep); an
// input that opened no channel is kept as none, and said.
//
// The states of engine.status (m5c-ui-status-first-run; UI redesign 11.1;
// the mockup's setup-lost, setup-busy, setup-none and setup-mac): a device
// lost (warn: Retry now, or Use the default output), one that cannot open
// (err: Retry, or Use another, the code and message behind Details), no
// device (the empty state with its checks and Rescan) and a media code are
// derived from engine.status and the device list (setupBanner), so a device
// that comes back clears them. A refusal of a choice outranks them until
// engine.status changes. Retry and Use another are choices: they go through
// choose. The lists follow the device list store (model/device-list.ts), so
// engine.devices_changed redraws them without reopening the window. On macOS
// a choice with an input asks for the microphone first; a refusal opens the
// output alone and says so with a button to System Settings; the record
// keeps the chosen input, which opens at the start after access is granted.

import type { MessageKey } from '../i18n/en';
import { errorKey } from '../i18n/errors';
import type { T } from '../i18n/t';
import type { CapabilitySelector } from './capabilities';
import { refusalOf, selectDevice, type DeviceNotice } from './device-choice';
import { currentDevice, defaultInput, deviceKinds, deviceName, firstOfKind, kindOf, parseDevices, type AudioDevice, type DeviceSelection } from './device-groups';
import type { DeviceListStore } from './device-list';
import { MEDIA_CODES, NONE_CODES } from './device-segment';
import type { EngineStatus, EngineStatusSource } from './engine-status';

// Studio Setup exists only where the engine lists both methods (UI redesign 3.0).
export function studioSetupAvailable(can: CapabilitySelector): boolean {
  return can.has('engine.devices') && can.has('engine.select_device');
}

// Above this round trip a played note is heard late (UX review, module 1).
const SLOW_MS = 15;

export interface SetupFields {
  readonly rate: string;
  // Against the project's rate: the same, or converted; '' while it is not known.
  readonly rateNote: string;
  readonly buffer: string;
  readonly roundTrip: string;
  readonly parts: string;
  readonly slow: boolean;
}

const khz = (rate: number) => String(Math.round(rate) / 1000);

// The running device's figures, or null when no device runs.
export function setupFields(status: EngineStatus | null, sessionRate: number | null, t: T): SetupFields | null {
  const device = status?.device ?? null;
  if (!device) return null;
  const ms = (frames: number) => (frames * 1000) / device.sampleRate;
  const roundTrip = ms(device.inputLatencyFrames + device.outputLatencyFrames);
  return {
    rate: t('status.sampleRate', { khz: khz(device.sampleRate) }),
    rateNote: sessionRate === null ? '' : sessionRate === device.sampleRate ? t('setup.rateSame') : t('setup.rateDiffers', { khz: khz(sessionRate) }),
    buffer: String(device.bufferFrames),
    roundTrip: t('status.latencyValue', { ms: roundTrip.toFixed(1) }),
    parts: t('setup.latencyParts', { input: ms(device.inputLatencyFrames).toFixed(1), output: ms(device.outputLatencyFrames).toFixed(1) }),
    slow: roundTrip > SLOW_MS,
  };
}

export type SetupBanner =
  | {
      readonly kind: 'refused';
      readonly device: string;
      // The device that runs again, or null.
      readonly returned: string | null;
      readonly code: string;
      readonly message: string;
      readonly retry: DeviceSelection;
      // engine.status when it was refused (statusKey): it stands until that changes.
      readonly statusKey: string;
    }
  | { readonly kind: 'notice'; readonly notice: DeviceNotice };

// What another device is: its name and the choice that opens it.
export interface Fallback {
  readonly device: string;
  readonly choice: DeviceSelection;
}

// What engine.status says by itself (setupBanner).
export type StatusBanner =
  | { readonly kind: 'lost'; readonly device: string | null; readonly retry: DeviceSelection | null; readonly fallback: Fallback | null }
  | { readonly kind: 'failed'; readonly device: string | null; readonly code: string; readonly message: string; readonly retry: DeviceSelection | null; readonly fallback: Fallback | null }
  | { readonly kind: 'media'; readonly code: string; readonly message: string };

export type ShownBanner = SetupBanner | StatusBanner;

export interface StudioSetupView {
  readonly devices: readonly AudioDevice[];
  // The choice being opened, or null.
  readonly opening: DeviceSelection | null;
  // The window selects a device by itself (the start).
  readonly held: boolean;
  readonly banner: SetupBanner | null;
  // The choice that waits for the answer while recording, or null.
  readonly confirm: DeviceSelection | null;
  // engine.devices was read.
  readonly loaded: boolean;
  // The last selection that ran, for Retry after a loss.
  readonly lastRun: DeviceSelection | null;
  // A Rescan reads the list.
  readonly scanning: boolean;
}

export type SetupPhase = 'opening' | 'running' | 'lost' | 'failed' | 'none';

export function setupPhase(view: StudioSetupView, status: EngineStatus | null): SetupPhase {
  if (view.held || view.opening) return 'opening';
  if (view.loaded && view.devices.length === 0) return 'none';
  if (status?.device) return 'running';
  const code = status?.deviceError?.code ?? null;
  if (code === 'device_lost') return 'lost';
  if (!view.loaded && code !== null && NONE_CODES.has(code)) return 'none';
  return view.devices.length > 0 ? 'failed' : 'none';
}

// engine.status as the refused banner remembers it: the running device and the error.
export function statusKey(status: EngineStatus | null): string {
  return `${status?.device?.id ?? ''}|${status?.deviceError?.code ?? ''}`;
}

// The default output of another kind than a joint one first (the computer's
// own), with its default input: never `failed`, nor the same device in
// another mode (an entry of its name), which is gone or held as well.
export function fallbackOf(devices: readonly AudioDevice[], failed: string | null): Fallback | null {
  const kinds = deviceKinds(devices);
  const gone = failed === null ? null : deviceName(failed, devices);
  const other = (d: AudioDevice) => d.id !== failed && d.name !== gone;
  for (const kind of [...kinds.filter((k) => !k.joint), ...kinds.filter((k) => k.joint)]) {
    const marked = kind.outputs.find((d) => d.isDefault);
    const output = marked ? (other(marked) ? marked : null) : (kind.outputs.find(other) ?? null);
    if (!output) continue;
    return { device: output.name, choice: { output: output.id, input: kind.joint ? output.id : defaultInput(devices, output.id) } };
  }
  return null;
}

// The banner shown: a refusal or a notice of the window's own while it
// holds, else what engine.status says by itself, else none.
export function setupBanner(view: StudioSetupView, status: EngineStatus | null): ShownBanner | null {
  const own = view.banner;
  if (own?.kind === 'notice') return own;
  if (own?.kind === 'refused' && own.statusKey === statusKey(status)) return own;
  if (view.held || view.opening || !status || status.device) return null;
  const error = status.deviceError;
  if (!error || NONE_CODES.has(error.code) || (view.loaded && view.devices.length === 0)) return null;
  if (MEDIA_CODES.has(error.code)) return { kind: 'media', code: error.code, message: error.message };
  const retry = view.lastRun ?? (currentDevice(view.devices) ? { output: currentDevice(view.devices)!.id, input: null } : null);
  const device = retry ? deviceName(retry.output, view.devices) : null;
  const fallback = fallbackOf(view.devices, retry?.output ?? null);
  if (error.code === 'device_lost') return { kind: 'lost', device, retry, fallback };
  return { kind: 'failed', device, code: error.code, message: error.message, retry, fallback };
}

// What the lists show: the choice being opened, else what runs (no output when nothing does).
export function shownSelection(view: StudioSetupView, status: EngineStatus | null): { readonly output: string | null; readonly input: string | null } {
  if (view.opening) return view.opening;
  if (!status?.device) return { output: null, input: null };
  return { output: currentDevice(view.devices)?.id ?? null, input: status.device.input?.id ?? null };
}

// The reason of a refusal in words, as a sentence.
export function reasonLine(code: string, t: T): string {
  if (code === 'device_open_failed') return t('setup.reason.inUse');
  const key = errorKey(code);
  return key ? t('setup.reason.sentence', { reason: t(key) }) : t('setup.reason.unknown');
}

const NOTICE_TITLES: Readonly<Record<Exclude<DeviceNotice['reason'], 'microphone'>, MessageKey>> = {
  missing: 'setup.notice.missing',
  refused: 'setup.notice.refused',
  silent: 'setup.notice.silent',
};

// A start-up notice: what is wrong with which device, and what runs instead.
export function noticeParts(notice: DeviceNotice, t: T): { readonly title: string; readonly detail: string } {
  if (notice.reason === 'microphone') return { title: t('setup.mic.title'), detail: t('setup.mic.text') };
  const title = t(NOTICE_TITLES[notice.reason], { device: notice.device });
  if (notice.used === null) return { title, detail: t('setup.notice.nothing') };
  return { title, detail: t(notice.role === 'output' ? 'setup.notice.using' : 'setup.notice.noInput', { device: notice.used }) };
}

export function noticeLine(notice: DeviceNotice, t: T): string {
  return t('setup.notice.line', noticeParts(notice, t));
}

export interface StudioSetupOptions {
  readonly client: { request(method: string, params: Record<string, unknown>): Promise<unknown> };
  // refresh reads engine.status again (EngineStatusStore), so the state is the engine's once a choice is answered.
  readonly status: EngineStatusSource & { refresh?(): Promise<void> };
  readonly recording: () => boolean;
  // A choice of the user that the engine opened (DeviceChoice.keep).
  readonly keep?: (choice: DeviceSelection) => void;
  // The device list the window shares with the status bar; without one the controller reads engine.devices itself.
  readonly list?: Pick<DeviceListStore, 'getSnapshot' | 'subscribe' | 'refresh'>;
  // macOS: asks for the microphone before an input opens; resolves to whether it is allowed.
  readonly microphone?: () => Promise<boolean>;
}

// The start view's Use it (UI redesign 11.1): Studio Setup opens, then the one
// choice goes through it, so its opening, a refusal (an ASIO driver is
// exclusive, and busy is the commonest case) and the return are seen there,
// not set in a closed window.
export function chooseInSetup(open: () => void, controller: Pick<StudioSetupController, 'choose'>): (choice: DeviceSelection) => Promise<boolean> {
  return (choice) => {
    open();
    return controller.choose(choice);
  };
}

export class StudioSetupController {
  readonly #options: StudioSetupOptions;
  readonly #listeners = new Set<() => void>();
  readonly #offs: Array<() => void> = [];
  #view: StudioSetupView = Object.freeze({ devices: [], opening: null, held: false, banner: null, confirm: null, loaded: false, lastRun: null, scanning: false });

  constructor(options: StudioSetupOptions) {
    this.#options = options;
    const { list, status } = options;
    if (list) {
      this.#offs.push(list.subscribe(() => this.#fromList()));
      this.#fromList();
    }
    this.#offs.push(status.subscribe(() => this.#onStatus()));
  }

  destroy(): void {
    for (const off of this.#offs.splice(0)) off();
  }

  getSnapshot = (): StudioSetupView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  async load(): Promise<void> {
    const devices = await this.#devices();
    if (devices) this.#set({ devices, loaded: true, lastRun: this.#ran(devices) ?? this.#view.lastRun });
  }

  // Reads the list again (Rescan) and engine.status with it.
  async rescan(): Promise<void> {
    this.#set({ scanning: true });
    try {
      await this.load();
      await this.#options.status.refresh?.();
    } finally {
      this.#set({ scanning: false });
    }
  }

  // Use the default output instead of the device that is lost or cannot open.
  useFallback(): Promise<boolean> {
    const banner = setupBanner(this.#view, this.#options.status.getSnapshot());
    const fallback = banner && (banner.kind === 'lost' || banner.kind === 'failed') ? banner.fallback : null;
    return fallback ? this.choose(fallback.choice) : Promise.resolve(false);
  }

  // The window is selecting a device by itself.
  hold(held: boolean): void {
    this.#set({ held });
    if (!held) void this.load();
  }

  notice(notice: DeviceNotice): void {
    this.#set({ banner: { kind: 'notice', notice } });
  }

  // A new engine connection says again what is wrong, if anything still is.
  clearNotice(): void {
    if (this.#view.banner?.kind === 'notice') this.#set({ banner: null });
  }

  async choose(choice: DeviceSelection): Promise<boolean> {
    if (this.#view.opening || this.#view.held) return false;
    if (this.#options.recording()) {
      this.#set({ confirm: choice });
      return false;
    }
    return this.#open(choice);
  }

  chooseKind(type: string): Promise<boolean> {
    const kinds = deviceKinds(this.#view.devices);
    const kind = kinds.find((k) => k.type === type);
    if (!kind || kindOf(kinds, this.#shown().output) === kind) return Promise.resolve(false);
    return this.choose(firstOfKind(kind));
  }

  // Another output with the input that is open; a joint device is both.
  chooseOutput(id: string): Promise<boolean> {
    const kind = kindOf(deviceKinds(this.#view.devices), id);
    const { input } = this.#shown();
    return this.choose({ output: id, input: kind?.joint ? id : (kind?.inputs.find((d) => d.id === input)?.id ?? null) });
  }

  // Another input, or none, on the output that runs; with none running, the
  // one the engine tries (its current entry), else the default.
  chooseInput(id: string | null): Promise<boolean> {
    const { devices } = this.#view;
    const output = this.#shown().output ?? currentDevice(devices)?.id ?? devices.find((d) => d.isDefault)?.id ?? null;
    return output === null ? Promise.resolve(false) : this.choose({ output, input: id });
  }

  cancel(): void {
    this.#set({ confirm: null });
  }

  confirm(): Promise<boolean> {
    const choice = this.#view.confirm;
    this.#set({ confirm: null });
    return choice && !this.#view.opening && !this.#view.held ? this.#open(choice) : Promise.resolve(false);
  }

  retry(): Promise<boolean> {
    const banner = setupBanner(this.#view, this.#options.status.getSnapshot());
    const choice = !banner || banner.kind === 'media' ? null : banner.kind === 'notice' ? banner.notice.retry : banner.retry;
    return choice ? this.choose(choice) : Promise.resolve(false);
  }

  #shown() {
    return shownSelection(this.#view, this.#options.status.getSnapshot());
  }

  async #open(wanted: DeviceSelection): Promise<boolean> {
    const { client, status, keep, microphone } = this.#options;
    const name = (id: string) => deviceName(id, this.#view.devices);
    const ran = this.#shown();
    this.#set({ opening: wanted });
    let banner: SetupBanner | null = null;
    let ok = true;
    let choice = wanted;
    // macOS asks for the microphone first; refused, the output opens alone
    // this time, and the record keeps the input the user chose, so it opens at
    // the start after access is granted (UI redesign 11.1).
    if (microphone && wanted.input !== null && !(await microphone().catch(() => false))) {
      choice = { output: wanted.output, input: null };
      banner = { kind: 'notice', notice: { reason: 'microphone', role: 'input', device: name(wanted.input), used: name(wanted.output) } };
    }
    try {
      const opened = await selectDevice(client, choice);
      const silent = choice.input !== null && !opened.input;
      if (silent) banner = { kind: 'notice', notice: { reason: 'silent', role: 'input', device: name(choice.input!), used: name(choice.output) } };
      keep?.(silent ? { output: choice.output, input: null } : wanted);
    } catch (error) {
      ok = false;
      let returned: string | null = null;
      if (ran.output !== null) {
        const back = await selectDevice(client, { output: ran.output, input: ran.input }).catch(() => null);
        if (back) returned = name(ran.output);
      }
      // The same output with another input: the input is what was refused.
      const refused = choice.output === ran.output && choice.input !== null && choice.input !== ran.input ? choice.input : choice.output;
      banner = { kind: 'refused', device: name(refused), returned, ...refusalOf(error), retry: choice, statusKey: '' };
    }
    await status.refresh?.();
    const devices = await this.#devices();
    if (banner?.kind === 'refused') banner = { ...banner, statusKey: statusKey(status.getSnapshot()) };
    const shown = devices ?? this.#view.devices;
    this.#set({ opening: null, banner, ...(devices ? { devices, loaded: true } : {}), lastRun: this.#ran(shown) ?? this.#view.lastRun });
    return ok;
  }

  async #devices(): Promise<readonly AudioDevice[] | null> {
    const { list, client } = this.#options;
    if (list) return list.refresh();
    try {
      return parseDevices(await client.request('engine.devices', {}));
    } catch {
      // The engine went away: the window says so itself (the connection).
      return null;
    }
  }

  // The selection that runs now, by the list's current entry, or null.
  #ran(devices: readonly AudioDevice[]): DeviceSelection | null {
    const device = this.#options.status.getSnapshot()?.device ?? null;
    if (!device) return null;
    return { output: currentDevice(devices)?.id ?? device.id, input: device.input?.id ?? null };
  }

  #fromList(): void {
    const devices = this.#options.list!.getSnapshot().devices;
    if (devices) this.#set({ devices, loaded: true, lastRun: this.#ran(devices) ?? this.#view.lastRun });
  }

  // engine.status changed: a refusal it no longer describes gives way, and a running device is remembered.
  #onStatus(): void {
    const status = this.#options.status.getSnapshot();
    const { banner, opening } = this.#view;
    const patch: { -readonly [K in keyof StudioSetupView]?: StudioSetupView[K] } = {};
    if (!opening && banner?.kind === 'refused' && banner.statusKey !== statusKey(status)) patch.banner = null;
    const ran = this.#ran(this.#view.devices);
    if (ran && (ran.output !== this.#view.lastRun?.output || ran.input !== this.#view.lastRun?.input)) patch.lastRun = ran;
    if (Object.keys(patch).length > 0) this.#set(patch);
  }

  #set(patch: Partial<StudioSetupView>): void {
    this.#view = Object.freeze({ ...this.#view, ...patch });
    for (const listener of [...this.#listeners]) listener();
  }
}

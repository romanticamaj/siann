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
//
// The second phase (m5c-ui-setup-complete; UI redesign 11.1, its list;
// architecture spec, "Frontend"): a rate or a buffer size is a choice too, one
// engine.select_device with the device, its input and both values (a value
// the device fixes is never sent), and once it opens the values are
// remembered for the device (options.settings) with the choice. Every other
// choice carries its device's remembered values. A rate or a size the user
// chose for the running device that is refused sends nothing more: the host
// has already gone back to what ran, its rate and size included (Protocol v0
// item 44), and a bare selection of it would reset them to the defaults; the
// remembered values stay, and the banner names the value refused and says the
// device runs as before (or, when the host could not reopen it, nothing). A
// device choice refused with its remembered values is sent once more without
// them: opened, the values are dropped and the device runs; refused too, the
// values stay and the device that ran goes back with its own. A media code
// drops nothing. Retry of such a refusal, or of a start-up notice, is the
// device choice again (the banner keeps it without values), so the
// remembered values go as remembered and the same rule holds; Retry of a
// refused value the user chose asks that value again as the user's. The Control Panel sends
// engine.open_control_panel; when the same device then runs at another rate
// or size (the host reopened it at the driver's values and said the devices
// changed), those become its remembered values.

import type { MessageKey } from '../i18n/en';
import { errorKey } from '../i18n/errors';
import type { T } from '../i18n/t';
import type { CapabilitySelector } from './capabilities';
import { refusalOf, selectDevice, valuesInnocent, type DeviceNotice, type Opened } from './device-choice';
import { currentDevice, defaultInput, deviceKinds, deviceName, firstOfKind, kindOf, parseDevices, type AudioDevice, type DeviceSelection } from './device-groups';
import { afterOpen, asksValues, bare, bufferFixed, rateFixed, sentValues, withSettings, withoutSent, type DeviceSettings } from './device-settings';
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

export const khz = (rate: number) => String(Math.round(rate) / 1000);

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
      // The rate or the size the user chose that the device refused, or absent.
      readonly value?: DeviceSettings;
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
  // The rate and buffer size remembered per device (DeviceChoice.settingsOf, keepSettings).
  readonly settings?: { of(id: string): DeviceSettings; keep(id: string, values: DeviceSettings | null): void };
}

// The arrow keys of a radio group: the next value, around the ends; null for another key.
const STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
export function stepValue(values: readonly number[], value: number, key: string): number | null {
  const step = STEPS[key];
  if (step === undefined || values.length === 0) return null;
  const at = values.indexOf(value);
  return values[((at < 0 ? 0 : at) + step + values.length) % values.length]!;
}

// The button on the device line (UI redesign 11.1): the driver's control
// panel, when the running device has one and the engine can show it; on macOS
// Audio MIDI Setup, which the shell opens (a plain browser tab has none).
export function panelAction(input: {
  readonly platform: 'win' | 'mac' | 'other';
  readonly device: AudioDevice | null;
  readonly can: CapabilitySelector;
  readonly controller: Pick<StudioSetupController, 'openControlPanel'>;
  readonly onAudioMidiSetup?: () => void;
}): { readonly label: MessageKey; readonly run: () => void } | null {
  if (input.platform === 'mac') return input.onAudioMidiSetup ? { label: 'setup.audioMidiSetup', run: input.onAudioMidiSetup } : null;
  if (input.device?.hasControlPanel === true && input.can.has('engine.open_control_panel') && input.can.feature('deviceControlPanel')) {
    return { label: 'setup.controlPanel', run: () => void input.controller.openControlPanel() };
  }
  return null;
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
  // The values the waiting choice asks of its own (a rate or a size chosen), or null.
  #confirmExplicit: DeviceSettings | null = null;
  // The device whose control panel was opened, with what it ran at then.
  #panel: { readonly output: string; readonly sampleRate: number; readonly bufferFrames: number } | null = null;
  #pending: Promise<void> = Promise.resolve();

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

  // A choice of devices carries the output's remembered values; one that asks values of its own sends those.
  async choose(choice: DeviceSelection): Promise<boolean> {
    const explicit = asksValues(choice) ? sentValues(choice) : null;
    const settings = this.#options.settings;
    const sent = explicit || !settings ? choice : withSettings(choice, { [choice.output]: settings.of(choice.output) }, this.#view.devices);
    return this.#choose(sent, explicit);
  }

  // `explicit`: the values the user chose (a rate or a size), or null.
  async #choose(choice: DeviceSelection, explicit: DeviceSettings | null): Promise<boolean> {
    if (this.#view.opening || this.#view.held) return false;
    if (this.#options.recording()) {
      this.#confirmExplicit = explicit;
      this.#set({ confirm: choice });
      return false;
    }
    return this.#open(choice, explicit);
  }

  // Another rate, or another buffer size, of the device that runs, with its
  // input; the other value as it runs. Nothing when it is fixed or already so.
  chooseRate(rate: number): Promise<boolean> {
    return this.#chooseValues({ sampleRate: rate });
  }

  chooseBuffer(size: number): Promise<boolean> {
    return this.#chooseValues({ bufferFrames: size });
  }

  #chooseValues(patch: { readonly sampleRate?: number; readonly bufferFrames?: number }): Promise<boolean> {
    const device = this.#options.status.getSnapshot()?.device ?? null;
    const shown = this.#shown();
    const entry = this.#view.devices.find((d) => d.id === shown.output) ?? null;
    if (!device || shown.output === null || !entry || this.#view.opening || this.#view.held) return Promise.resolve(false);
    const rateFree = !rateFixed(entry);
    const bufferFree = !bufferFixed(entry);
    if ((patch.sampleRate !== undefined && !rateFree) || (patch.bufferFrames !== undefined && !bufferFree)) return Promise.resolve(false);
    const sampleRate = patch.sampleRate ?? device.sampleRate;
    const bufferFrames = patch.bufferFrames ?? device.bufferFrames;
    if (sampleRate === device.sampleRate && bufferFrames === device.bufferFrames) return Promise.resolve(false);
    return this.#choose({ output: shown.output, input: shown.input, ...(rateFree ? { sampleRate } : {}), ...(bufferFree ? { bufferFrames } : {}) }, patch);
  }

  // The running device's own control panel; its changes are remembered once the engine reopens it.
  openControlPanel(): Promise<void> {
    const device = this.#options.status.getSnapshot()?.device ?? null;
    const output = this.#shown().output;
    if (!device || output === null) return Promise.resolve();
    this.#panel = { output, sampleRate: device.sampleRate, bufferFrames: device.bufferFrames };
    this.#pending = this.#options.client.request('engine.open_control_panel', {}).then(
      () => undefined,
      () => {
        this.#panel = null;
      },
    );
    return this.#pending;
  }

  // Resolves when the control panel's request is answered.
  settled(): Promise<void> {
    return this.#pending;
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
    return choice && !this.#view.opening && !this.#view.held ? this.#open(choice, this.#confirmExplicit) : Promise.resolve(false);
  }

  retry(): Promise<boolean> {
    const banner = setupBanner(this.#view, this.#options.status.getSnapshot());
    const choice = !banner || banner.kind === 'media' ? null : banner.kind === 'notice' ? banner.notice.retry : banner.retry;
    if (!choice) return Promise.resolve(false);
    // A value the user chose is asked again as the user's. Any other Retry is
    // the device choice: its values are the remembered ones, read again, so
    // one the device refuses is dropped with the device open.
    if (banner?.kind === 'refused' && banner.value) return this.#choose(choice, banner.value);
    return this.choose(bare(choice));
  }

  #shown() {
    return shownSelection(this.#view, this.#options.status.getSnapshot());
  }

  async #open(wanted: DeviceSelection, explicit: DeviceSettings | null): Promise<boolean> {
    const { client, status, keep, microphone, settings } = this.#options;
    const name = (id: string) => deviceName(id, this.#view.devices);
    const ran = this.#shown();
    const listed = this.#view.devices;
    this.#panel = null;
    this.#set({ opening: wanted });
    let banner: SetupBanner | null = null;
    let ok = true;
    let choice = wanted;
    let onRunning = false;
    // macOS asks for the microphone first; refused, the output opens alone
    // this time, and the record keeps the input the user chose, so it opens at
    // the start after access is granted (UI redesign 11.1).
    if (microphone && wanted.input !== null && !(await microphone().catch(() => false))) {
      choice = { ...wanted, input: null };
      banner = { kind: 'notice', notice: { reason: 'microphone', role: 'input', device: name(wanted.input), used: name(wanted.output) } };
    }
    // What the device opened at: a value asked is remembered as it opened, or dropped.
    const remember = (sent: DeviceSelection, opened: Opened) => {
      if (settings && asksValues(sent)) settings.keep(sent.output, afterOpen(sent, opened, settings.of(sent.output)));
    };
    const opened = (result: Opened, sent: DeviceSelection) => {
      const silent = sent.input !== null && !result.input;
      if (silent) banner = { kind: 'notice', notice: { reason: 'silent', role: 'input', device: name(sent.input!), used: name(sent.output) } };
      keep?.(silent ? { output: sent.output, input: null } : bare(wanted));
    };
    try {
      const result = await selectDevice(client, choice);
      opened(result, choice);
      remember(choice, result);
    } catch (error) {
      ok = false;
      const refusal = refusalOf(error);
      let returned: string | null = null;
      // A value chosen for the device that runs: the host has gone back to
      // what ran, values included (item 44); a bare selection would reset them.
      onRunning = explicit !== null && choice.output === ran.output && choice.input === ran.input;
      // The values may be what the device refuses: once more without them.
      let plain: Opened | null = null;
      if (!onRunning && asksValues(choice) && !valuesInnocent(refusal.code)) plain = await selectDevice(client, bare(choice)).catch(() => null);
      if (onRunning) {
        // Whether it runs again is read from engine.status below.
      } else if (plain) {
        settings?.keep(choice.output, withoutSent(choice, settings.of(choice.output)));
        if (!explicit) {
          // A device choice that carried remembered values: the device runs, which is what was asked.
          ok = true;
          opened(plain, bare(choice));
        } else {
          returned = name(choice.output);
        }
      } else if (ran.output !== null) {
        const before = settings ? withSettings({ output: ran.output, input: ran.input }, { [ran.output]: settings.of(ran.output) }, listed) : { output: ran.output, input: ran.input };
        const back = await selectDevice(client, before).catch(() => null);
        if (back) returned = name(ran.output);
      }
      if (!ok) {
        // The same output with another input: the input is what was refused.
        const refused = choice.output === ran.output && choice.input !== null && choice.input !== ran.input ? choice.input : choice.output;
        banner = { kind: 'refused', device: name(refused), returned, ...refusal, retry: explicit ? choice : bare(choice), statusKey: '', ...(explicit ? { value: explicit } : {}) };
      }
    }
    await status.refresh?.();
    const devices = await this.#devices();
    if (banner?.kind === 'refused' && onRunning) banner = { ...banner, returned: status.getSnapshot()?.device ? name(ran.output!) : null };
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
    this.#afterPanel(status?.device ?? null);
    const { banner, opening } = this.#view;
    const patch: { -readonly [K in keyof StudioSetupView]?: StudioSetupView[K] } = {};
    if (!opening && banner?.kind === 'refused' && banner.statusKey !== statusKey(status)) patch.banner = null;
    const ran = this.#ran(this.#view.devices);
    if (ran && (ran.output !== this.#view.lastRun?.output || ran.input !== this.#view.lastRun?.input)) patch.lastRun = ran;
    if (Object.keys(patch).length > 0) this.#set(patch);
  }

  // After the control panel: the same device at another rate or size keeps them as its own.
  #afterPanel(device: EngineStatus['device']): void {
    const watch = this.#panel;
    if (!watch || !device || this.#view.opening) return;
    const output = currentDevice(this.#view.devices)?.id ?? device.id;
    if (output !== watch.output) {
      this.#panel = null;
      return;
    }
    if (device.sampleRate === watch.sampleRate && device.bufferFrames === watch.bufferFrames) return;
    this.#panel = null;
    const entry = this.#view.devices.find((d) => d.id === output) ?? null;
    const values = { ...(entry && rateFixed(entry) ? {} : { sampleRate: device.sampleRate }), ...(entry && bufferFixed(entry) ? {} : { bufferFrames: device.bufferFrames }) };
    this.#options.settings?.keep(output, Object.keys(values).length > 0 ? values : null);
  }

  #set(patch: Partial<StudioSetupView>): void {
    this.#view = Object.freeze({ ...this.#view, ...patch });
    for (const listener of [...this.#listeners]) listener();
  }
}

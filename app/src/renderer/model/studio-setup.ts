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

import type { MessageKey } from '../i18n/en';
import { errorKey } from '../i18n/errors';
import type { T } from '../i18n/t';
import type { CapabilitySelector } from './capabilities';
import { refusalOf, selectDevice, type DeviceNotice } from './device-choice';
import { currentDevice, deviceKinds, deviceName, firstOfKind, kindOf, parseDevices, type AudioDevice, type DeviceSelection } from './device-groups';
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
    }
  | { readonly kind: 'notice'; readonly notice: DeviceNotice };

export interface StudioSetupView {
  readonly devices: readonly AudioDevice[];
  // The choice being opened, or null.
  readonly opening: DeviceSelection | null;
  // The window selects a device by itself (the start).
  readonly held: boolean;
  readonly banner: SetupBanner | null;
  // The choice that waits for the answer while recording, or null.
  readonly confirm: DeviceSelection | null;
}

export type SetupPhase = 'opening' | 'running' | 'failed' | 'none';

export function setupPhase(view: StudioSetupView, status: EngineStatus | null): SetupPhase {
  if (view.held || view.opening) return 'opening';
  if (status?.device) return 'running';
  return view.devices.length > 0 ? 'failed' : 'none';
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

const NOTICE_TITLES: Readonly<Record<DeviceNotice['reason'], MessageKey>> = {
  missing: 'setup.notice.missing',
  refused: 'setup.notice.refused',
  silent: 'setup.notice.silent',
};

// A start-up notice: what is wrong with which device, and what runs instead.
export function noticeParts(notice: DeviceNotice, t: T): { readonly title: string; readonly detail: string } {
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
}

export class StudioSetupController {
  readonly #options: StudioSetupOptions;
  readonly #listeners = new Set<() => void>();
  #view: StudioSetupView = Object.freeze({ devices: [], opening: null, held: false, banner: null, confirm: null });

  constructor(options: StudioSetupOptions) {
    this.#options = options;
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
    if (devices) this.#set({ devices });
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
    const { banner } = this.#view;
    const choice = banner?.kind === 'refused' ? banner.retry : banner?.notice.retry;
    return choice ? this.choose(choice) : Promise.resolve(false);
  }

  #shown() {
    return shownSelection(this.#view, this.#options.status.getSnapshot());
  }

  async #open(choice: DeviceSelection): Promise<boolean> {
    const { client, status, keep } = this.#options;
    const name = (id: string) => deviceName(id, this.#view.devices);
    const ran = this.#shown();
    this.#set({ opening: choice });
    let banner: SetupBanner | null = null;
    let ok = true;
    try {
      const opened = await selectDevice(client, choice);
      const silent = choice.input !== null && !opened.input;
      if (silent) banner = { kind: 'notice', notice: { reason: 'silent', role: 'input', device: name(choice.input!), used: name(choice.output) } };
      keep?.(silent ? { output: choice.output, input: null } : choice);
    } catch (error) {
      ok = false;
      let returned: string | null = null;
      if (ran.output !== null) {
        const back = await selectDevice(client, { output: ran.output, input: ran.input }).catch(() => null);
        if (back) returned = name(ran.output);
      }
      // The same output with another input: the input is what was refused.
      const refused = choice.output === ran.output && choice.input !== null && choice.input !== ran.input ? choice.input : choice.output;
      banner = { kind: 'refused', device: name(refused), returned, ...refusalOf(error), retry: choice };
    }
    await status.refresh?.();
    const devices = await this.#devices();
    this.#set({ opening: null, banner, ...(devices ? { devices } : {}) });
    return ok;
  }

  async #devices(): Promise<AudioDevice[] | null> {
    try {
      return parseDevices(await this.#options.client.request('engine.devices', {}));
    } catch {
      // The engine went away: the window says so itself (the connection).
      return null;
    }
  }

  #set(patch: Partial<StudioSetupView>): void {
    this.#view = Object.freeze({ ...this.#view, ...patch });
    for (const listener of [...this.#listeners]) listener();
  }
}

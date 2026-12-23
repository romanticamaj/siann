// The rate and the buffer size of Studio Setup (m5c-ui-setup-complete; UI
// redesign 11.1, the second phase's list; architecture spec, "Frontend";
// docs/schemas/protocol-engine-v0.md, engine.devices' details and
// engine.select_device {sampleRate, bufferFrames}). Pure functions.
//
// - A control is a read-only figure (an engine without features.deviceConfig,
//   or no device running), a fixed value with who sets it, a row of radios (up
//   to ROW_MAX sizes, the mockup's count) or a list. The rate is always a list.
// - The rate is fixed on JUCE's "Windows Audio" type, which converts rates
//   itself (the engine never asks it one), and on a device whose sampleRates
//   has one value or is unknown; the buffer when bufferSizes has one value or
//   is unknown. Windows sets it for the three Windows audio types, the
//   driver's control panel when the device has one, macOS on a Mac, else the
//   device.
// - The round trip of the open size is the measured input plus output
//   latency; another size n is estimated as measured + 2 x (n - bufferFrames)
//   frames at the running rate, and has none when that is not positive.
// - A selection carries the device's remembered values (withSettings), never
//   a value that is fixed; after an open a value that opened as asked is
//   remembered and one that opened at another value is dropped (afterOpen),
//   and a refused value is dropped (withoutSent).

import type { AudioDevice, DeviceSelection } from './device-groups';
import type { EngineDevice } from './engine-status';

export interface DeviceSettings {
  readonly sampleRate?: number;
  readonly bufferFrames?: number;
}

export type DeviceSettingsMap = Readonly<Record<string, DeviceSettings>>;

// Who sets a fixed value.
export type FixedBy = 'windows' | 'panel' | 'mac' | 'device';

export type SettingControl =
  | { readonly kind: 'figure' }
  | { readonly kind: 'fixed'; readonly value: number; readonly by: FixedBy }
  | { readonly kind: 'row' | 'list'; readonly value: number; readonly values: readonly number[] };

export interface ControlOptions {
  // engine.capabilities lists features.deviceConfig.
  readonly config: boolean;
  readonly platform: 'mac' | 'other';
}

// The most sizes a row of radios holds (audio-setup-a draws six).
export const ROW_MAX = 6;

const SHARED = 'Windows Audio';
const WINDOWS_TYPES: readonly string[] = [SHARED, 'Windows Audio (Exclusive Mode)', 'Windows Audio (Low Latency Mode)'];

const single = (list: readonly number[] | null) => list === null || list.length <= 1;

// The rate cannot be chosen: Windows audio's own, or the device lists one.
export function rateFixed(device: Pick<AudioDevice, 'type' | 'sampleRates'>): boolean {
  return device.type === SHARED || single(device.sampleRates);
}

export function bufferFixed(device: Pick<AudioDevice, 'bufferSizes'>): boolean {
  return single(device.bufferSizes);
}

export function fixedBy(device: Pick<AudioDevice, 'type' | 'hasControlPanel'>, platform: 'mac' | 'other'): FixedBy {
  if (WINDOWS_TYPES.includes(device.type)) return 'windows';
  if (device.hasControlPanel === true) return 'panel';
  return platform === 'mac' ? 'mac' : 'device';
}

// The values with the one that runs among them, ascending.
const withValue = (list: readonly number[], value: number) => (list.includes(value) ? list : [...list, value].sort((a, b) => a - b));

export function rateControl(device: AudioDevice | null, running: EngineDevice | null, options: ControlOptions): SettingControl {
  if (!options.config || !device || !running) return { kind: 'figure' };
  if (rateFixed(device)) return { kind: 'fixed', value: running.sampleRate, by: fixedBy(device, options.platform) };
  return { kind: 'list', value: running.sampleRate, values: withValue(device.sampleRates!, running.sampleRate) };
}

export function bufferControl(device: AudioDevice | null, running: EngineDevice | null, options: ControlOptions): SettingControl {
  if (!options.config || !device || !running) return { kind: 'figure' };
  if (bufferFixed(device)) return { kind: 'fixed', value: running.bufferFrames, by: fixedBy(device, options.platform) };
  const values = withValue(device.bufferSizes!, running.bufferFrames);
  return { kind: values.length <= ROW_MAX ? 'row' : 'list', value: running.bufferFrames, values };
}

export interface RoundTrip {
  readonly frames: number;
  readonly ms: number;
  // Another size than the open one: worked out, not measured.
  readonly estimate: boolean;
}

export function roundTripOf(size: number, running: Pick<EngineDevice, 'sampleRate' | 'bufferFrames' | 'inputLatencyFrames' | 'outputLatencyFrames'>): RoundTrip | null {
  const measured = running.inputLatencyFrames + running.outputLatencyFrames;
  const estimate = size !== running.bufferFrames;
  const frames = estimate ? measured + 2 * (size - running.bufferFrames) : measured;
  if (frames <= 0 || running.sampleRate <= 0) return null;
  return { frames, ms: (frames * 1000) / running.sampleRate, estimate };
}

// The selection's values, if it asks any.
export const sentValues = (selection: DeviceSelection): DeviceSettings => ({
  ...(selection.sampleRate !== undefined ? { sampleRate: selection.sampleRate } : {}),
  ...(selection.bufferFrames !== undefined ? { bufferFrames: selection.bufferFrames } : {}),
});

export const asksValues = (selection: DeviceSelection) => selection.sampleRate !== undefined || selection.bufferFrames !== undefined;

// The selection without its values.
export const bare = (selection: DeviceSelection): DeviceSelection => ({ output: selection.output, input: selection.input });

// The selection with its output's remembered values, leaving out a value the
// device fixes. A device that does not run has no details: its values are
// sent, except Windows audio's rate.
export function withSettings(selection: DeviceSelection, settings: DeviceSettingsMap, devices: readonly AudioDevice[]): DeviceSelection {
  const remembered = settings[selection.output];
  const out = bare(selection);
  if (!remembered) return out;
  const device = devices.find((d) => d.id === selection.output);
  const rateKnownFixed = device ? device.type === SHARED || (device.sampleRates !== null && device.sampleRates.length <= 1) : false;
  const bufferKnownFixed = device ? device.bufferSizes !== null && device.bufferSizes.length <= 1 : false;
  return {
    ...out,
    ...(remembered.sampleRate !== undefined && !rateKnownFixed ? { sampleRate: remembered.sampleRate } : {}),
    ...(remembered.bufferFrames !== undefined && !bufferKnownFixed ? { bufferFrames: remembered.bufferFrames } : {}),
  };
}

const entryOrNull = (entry: DeviceSettings): DeviceSettings | null => (entry.sampleRate === undefined && entry.bufferFrames === undefined ? null : entry);

// A device's entry after `sent` opened at `opened`: a value asked and opened
// is remembered, one that opened at another value is dropped; a value not
// asked stays as it was. Null: nothing remembered.
export function afterOpen(sent: DeviceSelection, opened: { readonly sampleRate: number | null; readonly bufferFrames: number | null }, before: DeviceSettings): DeviceSettings | null {
  const next: { sampleRate?: number; bufferFrames?: number } = { ...before };
  for (const key of ['sampleRate', 'bufferFrames'] as const) {
    const asked = sent[key];
    if (asked === undefined) continue;
    if (opened[key] === asked) next[key] = asked;
    else delete next[key];
  }
  return entryOrNull(next);
}

// A device's entry without the values `sent` asked (they were refused).
export function withoutSent(sent: DeviceSelection, before: DeviceSettings): DeviceSettings | null {
  const next: { sampleRate?: number; bufferFrames?: number } = { ...before };
  if (sent.sampleRate !== undefined) delete next.sampleRate;
  if (sent.bufferFrames !== undefined) delete next.bufferFrames;
  return entryOrNull(next);
}

export const sameSettings = (a: DeviceSettings | null | undefined, b: DeviceSettings | null | undefined) =>
  (a?.sampleRate ?? null) === (b?.sampleRate ?? null) && (a?.bufferFrames ?? null) === (b?.bufferFrames ?? null);

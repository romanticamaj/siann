// The audio devices of engine.devices as Studio Setup lists them
// (m5c-ui-device-choice; UI redesign 11.1; docs/schemas/protocol-engine-v0.md,
// "engine.devices"): grouped by driver kind (the entry's type), each kind with
// its outputs and inputs, its label and one line about it. Pure functions.
//
// - The kinds stand in the order of KINDS, then any other kind under its own
//   name. A kind that cannot play is no choice. The engine's `fake` test
//   device is listed only when nothing else is, or when it runs.
// - ASIO is joint: one device is output and input.
// - An entry whose input count is unknown (null: the engine has not opened it)
//   may have inputs, so it stays in the input list, after the devices that
//   only record.
// - A device is shown by its name, never by its id.
// - m5c-ui-setup-complete: the running entry's rates, buffer sizes and whether
//   its driver has a control panel (m5c-engine-device-info's details, null on
//   any other entry and on an engine without them).

import type { MessageKey } from '../i18n/en';

export interface AudioDevice {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly current: boolean;
  readonly inputChannels: number | null;
  readonly outputChannels: number | null;
  readonly sampleRates: readonly number[] | null;
  readonly bufferSizes: readonly number[] | null;
  readonly hasControlPanel: boolean | null;
  // m5c-ui-io-names: the driver's channel names, on the open input's entry
  // and the running entry; null where the engine gives none, a channel
  // without a name null in its place.
  readonly inputChannelNames: ReadonlyArray<string | null> | null;
  readonly outputChannelNames: ReadonlyArray<string | null> | null;
}

// What engine.select_device takes: the output, and the input or none; since
// m5c-ui-setup-complete the device's rate and buffer size, when asked.
export interface DeviceSelection {
  readonly output: string;
  readonly input: string | null;
  readonly sampleRate?: number;
  readonly bufferFrames?: number;
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);

// A list of positive integers, or null.
const values = (value: unknown): readonly number[] | null =>
  Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'number' && Number.isInteger(v) && v > 0) ? Object.freeze([...(value as number[])]) : null;

// Channel names, or null; an entry that is not a string is null in its place.
const channelNames = (value: unknown): ReadonlyArray<string | null> | null => (Array.isArray(value) ? Object.freeze(value.map((v) => (typeof v === 'string' ? v : null))) : null);

// The name in an id, <type>/<name>.
const nameInId = (id: string) => id.slice(id.indexOf('/') + 1);

export function parseDevices(value: unknown): AudioDevice[] {
  const list = value !== null && typeof value === 'object' ? (value as { devices?: unknown }).devices : null;
  if (!Array.isArray(list)) return [];
  const out: AudioDevice[] = [];
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object') continue;
    const d = raw as Record<string, unknown>;
    if (typeof d.id !== 'string') continue;
    out.push(
      Object.freeze({
        id: d.id,
        type: typeof d.type === 'string' ? d.type : '',
        name: typeof d.name === 'string' ? d.name : nameInId(d.id),
        isDefault: d.isDefault === true,
        current: d.current === true,
        inputChannels: count(d.inputChannels),
        outputChannels: count(d.outputChannels),
        sampleRates: values(d.sampleRates),
        bufferSizes: values(d.bufferSizes),
        hasControlPanel: typeof d.hasControlPanel === 'boolean' ? d.hasControlPanel : null,
        inputChannelNames: channelNames(d.inputChannelNames),
        outputChannelNames: channelNames(d.outputChannelNames),
      }),
    );
  }
  return out;
}

const ASIO = 'ASIO';
const FAKE = 'fake';

// The engine's device types (JUCE's names) with a word and a line of their own.
const KINDS = [
  { type: ASIO, key: 'asio', label: 'setup.kind.asio', hint: 'setup.hint.asio' },
  { type: 'Windows Audio', key: 'shared', label: 'setup.kind.shared', hint: 'setup.hint.shared' },
  { type: 'Windows Audio (Exclusive Mode)', key: 'exclusive', label: 'setup.kind.exclusive', hint: 'setup.hint.exclusive' },
  { type: 'Windows Audio (Low Latency Mode)', key: 'lowLatency', label: 'setup.kind.lowLatency', hint: 'setup.hint.lowLatency' },
] as const satisfies ReadonlyArray<{ type: string; key: string; label: MessageKey; hint: MessageKey }>;

// A kind's word for an engine type, or null for a type without one (its type is shown).
export function kindLabelKey(type: string): MessageKey | null {
  return KINDS.find((k) => k.type === type)?.label ?? null;
}

export interface DeviceKind {
  readonly type: string;
  // A short stable key (the test ids); the type itself for another kind.
  readonly key: string;
  // Catalog keys; null for a kind without words of its own (its type is shown).
  readonly label: MessageKey | null;
  readonly hint: MessageKey | null;
  // One device is output and input.
  readonly joint: boolean;
  readonly outputs: readonly AudioDevice[];
  readonly inputs: readonly AudioDevice[];
}

const onlyRecords = (device: AudioDevice) => device.outputChannels === 0;

export function deviceKinds(devices: readonly AudioDevice[]): DeviceKind[] {
  const types = [...new Set(devices.map((d) => d.type))];
  const known = KINDS.map((k) => k.type as string);
  const ordered = [...known.filter((type) => types.includes(type)), ...types.filter((type) => !known.includes(type))];
  const kinds: DeviceKind[] = [];
  for (const type of ordered) {
    const own = devices.filter((d) => d.type === type);
    const outputs = own.filter((d) => !onlyRecords(d));
    if (outputs.length === 0) continue;
    const words = KINDS.find((k) => k.type === type);
    const inputs = [...own.filter(onlyRecords), ...outputs.filter((d) => d.inputChannels !== 0)];
    kinds.push({ type, key: words?.key ?? type, label: words?.label ?? null, hint: words?.hint ?? null, joint: type === ASIO, outputs, inputs });
  }
  if (kinds.every((kind) => kind.type === FAKE)) return kinds;
  return [...kinds.filter((kind) => kind.type !== FAKE), ...kinds.filter((kind) => kind.type === FAKE && kind.outputs.some((d) => d.current))];
}

export function kindOf(kinds: readonly DeviceKind[], id: string | null): DeviceKind | null {
  return kinds.find((kind) => kind.outputs.some((d) => d.id === id)) ?? null;
}

// What choosing a kind opens: its default output, or its first, with its first
// input-only device; a joint device is its own input.
export function firstOfKind(kind: DeviceKind): DeviceSelection {
  const output = (kind.outputs.find((d) => d.isDefault) ?? kind.outputs[0]!).id;
  return { output, input: kind.joint ? output : (kind.inputs.find(onlyRecords)?.id ?? null) };
}

// The first start's input beside the running output `id` (UI redesign 11.1),
// or null when its kind has none to open.
export function defaultInput(devices: readonly AudioDevice[], id: string): string | null {
  const output = devices.find((d) => d.id === id);
  if (!output) return null;
  const own = devices.filter((d) => d.type === output.type && onlyRecords(d));
  const marked = own.find((d) => d.isDefault);
  if (marked) return marked.id;
  if (output.type === ASIO || (output.inputChannels ?? 0) > 0) return output.id;
  return own[0]?.id ?? null;
}

// The name to show for an id, listed or not.
export function deviceName(id: string, devices: readonly AudioDevice[]): string {
  return devices.find((d) => d.id === id)?.name ?? nameInId(id);
}

export function currentDevice(devices: readonly AudioDevice[]): AudioDevice | null {
  return devices.find((d) => d.current) ?? null;
}

// The shell's record of the audio device (m5c-ui-device-choice; architecture
// spec, "Process model"). Pure over an injected file system, as projects.ts.
//
// The record is <userData>/audio-device.json, {"schema":
// "siann.audio-device.v1", "output": <device id>, "input": <device id> |
// null}: the user's last choice that the engine opened. It belongs to this
// computer, so it lives in user data, never in a session. It is written to a
// temporary file that is renamed over the old one. A malformed file, another
// schema or a wrong type reads as no choice. The renderer decides what to
// select and what to keep (renderer/model/device-choice.ts).
//
// m5c-ui-setup-complete: the record also remembers a rate and a buffer size
// per device, an optional "settings" object keyed by output device id, each
// entry {sampleRate?, bufferFrames?} (positive integers). A file without it
// reads as before; a malformed entry is ignored without losing the choice; at
// most MAX_AUDIO_SETTINGS entries are kept, the oldest (first) dropped. Every
// write keeps the rest of the record, and settings may stand in a file without
// a choice (the device the engine runs by default).
//
// m5c-ui-io-names: an optional "io" object keyed by device id keeps the names
// of a device's channels, its linked pairs and its main output pair, each
// entry {inputs?: {names: {<0-based channel>: string}, pairs?: [<even first
// channel>]}, outputs?: {names, pairs?, main?: <even first channel>}}. A name
// is trimmed, at most MAX_PORT_NAME characters, without control characters;
// an empty name removes it, and an entry left empty forgets the device. At
// most MAX_AUDIO_IO devices are kept, the oldest dropped; a malformed entry is
// ignored without losing the choice or the settings. Names never reach a
// session: the document stores channel numbers.

import * as path from 'node:path';

export const AUDIO_CHOICE_SCHEMA = 'siann.audio-device.v1';
const AUDIO_CHOICE_FILE = 'audio-device.json';

export const MAX_AUDIO_SETTINGS = 32;
export const MAX_AUDIO_IO = 32;
export const MAX_PORT_NAME = 64;

export interface AudioChoice {
  readonly output: string;
  readonly input: string | null;
}

export interface AudioSettings {
  readonly sampleRate?: number;
  readonly bufferFrames?: number;
}

export type AudioSettingsMap = Readonly<Record<string, AudioSettings>>;

// The choice with the remembered values.
export interface KeptAudioChoice extends AudioChoice {
  readonly settings: AudioSettingsMap;
}

// One side of a device: the user's names by 0-based channel, the linked
// pairs by their even first channel (absent: the side's default), and for
// outputs the main pair.
export interface IoSide {
  readonly names: Readonly<Record<string, string>>;
  readonly pairs?: readonly number[];
  readonly main?: number;
}

export interface IoEntry {
  readonly inputs?: IoSide;
  readonly outputs?: IoSide;
}

export type AudioIoMap = Readonly<Record<string, IoEntry>>;

// What the renderer reads: the choice, or none (null fields), the settings,
// and the channels' names when any are kept.
export interface AudioRecord {
  readonly output: string | null;
  readonly input: string | null;
  readonly settings: AudioSettingsMap;
  readonly io?: AudioIoMap;
}

export interface AudioChoiceFs {
  // The file's text, or null when it cannot be read.
  readText(file: string): string | null;
  writeText(file: string, text: string): void;
  rename(from: string, to: string): void;
}

const deviceId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export function audioChoiceFile(userData: string): string {
  return path.join(userData, AUDIO_CHOICE_FILE);
}

// {output, input} out of an untrusted value, or null.
export function parseAudioChoice(value: unknown): AudioChoice | null {
  if (value === null || typeof value !== 'object') return null;
  const { output, input } = value as Record<string, unknown>;
  if (!deviceId(output) || !(input === null || deviceId(input))) return null;
  return { output, input };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

// One device's values out of an untrusted value: null when it is not an
// object, holds a field that is not a positive integer, or holds neither.
export function parseAudioEntry(value: unknown): AudioSettings | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { sampleRate, bufferFrames } = value as Record<string, unknown>;
  if ((sampleRate !== undefined && !positive(sampleRate)) || (bufferFrames !== undefined && !positive(bufferFrames))) return null;
  if (sampleRate === undefined && bufferFrames === undefined) return null;
  return { ...(sampleRate !== undefined ? { sampleRate } : {}), ...(bufferFrames !== undefined ? { bufferFrames } : {}) };
}

// The settings out of an untrusted value: malformed entries left out, the last MAX_AUDIO_SETTINGS kept.
export function parseAudioSettings(value: unknown): Record<string, AudioSettings> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries: Array<[string, AudioSettings]> = [];
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const entry = parseAudioEntry(raw);
    if (id.length > 0 && entry) entries.push([id, entry]);
  }
  return Object.fromEntries(entries.slice(-MAX_AUDIO_SETTINGS));
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const evenChannel = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value % 2 === 0;
const plainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// One side out of an untrusted value: undefined when it holds nothing, null when malformed.
function parseIoSide(value: unknown, outputs: boolean): IoSide | undefined | null {
  if (!plainObject(value)) return null;
  const { names: rawNames, pairs: rawPairs, main } = value;
  if (rawNames !== undefined && !plainObject(rawNames)) return null;
  const names: Record<string, string> = {};
  for (const [channel, raw] of Object.entries(rawNames ?? {})) {
    if (!/^\d+$/.test(channel) || typeof raw !== 'string' || CONTROL.test(raw)) return null;
    const name = raw.trim();
    if ([...name].length > MAX_PORT_NAME) return null;
    if (name) names[String(Number(channel))] = name;
  }
  let pairs: number[] | undefined;
  if (rawPairs !== undefined) {
    if (!Array.isArray(rawPairs) || !rawPairs.every(evenChannel)) return null;
    pairs = [...new Set(rawPairs)].sort((a, b) => a - b);
  }
  if (main !== undefined && (!outputs || !evenChannel(main))) return null;
  if (Object.keys(names).length === 0 && pairs === undefined && main === undefined) return undefined;
  return { names, ...(pairs ? { pairs } : {}), ...(main !== undefined ? { main } : {}) };
}

// A device's entry out of an untrusted value: null when malformed, {} when it holds nothing.
export function parseIoEntry(value: unknown): IoEntry | null {
  if (!plainObject(value)) return null;
  const inputs = value.inputs === undefined ? undefined : parseIoSide(value.inputs, false);
  const outputs = value.outputs === undefined ? undefined : parseIoSide(value.outputs, true);
  if (inputs === null || outputs === null) return null;
  return { ...(inputs ? { inputs } : {}), ...(outputs ? { outputs } : {}) };
}

const emptyEntry = (entry: IoEntry) => !entry.inputs && !entry.outputs;

// The io object out of an untrusted value: malformed and empty entries left out, the last MAX_AUDIO_IO kept.
export function parseAudioIo(value: unknown): Record<string, IoEntry> {
  if (!plainObject(value)) return {};
  const entries: Array<[string, IoEntry]> = [];
  for (const [id, raw] of Object.entries(value)) {
    const entry = parseIoEntry(raw);
    if (id.length > 0 && entry && !emptyEntry(entry)) entries.push([id, entry]);
  }
  return Object.fromEntries(entries.slice(-MAX_AUDIO_IO));
}

// The file's object, or null when there is none, it is malformed or of another schema.
function readObject(userData: string, fs: AudioChoiceFs): Record<string, unknown> | null {
  const text = fs.readText(audioChoiceFile(userData));
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object' || (value as { schema?: unknown }).schema !== AUDIO_CHOICE_SCHEMA) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readAudioChoice(userData: string, fs: AudioChoiceFs): KeptAudioChoice | null {
  const value = readObject(userData, fs);
  const choice = value ? parseAudioChoice(value) : null;
  return choice ? { ...choice, settings: parseAudioSettings(value!.settings) } : null;
}

// The record as the renderer reads it: the settings stand without a choice too.
export function readAudioRecord(userData: string, fs: AudioChoiceFs): AudioRecord | null {
  const value = readObject(userData, fs);
  if (!value) return null;
  const choice = parseAudioChoice(value);
  const io = parseAudioIo(value.io);
  return { output: choice?.output ?? null, input: choice?.input ?? null, settings: parseAudioSettings(value.settings), ...(Object.keys(io).length > 0 ? { io } : {}) };
}

function write(userData: string, choice: AudioChoice | null, settings: AudioSettingsMap, io: AudioIoMap, fs: AudioChoiceFs): boolean {
  const file = audioChoiceFile(userData);
  const record = { schema: AUDIO_CHOICE_SCHEMA, ...(choice ?? {}), ...(Object.keys(settings).length > 0 ? { settings } : {}), ...(Object.keys(io).length > 0 ? { io } : {}) };
  try {
    fs.writeText(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
    fs.rename(`${file}.tmp`, file);
    return true;
  } catch {
    return false;
  }
}

// False when the value is no choice or the disk refused it: the device then
// runs, and is only not remembered. The remembered values stay.
export function writeAudioChoice(userData: string, value: unknown, fs: AudioChoiceFs): boolean {
  const choice = parseAudioChoice(value);
  if (!choice) return false;
  const record = readAudioRecord(userData, fs);
  return write(userData, choice, record?.settings ?? {}, record?.io ?? {}, fs);
}

// Remembers a device's values (the newest last), or forgets them (null); the choice stays.
export function keepAudioSettings(userData: string, id: unknown, values: unknown, fs: AudioChoiceFs): boolean {
  if (typeof id !== 'string' || id.length === 0) return false;
  const entry = values === null ? null : parseAudioEntry(values);
  if (values !== null && !entry) return false;
  const record = readAudioRecord(userData, fs);
  const settings: Record<string, AudioSettings> = { ...record?.settings };
  delete settings[id];
  if (entry) settings[id] = entry;
  const kept = Object.fromEntries(Object.entries(settings).slice(-MAX_AUDIO_SETTINGS));
  return write(userData, choiceOf(record), kept, record?.io ?? {}, fs);
}

const choiceOf = (record: AudioRecord | null): AudioChoice | null => (record && record.output !== null ? { output: record.output, input: record.input } : null);

// Keeps a device's names, pairs and main pair (the newest last), or forgets
// them (null, or an entry that holds nothing); the choice and the settings stay.
export function keepAudioIo(userData: string, id: unknown, value: unknown, fs: AudioChoiceFs): boolean {
  if (typeof id !== 'string' || id.length === 0) return false;
  const entry = value === null ? null : parseIoEntry(value);
  if (value !== null && !entry) return false;
  const record = readAudioRecord(userData, fs);
  const io: Record<string, IoEntry> = { ...record?.io };
  delete io[id];
  if (entry && !emptyEntry(entry)) io[id] = entry;
  const kept = Object.fromEntries(Object.entries(io).slice(-MAX_AUDIO_IO));
  return write(userData, choiceOf(record), record?.settings ?? {}, kept, fs);
}

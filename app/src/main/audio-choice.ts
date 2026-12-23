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

import * as path from 'node:path';

export const AUDIO_CHOICE_SCHEMA = 'siann.audio-device.v1';
const AUDIO_CHOICE_FILE = 'audio-device.json';

export const MAX_AUDIO_SETTINGS = 32;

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

// What the renderer reads: the choice, or none (null fields), and the settings.
export interface AudioRecord {
  readonly output: string | null;
  readonly input: string | null;
  readonly settings: AudioSettingsMap;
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
  return { output: choice?.output ?? null, input: choice?.input ?? null, settings: parseAudioSettings(value.settings) };
}

function write(userData: string, choice: AudioChoice | null, settings: Record<string, AudioSettings>, fs: AudioChoiceFs): boolean {
  const file = audioChoiceFile(userData);
  const record = { schema: AUDIO_CHOICE_SCHEMA, ...(choice ?? {}), ...(Object.keys(settings).length > 0 ? { settings } : {}) };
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
  return write(userData, choice, readAudioRecord(userData, fs)?.settings ?? {}, fs);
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
  const choice = record && record.output !== null ? { output: record.output, input: record.input } : null;
  return write(userData, choice, kept, fs);
}

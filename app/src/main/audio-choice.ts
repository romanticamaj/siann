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

import * as path from 'node:path';

export const AUDIO_CHOICE_SCHEMA = 'siann.audio-device.v1';
const AUDIO_CHOICE_FILE = 'audio-device.json';

export interface AudioChoice {
  readonly output: string;
  readonly input: string | null;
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

export function readAudioChoice(userData: string, fs: AudioChoiceFs): AudioChoice | null {
  const text = fs.readText(audioChoiceFile(userData));
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object' || (value as { schema?: unknown }).schema !== AUDIO_CHOICE_SCHEMA) return null;
    return parseAudioChoice(value);
  } catch {
    return null;
  }
}

// False when the value is no choice or the disk refused it: the device then
// runs, and is only not remembered.
export function writeAudioChoice(userData: string, value: unknown, fs: AudioChoiceFs): boolean {
  const choice = parseAudioChoice(value);
  if (!choice) return false;
  const file = audioChoiceFile(userData);
  try {
    fs.writeText(`${file}.tmp`, `${JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, ...choice }, null, 2)}\n`);
    fs.rename(`${file}.tmp`, file);
    return true;
  } catch {
    return false;
  }
}

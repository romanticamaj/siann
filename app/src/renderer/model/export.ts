// The export's pure half (m5c-ui-export; UI redesign 11.1): render.start's
// name rule (protocol-core-v0.md), the proposed name and the next free one,
// the two ranges in frames and the params that ask for them. The whole
// project runs from 0 to the end of the last clip, muted clips included, as
// the engine's documentEnd (native/libs/engine/src/offline.cpp) has it; the
// engine works that range out itself, so only the locators send numbers.
// Framework-free.

import type { MessageKey } from '../i18n/en';
import { ticksToFrames } from '../timeline/musical-time';
import type { Snapshot } from './read-model';

// What the engine writes: renders/<name>.wav, in every language.
export const RENDER_SUFFIX = '.wav';
const MAX_NAME = 64;
// How many numbers are tried for a free name before the last one is taken as it is.
const MAX_TRIES = 999;

export interface ExportRange {
  readonly start: bigint;
  readonly frames: bigint;
}

export type ExportChoice = 'whole' | 'locators';

// What each range covers, or null where it cannot be exported.
export type ExportRanges = Readonly<Record<ExportChoice, ExportRange | null>>;

export type Exists = (name: string) => Promise<boolean>;

// Why the engine would refuse the name, or null.
export function exportNameError(name: string): MessageKey | null {
  if (name === '' || name === '.' || name === '..') return 'export.nameEmpty';
  if (/[^A-Za-z0-9._-]/.test(name)) return 'export.nameChars';
  return name.length > MAX_NAME ? 'export.nameLong' : null;
}

// <base>-<n> for the first n from `from` that is free, the base cut so it fits.
async function firstFree(base: string, from: number, exists: Exists): Promise<string> {
  const named = (n: number) => `${base.slice(0, MAX_NAME - String(n).length - 1)}-${n}`;
  for (let n = from; n < from + MAX_TRIES; n += 1) if (!(await exists(named(n)))) return named(n);
  return named(from + MAX_TRIES);
}

// "Night Drive" gives Night-Drive-mix-1, or the first number not taken; a
// name with nothing the engine accepts gives mix-1.
export function defaultExportName(projectName: string, exists: Exists): Promise<string> {
  const suffix = 'mix';
  const base = projectName
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(0, MAX_NAME - suffix.length - 1 - String(MAX_TRIES).length - 1)
    .replace(/^[-.]+|[-.]+$/g, '');
  return firstFree(base === '' ? suffix : `${base}-${suffix}`, 1, exists);
}

// mix gives mix-2, mix-2 gives mix-3, past the ones that exist.
export function nextFreeName(name: string, exists: Exists): Promise<string> {
  const numbered = /^(.+)-(\d{1,6})$/.exec(name);
  return numbered ? firstFree(numbered[1]!, Number(numbered[2]) + 1, exists) : firstFree(name, 2, exists);
}

export function exportRanges(snapshot: Snapshot | null): ExportRanges {
  if (!snapshot) return { whole: null, locators: null };
  const tempo = snapshot.root?.tempo ?? [];
  const rate = snapshot.root?.sampleRate ?? 0;
  let end = 0n;
  for (const clip of snapshot.clips) {
    const { domain, value } = clip.position;
    const at = domain === 'audio' ? BigInt(value) : BigInt(ticksToFrames(Number(value), tempo, rate));
    const last = at + BigInt(clip.length);
    if (last > end) end = last;
  }
  const left = BigInt(snapshot.locators?.left ?? '0');
  const right = BigInt(snapshot.locators?.right ?? '0');
  return {
    whole: end > 0n ? { start: 0n, frames: end } : null,
    locators: right > left ? { start: left, frames: right - left } : null,
  };
}

// render.start's params; sample counts are decimal strings.
export function renderParams(name: string, choice: ExportChoice, range: ExportRange): { name: string; start?: string; frames?: string } {
  return choice === 'whole' ? { name } : { name, start: String(range.start), frames: String(range.frames) };
}

// A length as m:ss, with .mmm for a range's exact end.
export function formatLength(frames: bigint, sampleRate: number, millis: boolean): string {
  const total = (frames * 1000n) / BigInt(Math.max(1, Math.round(sampleRate)));
  const seconds = String((total / 1000n) % 60n).padStart(2, '0');
  return `${total / 60_000n}:${seconds}${millis ? `.${String(total % 1000n).padStart(3, '0')}` : ''}`;
}

// A render is a 32-bit float WAV (architecture spec, Jobs v0): its size without the header.
export function renderBytes({ frames, channels }: { readonly frames: string; readonly channels: number }): number {
  return Number(frames) * channels * 4;
}

// Where renders go, to show: the shell makes the real path from the name.
export function renderFolder(bundle: string): string {
  const separator = bundle.includes('\\') ? '\\' : '/';
  return `${bundle}${separator}renders${separator}`;
}

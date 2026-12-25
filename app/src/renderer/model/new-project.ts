// The start view's new project form (m5c-ui-start-projects; UI redesign 11.1,
// the form; architecture spec, "Frontend"). The shell checks a name against
// its folder and makes the path (the preload bridge's project.newTarget): whether
// something exists there, the first free name, or the reason a folder cannot
// carry the name. This module turns that answer and the typed tempo into what
// the form shows and whether Create is enabled, and builds the requests a
// create sends: session.create {path, name}; then, only when the tempo is not
// 120 and the engine lists the command, one command.execute of
// session.set_tempo on the create's revision; then session.save, so the new
// project opens without the saved mark. A refusal of the engine is said by
// its catalog sentence under the name field, without the code.
// Framework-free, pure.

import { refusalLine } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import { translator, type T } from '../i18n/t';
import { parseTempo } from '../timeline/tempo-edit';
import { DEFAULT_MILLI_BPM } from '../timeline/musical-time';
import type { CapabilitySelector } from './capabilities';
import { ProtocolError } from './session-client';

export type NameReason = 'empty' | 'long' | 'control' | 'character' | 'trailing' | 'device';

// The shell's answer for a folder and a name (projects.ts newTarget).
export interface NewTarget {
  readonly folder: string;
  readonly path: string | null;
  readonly exists: boolean;
  readonly free: string | null;
  readonly reason: NameReason | null;
}

export interface FormCheck {
  // Create is enabled.
  readonly create: boolean;
  // Something exists at the path: the free name the clash line offers.
  readonly clash: string | null;
  readonly reason: NameReason | null;
  // The tempo the create sets (120 when the field is absent or bad).
  readonly milliBpm: number;
  readonly tempoBad: boolean;
}

export interface Request {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly expectedRevision?: string;
}

export const SAVE_REQUEST: Request = Object.freeze({ method: 'session.save', params: {} });

// "120.00": the tempo display's form.
export function formatFormTempo(milliBpm: number): string {
  return (milliBpm / 1000).toFixed(2);
}

export function formCheck(input: { name: string; tempoText: string; target: NewTarget | null; withTempo: boolean; busy?: boolean }): FormCheck {
  const parsed = input.withTempo ? parseTempo(input.tempoText) : DEFAULT_MILLI_BPM;
  const tempoBad = parsed === null;
  const target = input.target;
  const reason = target?.reason ?? null;
  const clash = target !== null && target.exists && reason === null ? target.free : null;
  const free = target !== null && reason === null && !target.exists && target.path !== null;
  return { create: free && !tempoBad && !input.busy, clash, reason, milliBpm: parsed ?? DEFAULT_MILLI_BPM, tempoBad };
}

export function reasonLine(t: T, reason: NameReason): string {
  return t(`start.reason.${reason}`);
}

export function createRequest(path: string, name: string): Request {
  return { method: 'session.create', params: { path, name } };
}

// The tempo of a new session, on the create's revision; null at 120 (the
// engine's default) and when the engine does not list the command.
export function tempoRequest(milliBpm: number, revision: string, can: CapabilitySelector): Request | null {
  if (milliBpm === DEFAULT_MILLI_BPM || !can.command('session.set_tempo')) return null;
  return { method: 'command.execute', params: { commands: [{ op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm }] }] }, expectedRevision: revision };
}

const REFUSED = ['already_exists', 'not_found', 'session_locked', 'invalid_name'] as const;

// The words under the name field for a refused session.create.
export function createRefusal(error: unknown, locale: Locale): string {
  const code = error instanceof ProtocolError ? error.code : 'internal_error';
  const t = translator(locale);
  if ((REFUSED as readonly string[]).includes(code)) return t(`start.refused.${code as (typeof REFUSED)[number]}`);
  return refusalLine(code, error instanceof Error ? error.message : String(error), locale);
}

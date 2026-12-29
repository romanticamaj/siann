// The engine's automation arm state (m6a-ui-automation; docs/schemas/
// protocol-automation-v0.md; UI redesign 3.5, W): which targets are armed,
// with their mode and trim, by any connection. It is read from
// automation.arm_state after each auth and each session.sync (a gap's sync
// covers events the client never hands over), then kept by automation.armed,
// which carries the whole state. An arm_state asked before a newer event is
// dropped. Null while the engine is away or does not list the method.
//
// A write pass that ends without a revision (automation.pass_ended with
// committed null) is reported once, for its toast. Framework-free.

import { refusalText } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import { WRITE_MODES, type ArmedTarget, type AutomationTarget, type WriteMode } from './automation';
import type { EventMessage, SessionClient } from './session-client';

export interface ArmStateSource {
  getSnapshot(): readonly ArmedTarget[] | null;
  subscribe(listener: () => void): () => void;
}

export interface PassEnded {
  readonly target: AutomationTarget;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export function parseTarget(value: unknown): AutomationTarget | null {
  const raw = value as { ref?: unknown; param?: unknown } | null | undefined;
  return raw && typeof raw.ref === 'string' && typeof raw.param === 'string' ? { ref: raw.ref, param: raw.param } : null;
}

// The armed targets of automation.arm_state's result or of automation.armed;
// null for anything else.
export function parseArmState(value: unknown): readonly ArmedTarget[] | null {
  const rows = (value as { armed?: unknown } | null)?.armed;
  if (!Array.isArray(rows)) return null;
  const out: ArmedTarget[] = [];
  for (const row of rows as Array<{ target?: unknown; mode?: unknown; trim?: unknown } | null>) {
    const target = parseTarget(row?.target);
    if (!row || !target || !(WRITE_MODES as readonly unknown[]).includes(row.mode)) return null;
    out.push(Object.freeze({ target, mode: row.mode as WriteMode, trim: row.trim === true }));
  }
  return Object.freeze(out);
}

function parsePassEnded(event: EventMessage): (PassEnded & { readonly committed: boolean }) | null {
  const raw = event as unknown as { target?: unknown; committed?: unknown; error?: { code?: unknown; message?: unknown } };
  const target = parseTarget(raw.target);
  if (!target) return null;
  const error = typeof raw.error?.code === 'string' ? { code: raw.error.code, message: String(raw.error.message ?? '') } : null;
  return { target, error, committed: typeof raw.committed === 'string' };
}

// The toast of a pass that wrote nothing: the error's words, else the fact;
// the code goes in the message's small line (passRefusalDetail).
export function passRefusalLine(pass: PassEnded, locale: Locale): string {
  return pass.error ? refusalText(pass.error.code, pass.error.message, locale) : translator(locale)('automation.passEmpty');
}

export function passRefusalDetail(pass: PassEnded): string | undefined {
  return pass.error?.code;
}

type StoreClient = Pick<SessionClient, 'request' | 'subscribe' | 'getState' | 'onEvent'>;

export interface ArmStoreOptions {
  readonly onPassRefused?: (pass: PassEnded) => void;
}

export class ArmStore implements ArmStateSource {
  readonly #client: StoreClient;
  readonly #listeners = new Set<() => void>();
  readonly #offs: Array<() => void> = [];
  #snapshot: readonly ArmedTarget[] | null = null;
  // Counts the events taken, so an answer asked before one is dropped.
  #version = 0;
  // The connection, session and sync the state was last asked for.
  #read: string | null = null;

  constructor(client: StoreClient, options: ArmStoreOptions = {}) {
    this.#client = client;
    this.#offs.push(client.subscribe(() => this.#check()));
    this.#offs.push(
      client.onEvent('automation.armed', (event) => {
        const next = parseArmState(event);
        if (!next) return;
        this.#version += 1;
        this.#set(next);
      }),
    );
    this.#offs.push(
      client.onEvent('automation.pass_ended', (event) => {
        const pass = parsePassEnded(event);
        if (pass && !pass.committed) options.onPassRefused?.({ target: pass.target, error: pass.error });
      }),
    );
    this.#check();
  }

  getSnapshot(): readonly ArmedTarget[] | null {
    return this.#snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  destroy(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  #check(): void {
    const state = this.#client.getState();
    if (state.status !== 'connected') {
      this.#read = null;
      this.#set(null);
      return;
    }
    const methods = state.capabilities?.methods;
    if (!Array.isArray(methods) || !methods.includes('automation.arm_state')) return;
    const session = `${state.connections}:${state.sessionId}`;
    const key = `${session}:${state.syncCount}`;
    if (key === this.#read) return;
    if (!this.#read?.startsWith(`${session}:`)) this.#set(null);
    this.#read = key;
    const asked = this.#version;
    this.#client.request('automation.arm_state', {}).then(
      (result) => {
        if (this.#read === key && this.#version === asked) this.#set(parseArmState(result));
      },
      () => undefined,
    );
  }

  #set(next: readonly ArmedTarget[] | null): void {
    if (next === this.#snapshot || (next && this.#snapshot && JSON.stringify(next) === JSON.stringify(this.#snapshot))) return;
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

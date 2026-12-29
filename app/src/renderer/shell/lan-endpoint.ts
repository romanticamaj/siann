// The served UI in a plain tab (m7-lan-mode; docs/schemas/protocol-lan-v0.md,
// Served UI and Pairing). index.tsx, the only file that reads the preload bridge,
// asks lanStart which way to go: the shell's endpoint when the preload bridge
// is there; with no bridge on an https page, the page's own origin and the LAN
// client token kept in localStorage of that origin, or the pairing screen when
// there is none; any other page keeps the disconnected state of a plain tab.

import type { EngineEndpoint } from '../model/session-client';

export const LAN_TOKEN_KEY = 'siann.lan.token';

// The part of Storage used here; null when the page has none.
export interface TokenStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// The part of window.location used here.
export interface PageLocation {
  readonly protocol: string;
  readonly host: string;
  readonly port: string;
}

export type LanStart =
  | { readonly kind: 'shell' }
  | { readonly kind: 'connect'; readonly endpoint: EngineEndpoint }
  | { readonly kind: 'pair' }
  | { readonly kind: 'disconnected' };

function storedToken(store: TokenStore | null): string | null {
  if (!store) return null;
  try {
    const token = store.getItem(LAN_TOKEN_KEY);
    return token !== null && token !== '' ? token : null;
  } catch {
    return null;
  }
}

export function storeLanToken(store: TokenStore | null, token: string): void {
  try {
    store?.setItem(LAN_TOKEN_KEY, token);
  } catch {
    // No storage (a private window): the token lasts as long as the page.
  }
}

export function forgetLanToken(store: TokenStore | null): void {
  try {
    store?.removeItem(LAN_TOKEN_KEY);
  } catch {
    // Nothing kept.
  }
}

// The page's engine with a token: its https origin, its port (443 when the URL names none).
export function lanEndpoint(page: PageLocation, token: string): EngineEndpoint {
  const port = page.port === '' ? 443 : Number(page.port);
  return { port, token, origin: `https://${page.host}` };
}

export function lanStart(hasBridge: boolean, page: PageLocation, store: TokenStore | null): LanStart {
  if (hasBridge) return { kind: 'shell' };
  if (page.protocol !== 'https:') return { kind: 'disconnected' };
  const token = storedToken(store);
  return token === null ? { kind: 'pair' } : { kind: 'connect', endpoint: lanEndpoint(page, token) };
}

// What a failed pairing shows: the engine's error code, or unreachable.
export type PairingError = 'pairing_failed' | 'rate_limited' | 'lan_client_limit' | 'bad_request' | 'unreachable' | 'invalid_token';

export type PairingResult =
  | { readonly ok: true; readonly token: string; readonly scope: string }
  // retryAfterSeconds: the Retry-After of a rate_limited answer, when it names whole seconds.
  | { readonly ok: false; readonly code: PairingError; readonly retryAfterSeconds?: number };

export type PairFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } }>;

// Retry-After as delay seconds (the engine sends no date): 1 to an hour, or nothing.
function retryAfterSeconds(header: string | null | undefined): number | null {
  if (typeof header !== 'string' || !/^\d{1,4}$/.test(header)) return null;
  const seconds = Number(header);
  return seconds >= 1 && seconds <= 3600 ? seconds : null;
}

const KNOWN: readonly PairingError[] = ['pairing_failed', 'rate_limited', 'lan_client_limit', 'bad_request'];

// POST /v0/pair on the page's origin with the typed code and the device name
// (left out when blank); the engine normalises the code.
export async function pairWithEngine(fetch: PairFetch, page: PageLocation, code: string, name: string): Promise<PairingResult> {
  const body: Record<string, string> = { code: code.trim() };
  if (name.trim() !== '') body.name = name.trim();
  let answer: unknown;
  let status: number;
  let wait: number | null = null;
  try {
    const response = await fetch(`https://${page.host}/v0/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    status = response.status;
    wait = retryAfterSeconds(response.headers?.get('Retry-After'));
    answer = await response.json().catch(() => null);
  } catch {
    return { ok: false, code: 'unreachable' };
  }
  const reply = (answer ?? {}) as { ok?: unknown; token?: unknown; scope?: unknown; error?: { code?: unknown } };
  if (status === 200 && reply.ok === true && typeof reply.token === 'string' && typeof reply.scope === 'string') {
    return { ok: true, token: reply.token, scope: reply.scope };
  }
  const code_ = reply.error?.code;
  const failed = KNOWN.find((known) => known === code_) ?? 'pairing_failed';
  return failed === 'rate_limited' && wait !== null ? { ok: false, code: failed, retryAfterSeconds: wait } : { ok: false, code: failed };
}

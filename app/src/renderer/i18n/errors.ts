// Engine errors through the catalogs (UI redesign spec 6.2): shown from their
// stable code. In Chinese a known code shows the catalog's text; in English
// the engine's own message is shown (it is English and names the specifics),
// with the catalog's text only when the engine sent none; an unknown code
// shows the engine's message in every locale. The refusal line keeps the code
// in front, so it reads the same machine token in every locale.

import type { MessageKey } from './en';
import type { Locale } from './locale';
import { translator } from './t';

const ERROR_KEYS = {
  revision_mismatch: 'error.revision_mismatch',
  plan_stale: 'error.plan_stale',
  invalid_state: 'error.invalid_state',
  already_exists: 'error.already_exists',
  session_mismatch: 'error.session_mismatch',
  disconnected: 'error.disconnected',
  audition_budget_exceeded: 'error.audition_budget_exceeded',
  audition_step_dependency: 'error.audition_step_dependency',
  not_found: 'error.not_found',
  invalid_params: 'error.invalid_params',
  internal_error: 'error.internal_error',
  not_supported: 'error.not_supported',
  nothing_to_undo: 'error.nothing_to_undo',
  nothing_to_redo: 'error.nothing_to_redo',
  session_locked: 'error.session_locked',
  media_missing: 'error.media_missing',
  device_open_failed: 'error.device_open_failed',
  device_lost: 'error.device_lost',
  no_device: 'error.no_device',
  plugin_not_approved: 'error.plugin_not_approved',
  plugin_not_registered: 'error.plugin_not_registered',
  plugin_not_found: 'error.plugin_not_found',
  plugin_load_failed: 'error.plugin_load_failed',
  plugin_missing: 'error.plugin_missing',
  editor_failed: 'error.editor_failed',
  no_plugin_host: 'error.no_plugin_host',
  gesture_open: 'error.gesture_open',
  queue_full: 'error.queue_full',
  lease_expired: 'error.lease_expired',
  invalid_name: 'error.invalid_name',
  agent_busy: 'error.agent_busy',
  agent_not_connected: 'error.agent_not_connected',
  invalid_request_text: 'error.invalid_request_text',
  invalid_notes: 'error.invalid_notes',
  // The codes of "Recording" in protocol-engine-v0.md (m6b-ui-loop-record; test/record-error-codes.test.js).
  nothing_armed: 'error.nothing_armed',
  track_recording: 'error.track_recording',
  no_input: 'error.no_input',
  take_not_found: 'error.take_not_found',
  take_has_no_audio: 'error.take_has_no_audio',
  scope_denied: 'error.scope_denied',
  // A bus routed into a loop (m5b-ui-sends-buses).
  routing_cycle: 'error.routing_cycle',
  // Automation lanes and arming (m6a-ui-automation).
  too_many_armed: 'error.too_many_armed',
  too_many_points: 'error.too_many_points',
  lane_target_taken: 'error.lane_target_taken',
  invalid_lane_points: 'error.invalid_lane_points',
  // A typed tempo the engine's tempo map refuses (m5b-ui-keymap).
  invalid_tempo: 'error.invalid_tempo',
} as const satisfies Record<string, MessageKey>;

type KnownCode = keyof typeof ERROR_KEYS;

export const KNOWN_ERROR_CODES: readonly string[] = Object.keys(ERROR_KEYS);

function isKnown(code: string): code is KnownCode {
  return Object.prototype.hasOwnProperty.call(ERROR_KEYS, code);
}

// The catalog's text of a code, where only words are wanted (Studio Setup's
// reason, m5c-ui-device-choice); null for a code it does not know.
export function errorKey(code: string): MessageKey | null {
  return isKnown(code) ? ERROR_KEYS[code] : null;
}

export function errorText(code: string, engineMessage: string, locale: Locale): string {
  if (!isKnown(code)) return engineMessage;
  const t = translator(locale);
  if (locale === 'en') return engineMessage || t(ERROR_KEYS[code]);
  return t(ERROR_KEYS[code]);
}

// A refusal's words without its code: the catalog's for a code it knows, else
// the engine's message.
export function refusalText(code: string | null, engineMessage: string, locale: Locale): string {
  return code === null ? engineMessage : errorText(code, engineMessage, locale);
}

// Nothing left to undo or redo is said, not raised as an error that stays.
const QUIET_REFUSALS: ReadonlySet<string> = new Set(['nothing_to_undo', 'nothing_to_redo']);

export interface RefusalMessage {
  readonly text: string;
  readonly reword: (locale: Locale) => string;
  readonly options: { readonly kind: 'error' | 'notice'; readonly detail?: string };
}

// A refusal as a message (UI redesign 11.1, "Kinds and order"; the mix-ai
// report, section 8): what happened first, the code small in the detail line
// (never at the start of the text). Nothing to undo or redo is a notice and
// carries no code.
export function refusalMessage(code: string | null, engineMessage: string, locale: Locale): RefusalMessage {
  const reword = (next: Locale) => refusalText(code, engineMessage, next);
  const quiet = code !== null && QUIET_REFUSALS.has(code);
  return {
    text: reword(locale),
    reword,
    options: { kind: quiet ? 'notice' : 'error', ...(code !== null && !quiet ? { detail: code } : {}) },
  };
}

export function pushRefusal(
  toasts: { push(text: string, reword?: (locale: Locale) => string, options?: RefusalMessage['options']): unknown },
  code: string | null,
  engineMessage: string,
  locale: Locale,
): void {
  const message = refusalMessage(code, engineMessage, locale);
  toasts.push(message.text, message.reword, message.options);
}

// "<code>: <text>" (a refusal with a code), or the text alone: the inline
// refusals of a panel or a dialog. A message uses refusalMessage.
export function refusalLine(code: string | null, engineMessage: string, locale: Locale, detail = ''): string {
  if (code === null) return engineMessage;
  return `${code}: ${errorText(code, engineMessage, locale)}${detail}`;
}

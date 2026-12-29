// The pairing screen of the served UI (m7-lan-mode; protocol-lan-v0.md,
// Pairing): in the shared dialog chrome (.dlg, .frow, .input, .hint, .btn),
// the code siann-engine printed and a name for this device, then POST
// /v0/pair. No new token and no new CSS. A modal <dialog>, as the other
// dialogs are (showModal(): centred by the browser, over its scrim, the shell
// behind it inert), that Escape does not close: there is nothing behind it to
// use. The code field has the focus when it opens, and again after an answer.
// It shows no certificate fingerprint: the page would be vouching for the
// engine that served it, so the user compares the browser's own with the one
// the engine printed. index.tsx owns the state and shows it only in a plain
// https tab with no stored token, or after invalid_token.

import { useEffect, useRef, useState, type RefObject } from 'react';

import type { T } from '../i18n/t';
import type { PairingError } from './lan-endpoint';
import { dialogKeyDown } from './dialog-keys';

export interface PairingScreenViewProps {
  readonly t: T;
  readonly code: string;
  readonly name: string;
  readonly busy: boolean;
  readonly error: PairingError | string | null;
  // The wait a rate_limited answer named (Retry-After), in seconds.
  readonly retryAfterSeconds?: number | null;
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly codeRef?: RefObject<HTMLInputElement | null>;
  readonly onCode: (code: string) => void;
  readonly onName: (name: string) => void;
  readonly onPair: () => void;
}

function errorLine(t: T, error: string, retryAfterSeconds: number | null): string {
  switch (error) {
    case 'rate_limited':
      return retryAfterSeconds !== null ? t('pairing.error.rateLimitedIn', { seconds: retryAfterSeconds }) : t('pairing.error.rateLimited');
    case 'lan_client_limit':
      return t('pairing.error.clientLimit');
    case 'unreachable':
      return t('pairing.error.unreachable');
    case 'invalid_token':
      return t('pairing.error.revoked');
    default:
      return t('pairing.error.failed');
  }
}

// The dialog's controls that take the focus now, in order.
export function pairingRing(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>('input, button')).filter((control) => !(control as HTMLInputElement | HTMLButtonElement).disabled);
}

export function PairingScreenView({
  t,
  code,
  name,
  busy,
  error,
  retryAfterSeconds = null,
  dialogRef,
  codeRef,
  onCode,
  onName,
  onPair,
}: PairingScreenViewProps) {
  const ready = !busy && code.trim() !== '';
  // Only the code's own refusal marks the code field; the others are not its fault.
  const badCode = error === 'pairing_failed';
  return (
    <dialog
      ref={dialogRef}
      className="dlg"
      data-testid="pairing-screen"
      aria-labelledby="pairing-title"
      aria-busy={busy}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // Tab goes round inside: past the last control the browser would stop
        // on the page, where no control of the inert shell can take it.
        if (event.key === 'Tab' && !event.nativeEvent.isComposing) {
          const ring = pairingRing(event.currentTarget);
          const at = ring.indexOf(event.target as HTMLElement);
          const next = event.shiftKey ? (at <= 0 ? ring.length - 1 : at - 1) : at === ring.length - 1 ? 0 : at + 1;
          event.preventDefault();
          event.stopPropagation();
          ring[next]?.focus();
          return;
        }
        dialogKeyDown(event, () => {}, () => {
          if (ready) onPair();
        });
      }}
    >
      <h3 id="pairing-title">{t('pairing.title')}</h3>
      <div className="bd">
        <p className="hint" data-testid="pairing-intro">
          {t('pairing.intro')}
        </p>
        <div className="frow">
          <span id="pairing-code-label">{t('pairing.code')}</span>
          <div>
            <input
              ref={codeRef}
              type="text"
              className={`input mono${badCode ? ' bad' : ''}`}
              data-testid="pairing-code"
              aria-labelledby="pairing-code-label"
              aria-invalid={badCode}
              aria-describedby={error !== null ? 'pairing-error' : undefined}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={busy}
              value={code}
              onChange={(event) => onCode(event.target.value)}
            />
          </div>
        </div>
        <div className="frow">
          <span id="pairing-name-label">{t('pairing.name')}</span>
          <div>
            <input
              type="text"
              className="input"
              data-testid="pairing-name"
              aria-labelledby="pairing-name-label"
              autoComplete="off"
              disabled={busy}
              value={name}
              onChange={(event) => onName(event.target.value)}
            />
          </div>
        </div>
        <p className="hint" data-testid="pairing-fingerprint">
          {t('pairing.fingerprint')}
        </p>
        {error !== null ? (
          <div id="pairing-error" className="hint" role="alert" data-testid="pairing-error">
            {errorLine(t, error, retryAfterSeconds)}
          </div>
        ) : null}
      </div>
      <div className="ft">
        <button type="button" className="btn primary" data-testid="pairing-ok" disabled={!ready} onClick={onPair}>
          {t('pairing.confirm')}
        </button>
      </div>
    </dialog>
  );
}

// The screen with its own state: pair() posts the code, onPaired gets the token.
export interface PairingScreenProps {
  readonly t: T;
  readonly initialError: string | null;
  readonly pair: (
    code: string,
    name: string,
  ) => Promise<{ ok: true; token: string } | { ok: false; code: string; retryAfterSeconds?: number }>;
  readonly onPaired: (token: string) => void;
}

export function PairingScreen({ t, initialError, pair, onPaired }: PairingScreenProps) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [wait, setWait] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  // Opened as a modal each time the screen is mounted: on load, and when it
  // comes back after a revoke.
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open && typeof element.showModal === 'function') element.showModal();
    field.current?.focus();
  }, []);
  // Tab with the focus on the page (after a click on the scrim) enters the
  // dialog: the capture phase, before the shell's own Tab binding.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const element = dialog.current;
      if (event.key !== 'Tab' || event.isComposing || !element || element.contains(event.target as Node | null)) return;
      const ring = pairingRing(element);
      event.preventDefault();
      event.stopPropagation();
      (event.shiftKey ? ring[ring.length - 1] : ring[0])?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // A refusal gives the fields back: the disabled field lost the focus, and
  // the code is the thing to type again.
  const answered = useRef(false);
  useEffect(() => {
    if (busy) {
      answered.current = true;
    } else if (answered.current) {
      answered.current = false;
      field.current?.focus();
      field.current?.select();
    }
  }, [busy]);
  const submit = () => {
    setBusy(true);
    void pair(code, name).then((result) => {
      setBusy(false);
      if (result.ok) {
        onPaired(result.token);
      } else {
        setError(result.code);
        setWait(result.retryAfterSeconds ?? null);
      }
    });
  };
  return (
    <PairingScreenView
      t={t}
      code={code}
      name={name}
      busy={busy}
      error={error}
      retryAfterSeconds={wait}
      dialogRef={dialog}
      codeRef={field}
      onCode={(next) => {
        setCode(next);
        setError(null);
        setWait(null);
      }}
      onName={setName}
      onPair={submit}
    />
  );
}

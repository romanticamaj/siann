// The pairing screen of the served UI (m7-lan-mode; protocol-lan-v0.md,
// Pairing): in the shared dialog chrome (.dlg, .frow, .input, .hint, .btn),
// the code shown on the engine's machine and a name for this device, then
// POST /v0/pair. No new token and no new CSS. index.tsx owns the state and
// shows it only in a plain https tab with no stored token, or after
// invalid_token.

import { useState } from 'react';

import type { T } from '../i18n/t';
import type { PairingError } from './lan-endpoint';
import { dialogKeyDown } from './dialog-keys';

export interface PairingScreenViewProps {
  readonly t: T;
  readonly code: string;
  readonly name: string;
  readonly busy: boolean;
  readonly error: PairingError | string | null;
  readonly onCode: (code: string) => void;
  readonly onName: (name: string) => void;
  readonly onPair: () => void;
}

function errorLine(t: T, error: string): string {
  switch (error) {
    case 'rate_limited':
      return t('pairing.error.rateLimited');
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

export function PairingScreenView({ t, code, name, busy, error, onCode, onName, onPair }: PairingScreenViewProps) {
  const ready = !busy && code.trim() !== '';
  return (
    <dialog
      open
      className="dlg"
      data-testid="pairing-screen"
      aria-labelledby="pairing-title"
      onKeyDown={(event) => {
        dialogKeyDown(event, () => {}, () => {
          if (ready) onPair();
        });
      }}
    >
      <h3 id="pairing-title">{t('pairing.title')}</h3>
      <div className="bd">
        <div className="hint">{t('pairing.intro')}</div>
        <div className="frow">
          <span id="pairing-code-label">{t('pairing.code')}</span>
          <div>
            <input
              type="text"
              className={`input${error !== null ? ' bad' : ''}`}
              data-testid="pairing-code"
              aria-labelledby="pairing-code-label"
              aria-invalid={error !== null}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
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
              value={name}
              onChange={(event) => onName(event.target.value)}
            />
          </div>
        </div>
        {error !== null ? (
          <div className="hint" role="alert" data-testid="pairing-error">
            {errorLine(t, error)}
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
  readonly pair: (code: string, name: string) => Promise<{ ok: true; token: string } | { ok: false; code: string }>;
  readonly onPaired: (token: string) => void;
}

export function PairingScreen({ t, initialError, pair, onPaired }: PairingScreenProps) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const submit = () => {
    setBusy(true);
    void pair(code, name).then((result) => {
      setBusy(false);
      if (result.ok) onPaired(result.token);
      else setError(result.code);
    });
  };
  return (
    <PairingScreenView
      t={t}
      code={code}
      name={name}
      busy={busy}
      error={error}
      onCode={(next) => {
        setCode(next);
        setError(null);
      }}
      onName={setName}
      onPair={submit}
    />
  );
}

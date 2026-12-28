// How to connect an AI assistant (m5c-ui-plans; the mix-ai mockup's plans-a
// D; UI redesign 11.1, "No agent"), in place of the agent row and the plans
// while no agent is connected, styled by shell.css under the Plans tab
// (.empty, .code, .btn.small):
//
//   .empty  h3 (No AI assistant connected), the sentence, ol > three li (the
//           second with span.code, the address, and the Copy connection
//           settings button), the warning (span.warn)
//
// The address is http://127.0.0.1:<port>/v0/mcp, the engine's port. The key is
// never drawn and never reaches the renderer (decided by the maintainer,
// 2026-12-25): Copy asks the main process (the preload's copyAgentConnection,
// passed down from index.tsx), which writes the MCP client configuration to the clipboard and answers
// true or false; the button's line says which.

import { useState } from 'react';

import { useT } from '../i18n/t';

export interface ConnectBlockProps {
  // The engine's port, null while it is not known.
  readonly port: number | null;
  // The main process's copy; absent outside the shell (no bridge).
  readonly copy?: (() => Promise<boolean>) | null;
  // The answer to show (tests).
  readonly copied?: boolean | null;
}

export function mcpAddress(port: number): string {
  return `http://127.0.0.1:${port}/v0/mcp`;
}

export function ConnectBlock({ port, copy = null, copied: initial = null }: ConnectBlockProps) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(initial);
  const press = () => {
    if (!copy) return;
    void copy().then(
      (ok) => setCopied(ok),
      () => setCopied(false),
    );
  };
  return (
    <div className="empty" data-testid="agent-connect">
      <h3>{t('connect.title')}</h3>
      {t('connect.body')}
      <ol>
        <li>{t('connect.step1')}</li>
        <li>
          {t('connect.step2')}
          {port !== null ? (
            <span className="code" data-testid="agent-connect-address">
              {mcpAddress(port)}
            </span>
          ) : null}
          {copy ? (
            <button type="button" className="btn small" data-testid="agent-connect-copy" disabled={port === null} onClick={press}>
              {t('connect.copy')}
            </button>
          ) : null}
          {copied !== null ? (
            <span className="copied" role="status" data-testid="agent-connect-copied" data-ok={String(copied)}>
              {t(copied ? 'connect.copied' : 'connect.copyFailed')}
            </span>
          ) : null}
        </li>
        <li>{t('connect.step3')}</li>
      </ol>
      <span className="warn">{t('connect.warning')}</span>
    </div>
  );
}

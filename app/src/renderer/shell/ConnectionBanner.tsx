// The disconnect banner (m5c-ui-feedback-window; UI redesign 11.1, "The
// disconnect banner"; mix-ai mockup feedback-a): "The audio engine stopped
// responding", then in the shell a countdown in whole seconds to the
// supervisor's next launch while that wait is 1 s or more, else
// "restarting", and the give-up; a plain browser tab has no countdown. Then
// what was lost (model/loss-report.ts). Retry is always there: the shell
// launches now, a plain tab's client reconnects now. Details opens About's
// diagnostics.

import { useEffect, useState } from 'react';

import type { EngineState } from '../../main/supervisor';
import { useT } from '../i18n/t';
import type { EngineStateSnapshot } from '../model/engine-state';
import { lossSentence, type LossWitness } from '../model/loss-report';

export type BannerStatus =
  | { readonly kind: 'countdown'; readonly seconds: number }
  | { readonly kind: 'restarting' }
  | { readonly kind: 'gaveUp' }
  | { readonly kind: 'reconnecting' };

// The banner's line from the shell's state (null in a plain tab), the time it
// arrived and now, on one clock.
export function bannerStatus(state: { readonly kind: EngineState['kind']; readonly inMs?: number; readonly attempt?: number } | null, receivedAt: number, now: number): BannerStatus {
  if (state === null) return { kind: 'reconnecting' };
  if (state.kind === 'gave-up') return { kind: 'gaveUp' };
  if (state.kind === 'restarting' && state.inMs !== undefined) {
    const remaining = state.inMs - (now - receivedAt);
    if (remaining >= 1000) return { kind: 'countdown', seconds: Math.ceil(remaining / 1000) };
  }
  return { kind: 'restarting' };
}

export function retryAction(bridge: { retry(): void } | null, client: { reconnectNow(): void }): () => void {
  return () => (bridge ? bridge.retry() : client.reconnectNow());
}

const MARK = '\u0000';

export interface ConnectionBannerViewProps {
  readonly status: BannerStatus;
  readonly loss: LossWitness;
  readonly onRetry: () => void;
  readonly onDetails: () => void;
}

export function ConnectionBannerView({ status, loss, onRetry, onDetails }: ConnectionBannerViewProps) {
  const t = useT();
  let line;
  if (status.kind === 'countdown') {
    const [before, after] = t('banner.engine.countdown', { seconds: MARK }).split(MARK);
    line = (
      <>
        {before}
        <span className="num" data-testid="connection-banner-seconds">
          {status.seconds}
        </span>
        {after}
      </>
    );
  } else {
    line = t(status.kind === 'gaveUp' ? 'banner.engine.gaveUp' : status.kind === 'reconnecting' ? 'banner.engine.reconnecting' : 'banner.engine.restarting');
  }
  return (
    <div className="connection-banner" data-testid="connection-banner" role="status">
      {status.kind === 'gaveUp' ? null : <span className="spin" aria-hidden="true" />}
      <span className="tx">
        <b data-testid="connection-banner-title">{t('banner.engine.title')}</b>
        <span data-testid="connection-banner-line">
          {line} {lossSentence(loss, t)}
        </span>
      </span>
      <span className="sp" />
      <button type="button" className="btn small" data-testid="connection-retry" onClick={onRetry}>
        {t('banner.engine.retry')}
      </button>
      <button type="button" className="btn small" data-testid="connection-details" onClick={onDetails}>
        {t('banner.engine.details')}
      </button>
    </div>
  );
}

export interface ConnectionBannerProps {
  // The shell's restart state; null in a plain tab.
  readonly engine: EngineStateSnapshot | null;
  readonly loss: LossWitness;
  readonly now?: () => number;
  readonly onRetry: () => void;
  readonly onDetails: () => void;
}

// The banner with its countdown ticking on `now`.
export function ConnectionBanner({ engine, loss, now = Date.now, onRetry, onDetails }: ConnectionBannerProps) {
  const [, tick] = useState(0);
  const status = bannerStatus(engine ? engine.state : null, engine?.receivedAt ?? 0, now());
  const counting = status.kind === 'countdown';
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [counting, engine]);
  return <ConnectionBannerView status={status} loss={loss} onRetry={onRetry} onDetails={onDetails} />;
}

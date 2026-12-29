// The disconnect banner (m5c-ui-feedback-window; UI redesign 11.1; mix-ai
// mockup feedback-a): "The audio engine stopped responding", then in the shell
// a countdown in whole seconds to the supervisor's next launch (from the
// state's inMs on an injected clock), "restarting" under 1 s, and the give-up;
// in a plain tab no countdown. The sentence of what was lost follows. Retry is
// always there: the shell's bridge, or the client's reconnectNow() in a plain
// tab; Details opens About.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { bannerStatus, ConnectionBannerView, retryAction } from '../../src/renderer/shell/ConnectionBanner';
import { NOTHING_IN_FLIGHT } from '../../src/renderer/model/loss-report';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const AT = 1_000_000;

test('the countdown is whole seconds from inMs on the injected clock, then restarting under 1 s', () => {
  const restarting = { kind: 'restarting', inMs: 8000, attempt: 4 } as const;
  assert.deepEqual(bannerStatus(restarting, AT, AT), { kind: 'countdown', seconds: 8 });
  assert.deepEqual(bannerStatus(restarting, AT, AT + 1), { kind: 'countdown', seconds: 8 });
  assert.deepEqual(bannerStatus(restarting, AT, AT + 1000), { kind: 'countdown', seconds: 7 });
  assert.deepEqual(bannerStatus(restarting, AT, AT + 6999), { kind: 'countdown', seconds: 2 });
  assert.deepEqual(bannerStatus(restarting, AT, AT + 7000), { kind: 'countdown', seconds: 1 });
  assert.deepEqual(bannerStatus(restarting, AT, AT + 7001), { kind: 'restarting' });
  // A first restart (250 ms) never counts.
  assert.deepEqual(bannerStatus({ kind: 'restarting', inMs: 250, attempt: 1 }, AT, AT), { kind: 'restarting' });
  assert.deepEqual(bannerStatus({ kind: 'launching' }, AT, AT), { kind: 'restarting' });
  assert.deepEqual(bannerStatus({ kind: 'running' }, AT, AT), { kind: 'restarting' });
  assert.deepEqual(bannerStatus({ kind: 'gave-up' }, AT, AT), { kind: 'gaveUp' });
  // A plain tab has no shell state: no countdown.
  assert.deepEqual(bannerStatus(null, AT, AT), { kind: 'reconnecting' });
});

test('the banner is the mockup\'s: the title, the status and the loss sentence, Retry and Details', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    const t = translator(locale);
    const html = renderToStaticMarkup(
      <ConnectionBannerView status={{ kind: 'countdown', seconds: 9 }} loss={NOTHING_IN_FLIGHT} onRetry={() => undefined} onDetails={() => undefined} />,
    );
    // The mix-ai mockup's div.banner (feedback-a), not an app-only class (fix round 2).
    assert.match(html, /^<div class="banner" data-testid="connection-banner" role="status">/);
    assert.ok(html.includes('<span class="spin" aria-hidden="true"></span>'));
    assert.ok(html.includes(`<b data-testid="connection-banner-title">${t('banner.engine.title')}</b>`));
    assert.ok(html.replace(/<[^>]+>/g, '').includes(t('banner.engine.countdown', { seconds: 9 })), html);
    assert.ok(html.includes('<span class="num" data-testid="connection-banner-seconds">9</span>'), html);
    assert.ok(html.includes(t('banner.lost.kept')));
    assert.match(html, /<span class="sp"><\/span><button type="button" class="btn small" data-testid="connection-retry">[^<]+<\/button><button type="button" class="btn small" data-testid="connection-details">[^<]+<\/button><\/div>$/);
    assert.ok(html.includes(`>${t('banner.engine.retry')}<`));
    assert.ok(html.includes(`>${t('banner.engine.details')}<`));
  }
  assert.equal(translator('en')('banner.engine.title'), 'The audio engine stopped responding');
  assert.equal(translator('zh-Hant')('banner.engine.title'), '音訊引擎停止回應');
  assert.equal(translator('zh-Hans')('banner.engine.title'), '音频引擎停止响应');
});

test('restarting, given up and a plain tab\'s reconnecting each have their words, never a countdown number', () => {
  installLocaleStore(fixedLocale('en'));
  const t = translator('en');
  for (const [status, key] of [
    [{ kind: 'restarting' }, 'banner.engine.restarting'],
    [{ kind: 'gaveUp' }, 'banner.engine.gaveUp'],
    [{ kind: 'reconnecting' }, 'banner.engine.reconnecting'],
  ] as const) {
    const html = renderToStaticMarkup(<ConnectionBannerView status={status} loss={{ ...NOTHING_IN_FLIGHT, recording: true }} onRetry={() => undefined} onDetails={() => undefined} />);
    assert.ok(html.includes(t(key)), key);
    assert.ok(!html.includes('connection-banner-seconds'));
    assert.ok(html.includes(t('banner.lost.recording')));
    assert.ok(html.includes('data-testid="connection-retry"'), 'Retry is always there');
  }
  // The spinner stops once the shell has given up.
  const gaveUp = renderToStaticMarkup(<ConnectionBannerView status={{ kind: 'gaveUp' }} loss={NOTHING_IN_FLIGHT} onRetry={() => undefined} onDetails={() => undefined} />);
  assert.ok(!gaveUp.includes('class="spin"'));
});

test('Retry asks the shell to launch now, or a plain tab\'s client to reconnect now', () => {
  const calls: string[] = [];
  const bridge = { retry: () => void calls.push('bridge') };
  const client = { reconnectNow: () => void calls.push('client') };
  retryAction(bridge, client)();
  retryAction(null, client)();
  assert.deepEqual(calls, ['bridge', 'client']);
});

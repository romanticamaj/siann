// The renderer in a plain tab (m7-lan-mode; docs/schemas/protocol-lan-v0.md,
// Served UI): with no preload bridge on an https page, the endpoint is the
// page's own origin and the credential the stored LAN client token; without a
// token, or after invalid_token, the pairing screen; an http page keeps the
// disconnected state of a plain tab. The pairing request and its answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { translator } from '../../src/renderer/i18n/t';
import { endpointUrl } from '../../src/renderer/model/session-client';
import {
  LAN_TOKEN_KEY,
  forgetLanToken,
  lanEndpoint,
  lanStart,
  pairWithEngine,
  storeLanToken,
  type TokenStore,
} from '../../src/renderer/shell/lan-endpoint';
import { PairingScreenView } from '../../src/renderer/shell/PairingScreen';

function memoryStore(initial: Record<string, string> = {}): TokenStore & { items: Map<string, string> } {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

const HTTPS = { protocol: 'https:', host: 'studio-pc:49152', port: '49152' };

test('with the bridge the shell endpoint is used, whatever the page', () => {
  assert.deepEqual(lanStart(true, HTTPS, memoryStore({ [LAN_TOKEN_KEY]: 'abc' })), { kind: 'shell' });
});

test('an https page without the bridge connects to its own origin with the stored token', () => {
  const start = lanStart(false, HTTPS, memoryStore({ [LAN_TOKEN_KEY]: 'abc' }));
  assert.equal(start.kind, 'connect');
  if (start.kind !== 'connect') return;
  assert.deepEqual(start.endpoint, { port: 49152, token: 'abc', origin: 'https://studio-pc:49152' });
  assert.equal(endpointUrl(start.endpoint, '/', 'ws'), 'wss://studio-pc:49152/');
  assert.equal(endpointUrl(start.endpoint, '/v1/realtime', 'ws'), 'wss://studio-pc:49152/v1/realtime');
  assert.equal(endpointUrl(start.endpoint, '/v0/peaks/ab', 'http'), 'https://studio-pc:49152/v0/peaks/ab');
  // The default https port.
  const bare = lanEndpoint({ protocol: 'https:', host: 'studio-pc', port: '' }, 't');
  assert.equal(bare.port, 443);
  assert.equal(endpointUrl(bare, '/', 'ws'), 'wss://studio-pc/');
});

test('the shell endpoint keeps the loopback ws and http URLs', () => {
  assert.equal(endpointUrl({ port: 4100, token: 't' }, '/', 'ws'), 'ws://127.0.0.1:4100/');
  assert.equal(endpointUrl({ port: 4100, token: 't' }, '/v0/peaks/ab', 'http'), 'http://127.0.0.1:4100/v0/peaks/ab');
});

test('an https page with no token, or no storage, shows the pairing screen', () => {
  assert.deepEqual(lanStart(false, HTTPS, memoryStore()), { kind: 'pair' });
  assert.deepEqual(lanStart(false, HTTPS, null), { kind: 'pair' });
});

test('an http page without the bridge keeps the disconnected state', () => {
  const page = { protocol: 'http:', host: '127.0.0.1:8080', port: '8080' };
  assert.deepEqual(lanStart(false, page, memoryStore({ [LAN_TOKEN_KEY]: 'abc' })), { kind: 'disconnected' });
});

test('the token is stored, and forgotten after invalid_token', () => {
  const store = memoryStore();
  storeLanToken(store, 'tok');
  assert.equal(store.items.get(LAN_TOKEN_KEY), 'tok');
  forgetLanToken(store);
  assert.equal(store.items.has(LAN_TOKEN_KEY), false);
  assert.deepEqual(lanStart(false, HTTPS, store), { kind: 'pair' });
  // A storage that throws (private mode) is no storage.
  const broken: TokenStore = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
    removeItem: () => {
      throw new Error('denied');
    },
  };
  assert.deepEqual(lanStart(false, HTTPS, broken), { kind: 'pair' });
  storeLanToken(broken, 'x');
  forgetLanToken(broken);
});

test('pairing posts the code and the name to /v0/pair on the page origin and returns the token', async () => {
  const asked: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
  const answer = (status: number, body: unknown) => async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    asked.push({ url, init });
    return { status, json: async () => body };
  };
  const ok = await pairWithEngine(answer(200, { ok: true, clientId: 'lan_1', token: 'tok', scope: 'operate', name: 'Pad' }), HTTPS, ' 7k3m-q2xd ', 'Pad');
  assert.deepEqual(ok, { ok: true, token: 'tok', scope: 'operate' });
  assert.equal(asked[0]!.url, 'https://studio-pc:49152/v0/pair');
  assert.equal(asked[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(asked[0]!.init.body), { code: '7k3m-q2xd', name: 'Pad' });
  // No name: the member is left out.
  await pairWithEngine(answer(200, { ok: true, token: 't', scope: 'read_only' }), HTTPS, 'AAAA-BBBB', '  ');
  assert.deepEqual(JSON.parse(asked[1]!.init.body), { code: 'AAAA-BBBB' });

  for (const [status, code] of [
    [403, 'pairing_failed'],
    [429, 'rate_limited'],
    [403, 'lan_client_limit'],
    [400, 'bad_request'],
  ] as const) {
    const failed = await pairWithEngine(answer(status, { ok: false, error: { code, message: 'x' } }), HTTPS, 'AAAA-BBBB', '');
    assert.deepEqual(failed, { ok: false, code });
  }
  const unreachable = await pairWithEngine(async () => {
    throw new Error('offline');
  }, HTTPS, 'AAAA-BBBB', '');
  assert.deepEqual(unreachable, { ok: false, code: 'unreachable' });
});

test('the pairing screen: the code, the device name, its refusals, in the shared dialog chrome', () => {
  const nothing = () => {};
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    const html = renderToStaticMarkup(
      <PairingScreenView t={t} code="" name="" busy={false} error={null} onCode={nothing} onName={nothing} onPair={nothing} />,
    );
    assert.match(html, /class="dlg"/);
    assert.match(html, /data-testid="pairing-code"/);
    assert.match(html, /data-testid="pairing-name"/);
    assert.match(html, new RegExp(t('pairing.title')));
    // Nothing typed: the button waits.
    assert.match(html, /data-testid="pairing-ok"[^>]*disabled=""/);
    for (const code of ['pairing_failed', 'rate_limited', 'lan_client_limit', 'unreachable', 'invalid_token']) {
      const refused = renderToStaticMarkup(
        <PairingScreenView t={t} code="AAAA-BBBB" name="" busy={false} error={code} onCode={nothing} onName={nothing} onPair={nothing} />,
      );
      assert.match(refused, /role="alert"/, `${locale} ${code}`);
      assert.doesNotMatch(refused, /pairing_failed|rate_limited|lan_client_limit|unreachable|invalid_token/);
    }
  }
});

// LAN mode in a browser (m7-lan-mode; docs/schemas/protocol-lan-v0.md):
// Playwright's own Chromium opens the served UI of a real siann-engine
// (SIANN_ENGINE_EXE) started with --lan --lan-host 127.0.0.1 --ui-dir
// dist/lan --device fake. The page's origin is one the ready line names; the
// browser maps its host name to 127.0.0.1 (--host-resolver-rules) and accepts
// the engine's self-signed certificate for this context only
// (ignoreHTTPSErrors): nothing is added to any trust store, and the
// certificate lives in a temporary --lan-state. The paths: the pairing screen,
// a refused code, pairing with the bootstrap code, the connected shell, a
// reload with the stored token, a revoke from the loopback UI credential
// taking the page back to the pairing screen, pairing again with a new code
// (operate); with that tab still open, a second context paired read_only shows
// the same session (the session name and the track headers of a track the
// loopback UI added) without the transport bar its scope denies, and its
// transport.play is refused with scope_denied while the first tab's play
// button starts the transport (engine.status playing);
// and the pairing screen's controls fit in en, zh-Hant and zh-Hans. Runs in
// the Playwright project "chromium". Waits are condition waits, never sleeps.

import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';

import { translator } from '../../src/renderer/i18n/t';
import { APP_DIR, exeFromEnv } from './support/seed';

const UI_DIR = path.join(APP_DIR, 'dist', 'lan');

interface Ready {
  readonly port: number;
  readonly token: string;
  readonly lan: { readonly port: number; readonly origins: readonly string[]; readonly fingerprint: string; readonly pairingCode?: string };
}

let scratch = '';
let engine: ChildProcess | null = null;
let ready: Ready;
let origin = '';
let browser: Browser;

function readyLine(child: ChildProcess): Promise<Ready> {
  return new Promise((resolve, reject) => {
    const lines = readline.createInterface({ input: child.stdout! });
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    lines.once('line', (line) => resolve(JSON.parse(line) as Ready));
    child.once('exit', (code) => reject(new Error(`siann-engine exited ${code} before its ready line: ${stderr}`)));
  });
}

// One request over the loopback listener with the UI token.
async function loopback(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const socket = new WebSocket(`ws://127.0.0.1:${ready.port}/`);
  try {
    const replies: Record<string, unknown>[] = [];
    let wake: (() => void) | null = null;
    socket.onmessage = (event) => {
      replies.push(JSON.parse(String(event.data)) as Record<string, unknown>);
      wake?.();
    };
    const next = async (): Promise<Record<string, unknown>> => {
      while (replies.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      return replies.shift()!;
    };
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('the loopback listener refused the socket'));
    });
    socket.send(JSON.stringify({ type: 'auth', token: ready.token }));
    const auth = await next();
    if (auth.ok !== true) throw new Error(`auth: ${JSON.stringify(auth)}`);
    socket.send(JSON.stringify({ requestId: `lan-e2e-${method}-${Date.now()}`, sessionId: auth.sessionId, method, params }));
    const reply = await next();
    if (reply.ok !== true) throw new Error(`${method}: ${JSON.stringify(reply)}`);
    return reply.result as Record<string, unknown>;
  } finally {
    socket.close();
  }
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(UI_DIR, 'index.html'))) throw new Error(`${UI_DIR} is missing: run npm run build first`);
  const exe = exeFromEnv('SIANN_ENGINE_EXE');
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-lan-e2e-'));
  const child = spawn(
    exe,
    ['--session', path.join(scratch, 'Song.siann'), '--port', '0', '--device', 'fake',
      '--lan', '--lan-state', path.join(scratch, 'lan-state'), '--lan-host', '127.0.0.1', '--ui-dir', UI_DIR],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  engine = child;
  ready = await readyLine(child);
  // A host name the certificate names (an address of this machine would not reach the 127.0.0.1 listener).
  const named = ready.lan.origins.find((candidate) => !/^https:\/\/(\d+\.\d+\.\d+\.\d+|\[)/.test(candidate));
  if (!named) throw new Error(`no host-name origin in ${ready.lan.origins.join(', ')}`);
  origin = named;
  const host = new URL(origin).hostname;
  browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`] });
});

test.afterAll(async () => {
  await browser?.close();
  if (engine && engine.exitCode === null) {
    const exited = new Promise((resolve) => engine!.once('exit', resolve));
    engine.stdin?.end();
    engine.kill();
    await exited;
  }
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
});

async function open(locale = 'en-US'): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale, viewport: { width: 1024, height: 700 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(`${origin}/`);
  return { context, page, errors };
}

// What a tab shows of the session: its name and its track headers, in order.
async function shown(page: Page): Promise<{ name: string | null; tracks: (string | null)[] }> {
  return {
    name: await page.getByTestId('session-name').getAttribute('data-name'),
    tracks: await page.locator('[data-part-item=track]').evaluateAll((heads) => heads.map((head) => head.getAttribute('data-testid'))),
  };
}

test('pairing, the connected shell, a reload, a revoke, pairing again and a read_only second context', async () => {
  const code = ready.lan.pairingCode;
  if (!code) throw new Error('the first --lan start names a bootstrap code');
  // A track the loopback UI adds: both LAN tabs must show it.
  await loopback('command.execute', { commands: [{ op: 'track.add', trackId: 'trk_lan', name: 'Lan Bass', channels: 2 }] });
  const { context, page, errors } = await open();
  // No stored token: the pairing screen over the disconnected shell.
  await expect(page.getByTestId('pairing-screen')).toBeVisible();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'disconnected');
  // The engine's policy is the header; the bundle carries none of its own.
  // (Asked from the page: the browser resolves the host name, Node would not.)
  const headers = await page.evaluate(async () => {
    const response = await fetch('/', { cache: 'no-store' });
    return { csp: response.headers.get('content-security-policy'), nosniff: response.headers.get('x-content-type-options') };
  });
  expect(headers.csp).toContain(`connect-src 'self' wss://${new URL(origin).host}`);
  expect(headers.nosniff).toBe('nosniff');

  // A wrong code is refused in words, and nothing is stored.
  await page.getByTestId('pairing-code').fill('AAAA-AAAA');
  await page.getByTestId('pairing-ok').click();
  await expect(page.getByTestId('pairing-error')).toHaveText(translator('en')('pairing.error.failed'));
  expect(await page.evaluate(() => localStorage.getItem('siann.lan.token'))).toBeNull();

  // The bootstrap code pairs with approve, and the shell connects over wss.
  await page.getByTestId('pairing-code').fill(code.toLowerCase());
  await page.getByTestId('pairing-name').fill('Tablet');
  await page.getByTestId('pairing-ok').click();
  await expect(page.getByTestId('pairing-screen')).toHaveCount(0);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('connection-banner')).toHaveCount(0);
  // It shows the session: the track the loopback UI added, and the transport bar approve may use.
  await expect(page.getByTestId('track-header-trk_lan')).toBeVisible();
  await expect(page.getByTestId('transport-play')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('siann.lan.token'));
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  const listed = (await loopback('lan.clients')).clients as { clientId: string; name: string; scope: string; connected: boolean }[];
  expect(listed.map(({ name, scope }) => ({ name, scope }))).toEqual([{ name: 'Tablet', scope: 'approve' }]);

  // A reload connects with the stored token, with no pairing screen.
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('pairing-screen')).toHaveCount(0);

  // Revoked from the loopback UI credential: the socket closes, the next auth
  // is invalid_token, the token is forgotten and the pairing screen says why.
  await loopback('lan.revoke', { clientId: listed[0]!.clientId });
  await expect(page.getByTestId('pairing-screen')).toBeVisible();
  await expect(page.getByTestId('pairing-error')).toHaveText(translator('en')('pairing.error.revoked'));
  expect(await page.evaluate(() => localStorage.getItem('siann.lan.token'))).toBeNull();

  // A code from the UI pairs again, at the scope it was made for.
  const started = await loopback('lan.pairing_start', { scope: 'operate', name: 'Tablet 2' });
  await page.getByTestId('pairing-code').fill(String(started.code));
  await page.getByTestId('pairing-ok').click();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const again = (await loopback('lan.clients')).clients as { name: string; scope: string }[];
  expect(again.map(({ name, scope }) => ({ name, scope }))).toEqual([{ name: 'Tablet 2', scope: 'operate' }]);
  await expect(page.getByTestId('track-header-trk_lan')).toBeVisible();
  await expect(page.getByTestId('transport-play')).toBeVisible();

  // With the operate tab still open, a read_only device connects in a second
  // context and shows the same session.
  const viewer = await open();
  const readOnly = await loopback('lan.pairing_start', { scope: 'read_only', name: 'Viewer' });
  await viewer.page.getByTestId('pairing-code').fill(String(readOnly.code));
  await viewer.page.getByTestId('pairing-ok').click();
  await expect(viewer.page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(viewer.page.getByTestId('track-header-trk_lan')).toBeVisible();
  const first = await shown(page);
  expect(first.name).toBeTruthy();
  expect(first.tracks).toContain('track-header-trk_lan');
  expect(await shown(viewer.page)).toEqual(first);
  const clients = (await loopback('lan.clients')).clients as { name: string; scope: string; connected: boolean }[];
  expect(clients.map(({ name, scope, connected }) => ({ name, scope, connected }))).toEqual([
    { name: 'Tablet 2', scope: 'operate', connected: true },
    { name: 'Viewer', scope: 'read_only', connected: true },
  ]);
  // The renderer hides what read_only denies: no transport bar in the viewer.
  await expect(viewer.page.getByTestId('transport-play')).toHaveCount(0);
  expect((await loopback('engine.status')).playing).toBe(false);

  // The viewer's play request is refused; the transport does not move.
  const refused = await viewer.page.evaluate(
    () =>
      new Promise<unknown>((resolve) => {
        const socket = new WebSocket(`wss://${location.host}/`);
        socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', token: localStorage.getItem('siann.lan.token') }));
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type?: string; sessionId?: string; requestId?: string; error?: { code?: string } };
          if (message.type === 'auth') {
            socket.send(JSON.stringify({ requestId: 'lan-e2e-play', sessionId: message.sessionId, method: 'transport.play', params: {} }));
          } else if (message.requestId === 'lan-e2e-play') {
            socket.close();
            resolve(message.error?.code ?? 'ok');
          }
        };
      }),
  );
  expect(refused).toBe('scope_denied');
  expect((await loopback('engine.status')).playing).toBe(false);

  // The operate tab's play starts the transport.
  await page.getByTestId('transport-play').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await loopback('engine.status')).playing).toBe(true);
  await page.getByTestId('transport-play').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await loopback('engine.status')).playing).toBe(false);
  expect(errors).toEqual([]);
  expect(viewer.errors).toEqual([]);
  await viewer.context.close();
  await context.close();
});

test('the pairing screen fits in en, zh-Hant and zh-Hans', async () => {
  for (const locale of ['en-US', 'zh-TW', 'zh-CN']) {
    const { context, page } = await open(locale);
    await expect(page.getByTestId('pairing-screen')).toBeVisible();
    // Every label, field, hint and button is no wider inside than it is shown,
    // and a button keeps its label on one line.
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid=pairing-screen] :is(h3, span, input, .hint, button)')]
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map((element) => `${element.tagName}.${element.className}: ${element.textContent}`),
    );
    expect(overflow, locale).toEqual([]);
    const button = page.getByTestId('pairing-ok');
    const lineHeight = await button.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight) || 16);
    const height = await button.evaluate((element) => element.getBoundingClientRect().height);
    expect(height, locale).toBeLessThan(lineHeight * 2 + 12);
    await context.close();
  }
});

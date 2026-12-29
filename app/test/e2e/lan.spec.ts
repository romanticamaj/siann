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

interface Screen {
  readonly width: number;
  readonly height: number;
  // A phone: Chromium's mobile emulation and touch.
  readonly phone?: boolean;
}
const DESKTOP: Screen = { width: 1024, height: 700 };

async function open(locale = 'en-US', screen: Screen = DESKTOP): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale,
    viewport: { width: screen.width, height: screen.height },
    ...(screen.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(`${origin}/`);
  return { context, page, errors };
}

// The whole of each control is inside the window: toBeVisible is not enough,
// a dialog below the fold of a page that cannot scroll is "visible" too.
async function expectInWindow(page: Page, label: string, testIds: readonly string[]): Promise<void> {
  const size = page.viewportSize()!;
  for (const testId of testIds) {
    const box = await page.getByTestId(testId).boundingBox();
    expect(box, `${label} ${testId}`).not.toBeNull();
    expect(box!.x, `${label} ${testId} left`).toBeGreaterThanOrEqual(0);
    expect(box!.y, `${label} ${testId} top`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${label} ${testId} right`).toBeLessThanOrEqual(size.width);
    expect(box!.y + box!.height, `${label} ${testId} bottom`).toBeLessThanOrEqual(size.height);
    expect(box!.width * box!.height, `${label} ${testId} area`).toBeGreaterThan(0);
  }
}
const PAIRING_PARTS = ['pairing-screen', 'pairing-intro', 'pairing-code', 'pairing-name', 'pairing-fingerprint', 'pairing-ok'];

// The data-testid of the focused element, or its tag.
function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.dataset.testid ?? active?.tagName ?? 'none';
  });
}

// Review screenshots, only with SIANN_LAN_SHOTS=<folder> (never committed).
const SHOTS = process.env.SIANN_LAN_SHOTS ?? '';
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === '') return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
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
  // The screen that came back is the modal again, in the window, with the code field focused.
  await expect(page.getByTestId('pairing-code')).toBeFocused();
  await expectInWindow(page, 'after a revoke', [...PAIRING_PARTS, 'pairing-error']);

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
    // All of it is inside the window, the Connect button's bottom edge included.
    await expectInWindow(page, locale, PAIRING_PARTS);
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

test('the pairing screen opens as a modal inside the window, with the code field focused', async () => {
  const { context, page, errors } = await open();
  await expect(page.getByTestId('pairing-screen')).toBeVisible();
  await expectInWindow(page, 'as loaded', PAIRING_PARTS);
  // A modal: centred by the browser, over a scrim, with the shell behind it inert.
  expect(await page.getByTestId('pairing-screen').evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
  const box = (await page.getByTestId('pairing-screen').boundingBox())!;
  const size = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThanOrEqual(1);
  // The shell under it takes no click: the point of a shell control answers with the dialog's scrim.
  const under = await page.evaluate(() => {
    const control = document.querySelector<HTMLElement>('#root button');
    if (!control) return 'no shell control';
    const rect = control.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit !== null && control.contains(hit) ? 'the shell control' : 'not the shell';
  });
  expect(under).toBe('not the shell');
  // Typing works at once.
  await expect(page.getByTestId('pairing-code')).toBeFocused();
  await page.keyboard.type('ab12');
  await expect(page.getByTestId('pairing-code')).toHaveValue('ab12');
  // Escape does not dismiss it: there is nothing behind it to use.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pairing-screen')).toBeVisible();
  expect(await page.getByTestId('pairing-screen').evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
  expect(errors).toEqual([]);
  await context.close();
});

test('Tab and Shift+Tab stay inside the pairing dialog, from the page too', async () => {
  const { context, page, errors } = await open();
  await expect(page.getByTestId('pairing-code')).toBeFocused();
  await page.getByTestId('pairing-code').fill('AAAA-AAAA');
  const ring = ['pairing-code', 'pairing-name', 'pairing-ok'];
  // Twice round, forward: the window's Tab binding (focus.next) moves nothing in the shell.
  for (let step = 1; step <= 6; step += 1) {
    await page.keyboard.press('Tab');
    expect(await focused(page), `Tab ${step}`).toBe(ring[step % 3]);
  }
  for (let step = 1; step <= 6; step += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page), `Shift+Tab ${step}`).toBe(ring[(300 - step) % 3]);
  }
  // With the focus on the page (a click on the scrim), Tab enters the dialog and not the shell.
  await page.mouse.click(3, 3);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Tab');
  expect(ring).toContain(await focused(page));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Shift+Tab');
  expect(ring).toContain(await focused(page));
  expect(errors).toEqual([]);
  await context.close();
});

test('the pairing screen fits a phone: 390x844 with mobile emulation, and 320x568', async () => {
  const screens: readonly Screen[] = [
    { width: 390, height: 844, phone: true },
    { width: 320, height: 568, phone: true },
    { width: 320, height: 568 },
  ];
  for (const screen of screens) {
    for (const locale of ['en-US', 'zh-TW', 'zh-CN']) {
      const label = `${locale} ${screen.width}x${screen.height}${screen.phone ? ' phone' : ''}`;
      const { context, page, errors } = await open(locale, screen);
      await expect(page.getByTestId('pairing-screen')).toBeVisible();
      // The page is laid out at the device's width (the viewport meta), not at a desktop's 980 px.
      expect(await page.evaluate(() => window.innerWidth), label).toBe(screen.width);
      await expectInWindow(page, label, PAIRING_PARTS);
      // Nothing is cut inside the dialog.
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-testid=pairing-screen] :is(h3, p, span, input, .hint, button)')]
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => `${element.tagName}.${element.className}: ${element.textContent}`),
      );
      expect(overflow, label).toEqual([]);
      // Each field and the button takes a tap (a click where there is no touch).
      const press = (testId: string) => (screen.phone ? page.getByTestId(testId).tap() : page.getByTestId(testId).click());
      await press('pairing-name');
      await expect(page.getByTestId('pairing-name'), label).toBeFocused();
      await press('pairing-code');
      await expect(page.getByTestId('pairing-code'), label).toBeFocused();
      await page.getByTestId('pairing-code').fill('AAAA-AAAA');
      await expectInWindow(page, `${label} typed`, PAIRING_PARTS);
      await page.getByTestId('pairing-ok').click({ trial: true });
      await shot(page, `r2-01-empty-${locale}-${screen.width}x${screen.height}${screen.phone ? '-phone' : ''}`);
      expect(errors, label).toEqual([]);
      await context.close();
    }
  }
});

// With SIANN_LAN_SHOTS only: the states of the screen for the design review.
// The answers of /v0/pair are stood in for in the page, so no pairing request
// reaches the engine and its rate limit is left to the tests above.
test('review screenshots of the pairing screen', async () => {
  test.skip(SHOTS === '', 'set SIANN_LAN_SHOTS to a folder');
  const screens: readonly Screen[] = [
    { width: 1440, height: 900 },
    { width: 1024, height: 700 },
    { width: 390, height: 844, phone: true },
    { width: 320, height: 568, phone: true },
  ];
  const json = (status: number, code: string, headers: Record<string, string> = {}) => ({
    status,
    contentType: 'application/json',
    headers,
    body: JSON.stringify({ ok: false, error: { code, message: code } }),
  });
  for (const locale of ['en-US', 'zh-TW', 'zh-CN']) {
    for (const screen of screens) {
      const tag = `${locale}-${screen.width}x${screen.height}${screen.phone ? '-phone' : ''}`;
      const { context, page } = await open(locale, screen);
      await expect(page.getByTestId('pairing-code')).toBeFocused();
      await shot(page, `r2-11-as-loaded-${tag}`);
      const answers = [
        ['04-error-wrong-code', json(403, 'pairing_failed')],
        ['05-error-rate-limited-retry-after', json(429, 'rate_limited', { 'Retry-After': '37' })],
        ['05-error-rate-limited', json(429, 'rate_limited')],
        ['05-error-client-limit', json(409, 'lan_client_limit')],
      ] as const;
      for (const [name, answer] of answers) {
        await page.unroute('**/v0/pair');
        await page.route('**/v0/pair', (route) => route.fulfill(answer));
        await page.getByTestId('pairing-code').fill('AAAA-AAAA');
        await page.getByTestId('pairing-name').fill('Tablet');
        await page.getByTestId('pairing-ok').click();
        await expect(page.getByTestId('pairing-error')).toBeVisible();
        await expect(page.getByTestId('pairing-screen')).toHaveAttribute('aria-busy', 'false');
        await expectInWindow(page, `${tag} ${name}`, [...PAIRING_PARTS, 'pairing-error']);
        await shot(page, `r2-${name}-${tag}`);
      }
      await page.unroute('**/v0/pair');
      await page.route('**/v0/pair', (route) => route.abort());
      await page.getByTestId('pairing-code').fill('AAAA-AAAA');
      await page.getByTestId('pairing-ok').click();
      await expect(page.getByTestId('pairing-error')).toBeVisible();
      await shot(page, `r2-05-error-unreachable-${tag}`);
      // Busy: the answer is held back.
      let release = () => {};
      await page.unroute('**/v0/pair');
      await page.route('**/v0/pair', async (route) => {
        await new Promise<void>((resolve) => (release = resolve));
        await route.fulfill(json(403, 'pairing_failed'));
      });
      await page.getByTestId('pairing-code').fill('AAAA-AAAA');
      await page.getByTestId('pairing-ok').click();
      await expect(page.getByTestId('pairing-screen')).toHaveAttribute('aria-busy', 'true');
      await shot(page, `r2-06-busy-${tag}`);
      release();
      await expect(page.getByTestId('pairing-screen')).toHaveAttribute('aria-busy', 'false');
      await page.unroute('**/v0/pair');
      // Tab to the button: its focus ring.
      await page.getByTestId('pairing-code').fill('AAAA-AAAA');
      await page.getByTestId('pairing-ok').focus();
      await shot(page, `r2-03-button-focused-${tag}`);
      // A token the engine does not know: the screen a revoked device comes back to.
      await page.evaluate(() => localStorage.setItem('siann.lan.token', 'f'.repeat(64)));
      await page.reload();
      await expect(page.getByTestId('pairing-error')).toBeVisible();
      await expect(page.getByTestId('pairing-code')).toBeFocused();
      await expectInWindow(page, `${tag} revoked`, [...PAIRING_PARTS, 'pairing-error']);
      await shot(page, `r2-08-revoked-${tag}`);
      await context.close();
    }
  }
});

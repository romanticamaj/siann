// The status bar's device segment end to end (m5c-ui-status-first-run; UI
// redesign 11.1; the audio-setup mockup's `status-bar` rows): the real
// siann-engine on the fake device. The segment is a button that opens Studio
// Setup, and says what engine.status says in words, never with its code:
// running with the No input tag (the fake device opened without an input),
// cannot open (every open of the fake device refused, with a backoff long
// enough that the engine does not retry during the test), and no device (the
// test-only --test-device-list naming an empty list).

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { contrastOf } from './support/contrast';
import type { AudioChoice } from './support/launch';
import { launchApp, seedBundle } from './support/seed';

let scratch = '';
let sessionDir = '';
let userData = '';
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-status-bar-'));
  userData = path.join(scratch, 'user-data');
  sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Alpha' }]);
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(options: { audio?: AudioChoice | null; args?: readonly string[] } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData, languages: ['en-US'], extraEngineArgs: options.args ?? [], ...(options.audio !== undefined ? { audio: options.audio } : {}) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

const segment = () => page.getByTestId('device');

// About (m5c-ui-feedback-window; UI redesign 11.1, "The status bar and
// About"; the mix-ai dialogs mockup): the mockup's panel on the real engine.
// Version is the app's (package.json's), the engine's row ends with the first
// 7 characters of its commit, and the whole commit is a diagnostic. Only the
// figures are in the monospaced face: not the labels, the licence, the
// language select or a Chinese word. The source is an underlined link. The
// diagnostics are closed until asked for, and Copy diagnostics puts what the
// panel shows on the clipboard, without the engine's token or MCP key.
test('About is the mockup\'s panel: the app\'s version, the engine with its short commit, figures alone monospaced, the source underlined, the diagnostics closed, and Copy diagnostics', async () => {
  await launch({ audio: { output: 'fake', input: null } });
  const version = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  await page.getByTestId('about').click();
  const panel = page.getByTestId('about-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('h3')).toHaveText('SIANN');
  // div.kv2 of span labels and b values; no dl, dt or dd.
  expect(await panel.locator('dl, dt, dd').count()).toBe(0);
  expect(await panel.locator('.bd > .kv2').evaluate((kv) => [...kv.children].map((el) => el.tagName).join(''))).toMatch(/^(SPANB)+$/);
  await expect(panel.getByTestId('about-version')).toHaveText(version);
  const full = (await panel.getByTestId('about-commit').textContent())!.replace(/\+dirty$/, '');
  expect(full).toMatch(/^[0-9a-f]{40}$/);
  await expect(panel.getByTestId('about-engine')).toHaveText(new RegExp(`^siann-engine \\d+\\.\\d+\\.\\d+\\S* \\(${full.slice(0, 7)}\\)$`));
  // The whole commit is nowhere outside the diagnostics.
  expect(await panel.locator('.bd > .kv2').innerText()).not.toContain(full.slice(0, 8));

  // The faces: figures monospaced, everything else the UI face, in English and in Traditional Chinese.
  const family = (selector: string) => panel.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, ''));
  for (const locale of ['en', 'zh-Hant']) {
    await page.getByTestId('locale-switch').selectOption(locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const figure of ['[data-testid=about-version]', '[data-testid=about-engine]']) expect(await family(figure), `${locale} ${figure}`).toBe('JetBrains Mono');
    for (const words of ['h3', '.kv2 > span', '[data-testid=about-license]', '[data-testid=about-source]', '[data-testid=locale-switch]', 'summary', '[data-testid=about-close]']) {
      expect(await family(words), `${locale} ${words}`).not.toBe('JetBrains Mono');
    }
  }
  await expect(panel.locator('.kv2 > span').first()).toHaveText('版本');
  await expect(panel.locator('summary')).toHaveText('診斷資料（回報問題時用）');
  // The source link looks like one.
  expect(await panel.getByTestId('about-source').evaluate((a) => getComputedStyle(a).textDecorationLine)).toBe('underline');

  // The diagnostics: closed, then opened by the summary.
  const details = panel.getByTestId('about-diagnostics');
  expect(await details.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  await expect(panel.getByTestId('about-copy')).toBeHidden();
  await panel.locator('summary').click();
  await expect(panel.getByTestId('session-id')).toBeVisible();
  expect(await family('[data-testid=session-id]')).toBe('JetBrains Mono');
  const copy = panel.getByTestId('about-copy');
  await expect(copy).toHaveText('複製診斷資料');
  await expect(copy).toHaveClass('btn small');
  await app!.evaluate(({ clipboard }) => clipboard.writeText('before'));
  await copy.click();
  await expect(panel.getByTestId('about-copied')).toHaveAttribute('data-ok', 'true');
  const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
  const sessionId = (await panel.getByTestId('session-id').textContent())!;
  expect(copied).toContain(`版本: ${version}`);
  expect(copied).toContain(`siann-engine`);
  expect(copied).toContain(sessionId);
  expect(copied).toContain(full);
  // Neither the engine's token nor its MCP key.
  const ready = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { current(): { token: string; mcpToken: string } | null } }).__siannShell.current());
  expect(ready).not.toBeNull();
  expect(copied).not.toContain(ready!.token);
  expect(copied).not.toContain(ready!.mcpToken);
  await page.getByTestId('locale-switch').selectOption('en');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('running without an input: the No input tag, and a click opens Studio Setup', async () => {
  // The kept choice: the fake device without an input.
  await launch({ audio: { output: 'fake', input: null } });
  await expect(segment()).toHaveAttribute('data-state', 'running');
  await expect(segment()).toHaveJSProperty('tagName', 'BUTTON');
  // The whole line (a small window shortens the name), then what a click does.
  await expect(segment()).toHaveAttribute('title', new RegExp(`^fake · 48 kHz / \\d+ · \\d+\\.\\d ms · ${en['status.tag.noInput']}\\n${en['status.openSetup']}$`));
  await expect(segment().locator('.tag.warn')).toHaveText(en['status.tag.noInput']);
  await expect(segment()).toContainText(/fake · 48 kHz \/ \d+ · \d+\.\d ms/);
  await expect(page.getByTestId('xruns')).toBeVisible();
  // The shared rules draw the button, at rest and hovered: the shell's
  // generic button rules (min-height, letter spacing, the bg-5 hover) leave
  // it alone, as they do every ported button.
  const token = (name: string, property: 'color' | 'backgroundColor') =>
    page.evaluate(
      ({ name, property }) => {
        const probe = document.createElement('span');
        probe.style[property] = `var(${name})`;
        document.body.append(probe);
        const value = getComputedStyle(probe)[property];
        probe.remove();
        return value;
      },
      { name, property },
    );
  const style = () =>
    segment().evaluate((el) => {
      const s = getComputedStyle(el);
      return { minHeight: s.minHeight, letterSpacing: s.letterSpacing, background: s.backgroundColor, color: s.color, bar: getComputedStyle(el.closest('.statusbar')!).letterSpacing };
    });
  const rest = await style();
  expect(['0px', 'auto']).toContain(rest.minHeight);
  expect(rest.letterSpacing).toBe(rest.bar);
  await segment().hover();
  await expect.poll(async () => (await style()).background).toBe(await token('--bg-3', 'backgroundColor'));
  expect((await style()).color).toBe(await token('--tx-2', 'color'));
  await segment().click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
});

test('cannot open: the error state names the device in words, and the code is not shown', async () => {
  await launch({ args: ['--fake-open-failures', '1000', '--device-backoff', '600000:600000:600000'] });
  await expect(segment()).toHaveAttribute('data-state', 'failed');
  await expect(segment()).toHaveClass(/\bdevseg err\b/);
  await expect(segment().locator('.dot.err')).toHaveCount(1);
  await expect(segment()).toHaveText(`${en['status.failed.title'].replace('{device}', 'fake')} · ${en['status.failed.rest']}`);
  await expect(page.getByTestId('status-bar')).not.toContainText('device_open_failed');
  // Small text that carries meaning: at least 4.5:1 (UI redesign 11.2).
  expect(await contrastOf(segment())).toBeGreaterThanOrEqual(4.5);
  // No device runs: no xruns.
  await expect(page.getByTestId('xruns')).toHaveCount(0);
  await segment().click();
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'failed');
});

test('no device: an empty device list is the none state, and Studio Setup shows its empty state', async () => {
  const list = path.join(scratch, 'devices.json');
  fs.writeFileSync(list, '[]');
  await launch({ args: ['--test-device-list', list] });
  await expect(segment()).toHaveAttribute('data-state', 'none');
  await expect(segment()).toHaveText(`${en['status.none.title']} · ${en['status.none.rest']}`);
  await expect(page.getByTestId('status-bar')).not.toContainText('no_device');
  expect(await contrastOf(segment())).toBeGreaterThanOrEqual(4.5);
  await segment().click();
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'none');
  await expect(page.getByTestId('setup-empty')).toBeVisible();
});

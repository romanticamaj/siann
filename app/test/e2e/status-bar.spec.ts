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

// The Inspector's sections and its empty state, end to end
// (m5c-ui-channel-inspector; UI redesign 11.1 "The Channel zone and the
// Inspector" (e)-(j); the arrange mockup's inspector-a). The app runs the real
// siann-engine on the fake device under SIANN_SHELL_TEST=1, on a bundle seeded
// with siann-cli; waits are Playwright condition waits.
//
// - Nothing selected: the head and the empty state; its Add Track opens the
//   add-track panel.
// - A track: every section shut with its summary; a send added opens Sends by
//   itself; a click on a head shuts it and that stays for the other track and
//   over a relaunch (siann.layout.v1 inspector); Ctrl-click opens that
//   section only; the "+" of a shut head opens the add-send menu and leaves
//   the section shut.
// - An engine without buses: no Sends section and no Out row, nothing in
//   their place.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { launchApp, seedBundle } from './support/seed';

const APP_DIR = path.resolve(__dirname, '..', '..');
const TRACKS = [
  { id: 'trk_kick', name: 'Kick' },
  { id: 'trk_bass', name: 'Bass' },
];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-inspector-'));
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  scratch = '';
});

async function launch(sessionDir: string, env: Record<string, string> = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true, env });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

async function relaunch(sessionDir: string): Promise<void> {
  engine?.close();
  engine = undefined;
  await app?.close();
  app = undefined;
  await launch(sessionDir);
}

const select = (id: string) => page.getByTestId(`track-header-${id}`).click({ position: { x: 4, y: 4 } });
const sec = (part: string) => page.locator(`[data-part="inspector-${part}"]`);
const shut = async (part: string) => (await sec(part).getAttribute('class'))?.split(/\s+/).includes('shut') ?? false;

async function revision(): Promise<number> {
  return Number(/^r(\d+)$/.exec((await page.getByTestId('revision').textContent()) ?? '')![1]);
}

test('nothing selected: the empty state with the project\'s facts and the keys; Add Track opens the panel', async () => {
  await launch(seedBundle(scratch, TRACKS));
  const empty = page.locator('.i-empty');
  await expect(empty).toBeVisible();
  await expect(empty.locator('h3')).toHaveText('No track selected');
  await expect(empty.locator('dd').nth(1)).toHaveText('2 tracks · 0 buses');
  await expect(empty.locator('dd').nth(4)).toHaveText('48 kHz');
  await expect(page.locator('.z-foot')).toHaveCount(0);
  const add = page.getByTestId('inspector-add-track');
  await expect(add.locator('kbd')).toHaveText('T');
  await add.click();
  await expect(page.getByTestId('add-track-panel')).toBeVisible();
});

test('a track: shut sections with their summaries; a send opens Sends by itself; a closed section stays closed for the other track and over a relaunch', async () => {
  const session = seedBundle(scratch, TRACKS);
  await launch(session);
  engine = await engineClient(page, { events: false });
  await select('trk_bass');
  for (const part of ['routing', 'inserts', 'sends', 'automation', 'notepad']) {
    if ((await sec(part).count()) === 0) continue;
    expect(await shut(part), part).toBe(true);
    await expect(sec(part).locator('.sec-b'), part).toHaveCount(0);
  }
  await expect(sec('sends').locator('.sec-sum')).toHaveText('None');
  await expect(sec('routing').locator('.sec-sum')).toContainText('→ Master');
  await expect(sec('agent-changes')).toHaveCount(0);
  // A send: Sends opens by itself and counts 1.
  await engine.call('command.execute', { commands: [{ op: 'bus.add', busId: 'bus_v', name: 'Verb' }, { op: 'send.add', sendId: 'snd_1', trackId: 'trk_bass', busId: 'bus_v', levelMilliDb: 0, pre: false }] });
  await expect(sec('sends')).not.toHaveClass(/\bshut\b/);
  await expect(sec('sends').locator('.sec-sum')).toHaveText('1');
  await expect(page.getByTestId('islot-send-snd_1')).toBeVisible();
  // A click on its head shuts it, and that is kept: for another track and in siann.layout.v1.
  await page.getByTestId('inspector-sends-toggle').click();
  await expect(sec('sends')).toHaveClass(/\bshut\b/);
  await expect(page.getByTestId('inspector-sends-toggle')).toHaveAttribute('aria-expanded', 'false');
  await select('trk_kick');
  await expect(sec('sends')).toHaveClass(/\bshut\b/);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('siann.layout.v1') ?? '{}') as { inspector?: Record<string, boolean> });
  expect(stored.inspector?.sends).toBe(false);
  // Enter on a focused head toggles too.
  await page.getByTestId('inspector-routing-toggle').focus();
  await page.keyboard.press('Enter');
  await expect(sec('routing')).not.toHaveClass(/\bshut\b/);
  await relaunch(session);
  await select('trk_bass');
  await expect(sec('sends')).toHaveClass(/\bshut\b/);
  await expect(sec('routing')).not.toHaveClass(/\bshut\b/);
});

test('Ctrl-click (Cmd-click on macOS) opens that section only; the + of a shut head opens the add-send menu and leaves it shut', async () => {
  await launch(seedBundle(scratch, TRACKS));
  await select('trk_bass');
  await page.getByTestId('inspector-routing-toggle').click();
  await expect(sec('routing')).not.toHaveClass(/\bshut\b/);
  await page.getByTestId('inspector-notepad-toggle').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expect(sec('notepad')).not.toHaveClass(/\bshut\b/);
  for (const part of ['routing', 'inserts', 'sends', 'automation']) if ((await sec(part).count()) > 0) expect(await shut(part), part).toBe(true);
  // The + beside the shut Sends head: the menu, and the section stays shut.
  expect(await shut('sends')).toBe(true);
  const before = await revision();
  await page.getByTestId('inspector-sends-add').click();
  const menu = page.getByTestId('send-menu');
  await expect(menu).toBeVisible();
  expect(await shut('sends')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(await revision()).toBe(before);
});

test('an engine without buses: no Sends section and no Out row, and nothing takes their place', async () => {
  const caps = path.join(APP_DIR, 'test', 'unit', 'fixtures', 'capabilities-full.json');
  const full = JSON.parse(fs.readFileSync(caps, 'utf8')) as { features: Record<string, unknown> };
  const file = path.join(scratch, 'capabilities-no-buses.json');
  fs.writeFileSync(file, JSON.stringify({ ...full, features: { ...full.features, buses: false, sends: false } }));
  await launch(seedBundle(scratch, TRACKS), { SIANN_TEST_CAPABILITIES: file });
  await select('trk_bass');
  await expect(sec('sends')).toHaveCount(0);
  await expect(page.getByTestId('inspector-out-row')).toHaveCount(0);
  await expect(page.locator('.inspector-hold, .msr-box, .hs-box')).toHaveCount(0);
});

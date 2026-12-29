// Adding tracks from the panel, and the track header's menu (m5c-ui-add-track;
// UI redesign 3.3, 11.1, 5A), on the real engine with the fake device and its
// two input channels: T, the + button and a double-click on empty space open
// the panel; Enter adds and Escape closes; several tracks are one revision
// and one undo, below the selected track; a bus lands in the MixConsole; and
// the menu by mouse and by keyboard, without what the engine does not list.
// Commits are read back with a second protocol client.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT } from './support/launch';
import { APP_DIR, launchApp, seedBundle } from './support/seed';

interface Track {
  readonly id: string;
  readonly name: string;
  readonly channels: number;
  readonly input?: { port: number; channels: number };
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.setTimeout(120_000);

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-add-track-'));
  sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Alpha', gain: -3000 }, { id: 'trk_b', name: 'Beta' }], [{ id: 'clp_a', trackId: 'trk_a', at: 0 }]);
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(options: { env?: Record<string, string>; input?: boolean } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env: options.env, ...(options.input === false ? {} : { audio: FAKE_INPUT }) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  engine = await engineClient(page);
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
  if (options.input === false) return;
  // The window's engine.status poll has seen the input.
  await expect(page.getByTestId('transport-record')).not.toHaveAttribute('title', new RegExp(en['record.reason.noInput']));
}

const panel = () => page.getByTestId('add-track-panel');
const menu = () => page.getByTestId('track-menu');
const header = (id: string) => page.getByTestId(`track-header-${id}`);

async function tracks(): Promise<Track[]> {
  const chunk = (await engine!.call('session.sync')).chunk as { tracks?: Track[]; root: { trackOrder: string[] } };
  return chunk.root.trackOrder.map((id) => chunk.tracks!.find((t) => t.id === id)!);
}

async function revision(): Promise<number> {
  return Number(((await page.getByTestId('revision').textContent()) ?? '').slice(1));
}

async function focusProject(): Promise<void> {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
}

async function select(id: string): Promise<void> {
  await header(id).locator('.name').click();
  await expect(header(id)).toHaveAttribute('aria-selected', 'true');
}

test('T opens the panel on the name; Enter adds a mono track with the first free input; T and Enter add one more; Escape closes', async () => {
  await launch();
  await focusProject();
  const before = await revision();
  await page.keyboard.press('KeyT');
  await expect(panel()).toBeVisible();
  await expect(page.getByTestId('add-track-name')).toBeFocused();
  await expect(page.getByTestId('track-add')).toHaveAttribute('aria-expanded', 'true');
  // The panel opens on the remembered type; the input is the first one no track uses.
  await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', 'm0', { timeout: 15_000 });
  await page.keyboard.press('Enter');
  await expect(panel()).toBeHidden();
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 1}`);
  await expect.poll(async () => (await tracks()).map((t) => [t.name, t.channels, t.input ?? null])).toEqual([
    ['Alpha', 2, null],
    ['Beta', 2, null],
    ['Audio 1', 1, { port: 0, channels: 1 }],
  ]);
  const first = (await tracks())[2]!;
  await expect(page.getByTestId(`track-channels-${first.id}`)).toHaveText('mono');
  await expect(header(first.id)).toHaveAttribute('aria-selected', 'true');

  // T, Enter: one more like it, on the next input.
  await page.keyboard.press('KeyT');
  await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', 'm1');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 2}`);
  expect((await tracks()).slice(2).map((t) => [t.name, t.channels, t.input ?? null])).toEqual([
    ['Audio 1', 1, { port: 0, channels: 1 }],
    ['Audio 2', 1, { port: 1, channels: 1 }],
  ]);

  // Escape closes and adds nothing; so do Cancel and a press outside.
  await page.keyboard.press('KeyT');
  await page.getByTestId('add-track-name').fill('Nope');
  await page.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await page.getByTestId('track-add').click();
  await expect(page.getByTestId('add-track-name')).toHaveValue('');
  await page.getByTestId('add-track-cancel').click();
  await expect(panel()).toBeHidden();
  await expect(page.getByTestId('track-add')).toBeFocused();
  await page.getByTestId('track-add').click();
  await expect(panel()).toBeVisible();
  await focusProject();
  await expect(panel()).toBeHidden();
  // The button closes the panel it opened.
  await page.getByTestId('track-add').click();
  await expect(panel()).toBeVisible();
  await page.getByTestId('track-add').click();
  await expect(panel()).toBeHidden();
  expect(await revision()).toBe(before + 2);
  expect(await tracks()).toHaveLength(4);
});

test('Tab stays in the panel, and a key typed there is no key command', async () => {
  await launch({ input: false });
  await focusProject();
  const before = await revision();
  await page.keyboard.press('KeyT');
  await expect(page.getByTestId('add-track-name')).toBeFocused();
  await page.keyboard.type('tm');
  await expect(page.getByTestId('add-track-name')).toHaveValue('tm');
  const inside = () => page.evaluate(() => document.activeElement?.closest('[data-testid="add-track-panel"]') !== null);
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    expect(await inside(), `Tab ${i + 1}`).toBe(true);
  }
  await page.getByTestId('add-track-channels-2').focus();
  await page.keyboard.press('KeyM');
  expect(await revision()).toBe(before);
});

test('three stereo tracks are one revision below the selected track, and one undo removes them', async () => {
  await launch();
  await select('trk_a');
  const before = await revision();
  await page.keyboard.press('KeyT');
  await page.getByTestId('add-track-channels-2').click();
  await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', 's0', { timeout: 15_000 });
  await page.getByTestId('add-track-name').fill('Gtr');
  await page.getByTestId('add-track-count').fill('3');
  await expect(page.getByTestId('add-track-hint')).toHaveText('Inputs in order: 1/2');
  await expect(page.getByTestId('add-track-add')).toHaveText('Add 3 tracks');
  await page.getByTestId('add-track-add').click();
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 1}`);
  const added = await tracks();
  // The fake input has two channels: the first pair, then none.
  expect(added.map((t) => [t.name, t.channels, t.input ?? null])).toEqual([
    ['Alpha', 2, null],
    ['Gtr 1', 2, { port: 0, channels: 2 }],
    ['Gtr 2', 2, null],
    ['Gtr 3', 2, null],
    ['Beta', 2, null],
  ]);
  await expect(page.locator('.track-list-column > .th .name')).toHaveText(['Alpha', 'Gtr 1', 'Gtr 2', 'Gtr 3', 'Beta']);
  await expect(page.getByTestId(`track-channels-${added[1]!.id}`)).toHaveText('stereo');
  // The last choice is remembered: the panel opens on stereo, with no name and one track.
  await page.keyboard.press('KeyT');
  await expect(page.getByTestId('add-track-channels-2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('add-track-name')).toHaveValue('');
  await expect(page.getByTestId('add-track-count')).toHaveValue('1');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => (await tracks()).map((t) => t.name)).toEqual(['Alpha', 'Beta']);
});

test('a bus: no channels and no input; it lands in the MixConsole', async () => {
  await launch({ input: false });
  const before = await revision();
  await page.getByTestId('track-add').click();
  await page.getByTestId('add-track-kind-bus').click();
  await expect(page.getByTestId('add-track-channels-1')).toHaveCount(0);
  await expect(page.getByTestId('add-track-input')).toHaveCount(0);
  await page.getByTestId('add-track-name').fill('Reverb');
  await page.getByTestId('add-track-name').press('Enter');
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 1}`);
  const buses = ((await engine!.call('session.sync')).chunk as { buses?: Array<{ id: string; name: string }> }).buses ?? [];
  expect(buses.map((b) => b.name)).toEqual(['Reverb']);
  await expect(page.getByTestId(`mixer-strip-bus-${buses[0]!.id}`)).toBeVisible();
  expect(await tracks()).toHaveLength(2);
});

test('a double-click on the empty space below the headers opens the panel', async () => {
  await launch({ input: false });
  const before = await revision();
  const body = (await page.getByTestId('track-list-body').boundingBox())!;
  await page.mouse.dblclick(body.x + body.width / 2, body.y + body.height - 10);
  await expect(panel()).toBeVisible();
  expect(await revision()).toBe(before);
});

test('the menu by right-click: rename, add below, duplicate, show automation and remove', async () => {
  await launch({ input: false });
  let before = await revision();
  const open = async (id: string) => {
    await header(id).click({ button: 'right', position: { x: 60, y: 12 } });
    await expect(menu()).toBeVisible();
    await expect(header(id)).toHaveAttribute('aria-selected', 'true');
  };
  await open('trk_a');
  await expect(menu().locator('.mh')).toHaveText('Alpha');
  await expect(menu().locator('.mi')).toHaveText([/^Rename/, /^Add track below…/, /^Duplicate track/, /^Show automation/, /^Remove track/]);
  await page.getByTestId('track-menu-rename').click();
  await expect(menu()).toBeHidden();
  await expect(page.getByTestId('track-rename-trk_a')).toBeFocused();
  await page.getByTestId('track-rename-trk_a').fill('Lead');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('track-name-trk_a')).toHaveText('Lead');
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 1}`);

  // Add below: the panel under that header, the track after it.
  await open('trk_a');
  await page.getByTestId('track-menu-addBelow').click();
  await expect(panel()).toBeVisible();
  const under = (await header('trk_a').boundingBox())!;
  expect((await panel().boundingBox())!.y).toBeGreaterThanOrEqual(under.y + under.height - 1);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await tracks()).map((t) => t.name)).toEqual(['Lead', 'Audio 1', 'Beta']);

  // Duplicate: the copy below its source with its clip and gain, one revision, one undo.
  before = await revision();
  await open('trk_a');
  await page.getByTestId('track-menu-duplicate').click();
  await expect(page.getByTestId('revision')).toHaveText(`r${before + 1}`);
  await expect.poll(async () => (await tracks()).map((t) => t.name)).toEqual(['Lead', 'Lead copy', 'Audio 1', 'Beta']);
  const copy = (await tracks())[1]!;
  await expect(page.getByTestId(`track-gain-${copy.id}`)).toHaveText('-3.0 dB');
  await expect(page.getByTestId('clip-count')).toHaveText('2');
  await focusProject();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => (await tracks()).map((t) => t.name)).toEqual(['Lead', 'Audio 1', 'Beta']);
  await expect(page.getByTestId('clip-count')).toHaveText('1');

  // Show automation is a view: checked while open, no revision.
  before = await revision();
  await open('trk_a');
  await expect(page.getByTestId('track-menu-automation')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('track-menu-automation').click();
  await expect(page.getByTestId('track-lanes-trk_a')).toHaveAttribute('aria-expanded', 'true');
  await open('trk_a');
  await expect(page.getByTestId('track-menu-automation')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(menu()).toBeHidden();
  expect(await revision()).toBe(before);

  // Remove is not asked, as Shift+Delete is not (m5c-ui-feedback-window): its message offers Undo.
  await open('trk_b');
  await page.getByTestId('track-menu-remove').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('[data-testid="toast"][data-kind="done"]').getByTestId('toast-action')).toBeVisible();
  await expect.poll(async () => (await tracks()).map((t) => t.name)).toEqual(['Lead', 'Audio 1']);
});

test('the menu by keyboard: Shift+F10 on a focused header, the arrows, Enter, Escape; F2 renames', async () => {
  await launch({ input: false });
  await select('trk_b');
  await header('trk_b').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu()).toBeVisible();
  await expect(page.getByTestId('track-menu-rename')).toBeFocused();
  // The key labels are in the bundled number font, not the browser's monospace.
  const key = page.getByTestId('track-menu-rename').locator('kbd');
  await expect(key).toHaveCSS('font-family', /^"JetBrains Mono"/);
  await expect(key).toHaveCSS('font-weight', '500');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('track-menu-addBelow')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('track-menu-remove')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('track-menu-rename')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByTestId('track-menu-remove')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu()).toBeHidden();
  await expect(header('trk_b')).toBeFocused();
  // Another header by its focus alone: the menu selects it.
  await header('trk_a').focus();
  await page.keyboard.press('ContextMenu');
  await expect(menu()).toBeVisible();
  await expect(header('trk_a')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('track-rename-trk_a')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('track-rename-trk_a')).toHaveCount(0);

  await select('trk_b');
  await page.keyboard.press('F2');
  await page.getByTestId('track-rename-trk_b').fill('Bass');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('track-name-trk_b')).toHaveText('Bass');
});

test('an engine without some of the commands: their items and the bus type are absent', async () => {
  const full = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as { commands: string[] };
  const file = path.join(scratch, 'capabilities.json');
  fs.writeFileSync(file, JSON.stringify({ ...full, commands: full.commands.filter((c) => !['track.rename', 'clip.place', 'bus.add', 'track.set_input'].includes(c)) }));
  await launch({ env: { SIANN_TEST_CAPABILITIES: file }, input: false });
  await header('trk_a').click({ button: 'right', position: { x: 60, y: 12 } });
  await expect(menu()).toBeVisible();
  for (const id of ['rename', 'duplicate']) await expect(page.getByTestId(`track-menu-${id}`)).toHaveCount(0);
  for (const id of ['addBelow', 'automation', 'remove']) await expect(page.getByTestId(`track-menu-${id}`)).toBeVisible();
  await page.getByTestId('track-menu-addBelow').click();
  await expect(panel()).toBeVisible();
  await expect(page.getByTestId('add-track-kind-bus')).toHaveCount(0);
  await expect(page.getByTestId('add-track-input')).toHaveCount(0);
  await expect(page.getByTestId('add-track-channels-1')).toBeVisible();
});

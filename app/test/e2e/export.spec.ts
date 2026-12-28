// Export Audio Mixdown, Rename Project and Show in File Manager end to end
// (m5c-ui-export; UI redesign 11.1): the real siann-engine on the fake
// device, a bundle prepared with siann-cli (two one-second clips, at 0 and at
// 2 s: the document ends at 144000 frames), the commands run from the native
// menu, and the files read back from the bundle. shell.showItemInFolder is
// replaced in the main process, so nothing opens on the desktop. Waits are
// condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { launchApp, seedBundle } from './support/seed';

const RATE = 48000;
const TRACKS = [{ id: 'trk_a', name: 'Kick' }];
const CLIPS = [
  { id: 'clp_a', trackId: 'trk_a', at: 0 },
  { id: 'clp_b', trackId: 'trk_a', at: 1.25 },
];

let scratch = '';
let bundle = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-export-'));
  bundle = path.join(seedBundle(scratch, TRACKS, CLIPS), 'Untitled.siann');
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(): Promise<void> {
  app = await launchApp({ sessionDir: path.dirname(bundle), userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('session-name')).toHaveAttribute('title', 'I18n');
  // Where the file manager was asked to show something.
  await app.evaluate(({ shell }) => {
    const seen: string[] = [];
    (globalThis as unknown as { __shown: string[] }).__shown = seen;
    (shell as unknown as { showItemInFolder(file: string): void }).showItemInFolder = (file) => void seen.push(file);
  });
  engine = await engineClient(page);
}

const shown = () => app!.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown);
const renders = (name: string) => path.join(bundle, 'renders', `${name}.wav`);

// The menu is the renderer's once the engine's capabilities are in.
async function clickMenu(id: string): Promise<void> {
  await expect.poll(() => app!.evaluate(({ Menu }, item) => Menu.getApplicationMenu()?.getMenuItemById(item)?.enabled ?? false, id)).toBe(true);
  await app!.evaluate(({ Menu }, item) => Menu.getApplicationMenu()!.getMenuItemById(item)!.click(), id);
}

async function openExport(name: string): Promise<void> {
  await clickMenu('project.exportAudio');
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  await page.getByTestId('export-name').fill(name);
}

const done = () => expect(page.getByTestId('export-go')).toHaveText(en[process.platform === 'darwin' ? 'export.showFinder' : 'export.show'], { timeout: 30_000 });
const startsSent = () => page.evaluate(() => window.__siannClient!.sent().filter((r) => r.method === 'render.start').length);

// The WAV's format and length, from its fmt and data chunks.
function wav(file: string): { channels: number; rate: number; bits: number; frames: number } {
  const bytes = fs.readFileSync(file);
  expect(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12)).toBe('RIFFWAVE');
  let format: { channels: number; rate: number; bits: number; block: number } | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ') format = { channels: bytes.readUInt16LE(body + 2), rate: bytes.readUInt32LE(body + 4), block: bytes.readUInt16LE(body + 12), bits: bytes.readUInt16LE(body + 14) };
    if (id === 'data' && format) {
      expect(body + size).toBeLessThanOrEqual(bytes.length);
      return { channels: format.channels, rate: format.rate, bits: format.bits, frames: size / format.block };
    }
    at = body + size + (size % 2);
  }
  throw new Error(`${file} has no data chunk`);
}

async function head(): Promise<{ revision: unknown; documentHash: unknown }> {
  const { revision, documentHash } = await engine!.call('session.inspect');
  expect(revision).toBeTruthy();
  return { revision, documentHash };
}

test('(a) to (c) the whole project, then between the locators: the WAV is as long as its range, the file is shown, no revision is made', async () => {
  await launch();
  const menu = await app!.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()!.getMenuItemById('project.exportAudio');
    return item ? { label: item.label, accelerator: (item.accelerator as string | undefined) ?? null } : null;
  });
  expect(menu).toEqual({ label: en['menu.exportAudio'], accelerator: null });

  // The locators around the second clip, set as a user does: select it, Locators to Selection.
  const clips = () => page.evaluate(() => (window.__siannTimeline as unknown as { clips(): Array<{ clipId: string; x: number; y: number; width: number; height: number }> }).clips());
  await expect.poll(async () => (await clips()).length).toBe(2);
  const second = (await clips()).find((c) => c.clipId === 'clp_b')!;
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  // Near its start: its middle may be past the window's edge at the first zoom.
  await page.mouse.click(canvas.x + second.x + 20, canvas.y + second.y + second.height / 2);
  await expect.poll(() => page.evaluate(() => (window.__siannTimeline as unknown as { selectedClips(): string[] }).selectedClips())).toEqual(['clp_b']);
  await clickMenu('transport.locatorsToSelection');
  await expect.poll(async () => JSON.stringify(await page.evaluate(() => window.__siannClient!.answered().filter((r) => r.method === 'command.execute').map((r) => r.code)))).toBe('[null]');

  const before = await head();
  const undo = page.getByTestId('undo');
  const undoBefore = await undo.isEnabled();

  await openExport('whole');
  await expect(page.getByTestId('export-range-whole')).toBeChecked();
  await expect(page.getByTestId('export-file')).toHaveText('whole.wav');
  await page.getByTestId('export-go').click();
  await done();
  await expect(page.getByTestId('export-state')).toContainText('0:02');
  expect(wav(renders('whole'))).toEqual({ channels: 2, rate: RATE, bits: 32, frames: 2.25 * RATE });
  await page.getByTestId('export-go').click();
  await expect.poll(shown).toEqual([renders('whole')]);
  await page.getByTestId('export-cancel').click();
  await expect(page.getByTestId('export-dialog')).toBeHidden();

  await openExport('chorus');
  await page.getByTestId('export-range-locators').check();
  await page.getByTestId('export-go').click();
  await done();
  expect(wav(renders('chorus'))).toEqual({ channels: 2, rate: RATE, bits: 32, frames: RATE });
  // The bytes are the second clip's: a square wave, not the silence before it.
  expect(fs.readFileSync(renders('chorus')).subarray(-4096).some((byte) => byte !== 0)).toBe(true);

  expect(await head()).toEqual(before);
  expect(await undo.isEnabled()).toBe(undoBefore);
});

test('(d) an existing file is asked about before anything is written', async () => {
  fs.mkdirSync(path.join(bundle, 'renders'), { recursive: true });
  fs.writeFileSync(renders('mix'), 'mine');
  await launch();
  await openExport('mix');
  await page.getByTestId('export-go').click();
  const question = page.getByTestId('export-exists');
  await expect(question).toBeVisible();
  await expect(question).toContainText('mix.wav');
  expect(fs.readFileSync(renders('mix'), 'utf8')).toBe('mine');
  expect(await startsSent()).toBe(0);
  // The safe answer has the focus; Escape is Cancel, back in the export dialog.
  await expect(page.getByTestId('export-next')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  expect(await startsSent()).toBe(0);
  expect(fs.readFileSync(renders('mix'), 'utf8')).toBe('mine');

  await page.getByTestId('export-go').click();
  await page.getByTestId('export-next').click();
  await done();
  expect(wav(renders('mix-2')).frames).toBe(2.25 * RATE);
  expect(fs.readFileSync(renders('mix'), 'utf8')).toBe('mine');

  await page.getByTestId('export-name').fill('mix');
  await page.getByTestId('export-go').click();
  await page.getByTestId('export-replace').click();
  await done();
  expect(wav(renders('mix')).frames).toBe(2.25 * RATE);
});

test('(e) a name the engine does not accept is explained while typing, and nothing is sent', async () => {
  await launch();
  await openExport('夜車 mix');
  await expect(page.getByTestId('export-error')).toHaveText(en['export.nameChars']);
  await expect(page.getByTestId('export-go')).toBeDisabled();
  await page.keyboard.press('Enter');
  expect(await startsSent()).toBe(0);
  await page.getByTestId('export-name').fill('night-mix');
  await expect(page.getByTestId('export-error')).toHaveCount(0);
  await expect(page.getByTestId('export-go')).toBeEnabled();
});

test('(f) a render that fails says what happened and writes no file', async () => {
  for (const file of fs.readdirSync(path.join(bundle, 'media'))) fs.rmSync(path.join(bundle, 'media', file));
  await launch();
  await openExport('broken');
  await page.getByTestId('export-go').click();
  await expect(page.getByTestId('export-error')).toContainText('media_missing', { timeout: 30_000 });
  await expect(page.getByTestId('export-go')).toHaveText(en['export.go']);
  expect(fs.existsSync(renders('broken'))).toBe(false);
  // In the window's language too.
  await page.evaluate(() => window.__siannLocale!.setLocale('zh-Hant'));
  await expect(page.getByTestId('export-error')).toHaveText(/^media_missing: .*\p{Script=Han}/u);
});

test('(g) Rename Project is one revision that one undo takes back; Show in File Manager shows the bundle', async () => {
  await launch();
  const before = await head();
  await clickMenu('project.rename');
  const field = page.getByTestId('rename-name');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('I18n');
  await field.fill('Night Drive');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rename-dialog')).toBeHidden();
  const name = page.getByTestId('session-name');
  // The name is data-name; while changed the tooltip says so in words (m5c-ui-start-projects).
  await expect(name).toHaveAttribute('data-name', 'Night Drive');
  const revision = (r: unknown) => Number(String(r).slice(1));
  expect(revision((await head()).revision)).toBe(revision(before.revision) + 1);
  await clickMenu('edit.undo');
  await expect(name).toHaveAttribute('data-name', /^I18n/);

  await clickMenu('project.showInFolder');
  await expect.poll(shown).toEqual([bundle]);
});

test('(h) an Enter or Escape that belongs to an input-method composition neither renames nor closes the dialog', async () => {
  await launch();
  const before = await head();
  await clickMenu('project.rename');
  const field = page.getByTestId('rename-name');
  await expect(field).toBeFocused();
  // A composition as an input method makes it: the keys pressed while it is open are isComposing.
  const cdp = await page.context().newCDPSession(page);
  const keys = await page.evaluateHandle(() => {
    const seen: string[] = [];
    window.addEventListener('keydown', (event) => seen.push(`${event.key} ${event.isComposing}`), true);
    return seen;
  });
  for (const [key, code] of [['Enter', 13], ['Escape', 27]] as const) {
    await cdp.send('Input.imeSetComposition', { text: '夜車', selectionStart: 2, selectionEnd: 2 });
    await expect(field).toHaveValue('夜車');
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
  }
  expect(await keys.jsonValue()).toEqual(['Enter true', 'Escape true']);
  await expect(page.getByTestId('rename-dialog')).toBeVisible();
  expect(await head()).toEqual(before);

  await cdp.send('Input.insertText', { text: '夜車' });
  await expect(field).toHaveValue('夜車');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rename-dialog')).toBeHidden();
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', /^夜車/);
});

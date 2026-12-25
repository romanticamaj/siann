// The rest of the toolbox end to end (m6a-ui-tools; UI redesign spec 3.2
// "Tools", "The Range Selection tool", "The Zoom tool", "The Mute tool", "The
// Play tool", "Previous and next tool", 3.0, 3.6): key 2 and a drag select a
// range, and Split Range (Shift+X), Crop (Edit > Crop), Delete Time
// (Shift+Backspace), Cut Time (Ctrl+Shift+X) and Insert Silence
// (Ctrl+Shift+E) each make exactly one revision that one undo restores; key 6's
// click, Alt-click and drag change the zoom and send no request; key 7's click
// and drag over three clips, Shift+M, Shift+U and Alt+M each make one revision
// of clip.set_mute and the muted clip is drawn dimmed; key 9 held on a clip
// plays from there and the release stops and puts the cursor back, and with no
// audio device the tool is disabled with the reason; F9 and F10 walk the tools
// and wrap (F10 opens no menu bar), 1 returns to Object Selection and no tool
// key acts from a text field; an engine without clip mute leaves tool 7's box
// empty while tools 2, 6 and 9 are rendered.
//
// Every edit is asserted as in edit-more.spec.ts: exactly one new revision (the
// engine's head through a second protocol client), the resulting clips, and
// one session.undo restoring the previous documentHash. Bundles are prepared
// with siann-cli (SIANN_CLI_EXE); the app runs the real siann-engine
// (SIANN_ENGINE_EXE) on the fake device under SIANN_SHELL_TEST=1. Waits are
// Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { exeFromEnv, launchApp } from './support/seed';

const RATE = 48000;
// Four seconds of square wave.
const MEDIA_FRAMES = RATE * 4;

interface SeedClip {
  readonly clipId: string;
  readonly trackId: string;
  readonly position: number;
  readonly sourceStart?: number;
  readonly length: number;
}

let scratch = '';
let bundle = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

function cli(...args: string[]): void {
  const result = spawnSync(exeFromEnv('SIANN_CLI_EXE'), args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`siann-cli ${args.join(' ')}: ${result.stdout} ${result.stderr}`);
}

function squareWav(file: string): void {
  const data = Buffer.alloc(MEDIA_FRAMES * 2);
  for (let i = 0; i < MEDIA_FRAMES; i += 1) data.writeInt16LE(Math.floor(i / 240) % 2 === 0 ? 16384 : -16384, i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

// trk_a, trk_b and trk_c in that order, med_sq, and three clips: clp_a over
// 0-96000 on trk_a, clp_b over 24000-72000 on trk_b (source from 0), clp_c
// over 0-96000 on trk_c. At the first view's 100 frames per pixel every clip
// lies in the first 960 px of the event display.
const CLIPS: readonly SeedClip[] = [
  { clipId: 'clp_a', trackId: 'trk_a', position: 0, length: 96000 },
  { clipId: 'clp_b', trackId: 'trk_b', position: 24000, length: 48000 },
  { clipId: 'clp_c', trackId: 'trk_c', position: 0, length: 96000 },
];

async function launchWith(options: { env?: Record<string, string>; engineArgs?: readonly string[]; device?: boolean; mute?: boolean } = {}): Promise<void> {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-tools-'));
  const sessionDir = path.join(scratch, 'sessions');
  bundle = path.join(sessionDir, 'Untitled.siann');
  fs.mkdirSync(sessionDir, { recursive: true });
  cli('create', bundle, '--name', 'Tools', '--rate', String(RATE));
  const exec = (command: Record<string, unknown>) => cli('exec', bundle, JSON.stringify(command));
  for (const id of ['trk_a', 'trk_b', 'trk_c']) exec({ op: 'track.add', trackId: id, name: id.slice(4).toUpperCase(), channels: 2 });
  squareWav(path.join(scratch, 'square.wav'));
  cli('import', bundle, path.join(scratch, 'square.wav'), '--media-id', 'med_sq');
  for (const clip of CLIPS) {
    exec({
      op: 'clip.place',
      clipId: clip.clipId,
      trackId: clip.trackId,
      mediaId: 'med_sq',
      position: { domain: 'audio', value: String(clip.position) },
      sourceStart: String(clip.sourceStart ?? 0),
      length: String(clip.length),
    });
  }
  await start(sessionDir, options);
}

async function start(sessionDir: string, options: { env?: Record<string, string>; engineArgs?: readonly string[]; device?: boolean; mute?: boolean } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env: options.env, extraEngineArgs: options.engineArgs });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId(options.mute === false ? 'tool-range' : 'tool-mute')).toBeVisible();
  await expect(page.getByTestId('undo')).toBeVisible();
  await expect(page.getByTestId('clip-count')).toHaveText(String(CLIPS.length));
  if (options.device !== false) {
    await expect(page.getByTestId('latency')).toBeVisible();
    await expect(page.getByTestId('transport-play')).toBeEnabled();
  }
  engine = await engineClient(page);
}

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

interface Rect {
  readonly clipId: string;
  readonly trackId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ClipJson {
  readonly id: string;
  readonly trackId: string;
  readonly position: { value: string };
  readonly sourceStart: string;
  readonly length: string;
  readonly muted?: boolean;
}

interface RangeHook {
  readonly start: string;
  readonly end: string;
  readonly trackIds: string[];
}

async function hook<T>(name: string, arg?: string): Promise<T> {
  return page.evaluate(
    ({ name: called, arg: value }) => {
      const hooks = (window as unknown as { __siannTimeline?: Record<string, (a?: string) => unknown> }).__siannTimeline;
      if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
      return hooks[called]!(value);
    },
    { name, arg },
  ) as Promise<T>;
}

async function sent(): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string }> } }).__siannClient.sent().map((r) => r.method));
}

async function rect(clipId: string): Promise<Rect> {
  await expect.poll(async () => (await hook<Rect[]>('clips')).some((r) => r.clipId === clipId)).toBe(true);
  return (await hook<Rect[]>('clips')).find((r) => r.clipId === clipId)!;
}

async function canvas(): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await page.getByTestId('timeline-canvas').boundingBox();
  if (!found) throw new Error('the timeline canvas is not laid out');
  return found;
}

async function at(x: number, y: number): Promise<{ x: number; y: number }> {
  const box = await canvas();
  return { x: box.x + x, y: box.y + y };
}

async function focusProject(): Promise<void> {
  const box = await canvas();
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
  await expect(page.getByTestId('zone-project')).toHaveAttribute('data-focused', 'true');
}

async function tool(key: string, testid: string, name: string): Promise<void> {
  await page.keyboard.press(key);
  await expect(page.getByTestId(testid)).toHaveAttribute('aria-pressed', 'true');
  expect(await hook<string>('tool')).toBe(name);
}

async function drag(from: { x: number; y: number }, to: { x: number; y: number }, modifier?: 'ControlOrMeta' | 'Alt'): Promise<void> {
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

function number(revision: string): number {
  const match = /^r(\d+)$/.exec(revision);
  if (!match) throw new Error(`not a revision: ${revision}`);
  return Number(match[1]);
}

async function head(): Promise<{ revision: string; documentHash: string }> {
  const sync = await engine!.call('session.inspect');
  return { revision: sync.revision as string, documentHash: sync.documentHash as string };
}

async function clips(): Promise<ClipJson[]> {
  const sync = (await engine!.call('session.sync')) as { chunk: { clips?: ClipJson[] }; next: string | null };
  expect(sync.next).toBeNull();
  return sync.chunk.clips ?? [];
}

// Each clip of a track as [position, sourceStart, length], by position.
async function on(trackId: string): Promise<Array<[number, number, number]>> {
  return (await clips())
    .filter((c) => c.trackId === trackId)
    .map((c): [number, number, number] => [Number(c.position.value), Number(c.sourceStart), Number(c.length)])
    .sort((a, b) => a[0] - b[0]);
}

async function painted(): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

// One operation: exactly one new revision, then `check`, then one
// session.undo from the test's client restores the previous documentHash.
async function operation(name: string, act: () => Promise<void>, check: () => Promise<void>): Promise<void> {
  const before = await head();
  const next = `r${number(before.revision) + 1}`;
  await act();
  await expect(page.getByTestId('revision'), name).toHaveText(next);
  expect((await head()).revision, `${name}: exactly one revision`).toBe(next);
  await check();
  await engine!.call('session.undo');
  const undone = await head();
  expect(undone.revision).toBe(`r${number(before.revision) + 2}`);
  expect(undone.documentHash, `${name}: one undo restores the document`).toBe(before.documentHash);
  await expect(page.getByTestId('revision')).toHaveText(undone.revision);
  await expect(page.getByTestId('timeline-error')).toHaveText('');
  await painted();
}

// Key 2 and a drag with Ctrl (no snap) from frame 36000 on trk_a's lane to
// frame 60000 on trk_b's: the range 36000-60000 over trk_a and trk_b.
async function drawRange(): Promise<RangeHook> {
  await focusProject();
  await tool('Digit2', 'tool-range', 'range');
  const a = await rect('clp_a');
  const b = await rect('clp_b');
  const view = await hook<{ framesPerPixel: number; scrollFrames: string }>('view');
  const x = (frame: number) => (frame - Number(view.scrollFrames)) / view.framesPerPixel;
  await drag(await at(x(36000), a.y + a.height / 2), await at(x(60000), b.y + b.height / 2), 'ControlOrMeta');
  await expect.poll(() => hook<RangeHook | null>('range')).toEqual({ start: '36000', end: '60000', trackIds: ['trk_a', 'trk_b'] });
  return (await hook<RangeHook>('range'))!;
}

const TRK_C = [[0, 0, 96000]];

test('key 2 and a drag select a range; Split Range (Shift+X) splits at its edges in one revision and one undo; tool-2 is in the window', async () => {
  test.setTimeout(150_000);
  await launchWith();
  for (const id of ['tool-2', 'tool-6', 'tool-7', 'tool-9']) await expect(page.locator(`[data-part="${id}"]`)).toHaveCount(1);
  const before = await head();
  await drawRange();
  expect((await head()).revision, 'drawing a range sends nothing').toBe(before.revision);
  await operation(
    'Split Range',
    () => page.keyboard.press('Shift+KeyX'),
    async () => {
      expect(await on('trk_a')).toEqual([
        [0, 0, 36000],
        [36000, 36000, 24000],
        [60000, 60000, 36000],
      ]);
      expect(await on('trk_b')).toEqual([
        [24000, 0, 12000],
        [36000, 12000, 24000],
        [60000, 36000, 12000],
      ]);
      expect(await on('trk_c')).toEqual(TRK_C);
    },
  );
});

test('Crop (Edit > Crop) trims the clips to the range in one revision and one undo', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await drawRange();
  await operation(
    'Crop',
    () => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('edit.crop')!.click()),
    async () => {
      expect(await on('trk_a')).toEqual([[36000, 36000, 24000]]);
      expect(await on('trk_b')).toEqual([[36000, 12000, 24000]]);
      expect(await on('trk_c')).toEqual(TRK_C);
    },
  );
});

test('Delete Time (Shift+Backspace) takes the range out and closes the gap in one revision and one undo', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await drawRange();
  await operation(
    'Delete Time',
    () => page.keyboard.press('Shift+Backspace'),
    async () => {
      expect(await on('trk_a')).toEqual([
        [0, 0, 36000],
        [36000, 60000, 36000],
      ]);
      expect(await on('trk_b')).toEqual([
        [24000, 0, 12000],
        [36000, 36000, 12000],
      ]);
      expect(await on('trk_c')).toEqual(TRK_C);
    },
  );
});

test('Cut Time (Ctrl+Shift+X) is Delete Time with the range in the clipboard, which Alt+V pastes at its origin', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await drawRange();
  await operation(
    'Cut Time',
    () => page.keyboard.press('ControlOrMeta+Shift+KeyX'),
    async () => {
      expect(await on('trk_a')).toEqual([
        [0, 0, 36000],
        [36000, 60000, 36000],
      ]);
      expect(await on('trk_b')).toEqual([
        [24000, 0, 12000],
        [36000, 36000, 12000],
      ]);
    },
  );
  await operation(
    'Alt+V of the cut time',
    () => page.keyboard.press('Alt+KeyV'),
    async () => {
      const added = (await clips()).filter((c) => !CLIPS.some((s) => s.clipId === c.id));
      expect(added.map((c) => [c.trackId, c.position.value, c.sourceStart, c.length]).sort()).toEqual([
        ['trk_a', '36000', '36000', '24000'],
        ['trk_b', '36000', '12000', '24000'],
      ]);
    },
  );
});

test('Insert Silence (Ctrl+Shift+E) splits at the range\'s start and moves what follows by its length in one revision and one undo', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await drawRange();
  await operation(
    'Insert Silence',
    () => page.keyboard.press('ControlOrMeta+Shift+KeyE'),
    async () => {
      expect(await on('trk_a')).toEqual([
        [0, 0, 36000],
        [60000, 36000, 60000],
      ]);
      expect(await on('trk_b')).toEqual([
        [24000, 0, 12000],
        [60000, 12000, 36000],
      ]);
      expect(await on('trk_c')).toEqual(TRK_C);
    },
  );
});

test('key 6: a click zooms in about the pointer, Alt-click zooms out, a drag zooms to the dragged range; no request is sent', async () => {
  test.setTimeout(120_000);
  await launchWith();
  await focusProject();
  await tool('Digit6', 'tool-zoom', 'zoom');
  const requests = (await sent()).length;
  const before = await hook<{ framesPerPixel: number }>('view');
  const a = await rect('clp_a');
  await page.mouse.click(...Object.values(await at(300, a.y + a.height / 2)) as [number, number]);
  await expect.poll(async () => (await hook<{ framesPerPixel: number }>('view')).framesPerPixel).toBe(before.framesPerPixel / 2);
  await page.keyboard.down('Alt');
  await page.mouse.click(...Object.values(await at(300, a.y + a.height / 2)) as [number, number]);
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await hook<{ framesPerPixel: number }>('view')).framesPerPixel).toBe(before.framesPerPixel);
  const view = await hook<{ framesPerPixel: number; scrollFrames: string; width: number }>('view');
  await drag(await at(100, a.y + a.height / 2), await at(400, a.y + a.height / 2));
  // zoomToRange of the dragged frames: 300 px of the old zoom across the view's width.
  const span = 300 * view.framesPerPixel;
  await expect.poll(async () => (await hook<{ framesPerPixel: number }>('view')).framesPerPixel).toBe(Math.max(1, Math.ceil(span / Math.floor(view.width))));
  expect((await hook<{ scrollFrames: string }>('view')).scrollFrames).toBe(String(Number(view.scrollFrames) + 100 * view.framesPerPixel));
  const added = (await sent()).slice(requests);
  expect(added.filter((m) => m === 'command.execute' || m.startsWith('transport.')), 'the Zoom tool sends no request').toEqual([]);
  expect(await hook<string[]>('selectedClips')).toEqual([]);
});

test('key 7: a click toggles a clip\'s mute, a drag over three sets them to the first one\'s state, each one revision; the muted clip is drawn dimmed', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await focusProject();
  await tool('Digit7', 'tool-mute', 'mute');
  const a = await rect('clp_a');
  await operation(
    'Mute tool click',
    async () => page.mouse.click(...Object.values(await at(a.x + 30, a.y + a.height / 2)) as [number, number]),
    async () => {
      expect((await clips()).find((c) => c.id === 'clp_a')!.muted).toBe(true);
      await expect.poll(() => hook<number | null>('clipAlpha', 'clp_a')).toBe(0.5);
      expect(await hook<number | null>('clipAlpha', 'clp_c')).toBe(1);
    },
  );
  await expect.poll(() => hook<number | null>('clipAlpha', 'clp_a')).toBe(1);
  const c = await rect('clp_c');
  // From clp_a down over clp_b to clp_c at x 400 (frame 40000, inside all three).
  await operation(
    'Mute tool drag over three',
    async () => drag(await at(400, a.y + a.height / 2), await at(400, c.y + c.height / 2)),
    async () => {
      const all = await clips();
      expect(all.map((clip) => [clip.id, clip.muted === true]).sort()).toEqual([
        ['clp_a', true],
        ['clp_b', true],
        ['clp_c', true],
      ]);
    },
  );
});

test('Shift+M mutes, Shift+U unmutes and Alt+M toggles the selected clips, each one revision and one undo', async () => {
  test.setTimeout(150_000);
  await launchWith();
  const a = await rect('clp_a');
  const b = await rect('clp_b');
  await page.mouse.click(...Object.values(await at(a.x + a.width / 2, a.y + a.height / 3)) as [number, number]);
  await page.keyboard.down('Shift');
  await page.mouse.click(...Object.values(await at(b.x + b.width / 2, b.y + b.height / 3)) as [number, number]);
  await page.keyboard.up('Shift');
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_a', 'clp_b']);
  const muted = async () => Object.fromEntries((await clips()).map((clip) => [clip.id, clip.muted === true]));
  await operation('Shift+M', () => page.keyboard.press('Shift+KeyM'), async () => expect(await muted()).toEqual({ clp_a: true, clp_b: true, clp_c: false }));
  await operation('Alt+M', () => page.keyboard.press('Alt+KeyM'), async () => expect(await muted()).toEqual({ clp_a: true, clp_b: true, clp_c: false }));
  // Unmuted again by the undo: Shift+U has nothing to do and sends nothing.
  const before = await head();
  await page.keyboard.press('Shift+KeyU');
  await painted();
  expect((await head()).revision, 'nothing to unmute').toBe(before.revision);
  await page.keyboard.press('Shift+KeyM');
  await expect(page.getByTestId('revision')).toHaveText(`r${number(before.revision) + 1}`);
  await operation('Shift+U', () => page.keyboard.press('Shift+KeyU'), async () => expect(await muted()).toEqual({ clp_a: false, clp_b: false, clp_c: false }));
});

test('key 9: holding the pointer on a clip plays from there; the release stops and puts the cursor back', async () => {
  test.setTimeout(150_000);
  await launchWith();
  await engine!.call('transport.locate', { frames: '4800' });
  const playhead = () => page.evaluate(() => (window as unknown as { __siannTransport: { playhead(): string | null } }).__siannTransport.playhead());
  await expect.poll(playhead).toBe('4800');
  await focusProject();
  await tool('Digit9', 'tool-play', 'play');
  const a = await rect('clp_a');
  const view = await hook<{ framesPerPixel: number; scrollFrames: string }>('view');
  const press = await at((48000 - Number(view.scrollFrames)) / view.framesPerPixel, a.y + a.height / 2);
  const before = await head();
  await page.mouse.move(press.x, press.y);
  await page.mouse.down();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
  // The playhead runs on from the pressed frame.
  await expect.poll(async () => Number(await playhead())).toBeGreaterThan(48000);
  await page.mouse.up();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(playhead).toBe('4800');
  const methods = (await sent()).filter((m) => m.startsWith('transport.'));
  expect(methods.slice(-4)).toEqual(['transport.locate', 'transport.play', 'transport.stop', 'transport.locate']);
  expect((await head()).revision, 'playing changes no document').toBe(before.revision);
});

test('with no audio device the Play tool is disabled and its tooltip names the reason', async () => {
  test.setTimeout(120_000);
  await launchWith({ engineArgs: ['--fake-open-failures', '1000'], device: false });
  const play = page.getByTestId('tool-play');
  await expect(play).toBeDisabled();
  // The reason is in the tool's tooltip (m5c-ui-toolbar-ruler).
  await play.hover();
  await expect(page.getByTestId('tool-tooltip')).toContainText(en['tool.playNoDevice']);
  await page.mouse.move(0, 0);
  await focusProject();
  await page.keyboard.press('Digit9');
  expect(await hook<string>('tool')).toBe('select');
  // F10 skips it.
  await page.keyboard.press('F10');
  await page.keyboard.press('F10');
  await page.keyboard.press('F10');
  await page.keyboard.press('F10');
  await page.keyboard.press('F10');
  await page.keyboard.press('F10');
  expect(await hook<string>('tool')).toBe('mute');
  await page.keyboard.press('F10');
  expect(await hook<string>('tool')).toBe('draw');
  await page.keyboard.press('F10');
  expect(await hook<string>('tool'), 'Play is skipped').toBe('select');
});

test('F9 and F10 walk the tools and wrap, F10 opens no menu bar; 1 returns to Object Selection; no tool key acts from a text field', async () => {
  test.setTimeout(120_000);
  await launchWith();
  await focusProject();
  const order = ['range', 'split', 'glue', 'erase', 'zoom', 'mute', 'draw', 'play', 'select'];
  for (const expected of order) {
    await page.keyboard.press('F10');
    await expect.poll(() => hook<string>('tool')).toBe(expected);
  }
  // Had F10 opened the menu bar, this key would go to the menu, not the dispatcher.
  await page.keyboard.press('F10');
  await page.keyboard.press('Digit1');
  await expect.poll(() => hook<string>('tool')).toBe('select');
  for (const expected of [...order].reverse().slice(1).concat('select').concat('play')) {
    await page.keyboard.press('F9');
    await expect.poll(() => hook<string>('tool')).toBe(expected);
  }
  await page.keyboard.press('Digit1');
  await expect.poll(() => hook<string>('tool')).toBe('select');
  // The info line's start field: typing a digit there changes no tool.
  const a = await rect('clp_a');
  await page.mouse.click(...Object.values(await at(a.x + a.width / 2, a.y + a.height / 3)) as [number, number]);
  await page.getByTestId('info-start').click();
  const input = page.getByTestId('info-start-input');
  await expect(input).toBeFocused();
  for (const key of ['Digit2', 'Digit6', 'Digit7', 'Digit9', 'Shift+KeyM']) await page.keyboard.press(key);
  expect(await hook<string>('tool')).toBe('select');
  await page.keyboard.press('Escape');
});

test('an engine without clip mute has no tool 7 and no box for it (m5c-ui-toolbar-ruler, 11.2); tools 2, 6 and 9 are rendered', async () => {
  test.setTimeout(150_000);
  await launchWith();
  const full = await page.locator('[data-part="tool-9"]').boundingBox();
  const capabilities = (await engine!.call('engine.capabilities')) as { commands: string[]; features: Record<string, unknown> };
  const reduced = { ...capabilities, features: { ...capabilities.features, clipMute: false } };
  const file = path.join(scratch, 'capabilities-without-clip-mute.json');
  fs.writeFileSync(file, JSON.stringify(reduced));
  engine!.close();
  engine = undefined;
  await app!.close();
  await start(path.dirname(bundle), { env: { SIANN_TEST_CAPABILITIES: file }, mute: false });
  await expect(page.locator('[data-part="tool-7"]')).toHaveCount(0);
  await expect(page.getByTestId('tool-mute')).toHaveCount(0);
  for (const id of ['tool-2', 'tool-6', 'tool-9']) await expect(page.locator(`[data-part="${id}"]`)).toHaveCount(1);
  const tools = page.locator('[data-part="tools"]');
  // An absent part takes no space: no empty box, eight buttons, and tool 9 moves left by a tool's width.
  await expect(tools.locator('.tool-empty')).toHaveCount(0);
  await expect(tools.locator('button.b')).toHaveCount(8);
  const reducedBox = await page.locator('[data-part="tool-9"]').boundingBox();
  expect(reducedBox!.x).toBeLessThan(full!.x - full!.width / 2);
  // Shift+M does nothing there.
  const before = await head();
  await focusProject();
  await page.keyboard.press('Digit7');
  expect(await hook<string>('tool')).toBe('select');
  await page.keyboard.press('Shift+KeyM');
  await painted();
  expect((await head()).revision).toBe(before.revision);
});

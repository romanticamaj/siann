// The event display's menus, the info line and the drag tooltip end to end
// (m5c-ui-clips-automation; UI redesign 11.1, "The clip's menu", "The menu of
// empty space", "The info line", "The drag tooltip and a muted clip"; the
// arrange review's event-display-a): the app on the real siann-engine, a
// seeded bundle of two tracks and three one-second clips at 120 BPM.
//
// (1) A right-click on a clip selects it and opens its menu with event-display-a's
//     items and the preset's keys; each item runs its command: one revision and
//     one undo for each edit, the transport for the locators, nothing else.
// (2) Split at Cursor is disabled with its reason while the cursor is not over
//     the clip; Mute reads Unmute on a muted clip, whose title says so.
// (3) The menu key and Shift+F10 open the menu of the selection; Escape closes it.
// (2b) A right-click on a clip inside a selection of several, not its primary
//     clip: Mute or Unmute is worded by the clicked clip's state.
// (4) The menu of empty space: Paste disabled until something is copied, then
//     pasted at the project cursor as Ctrl+V pastes, not under the pointer;
//     Move cursor here locates; Add marker here adds one marker; a tool's
//     radio chooses it.
// (5) The info line: underlined values, the tip, the fade curve button's menu is
//     one command list over the selected clips with the fade.
// (6) A clip dragged: the tooltip's second line says the move in words.
// (7) No menu on an automation row.
//
// Waits are Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { eventDisplaySettled } from './support/fidelity-session';
import { launchApp, seedBundle } from './support/seed';

const RATE = 48_000;
const BEAT = RATE / 2;

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

interface ClipRect {
  readonly clipId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ClipJson {
  readonly id: string;
  readonly muted?: boolean;
  readonly position: { value: string };
  readonly fadeIn?: { length: string; curve: string };
  readonly fadeOut?: { length: string; curve: string };
}

test.beforeEach(async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-clips-menu-'));
  const sessionDir = seedBundle(
    scratch,
    [{ id: 'trk_a', name: 'Keys' }, { id: 'trk_b', name: 'Vox' }],
    [
      { id: 'clp_1', trackId: 'trk_a', at: 2 },
      { id: 'clp_2', trackId: 'trk_a', at: 4 },
      { id: 'clp_3', trackId: 'trk_b', at: 2 },
    ],
  );
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('tool-select')).toBeVisible();
  engine = await engineClient(page);
  // Zoom Full: the three clips (2 s to 5 s) in view.
  await expect.poll(async () => (await hook<unknown[]>('clips')).length).toBe(3);
  await page.locator('.zoomer [data-command="view.zoomFull"]').click();
  await expect.poll(async () => (await hook<{ framesPerPixel: number }>('view')).framesPerPixel).not.toBe(100);
  // The zoom and the clips' rects as drawn: a click reads where the clips are.
  await eventDisplaySettled(page);
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function hook<T>(name: string, arg?: string): Promise<T> {
  return page.evaluate(
    ({ called, value }) => (window as unknown as { __siannTimeline: Record<string, (a?: string) => unknown> }).__siannTimeline[called]!(value),
    { called: name, value: arg },
  ) as Promise<T>;
}

async function rect(clipId: string): Promise<ClipRect> {
  await expect.poll(async () => (await hook<ClipRect[]>('clips')).some((c) => c.clipId === clipId)).toBe(true);
  return (await hook<ClipRect[]>('clips')).find((c) => c.clipId === clipId)!;
}

// The clip's centre as last drawn, once the canvas has stopped drawing: the
// hooks report what the last frame drew, so a rect read before a pending
// frame (a zoom, a snapshot) would send the click to where the clip was.
async function centre(clipId: string): Promise<[number, number]> {
  await eventDisplaySettled(page);
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  const r = await rect(clipId);
  return [box.x + r.x + r.width / 2, box.y + r.y + r.height / 2];
}

const number = (revision: unknown) => Number(/^r(\d+)$/.exec(String(revision))![1]);
const head = async () => {
  const sync = await engine!.call('session.inspect');
  return { revision: number(sync.revision), hash: sync.documentHash as string };
};

async function clips(): Promise<ClipJson[]> {
  return ((await engine!.call('session.sync')) as { chunk: { clips: ClipJson[] } }).chunk.clips;
}

async function undoable(name: string, act: () => Promise<void>, check: () => Promise<void>): Promise<void> {
  const before = await head();
  await act();
  await expect(page.getByTestId('revision'), name).toHaveText(`r${before.revision + 1}`);
  expect((await head()).revision, `${name}: exactly one revision`).toBe(before.revision + 1);
  await check();
  await engine!.call('session.undo');
  await expect(page.getByTestId('revision')).toHaveText(`r${before.revision + 2}`);
  expect((await head()).hash, `${name}: one undo restores the document`).toBe(before.hash);
}

async function clipMenu(clipId: string): Promise<ReturnType<Page['getByTestId']>> {
  await page.mouse.click(...(await centre(clipId)), { button: 'right' });
  const menu = page.getByTestId('clip-menu');
  await expect(menu).toBeVisible();
  return menu;
}

test('(1) a clip\'s menu: event-display-a\'s items and keys; each edit one revision and one undo', async () => {
  const menu = await clipMenu('clp_1');
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_1']);
  await expect(menu.locator('.mh')).toHaveText(/seed-square|med_seed/);
  const labels = await menu.getByRole('menuitem').evaluateAll((items) => items.map((i) => (i.firstChild?.textContent ?? '').trim()));
  expect(labels).toEqual(['Cut', 'Copy', 'Duplicate', 'Repeat…', 'Delete', 'Split at Cursor', 'Glue', 'Mute', 'Locators to Selection', 'Loop Selection', 'Zoom to Clip', 'Open in Editor', 'Show in Media']);
  await expect(menu.getByTestId('clip-menu-cut').locator('kbd')).toHaveText(process.platform === 'darwin' ? '⌘X' : 'Ctrl+X');
  await expect(menu.getByTestId('clip-menu-glue').locator('kbd')).toHaveCount(0);
  await expect(menu.locator('hr')).toHaveCount(3);
  await expect(menu.getByText(/Rename/)).toHaveCount(0);
  await undoable('Duplicate', () => menu.getByTestId('clip-menu-duplicate').click(), async () => {
    expect(await clips()).toHaveLength(4);
  });
  await undoable('Delete', async () => (await clipMenu('clp_1')).getByTestId('clip-menu-delete').click(), async () => {
    expect((await clips()).map((c) => c.id)).not.toContain('clp_1');
  });
  await undoable('Mute', async () => (await clipMenu('clp_1')).getByTestId('clip-menu-mute').click(), async () => {
    expect((await clips()).find((c) => c.id === 'clp_1')!.muted).toBe(true);
  });
  // Locators to Selection moves the locators, not the document's clips.
  await (await clipMenu('clp_1')).getByTestId('clip-menu-locators').click();
  await expect.poll(() => hook<unknown>('locatorBand')).not.toBeNull();
  // Show in Media opens the Media tab with the clip's file selected.
  await (await clipMenu('clp_1')).getByTestId('clip-menu-showMedia').click();
  await expect(page.getByTestId('media-tab')).toBeVisible();
  await expect(page.getByTestId('media-row-med_seed')).toHaveAttribute('aria-selected', 'true');
});

test('(2) Split at Cursor disabled with its reason off the clip; Unmute and the muted title on a muted clip', async () => {
  await engine!.call('transport.locate', { frames: '0' });
  const menu = await clipMenu('clp_1');
  const split = menu.getByTestId('clip-menu-split');
  await expect(split).toHaveAttribute('aria-disabled', 'true');
  await expect(split.locator('small')).toHaveText(en['clipMenu.reason.cursor']);
  const before = await head();
  await split.click({ force: true });
  expect((await head()).revision, 'a disabled item does nothing').toBe(before.revision);
  await page.keyboard.press('Escape');
  await engine!.call('command.execute', { commands: [{ op: 'clip.set_mute', clipId: 'clp_1', muted: true }] });
  await expect.poll(async () => (await hook<Array<{ clipId: string; title: string }>>('clips')).find((c) => c.clipId === 'clp_1')?.title).toMatch(/ · Muted$/);
  await expect((await clipMenu('clp_1')).getByTestId('clip-menu-mute')).toContainText('Unmute');
  await page.keyboard.press('Escape');
  // With the cursor inside the clip Split at Cursor splits it: one revision.
  await engine!.call('transport.locate', { frames: String(2 * RATE + BEAT) });
  await undoable('Split at Cursor', async () => (await clipMenu('clp_1')).getByTestId('clip-menu-split').click(), async () => {
    expect(await clips()).toHaveLength(4);
  });
});

test('(2b) in a selection of several the menu is the clicked clip\'s: Unmute on a muted clip that is not the primary one, Mute on the unmuted one', async () => {
  await engine!.call('command.execute', { commands: [{ op: 'clip.set_mute', clipId: 'clp_2', muted: true }] });
  await expect.poll(async () => (await hook<Array<{ clipId: string; title: string }>>('clips')).find((c) => c.clipId === 'clp_2')?.title).toMatch(/ · Muted$/);
  // clp_2 (muted), then Shift+click clp_1 (not muted): clp_1 is the primary clip.
  await page.mouse.click(...(await centre('clp_2')));
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await centre('clp_1')));
  await page.keyboard.up('Shift');
  await expect.poll(async () => [...(await hook<string[]>('selectedClips'))].sort()).toEqual(['clp_1', 'clp_2']);
  expect(await hook<string | null>('primaryClip'), 'the Shift+clicked clip is the primary one').toBe('clp_1');
  const menu = await clipMenu('clp_2');
  await expect.poll(async () => [...(await hook<string[]>('selectedClips'))].sort(), 'a clip inside the selection keeps it').toEqual(['clp_1', 'clp_2']);
  await expect(menu.locator('.mh')).toHaveText('2 clips');
  await expect(menu.getByTestId('clip-menu-mute')).toHaveText(/^Unmute/);
  await page.keyboard.press('Escape');
  await expect((await clipMenu('clp_1')).getByTestId('clip-menu-mute')).toHaveText(/^Mute/);
  await page.keyboard.press('Escape');
});

test('(3) the menu key and Shift+F10 open the menu of the selection; Escape closes it and gives the focus back', async () => {
  await page.mouse.click(...(await centre('clp_2')));
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_2']);
  await page.keyboard.press('Shift+F10');
  const menu = page.getByTestId('clip-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('clip-menu-cut')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByTestId('clip-menu-copy')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.keyboard.press('ContextMenu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  // Two clips selected: the head is the count.
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await centre('clp_3')));
  await page.keyboard.up('Shift');
  await page.keyboard.press('Shift+F10');
  await expect(menu.locator('.mh')).toHaveText('2 clips');
  await page.keyboard.press('Escape');
});

test('(4) the menu of empty space: Paste after a copy at the project cursor as its key pastes, Move cursor here, Add marker here, a tool chosen', async () => {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  // Vox's lane after clp_3 (2 s to 3 s): empty space.
  const r = await rect('clp_3');
  const empty: [number, number] = [box.x + box.width - 40, box.y + r.y + r.height / 2];
  await page.mouse.click(...empty, { button: 'right' });
  const menu = page.getByTestId('event-display-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('event-display-menu-paste')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu.getByTestId('event-display-menu-paste').locator('small')).toHaveText(en['clipMenu.reason.clipboard']);
  await expect(menu.getByRole('menuitemradio')).toHaveCount(9);
  await expect(menu.getByRole('menuitemradio', { name: /Object Selection/ })).toHaveAttribute('aria-checked', 'true');
  // A tool chosen from the menu.
  await menu.getByRole('menuitemradio', { name: /Split/ }).click();
  await expect(page.getByTestId('tool-split')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Digit1');
  // Copy, then Paste: one revision, the copy at the project cursor (6 s) as Ctrl+V pastes it, not
  // where the right-click was (the lane's right end, where "Move cursor here" goes).
  await page.mouse.click(...(await centre('clp_1')));
  await page.keyboard.press('ControlOrMeta+KeyC');
  const cursor = 6 * RATE;
  await engine!.call('transport.locate', { frames: String(cursor) });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannTransport: { playhead(): string | null } }).__siannTransport.playhead())).toBe(String(cursor));
  await page.mouse.click(...empty, { button: 'right' });
  await expect(menu.getByTestId('event-display-menu-paste')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(menu.getByTestId('event-display-menu-paste')).toHaveText(/^Paste\s*Ctrl\+V$/);
  await undoable('Paste', () => menu.getByTestId('event-display-menu-paste').click(), async () => {
    const now = await clips();
    expect(now).toHaveLength(4);
    const pasted = now.find((c) => !['clp_1', 'clp_2', 'clp_3'].includes(c.id))!;
    expect(pasted.position.value, 'pasted at the project cursor').toBe(String(cursor));
  });
  // Ctrl+V pastes at the same place: the item and its key are one command.
  await undoable('Ctrl+V', () => page.keyboard.press('ControlOrMeta+KeyV'), async () => {
    const pasted = (await clips()).find((c) => !['clp_1', 'clp_2', 'clp_3'].includes(c.id))!;
    expect(pasted.position.value).toBe(String(cursor));
  });
  // Move cursor here: a transport.locate, no revision.
  const before = await head();
  await page.mouse.click(...empty, { button: 'right' });
  await menu.getByTestId('event-display-menu-locate').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannTransport: { playhead(): string | null } }).__siannTransport.playhead())).not.toBe('0');
  expect((await head()).revision).toBe(before.revision);
  // Add marker here: one marker.add.
  await undoable('Add marker here', async () => {
    await page.mouse.click(...empty, { button: 'right' });
    await menu.getByTestId('event-display-menu-marker').click();
  }, async () => {
    // The engine's document, not the canvas's hook, which reports the markers as last drawn.
    expect(((await engine!.call('session.sync')) as { chunk: { markers?: unknown[] } }).chunk.markers ?? []).toHaveLength(1);
    await expect.poll(async () => (await hook<unknown[]>('markers')).length).toBe(1);
  });
});

test('(5) the info line: six underlined values and the tip; the fade curve menu is one command list over the selected clips with the fade', async () => {
  await engine!.call('command.execute', {
    commands: [
      { op: 'clip.set_fade', clipId: 'clp_1', fadeIn: { length: '4800', curve: 'linear' } },
      { op: 'clip.set_fade', clipId: 'clp_3', fadeIn: { length: '2400', curve: 'linear' } },
    ],
  });
  // Shift-click toggles a clip in (selection.ts); the last one clicked, clp_1, is the primary one.
  await page.mouse.click(...(await centre('clp_2')));
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_2']);
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await centre('clp_3')));
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_2', 'clp_3']);
  await page.mouse.click(...(await centre('clp_1')));
  await page.keyboard.up('Shift');
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual(['clp_2', 'clp_3', 'clp_1']);
  const line = page.getByTestId('info-line');
  await expect(line.locator('b.num.ed')).toHaveCount(6);
  await expect(line.locator('.tip')).toHaveText(en['info.tip']);
  const curve = line.getByRole('button', { name: /Fade-in curve: Linear/ });
  // The tip is whole or left out, never cut to an ellipsis (11.1): beside this clip's name and the fade's curve
  // button the line has no room for it, so it is not shown; with the fades' fields gone (no fade handler) it would be.
  await expect(curve).toBeVisible();
  const tip = await line.locator('.tip').evaluate((el) => ({ shown: getComputedStyle(el).visibility !== 'hidden', cut: el.scrollWidth > el.clientWidth }));
  expect(tip.shown, `the tip is shown exactly when it is whole ${JSON.stringify(tip)}`).toBe(!tip.cut);
  await expect(curve).toHaveAttribute('aria-haspopup', 'menu');
  await curve.click();
  const menu = page.getByTestId('fade-curve-menu');
  await expect(menu.getByRole('menuitemradio', { name: 'Linear' })).toHaveAttribute('aria-checked', 'true');
  await undoable('the curve for every selected clip with the fade', () => menu.getByRole('menuitemradio', { name: 'Equal power' }).click(), async () => {
    const now = await clips();
    expect(now.find((c) => c.id === 'clp_1')!.fadeIn).toEqual({ length: '4800', curve: 'equal_power' });
    expect(now.find((c) => c.id === 'clp_3')!.fadeIn).toEqual({ length: '2400', curve: 'equal_power' });
    expect(now.find((c) => c.id === 'clp_2')!.fadeIn, 'a clip without the fade is left alone').toBeUndefined();
  });
  // Nothing selected (a click on empty space): the hint line says what a right-click does.
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  const vox = await rect('clp_3');
  await page.mouse.click(box.x + box.width - 40, box.y + vox.y + vox.height / 2);
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual([]);
  await expect(line).toContainText(en['info.rightClick']);
});

test('(6) a clip dragged: the tooltip\'s second line says the move in words', async () => {
  const [x, y] = await centre('clp_1');
  const v = await hook<{ framesPerPixel: number }>('view');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + BEAT / v.framesPerPixel, y, { steps: 8 });
  const tip = page.getByTestId('drag-tooltip');
  await expect(tip).toBeVisible();
  await expect(tip.locator('small')).toHaveText(/beat.* later/);
  // The shared two-line .tooltip (11.1): the position alone on the first
  // line, the words in place of the tick delta, the shared look.
  await expect(tip).toHaveClass(/(^|\s)tooltip(\s|$)/);
  const first = await tip.evaluate((el) => (el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild.textContent ?? '' : ''));
  expect(first.trim()).toMatch(/^\d+\.\d+\.\d{3}$/);
  const look = await tip.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement('div');
    probe.style.background = 'var(--bg-0)';
    probe.style.borderColor = 'var(--line-2)';
    document.body.appendChild(probe);
    const want = getComputedStyle(probe);
    const out = { background: style.backgroundColor === want.backgroundColor, border: style.borderTopWidth !== '0px' && style.borderTopColor === want.borderTopColor, shadow: style.boxShadow !== 'none' };
    probe.remove();
    return out;
  });
  expect(look).toEqual({ background: true, border: true, shadow: true });
  // In Chinese the second line is at least 11 px (11.2).
  await page.evaluate(() => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale('zh-Hant'));
  await expect(page.locator('html')).toHaveAttribute('data-locale', 'zh-Hant');
  await page.mouse.move(x + (2 * BEAT) / v.framesPerPixel, y, { steps: 4 });
  await expect(tip.locator('small')).toHaveText(/^往後/);
  expect(await tip.locator('small').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(11);
  // The tooltip stays inside the event display (11.1): with the pointer at the
  // display's right edge it is at the pointer's left, at the bottom above it,
  // and no line of it is cut (the Chinese words are the widest).
  const inside = async (label: string): Promise<void> => {
    await expect(tip).toBeVisible();
    const m = await tip.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const host = (el as HTMLElement).offsetParent!.getBoundingClientRect();
      return { left: box.left - host.left, top: box.top - host.top, right: host.right - box.right, bottom: host.bottom - box.bottom, cut: el.scrollWidth - el.clientWidth };
    });
    expect(Math.min(m.left, m.top, m.right, m.bottom), `${label}: inside its container ${JSON.stringify(m)}`).toBeGreaterThanOrEqual(0);
    expect(m.cut, `${label}: not cut`).toBeLessThanOrEqual(0);
  };
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width - 3, y, { steps: 6 });
  await inside('right edge');
  await page.mouse.move(canvas.x + canvas.width - 3, canvas.y + canvas.height - 3, { steps: 6 });
  await inside('right and bottom edges');
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height - 3, { steps: 6 });
  await inside('bottom edge');
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('(7) no menu on an automation row', async () => {
  await page.getByTestId('track-lanes-trk_a').click();
  await expect(page.getByTestId('lane-head-track:trk_a/gain')).toBeVisible();
  // The canvas lays the row out a frame after the header shows (later still in a window that is not drawn).
  const laneRows = () => hook<Array<{ key: string; y: number; height: number }>>('laneRows');
  await expect.poll(async () => (await laneRows()).some((r) => r.key === 'track:trk_a/gain')).toBe(true);
  const gain = (await laneRows()).find((r) => r.key === 'track:trk_a/gain')!;
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width - 40, box.y + gain.y + gain.height / 2, { button: 'right' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const id of ['clip-menu', 'event-display-menu']) await expect(page.getByTestId(id), id).toHaveCount(0);
});

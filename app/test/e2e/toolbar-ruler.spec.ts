// The toolbar, the zoom control, the ruler's menu and the marker head end to
// end (m5c-ui-toolbar-ruler; UI redesign 3.2, 3.6, 11.1). The app runs the
// real siann-engine on the fake device under SIANN_SHELL_TEST=1 on a bundle
// seeded with siann-cli; waits are Playwright condition waits.
//
// (a) The grid menu offers Bar, Beat, 1/2 to 1/32, Triplets and Adapt to Zoom;
//     a dragged clip lands on the chosen value (1/8, then 1/8 triplet); the
//     hint says what snapping does and the grid field reads the value.
// (b) The tools' tooltip opens on hover and on keyboard focus: the name, the
//     key and one sentence; the button has no title.
// (c) With no clip selected the info line names the active tool and its
//     sentence; with a clip its fields come back.
// (d) The zoom control's Selection zooms to the selected clip.
// (e) The ruler's right-click menu: Move cursor here sends one
//     transport.locate; Set left locator here one session.set_locators;
//     Add marker here one marker.add, undone by one Ctrl+Z; the ruler's
//     labels never show raw ticks.
// (f) The marker head: + Marker adds one marker at the cursor; + Cycle is
//     aria-disabled without locators and adds one cycle marker over them with
//     them; Go to lists the markers and moves the cursor; a marker's
//     right-click menu renames and deletes, one revision each.
// (g) A right-click on either half of the snap field opens the type menu.
// (h) The ruler's menu takes the frame under the pointer snapped as a
//     locator click is (Bar: Move cursor here locates to the bar).
// (i) A right-click on the marker row's empty space opens nothing; the lanes
//     still open the event display's menu.
// (j) The tool icons, the <em> values, "Markers" and the head's words are
//     --tx-2, a hovered tool --tx-1 on --bg-3, as the review's mockup.
// (k) What cannot be chosen keeps 4.5 to 1 (11.1, "Styles"; 11.2): Triplets
//     under Adapt to Zoom and a locator item of the ruler's menu are
//     --tx-hint with their reason written at their right; + Cycle, Go to and
//     the zoom control's Selection are --tx-hint. The menus' sentences (the
//     snap types', Adapt to Zoom's) are in the UI font, not the number font.
//     Run after (d), before (e) sets the locators.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { launchApp, seedBundle } from './support/seed';
import { TOKENS } from '../../src/renderer/tokens';
import { chooseGrid, setTriplet } from './support/toolbar';

const RATE = 48000;
// 120 BPM: an eighth is 0.25 s, an eighth triplet a third of a beat.
const EIGHTH = RATE / 4;
const EIGHTH_T = RATE / 6;
const RULER_Y = 20;
const ROW_Y = 50;

interface View {
  readonly framesPerPixel: number;
  readonly scrollFrames: string;
}

interface Request {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Shape {
  readonly kind: 'position' | 'cycle';
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly position: string;
  readonly length?: string;
  readonly label: { readonly x: number; readonly y: number; readonly width: number };
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.describe.configure({ mode: 'serial' });

async function launch(): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('clip-count')).toHaveText('1');
  engine = await engineClient(page);
}

test.beforeAll(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-toolbar-ruler-'));
  sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Keys' }], [{ id: 'clp_1', trackId: 'trk_a', at: 0.5 }]);
  await launch();
});

test.afterAll(async () => {
  engine?.close();
  await app?.close().catch(() => undefined);
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function hook<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ({ name: called, args: values }) => {
      const hooks = (window as unknown as { __siannTimeline?: Record<string, (...a: unknown[]) => unknown> }).__siannTimeline;
      if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
      return hooks[called]!(...values);
    },
    { name, args },
  ) as Promise<T>;
}

const view = () => hook<View>('view');
const shapes = () => hook<Shape[]>('markers');

async function canvas(): Promise<Rect> {
  const found = await page.getByTestId('timeline-canvas').boundingBox();
  if (!found) throw new Error('the timeline canvas is not laid out');
  return found;
}

async function at(x: number, y: number): Promise<{ x: number; y: number }> {
  const box = await canvas();
  return { x: box.x + x, y: box.y + y };
}

async function xOf(frame: number | bigint): Promise<number> {
  const v = await view();
  return (Number(frame) - Number(v.scrollFrames)) / v.framesPerPixel;
}

async function sent(): Promise<Request[]> {
  return page.evaluate(() => {
    const client = (window as unknown as { __siannClient?: { sent(): Request[] } }).__siannClient;
    if (!client) throw new Error('window.__siannClient is missing (SIANN_SHELL_TEST=1)');
    return client.sent().map((r) => ({ method: r.method, params: r.params }));
  });
}

const count = async (method: string) => (await sent()).filter((r) => r.method === method).length;
// The command.execute requests that carry an op (session.set_locators is a command op).
const countOp = async (op: string) =>
  (await sent()).filter((r) => r.method === 'command.execute' && ((r.params as { commands?: Array<{ op: string }> } | undefined)?.commands ?? []).some((c) => c.op === op)).length;

async function head(): Promise<{ revision: string; documentHash: string }> {
  const sync = await engine!.call('session.inspect');
  return { revision: sync.revision as string, documentHash: sync.documentHash as string };
}

const next = (revision: string) => `r${Number(/^r(\d+)$/.exec(revision)![1]) + 1}`;

async function focusProject(): Promise<void> {
  const box = await canvas();
  // Empty space above the zoom control, which sits at the lower right.
  await page.mouse.click(box.x + box.width - 20, box.y + box.height - 40);
}

async function clipStart(): Promise<number> {
  const { entities } = (await engine!.call('session.fetch', { refs: ['clip:clp_1'] })) as { entities: Array<{ entity?: { position: { value: string } } }> };
  return Number(entities[0]!.entity!.position.value);
}

async function clipRect(): Promise<Rect> {
  const clips = await hook<Array<Rect & { clipId: string }>>('clips');
  return clips.find((c) => c.clipId === 'clp_1')!;
}

// One edit: one more command.execute, one revision.
async function oneEdit(name: string, act: () => Promise<void>): Promise<void> {
  const before = await head();
  const wired = await count('command.execute');
  await act();
  await expect(page.getByTestId('revision'), name).toHaveText(next(before.revision));
  expect(await count('command.execute'), `${name}: one command.execute`).toBe(wired + 1);
}

test('(a) the grid menu: the note values, Triplets and Adapt to Zoom; a drag lands on 1/8 and on 1/8 triplet; the hint says so', async () => {
  const field = page.getByTestId('grid-type');
  await field.click();
  const menu = page.getByTestId('grid-type-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Bar', 'Beat', '1/2', '1/4', '1/8', '1/16', '1/32', /^Adapt to Zoom/]);
  await expect(menu.getByTestId('grid-triplets')).toHaveAttribute('role', 'menuitemcheckbox');
  // Triplets do not apply to Adapt to Zoom (the default).
  await expect(menu.getByTestId('grid-triplets')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await chooseGrid(page, '1/8');
  await expect(field.locator('em')).toHaveText('1/8');
  await expect(page.getByTestId('snap-hint')).toHaveText('Snap: Grid 1/8');
  // A drag by a number of frames, at the view's zoom.
  const drag = async (frames: number) => {
    const dx = Math.round(frames / (await view()).framesPerPixel);
    const r = await clipRect();
    const box = await canvas();
    const from = { x: box.x + r.x + Math.min(20, r.width / 2), y: box.y + r.y + r.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y, { steps: 3 });
    await page.mouse.move(from.x + dx, from.y, { steps: 3 });
    await page.mouse.up();
  };
  const before = await clipStart();
  // Well over half a step, so the clip leaves its line whatever the zoom.
  await drag(EIGHTH * 1.4);
  await expect.poll(clipStart).not.toBe(before);
  expect((await clipStart()) % EIGHTH).toBe(0);

  await setTriplet(page, true);
  await expect(field.locator('em')).toHaveText('1/8T');
  await expect(page.getByTestId('snap-hint')).toHaveText('Snap: Grid 1/8 triplet');
  const second = await clipStart();
  await drag(EIGHTH_T * 1.3);
  await expect.poll(clipStart).not.toBe(second);
  expect((await clipStart()) % EIGHTH_T).toBe(0);
  await setTriplet(page, false);
  await chooseGrid(page, 'adapt');
  await expect(page.getByTestId('snap-hint')).toHaveText('Snap: Grid, adapt to zoom');
  // Snap off: the hint says how to skip snapping once.
  await page.getByTestId('snap-toggle').click();
  await expect(page.getByTestId('snap-hint')).toHaveText(/^Snap is off/);
  await page.getByTestId('snap-toggle').click();
});

test('(b) the tooltip opens on hover and on keyboard focus with the name, the key and a sentence; no title', async () => {
  const split = page.getByTestId('tool-split');
  expect(await split.getAttribute('title')).toBeNull();
  await split.hover();
  const tip = page.locator('.tooltip[role="tooltip"]');
  await expect(tip).toBeVisible();
  await expect(tip.locator('kbd')).toHaveText('3');
  await expect(tip.locator('small')).toHaveText(/Ctrl|⌘/);
  await expect(split).toHaveAttribute('aria-describedby', (await tip.getAttribute('id'))!);
  await page.mouse.move(10, 10);
  await expect(tip).toHaveCount(0);
  await page.getByTestId('tool-select').focus();
  await expect(tip).toBeVisible();
  await expect(tip.locator('kbd')).toHaveText('1');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
});

test('(c) with no clip selected the info line names the tool and its sentence; a clip brings the fields back', async () => {
  await focusProject();
  await page.keyboard.press('Escape');
  const line = page.locator('[data-part="info-line"]');
  await expect(line).toHaveClass(/hintmode/);
  await expect(line.locator('b')).toHaveText('Object Selection Tool');
  await page.keyboard.press('Digit3');
  await expect(line.locator('b')).toHaveText('Split Tool');
  await page.keyboard.press('Digit1');
  await expect(line.locator('b')).toHaveText('Object Selection Tool');
  const r = await clipRect();
  const box = await canvas();
  // Near the clip's start: the drags of (a) may have taken its end out of view.
  await page.mouse.click(box.x + r.x + 20, box.y + r.y + r.height * 0.75);
  await expect(line).not.toHaveClass(/hintmode/);
  await expect(page.getByTestId('info-start')).toBeVisible();
});

test('(d) the zoom control\'s Selection zooms to the selected clip', async () => {
  const selection = page.locator('.zoomer [data-command="view.zoomSelection"]');
  await expect(selection).not.toHaveAttribute('aria-disabled', 'true');
  const fpp = (await view()).framesPerPixel;
  await selection.click();
  await expect.poll(async () => (await view()).framesPerPixel).not.toBe(fpp);
  await page.locator('.zoomer [data-command="view.zoomFull"]').click();
  await focusProject();
  await page.keyboard.press('Escape');
  await expect(selection).toHaveAttribute('aria-disabled', 'true');
});

const rgbOf = (token: keyof typeof TOKENS) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(TOKENS[token] as string)![1]!;
  return `rgb(${[0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
};

// WCAG 2's contrast ratio of two computed rgb() colours.
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = /rgb\((\d+), (\d+), (\d+)\)/.exec(c)!.slice(1).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

test('(k) what cannot be chosen is --tx-hint with its reason; the menus\' sentences are in the UI font', async () => {
  const style = (selector: string) => page.locator(selector).first().evaluate((el) => ({ color: getComputedStyle(el).color, font: getComputedStyle(el).fontFamily }));
  const surface = rgbOf('bg-2');
  const readable = async (name: string, selector: string) => {
    const { color } = await style(selector);
    expect(color, name).toBe(rgbOf('tx-hint'));
    expect(contrast(color, surface), `${name}: ${color} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  };
  await page.mouse.move(5, 5);
  // No clip is selected ((d) ended so), no locator and no marker yet.
  await expect(page.locator('.zoomer [data-command="view.zoomSelection"]')).toHaveAttribute('aria-disabled', 'true');
  await readable('the zoom control\'s Selection', '.zoomer [data-command="view.zoomSelection"]');
  await expect(page.getByTestId('marker-add-cycle')).toHaveAttribute('aria-disabled', 'true');
  await readable('+ Cycle', '[data-testid=marker-add-cycle] > span');
  await expect(page.getByTestId('marker-go-to')).toHaveAttribute('aria-disabled', 'true');
  await readable('Go to', '[data-testid=marker-go-to] > span');
  // The grid menu under Adapt to Zoom: Triplets with its reason; Adapt to Zoom's sentence in the UI font.
  await page.getByTestId('grid-type').click();
  const grid = page.getByTestId('grid-type-menu');
  await expect(grid).toBeVisible();
  await expect(grid.getByTestId('grid-triplets')).toHaveAttribute('aria-disabled', 'true');
  await expect(grid.getByTestId('grid-triplets').locator('small')).toHaveText('Triplets apply to the note values only');
  await readable('Triplets', '[data-testid=grid-triplets]');
  await readable('Triplets\' reason', '[data-testid=grid-triplets] small');
  await expect(grid.getByTestId('grid-type-adapt').locator('small')).toHaveText('finer as you zoom in');
  expect((await style('[data-testid=grid-type-adapt] small')).font).not.toMatch(/JetBrains/);
  await page.keyboard.press('Escape');
  await expect(grid).toHaveCount(0);
  // The snap type menu's four sentences, in the UI font.
  await page.getByTestId('snap-type').click();
  const types = page.getByTestId('snap-type-menu');
  await expect(types.locator('.mi small')).toHaveCount(4);
  for (const font of await types.locator('.mi small').evaluateAll((els) => els.map((el) => getComputedStyle(el).fontFamily))) expect(font).not.toMatch(/JetBrains/);
  await expect(types.locator('.mi kbd')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(types).toHaveCount(0);
  // The ruler's menu without locators: Set left locator here with its reason in place of its gesture.
  const box = await canvas();
  await page.mouse.click(box.x + 200, box.y + RULER_Y, { button: 'right' });
  const ruler = page.getByTestId('ruler-menu');
  await expect(ruler).toBeVisible();
  const left = ruler.getByTestId('ruler-menu-left');
  await expect(left).toHaveAttribute('aria-disabled', 'true');
  await expect(left.locator('small')).toHaveText('Set the right locator first');
  await expect(left.locator('kbd')).toHaveCount(0);
  await readable('Set left locator here', '[data-testid=ruler-menu-left]');
  await page.keyboard.press('Escape');
  await expect(ruler).toHaveCount(0);
});

test('(e) the ruler\'s menu moves the cursor, sets the left locator and adds a marker; the ruler shows no raw ticks', async () => {
  // From the session's start, zoomed out until six seconds are in view ((d) zoomed in on the clip).
  await focusProject();
  await page.keyboard.press('Shift+KeyF');
  await expect.poll(async () => (await view()).scrollFrames).toBe('0');
  for (let i = 0; i < 12; i += 1) {
    const v = await view();
    if (v.framesPerPixel * v.width >= RATE * 6) break;
    await page.keyboard.press('KeyG');
    await expect.poll(async () => (await view()).framesPerPixel).toBeGreaterThan(v.framesPerPixel);
  }
  const labels = await hook<string[]>('rulerLabels');
  expect(labels.length).toBeGreaterThan(0);
  for (const label of labels) expect(label).toMatch(/^\d+(\.[1-4]){0,2}$/);
  const open = async (frame: number) => {
    const point = await at(await xOf(frame), RULER_Y);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    const menu = page.getByTestId('ruler-menu');
    await expect(menu).toBeVisible();
    return menu;
  };
  // Move cursor here.
  let menu = await open(RATE * 2);
  await expect(menu.locator('.mh')).toHaveText(/^Position \d/);
  await expect(menu.getByRole('menuitem')).toHaveText([/^Move cursor here/, /^Set left locator here/, /^Set right locator here/, /^Add marker here/]);
  const locates = await count('transport.locate');
  await menu.getByRole('menuitem', { name: /Move cursor here/ }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => count('transport.locate')).toBe(locates + 1);
  // Set right, then left locator here: one session.set_locators each.
  menu = await open(RATE * 4);
  const setLocators = await countOp('session.set_locators');
  await menu.getByRole('menuitem', { name: /Set right locator here/ }).click();
  await expect.poll(() => countOp('session.set_locators')).toBe(setLocators + 1);
  menu = await open(RATE);
  await menu.getByRole('menuitem', { name: /Set left locator here/ }).click();
  await expect.poll(() => countOp('session.set_locators')).toBe(setLocators + 2);
  // The left locator cannot pass the right one: aria-disabled with its reason.
  menu = await open(RATE * 5);
  const left = menu.getByRole('menuitem', { name: /Set left locator here/ });
  await expect(left).toHaveAttribute('aria-disabled', 'true');
  await expect(left.locator('small')).toHaveText('The left locator must stay before the right one');
  await page.keyboard.press('Escape');
  // Add marker here: one marker.add, undone by one Ctrl+Z.
  const before = await head();
  const markers = (await shapes()).length;
  menu = await open(RATE * 3);
  await oneEdit('add marker here', () => menu.getByRole('menuitem', { name: /Add marker here/ }).click());
  await expect.poll(async () => (await shapes()).length).toBe(markers + 1);
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => (await head()).documentHash).toBe(before.documentHash);
  // The app has the undo too: the marker is gone from the row.
  await expect.poll(async () => (await shapes()).length).toBe(markers);
});

test('(f) the marker head: + Marker, + Cycle over the locators, Go to, and a marker\'s menu renames and deletes', async () => {
  const headEl = page.locator('[data-part="marker-head"]');
  const add = headEl.getByTestId('marker-add');
  const cycle = headEl.getByTestId('marker-add-cycle');
  const goTo = headEl.getByTestId('marker-go-to');
  // The locators were set in (e): + Cycle is enabled.
  await expect(cycle).not.toHaveAttribute('aria-disabled', 'true');
  const markers = (await shapes()).length;
  await oneEdit('+ Marker', () => add.click());
  await expect.poll(async () => (await shapes()).length).toBe(markers + 1);
  // The locators (e) set, at the frames under the pointer: the cycle marker is their range.
  const band = (await hook<{ left: string; right: string } | null>('locatorBand'))!;
  await oneEdit('+ Cycle', () => cycle.click());
  await expect.poll(async () => (await shapes()).some((s) => s.kind === 'cycle')).toBe(true);
  const made = (await shapes()).find((s) => s.kind === 'cycle')!;
  expect(made.position).toBe(band.left);
  expect(made.length).toBe(String(Number(band.right) - Number(band.left)));
  expect(Math.abs(Number(band.left) - RATE)).toBeLessThanOrEqual((await view()).framesPerPixel);
  // Go to: the markers, a click moves the cursor.
  await goTo.click();
  const list = page.getByTestId('marker-go-menu');
  await expect(list).toBeVisible();
  await expect(list.locator('.mh').first()).toHaveText('Markers');
  // The list is drawn at the page's level (shell/Overlay.tsx), not inside the
  // track list's .headers (z-index 1), so the zones' divider (z-index 2) does
  // not paint over it: along every heading and item, the element on top at
  // each pixel is the list's own.
  await expect(list.locator('.mh')).toHaveCount(2);
  const stacking = await list.evaluate((el) => {
    const covered: string[] = [];
    for (const row of el.querySelectorAll<HTMLElement>('.mh, .mi')) {
      const r = row.getBoundingClientRect();
      for (let x = Math.ceil(r.left); x < Math.floor(r.right); x += 1) {
        const top = document.elementFromPoint(x, r.top + r.height / 2);
        if (top && el.contains(top)) continue;
        covered.push(`"${(row.textContent ?? '').trim()}" at x ${x} by ${top ? `${top.tagName.toLowerCase()}.${top.className}` : 'nothing'}`);
        break;
      }
    }
    return { parent: el.parentElement === document.body, covered };
  });
  expect(stacking.covered).toEqual([]);
  expect(stacking.parent).toBe(true);
  // Escape closes it and the focus is back on Go to; it opens again.
  await expect(list.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(goTo).toBeFocused();
  await goTo.click();
  await expect(list).toBeVisible();
  const locates = await count('transport.locate');
  await list.getByRole('menuitem').first().click();
  await expect(list).toHaveCount(0);
  await expect.poll(() => count('transport.locate')).toBe(locates + 1);
  // A marker's menu: Rename opens the in-place field; Delete removes it.
  const position = (await shapes()).find((s) => s.kind === 'position')!;
  const point = await at(position.label.x + 4, ROW_Y);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = page.getByTestId('marker-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.mh')).toHaveText(new RegExp(`^Marker ${position.number}`));
  await menu.getByRole('menuitem', { name: /^Rename/ }).click();
  const field = page.getByTestId('marker-rename');
  await expect(field).toBeFocused();
  await oneEdit('rename', async () => {
    await field.fill('Bridge');
    await page.keyboard.press('Enter');
  });
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await expect(menu).toBeVisible();
  await oneEdit('delete', () => menu.getByRole('menuitem', { name: /^Delete marker/ }).click());
  await expect.poll(async () => (await shapes()).some((s) => s.id === position.id)).toBe(false);
});

test('(g) a right-click on either half of the snap field opens the snap type menu', async () => {
  const menu = page.getByTestId('snap-type-menu');
  const on = await page.getByTestId('snap-toggle').getAttribute('aria-pressed');
  for (const half of ['snap-toggle', 'snap-type']) {
    await page.getByTestId(half).click({ button: 'right' });
    await expect(menu, half).toBeVisible();
    await expect(menu.getByRole('menuitemradio')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  // The right-click did not turn snap on or off.
  await expect(page.getByTestId('snap-toggle')).toHaveAttribute('aria-pressed', on!);
});

test('(h) the ruler\'s menu works at the frame under the pointer snapped as a locator click is', async () => {
  await chooseGrid(page, 'bar');
  await expect(page.getByTestId('snap-toggle')).toHaveAttribute('aria-pressed', 'true');
  // 120 BPM in 4/4: a bar is two seconds. A point well inside bar 2 snaps to its start or to bar 3's.
  const BAR = RATE * 2;
  const frame = BAR + Math.round(BAR * 0.3);
  const point = await at(await xOf(frame), RULER_Y);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = page.getByTestId('ruler-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.mh')).toHaveText('Position 2');
  const before = (await sent()).length;
  await menu.getByRole('menuitem', { name: /Move cursor here/ }).click();
  await expect.poll(async () => (await sent()).slice(before).find((r) => r.method === 'transport.locate')?.params.frames).toBe(String(BAR));
  await chooseGrid(page, 'adapt');
});

test('(i) a right-click on the marker row\'s empty space opens nothing; the lanes still open the event display\'s menu', async () => {
  const box = await canvas();
  const menus = ['ruler-menu', 'marker-menu', 'event-display-menu'];
  // The lanes: the event display's own menu (the engine lists the Media tab's methods).
  await page.mouse.click(box.x + box.width - 20, box.y + box.height - 40, { button: 'right' });
  await expect(page.getByTestId('event-display-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event-display-menu')).toHaveCount(0);
  // Past every marker's label and every cycle marker's range in the marker row.
  const ends = await Promise.all((await shapes()).map(async (s) => Math.max(s.label.x + s.label.width, s.length ? await xOf(BigInt(s.position) + BigInt(s.length)) : 0)));
  const end = Math.max(0, ...ends);
  const x = Math.min(box.width - 30, end + 120);
  await page.mouse.click(box.x + x, box.y + ROW_Y, { button: 'right' });
  // Two frames later (React has rendered whatever the right-click opened) nothing is open.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const id of menus) expect(await page.getByTestId(id).count(), id).toBe(0);
  await page.mouse.click(box.x + x, box.y + RULER_Y, { button: 'right' });
  await expect(page.getByTestId('ruler-menu')).toBeVisible();
  await expect(page.getByTestId('event-display-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

// UI redesign 11.1, "Styles" (the report's section 3): the tool icons are
// --tx-2 (the active one --tx-1), a hovered tool --tx-1 on --bg-3, the snap
// type's and the grid value's <em> --tx-2, the marker head's "Markers" and its
// buttons' words --tx-2, as the review's mockup draws them.
test('(j) the toolbar\'s and the marker head\'s colours are the mockup\'s', async () => {
  const rgb = (token: keyof typeof TOKENS) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(TOKENS[token] as string)![1]!;
    return `rgb(${[0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
  };
  const colour = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).color);
  await page.mouse.move(5, 5);
  await expect.poll(() => colour('[data-testid=tool-glue]')).toBe(rgb('tx-2'));
  await expect.poll(() => colour('[data-testid=tool-select]')).toBe(rgb('tx-1'));
  await expect.poll(() => colour('[data-testid=snap-type] em')).toBe(rgb('tx-2'));
  await expect.poll(() => colour('[data-testid=grid-type] em')).toBe(rgb('tx-2'));
  await expect.poll(() => colour('[data-part=marker-head] .mk-word')).toBe(rgb('tx-2'));
  await expect.poll(() => colour('[data-testid=marker-add] > span')).toBe(rgb('tx-2'));
  await page.getByTestId('tool-glue').hover();
  await expect.poll(() => colour('[data-testid=tool-glue]')).toBe(rgb('tx-1'));
  await expect.poll(() => page.getByTestId('tool-glue').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rgb('bg-3'));
  await page.mouse.move(5, 5);
});

// A marker's own menu (MarkerMenu) is not where the Go to list was: Timeline
// renders it beside .arr-body, a child of section.timeline (display:
// contents) in the project zone, and no ancestor of it is a stacking context,
// so its z-index (the shared .menu's 30) counts at the page's level, above
// the track list's divider and the zones' (z-index 2), as the ruler's menu's
// does. Opened at a marker by the event display's right edge it lies over the
// right zone and its divider; the element on top along every heading and
// item is the menu's own.
test('(l) a marker\'s menu over the right zone\'s divider: nothing is painted over its rows', async () => {
  const zone = page.getByTestId('zone-right');
  if ((await zone.getAttribute('data-visible')) !== 'true') await page.getByTestId('plans-button').click();
  await expect(zone).toHaveAttribute('data-visible', 'true');
  const divider = page.getByTestId('separator-right');
  await expect(divider).toBeVisible();
  // A marker 24 px left of the event display's right edge.
  const box = await canvas();
  const v = await view();
  const frame = Math.round(Number(v.scrollFrames) + (box.width - 24) * v.framesPerPixel);
  await engine!.call('command.execute', { commands: [{ op: 'marker.add', markerId: 'mk_edge', position: String(frame), name: 'E' }] });
  await expect.poll(async () => (await shapes()).some((s) => s.id === 'mk_edge')).toBe(true);
  const edge = (await shapes()).find((s) => s.id === 'mk_edge')!;
  const point = await at(edge.label.x + 4, ROW_Y);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = page.getByTestId('marker-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  // The menu crosses the divider's line.
  const line = (await divider.boundingBox())!;
  const placed = (await menu.boundingBox())!;
  expect(placed.x).toBeLessThan(line.x);
  expect(placed.x + placed.width).toBeGreaterThan(line.x + line.width);
  const stacking = await menu.evaluate((el) => {
    const covered: string[] = [];
    for (const row of el.querySelectorAll<HTMLElement>('.mh, .mi')) {
      const r = row.getBoundingClientRect();
      for (let x = Math.ceil(r.left); x < Math.floor(r.right); x += 1) {
        const top = document.elementFromPoint(x, r.top + r.height / 2);
        if (top && el.contains(top)) continue;
        covered.push(`"${(row.textContent ?? '').trim()}" at x ${x} by ${top ? `${top.tagName.toLowerCase()}.${top.className}` : 'nothing'}`);
        break;
      }
    }
    // The ancestors that are stacking contexts (a z-index on a positioned box or a grid or flex item, a transform, a filter, isolation, containment, opacity).
    const contexts: string[] = [];
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const s = getComputedStyle(up);
      const parent = up.parentElement ? getComputedStyle(up.parentElement).display : '';
      const item = /flex|grid/.test(parent);
      if ((s.zIndex !== 'auto' && (s.position !== 'static' || item)) || s.transform !== 'none' || s.filter !== 'none' || s.isolation === 'isolate' || /paint|layout|strict|content/.test(s.contain) || s.opacity !== '1' || s.willChange !== 'auto' || s.containerType !== 'normal') {
        contexts.push(`${up.tagName.toLowerCase()}.${up.className}`);
      }
    }
    return { covered, contexts, inHeaders: el.closest('.headers') !== null };
  });
  expect(stacking.covered).toEqual([]);
  expect(stacking.inHeaders).toBe(false);
  expect(stacking.contexts).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

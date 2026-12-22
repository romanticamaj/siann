// The transport's record options in the bar and its typed values end to end
// (m5c-ui-transport; UI redesign 11.1, 2A and 2B, the transport's decisions of
// 2026-12-22; 3.1): against the real siann-engine on the fake device.
//
// - A click on count-in, pre-roll, punch in or punch out sends one transport
//   method and the toggle lights from the engine's answer; a caret opens the
//   bars popover (1 to 8); I and O still toggle the punch.
// - The line under the top bar appears with the first option on, follows the
//   state and goes with the last; Record's tooltip says the idle sentence.
// - At 1360 px the toggles collapse into one button naming how many are on,
//   which opens the panel with all four; Record's right-click and the menu
//   key still open it.
// - A click on the position, the tempo or a locator opens a field: Enter
//   sends (a locate, one revision for the tempo and for a locator, undoable),
//   Escape keeps the value, a bad value is marked and sends nothing. The Sig
//   cell has no field.
// - Shift+P, Shift+T, the period key, C, I, O and Num * still work.
//
// Requests the renderer sent are read from window.__siannClient.sent(); the
// engine's state from a second protocol client. Waits are condition polls.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT } from './support/launch';
import { launchApp, seedBundle } from './support/seed';

const RATE = 48000;
const BAR = 2 * RATE;

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-transport-options-'));
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(options: { input?: boolean } = {}): Promise<void> {
  const sessionDir = seedBundle(
    scratch,
    [
      { id: 'trk_a', name: 'Alpha', input: { port: 0, channels: 1 } },
      { id: 'trk_b', name: 'Beta' },
    ],
    [{ id: 'clp_a', trackId: 'trk_a', at: 0 }],
  );
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], ...(options.input ? { audio: FAKE_INPUT } : {}) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('undo')).toBeVisible();
  await expect(page.getByTestId('clip-count')).toHaveText('1');
  // A running device (engine.status reported one): the transport methods are sent.
  await expect(page.getByTestId('latency')).toBeVisible();
  await expect(page.getByTestId('transport-play')).toBeEnabled();
  await expect(page.getByTestId('record-toggle-count-in')).toBeEnabled();
  engine = await engineClient(page);
  if (options.input) {
    await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  }
}

// Arms trk_a, so Record is not blocked and its tooltip says what it will do.
async function arm(): Promise<void> {
  await page.getByTestId('track-record-trk_a').click();
  await expect(page.getByTestId('track-record-trk_a')).toHaveAttribute('aria-pressed', 'true');
}

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
}

async function sent(): Promise<Array<{ method: string; params: Record<string, unknown> }>> {
  return page.evaluate(() => {
    const client = (window as unknown as { __siannClient?: { sent(): Array<{ method: string; params: Record<string, unknown> }> } }).__siannClient;
    if (!client) throw new Error('window.__siannClient is missing (SIANN_SHELL_TEST=1)');
    return client.sent().map((r) => ({ method: r.method, params: r.params }));
  });
}

async function sentOf(method: string): Promise<Array<Record<string, unknown>>> {
  return (await sent()).filter((r) => r.method === method).map((r) => r.params);
}

async function executes(op: string): Promise<number> {
  return (await sentOf('command.execute')).filter((p) => (p.commands as Array<{ op: string }>).some((c) => c.op === op)).length;
}

async function revisions(): Promise<number> {
  return (await engine!.call('session.inspect')).revisions as number;
}

async function status(): Promise<Record<string, unknown>> {
  return engine!.call('engine.status');
}

async function focusProject(): Promise<void> {
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(canvas.x + 20, canvas.y + canvas.height - 10);
  await expect(page.getByTestId('zone-project')).toHaveAttribute('data-focused', 'true');
}

const toggle = (which: 'count-in' | 'preroll' | 'punch-in' | 'punch-out') => page.getByTestId(`record-toggle-${which}`);
const line = () => page.getByTestId('record-line');
const primary = () => page.getByTestId('position-primary');

// A popup of the top bar is drawn over what lies under it and holds its text
// (transport-a-state2; the top bar is a stacking context that keeps its text on
// one line): it is a child of <body>; the element at each of its corners and
// at the centre of each of its parts is inside it; no part reaches past its
// box or runs past its own.
async function expectOnTop(popup: Locator): Promise<void> {
  const found = await popup.evaluate((el) => {
    const out: string[] = [];
    if (el.parentElement !== document.body) out.push(`inside ${el.parentElement?.getAttribute('class') ?? el.parentElement?.tagName}, not <body>`);
    const box = el.getBoundingClientRect();
    // Inside the rounded corners (a point past the curve hits what is under it).
    const inset = parseFloat(getComputedStyle(el).borderTopLeftRadius) / 2 + 2;
    const points: Array<[number, number, string]> = [
      [box.left + inset, box.top + inset, 'top left'],
      [box.right - inset, box.top + inset, 'top right'],
      [box.left + inset, box.bottom - inset, 'bottom left'],
      [box.right - inset, box.bottom - inset, 'bottom right'],
    ];
    for (const part of el.querySelectorAll('*')) {
      const r = part.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = part.getAttribute('class') ?? part.getAttribute('data-testid') ?? part.tagName;
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${name} past the popup (${r.left.toFixed(1)}..${r.right.toFixed(1)} in ${box.left.toFixed(1)}..${box.right.toFixed(1)})`);
      if (part.tagName !== 'INPUT' && part instanceof HTMLElement && part.scrollWidth > part.clientWidth + 1) out.push(`${name} runs past its box (${part.scrollWidth} > ${part.clientWidth})`);
      points.push([(r.left + r.right) / 2, (r.top + r.bottom) / 2, name]);
    }
    for (const [x, y, name] of points) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !el.contains(hit)) out.push(`${name}: ${hit?.getAttribute('class') ?? hit?.tagName ?? 'nothing'} drawn over it`);
    }
    return out;
  });
  expect(found).toEqual([]);
}

async function locatorsEntity(): Promise<{ left: string; right: string } | null> {
  const fetched = (await engine!.call('session.fetch', { refs: ['locators:locators'] })) as { entities: Array<{ entity?: { left: string; right: string } }> };
  const entity = fetched.entities[0]?.entity;
  return entity ? { left: entity.left, right: entity.right } : null;
}

async function setLocators(left: number, right: number): Promise<void> {
  await engine!.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(left), right: String(right) }] });
  await expect(page.getByTestId('locator-left')).not.toHaveText('–.–');
}

test('the toggles send one transport method each and light from the engine; the carets open the bar counts; I and O still toggle the punch', async () => {
  await launch();
  // Count-in: one transport.set_count_in, lit while on.
  await toggle('count-in').click();
  await expect.poll(() => sentOf('transport.set_count_in')).toEqual([{ enabled: true }]);
  await expect(toggle('count-in')).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle('count-in')).toHaveClass(/\blit\b/);
  expect(((await status()).countIn as { enabled: boolean }).enabled).toBe(true);
  // Its caret opens the popover with the bar count, 1 to 8.
  await toggle('count-in').locator('.caret').click();
  const pop = page.getByTestId('record-bars-pop');
  await expect(pop).toBeVisible();
  await expect(pop).toHaveClass(/\bpop\b/);
  await expectOnTop(pop);
  // bars() of transport-a-state2: the switch and its name at the left of
  // .frow, the 54 px field (26 px high, mono) and "bars" at the right, 6 px
  // between them, a gap before the field, and the hint 8 px under the row.
  const row = await pop.evaluate((el) => {
    const r = (s: string) => el.querySelector(s)!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(el).paddingRight) + parseFloat(getComputedStyle(el).borderRightWidth);
    const field = el.querySelector('.frow .input')!;
    const style = getComputedStyle(field);
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-num').trim().split(',')[0]!;
    return {
      gap: r('.frow .input').left - r('.frow > label').right,
      unitGap: r('.frow .hint').left - r('.frow .input').right,
      rightSlack: box.right - pad - r('.frow .hint').right,
      width: r('.frow .input').width,
      height: r('.frow .input').height,
      mono: style.fontFamily.split(',')[0]!.trim() === mono,
      hintGap: r('.record-bars-pop > .hint').top - r('.frow').bottom,
      hintColor: getComputedStyle(el.querySelector('.record-bars-pop > .hint')!).color === getComputedStyle(el.querySelector('.frow .hint')!).color,
    };
  });
  // 8 px, less the sub-pixel rounding of a 150 % scale (Linux CI measures 7.99997).
  expect(row.gap, 'a gap between the name and the field').toBeGreaterThanOrEqual(7.5);
  expect(row.rightSlack, '"bars" at the right edge').toBeLessThanOrEqual(1);
  expect(row.unitGap, '6 px between the field and "bars"').toBeCloseTo(6, 0);
  expect(row.width, 'the 54 px field').toBeCloseTo(54, 0);
  expect(row.height, 'the 26 px field').toBeCloseTo(26, 0);
  expect(row.mono, 'the field is .mono').toBe(true);
  expect(row.hintGap, 'the hint 8 px under the row').toBeCloseTo(8, 0);
  expect(row.hintColor, 'both hints in the hint colour').toBe(true);
  const bars = pop.getByTestId('record-bars-input');
  await expect(bars).toHaveAttribute('min', '1');
  await expect(bars).toHaveAttribute('max', '8');
  await bars.fill('3');
  await bars.press('Enter');
  await expect.poll(async () => (await sentOf('transport.set_count_in')).at(-1)).toEqual({ enabled: true, bars: 3 });
  await expect(toggle('count-in')).toHaveText('Count 3');
  await expect(toggle('count-in')).toHaveAttribute('title', 'Count-in: 3 bars');
  // Beyond 8 is clamped to 8.
  await bars.fill('12');
  await bars.press('Enter');
  await expect.poll(async () => (await sentOf('transport.set_count_in')).at(-1)).toEqual({ enabled: true, bars: 8 });
  await expect(toggle('count-in')).toHaveText('Count 8');
  // The popover's switch turns it off.
  await pop.getByTestId('record-bars-enabled').click();
  await expect(toggle('count-in')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);

  // Pre-roll, the same.
  await toggle('preroll').click();
  await expect.poll(() => sentOf('transport.set_preroll')).toEqual([{ enabled: true }]);
  await expect(toggle('preroll')).toHaveAttribute('aria-pressed', 'true');
  await toggle('preroll').locator('.caret').click();
  await expect(pop).toBeVisible();
  await pop.getByTestId('record-bars-input').fill('2');
  await pop.getByTestId('record-bars-input').press('Enter');
  await expect(toggle('preroll')).toHaveText('Pre 2');
  await page.keyboard.press('Escape');

  // Punch in and out: .reclit while on, one transport.set_punch per click.
  await toggle('punch-in').click();
  await expect.poll(() => sentOf('transport.set_punch')).toEqual([{ in: true, out: false }]);
  await expect(toggle('punch-in')).toHaveClass(/\breclit\b/);
  await expect(toggle('punch-in')).toHaveAttribute('title', /\(I\)$/);
  await toggle('punch-out').click();
  await expect(toggle('punch-out')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await status()).punch).toEqual({ in: true, out: true });
  // I and O toggle them from the keyboard, and the toggles follow.
  await focusProject();
  await page.keyboard.press('KeyI');
  await expect(toggle('punch-in')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('KeyO');
  await expect(toggle('punch-out')).toHaveAttribute('aria-pressed', 'false');
  // Another connection's change shows too (transport.changed).
  await engine!.call('transport.set_count_in', { enabled: true, bars: 2 });
  await expect(toggle('count-in')).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle('count-in')).toHaveText('Count 2');
});

test('the line under the top bar says what Record will do, only while an option is on', async () => {
  await launch({ input: true });
  await arm();
  await setLocators(8 * BAR, 12 * BAR);
  // None on: no row, and Record's tooltip says it starts at once.
  await expect(line()).toHaveCount(0);
  await expect(page.locator('.shell-banner')).toBeHidden();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('title', new RegExp(en['record.line.idle'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const zoneTop = (await page.getByTestId('zone-project').boundingBox())!.y;
  await engine!.call('transport.set_count_in', { enabled: true, bars: 2 });
  await expect(line()).toHaveText('Record: count-in 2 bars');
  await expect(line()).toHaveAttribute('role', 'status');
  // Directly under the top bar, in the banner row's place.
  const bar = (await page.getByTestId('top-bar').boundingBox())!;
  const row = (await line().boundingBox())!;
  expect(Math.abs(row.y - (bar.y + bar.height))).toBeLessThanOrEqual(2);
  await engine!.call('transport.set_punch', { in: true, out: false });
  await expect(line()).toHaveText('Record: count-in 2 bars, punch in (starts at 9.1.1.0)');
  await expect(page.getByTestId('transport-record')).toHaveAttribute('title', /count-in 2 bars, punch in \(starts at 9\.1\.1\.0\)/);
  await engine!.call('transport.set_preroll', { enabled: true, bars: 1 });
  await engine!.call('transport.set_punch', { in: true, out: true });
  await expect(line()).toHaveText('Record: count-in 2 bars, pre-roll 1 bar, punch in (starts at 9.1.1.0), punch out (stops at 13.1.1.0)');
  // The locators move: the line follows.
  await setLocators(4 * BAR, 6 * BAR);
  await expect(line()).toContainText('starts at 5.1.1.0');
  // All off: the row goes and the zones are back where they were.
  await engine!.call('transport.set_punch', { in: false, out: false });
  await engine!.call('transport.set_preroll', { enabled: false });
  await engine!.call('transport.set_count_in', { enabled: false });
  await expect(line()).toHaveCount(0);
  await expect.poll(async () => (await page.getByTestId('zone-project').boundingBox())!.y).toBe(zoneTop);
});

test('at 1360 px the options collapse into one button naming how many are on, which opens the panel; Record\'s context menu still opens it', async () => {
  await launch({ input: true });
  await engine!.call('transport.set_punch', { in: true, out: false });
  await engine!.call('transport.set_count_in', { enabled: true, bars: 2 });
  await resize({ width: 1361, height: 900 });
  await expect(toggle('count-in')).toBeVisible();
  await expect(page.getByTestId('record-options-button')).toBeHidden();
  await resize({ width: 1360, height: 900 });
  await expect(toggle('count-in')).toBeHidden();
  await expect(toggle('punch-in')).toBeHidden();
  const button = page.getByTestId('record-options-button');
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(button.locator('.rec-count')).toHaveText('2');
  await button.click();
  const panel = page.getByTestId('record-options');
  await expect(panel).toBeVisible();
  await expectOnTop(panel);
  for (const id of ['record-option-punch-in', 'record-option-punch-out', 'record-option-preroll', 'record-option-count-in']) await expect(panel.getByTestId(id)).toBeVisible();
  await expect(panel.getByTestId('record-option-punch-in')).toBeChecked();
  await panel.getByTestId('record-option-preroll').click();
  await expect(button.locator('.rec-count')).toHaveText('3');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // Record's right-click and the menu key, as before.
  await page.getByTestId('transport-record').click({ button: 'right', force: true });
  await expect(panel).toBeVisible();
  await expectOnTop(panel);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.getByTestId('transport-record').focus();
  await page.keyboard.press('ContextMenu');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  // Num * still records (a track armed, the fake device's input).
  await arm();
  await focusProject();
  await page.keyboard.press('NumpadMultiply');
  await expect.poll(() => sentOf('transport.record')).toEqual([{ enabled: true }]);
  await page.keyboard.press('NumpadMultiply');
  await expect.poll(async () => (await sentOf('transport.record')).length).toBe(2);
});

test('a click on the position types it: Enter locates, Escape keeps the value, a bad value is refused', async () => {
  await launch();
  const cell = page.locator('[data-part=display-position]');
  await expect(cell).toHaveJSProperty('tagName', 'BUTTON');
  await cell.click();
  const field = page.getByTestId('position-field');
  await expect(field).toBeFocused();
  await field.fill('3');
  await field.press('Enter');
  await expect(field).toHaveCount(0);
  await expect.poll(() => sentOf('transport.locate')).toEqual([{ frames: String(2 * BAR) }]);
  await expect(primary()).toHaveText('3.1.000');
  // The focus is back on the cell.
  await expect(page.locator('[data-part=display-position]')).toBeFocused();
  // Escape keeps the value and sends nothing.
  await page.locator('[data-part=display-position]').click();
  await field.fill('7');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(primary()).toHaveText('3.1.000');
  // A bad value marks the field and keeps the old value.
  await page.locator('[data-part=display-position]').click();
  await field.fill('abc');
  await field.press('Enter');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await field.press('Escape');
  expect(await sentOf('transport.locate')).toEqual([{ frames: String(2 * BAR) }]);
  await expect(primary()).toHaveText('3.1.000');
  // Shift+P and the period key still work (from the project zone; its click
  // moves the cursor, so it goes back to bar 3 first).
  await focusProject();
  await engine!.call('transport.locate', { frames: String(2 * BAR) });
  await expect(primary()).toHaveText('3.1.000');
  await page.keyboard.press('Shift+KeyP');
  await expect(field).toBeFocused();
  await field.press('Escape');
  await page.keyboard.press('Period');
  await expect(primary()).toHaveText('00:00:04.000');
  await page.keyboard.press('Period');
  await expect(primary()).toHaveText('3.1.000');
});

test('a click on the tempo or a locator types it: one revision each, undo restores it; a bad or inverted value sends nothing; the Sig cell has no field', async () => {
  await launch();
  await setLocators(8 * BAR, 12 * BAR);
  // The tempo: one revision, undoable.
  const tempo = page.getByTestId('transport-tempo');
  await expect(tempo).toHaveText('120.00');
  const before = await revisions();
  await page.locator('[data-part=display-tempo]').click();
  const tempoField = page.getByTestId('tempo-field');
  await expect(tempoField).toBeFocused();
  await expect(tempoField).toHaveValue('120.00');
  await tempoField.fill('fast');
  await tempoField.press('Enter');
  await expect(tempoField).toHaveAttribute('aria-invalid', 'true');
  expect(await executes('session.set_tempo')).toBe(0);
  await tempoField.fill('98.5');
  await tempoField.press('Enter');
  await expect(tempoField).toHaveCount(0);
  await expect(tempo).toHaveText('98.50');
  await expect.poll(revisions).toBe(before + 1);
  expect(await executes('session.set_tempo')).toBe(1);
  await focusProject();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(tempo).toHaveText('120.00');
  // Escape keeps it.
  await page.locator('[data-part=display-tempo]').click();
  await tempoField.fill('140');
  await tempoField.press('Escape');
  await expect(tempoField).toHaveCount(0);
  await expect(tempo).toHaveText('120.00');

  // The left locator: one revision.
  const left = page.getByTestId('locator-left');
  const right = page.getByTestId('locator-right');
  // The cells read bar.beat; the fields and the tooltips the whole position.
  await expect(left).toHaveText('9.1');
  await expect(right).toHaveText('13.1');
  await expect(left).toHaveAttribute('title', /\n9\.1\.1\.0$/);
  const sets = await executes('session.set_locators');
  const atLocators = await revisions();
  await left.click();
  const leftField = page.getByTestId('locator-field-left');
  await expect(leftField).toBeFocused();
  await expect(leftField).toHaveValue('9.1.1.0');
  // Enter on the text it opened with sends nothing.
  await leftField.press('Enter');
  await expect(leftField).toHaveCount(0);
  await expect(left).toBeFocused();
  expect(await executes('session.set_locators')).toBe(sets);
  await left.click();
  await leftField.fill('5.1');
  await leftField.press('Enter');
  await expect(leftField).toHaveCount(0);
  await expect(left).toHaveText('5.1');
  await expect.poll(revisions).toBe(atLocators + 1);
  expect(await executes('session.set_locators')).toBe(sets + 1);
  // An inverted pair and garbage send nothing and keep the field, marked.
  await right.click();
  const rightField = page.getByTestId('locator-field-right');
  await rightField.fill('3.1');
  await rightField.press('Enter');
  await expect(rightField).toHaveAttribute('aria-invalid', 'true');
  await rightField.fill('x.y');
  await rightField.press('Enter');
  await expect(rightField).toHaveAttribute('aria-invalid', 'true');
  await rightField.press('Escape');
  await expect(right).toHaveText('13.1');
  expect(await executes('session.set_locators')).toBe(sets + 1);
  // The right one at 17.1.3.240: its tooltip and its field show what was typed.
  await right.click();
  await rightField.fill('17.1.3.240');
  await rightField.press('Enter');
  await expect(right).toHaveText('17.1');
  await expect(right).toHaveAttribute('title', /\n17\.1\.3\.240$/);
  await right.click();
  await expect(rightField).toHaveValue('17.1.3.240');
  await rightField.press('Escape');
  await expect.poll(revisions).toBe(atLocators + 2);
  // Undo takes it back.
  await focusProject();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect(right).toHaveText('13.1');
  // A locator off the tick grid (another client's, 7 frames past bar 5):
  // opening its field and pressing Enter moves nothing.
  await setLocators(4 * BAR + 7, 12 * BAR);
  await expect(left).toHaveAttribute('title', /\n5\.1\.1\.1$/);
  const atOff = await revisions();
  const setsOff = await executes('session.set_locators');
  await left.click();
  await expect(leftField).toHaveValue('5.1.1.1');
  await leftField.press('Enter');
  await expect(leftField).toHaveCount(0);
  expect(await executes('session.set_locators')).toBe(setsOff);
  expect(await revisions()).toBe(atOff);

  // The Sig cell: shown, no field on a click.
  const sig = page.getByTestId('display-signature');
  await expect(sig).toHaveClass(/\bstatic\b/);
  await sig.click();
  await expect(page.locator('.lcd input')).toHaveCount(0);
  // Shift+T, C and the metronome still work.
  await focusProject();
  await page.keyboard.press('Shift+KeyT');
  await expect(tempoField).toBeFocused();
  await tempoField.press('Escape');
  const click = page.getByTestId('transport-metronome');
  const was = await click.getAttribute('aria-pressed');
  await page.keyboard.press('KeyC');
  await expect(click).not.toHaveAttribute('aria-pressed', was ?? '');
});

test('without locators the cell is drawn and typed: the right one gives the range from 0, the left one alone is refused with the reason (UI redesign 3.2, 11.1)', async () => {
  await launch();
  // A new session has no locators; transport-a draws the cell all the same.
  expect(await locatorsEntity()).toBeNull();
  const cell = page.getByTestId('display-locators');
  await expect(cell).toBeVisible();
  await expect(page.locator('.display-locators-empty')).toHaveCount(0);
  const left = page.getByTestId('locator-left');
  const right = page.getByTestId('locator-right');
  await expect(left).toHaveText('–.–');
  await expect(right).toHaveText('–.–');
  await expect(left).toHaveAttribute('aria-label', `${en['transport.leftLocator']} ${en['transport.locatorUnset']}`);
  // The cell keeps the width the empty box had, so nothing beside it moves.
  const width = (await cell.boundingBox())!.width;
  const token = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.width = 'var(--display-locators-empty-w)';
    document.body.append(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return w;
  });
  expect(token).toBeGreaterThan(0);
  expect(width).toBeGreaterThanOrEqual(token - 0.5);
  const sets = await executes('session.set_locators');
  const before = await revisions();
  // The left one alone: there is no right end to pair it with. Marked with the
  // reason, nothing sent.
  await left.click();
  const leftField = page.getByTestId('locator-field-left');
  await expect(leftField).toBeFocused();
  await expect(leftField).toHaveValue('');
  // Enter on the empty field sends nothing and closes it.
  await leftField.press('Enter');
  await expect(leftField).toHaveCount(0);
  await left.click();
  await leftField.fill('5');
  await leftField.press('Enter');
  await expect(leftField).toHaveAttribute('aria-invalid', 'true');
  await expect(leftField).toHaveAttribute('title', en['transport.locatorNoRight']);
  await leftField.press('Escape');
  expect(await executes('session.set_locators')).toBe(sets);
  // The right one: the range from 0 to it, one revision.
  await right.click();
  const rightField = page.getByTestId('locator-field-right');
  await expect(rightField).toHaveValue('');
  await rightField.fill('5');
  await rightField.press('Enter');
  await expect(rightField).toHaveCount(0);
  await expect(left).toHaveText('1.1');
  await expect(right).toHaveText('5.1');
  await expect.poll(revisions).toBe(before + 1);
  expect(await executes('session.set_locators')).toBe(sets + 1);
  await expect.poll(locatorsEntity).toEqual({ left: '0', right: String(4 * BAR) });
});

test('the metronome\'s caret opens its level, as its right-click and the menu key do, without switching it', async () => {
  await launch();
  const metro = page.getByTestId('transport-metronome');
  await expect(metro).toHaveAttribute('aria-pressed', 'false');
  const level = page.getByTestId('click-level');
  await metro.locator('.caret').click();
  await expect(level).toBeVisible();
  await expectOnTop(level);
  // Under the button, as the bar counts' popover.
  const button = (await metro.boundingBox())!;
  const at = (await level.boundingBox())!;
  expect(Math.abs(at.y - (button.y + button.height))).toBeLessThanOrEqual(1);
  await expect(metro).toHaveAttribute('aria-pressed', 'false');
  expect(await sentOf('transport.set_click')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(level).toHaveCount(0);
  await metro.focus();
  await page.keyboard.press('ContextMenu');
  await expect(level).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(level).toHaveCount(0);
  // A click on the button itself still switches it.
  await metro.click({ position: { x: 4, y: 4 } });
  await expect.poll(() => sentOf('transport.set_click')).toEqual([{ enabled: true }]);
  await expect(metro).toHaveAttribute('aria-pressed', 'true');
});

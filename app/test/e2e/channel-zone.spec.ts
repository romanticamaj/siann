// The Channel zone and the e buttons, end to end (m5b-ui-editor-channel; UI
// redesign 2.1, 2.3, 2.4, 3.4, 10.11). The app runs the real siann-engine on
// the fake device under SIANN_SHELL_TEST=1, on a bundle seeded with
// siann-cli; waits are Playwright condition waits.
//
// - Off by default; the first zone button and Ctrl+Alt+C show and hide it;
//   it holds channel-a's .cz of the selected track (m5c-ui-channel-inspector),
//   left of the Inspector, 148 px.
// - Its divider drags within 148-240 px and collapses below; the keys step 8
//   and 32 px, Home and End go to the ends, Enter to the default; the state
//   and the size survive a reload (siann.layout.v1).
// - Its fader is the MixConsole's: a gesture there is one revision and the
//   MixConsole strip follows; its meter canvas draws while playing; with no
//   track selected the zone is empty; the MixConsole's strips keep their
//   count of data-part-item="strip".
// - channel-a: the parts in order; the fader at most 240 px at 1440x900 and
//   at least 140 px at 960x600; many inserts scroll the sections, the fixed
//   rows stay; "+ Send" and "+ Insert" open their menu and picker.
// - Tab and F6 order: channel, left, project, lower, right; its focus frame;
//   the left zone hides while the Channel zone stays; at 1080 px it starts
//   collapsed with the left zone; a shrinking window hides it after the left.
// - e on strip 2 selects track 2, shows the zone on it and is lit; again
//   hides it; the Inspector's e likewise; the master's e is not lit by a
//   track (master-channel.spec.ts shows the zone on the master).
// - Ctrl+Alt+Right / Left step the focused zone's tabs: MixConsole and Editor
//   in the lower zone, the right zone's tabs, nothing in the left zone.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { launchApp, seedBundle } from './support/seed';

const MOD = 'ControlOrMeta';
const TRACKS = [
  { id: 'trk_kick', name: 'Kick' },
  { id: 'trk_bass', name: 'Bass', gain: -4000 },
];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-channel-'));
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  scratch = '';
});

async function launch(sessionDir: string, userData = path.join(scratch, 'user-data')): Promise<void> {
  app = await launchApp({ sessionDir, userData, languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('mixer-strip-trk_bass')).toBeVisible();
}

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
}

const channel = () => page.getByTestId('zone-channel');

async function width(testId: string): Promise<number> {
  const el = page.getByTestId(testId);
  if ((await el.getAttribute('data-visible')) !== 'true') return 0;
  return Math.round((await el.boundingBox())?.width ?? 0);
}

async function settled(testId: string): Promise<number> {
  let last = -1;
  await expect.poll(async () => {
    const now = await width(testId);
    const same = now === last;
    last = now;
    return same;
  }).toBe(true);
  return last;
}

async function dragSeparator(dx: number): Promise<void> {
  await settled('zone-channel');
  const box = (await page.getByTestId('separator-channel').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
}

async function revision(): Promise<number> {
  return Number(/^r(\d+)$/.exec((await page.getByTestId('revision').textContent()) ?? '')![1]);
}

async function focused(): Promise<string | null> {
  return page.evaluate(() => document.querySelector('[data-zone][data-focused="true"]')?.getAttribute('data-zone') ?? null);
}

test('off by default; the first zone button and Ctrl+Alt+C show and hide the selected track\'s channel, 148 px, left of the Inspector', async () => {
  await launch(seedBundle(scratch, TRACKS));
  await expect(channel()).toBeHidden();
  const button = page.getByTestId('zone-button-channel');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  // The first of the four zone buttons.
  await expect(page.locator('[data-part="zone-buttons"] > *').first()).toHaveAttribute('data-part', 'zone-button-channel');
  await button.click();
  await expect(channel()).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toHaveClass('iconbtn on');
  expect(await settled('zone-channel')).toBe(148);
  // No track selected: the frame with nothing in it, no text.
  await expect(channel().locator('.cz')).toHaveCount(0);
  expect((await channel().innerText()).trim()).toBe('');
  // A header clicked selects the track; its strip shows in the zone.
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toBeVisible();
  await expect(channel().locator('.cz')).toHaveCount(1);
  await expect(channel().locator('.strip')).toHaveCount(0);
  // At the window's left edge, left of the Inspector.
  const zone = (await channel().boundingBox())!;
  const left = (await page.getByTestId('zone-left').boundingBox())!;
  expect(Math.round(zone.x)).toBe(0);
  expect(Math.round(zone.x + zone.width)).toBe(Math.round(left.x));
  // The strip fills the zone's width.
  const strip = (await page.getByTestId('channel-mixer-strip-trk_bass').boundingBox())!;
  expect(strip.width).toBeGreaterThan(zone.width - 8);
  // The MixConsole's strip numbering does not shift: only its two strips and the master carry data-part-item.
  expect(await page.locator('[data-part-item="strip"]').count()).toBe(3);
  expect(await channel().locator('[data-part-item]').count()).toBe(0);
  // Ctrl+Alt+C hides and shows it.
  await page.keyboard.press(`${MOD}+Alt+KeyC`);
  await expect(channel()).toBeHidden();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press(`${MOD}+Alt+KeyC`);
  await expect(channel()).toBeVisible();
  // The left zone hides while the Channel zone stays, and comes back beside it.
  await page.getByTestId('zone-button-left').click();
  await expect(page.getByTestId('zone-left')).toBeHidden();
  await expect(channel()).toBeVisible();
  expect(await settled('zone-channel')).toBe(148);
  await page.getByTestId('zone-button-left').click();
  await expect(page.getByTestId('zone-left')).toBeVisible();
});

test('the divider drags within 148-240 and collapses below; the keys; the state and size survive a reload', async () => {
  const session = seedBundle(scratch, TRACKS);
  await launch(session);
  await page.getByTestId('zone-button-channel').click();
  const separator = page.getByTestId('separator-channel');
  await expect(separator).toHaveAttribute('aria-valuemin', '148');
  await expect(separator).toHaveAttribute('aria-valuemax', '240');
  await dragSeparator(200);
  await expect.poll(() => width('zone-channel')).toBe(240);
  await dragSeparator(-50);
  await expect.poll(() => width('zone-channel')).toBe(190);
  await expect(separator).toHaveAttribute('aria-valuenow', '190');
  // The keys: 8 px, Shift 32 px, Home and End, Enter the default.
  await separator.focus();
  await page.keyboard.press('ArrowRight');
  await expect(separator).toHaveAttribute('aria-valuenow', '198');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', '166');
  await page.keyboard.press('End');
  await expect(separator).toHaveAttribute('aria-valuenow', '240');
  await page.keyboard.press('Home');
  await expect(separator).toHaveAttribute('aria-valuenow', '148');
  await page.keyboard.press('Enter');
  await expect(separator).toHaveAttribute('aria-valuenow', '148');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(separator).toHaveAttribute('aria-valuenow', '164');
  // Kept in siann.layout.v1 and read back after a reload.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('siann.layout.v1') ?? '{}') as { sizes?: { channel?: number }; collapsed?: { channel?: boolean } });
  expect(stored.sizes?.channel).toBe(164);
  expect(stored.collapsed?.channel).toBe(false);
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(channel()).toBeVisible();
  await expect.poll(() => width('zone-channel')).toBe(164);
  // A drag below the minimum collapses it, and that is kept too.
  await dragSeparator(-60);
  await expect(channel()).toBeHidden();
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(channel()).toBeHidden();
  await expect(page.getByTestId('zone-button-channel')).toHaveAttribute('aria-pressed', 'false');
});

test('the strip is the MixConsole\'s: a fader gesture is one revision and the MixConsole follows; its meter draws while playing', async () => {
  await launch(seedBundle(scratch, TRACKS));
  engine = await engineClient(page, { events: false });
  await page.getByTestId('track-header-trk_kick').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  const fader = page.getByTestId('channel-fader-trk_kick');
  await expect(fader).toBeVisible();
  const before = await revision();
  const box = (await fader.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 10, { steps: 3 });
  await page.mouse.move(x, y + 20, { steps: 3 });
  await page.mouse.up();
  await expect.poll(revision).toBe(before + 1);
  const value = await page.getByTestId('channel-fader-value-trk_kick').innerText();
  expect(value).toMatch(/^-\d+\.\d dB$/);
  await expect(page.getByTestId('fader-value-trk_kick')).toHaveText(value);
  await expect(page.getByTestId('fader-trk_kick')).toHaveAttribute('aria-valuenow', (await fader.getAttribute('aria-valuenow'))!);
  // M in the zone is the track's mute: one revision, the MixConsole's M follows.
  await page.getByTestId('channel-mute-trk_kick').click();
  await expect.poll(revision).toBe(before + 2);
  await expect(page.getByTestId('mute-trk_kick')).toHaveAttribute('aria-pressed', 'true');
  // The meter canvas of the zone is drawn while the transport plays.
  const draws = () => page.evaluate(() => (window as unknown as { __siannChannelMeters?: { frames(): number } }).__siannChannelMeters?.frames() ?? -1);
  const idle = await draws();
  expect(idle).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Space');
  await expect.poll(draws, { timeout: 10_000 }).toBeGreaterThan(idle + 5);
  await page.keyboard.press('Space');
});

test('Tab and F6 order: channel, left, project, lower, right; the focus frame', async () => {
  await launch(seedBundle(scratch, TRACKS));
  await page.getByTestId('zone-button-channel').click();
  await expect(channel()).toBeVisible();
  await page.getByTestId('zone-project').focus();
  const order: Array<string | null> = [];
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('F6');
    order.push(await focused());
  }
  expect(order).toEqual(['lower', 'right', 'channel', 'left', 'project']);
  // Tab from the page or a zone cycles the zones in the same order.
  await page.keyboard.press('Shift+F6');
  await page.keyboard.press('Shift+F6');
  expect(await focused()).toBe('channel');
  await expect(channel()).toHaveAttribute('data-focused', 'true');
  const outline = await channel().evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).toBe('solid');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('left');
});

test('small windows: at 1080 px it starts collapsed with the left zone; a shrinking window hides it after the left zone', async () => {
  await launch(seedBundle(scratch, TRACKS));
  await page.getByTestId('zone-button-channel').click();
  await expect(channel()).toBeVisible();
  await resize({ width: 1080, height: 900 });
  await expect(channel()).toBeHidden();
  await expect(page.getByTestId('zone-left')).toBeHidden();
  // Shown here, it is remembered for this window only.
  await page.getByTestId('zone-button-channel').click();
  await expect(channel()).toBeVisible();
  await resize({ width: 1440, height: 900 });
  await expect(channel()).toBeVisible();
  // A narrower window: the left zone gives way first and the Channel zone keeps its size
  // (the order past the window's 960 px minimum is layout.test.ts's).
  await page.getByTestId('separator-channel').focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('separator-channel')).toHaveAttribute('aria-valuenow', '240');
  await page.getByTestId('separator-left').focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('separator-left')).toHaveAttribute('aria-valuenow', '420');
  await resize({ width: 1180, height: 900 });
  await expect(page.getByTestId('zone-left')).toBeVisible();
  await expect(channel()).toBeVisible();
  await expect.poll(() => width('zone-channel')).toBe(240);
  await expect.poll(() => width('zone-left')).toBeLessThan(420);
  // The stored sizes are untouched.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('siann.layout.v1') ?? '{}') as { sizes: { left: number; channel: number } });
  expect(stored.sizes).toMatchObject({ left: 420, channel: 240 });
});

test('e on a strip selects its track, shows the zone on it and is lit; again it hides it; the Inspector\'s e likewise; the master\'s e stays unlit', async () => {
  await launch(seedBundle(scratch, TRACKS));
  const e2 = page.getByTestId('edit-trk_bass');
  await expect(e2).toHaveAttribute('aria-pressed', 'false');
  await e2.click();
  await expect(channel()).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toBeVisible();
  await expect(page.getByTestId('inspector-track')).toHaveText('Bass');
  await expect(e2).toHaveClass('msr e on');
  await expect(e2).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('edit-trk_kick')).toHaveAttribute('aria-pressed', 'false');
  // The Inspector's e is lit for the selected track too.
  const inspectorE = page.locator('[data-part="inspector-edit"]');
  await expect(inspectorE).toHaveAttribute('aria-pressed', 'true');
  await e2.click();
  await expect(channel()).toBeHidden();
  await expect(e2).toHaveAttribute('aria-pressed', 'false');
  await expect(inspectorE).toHaveAttribute('aria-pressed', 'false');
  // e on the other strip moves the zone to its track.
  await e2.click();
  await page.getByTestId('edit-trk_kick').click();
  await expect(channel()).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-trk_kick')).toBeVisible();
  await expect(page.getByTestId('edit-trk_kick')).toHaveAttribute('aria-pressed', 'true');
  await expect(e2).toHaveAttribute('aria-pressed', 'false');
  // The Inspector's e hides and shows it for the selected track.
  await inspectorE.click();
  await expect(channel()).toBeHidden();
  await inspectorE.click();
  await expect(channel()).toBeVisible();
  await expect(inspectorE).toHaveClass('msr e on');
  // The master's e (m6c-ui-master-channel) is not lit while the zone shows a track.
  await expect(page.getByTestId('strip-master-edit')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('strip-master-edit')).toHaveClass('msr e');
});

test('Ctrl+Alt+Right and Left step the focused zone\'s tabs; nothing in the left zone', async () => {
  await launch(seedBundle(scratch, TRACKS));
  await page.getByTestId('zone-lower').focus();
  await expect(page.getByTestId('tab-lower-mixconsole')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`);
  await expect(page.getByTestId('tab-lower-editor')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`);
  await expect(page.getByTestId('tab-lower-mixconsole')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(`${MOD}+Alt+ArrowLeft`);
  await expect(page.getByTestId('tab-lower-editor')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(`${MOD}+Alt+ArrowLeft`);
  // The right zone: its tabs as the engine has them.
  await page.getByTestId('zone-right').focus();
  await expect(page.getByTestId('tab-right-plans')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`);
  await expect(page.locator('[data-part="right-tabs"] [role="tab"][aria-selected="true"]')).not.toHaveAttribute('data-testid', 'tab-right-plans');
  await page.keyboard.press(`${MOD}+Alt+ArrowLeft`);
  await expect(page.getByTestId('tab-right-plans')).toHaveAttribute('aria-selected', 'true');
  // The left zone has one tab: nothing changes.
  await page.getByTestId('zone-left').focus();
  const tabs = await page.evaluate(() => localStorage.getItem('siann.layout.v1'));
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`);
  expect(await page.evaluate(() => localStorage.getItem('siann.layout.v1'))).toBe(tabs);
  await expect(page.getByTestId('tab-lower-mixconsole')).toHaveAttribute('aria-selected', 'true');
});

// ---- m5c-ui-channel-inspector (UI redesign 11.1 "The Channel zone and the
// Inspector" (a)-(c); the mix-ai mockup's channel-a).

const PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;

async function addSends(trackId: string, count: number): Promise<void> {
  const commands: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= count; i += 1) {
    commands.push({ op: 'bus.add', busId: `bus_${i}`, name: `Bus ${i}` });
    commands.push({ op: 'send.add', sendId: `snd_${i}`, trackId, busId: `bus_${i}`, levelMilliDb: -12000, pre: i === 1 });
  }
  await engine!.call('command.execute', { commands });
}

const box = async (testId: string) => (await page.getByTestId(testId).boundingBox())!;

test('channel-a: head, Routing, Inserts, Sends, spacer, pan, buttons, fader, readout, name tag, at 148 px; the fader at most 240 px', async () => {
  await launch(seedBundle(scratch, TRACKS));
  engine = await engineClient(page, { events: false });
  await addSends('trk_bass', 1);
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  expect(await settled('zone-channel')).toBe(148);
  const cz = page.getByTestId('channel-mixer-strip-trk_bass');
  expect(await cz.evaluate((el) => Array.from(el.children).map((c) => c.className))).toEqual(['zh', 'cz-secs', 'cz-gap', 'panrow', 'btns', 'fad', 'readout', 'nametag']);
  await expect(cz.locator('.zh')).toContainText('Bass');
  // A pre-fader send's value is whole in the 148 px zone (11.1 (b), channel-a's "前 −12.0 dB"): the mark, a space, the unit.
  const value = page.getByTestId('channel-send-value-snd_1');
  await expect(value).toHaveText(/^pre -12\.0 dB$/);
  // Routing is channel-a's: a .kv row each, the label column (In, Out), then the slot with its name and chevron.
  const kv = cz.locator('.cz-secs > .sec-b').first().locator('> .kv');
  await expect(kv).toHaveCount(2);
  expect(await kv.evaluateAll((rows) => rows.map((r) => Array.from(r.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()))).toEqual(['In', 'Out']);
  for (const [row, id] of [[kv.nth(0), 'channel-strip-input-trk_bass'], [kv.nth(1), 'channel-output-trk_bass']] as const) {
    const route = page.getByTestId(id);
    expect(await route.evaluate((el) => el.className)).toMatch(/\bslot\b.*\broute\b|\broute\b.*\bslot\b/);
    const r = (await row.boundingBox())!;
    const b = (await route.boundingBox())!;
    // The label column is 30 px and a 4 px gap (channel-a's .kv), the slot fills the rest.
    expect(b.x - r.x).toBeGreaterThanOrEqual(33.5);
    expect(b.x - r.x).toBeLessThanOrEqual(34.5);
    expect(Math.abs(b.x + b.width - (r.x + r.width))).toBeLessThanOrEqual(0.5);
    // The chevron: a ::after triangle at the slot's right.
    expect(await route.evaluate((el) => getComputedStyle(el, '::after').borderTopStyle)).toBe('solid');
    await expect(route.locator('em')).toHaveCount(0);
  }
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  // M S R W and record, no e.
  await expect(cz.locator('.btns .msr.e')).toHaveCount(0);
  // The fader is at most 240 px tall (calc(var(--fader-cap-h) * 10)) at 1440x900; the spare room is above the pan row.
  const fad = (await cz.locator('.fad').boundingBox())!;
  expect(fad.height).toBeLessThanOrEqual(240.5);
  expect(fad.height).toBeGreaterThanOrEqual(239.5);
  const gap = (await cz.locator('.cz-gap').boundingBox())!;
  expect(gap.height).toBeGreaterThan(0);
  // The meter canvas lies over the zone's meter wells.
  const wells = await box('channel-meter-trk_bass');
  const canvas = (await channel().locator('canvas.channel-meters').boundingBox())!;
  expect(wells.y).toBeGreaterThanOrEqual(canvas.y - 1);
  expect(wells.y + wells.height).toBeLessThanOrEqual(canvas.y + canvas.height + 1);
  // Home on the divider gives 148, the zone's minimum and default.
  await page.getByTestId('separator-channel').focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('separator-channel')).toHaveAttribute('aria-valuenow', '148');
});

test('a short window: the sections scroll as one with no scrollbar, the fixed rows stay, the fader keeps 140 px; e and Ctrl+Alt+C hide it', async () => {
  await launch(seedBundle(scratch, TRACKS));
  engine = await engineClient(page, { events: false });
  await addSends('trk_bass', 8);
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  await resize({ width: 1440, height: 600 });
  const cz = page.getByTestId('channel-mixer-strip-trk_bass');
  const secs = cz.locator('.cz-secs');
  const scroll = await secs.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, bar: (el as HTMLElement).offsetWidth - el.clientWidth }));
  expect(scroll.scroll).toBeGreaterThan(scroll.client);
  expect(scroll.bar).toBe(0);
  // 11.1 (c): the fader gives way first, down to --fader-h (140 px); only then do the sections scroll.
  const fad600 = (await cz.locator('.fad').boundingBox())!;
  expect(fad600.height).toBeGreaterThanOrEqual(139.5);
  expect(fad600.height).toBeLessThanOrEqual(140.5);
  // The fixed rows never leave the zone.
  const zone = (await channel().boundingBox())!;
  const tag = await box('channel-strip-name-trk_bass');
  expect(tag.y + tag.height).toBeLessThanOrEqual(zone.y + zone.height + 1);
  // A focused slot scrolls into view.
  await page.getByTestId('channel-send-level-snd_8').focus();
  await expect.poll(() => secs.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await resize({ width: 960, height: 600 });
  if (await channel().isVisible()) {
    const fad = (await cz.locator('.fad').boundingBox())!;
    expect(fad.height).toBeGreaterThanOrEqual(139.5);
  }
  await resize({ width: 1440, height: 900 });
  await expect(channel()).toBeVisible();
  // e (the strip's) and Ctrl+Alt+C hide it.
  await page.getByTestId('edit-trk_bass').click();
  await expect(channel()).toBeHidden();
  await page.keyboard.press(`${MOD}+Alt+KeyC`);
  await expect(channel()).toBeVisible();
  await page.keyboard.press(`${MOD}+Alt+KeyC`);
  await expect(channel()).toBeHidden();
});

test('the fader gives way before the sections scroll: between 240 and 140 px, and at 140 px whenever they scroll (11.1 (c))', async () => {
  await launch(seedBundle(scratch, TRACKS));
  engine = await engineClient(page, { events: false });
  await addSends('trk_bass', 1);
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  const cz = page.getByTestId('channel-mixer-strip-trk_bass');
  const secs = cz.locator('.cz-secs');
  const seen: number[] = [];
  for (const height of [900, 800, 720, 660, 600]) {
    await resize({ width: 1440, height });
    await expect(cz).toBeVisible();
    const fad = (await cz.locator('.fad').boundingBox())!;
    const s = await secs.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
    expect(fad.height, `${height}: at most 240 px`).toBeLessThanOrEqual(240.5);
    expect(fad.height, `${height}: at least 140 px`).toBeGreaterThanOrEqual(139.5);
    // The sections are cut only once the fader is at its minimum.
    if (s.scroll > s.client + 1) expect(fad.height, `${height}: the sections scroll, so the fader is at 140 px`).toBeLessThanOrEqual(140.5);
    seen.push(Math.round(fad.height));
  }
  // A tall window leaves the fader at 240 px; a short one has taken its room first.
  expect(seen[0]).toBe(240);
  expect(seen.at(-1)!).toBeLessThan(240);
  await resize({ width: 1440, height: 900 });
});

test('"+ Send" opens the add-send menu; a bus chosen is one revision and its slot shows', async () => {
  await launch(seedBundle(scratch, TRACKS));
  engine = await engineClient(page, { events: false });
  await engine.call('command.execute', { commands: [{ op: 'bus.add', busId: 'bus_v', name: 'Verb' }] });
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  const add = page.getByTestId('channel-send-add-trk_bass-0');
  await expect(add).toHaveText('+ Send');
  await add.click();
  const menu = page.getByTestId('send-menu');
  await expect(menu).toBeVisible();
  const before = await revision();
  await menu.getByText('Verb').click();
  await expect.poll(revision).toBe(before + 1);
  await expect(page.locator('[data-testid^="channel-send-snd_"], [data-testid^="channel-send-"][data-send-id]')).not.toHaveCount(0);
});

test('"+ Insert" opens the plugin picker at the slot', async () => {
  test.skip(!PLUGIN, 'needs SIANN_TEST_PLUGIN_CLAP');
  await launch(seedBundle(scratch, TRACKS));
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  const add = page.getByTestId('channel-slot-add-trk_bass-0');
  await expect(add).toHaveText('+ Insert');
  await add.click();
  await expect(page.locator('.picker')).toBeVisible();
  await page.keyboard.press('Escape');
});

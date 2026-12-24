// The MixConsole strips end to end (m5c-ui-mixconsole; UI redesign 3.4, 11.1
// "MixConsole strips"; the mix-ai mockup's mixconsole-a). Against the real
// engine with the fake device, 24 tracks and two buses at 1440x900, a seeded
// clip on the first track:
//
// (1) Sends lit beside Inserts: every track strip shows its insert rack, then
//     its sends rack, and every strip's rows line up; Routing lit turns the
//     earliest off; the lit switches survive a reload.
// (2) The master is pinned: its right edge is the mixer's at the scroller's
//     start, middle and end; strip 24 can be scrolled to; the master's meter
//     draws while playing and no track meter is drawn inside the master's
//     box; a revealed ghost strip and a new bus are scrolled clear of it.
// (3) A click on a strip's blank area or its name tag selects the track (the
//     header, the Inspector and the Channel zone follow); Ctrl-click toggles;
//     a fader drag, an M click and a slot click select nothing; a track click
//     clears the bus selection.
// (4) The scale's labels are signed, 10 px, --tx-hint at 4.5:1 or more on the
//     strip; no two overlap at 280 px with two racks, and all seven show at
//     372 px.
// (5) At the lower zone's minimum height with two racks, the name tag and the
//     automation row stay inside the zone.
// (6) The empty slot's + shows only on hover and focus.
// (7) With a plan under review and two racks, the gain step's badge stands
//     beside the fader.
// (8) With two racks and 24 tracks, zero React commits while playing and no
//     meter frame while idle (profiling bundle).
// (9) In Traditional Chinese the strip's small labels that carry meaning (the
//     pan label, the master's LUFS-S label, the peak values) are --tx-hint at
//     4.5:1 or more on their strip, selected or not and on the master, and
//     they and the name tags are at least 11 px (11.2).
//
// Waits are Playwright condition waits; none sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { agentFor, launchApp, seedBundle, selectPlan } from './support/seed';

const TRACKS = Array.from({ length: 24 }, (_, i) => ({ id: `trk_${String(i + 1).padStart(2, '0')}`, name: `Track ${i + 1}` }));
const FIRST = TRACKS[0]!.id;
const SECOND = TRACKS[1]!.id;
const LAST = TRACKS[23]!.id;
const WIDE = { width: 1440, height: 900 };
const SCALE = ['+6', '0', '-6', '-12', '-24', '-40', '-60'];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let client: EngineClient | undefined;

test.afterEach(async () => {
  await client?.call('transport.stop').catch(() => undefined);
  client?.close();
  client = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(env: Record<string, string> = {}, languages: readonly string[] = ['en-US']): Promise<void> {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-mixconsole-'));
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_first', trackId: FIRST, at: 0 }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages, hook: true, env });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await resize(WIDE);
  await expect(page.getByTestId(`mixer-strip-${FIRST}`)).toBeVisible();
  client = await engineClient(page);
  await client.call('command.execute', {
    commands: [
      { op: 'bus.add', busId: 'bus_verb', name: 'Verb' },
      { op: 'bus.add', busId: 'bus_delay', name: 'Delay' },
      { op: 'send.add', sendId: 'snd_verb', trackId: FIRST, busId: 'bus_verb', levelMilliDb: -6000, pre: false },
    ],
  });
  await expect(page.getByTestId('mixer-strip-bus-bus_delay')).toBeVisible();
}

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
}

const racks = () => page.locator('[data-part="mixer-racks"]');
const rackSwitch = (rack: 'routing' | 'inserts' | 'sends') => racks().getByTestId(`rack-${rack}`);
const strip = (id: string) => page.getByTestId(`mixer-strip-${id}`);
const scroller = () => page.getByTestId('mixer-scroll');
const master = () => page.getByTestId('mixer-strip-master');

async function twoRacks(): Promise<void> {
  if ((await rackSwitch('sends').getAttribute('aria-pressed')) !== 'true') await rackSwitch('sends').click();
  if ((await rackSwitch('inserts').getAttribute('aria-pressed')) !== 'true') await rackSwitch('inserts').click();
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
}

async function lowerHeight(): Promise<number> {
  return Math.round((await page.getByTestId('zone-lower').boundingBox())!.height);
}

// Drags the lower zone's separator so the zone becomes `size` px (clamped by the shell).
async function dragLower(size: number): Promise<void> {
  const box = (await page.getByTestId('separator-lower').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const delta = size - (await lowerHeight());
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - delta / 2, { steps: 4 });
  await page.mouse.move(x, y - delta, { steps: 4 });
  await page.mouse.up();
}

async function rowTops(el: Locator): Promise<number[]> {
  return el.evaluate((s) => ['.panrow', '.fad', '.readout', '.nametag'].map((sel) => Math.round(s.querySelector(sel)!.getBoundingClientRect().top)));
}

async function meterPeak(ref: string): Promise<number> {
  return page.evaluate((r) => (window as unknown as { __siannMeters?: { read(ref: string): { peak: number } | null } }).__siannMeters?.read(r)?.peak ?? 0, ref);
}

async function meterFrames(): Promise<number> {
  return page.evaluate(() => (window as unknown as { __siannMeters: { frames(): number } }).__siannMeters.frames());
}

test('(1) Sends beside Inserts on every strip with the rows aligned; Routing turns the earliest off; the switches survive a reload', async () => {
  await launch();
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'false');
  await rackSwitch('sends').click();
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  // The label is visible text beside the switches.
  await expect(racks().locator('.seglab')).toHaveText('Racks');
  for (const id of [FIRST, LAST]) {
    const order = await strip(id).locator('.ins').evaluateAll((els) => els.map((el) => el.getAttribute('data-rack')));
    expect(order, id).toEqual(['inserts', 'sends']);
  }
  await expect(strip(FIRST).getByTestId('send-snd_verb')).toBeVisible();
  // Every strip's rows line up: tracks, buses and the master.
  const reference = await rowTops(strip(FIRST));
  for (const other of [strip(SECOND), page.getByTestId('mixer-strip-bus-bus_verb'), master()]) expect(await rowTops(other)).toEqual(reference);
  // The two rack boxes have the same height on a track, a bus and the master.
  for (const s of [strip(FIRST), page.getByTestId('mixer-strip-bus-bus_verb'), master()]) {
    const heights = await s.locator('.ins').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
    expect(heights.length).toBe(2);
    expect(heights[0]).toBe(heights[1]);
  }
  // Routing lit: Inserts, the earliest, goes off; Sends stays.
  await rackSwitch('routing').click();
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'false');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('routing')).toHaveAttribute('aria-pressed', 'true');
  expect(await strip(FIRST).locator('.ins').evaluateAll((els) => els.map((el) => el.getAttribute('data-rack')))).toEqual(['routing', 'sends']);
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(rackSwitch('routing')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'false');
  expect(await strip(FIRST).locator('.ins').evaluateAll((els) => els.map((el) => el.getAttribute('data-rack')))).toEqual(['routing', 'sends']);
});

test('(2) the master stays at the right edge while the strips scroll; its meter draws, and no track meter inside its box; a ghost and a new bus scroll clear of it', async () => {
  await launch();
  await twoRacks();
  const edges = async () => {
    const mixer = (await page.getByTestId('mixer').boundingBox())!;
    const m = (await master().boundingBox())!;
    const s = (await scroller().boundingBox())!;
    return { mixerRight: Math.round(mixer.x + mixer.width), masterRight: Math.round(m.x + m.width), masterLeft: m.x, scrollerRight: s.x + s.width };
  };
  const max = await scroller().evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(max, '24 tracks and two buses overflow at 1440 px').toBeGreaterThan(0);
  for (const at of [0, Math.round(max / 2), max]) {
    await scroller().evaluate((el, left) => (el.scrollLeft = left), at);
    const e = await edges();
    expect(e.masterRight, `scroll ${at}`).toBe(e.mixerRight);
    expect(e.scrollerRight, `scroll ${at}: the strips end where the master starts`).toBeLessThanOrEqual(e.masterLeft + 0.5);
  }
  // Strip 24 is reachable: at the end it is wholly left of the master.
  const last = (await strip(LAST).boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual((await master().boundingBox())!.x + 0.5);
  // The zone body itself does not scroll sideways: the scroller does.
  expect(await page.locator('.zone-lower > .zone-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  // Playing: the master's canvas draws inside the master's box; the strips' canvas is clipped by the scroller.
  await client!.call('command.execute', { commands: [{ op: 'session.set_locators', left: '0', right: '48000' }] });
  await client!.call('transport.set_cycle', { enabled: true });
  await client!.call('transport.play');
  await expect.poll(() => meterPeak('master'), { timeout: 10_000 }).toBeGreaterThan(0.1);
  await scroller().evaluate((el) => (el.scrollLeft = 0));
  const painted = () =>
    page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.master-meters')!;
      const strip = document.querySelector<HTMLElement>('[data-testid="mixer-strip-master"]')!.getBoundingClientRect();
      const origin = canvas.getBoundingClientRect();
      const ratio = canvas.width / origin.width;
      const ctx = canvas.getContext('2d')!;
      const data = ctx.getImageData(Math.round((strip.left - origin.left) * ratio), Math.round((strip.top - origin.top) * ratio), Math.round(strip.width * ratio), Math.round(strip.height * ratio)).data;
      let lit = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) lit += 1;
      return lit;
    });
  await expect.poll(painted, { timeout: 10_000 }).toBeGreaterThan(0);
  const clipped = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.mixer-meters')!;
    const scroll = document.querySelector<HTMLElement>('[data-testid="mixer-scroll"]')!;
    return scroll.contains(canvas) && getComputedStyle(scroll).overflowX !== 'visible';
  });
  expect(clipped, 'the strips\' canvas is inside the clipping scroller, so no track meter reaches the master').toBe(true);
  await client!.call('transport.stop');

  // A new bus from Add Bus is scrolled into view clear of the master.
  await scroller().evaluate((el) => (el.scrollLeft = 0));
  await page.getByTestId('mixer-add-bus').scrollIntoViewIfNeeded();
  await page.getByTestId('mixer-add-bus').click();
  const added = page.locator('[data-testid^="mixer-strip-bus-"]').nth(2);
  await expect(added).toBeVisible();
  await expect.poll(async () => {
    const box = (await added.boundingBox())!;
    return box.x + box.width <= (await master().boundingBox())!.x + 0.5;
  }).toBe(true);

  // A proposed track's ghost strip, revealed by its step, is clear of the master too.
  await scroller().evaluate((el) => (el.scrollLeft = 0));
  const agent = await agentFor(app!);
  const plan = (await agent.tool('submit_plan', { steps: [{ op: 'track.add', trackId: 'trk_new', name: 'New', channels: 2 }] })).hash as string;
  await selectPlan(page, plan);
  await page.getByTestId('step-0').hover();
  const ghost = page.locator('[data-part-item="strip"][data-part-key="ghost"]');
  await expect(ghost).toBeVisible();
  await expect.poll(async () => {
    const box = (await ghost.boundingBox())!;
    const s = (await scroller().boundingBox())!;
    return box.x >= s.x - 0.5 && box.x + box.width <= (await master().boundingBox())!.x + 0.5;
  }).toBe(true);
});

test('(3) a click on a strip\'s blank area or name tag selects its track; Ctrl toggles; Enter on the name tag selects too; a fader, M or a slot selects nothing; a track click clears the bus selection', async () => {
  await launch();
  await twoRacks();
  const selected = (id: string) => expect(page.getByTestId(`track-header-${id}`)).toHaveClass(/\bsel\b/);
  const notSelected = (id: string) => expect(page.getByTestId(`track-header-${id}`)).not.toHaveClass(/\bsel\b/);
  // The blank area: the fader column beside the scale (the .fad's free part right of the meter).
  await strip(SECOND).locator('.readout').click({ position: { x: 2, y: 2 } });
  await selected(SECOND);
  await expect(strip(SECOND).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  await expect(strip(SECOND)).toHaveClass(/\bsel\b/);
  await expect(page.getByTestId('inspector-track')).toContainText('Track 2');
  // The empty slot's faint frame reads on the selected strip (--bg-selected) no worse than on a plain one.
  const frame = (id: string) =>
    strip(id).locator('.ins > .slot.empty').first().evaluate((slot) => {
      const lum = (colour: string) => {
        const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
          const c = Number(v) / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const line = lum(getComputedStyle(slot).borderTopColor);
      const ground = lum(getComputedStyle(slot.closest('.strip')!).backgroundColor);
      return (Math.max(line, ground) + 0.05) / (Math.min(line, ground) + 0.05);
    });
  await page.mouse.move(0, 0);
  expect(await frame(SECOND), 'the selected strip').toBeGreaterThanOrEqual((await frame(FIRST)) - 0.01);
  // The name tag.
  await strip(FIRST).locator('.nametag').click();
  await selected(FIRST);
  await notSelected(SECOND);
  await expect(page.getByTestId('inspector-track')).toContainText('Track 1');
  // The Channel zone follows the selected track.
  const channel = page.locator('[data-testid^="channel-mixer-strip-"]');
  if ((await channel.count()) > 0) await expect(channel).toHaveAttribute('data-testid', `channel-mixer-strip-${FIRST}`);
  // Ctrl-click toggles.
  await strip(SECOND).locator('.nametag').click({ modifiers: ['ControlOrMeta'] });
  await selected(FIRST);
  await selected(SECOND);
  await strip(SECOND).locator('.nametag').click({ modifiers: ['ControlOrMeta'] });
  await notSelected(SECOND);
  // An M click, a slot click and a fader drag on another strip select nothing.
  const third = TRACKS[2]!.id;
  await page.getByTestId(`mute-${third}`).click();
  await expect(page.getByTestId(`mute-${third}`)).toHaveAttribute('aria-pressed', 'true');
  await strip(third).locator('.ins[data-rack="sends"] .slot.empty').first().click();
  await expect(page.getByTestId('send-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  const before = await page.getByTestId(`fader-${third}`).getAttribute('aria-valuenow');
  const box = (await strip(third).locator('.cap').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 10, { steps: 3 });
  await page.mouse.up();
  await expect(page.getByTestId(`fader-${third}`)).not.toHaveAttribute('aria-valuenow', before ?? '');
  await notSelected(third);
  await selected(FIRST);
  // From the keyboard: the name tag is a button, Enter or Space on it selects, Ctrl toggles.
  await strip(third).locator('.nametag').focus();
  await expect(strip(third).locator('.nametag')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Enter');
  await selected(third);
  await notSelected(FIRST);
  await expect(strip(third).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  await expect(strip(third).locator('.nametag')).toBeFocused();
  await strip(FIRST).locator('.nametag').focus();
  await page.keyboard.press('ControlOrMeta+Space');
  await selected(FIRST);
  await selected(third);
  await strip(FIRST).locator('.nametag').click();
  await notSelected(third);
  // No strip is a group with aria-selected, which a group does not support.
  await expect(page.locator('.strip[aria-selected]')).toHaveCount(0);
  // A bus selected, then a track strip clicked: the bus selection clears.
  await page.getByTestId('mixer-strip-bus-bus_verb').locator('.scale').click();
  await expect(page.getByTestId('mixer-strip-bus-bus_verb').locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  await strip(SECOND).locator('.nametag').click();
  await expect(page.getByTestId('mixer-strip-bus-bus_verb').locator('.nametag')).toHaveAttribute('aria-pressed', 'false');
  await selected(SECOND);
});

test('(4) the scale is signed, 10 px, --tx-hint at 4.5:1 on the strip; no label overlaps at 280 px with two racks, all seven show at 372 px', async () => {
  await launch();
  await twoRacks();
  expect(await lowerHeight()).toBe(280);
  const labels = () =>
    strip(FIRST).locator('.scale > span').evaluateAll((els) =>
      els.map((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return { text: (el.textContent ?? '').trim(), shown: style.display !== 'none' && box.height > 0, size: parseFloat(style.fontSize), colour: style.color, top: box.top, bottom: box.bottom };
      }),
    );
  const all = await labels();
  expect(all.map((l) => l.text)).toEqual(SCALE);
  const shown = all.filter((l) => l.shown);
  expect(shown.map((l) => l.text)).toEqual(expect.arrayContaining(['+6', '0', '-12', '-60']));
  for (const l of shown) expect(l.size, l.text).toBe(10);
  for (let i = 1; i < shown.length; i += 1) expect(shown[i]!.top, `${shown[i - 1]!.text} and ${shown[i]!.text}`).toBeGreaterThanOrEqual(shown[i - 1]!.bottom - 0.5);
  // The colour is --tx-hint, at 4.5:1 or more on the strip's background.
  const contrast = await strip(FIRST).evaluate((s) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--tx-hint)';
    document.body.append(probe);
    const hint = getComputedStyle(probe).color;
    probe.remove();
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = (c: string) => {
      const [r, g, b] = parse(c).map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const label = getComputedStyle(s.querySelector('.scale > span')!).color;
    const back = getComputedStyle(s).backgroundColor;
    const [a, b] = [lum(label), lum(back)].sort((x, y) => y - x);
    return { hint, label, ratio: (a! + 0.05) / (b! + 0.05) };
  });
  expect(contrast.label).toBe(contrast.hint);
  expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);
  // At 372 px all seven show.
  await dragLower(372);
  await expect.poll(lowerHeight).toBeGreaterThanOrEqual(371);
  await expect.poll(async () => (await labels()).filter((l) => l.shown).map((l) => l.text)).toEqual(SCALE);
  const tall = (await labels()).filter((l) => l.shown);
  for (let i = 1; i < tall.length; i += 1) expect(tall[i]!.top).toBeGreaterThanOrEqual(tall[i - 1]!.bottom - 0.5);
  // The fader is at most two cap heights then, and the racks have their full 40 px.
  const rack = await strip(FIRST).locator('.ins').first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
  expect(rack).toBe(40);
});

test('(5) at the lower zone\'s minimum height with two racks the name tag and the automation row stay inside the zone', async () => {
  await launch();
  await twoRacks();
  await dragLower(160);
  await expect.poll(lowerHeight).toBeLessThanOrEqual(161);
  const zone = (await page.getByTestId('zone-lower').boundingBox())!;
  for (const s of [strip(FIRST), master()]) {
    for (const part of ['.nametag', '[data-part-of="automation"]']) {
      const el = s.locator(part).first();
      if ((await el.count()) === 0) continue;
      const box = (await el.boundingBox())!;
      expect(box.y + box.height, `${part} inside the zone`).toBeLessThanOrEqual(zone.y + zone.height + 0.5);
      expect(box.height, `${part} not squashed`).toBeGreaterThan(0);
    }
    // The fader's row keeps at least one cap height.
    const row = await s.locator('.fad').evaluate((el) => el.getBoundingClientRect().height);
    expect(row).toBeGreaterThanOrEqual(24 - 0.5);
  }
});

test('(6) the empty slot\'s + shows only on hover and focus', async () => {
  await launch();
  await twoRacks();
  const empty = strip(SECOND).locator('.ins[data-rack="inserts"] .slot.empty').first();
  const alpha = () => empty.evaluate((el) => {
    const c = getComputedStyle(el).color;
    const parts = c.match(/[\d.]+/g) ?? [];
    return parts.length > 3 ? Number(parts[3]) : 1;
  });
  await page.mouse.move(1, 1);
  await expect.poll(alpha).toBe(0);
  await empty.hover();
  await expect.poll(alpha).toBeGreaterThan(0);
  await page.mouse.move(1, 1);
  await expect.poll(alpha).toBe(0);
  await empty.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(empty).toBeFocused();
  await expect.poll(alpha).toBeGreaterThan(0);
});

test('(7) with a plan under review and two racks the gain step badge stands beside the fader', async () => {
  await launch();
  await twoRacks();
  const agent = await agentFor(app!);
  const plan = (await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: FIRST, gainMilliDb: -6000 }] })).hash as string;
  await selectPlan(page, plan);
  const badge = strip(FIRST).locator('[data-part-of="gain-step-ghost"]');
  await expect(badge).toHaveText('1');
  const b = (await badge.boundingBox())!;
  const fad = (await strip(FIRST).locator('.fad').boundingBox())!;
  const s = (await strip(FIRST).boundingBox())!;
  expect(b.y, 'in the fader area, under the racks').toBeGreaterThanOrEqual(fad.y - 0.5);
  expect(b.y + b.height).toBeLessThanOrEqual(fad.y + fad.height + 0.5);
  expect(b.x + b.width).toBeLessThanOrEqual(s.x + s.width + 0.5);
});

test('(8) with two racks and 24 tracks: zero React commits while playing, no meter frame while idle', async () => {
  await launch({ SIANN_SHELL_PROFILING: '1' });
  await twoRacks();
  const commits = () =>
    page.evaluate(() => {
      const by = (window as unknown as { __siannCommitsBy?: Record<string, number> }).__siannCommitsBy ?? {};
      return (by.mixer ?? 0) + (by.timeline ?? 0) + (by.transport ?? 0);
    });
  // Idle: the meters stop drawing (two reads a second apart agree).
  let last = -1;
  await expect.poll(async () => {
    const now = await meterFrames();
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [1000], timeout: 15_000 }).toBe(true);
  await client!.call('command.execute', { commands: [{ op: 'session.set_locators', left: '0', right: '48000' }] });
  await client!.call('transport.set_cycle', { enabled: true });
  await client!.call('transport.play');
  await expect.poll(() => meterPeak(`track:${FIRST}`), { timeout: 10_000 }).toBeGreaterThan(0.1);
  const start = await meterFrames();
  await expect.poll(() => meterFrames()).toBeGreaterThan(start + 10);
  const before = await commits();
  const frames = await meterFrames();
  await expect.poll(() => meterFrames()).toBeGreaterThan(frames + 120);
  expect(await commits()).toBe(before);
  await client!.call('transport.stop');
});

test('(9) in zh-TW the pan label, LUFS-S and the peak values are --tx-hint at 4.5:1 on their strip, and they and the name tags are 11 px or more', async () => {
  await launch({}, ['zh-TW']);
  await strip(SECOND).locator('.nametag').click();
  await expect(strip(SECOND)).toHaveClass(/\bsel\b/);
  await expect(page.getByTestId('strip-master-loudness')).toBeVisible();
  const read = (root: Locator) =>
    root.evaluate((s) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--tx-hint)';
      document.body.append(probe);
      const hint = getComputedStyle(probe).color;
      probe.remove();
      const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const lum = (c: string) => {
        const [r, g, b] = parse(c).map((v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const back = getComputedStyle(s).backgroundColor;
      const ratio = (c: string) => {
        const [a, b] = [lum(c), lum(back)].sort((x, y) => y - x);
        return (a! + 0.05) / (b! + 0.05);
      };
      const label = (sel: string) => {
        const el = s.querySelector(sel);
        if (!el) return null;
        const style = getComputedStyle(el);
        return { text: (el.textContent ?? '').trim(), colour: style.color, size: parseFloat(style.fontSize), ratio: ratio(style.color) };
      };
      return {
        hint,
        pan: label('.panrow > .lab'),
        loudness: label('[data-part-of="loudness"] > span:first-child'),
        peak: label('.readout .pk'),
        name: label('.nametag'),
      };
    });
  for (const [who, root] of [['track', strip(FIRST)], ['selected track', strip(SECOND)], ['master', page.getByTestId('mixer-strip-master')]] as const) {
    const r = await read(root);
    const labels = who === 'master' ? { loudness: r.loudness, peak: r.peak } : { pan: r.pan, peak: r.peak };
    for (const [part, l] of Object.entries(labels)) {
      expect(l, `${who} ${part}`).not.toBeNull();
      expect(l!.colour, `${who} ${part}`).toBe(r.hint);
      expect(l!.ratio, `${who} ${part}`).toBeGreaterThanOrEqual(4.5);
      expect(l!.size, `${who} ${part}`).toBeGreaterThanOrEqual(11);
    }
    expect(r.name, `${who} name`).not.toBeNull();
    expect(r.name!.size, `${who} name`).toBeGreaterThanOrEqual(11);
  }
  expect((await read(strip(FIRST))).pan!.text).toBe('聲相');
});

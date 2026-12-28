// The zone shell end to end (m5-ui-shell; UI redesign spec 2.3, 2.4, 3.6):
// the page never scrolls and each zone scrolls inside (the project zone by
// a transform in its event display, m5-ui-arrange); the three zone
// boundaries drag within their ranges, collapse below their minimums,
// restore by button and key, work from the keyboard (reached by real key
// presses from their zone; arrows, Shift+arrows, Home, End, Enter) and reset
// on double-click; the layout survives a restart and a session.open, lives
// under one localStorage key and never reaches the engine; zone keys toggle
// their zones, nothing hides the project zone, Tab and Shift+Tab move the
// focus frame, and a key typed into a text field toggles nothing. The app
// runs the real siann-engine on the fake device with its own user data
// directory. Waits are Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient } from './support/engine-client';
import { agentFor, launchApp, seedBundle, selectPlan } from './support/seed';

type Zone = 'left' | 'lower' | 'right';
const ZONES: readonly Zone[] = ['left', 'lower', 'right'];
// The ranges of spec 2.3; the lower zone's upper bound is what leaves the
// event display 320 px high, asserted as that invariant.
const RANGE: Record<Exclude<Zone, 'lower'>, { min: number; max: number }> = {
  left: { min: 180, max: 420 },
  right: { min: 300, max: 560 },
};
const DEFAULTS: Record<Zone, number> = { left: 216, lower: 280, right: 348 };
const LOWER_MIN = 160;
const EVENT_MIN_HEIGHT = 320;
const MOD = 'ControlOrMeta';
const LAYOUT_FIELDS = ['siann.layout', '"sizes"', '"collapsed"', '"tabs"', 'stripWidth', 'trackHeights', 'mixconsole', '"autoScroll"', '"timeFormat"'];

const TRACKS = [
  { id: 'trk_kick', name: 'Kick' },
  { id: 'trk_bass', name: 'Bass', gain: -4000 },
];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-shell-layout-'));
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(sessionDir: string, userData = path.join(scratch, 'user-data')): Promise<void> {
  app = await launchApp({ sessionDir, userData, languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
  // The shell has laid out for this size.
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
}

// The zone's size along its boundary's axis, or 0 when hidden.
async function sizeOf(zone: Zone): Promise<number> {
  const el = page.getByTestId(`zone-${zone}`);
  if ((await el.getAttribute('data-visible')) !== 'true') return 0;
  const box = await el.boundingBox();
  if (!box) return 0;
  return Math.round(zone === 'lower' ? box.height : box.width);
}

async function visible(zone: Zone): Promise<boolean> {
  return (await page.getByTestId(`zone-${zone}`).getAttribute('data-visible')) === 'true';
}

async function eventDisplayHeight(): Promise<number> {
  return page.getByTestId('event-display').evaluate((el) => el.getBoundingClientRect().height);
}

// Drags the zone's separator so the zone becomes `size` px.
async function dragTo(zone: Zone, size: number): Promise<void> {
  // A zone that just opened may still be animating (120 ms): start from where it settles.
  let last = -1;
  await expect.poll(async () => {
    const now = await sizeOf(zone);
    const settled = now === last;
    last = now;
    return settled;
  }).toBe(true);
  const separator = page.getByTestId(`separator-${zone}`);
  const box = await separator.boundingBox();
  if (!box) throw new Error(`separator-${zone} is not laid out`);
  const current = await sizeOf(zone);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // The left zone grows to the right; the right zone to the left; the lower zone upwards.
  const delta = size - current;
  const to = zone === 'left' ? { x: x + delta, y } : zone === 'right' ? { x: x - delta, y } : { x, y: y - delta };
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move((x + to.x) / 2, (y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

async function expectSize(zone: Zone, size: number): Promise<void> {
  await expect.poll(() => sizeOf(zone), { message: `${zone} size` }).toBeGreaterThanOrEqual(size - 1);
  await expect.poll(() => sizeOf(zone), { message: `${zone} size` }).toBeLessThanOrEqual(size + 1);
}

async function expectButton(zone: Zone, pressed: boolean): Promise<void> {
  await expect(page.getByTestId(`zone-button-${zone}`)).toHaveAttribute('aria-pressed', String(pressed));
}

const TOGGLE_KEY: Record<Zone, string> = { left: `${MOD}+Alt+KeyL`, lower: `${MOD}+Alt+KeyE`, right: `${MOD}+Alt+KeyR` };

// The element holding the DOM focus, by its test id (or tag name).
async function active(): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? (el.dataset.testid ?? el.tagName) : null;
  });
}

// Whether the DOM focus is inside the zone: its root, one of its controls or its divider.
async function focusInside(zone: string): Promise<boolean> {
  return page.evaluate((z) => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    return el.closest(`[data-zone="${z}"]`) !== null || el.dataset.testid === `separator-${z}`;
  }, zone);
}

// Real key presses only: F6 until the zone itself has the focus.
async function focusZoneByKeys(zone: string): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    if ((await active()) === `zone-${zone}`) return;
    await page.keyboard.press('F6');
  }
  expect(await active(), `F6 reaches zone-${zone}`).toBe(`zone-${zone}`);
}

// Real key presses only: from the zone, Enter, then Tab until `testId` has
// the focus; the focus never leaves the zone on the way.
async function tabInZoneTo(zone: string, testId: string, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<number> {
  await focusZoneByKeys(zone);
  await page.keyboard.press('Enter');
  for (let presses = 0; presses < 60; presses += 1) {
    expect(await focusInside(zone), `the focus stays in the ${zone} zone`).toBe(true);
    if ((await active()) === testId) return presses;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${testId} in the ${zone} zone`);
}

test('at 1440x900 and 1024x700 the page never scrolls; each zone scrolls inside', async () => {
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1024, height: 700 },
  ]) {
    await resize(size);
    const page_ = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        scrollHeight: root.scrollHeight,
        clientHeight: root.clientHeight,
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
        overflow: getComputedStyle(document.body).overflow,
      };
    });
    expect(page_.scrollHeight, `${size.width}x${size.height}`).toBe(page_.clientHeight);
    expect(page_.scrollWidth, `${size.width}x${size.height}`).toBe(page_.clientWidth);
    // Open every zone (a small window starts some of them collapsed), then
    // make each body's content taller than the body: the body scrolls, the page does not.
    for (const zone of ZONES) {
      if (!(await visible(zone))) await page.getByTestId(`zone-button-${zone}`).click();
      await expect(page.getByTestId(`zone-${zone}`)).toHaveAttribute('data-visible', 'true');
    }
    for (const zone of ZONES) {
      // The right zone is the mockup's column (m5-ui-port-plans): its .p-scroll scrolls.
      const body = zone === 'right' ? page.getByTestId('plan-review') : page.getByTestId(`zone-${zone}-body`);
      const result = await body.evaluate((el) => {
        const filler = document.createElement('div');
        filler.style.height = '5000px';
        filler.style.width = '5000px';
        // In a flex column (the right zone's .p-scroll) an item would shrink.
        filler.style.flex = 'none';
        filler.dataset.filler = 'true';
        el.appendChild(filler);
        const style = getComputedStyle(el);
        el.scrollTop = 100;
        const scrolled = el.scrollTop;
        filler.remove();
        el.scrollTop = 0;
        return { overflowY: style.overflowY, overflowX: style.overflowX, scrolled };
      });
      expect(result.overflowY, zone).toBe('auto');
      expect(result.scrolled, `${zone} scrolls inside`).toBe(100);
      const root = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.clientHeight]);
      expect(root[0], `${zone}: the page did not grow`).toBe(root[1]);
    }
    // The project zone scrolls by a transform in the event display, never by
    // DOM overflow (m5-ui-arrange; spec 5.2): its section.arrange clips, and the page still does not grow.
    const project = await page.getByTestId('zone-project').evaluate((el) => {
      const filler = document.createElement('div');
      filler.style.height = '5000px';
      el.appendChild(filler);
      el.scrollTop = 100;
      const result = { overflowY: getComputedStyle(el).overflowY, scrolled: el.scrollTop };
      filler.remove();
      el.scrollTop = 0;
      return result;
    });
    expect(project.overflowY).toBe('hidden');
    const root = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.clientHeight]);
    expect(root[0], 'project: the page did not grow').toBe(root[1]);
  }
});

test('each zone boundary drags within its range, collapses below its minimum, restores, works from the keyboard and resets on double-click', async () => {
  test.setTimeout(150_000);
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);
  for (const zone of ZONES) {
    await expectSize(zone, DEFAULTS[zone]);
    await expectButton(zone, true);
    // Inside the range.
    const inside = zone === 'lower' ? 220 : zone === 'left' ? 300 : 420;
    await dragTo(zone, inside);
    await expectSize(zone, inside);
    // Past the top of the range: held at the maximum.
    await dragTo(zone, zone === 'lower' ? 560 : 900);
    let max = zone === 'lower' ? 0 : RANGE[zone].max;
    if (zone === 'lower') {
      const top = await sizeOf('lower');
      max = top;
      expect(top).toBeGreaterThan(400);
      expect(await eventDisplayHeight()).toBeGreaterThanOrEqual(EVENT_MIN_HEIGHT - 0.5);
      // One more pixel up would leave the event display under 320 px: it stays.
      await dragTo('lower', top + 40);
      await expectSize('lower', top);
    } else {
      await expectSize(zone, RANGE[zone].max);
    }
    // Exactly the minimum.
    const min = zone === 'lower' ? LOWER_MIN : RANGE[zone].min;
    await dragTo(zone, min);
    await expectSize(zone, min);
    // Below the minimum: collapsed, and the zone button says so.
    await dragTo(zone, 40);
    await expect(page.getByTestId(`zone-${zone}`)).toHaveAttribute('data-visible', 'false');
    await expectButton(zone, false);
    // Restored by the button, at its last size.
    await page.getByTestId(`zone-button-${zone}`).click();
    await expectButton(zone, true);
    await expectSize(zone, min);
    // Hidden and restored by its key.
    await page.keyboard.press(TOGGLE_KEY[zone]);
    await expectButton(zone, false);
    await page.keyboard.press(TOGGLE_KEY[zone]);
    await expectButton(zone, true);
    await expectSize(zone, min);
    // From the keyboard alone: F6 to the zone, Enter into it, Tab to its divider.
    const separator = page.getByTestId(`separator-${zone}`);
    await tabInZoneTo(zone, `separator-${zone}`);
    await expect(separator).toHaveAttribute('role', 'separator');
    await expect(separator).toHaveAttribute('aria-orientation', zone === 'lower' ? 'horizontal' : 'vertical');
    await expect(separator).toHaveAttribute('aria-valuemin', String(min));
    await expect(separator).toHaveAttribute('aria-valuemax', String(max));
    await expect(separator).toHaveAttribute('aria-valuenow', String(min));
    // A visible focus ring. Any outline width above zero counts, not a pixel
    // width: at 150% display scaling a 1px outline computes to 0.667px.
    expect(
      await separator.evaluate((el) => {
        const style = getComputedStyle(el);
        return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      }),
      `separator-${zone} shows its focus`,
    ).toBe(true);
    // Arrow keys: 8 px per press, in the arrow's direction; Shift: 32 px.
    const [grow, shrink] = zone === 'left' ? ['ArrowRight', 'ArrowLeft'] : zone === 'right' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    await page.keyboard.press(grow!);
    await expectSize(zone, min + 8);
    await page.keyboard.press(grow!);
    await expectSize(zone, min + 16);
    await page.keyboard.press(shrink!);
    await expectSize(zone, min + 8);
    await expect(separator).toHaveAttribute('aria-valuenow', String(min + 8));
    await page.keyboard.press(`Shift+${grow!}`);
    await expectSize(zone, min + 40);
    await page.keyboard.press(`Shift+${shrink!}`);
    await expectSize(zone, min + 8);
    // End and Home: the maximum and the minimum, never collapsed.
    await page.keyboard.press('End');
    await expectSize(zone, max);
    await page.keyboard.press('Home');
    await expectSize(zone, min);
    await expectButton(zone, true);
    // Enter restores the default.
    await page.keyboard.press('Enter');
    await expectSize(zone, DEFAULTS[zone]);
    // Escape returns the focus to the zone.
    await page.keyboard.press('Escape');
    expect(await active()).toBe(`zone-${zone}`);
    // Double-click restores the default too.
    await dragTo(zone, min);
    await expectSize(zone, min);
    await separator.dblclick();
    await expectSize(zone, DEFAULTS[zone]);
  }
});

test('the layout survives a restart and a session.open, under one localStorage key', async () => {
  test.setTimeout(150_000);
  const sessionDir = seedBundle(scratch, TRACKS);
  const userData = path.join(scratch, 'user-data');
  await launch(sessionDir, userData);
  await dragTo('left', 300);
  await expectSize('left', 300);
  await dragTo('lower', 200);
  await expectSize('lower', 200);
  await page.keyboard.press(TOGGLE_KEY.right);
  await expectButton('right', false);
  const before = { left: await sizeOf('left'), lower: await sizeOf('lower'), right: await visible('right') };

  await app!.close();
  app = undefined;
  await launch(sessionDir, userData);
  await expectSize('left', before.left);
  await expectSize('lower', before.lower);
  await expectButton('right', false);
  expect(await visible('right')).toBe(false);

  // Another session: the layout is the user's, not the session's.
  const otherScratch = path.join(scratch, 'other');
  fs.mkdirSync(otherScratch);
  const otherDir = seedBundle(otherScratch, [{ id: 'trk_other', name: 'Other' }]);
  const sessionId = await page.getByTestId('session-id').textContent();
  const engine = await engineClient(page);
  await engine.call('session.open', { path: path.join(otherDir, 'Untitled.siann') });
  engine.close();
  await expect(page.getByTestId('session-id')).not.toHaveText(sessionId ?? '');
  await expect(page.getByTestId('about-track-count')).toHaveText('1');
  await expectSize('left', before.left);
  await expectSize('lower', before.lower);
  expect(await visible('right')).toBe(false);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('siann.layout')));
  expect(keys).toEqual(['siann.layout.v1']);
});

test('no protocol request carries the layout, and layout changes make no revision', async () => {
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);
  // Collect every frame the renderer sends, from a fresh page load on.
  const frames: string[] = [];
  page.on('websocket', (socket) => socket.on('framesent', (frame) => frames.push(String(frame.payload))));
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('about-track-count')).toHaveText(String(TRACKS.length));
  expect(frames.some((f) => f.includes('"auth"')), 'the frames of the new page are collected').toBe(true);
  const revision = await page.getByTestId('revision').textContent();

  await dragTo('left', 320);
  await expectSize('left', 320);
  await dragTo('right', 40);
  await expectButton('right', false);
  await page.keyboard.press(`${MOD}+Alt+KeyP`);
  await expectButton('right', true);
  await page.keyboard.press('Alt+F3');
  await expectButton('lower', false);
  await page.keyboard.press('F3');
  await expectButton('lower', true);
  await page.getByTestId('separator-lower').dblclick();
  await expectSize('lower', DEFAULTS.lower);

  await expect(page.getByTestId('revision')).toHaveText(revision ?? '');
  const carrying = frames.filter((f) => LAYOUT_FIELDS.some((field) => f.includes(field)));
  expect(carrying).toEqual([]);
});

test('zone keys toggle their zones, nothing hides the project zone, Tab moves the focus frame, and typing in a field toggles nothing', async () => {
  test.setTimeout(120_000);
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);

  const press = async (key: string, zone: Zone, shown: boolean) => {
    await page.keyboard.press(key);
    await expectButton(zone, shown);
    await expect(page.getByTestId(`zone-project`)).toHaveAttribute('data-visible', 'true');
  };
  await press(`${MOD}+Alt+KeyL`, 'left', false);
  await press('Alt+KeyI', 'left', true);
  await press(`${MOD}+Alt+KeyE`, 'lower', false);
  await press(`${MOD}+Alt+KeyB`, 'lower', true);
  await press('Alt+F3', 'lower', false);
  await press('Alt+F3', 'lower', true);
  await press('F3', 'lower', false);
  await press('F3', 'lower', true);
  await press(`${MOD}+Alt+KeyR`, 'right', false);
  await press(`${MOD}+Alt+KeyP`, 'right', true);
  // Ctrl+Alt+P only shows the Plans tab: pressed again the zone stays shown.
  await press(`${MOD}+Alt+KeyP`, 'right', true);
  await press(`${MOD}+Alt+KeyR`, 'right', false);
  await press(`${MOD}+Alt+KeyR`, 'right', true);
  // So does the top bar's Plans button.
  for (let i = 0; i < 2; i += 1) {
    await page.getByTestId('plans-button').click();
    await expectButton('right', true);
  }
  await page.getByTestId('zone-project').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('zone-button-project')).toHaveCount(0);

  // Tab and Shift+Tab move the focus frame through the visible zones in order.
  const focused = () =>
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-zone][data-focused="true"]')].map((el) => el.dataset.zone));
  // The project zone's frame is the mockup's .arrange::after (m5-ui-port-cleanup),
  // shown while the zone has the focus; the other zones' is an outline.
  const frame = (zone: string) =>
    page.locator(`[data-zone="${zone}"]`).evaluate((el) => {
      const style = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      const border = after.display !== 'none' && after.content !== 'none' && after.borderTopStyle !== 'none' && parseFloat(after.borderTopWidth) > 0;
      return outline || border;
    });
  await page.getByTestId('zone-project').click({ position: { x: 5, y: 5 } });
  expect(await focused()).toEqual(['project']);
  expect(await frame('project')).toBe(true);
  // The focus frame is --focus, the primary text at 20 % (m5-ui-tokens-spacing).
  expect(await page.locator('[data-zone="project"]').evaluate((el) => getComputedStyle(el, '::after').borderTopColor)).toBe('rgba(232, 235, 241, 0.2)');
  // No second frame: the project zone's outline stays 0 wide.
  expect(await page.locator('[data-zone="project"]').evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth) || 0)).toBe(0);
  // The lower zone's tab row (.tabs) is --zone-tabs, 26 px; the right zone's
  // is the mockup's .p-head (--zone-head), since m5-ui-port-plans.
  const tabRows = await page.locator('.tabs').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height).filter((height) => height > 0));
  expect(tabRows.length).toBeGreaterThan(0);
  for (const height of tabRows) expect(height).toBe(26);
  expect(await frame('lower')).toBe(false);
  for (const zone of ['lower', 'right', 'left', 'project']) {
    await page.keyboard.press('Tab');
    expect(await focused()).toEqual([zone]);
    expect(await frame(zone)).toBe(true);
  }
  for (const zone of ['left', 'right', 'lower', 'project']) {
    await page.keyboard.press('Shift+Tab');
    expect(await focused()).toEqual([zone]);
  }
  // A hidden zone is skipped.
  await page.keyboard.press(`${MOD}+Alt+KeyL`);
  await expectButton('left', false);
  for (const zone of ['lower', 'right', 'project']) {
    await page.keyboard.press('Tab');
    expect(await focused()).toEqual([zone]);
  }
  await page.keyboard.press(`${MOD}+Alt+KeyL`);
  await expectButton('left', true);

  // A key typed into the plan note field toggles nothing.
  const agent = await agentFor(app!);
  const plan = await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: 'trk_kick', gainMilliDb: -3000 }] });
  await selectPlan(page, plan.hash as string);
  // The reason row opens with the first press of Reject (UI redesign 10.10, P1-13).
  await page.getByTestId('plan-reject').click();
  const note = page.getByTestId('plan-note');
  await expect(note).toBeFocused();
  await note.click();
  for (const key of [`${MOD}+Alt+KeyL`, 'Alt+KeyI', `${MOD}+Alt+KeyE`, 'Alt+F3', 'F3', `${MOD}+Alt+KeyR`, `${MOD}+Alt+KeyP`]) {
    await page.keyboard.press(key);
  }
  await note.pressSequentially('ok');
  await expect(note).toHaveValue('ok');
  for (const zone of ZONES) await expectButton(zone, true);
});

// Keyboard focus (UI redesign spec 2.1 and 3.6), by real key presses only:
// Tab from the page or a zone cycles the zones; Enter enters a zone; inside
// it Tab and Shift+Tab walk its controls and its divider and wrap at its
// ends; Escape returns to the zone; F6 and Shift+F6 cycle the zones from a
// control too. Every stop shows a focus ring.
test('the keyboard reaches each divider and the controls of a zone from the zone itself', async () => {
  test.setTimeout(120_000);
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);
  // 'connected' lands at authentication, before the sync that brings the
  // session's tracks: until their strips are in the lower zone, its Tab order
  // is only its divider and its tab.
  for (const track of TRACKS) await expect(page.getByTestId(`mute-${track.id}`)).toBeVisible();
  const ring = async () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const style = getComputedStyle(el);
      return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    });
  // The 2 px ring of a control and of a divider is --focus-ring, the primary
  // text at 55 %: it stays visible when the zone frame (--focus) is 20 %
  // (UI redesign 2.1, every stop shows a visible focus ring; 10.7, 4a).
  const RING = 'rgba(232, 235, 241, 0.55)';
  const ringColour = async () => page.evaluate(() => getComputedStyle(document.activeElement as HTMLElement).outlineColor);

  // From the page, Tab and Shift+Tab move between the zones themselves.
  expect(await active()).toBe('BODY');
  await page.keyboard.press('Tab');
  expect(await active()).toMatch(/^zone-(left|project|lower|right)$/);
  await focusZoneByKeys('lower');
  await page.keyboard.press('Tab');
  expect(await active()).toBe('zone-right');
  await page.keyboard.press('Shift+Tab');
  expect(await active()).toBe('zone-lower');
  expect(await ring()).toBe(true);

  // Enter, then Tab: the lower zone's controls, its divider among them.
  await page.keyboard.press('Enter');
  const seen: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    const id = (await active()) ?? '';
    expect(await focusInside('lower'), `${id} is in the lower zone`).toBe(true);
    expect(await ring(), `${id} shows its focus`).toBe(true);
    if (id !== 'zone-lower') expect(await ringColour(), `${id}'s ring is --focus-ring`).toBe(RING);
    if (seen.includes(id)) break;
    seen.push(id);
    await page.keyboard.press('Tab');
  }
  // Tab wrapped back to where it started, inside the zone.
  expect(await active()).toBe(seen[0]);
  for (const id of ['separator-lower', 'mute-trk_kick', 'solo-trk_kick', 'fader-trk_kick', 'mute-trk_bass']) {
    expect(seen, id).toContain(id);
  }
  // Shift+Tab from the first stop wraps to the last.
  await page.keyboard.press('Shift+Tab');
  expect(await active()).toBe(seen[seen.length - 1]);
  // Escape returns to the zone; F6 from a control moves to the next zone.
  await page.keyboard.press('Escape');
  expect(await active()).toBe('zone-lower');
  await page.keyboard.press('Enter');
  expect(await focusInside('lower')).toBe(true);
  await page.keyboard.press('F6');
  expect(await active()).toBe('zone-right');
  await page.keyboard.press('Shift+F6');
  expect(await active()).toBe('zone-lower');

  // Every divider is in its zone's Tab order.
  for (const zone of ZONES) {
    await tabInZoneTo(zone, `separator-${zone}`);
    expect(await ring(), `separator-${zone} shows its focus`).toBe(true);
    expect(await ringColour(), `separator-${zone}'s ring is --focus-ring`).toBe(RING);
    await expect(page.getByTestId(`zone-${zone}`)).toHaveAttribute('data-focused', 'true');
  }
});

// The licence line (UI redesign spec 2.1; AGPL section 13): in every locale,
// at 1440x900 and 1024x700, with the engine's real about (and the rest of the
// line padded as a long revision, session id or source URL would make it),
// the licence span is drawn whole inside the status bar's about button, the
// button's title is the whole line, and one click opens the About panel
// showing the whole line unclipped; Escape closes it.
test('the licence line stays visible at 1440x900 and 1024x700 in every locale, and the About panel is one click away', async () => {
  const sessionDir = seedBundle(scratch, TRACKS);
  await launch(sessionDir);
  const about = page.getByTestId('about');
  await expect(about).toContainText(/(A?GPL)-\d\.\d-or-later/);
  const license = (await page.locator('.about [data-testid="about-license"]').textContent()) ?? '';
  expect(license).toMatch(/^(A?GPL)-\d\.\d-or-later$/);
  const title = (await about.getAttribute('title')) ?? '';
  expect(title).toContain(license);
  expect(title).toContain('siann-engine');

  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    // Pads the rest of the line with a node React does not own.
    await page.locator('.about .about-summary').evaluate((el) => {
      if (el.querySelector('[data-pad]')) return;
      const pad = document.createElement('span');
      pad.dataset.pad = 'true';
      pad.textContent = ` ${'https://example.invalid/a-very-long-source-path/'.repeat(4)}`;
      el.appendChild(pad);
    });
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 700 },
    ]) {
      await resize(size);
      const where = `${locale} ${size.width}x${size.height}`;
      const boxes = await page.evaluate(() => {
        const rect = (selector: string) => {
          const r = document.querySelector(selector)!.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width };
        };
        const span = document.querySelector<HTMLElement>('.about [data-testid="about-license"]')!;
        return {
          button: rect('[data-testid=about]'),
          bar: rect('[data-testid=status-bar]'),
          license: rect('.about [data-testid="about-license"]'),
          clipped: span.scrollWidth > span.clientWidth,
          viewport: window.innerWidth,
        };
      });
      expect(boxes.license.width, where).toBeGreaterThan(0);
      expect(boxes.clipped, where).toBe(false);
      expect(boxes.license.left, where).toBeGreaterThanOrEqual(boxes.button.left - 0.5);
      expect(boxes.license.right, where).toBeLessThanOrEqual(boxes.button.right + 0.5);
      expect(boxes.button.right, where).toBeLessThanOrEqual(boxes.bar.right + 0.5);
      expect(boxes.bar.right, where).toBeLessThanOrEqual(boxes.viewport + 0.5);

      // One click away: the panel shows the whole line, nothing clipped.
      await about.click();
      const panel = page.getByTestId('about-panel');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(license);
      await expect(panel).toContainText('siann-engine');
      const fits = await panel.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const line = el.querySelector<HTMLElement>('[data-testid=about-panel-line]')!;
        return {
          inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
          lineFits: line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight + 1,
        };
      });
      expect(fits, where).toEqual({ inside: true, lineFits: true });
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }
  }
});

// The top bar in small windows (UI redesign spec 2.4 and 3.0; 11.1, the
// transport's decisions of 2026-12-22). The transport is not centred at any
// width: it follows the left group. Down to 1361 px the branch chip
// (m5b-ui-audition), the DSP load (m5b-ui-meter: the engine lists
// features.load) and the record options' toggles (m5c-ui-transport) are
// shown; from 1360 px down the toggles collapse into one button and the chip
// and the DSP load go; the Record button (m5b-ui-recording) stays at every
// width and takes its room from the session name; from 1100 px down the
// brand and the locator, tempo and signature displays go too (the Sig cell,
// m5b-ui-signature), and the session name shortens instead of going. There is
// no time cell at any width. The bar never overflows.
test('the top bar gives way at 1360, 1300 and 1100 px as spec 2.4 says', async () => {
  // A name a user would give: it is what shortens, at every width.
  const sessionDir = seedBundle(scratch, TRACKS, [], { name: 'Night Drive' });
  await launch(sessionDir);
  // Connected is not laid out yet: until engine.capabilities answers, the
  // transport is an empty placeholder (no data-testid) and the DSP load a
  // hold, and until the first sync there is no branch chip. measure() reads
  // them all, so the bar has them before the first resize.
  await expect(page.locator('.topbar .tb-left')).toBeVisible();
  await expect(page.getByTestId('transport')).toBeVisible();
  // Attached, not visible: at 1360 px and less the bar hides both.
  await expect(page.getByTestId('branch-chip')).toBeAttached();
  await expect(page.getByTestId('dsp-load')).toBeAttached();
  await expect(page.getByTestId('record-toggle-count-in')).toBeAttached();
  const HOLDS = ['[data-part=branch-chip]', '[data-part=dsp-load]'];
  const measure = () =>
    page.evaluate((holds) => {
      const bar = document.querySelector<HTMLElement>('[data-testid=top-bar]')!;
      const shown = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector);
        return !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      };
      const r = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const transport = r('[data-testid=transport]');
      const left = r('.topbar .tb-left');
      return {
        gapAfterLeft: transport.left - left.right,
        holds: holds.map(shown),
        toggles: shown('[data-testid=record-toggle-count-in]'),
        collapsed: shown('[data-testid=record-options-button]'),
        brand: shown('[data-part=brand]'),
        signature: shown('[data-part=display-signature]'),
        tempo: shown('[data-part=display-tempo]'),
        time: document.querySelectorAll('[data-part=display-time], [data-testid=position-secondary]').length,
        position: shown('[data-part=display-position]'),
        session: shown('[data-testid=session-name]'),
        record: shown('[data-part=transport-record]'),
        overflow: bar.scrollWidth - bar.clientWidth,
      };
    }, HOLDS);

  await resize({ width: 1440, height: 900 });
  let m = await measure();
  expect(m.gapAfterLeft, '1440: the transport follows the left group').toBeLessThanOrEqual(24);
  expect(m.holds, '1440: holds keep their space').toEqual([true, true]);
  expect([m.toggles, m.collapsed], '1440: the toggles').toEqual([true, false]);
  expect(m.record, '1440: Record').toBe(true);
  expect([m.brand, m.signature, m.tempo], '1440').toEqual([true, true, true]);
  expect(m.time, '1440: no time cell').toBe(0);

  await resize({ width: 1361, height: 800 });
  m = await measure();
  expect(m.holds, '1361: holds keep their space').toEqual([true, true]);
  expect([m.toggles, m.collapsed], '1361: the toggles').toEqual([true, false]);
  expect(m.gapAfterLeft, '1361').toBeLessThanOrEqual(24);
  // The DSP load as a button (m5c-ui-media-meter) takes the room the mockup's
  // span.dsp takes, its margin: the bar's budget at 1361 px holds a load of two
  // figures with the session's name at its least, and has nothing over for a
  // button's padding (a 13 % load collapsed the toggles when it had it).
  const dsp = await page.getByTestId('dsp-load').evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement('span');
    probe.className = 'dsp';
    el.parentElement!.append(probe);
    const mockup = Number.parseFloat(getComputedStyle(probe).marginRight);
    probe.remove();
    const around = ['marginLeft', 'marginRight', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const;
    return { around: around.reduce((sum, key) => sum + Number.parseFloat(style[key]), 0), mockup };
  });
  expect(dsp.mockup, 'the mockup\'s .dsp has its margin').toBeGreaterThan(0);
  expect(dsp.around, '1361: the DSP button takes the span\'s room').toBeCloseTo(dsp.mockup, 1);

  await resize({ width: 1360, height: 800 });
  m = await measure();
  expect(m.holds, '1360: chip and DSP load gone').toEqual([false, false]);
  expect([m.toggles, m.collapsed], '1360: the collapsed button').toEqual([false, true]);
  expect(m.record, '1360: Record').toBe(true);

  await resize({ width: 1301, height: 800 });
  m = await measure();
  expect(m.holds, '1301').toEqual([false, false]);
  expect(m.record, '1301: Record').toBe(true);

  await resize({ width: 1280, height: 800 });
  m = await measure();
  expect(m.holds, '1280: holds gone').toEqual([false, false]);
  expect(m.record, '1280: a working Record button is never hidden').toBe(true);
  expect(m.brand, '1280: brand stays').toBe(true);
  expect([m.signature, m.tempo], '1280: displays stay').toEqual([true, true]);
  // The transport follows the left group (the grid's gap only), not the centre.
  expect(m.gapAfterLeft, '1280: transport follows the left group').toBeLessThanOrEqual(24);
  expect(m.overflow, '1280').toBeLessThanOrEqual(0);

  await resize({ width: 1080, height: 700 });
  m = await measure();
  expect(m.holds, '1080').toEqual([false, false]);
  expect(m.record, '1080: Record stays').toBe(true);
  expect([m.brand, m.signature, m.tempo], '1080: brand and displays gone').toEqual([false, false, false]);
  expect([m.position, m.session], '1080: position and session name stay').toEqual([true, true]);
  expect(m.time, '1080: no time cell').toBe(0);
  expect(m.overflow, '1080').toBeLessThanOrEqual(0);
});

// m5c-ui-transport (acceptance 3; UI redesign 11.1, the transport's decisions
// of 2026-12-22): with every record option on and a session with locators,
// nothing in the top bar overlaps at 1440, 1361, 1360 and 1280 px in the
// three locales, with the position cell in either format (Bars+Beats, and the
// time after `.`, the clock 11.1 sends a user to now that the Time cell is
// gone; the wider time collapses the bar up to 1400 px, so 1401 and 1400
// too): the boxes of .tb-left, .transport and .tb-right, and of every
// visible child of the transport, do not intersect and lie inside the window.
// The session's name is what a user gives, not the seed's four letters: with
// "Night Drive" and with "Summer Tour Live Session 2026" the name is what
// gives way (2.4; 11.1, the top bar's order of 2026-12-22), down to
// --session-name-min-w, with its whole text in its tooltip; the chip's
// revision and the DSP load are figures and are never cut or covered (11.2),
// and the parts of the left and of the right group do not intersect either.
// The pseudo-locale (every English string 40 % longer) runs with the three:
// its bar does not hold the options beside the name's smallest width even at
// 1440 px, so the next steps of 2.4 come by what fits (data-tight on the bar:
// 1 is the 1360 px step, 2 the 1300 and 1100 px steps), and nothing overlaps
// there either. In the three real locales no step comes early: the name
// alone gives way above the breakpoint.
const SESSION_NAMES = ['I18n', 'Night Drive', 'Summer Tour Live Session 2026'] as const;
// --session-name-min-w (tokens.css): a name never shortens under this width.
const SESSION_NAME_MIN = 24;
for (const sessionName of SESSION_NAMES) {
test(`with every record option on and the session named "${sessionName}", nothing in the top bar overlaps at 1440, 1401, 1361, 1360 and 1280 px (and 1400 in the time) in four locales and both formats`, async () => {
  test.setTimeout(300_000);
  const sessionDir = seedBundle(scratch, TRACKS, [], { name: sessionName });
  await launch(sessionDir);
  await expect(page.getByTestId('record-toggle-count-in')).toBeAttached();
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(8 * 96000), right: String(12 * 96000) }] });
  await engine.call('transport.set_punch', { in: true, out: true });
  await engine.call('transport.set_preroll', { enabled: true, bars: 2 });
  await engine.call('transport.set_count_in', { enabled: true, bars: 2 });
  engine.close();
  await expect(page.getByTestId('locator-left')).not.toHaveText('–.–');
  await expect(page.getByTestId('record-toggle-punch-out')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('record-line')).toBeVisible();
  const failures: string[] = [];
  for (const format of ['bars', 'time'] as const) {
  if (format === 'time') {
    await resize({ width: 1440, height: 900 });
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.mouse.click(canvas.x + 20, canvas.y + canvas.height - 10);
    await expect(page.getByTestId('zone-project')).toHaveAttribute('data-focused', 'true');
    await page.keyboard.press('Period');
    await expect(page.getByTestId('position-display')).toHaveAttribute('data-primary', 'seconds');
    await expect(page.getByTestId('position-primary')).toHaveText(/^\d\d:\d\d:\d\d\.\d{3}$/);
  }
  for (const locale of ['en', 'zh-Hant', 'zh-Hans', 'pseudo'] as const) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    // The time is wider than bar.beat: its bar collapses up to 1400 px (11.1).
    const collapseAt = format === 'time' ? 1400 : 1360;
    for (const width of format === 'time' ? [1440, 1401, 1400, 1361, 1360, 1280] : [1440, 1401, 1361, 1360, 1280]) {
      await resize({ width, height: 900 });
      // The bar has fitted itself to this width (a frame, not a delay).
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const found = await page.evaluate(({ sessionName, nameMin }) => {
        type Box = { name: string; left: number; right: number; top: number; bottom: number };
        const out: string[] = [];
        const box = (el: Element, name: string): Box | null => {
          const style = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (style.display === 'none' || style.visibility === 'hidden' || r.width === 0 || el.classList.contains('visually-hidden')) return null;
          return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const label = (el: Element) => (el as HTMLElement).dataset.testid ?? (el as HTMLElement).dataset.part ?? el.className.toString();
        const overlap = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        const check = (boxes: Box[]) => {
          for (let i = 0; i < boxes.length; i++) {
            const a = boxes[i]!;
            if (a.left < -0.5 || a.right > window.innerWidth + 0.5) out.push(`${a.name} outside the window (${a.left.toFixed(1)}..${a.right.toFixed(1)})`);
            for (let j = i + 1; j < boxes.length; j++) if (overlap(a, boxes[j]!)) out.push(`${a.name} overlaps ${boxes[j]!.name}`);
          }
        };
        const groups = ['.topbar > .tb-left', '.topbar > .transport', '.topbar > .tb-right'].map((s) => box(document.querySelector(s)!, s)).filter((b): b is Box => b !== null);
        check(groups);
        const transport = document.querySelector('.topbar > .transport')!;
        check([...transport.children].map((el) => box(el, label(el))).filter((b): b is Box => b !== null));
        for (const group of transport.querySelectorAll('.tgroup, .lcd')) check([...group.children].map((el) => box(el, label(el))).filter((b): b is Box => b !== null));
        // The left group's parts and the right group's, each inside its group's box.
        for (const side of ['.topbar > .tb-left', '.topbar > .tb-right']) {
          const parent = box(document.querySelector(side)!, side);
          if (!parent) {
            out.push(`${side} has no width`);
            continue;
          }
          for (const el of document.querySelector(side)!.children) {
            const b = box(el, label(el));
            if (b && (b.left < parent.left - 0.5 || b.right > parent.right + 0.5)) out.push(`${b.name} outside ${side} by ${Math.max(parent.left - b.left, b.right - parent.right).toFixed(1)} px`);
          }
          // And clear of each other: the name ends before the chip, the DSP load before the zone buttons.
          check([...document.querySelector(side)!.children].map((el) => box(el, label(el))).filter((b): b is Box => b !== null));
        }
        const bar = document.querySelector<HTMLElement>('[data-testid=top-bar]')!;
        if (bar.scrollWidth > bar.clientWidth) out.push(`the bar overflows by ${bar.scrollWidth - bar.clientWidth} px`);
        // What gives way is the session's name, and nothing that carries a
        // figure: the text's own width against the box that shows it.
        const cut = (el: Element) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return { text: range.getBoundingClientRect().width, shown: el.getBoundingClientRect().width };
        };
        const session = document.querySelector<HTMLElement>('[data-testid=session-name]')!;
        // The saved dot (m5c-ui-start-projects) is shown: the edits above changed the session.
        if (session.dataset.unsaved !== 'true' || !session.querySelector('.dot')) out.push('the session shows no saved dot after an edit');
        const name = cut(session.querySelector(':scope > span')!);
        if (name.text > name.shown + 0.01) {
          // Changed since the save (the edits above), the tooltip holds the
          // saved state's words and the accessible name the whole name
          // (m5c-ui-start-projects); unchanged, the tooltip is the name.
          const whole = session.dataset.unsaved === 'true' ? session.getAttribute('aria-label') ?? '' : session.title;
          if (!whole.includes(sessionName)) out.push(`the shortened name's tooltip or label is ${JSON.stringify(whole)}`);
          if (name.shown < Math.min(name.text, nameMin) - 0.5) out.push(`the session's name is ${name.shown.toFixed(1)} px wide, under its smallest width`);
        }
        for (const el of document.querySelectorAll('[data-part=branch-chip] > span, [data-part=dsp-load] *')) {
          if (el.children.length > 0 || !el.textContent || el.getClientRects().length === 0) continue;
          const figure = cut(el);
          if (figure.text > figure.shown + 0.01) out.push(`"${el.textContent}" is cut: ${figure.text.toFixed(2)} > ${figure.shown.toFixed(2)}`);
        }
        // The chip's word is in the bar's budget at the mockup's width: no wider than the mockup's
        // "main", or the first step comes before 1360 px where the fonts lay out a pixel wider
        // (CI's Windows, 2026-12-25). The pseudo-locale pads it on purpose.
        const word = document.querySelector<HTMLElement>('[data-part=branch-chip][data-heard=main] > span:not(.num)');
        if (word && word.getClientRects().length > 0 && document.documentElement.dataset.locale !== 'pseudo') {
          const probe = document.createElement('span');
          probe.textContent = 'main';
          probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
          probe.style.font = getComputedStyle(word).font;
          probe.style.letterSpacing = getComputedStyle(word).letterSpacing;
          document.body.append(probe);
          const budget = probe.getBoundingClientRect().width;
          probe.remove();
          const wide = word.getBoundingClientRect().width;
          if (wide > budget + 0.01) out.push(`the chip's word "${word.textContent}" is ${wide.toFixed(2)} px wide, over the mockup's ${budget.toFixed(2)} px`);
        }
        const cell = document.querySelector("[data-part=display-position]")!.getBoundingClientRect().width;
        return { out, widths: [...groups.map((g) => `${g.name} ${(g.right - g.left).toFixed(1)}`), `position ${cell.toFixed(1)}`, `name ${name.shown.toFixed(1)} of ${name.text.toFixed(1)}`] };
      }, { sessionName, nameMin: SESSION_NAME_MIN });
      for (const entry of found.out) failures.push(`${format} ${locale} ${width}: ${entry} [${found.widths.join(', ')}]`);
      const toggles = await page.getByTestId('record-toggle-count-in').isVisible();
      const collapsed = await page.getByTestId('record-options-button').isVisible();
      const tight = await page.getByTestId('top-bar').getAttribute('data-tight');
      if (locale === 'pseudo') {
        // Too long for the options at 1440 px: the 1360 px step comes by what fits.
        expect([toggles, collapsed], `${format} pseudo ${width}: one of the toggles and the collapsed button`).toEqual(tight === null && width > collapseAt ? [true, false] : [false, true]);
        if (width === 1440) expect(tight, `${format} pseudo 1440: the options collapse, the displays stay`).toBe('1');
        expect(await page.locator('[data-part=display-time]').count(), `pseudo ${width}: no time cell`).toBe(0);
        continue;
      }
      expect(tight, `${format} ${locale} ${width}: the name gives way, no step comes early`).toBeNull();
      expect([toggles, collapsed], `${format} ${locale} ${width}: toggles, collapsed button`).toEqual(width > collapseAt ? [true, false] : [false, true]);
      if (width <= collapseAt) {
        await expect(page.getByTestId('branch-chip'), `${format} ${locale} ${width}: chip`).toBeHidden();
        await expect(page.getByTestId('dsp-load'), `${format} ${locale} ${width}: DSP load`).toBeHidden();
      } else {
        await expect(page.getByTestId('branch-chip'), `${format} ${locale} ${width}: chip`).toBeVisible();
        await expect(page.getByTestId('dsp-load'), `${format} ${locale} ${width}: DSP load`).toBeVisible();
      }
      expect(await page.locator('[data-part=display-time]').count(), `${locale} ${width}: no time cell`).toBe(0);
    }
  }
  }
  expect(failures).toEqual([]);
});
}

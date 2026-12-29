// Bus strips, send slots and output routing end to end (m5b-ui-sends-buses;
// UI redesign 3.4, 3.0, 3.6, 4.5 C5; 10.11, 25; docs/schemas/
// protocol-engine-v0.md, "Buses and sends"). Against the real engine with the
// fake device and a seeded one-second clip on Keys, played in a cycle over
// it, so the meters read while the tests act:
//
// (a) Add Bus from the application menu is one bus.add ("Bus 1"); a send from
//     the Sends rack's empty slot (its menu, m5c-ui-sends) is one send.add
//     post-fader at 0 dB; the bus
//     meter (bus:<id>) reads the track; the track fader lowered, it falls;
//     the send switched to pre, it reads again; the track routed to the bus
//     from the Routing rack's output menu is one track.set_output; Ctrl+Z
//     undoes each, one revision per step; the MixConsole's Add Bus button is
//     one bus.add, the new bus selected and scrolled into view.
// (b) Two buses, A to B: B's output menu shows A disabled with the reason
//     ("would loop back") and choosing it sends nothing; a second client that
//     closes the loop still gets routing_cycle from the engine, and B's
//     selector keeps its value.
// (c) Removing a bus with a send asks first, naming the track; one revision,
//     and one undo restores the bus, its send and the routing.
// (d) The send level (the Inspector's slot): a drag is one revision, Shift is
//     fine, Ctrl-click 0 dB; the bus pan is one gesture (m6a-ui-automation)
//     and one revision at release; the bus is renamed by a double-click on its name.
// (e) Every data-part id of the feature is in the window; with capabilities
//     without features.buses and features.sends (capabilities-reduced.json,
//     the override inserts.spec.ts uses) none of it is in the DOM, the Add Bus
//     button neither.
// (f) The strip's send slot (m5c-ui-sends): the on dot, the name and the
//     value, with no PRE / POST or Remove button; the name keeps its room;
//     a drag and Ctrl-click on it; on by the dot and Remove by the menu, one
//     revision each.
// (g) A bus strip's fader is one gesture on bus:<id> (gain) and one
//     revision; M and S one revision each; Escape clears the bus selection;
//     the Inspector's Out row (its output menu) routes the track to the bus.
// (h) SIANN_TEST_PLUGIN_CLAP: an insert on a bus strip is one
//     plugin.instantiate with its busId.
// (i) While a proposal is heard (the edit guard, 4.5 C5): Add Bus and Remove
//     Bus in the menu, the bus strip's M, S and rename, the send slots'
//     buttons and empty slot, the output selectors and the Out row are
//     disabled with the reason; the bus fader, the bus pan and the send
//     level are gestures and go onto the branch.
// (j) The removal's confirmation acts on what it showed (security review):
//     a track routed to the bus while it is open makes Remove ask again,
//     naming the track, with no revision; a proposal heard before Remove
//     closes it with no revision.
// (k) From an empty project (m5c-ui-sends): the empty send slot opens a menu
//     at the slot whose only item adds a bus and sends to it, one
//     command.execute and one revision; the new bus's name is then being
//     edited; one Ctrl+Z removes both. With two buses the menu lists them in
//     busOrder and the add item last, and the keys move, choose and close.
// (l) The send's value is shown at rest and follows a drag, a typed value and
//     the arrow keys; a right-click or Shift+F10 opens the send's menu, whose
//     on and off, pre and post, 0 dB and Remove are one revision each; Delete
//     on the focused slot removes the send.
//
// Waits are Playwright condition waits; none sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { translator } from '../../src/renderer/i18n/t';
import { formatDb } from '../../src/renderer/format';
import { sendValueText } from '../../src/renderer/mixer/send-menu';
import { engineClient, type EngineClient } from './support/engine-client';
import { agentFor, APP_DIR, launchApp, openSection, seedBundle, selectPlan } from './support/seed';

const t = translator('en');
const PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;

const KEYS = 'trk_keys';
const PAD = 'trk_pad';
const FIXTURES = path.join(APP_DIR, 'test', 'unit', 'fixtures');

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

async function launch(env: Record<string, string> = {}, tracks: ReadonlyArray<{ id: string; name: string }> = [{ id: KEYS, name: 'Keys' }, { id: PAD, name: 'Pad' }]): Promise<void> {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-buses-'));
  const sessionDir = seedBundle(scratch, tracks, tracks.some((t) => t.id === KEYS) ? [{ id: 'clp_keys', trackId: KEYS, at: 0 }] : []);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true, env });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId(`mixer-strip-${KEYS}`)).toBeVisible();
  client = await engineClient(page);
}

async function revisions(): Promise<number> {
  return (await client!.call('session.inspect')).revisions as number;
}

async function entity(ref: string): Promise<Record<string, unknown> | null> {
  const fetched = (await client!.call('session.fetch', { refs: [ref] })) as { entities: Array<{ entity?: Record<string, unknown>; missing?: true }> };
  return fetched.entities[0]?.entity ?? null;
}

async function busIds(): Promise<string[]> {
  return ((await entity('root:root'))?.busOrder as string[] | undefined) ?? [];
}

async function clickMenu(id: string): Promise<void> {
  await expect.poll(() => app!.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()?.getMenuItemById(itemId)?.enabled ?? null, id)).toBe(true);
  await app!.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()!.getMenuItemById(itemId)!.click(), id);
}

async function meterPeak(ref: string): Promise<number> {
  return page.evaluate((r) => (window as unknown as { __siannMeters?: { read(ref: string): { peak: number } | null } }).__siannMeters?.read(r)?.peak ?? 0, ref);
}

// The clip in a cycle over its second, playing.
async function play(): Promise<void> {
  await client!.call('command.execute', { commands: [{ op: 'session.set_locators', left: '0', right: '48000' }] });
  await client!.call('transport.set_cycle', { enabled: true });
  await client!.call('transport.play');
}

// One user action and the one revision it makes.
async function oneRevision(action: () => Promise<void>): Promise<void> {
  const before = await revisions();
  await action();
  await expect.poll(() => revisions()).toBe(before + 1);
}

async function undo(): Promise<void> {
  await oneRevision(async () => {
    await page.getByTestId('mixer').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('ControlOrMeta+KeyZ');
  });
}

const rackSwitch = (rack: 'routing' | 'inserts' | 'sends') => page.locator('[data-part="mixer-racks"]').getByTestId(`rack-${rack}`);
const busStrip = (id: string) => page.getByTestId(`mixer-strip-bus-${id}`);

async function addBusFromMenu(): Promise<string> {
  const before = await busIds();
  await oneRevision(() => clickMenu('mixer.bus.add'));
  const after = await busIds();
  const id = after.find((b) => !before.includes(b))!;
  await expect(busStrip(id)).toBeVisible();
  return id;
}

async function addSend(trackId: string, busName: string): Promise<string> {
  // The layout keeps the lit switch between launches; a lit switch pressed turns it off.
  if ((await rackSwitch('sends').getAttribute('aria-pressed')) !== 'true') await rackSwitch('sends').click();
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  await oneRevision(async () => {
    await page.getByTestId(`mixer-strip-${trackId}`).locator('.ins[data-rack="sends"] .slot.empty').first().click();
    const menu = page.getByTestId('send-menu');
    await expect(menu).toBeVisible();
    await menu.locator('[data-testid^="send-menu-bus-"]', { hasText: busName }).click();
    await expect(menu).toHaveCount(0);
  });
  const sends = ((await entity(`track:${trackId}`))?.sends as string[] | undefined) ?? [];
  return sends.at(-1)!;
}

// The output menu of a selector (a strip's Routing rack, the Inspector's Out row): opened, then a choice.
async function chooseOutput(opener: Locator, busId: string | null): Promise<void> {
  await opener.click();
  const menu = page.getByTestId('output-menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId(busId === null ? 'output-menu-master' : `output-menu-${busId}`).click();
  await expect(menu).toHaveCount(0);
}

// A send's menu, opened by a right-click on its name.
async function sendMenu(sendId: string): Promise<Locator> {
  await page.getByTestId(`send-level-${sendId}`).click({ button: 'right' });
  const menu = page.getByTestId('send-options-menu');
  await expect(menu).toBeVisible();
  return menu;
}

type Sent = Array<{ method: string; params: Record<string, unknown> }>;
async function sentRequests(): Promise<Sent> {
  return page.evaluate(() => (window as unknown as { __siannClient: { sent(): Sent } }).__siannClient.sent());
}

// The Add Bus button before the master: one bus.add; the new bus.
async function addBusFromButton(): Promise<string> {
  const before = await busIds();
  await oneRevision(() => page.getByTestId('mixer-add-bus').click());
  const id = (await busIds()).find((b) => !before.includes(b))!;
  await expect(busStrip(id)).toBeVisible();
  return id;
}

test('(a) a bus from the menu, a post-fader send, the bus meter following the fader, pre, routing, and undo of each', async () => {
  await launch();
  // The clip plays in a cycle (its locators are the one revision before the test's own).
  await play();
  // Add Bus: one bus.add named Bus 1; the strip stands after the tracks, before the master.
  const bus = await addBusFromMenu();
  expect((await entity(`bus:${bus}`))?.name).toBe('Bus 1');
  const order = await page.locator('[data-testid^="mixer-strip-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
  expect(order).toEqual([`mixer-strip-${KEYS}`, `mixer-strip-${PAD}`, `mixer-strip-bus-${bus}`, 'mixer-strip-master']);
  await expect(busStrip(bus).locator('.nametag')).toHaveText('Bus 1');

  // A send: post-fader at 0 dB.
  const sendId = await addSend(KEYS, 'Bus 1');
  expect(await entity(`send:${sendId}`)).toMatchObject({ trackId: KEYS, busId: bus, levelMilliDb: 0, pre: false, enabled: true });
  await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText('0.0');

  // The bus meter reads the track; the track fader lowered, it falls.
  await expect.poll(() => meterPeak(`bus:${bus}`), { timeout: 10_000 }).toBeGreaterThan(0.2);
  await oneRevision(async () => {
    await page.getByTestId(`fader-value-${KEYS}`).dblclick();
    await page.getByTestId(`gain-input-${KEYS}`).fill('-40');
    await page.getByTestId(`gain-input-${KEYS}`).press('Enter');
  });
  await expect.poll(() => meterPeak(`bus:${bus}`), { timeout: 10_000 }).toBeLessThan(0.05);

  // Pre-fader (the send's menu, as on the strip and in the Inspector since m5c-ui-channel-inspector): the bus reads the track before its fader again.
  const options = await sendMenu(sendId);
  await oneRevision(() => options.getByTestId('send-options-pre').click());
  expect(await entity(`send:${sendId}`)).toMatchObject({ pre: true });
  await page.getByTestId(`track-header-${KEYS}`).click();
  await expect(page.getByTestId(`islot-send-pre-${sendId}`)).toHaveCount(0);
  // The Inspector writes the value whole, with its unit (11.1 (h)); the strip keeps the short form.
  await expect(page.getByTestId(`islot-send-value-${sendId}`)).toHaveText(`${t('send.preMark')} 0.0 dB`);
  await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText(`${t('send.preMark')}0.0`);
  await expect.poll(() => meterPeak(`bus:${bus}`), { timeout: 10_000 }).toBeGreaterThan(0.2);

  // Route Pad to the bus from the Routing rack.
  // Two racks at most (m5c-ui-mixconsole): Routing lit drops the earliest, Inserts; Sends stays.
  await rackSwitch('routing').click();
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'false');
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  const selector = page.getByTestId(`output-${PAD}`);
  await expect(page.getByTestId(`mixer-strip-${PAD}`).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Master');
  await oneRevision(() => chooseOutput(selector, bus));
  expect((await entity(`track:${PAD}`))?.output).toEqual({ busId: bus });
  await expect(page.getByTestId(`mixer-strip-${PAD}`).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Bus 1');

  // Ctrl+Z undoes each, one revision per step, newest first.
  await undo();
  expect((await entity(`track:${PAD}`))?.output).toBeUndefined();
  await expect(page.getByTestId(`mixer-strip-${PAD}`).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Master');
  await undo();
  expect((await entity(`send:${sendId}`))?.pre).toBe(false);
  await undo();
  expect((await entity(`track:${KEYS}`))?.gainMilliDb).toBe(0);
  await undo();
  expect(await entity(`send:${sendId}`)).toBeNull();
  await undo();
  expect(await busIds()).toEqual([]);
  await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(0);

  // The MixConsole's Add Bus button, before the master: one bus.add, the new bus selected and in view.
  // The scroller's strips, then the pinned master (m5c-ui-mixconsole).
  const order2 = await page.locator('[data-testid="mixer-scroll"] > *, [data-testid="mixer"] > *').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')).filter((id) => id && !['mixer-scroll', 'mixer-meters', 'master-meters'].includes(id)));
  expect(order2.slice(0, 4)).toEqual([`mixer-strip-${KEYS}`, `mixer-strip-${PAD}`, 'mixer-add-bus', 'mixer-strip-master']);
  const added = await addBusFromButton();
  expect((await entity(`bus:${added}`))?.name).toBe('Bus 1');
  await expect(busStrip(added).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  await expect(busStrip(added)).toBeInViewport();
  const busAdds = (await sentRequests()).filter((r) => r.method === 'command.execute' && (r.params.commands as Array<{ op: string }>).some((c) => c.op === 'bus.add'));
  expect(busAdds.at(-1)!.params.commands).toEqual([{ op: 'bus.add', busId: added, name: 'Bus 1' }]);
});

test('(b) a bus whose output reaches this bus is disabled in its output menu with the reason; the engine still refuses a loop with routing_cycle', async () => {
  await launch();
  const a = await addBusFromMenu();
  const b = await addBusFromMenu();
  await expect(busStrip(b).locator('.nametag')).toHaveText('Bus 2');
  await rackSwitch('routing').click();
  // A to B.
  await oneRevision(() => chooseOutput(page.getByTestId(`output-${a}`), b));
  expect((await entity(`bus:${a}`))?.output).toEqual({ busId: b });
  await expect(busStrip(a).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Bus 2');
  // B's output menu: the master checked, A disabled with the reason; choosing it sends nothing.
  const before = await revisions();
  const sentBefore = (await sentRequests()).length;
  const opener = page.getByTestId(`output-${b}`);
  await opener.click();
  const menu = page.getByTestId('output-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('output-menu-master')).toHaveAttribute('aria-checked', 'true');
  const looping = menu.getByTestId(`output-menu-${a}`);
  await expect(looping).toBeDisabled();
  const reason = t('routing.loop', { bus: 'Bus 1', target: 'Bus 2' });
  await expect(looping.locator('small')).toHaveText(reason);
  await expect(looping).toHaveAccessibleDescription(reason);
  await looping.click({ force: true });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await revisions()).toBe(before);
  expect((await sentRequests()).slice(sentBefore).filter((r) => r.method === 'command.execute')).toEqual([]);
  // A second client that tries to close the loop is refused by the engine; B keeps the master.
  expect(await client!.refused('command.execute', { commands: [{ op: 'bus.set_output', busId: b, output: { busId: a } }] })).toBe('routing_cycle');
  await expect(busStrip(b).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Master');
  await expect(page.getByTestId(`output-refusal-${b}`)).toHaveCount(0);
  expect(await revisions()).toBe(before);
  expect((await entity(`bus:${b}`))?.output).toBeUndefined();
});

test('(c) removing a bus with a send asks, naming the track; one revision; one undo restores the bus, its send and the routing', async () => {
  await launch();
  const bus = await addBusFromMenu();
  const sendId = await addSend(KEYS, 'Bus 1');
  await expect(page.getByTestId(`send-${sendId}`)).toBeVisible();
  await client!.call('command.execute', { commands: [{ op: 'track.set_output', trackId: PAD, output: { busId: bus } }] });
  // The confirmation reads its summary from the window's snapshot when it
  // opens (a later change is caught by the recheck on Remove, #172): the
  // window shows Pad routed to the bus before the menu item is clicked, or the
  // dialog names Keys alone.
  await rackSwitch('routing').click();
  await expect(page.getByTestId(`mixer-strip-${PAD}`).locator('.ins[data-rack="routing"] .slot-name')).toHaveText('Bus 1');
  // Remove Bus acts on the selected bus; Add Bus selected the bus it added (m5c-ui-sends), so it is enabled.
  await expect(busStrip(bus)).toHaveClass(/\bsel\b/);
  await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('mixer.bus.remove')?.enabled ?? null)).toBe(true);
  await busStrip(bus).locator('.scale').click();
  await expect(busStrip(bus)).toHaveClass(/\bsel\b/);
  await expect(busStrip(bus).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  const before = await revisions();
  await clickMenu('mixer.bus.remove');
  const dialog = page.locator('dialog[open][data-testid="confirm-dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Keys');
  await expect(dialog).toContainText('Pad');
  expect(await revisions()).toBe(before, 'nothing before the confirmation');
  await dialog.getByTestId('confirm-ok').click();
  await expect.poll(() => revisions()).toBe(before + 1);
  await expect(busStrip(bus)).toHaveCount(0);
  expect(await entity(`send:${sendId}`)).toBeNull();
  // One undo: the bus, the send and the output are back.
  await undo();
  await expect(busStrip(bus)).toBeVisible();
  expect(await entity(`send:${sendId}`)).toMatchObject({ trackId: KEYS, busId: bus });
  expect((await entity(`track:${PAD}`))?.output).toEqual({ busId: bus });
  // Selecting a track clears the bus selection.
  await busStrip(bus).locator('.scale').click();
  await expect(busStrip(bus)).toHaveClass(/\bsel\b/);
  await page.getByTestId(`track-header-${KEYS}`).click();
  await expect(busStrip(bus)).not.toHaveClass(/\bsel\b/);
});

test('(j) Remove rechecks the summary, the edit guard and the session before it sends', async () => {
  await launch();
  const bus = await addBusFromMenu();
  await addSend(KEYS, 'Bus 1');
  const dialog = page.locator('dialog[open][data-testid="confirm-dialog"]');
  const ask = async () => {
    await busStrip(bus).locator('.scale').click();
    await expect(busStrip(bus)).toHaveClass(/\bsel\b/);
    await clickMenu('mixer.bus.remove');
    await expect(dialog).toBeVisible();
  };

  // A track routed to the bus while the dialog is open: asked again, naming it.
  await ask();
  await expect(dialog).toContainText('Keys');
  await expect(dialog).not.toContainText('Pad');
  await client!.call('command.execute', { commands: [{ op: 'track.set_output', trackId: PAD, output: { busId: bus } }] });
  const before = await revisions();
  await dialog.getByTestId('confirm-ok').click();
  await expect(dialog).toContainText('Pad');
  await expect(dialog.getByTestId('confirm-cancel')).toBeFocused();
  expect(await revisions()).toBe(before, 'a changed summary sends nothing');
  expect(await busIds()).toEqual([bus]);
  // Confirmed again, as now shown: one revision.
  await dialog.getByTestId('confirm-ok').click();
  await expect.poll(() => revisions()).toBe(before + 1);
  await expect(dialog).toHaveCount(0);
  expect(await busIds()).toEqual([]);
  await undo();
  await expect(busStrip(bus)).toBeVisible();

  // A proposal heard while the dialog is open: Remove closes it and sends nothing.
  const watcher = await engineClient(page, { events: true });
  try {
    const agent = await agentFor(app!);
    const hash = (await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: KEYS, gainMilliDb: -6000 }] })).hash as string;
    await selectPlan(page, hash);
    // A proposal branch, as an agent opens one (the card's B plays a preview since m5c-ui-plans).
    await watcher.call('plan.approve', { plan: hash });
    const branch = (await watcher.call('plan.propose', { plan: hash })).branch as string;
    await watcher.call('audition.hear', { side: branch });
    await expect(page.getByTestId('shell')).toHaveAttribute('data-hearing', 'proposal');
    await watcher.call('audition.hear', { side: 'main' });
    await expect(page.getByTestId('shell')).not.toHaveAttribute('data-hearing', 'proposal');
    await ask();
    await watcher.call('audition.hear', { side: branch });
    await expect(page.getByTestId('shell')).toHaveAttribute('data-hearing', 'proposal');
    const held = await revisions();
    await dialog.getByTestId('confirm-ok').click();
    await expect(dialog).toHaveCount(0);
    expect(await revisions()).toBe(held, 'a structural edit is held while a proposal is heard');
    expect(await busIds()).toEqual([bus]);
    await watcher.call('audition.hear', { side: 'main' });
    await expect(page.getByTestId('shell')).not.toHaveAttribute('data-hearing', 'proposal');
  } finally {
    watcher.close();
  }
});

// The centre of a control a raw mouse gesture starts on, read once the control
// is scrolled into view, visible and stable (Playwright's actionability checks
// for hover) and hovered, so a section laid out late, a scroll or the hover
// state cannot move it between the read and the press.
async function centreOf(control: Locator): Promise<{ x: number; y: number }> {
  await control.hover();
  const box = (await control.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function dragBy(control: Locator, dx: number, shift = false): Promise<void> {
  const { x, y } = await centreOf(control);
  await page.mouse.move(x, y);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('(d) the send level is one revision per drag, Shift fine, Ctrl-click 0 dB; the bus pan is one gesture and one revision at release; rename', async () => {
  await launch();
  const bus = await addBusFromMenu();
  const sendId = await addSend(KEYS, 'Bus 1');
  await page.getByTestId(`track-header-${KEYS}`).click();
  const level = page.locator('[data-part="inspector-sends"]').getByTestId(`islot-send-level-${sendId}`);
  await expect(level).toHaveAttribute('aria-valuetext', '0.0 dB');
  // A drag to the left: one revision, a lower level.
  await oneRevision(() => dragBy(level, -60));
  const coarse = (await entity(`send:${sendId}`))!.levelMilliDb as number;
  expect(coarse).toBeLessThan(0);
  await expect(level).not.toHaveAttribute('aria-valuetext', '0.0 dB');
  // Ctrl-click: 0 dB, one revision.
  await oneRevision(async () => {
    await page.keyboard.down('Control');
    await level.click();
    await page.keyboard.up('Control');
  });
  expect((await entity(`send:${sendId}`))!.levelMilliDb).toBe(0);
  // Shift: the same drag moves a tenth as far.
  await oneRevision(() => dragBy(level, -60, true));
  const fine = (await entity(`send:${sendId}`))!.levelMilliDb as number;
  expect(fine).toBeLessThan(0);
  expect(fine).toBeGreaterThan(coarse);

  // The bus pan: a gesture on bus:<id> since m6a-ui-automation, one revision at release.
  const knob = page.getByTestId(`pan-${bus}`);
  const centre = await centreOf(knob);
  const before = await revisions();
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x - 30, centre.y, { steps: 5 });
  expect(await revisions()).toBe(before, 'no revision while held');
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await entity(`bus:${bus}`))!.pan as number).toBeLessThan(0);
  const sent = await page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string; params: Record<string, unknown> }> } }).__siannClient.sent());
  expect(sent.filter((r) => r.method === 'gesture.begin' && (r.params.target as { ref: string }).ref === `bus:${bus}` && (r.params.target as { param: string }).param === 'pan')).toHaveLength(1);

  // Rename by a double-click on the name tag: Enter commits one bus.rename; an unchanged name sends nothing.
  await oneRevision(async () => {
    await page.getByTestId(`strip-name-${bus}`).dblclick();
    await page.getByTestId(`bus-rename-${bus}`).fill('Verb');
    await page.getByTestId(`bus-rename-${bus}`).press('Enter');
  });
  await expect(page.getByTestId(`strip-name-${bus}`)).toHaveText('Verb');
  const unchanged = await revisions();
  await page.getByTestId(`strip-name-${bus}`).dblclick();
  await page.getByTestId(`bus-rename-${bus}`).press('Enter');
  await expect(page.getByTestId(`bus-rename-${bus}`)).toHaveCount(0);
  expect(await revisions()).toBe(unchanged);
});

test('(e) every data-part id of the feature is in the window; reduced capabilities have none of it', async () => {
  await launch();
  await page.getByTestId(`track-header-${KEYS}`).click();
  for (const id of ['inspector-routing', 'inspector-sends', 'mixer-racks']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(1);
  await expect(page.getByTestId('rack-routing')).toHaveText('Routing');
  await expect(page.getByTestId('rack-sends')).toHaveText('Sends');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-out-row')).toBeVisible();
  // The Sends section has no empty slot; its head's + adds (m5c-ui-channel-inspector).
  await expect(page.locator('[data-part="inspector-sends"] .islot.empty')).toHaveCount(0);
  await expect(page.getByTestId('inspector-sends-add')).toBeVisible();
  await expect(page.getByTestId('mixer-add-bus')).toBeVisible();
  await app!.close();
  app = undefined;
  fs.rmSync(scratch, { recursive: true, force: true });

  await launch({ SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-reduced.json') });
  await page.getByTestId(`track-header-${KEYS}`).click();
  for (const id of ['inspector-routing', 'inspector-sends']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(0);
  await expect(page.locator('[data-testid^="rack-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="output-"], [data-testid^="send-"], [data-testid^="islot-send-"]')).toHaveCount(0);
  await expect(page.getByTestId('inspector-out-row')).toHaveCount(0);
  await expect(page.getByTestId('mixer-add-bus')).toHaveCount(0);
  expect(await app!.evaluate(({ Menu }) => [Menu.getApplicationMenu()?.getMenuItemById('mixer.bus.add') ?? null, Menu.getApplicationMenu()?.getMenuItemById('mixer.bus.remove') ?? null])).toEqual([null, null]);
  // Left out, taking no space (11.2, m5c-ui-channel-inspector).
  await expect(page.locator('.inspector-hold')).toHaveCount(0);
});

// A send in the strip's 80 px slot, en and zh-TW measured by i18n-fit.spec.ts:
// the on dot, the name (the level control) and the value; the name keeps a
// usable width beside the value.
async function levelWidth(sendId: string): Promise<number> {
  return page.getByTestId(`send-level-${sendId}`).evaluate((el) => el.getBoundingClientRect().width);
}

test('(f) the strip\'s send slot: the dot, the name and the value; the name keeps its room; drag and Ctrl-click; on by the dot, Remove by the menu', async () => {
  await launch();
  const bus = await addBusFromMenu();
  const sendId = await addSend(KEYS, 'Bus 1');
  const slot = page.getByTestId(`send-${sendId}`);
  const level = page.getByTestId(`send-level-${sendId}`);
  await page.mouse.move(1, 1);
  const slotWidth = await slot.evaluate((el) => el.getBoundingClientRect().width);
  expect(await levelWidth(sendId), 'the name beside the value').toBeGreaterThan(slotWidth / 3);
  await expect(level).toHaveText('Bus 1');
  await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText('0.0');
  // No PRE / POST and no Remove button in the strip's slot, hovered or not.
  await slot.hover();
  await expect(slot.locator('button')).toHaveCount(1);
  await expect(page.getByTestId(`send-pre-${sendId}`)).toHaveCount(0);
  await expect(page.getByTestId(`send-remove-${sendId}`)).toHaveCount(0);
  // A drag on the strip's name is one revision.
  await oneRevision(() => dragBy(level, -40));
  expect((await entity(`send:${sendId}`))!.levelMilliDb as number).toBeLessThan(0);
  // Ctrl-click: 0 dB.
  await oneRevision(async () => {
    await page.keyboard.down('Control');
    await level.click();
    await page.keyboard.up('Control');
  });
  expect((await entity(`send:${sendId}`))!.levelMilliDb).toBe(0);
  // The dot: one send.set_enabled.
  await oneRevision(() => page.getByTestId(`send-on-${sendId}`).click());
  expect((await entity(`send:${sendId}`))!.enabled).toBe(false);
  await expect(page.getByTestId(`send-on-${sendId}`)).toHaveAttribute('aria-pressed', 'false');
  await expect(slot).toHaveClass(/\boff\b/);
  // Remove from the send's menu: one send.remove; the rack has two empty slots again.
  const menu = await sendMenu(sendId);
  await oneRevision(() => menu.getByTestId('send-options-remove').click());
  expect(await entity(`send:${sendId}`)).toBeNull();
  await expect(page.getByTestId(`mixer-strip-${KEYS}`).locator('.ins[data-rack="sends"] .slot.empty')).toHaveCount(2);
  expect((await entity(`bus:${bus}`))?.name).toBe('Bus 1');
});

// The review of wave 5 (2026-12-28): a pre-fader send to "Delay Throw" read
// "De… 前-12". The bus's name is what the slot is for: it stays whole while
// it fits beside the dot, and the pre mark and then the level give way,
// each whole (never a cut figure); the slot's tooltip keeps all three.
test('(m) in a strip\'s send slot the pre mark and the level give way before the bus\'s name does, each whole', async () => {
  await launch();
  const bus = await addBusFromMenu();
  const sendId = await addSend(KEYS, 'Bus 1');
  const slot = page.getByTestId(`send-${sendId}`);
  const pieces = () =>
    slot.evaluate((el) => {
      const name = el.querySelector<HTMLElement>('.n')!;
      const value = el.querySelector<HTMLElement>('.v')!;
      const box = value.getBoundingClientRect();
      // Each piece of the value (the pre mark, the level) is whole inside the value's box, or outside it.
      const state = (rect: DOMRect) => (rect.width === 0 ? 'none' : rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 && rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5 ? 'whole' : rect.top >= box.bottom - 0.5 || rect.right <= box.left + 0.5 || rect.left >= box.right - 0.5 ? 'gone' : 'cut');
      const pre = value.querySelector<HTMLElement>('.pre');
      const range = document.createRange();
      range.selectNodeContents([...value.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!);
      return { nameCut: name.scrollWidth > name.clientWidth, inSlot: name.getBoundingClientRect().right <= el.getBoundingClientRect().right, pre: pre ? state(pre.getBoundingClientRect()) : 'none', level: state(range.getBoundingClientRect()), preBeforeLevel: pre ? pre.getBoundingClientRect().left < range.getBoundingClientRect().left : null };
    });
  const set = async (commands: Array<Record<string, unknown>>) => {
    await oneRevision(async () => void (await client!.call('command.execute', { commands })));
  };
  // A short name: the name, the pre mark and the level, in that order.
  await set([{ op: 'bus.rename', busId: bus, name: 'FX' }]);
  await set([{ op: 'send.set_pre', sendId, pre: true }]);
  await set([{ op: 'send.set_level', sendId, levelMilliDb: -12000 }]);
  await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText(`${t('send.preMark')}${sendValueText(-12000)}`);
  expect(await pieces()).toEqual({ nameCut: false, inSlot: true, pre: 'whole', level: 'whole', preBeforeLevel: true });
  // A longer name stays whole; whatever of the value has no room beside it is gone, whole, the pre mark first.
  await set([{ op: 'bus.rename', busId: bus, name: 'Drum Bus' }]);
  await expect(page.getByTestId(`send-level-${sendId}`)).toHaveText('Drum Bus');
  const tight = await pieces();
  expect([tight.nameCut, tight.inSlot]).toEqual([false, true]);
  expect(['whole', 'gone']).toContain(tight.pre);
  expect(['whole', 'gone']).toContain(tight.level);
  if (tight.pre === 'whole') expect(tight.level).toBe('whole');
  expect(tight.pre === 'gone' || tight.level === 'gone', 'the 80 px slot cannot hold all three').toBe(true);
  // The review's name is wider than the slot: it takes the slot's whole
  // width beside the dot and shortens with an ellipsis inside it, the value gone.
  const nameWidth = () => page.getByTestId(`send-level-${sendId}`).evaluate((el) => el.getBoundingClientRect().width);
  const before = await nameWidth();
  await set([{ op: 'bus.rename', busId: bus, name: 'Delay Throw' }]);
  await expect(page.getByTestId(`send-level-${sendId}`)).toHaveText('Delay Throw');
  expect(await pieces()).toMatchObject({ inSlot: true, pre: 'gone', level: 'gone' });
  expect(await nameWidth()).toBeGreaterThanOrEqual(before);
  await expect(slot).toHaveAttribute('title', `Delay Throw · ${formatDb(-12000)} · ${t('send.pre')}`);
  await set([{ op: 'bus.rename', busId: bus, name: 'Delay Throw for the last chorus' }]);
  await expect(page.getByTestId(`send-level-${sendId}`)).toHaveText('Delay Throw for the last chorus');
  expect(await pieces()).toMatchObject({ nameCut: true, inSlot: true, pre: 'gone', level: 'gone' });
});

test('(g) a bus strip: the fader is one bus gain gesture, M and S one revision each; Escape clears the selection; the Inspector\'s Out row routes the track', async () => {
  await launch();
  const bus = await addBusFromMenu();
  // The fader: one gesture on bus:<id> (gain), one revision.
  const cap = page.getByTestId(`fader-${bus}`).locator('[data-part-of="cap"]');
  const centre = await centreOf(cap);
  await oneRevision(async () => {
    await page.mouse.move(centre.x, centre.y);
    await page.mouse.down();
    await page.mouse.move(centre.x, centre.y + 40, { steps: 5 });
    await page.mouse.up();
  });
  expect((await entity(`bus:${bus}`))!.gainMilliDb as number).toBeLessThan(0);
  const sent = await page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string; params: Record<string, unknown> }> } }).__siannClient.sent());
  const begins = sent.filter((r) => r.method === 'gesture.begin' && (r.params.target as { ref: string }).ref === `bus:${bus}`);
  expect(begins.map((r) => (r.params.target as { param: string }).param)).toEqual(['gain']);
  // M and S: one revision each.
  for (const [id, field] of [[`mute-${bus}`, 'mute'], [`solo-${bus}`, 'solo']] as const) {
    await oneRevision(() => page.getByTestId(id).click());
    await expect(page.getByTestId(id)).toHaveAttribute('aria-pressed', 'true');
    expect((await entity(`bus:${bus}`))![field], field).toBe(true);
  }
  await expect(busStrip(bus)).toHaveClass(/\bmuted\b/);
  // A press outside the controls selects the bus; Escape in the lower zone clears it.
  await busStrip(bus).locator('.scale').click();
  await expect(busStrip(bus).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(busStrip(bus).locator('.nametag')).toHaveAttribute('aria-pressed', 'false');
  await expect(busStrip(bus)).not.toHaveClass(/\bsel\b/);
  // The Inspector's Out row: Keys to the bus, one track.set_output.
  await page.getByTestId(`track-header-${KEYS}`).click();
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-output-name')).toHaveText('Master');
  await oneRevision(() => chooseOutput(page.getByTestId('inspector-output'), bus));
  expect((await entity(`track:${KEYS}`))?.output).toEqual({ busId: bus });
  await expect(page.getByTestId('inspector-output-name')).toHaveText('Bus 1');
});

test('(h) an insert on a bus strip is one plugin.instantiate with its busId', async () => {
  test.skip(!PLUGIN, 'set SIANN_TEST_PLUGIN_CLAP (the test plugin, as inserts.spec.ts)');
  await launch({ SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(PLUGIN!)]) });
  const bus = await addBusFromMenu();
  const registry = (await client!.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; approved: boolean }> };
  const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(PLUGIN!))!;
  expect(install, 'the test plugin is registered').toBeTruthy();
  if (!install.approved) await client!.call('plugin.approve', { format: install.format, path: install.path, approved: true });
  await expect(rackSwitch('inserts')).toHaveAttribute('aria-pressed', 'true');
  await oneRevision(async () => {
    await busStrip(bus).locator('.ins[data-rack="inserts"] .slot.empty').first().click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    await picker.getByTestId('picker-search').fill(path.basename(PLUGIN!, '.clap'));
    await picker.locator(`[data-testid="picker-install"][data-file="${path.basename(PLUGIN!)}"]`).click();
  });
  const inserts = ((await entity(`bus:${bus}`))?.inserts as string[] | undefined) ?? [];
  expect(inserts).toHaveLength(1);
  await expect(busStrip(bus).locator('.ins[data-rack="inserts"] .slot:not(.empty) .n')).toHaveText('SIANN Test Plugin');
  const sent = await page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string; params: Record<string, unknown> }> } }).__siannClient.sent());
  const instantiated = sent.filter((r) => r.method === 'plugin.instantiate');
  expect(instantiated.map((r) => [r.params.busId, r.params.trackId])).toEqual([[bus, undefined]]);
});

test('(i) while a proposal is heard every bus, send and routing control is disabled with the reason, the menu items too; the bus fader, its pan and the send level go onto the branch', async () => {
  await launch();
  const bus = await addBusFromMenu();
  const sendId = await addSend(KEYS, 'Bus 1');
  const watcher = await engineClient(page, { events: true });
  try {
    const agent = await agentFor(app!);
    const hash = (await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: PAD, gainMilliDb: -6000 }] })).hash as string;
    await selectPlan(page, hash);
    // A proposal branch, as an agent opens one: the gestures below go onto it.
    await watcher.call('plan.approve', { plan: hash });
    await watcher.call('audition.hear', { side: (await watcher.call('plan.propose', { plan: hash })).branch as string });
    await expect(page.getByTestId('shell')).toHaveAttribute('data-hearing', 'proposal');
    const mainHead = (await watcher.call('session.inspect')).revision as string;
    const reason = t('guard.structural');
    const guarded = async (id: string) => {
      await expect(page.getByTestId(id), id).toBeDisabled();
      await expect(page.getByTestId(id), id).toHaveAttribute('title', reason);
    };
    // The menu: Add Bus and Remove Bus disabled, the reason in their label.
    await busStrip(bus).locator('.scale').click();
    await expect(busStrip(bus).locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
    const items = () => app!.evaluate(({ Menu }) => ['mixer.bus.add', 'mixer.bus.remove'].map((id) => { const item = Menu.getApplicationMenu()?.getMenuItemById(id); return item ? [item.enabled, item.label] : null; }));
    await expect.poll(items).toEqual([[false, t('menu.guarded', { label: t('menu.addBus'), reason })], [false, t('menu.guarded', { label: t('menu.removeBus'), reason })]]);
    // The bus strip: M, S and the name tag.
    await guarded(`mute-${bus}`);
    await guarded(`solo-${bus}`);
    await expect(page.getByTestId(`strip-name-${bus}`)).toHaveAttribute('title', reason);
    await page.getByTestId(`strip-name-${bus}`).dblclick();
    await expect(page.getByTestId(`bus-rename-${bus}`)).toHaveCount(0);
    // The Sends rack: the on dot, the send's menu (on, pre, post and Remove held; 0 dB and typing are gestures); the empty slot; Add Bus.
    await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
    await guarded(`send-on-${sendId}`);
    const menu = await sendMenu(sendId);
    for (const id of ['on', 'post', 'pre', 'remove']) await guarded(`send-options-${id}`);
    for (const id of ['zero', 'type']) await expect(menu.getByTestId(`send-options-${id}`), id).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    const empty = page.getByTestId(`mixer-strip-${PAD}`).locator('.ins[data-rack="sends"] .slot.empty').first();
    await expect(empty).toHaveAttribute('aria-disabled', 'true');
    await expect(empty).toHaveAttribute('title', reason);
    await empty.click({ force: true });
    await expect(page.getByTestId('send-menu')).toHaveCount(0);
    await guarded('mixer-add-bus');
    // The Inspector: its send's buttons and its Out row.
    await page.getByTestId(`track-header-${KEYS}`).click();
    // The send's own dot; pre and Remove are in its menu (m5c-ui-channel-inspector), held above.
    await guarded(`islot-send-on-${sendId}`);
    await openSection(page, 'routing');
    await expect(page.getByTestId('inspector-output')).toBeDisabled();
    await expect(page.getByTestId('inspector-output')).toHaveAttribute('title', reason);
    // The Routing rack: every output selector.
    await rackSwitch('routing').click();
    for (const id of [`output-${KEYS}`, `output-${PAD}`, `output-${bus}`]) await expect(page.getByTestId(id), id).toBeDisabled();
    await expect(page.getByTestId('output-menu')).toHaveCount(0);
    // The Out slot (the In slot before it is m5c-ui-io-names').
    await expect(page.getByTestId(`mixer-strip-${KEYS}`).locator('.ins[data-rack="routing"] div.slot')).toHaveAttribute('title', reason);
    // Nothing reached main.
    expect((await watcher.call('session.inspect')).revision).toBe(mainHead);
    expect((await entity(`bus:${bus}`))!.pan).toBe(0);

    // The bus fader, its pan and the send level are gestures: they go onto the branch, main's head stays.
    const from = watcher.events.length;
    const cap = page.getByTestId(`fader-${bus}`).locator('[data-part-of="cap"]');
    const capCentre = await centreOf(cap);
    await page.mouse.move(capCentre.x, capCentre.y);
    await page.mouse.down();
    await page.mouse.move(capCentre.x, capCentre.y + 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => watcher.events.slice(from).filter((e) => e.type === 'proposal.changed').length).toBeGreaterThan(0);
    const knob = page.getByTestId(`pan-${bus}`);
    await expect(knob).not.toHaveAttribute('aria-disabled', 'true');
    const knobCentre = await centreOf(knob);
    const panned = watcher.events.length;
    await page.mouse.move(knobCentre.x, knobCentre.y);
    await page.mouse.down();
    await page.mouse.move(knobCentre.x - 30, knobCentre.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => watcher.events.slice(panned).filter((e) => e.type === 'proposal.changed').length).toBeGreaterThan(0);
    const level = page.locator('[data-part="inspector-sends"]').getByTestId(`islot-send-level-${sendId}`);
    const second = watcher.events.length;
    await dragBy(level, -40);
    await expect.poll(() => watcher.events.slice(second).filter((e) => e.type === 'proposal.changed').length).toBeGreaterThan(0);
    expect((await watcher.call('session.inspect')).revision).toBe(mainHead);

    // With main heard everything is enabled again.
    await watcher.call('audition.hear', { side: 'main' });
    await expect(page.getByTestId('shell')).not.toHaveAttribute('data-hearing', 'proposal');
    for (const id of [`mute-${bus}`, `islot-send-on-${sendId}`, `output-${bus}`, 'inspector-output', 'mixer-add-bus']) await expect(page.getByTestId(id), id).toBeEnabled();
    await expect(page.getByTestId(`pan-${bus}`)).not.toHaveAttribute('aria-disabled', 'true');
    // Remove Bus is disabled again for its own reason: the track's selection cleared the bus's.
    await expect.poll(items).toEqual([[true, t('menu.addBus')], [false, t('menu.removeBus')]]);
  } finally {
    watcher.close();
  }
});

// The distance between two boxes, 0 when they touch or overlap.
function gap(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

test('(k) from an empty project: the empty slot\'s menu adds a bus and sends to it in one revision, the name being edited; one undo removes both; the keys', async () => {
  await launch({}, [{ id: KEYS, name: 'Keys' }]);
  expect(await busIds()).toEqual([]);
  if ((await rackSwitch('sends').getAttribute('aria-pressed')) !== 'true') await rackSwitch('sends').click();
  await expect(rackSwitch('sends')).toHaveAttribute('aria-pressed', 'true');
  const slot = page.getByTestId(`mixer-strip-${KEYS}`).locator('.ins[data-rack="sends"] .slot.empty').first();
  await expect(slot).not.toHaveAttribute('aria-disabled', 'true');
  await expect(slot).toHaveAttribute('aria-haspopup', 'menu');
  await slot.click();
  const menu = page.getByTestId('send-menu');
  await expect(menu).toBeVisible();
  await expect(slot).toHaveAttribute('aria-expanded', 'true');
  // At the slot, inside the window.
  const slotBox = (await slot.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(gap(menuBox, slotBox), 'the menu touches the slot').toBeLessThanOrEqual(2);
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(viewport.height);
  // Its only item: add a bus and send to it.
  await expect(menu.getByRole('menuitem')).toHaveCount(1);
  const add = menu.getByTestId('send-menu-add-bus');
  await expect(add).toHaveText(t('sends.addBusAndSend'));
  await expect(add).toBeFocused();
  // One command.execute, one revision.
  const from = (await sentRequests()).length;
  await oneRevision(() => add.click());
  const executed = (await sentRequests()).slice(from).filter((r) => r.method === 'command.execute');
  expect(executed).toHaveLength(1);
  expect((executed[0]!.params.commands as Array<{ op: string }>).map((c) => c.op)).toEqual(['bus.add', 'send.add']);
  const [bus] = await busIds();
  expect((await entity(`bus:${bus}`))?.name).toBe('Bus 1');
  const sendId = ((await entity(`track:${KEYS}`))?.sends as string[])[0]!;
  expect(await entity(`send:${sendId}`)).toMatchObject({ trackId: KEYS, busId: bus, levelMilliDb: 0, pre: false });
  await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(1);
  await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText('0.0');
  // The new bus's name is being edited, its text selected.
  const rename = page.getByTestId(`bus-rename-${bus}`);
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue('Bus 1');
  expect(await rename.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 5]);
  await expect(busStrip(bus!)).toBeInViewport();
  // Escape keeps "Bus 1".
  const kept = await revisions();
  await rename.press('Escape');
  await expect(rename).toHaveCount(0);
  await expect(page.getByTestId(`strip-name-${bus}`)).toHaveText('Bus 1');
  expect(await revisions()).toBe(kept);
  // One Ctrl+Z removes both the send and the bus.
  await undo();
  expect(await busIds()).toEqual([]);
  expect(((await entity(`track:${KEYS}`))?.sends as string[] | undefined) ?? []).toEqual([]);
  await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(0);

  // Two buses: the menu lists them in busOrder, then the add item.
  const one = await addBusFromButton();
  const two = await addBusFromButton();
  await slot.click();
  await expect(menu).toBeVisible();
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText(['Bus 1', 'Bus 2', t('sends.addBusAndSend')]);
  await expect(menu.getByTestId(`send-menu-bus-${one}`)).toBeFocused();
  // Arrow keys, Home and End move; Escape closes and the focus goes back to the slot.
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByTestId(`send-menu-bus-${two}`)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(add).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByTestId(`send-menu-bus-${one}`)).toBeFocused();
  await page.keyboard.press('End');
  await expect(add).toBeFocused();
  await page.keyboard.press('Home');
  await expect(menu.getByTestId(`send-menu-bus-${one}`)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(slot).toBeFocused();
  // Enter on the slot opens it; ArrowDown and Enter choose Bus 2: one send.add.
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await oneRevision(() => page.keyboard.press('Enter'));
  await expect(menu).toHaveCount(0);
  const sends = ((await entity(`track:${KEYS}`))?.sends as string[]) ?? [];
  expect(sends).toHaveLength(1);
  expect(await entity(`send:${sends[0]}`)).toMatchObject({ busId: two, levelMilliDb: 0, pre: false });
});

test('(l) the send\'s value at rest, by drag, typing and keys; its menu by right-click and Shift+F10; each item one revision; Delete removes', async () => {
  await launch();
  const bus = await addBusFromButton();
  let sendId = await addSend(KEYS, 'Bus 1');
  const level = () => page.getByTestId(`send-level-${sendId}`);
  const value = () => page.getByTestId(`send-value-${sendId}`);
  const stored = async () => (await entity(`send:${sendId}`))!;
  // At rest, no hover: the value is visible.
  await page.mouse.move(1, 1);
  await expect(value()).toBeVisible();
  await expect(value()).toHaveText('0.0');
  // A drag: the value reads the new level.
  await oneRevision(() => dragBy(level(), -40));
  const dragged = (await stored()).levelMilliDb as number;
  expect(dragged).toBeLessThan(0);
  await expect(value()).not.toHaveText('0.0');
  // Each reads the stored level in its own format: the slot drops the decimal
  // from 10 dB on (sends-a's fmtS), the label keeps it (a drag can pass -10 dB).
  await expect(value(), 'the value reads the level').toHaveText(sendValueText(dragged));
  await expect(level(), 'the label reads the level').toHaveAttribute('aria-valuetext', formatDb(dragged));
  // A double-click on the value types a level.
  await oneRevision(async () => {
    await value().dblclick();
    await page.getByTestId(`send-level-input-${sendId}`).fill('-12');
    await page.getByTestId(`send-level-input-${sendId}`).press('Enter');
  });
  expect((await stored()).levelMilliDb).toBe(-12000);
  await expect(value()).toHaveText('-12');
  // An arrow key steps.
  await level().focus();
  await oneRevision(() => page.keyboard.press('ArrowRight'));
  expect((await stored()).levelMilliDb as number).toBeGreaterThan(-12000);
  // The menu: a right-click, then Shift+F10 on the focused slot.
  let menu = await sendMenu(sendId);
  await expect(menu.locator('.mh')).toHaveText(`Keys → Bus 1`);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await level().focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('send-options-on')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(level()).toBeFocused();
  // Off, then on.
  for (const enabled of [false, true]) {
    menu = await sendMenu(sendId);
    await expect(menu.getByTestId('send-options-on')).toHaveAttribute('aria-checked', String(!enabled));
    await oneRevision(() => menu.getByTestId('send-options-on').click());
    expect((await stored()).enabled).toBe(enabled);
  }
  // Pre, then post.
  menu = await sendMenu(sendId);
  await oneRevision(() => menu.getByTestId('send-options-pre').click());
  expect((await stored()).pre).toBe(true);
  await expect(value()).toHaveText(new RegExp(`^${t('send.preMark')}`));
  menu = await sendMenu(sendId);
  await expect(menu.getByTestId('send-options-pre')).toHaveAttribute('aria-checked', 'true');
  await oneRevision(() => menu.getByTestId('send-options-post').click());
  expect((await stored()).pre).toBe(false);
  // 0 dB: one revision.
  menu = await sendMenu(sendId);
  await oneRevision(() => menu.getByTestId('send-options-zero').click());
  expect((await stored()).levelMilliDb).toBe(0);
  await expect(value()).toHaveText('0.0');
  // Type the level from the menu.
  menu = await sendMenu(sendId);
  await menu.getByTestId('send-options-type').click();
  await expect(page.getByTestId(`send-level-input-${sendId}`)).toBeFocused();
  await oneRevision(async () => {
    await page.getByTestId(`send-level-input-${sendId}`).fill('-6');
    await page.getByTestId(`send-level-input-${sendId}`).press('Enter');
  });
  expect((await stored()).levelMilliDb).toBe(-6000);
  // Remove: one revision.
  menu = await sendMenu(sendId);
  await oneRevision(() => menu.getByTestId('send-options-remove').click());
  expect(await entity(`send:${sendId}`)).toBeNull();
  // Delete on the focused slot removes a send, and nothing else.
  sendId = await addSend(KEYS, 'Bus 1');
  await level().focus();
  await oneRevision(() => page.keyboard.press('Delete'));
  expect(await entity(`send:${sendId}`)).toBeNull();
  expect(await busIds()).toEqual([bus]);
  await expect(page.getByTestId(`mixer-strip-${KEYS}`).locator('.ins[data-rack="sends"] .slot.empty')).toHaveCount(2);
});

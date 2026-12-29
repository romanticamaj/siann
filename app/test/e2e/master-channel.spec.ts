// The master's M, insert rack and e end to end (m6c-ui-master-channel; UI
// redesign 3.4, 3.0, 10.11, 28; docs/schemas/protocol-engine-v0.md, "The
// master as a channel"; protocol-plugins-v0.md). The app runs the real
// siann-engine on the fake device under SIANN_SHELL_TEST=1, on a bundle seeded
// with siann-cli; waits are Playwright condition waits, none sleeps.
//
// (a) M: a press is one revision (master:master gets mute: true), one
//     session.undo restores it (the entity is gone again); another
//     connection's master.set_mute lights it, and so does an approved and
//     applied plan.
// (b) The rack, with SIANN_TEST_PLUGIN_CLAP on the core engine (as
//     inserts.spec.ts): the empty slot opens the picker on the master; the
//     insert is one slot with master: true in master:master's inserts; the dot
//     bypasses; the menu's Remove removes; each one revision. On the desktop
//     engine (Windows, SIANN_DESKTOP_ENGINE_EXE) Enter on the slot opens the
//     plugin's editor.
// (c) e: shows the Channel zone on the master, lit, the track strips' e
//     unlit and the track selection unchanged; pressed again it hides the
//     zone; a track's e then shows that track and the master's e is unlit;
//     selecting a track while the zone shows the master returns it to the
//     track.
// (c2) Hidden any other way (Ctrl+Alt+C, the top bar's zone button, a
//     window too small for it), the zone gives its subject back to the
//     selected track: it reopens on that track with the master's e unlit.
// (d) Reduced capabilities (SIANN_TEST_CAPABILITIES): without
//     features.masterMute (and its command) M is not in the DOM and its box is
//     empty and hidden; without features.masterInserts the rack is not in the
//     DOM and its box is --strip-rack-h high; every other part of the master
//     is where the full run draws it.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { agentFor, APP_DIR, launchApp, seedBundle, selectPlan } from './support/seed';

const PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;
const DESKTOP = process.env.SIANN_DESKTOP_ENGINE_EXE;
const FIXTURES = path.join(APP_DIR, 'test', 'unit', 'fixtures');
const TRACKS = [
  { id: 'trk_kick', name: 'Kick' },
  { id: 'trk_bass', name: 'Bass' },
];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let client: EngineClient | undefined;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-master-'));
});

test.afterEach(async () => {
  await close();
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  scratch = '';
});

async function close(): Promise<void> {
  client?.close();
  client = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
}

async function launch(options: { env?: Record<string, string>; plugin?: boolean; engine?: string; userData?: string } = {}): Promise<void> {
  const sessionDir = path.join(scratch, 'sessions');
  if (!fs.existsSync(sessionDir)) seedBundle(scratch, TRACKS);
  const env: Record<string, string> = { ...(options.env ?? {}) };
  if (options.plugin && PLUGIN) env.SIANN_ENGINE_TEST_ARGS = JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(PLUGIN)]);
  if (options.engine) env.SIANN_ENGINE_EXE = options.engine;
  app = await launchApp({ sessionDir, userData: options.userData ?? path.join(scratch, 'user-data'), languages: ['en-US'], hook: true, env });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('mixer-strip-master')).toBeVisible();
  client = await engineClient(page);
}

const master = () => page.getByTestId('mixer-strip-master');
const mute = () => page.getByTestId('strip-master-mute');
const edit = () => page.getByTestId('strip-master-edit');
const rack = () => master().locator('.ins[data-part-of="inserts"]');
const slots = () => rack().locator('.slot:not(.empty)');
const channel = () => page.getByTestId('zone-channel');

async function revisions(): Promise<number> {
  return (await client!.call('session.inspect')).revisions as number;
}

async function masterEntity(): Promise<Record<string, unknown> | null> {
  const fetched = (await client!.call('session.fetch', { refs: ['master:master'] })) as { entities: Array<{ entity?: Record<string, unknown>; missing?: true }> };
  return fetched.entities[0]?.entity ?? null;
}

test('(a) M: one revision per press, one undo restores it; another connection and an applied plan light it', async () => {
  await launch();
  await expect(mute()).toHaveText('M');
  await expect(mute()).toHaveAttribute('aria-pressed', 'false');
  await expect(mute()).toHaveAttribute('data-part-of', 'mute');
  expect(await masterEntity()).toBeNull();
  const before = await revisions();
  await mute().click();
  await expect(mute()).toHaveAttribute('aria-pressed', 'true');
  await expect(mute()).toHaveClass(/\bon\b/);
  expect(await revisions()).toBe(before + 1);
  expect((await masterEntity())?.mute).toBe(true);
  // One undo restores it: the master at its defaults has no entity.
  await client!.call('session.undo');
  await expect(mute()).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(masterEntity).toBeNull();
  // Another connection's command.execute.
  await client!.call('command.execute', { commands: [{ op: 'master.set_mute', muted: true }] });
  await expect(mute()).toHaveAttribute('aria-pressed', 'true');
  await client!.call('command.execute', { commands: [{ op: 'master.set_mute', muted: false }] });
  await expect(mute()).toHaveAttribute('aria-pressed', 'false');
  // An agent's plan, approved and applied.
  const agent = await agentFor(app!);
  const plan = await agent.tool('submit_plan', { steps: [{ op: 'master.set_mute', muted: true }] });
  // The plan's step names the master (m6c-ui-master-channel: no generic line).
  await selectPlan(page, plan.hash as string);
  await expect(page.getByTestId('plan-card')).toContainText('Mute the master');
  await client!.call('plan.approve', { plan: plan.hash as string });
  await client!.call('plan.apply', { plan: plan.hash as string });
  await expect(mute()).toHaveAttribute('aria-pressed', 'true');
  expect((await masterEntity())?.mute).toBe(true);
});

test.describe('(b) the rack on the test plugin', () => {
  test.skip(!PLUGIN, 'set SIANN_TEST_PLUGIN_CLAP');

  test('the empty slot opens the picker on the master; insert, bypass and Remove are one revision each, on master:master\'s inserts', async () => {
    await launch({ plugin: true });
    await expect(rack()).toHaveAttribute('aria-label', 'Master inserts');
    await expect(rack().locator('.slot.empty')).toHaveCount(2);
    // Allow the install first (the question is inserts.spec.ts's).
    const registry = (await client!.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; approved: boolean }> };
    const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(PLUGIN!))!;
    expect(install, 'the test plugin is registered').toBeTruthy();
    if (!install.approved) await client!.call('plugin.approve', { format: install.format, path: install.path, approved: true });
    await rack().locator('.slot.empty').first().click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    await expect(picker.locator('.ph')).toHaveText('Insert on Master · slot 1');
    await page.keyboard.type(path.basename(PLUGIN!, '.clap'));
    const row = picker.locator(`[data-testid="picker-install"][data-file="${path.basename(PLUGIN!)}"]`);
    await expect(row).toHaveAttribute('aria-selected', 'true');
    const before = await revisions();
    await page.keyboard.press('Enter');
    await expect(slots()).toHaveCount(1);
    await expect.poll(revisions).toBe(before + 1);
    const slotId = (await slots().first().getAttribute('data-slot-id'))!;
    expect((await masterEntity())?.inserts).toEqual([slotId]);
    const fetched = (await client!.call('session.fetch', { refs: [`plugin_slot:${slotId}`] })) as { entities: Array<{ entity: Record<string, unknown> }> };
    expect(fetched.entities[0]!.entity.master).toBe(true);
    expect(fetched.entities[0]!.entity.trackId).toBeUndefined();
    await expect(slots().first().locator('.n')).toHaveText('SIANN Test Plugin');
    // The dot bypasses: one revision.
    await page.getByTestId(`slot-bypass-${slotId}`).click();
    await expect(page.getByTestId(`slot-${slotId}`)).toHaveClass(/\boff\b/);
    expect(await revisions()).toBe(before + 2);
    // The menu's Remove: one revision, and the master is back to its defaults.
    await page.getByTestId(`slot-open-${slotId}`).click({ button: 'right' });
    await page.getByTestId('insert-menu-remove').click();
    await expect(slots()).toHaveCount(0);
    expect(await revisions()).toBe(before + 3);
    await expect.poll(masterEntity).toBeNull();
  });

  test.describe('the editor on the desktop engine', () => {
    test.skip(process.platform !== 'win32' || !DESKTOP, 'set SIANN_DESKTOP_ENGINE_EXE (Windows, as inserts.spec.ts block B)');

    test('Enter on the master\'s slot opens the plugin\'s editor, a double-click closes it', async () => {
      await launch({ plugin: true, engine: DESKTOP! });
      const registry = (await client!.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; approved: boolean }> };
      const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(PLUGIN!))!;
      if (!install.approved) await client!.call('plugin.approve', { format: install.format, path: install.path, approved: true });
      const job = (await client!.call('plugin.instantiate', { master: true, index: 0, descriptor: { format: install.format, path: install.path } })) as { state: string; result: { slotId: string } };
      expect(job.state).toBe('done');
      const slotId = job.result.slotId;
      await expect(slots()).toHaveCount(1);
      await page.getByTestId(`slot-open-${slotId}`).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`slot-${slotId}`)).toHaveAttribute('data-editor', 'open');
      await page.getByTestId(`slot-open-${slotId}`).dblclick();
      await expect(page.getByTestId(`slot-${slotId}`)).not.toHaveAttribute('data-editor', 'open');
    });
  });
});

test('(c) e shows the Channel zone on the master without touching the track selection; again it hides it; a track\'s e or a selection takes the zone back', async () => {
  await launch();
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('inspector-track')).toHaveText('Bass');
  await expect(channel()).toBeHidden();
  await expect(edit()).toHaveText('e');
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  await edit().click();
  await expect(channel()).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toHaveCount(0);
  await expect(edit()).toHaveClass('msr e on');
  await expect(edit()).toHaveAttribute('aria-pressed', 'true');
  for (const id of ['trk_kick', 'trk_bass']) await expect(page.getByTestId(`edit-${id}`)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-part="inspector-edit"]')).toHaveAttribute('aria-pressed', 'false');
  // The track selection is unchanged.
  await expect(page.getByTestId('inspector-track')).toHaveText('Bass');
  await expect(page.getByTestId('mixer-strip-trk_bass')).toHaveClass(/\bsel\b/);
  // The zone's master column: its M follows the strip's.
  await page.getByTestId('channel-strip-master-mute').click();
  await expect(mute()).toHaveAttribute('aria-pressed', 'true');
  // Pressed lit, it hides the zone.
  await edit().click();
  await expect(channel()).toBeHidden();
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  // The zone opens on the selected track again.
  await page.keyboard.press('Control+Alt+C');
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toBeVisible();
  // From the master, a track's e moves the zone to that track and leaves it shown.
  await edit().click();
  await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
  await page.getByTestId('edit-trk_bass').click();
  await expect(channel()).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toBeVisible();
  await expect(page.getByTestId('edit-trk_bass')).toHaveAttribute('aria-pressed', 'true');
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  // From the master, selecting a track returns the zone to it.
  await edit().click();
  await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
  await page.getByTestId('track-header-trk_kick').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('channel-mixer-strip-trk_kick')).toBeVisible();
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('edit-trk_kick')).toHaveAttribute('aria-pressed', 'true');
});

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
}

// The zone on the selected track, the master's e unlit.
async function onBass(): Promise<void> {
  await expect(channel()).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-trk_bass')).toBeVisible();
  await expect(page.getByTestId('channel-mixer-strip-master')).toHaveCount(0);
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  await expect(edit()).not.toHaveClass(/\bon\b/);
}

async function onMaster(): Promise<void> {
  await edit().click();
  await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
  await expect(edit()).toHaveAttribute('aria-pressed', 'true');
}

test('(c2) hidden any other way than the master\'s e (Ctrl+Alt+C, the top bar\'s zone button, a small window), the zone reopens on the selected track', async () => {
  await launch();
  await page.getByTestId('track-header-trk_bass').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('inspector-track')).toHaveText('Bass');
  // zone.channel.toggle by its key.
  await onMaster();
  await page.keyboard.press('Control+Alt+C');
  await expect(channel()).toBeHidden();
  await expect(edit()).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+Alt+C');
  await onBass();
  // The top bar's Channel zone button.
  await onMaster();
  await page.getByTestId('zone-button-channel').click();
  await expect(channel()).toBeHidden();
  await page.getByTestId('zone-button-channel').click();
  await onBass();
  // A window too small for the zone hides it; grown again, it shows the track.
  await onMaster();
  await resize({ width: 1080, height: 900 });
  await expect(channel()).toBeHidden();
  await resize({ width: 1440, height: 900 });
  await onBass();
  // The track selection never changed.
  await expect(page.getByTestId('inspector-track')).toHaveText('Bass');
});

type Box = { x: number; y: number; width: number; height: number };

// The boxes of the master's rows and of the parts of its buttons row, by their place.
async function masterBoxes(): Promise<Record<string, Box>> {
  return master().evaluate((strip) => {
    const out: Record<string, { x: number; y: number; width: number; height: number }> = {};
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    Array.from(strip.children).forEach((el, i) => (out[`row-${i}`] = box(el)));
    const buttons = strip.querySelector('.btns');
    Array.from(buttons?.children ?? []).forEach((el, i) => (out[`button-${i}`] = box(el)));
    for (const part of ['fader-area', 'readout', 'automation', 'name', 'loudness']) {
      const el = strip.querySelector(`[data-part-of="${part}"]`);
      if (el) out[part] = box(el);
    }
    return out;
  });
}

test('(d) reduced capabilities: without features.masterMute no M, its box empty; without features.masterInserts no rack, its box --strip-rack-h high; the rest unmoved', async () => {
  await launch();
  const full = await masterBoxes();
  const trackRack = await page.getByTestId('mixer-strip-trk_kick').locator('.ins').evaluate((el) => Math.round(el.getBoundingClientRect().height));
  await close();

  await launch({ env: { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-master-mute.json') } });
  await expect(page.getByTestId('strip-master-mute')).toHaveCount(0);
  await expect(master().locator('[data-part-of="mute"]')).toHaveCount(0);
  const box = master().locator('[data-part-of="buttons"] > *').first();
  await expect(box).toHaveClass('msr-box');
  await expect(box).toHaveAttribute('aria-hidden', 'true');
  await expect(box).toBeEmpty();
  expect(await box.evaluate((el) => el.getAttribute('role') ?? el.getAttribute('tabindex') ?? el.getAttribute('data-part-of'))).toBeNull();
  await expect(edit()).toBeVisible();
  await expect(rack()).toHaveCount(1);
  expect(await masterBoxes()).toEqual(full);
  await close();

  await launch({ env: { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-master-inserts.json') } });
  await expect(rack()).toHaveCount(0);
  await expect(master().locator('.slot')).toHaveCount(0);
  const empty = master().locator('.ins').first();
  await expect(empty).toHaveAttribute('aria-hidden', 'true');
  await expect(empty).toBeEmpty();
  const rackH = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.height = 'var(--strip-rack-h)';
    document.body.appendChild(probe);
    const h = Math.round(probe.getBoundingClientRect().height);
    probe.remove();
    return h;
  });
  expect(await empty.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(rackH);
  expect(rackH).toBe(trackRack);
  // The track strips keep their racks.
  await expect(page.getByTestId('mixer-strip-trk_kick').locator('.ins[data-part-of="inserts"]')).toHaveCount(1);
  await expect(mute()).toBeVisible();
  await expect(edit()).toBeVisible();
  expect(await masterBoxes()).toEqual(full);
});

// The insert racks, the plugin picker and the rack switch end to end
// (m5b-ui-inserts-master; m5c-ui-inserts; UI redesign 3.4, 3.0, 4.2, 11.1
// "Inserts and the plugin picker"; docs/schemas/protocol-plugins-v0.md).
// Three blocks:
//
// A. SIANN_TEST_PLUGIN_CLAP (siann_test_plugin's CLAP) on the core engine:
//    the plugin's directory goes to the engine as --plugin-dir through
//    SIANN_ENGINE_TEST_ARGS, in the test's own user data (so its own plugin
//    registry). (a) An empty slot opens the picker at the slot: the search
//    field has the focus, the arrows move the active row, Enter on an install
//    not allowed yet asks first, naming the file's whole path, and only Allow
//    and insert approves it (Cancel leaves it unapproved, and the next Enter
//    asks again); the insert is one revision, the focus goes to the new slot;
//    the dot bypasses and Delete removes, one revision each, undone by
//    session.undo. (b) The install is then under Recently used. (c) The
//    slot's menu (right-click, Shift+F10): Bypass, and Replace plugin… in one
//    revision and one undo. (d) A library that does not load (a text file
//    named broken.clap in a second --plugin-dir): the failed panel with its
//    code, no revision, still not allowed. (e) Slots that did not load, in
//    words: a missing plugin and one not allowed yet (seeded in the bundle),
//    their menus, Allow… and Remove this slot. (f) A rack of three scrolls
//    inside its row; the Inspector lists every slot; the Inserts switch
//    removes and brings back every rack and survives a reload; a double-click
//    on the core engine answers editor_failed; a plan's plugin.set_bypass and
//    plugin.remove ring and dim a real slot. The engine also registers the
//    platform's standard plugin directories, so the test finds the plugin by
//    its file, never by a row's index.
// B. SIANN_DESKTOP_ENGINE_EXE and SIANN_TEST_PLUGIN_CLAP, Windows only (as
//    editor.spec.ts): Enter in the picker inserts and opens the editor, owned
//    by the window; a double-click on the slot closes it.
// C. No gate: capabilities without features.plugins (no slot, switch or
//    picker; no rack row (m5c-ui-mixconsole); the Inspector's Inserts box of 117 px; the
//    tab row ends at its spacer) and without features.masterGain (the master
//    is the M5 meter).
//
// Waits are Playwright condition waits; none sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { agentFor, APP_DIR, launchApp, seedBundle, selectPlan, type Agent } from './support/seed';

const PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;
const DESKTOP = process.env.SIANN_DESKTOP_ENGINE_EXE;
const TRACK = 'trk_fx';
const FIXTURES = path.join(APP_DIR, 'test', 'unit', 'fixtures');
const OWNED_WINDOWS = path.join(__dirname, 'support', 'owned-windows.ps1');

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;
let client: EngineClient | undefined;

test.afterEach(async () => {
  client?.close();
  client = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(options: { engine?: string; env?: Record<string, string>; plugin?: boolean; dirs?: (scratch: string) => string[]; commands?: (scratch: string) => Record<string, unknown>[] } = {}): Promise<void> {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-inserts-'));
  const sessionDir = seedBundle(
    scratch,
    [
      { id: TRACK, name: 'FX' },
      { id: 'trk_two', name: 'Two' },
    ],
    [],
    { commands: options.commands?.(scratch) ?? [] },
  );
  const env: Record<string, string> = { ...(options.env ?? {}) };
  const dirs = [...(PLUGIN ? [path.dirname(PLUGIN)] : []), ...(options.dirs?.(scratch) ?? [])];
  if (options.plugin !== false && PLUGIN) env.SIANN_ENGINE_TEST_ARGS = JSON.stringify(['--device', 'fake', ...dirs.flatMap((dir) => ['--plugin-dir', dir])]);
  if (options.engine) env.SIANN_ENGINE_EXE = options.engine;
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true, env });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId(`mixer-strip-${TRACK}`)).toBeVisible();
  client = await engineClient(page);
}

async function revisions(): Promise<number> {
  return (await client!.call('session.inspect')).revisions as number;
}

const strip = (id = TRACK) => page.getByTestId(`mixer-strip-${id}`);
const rack = (id = TRACK) => strip(id).locator('.ins');
const slots = (id = TRACK) => rack(id).locator('.slot:not(.empty)');

// The picker's row of the test plugin, found by its file.
function testPluginRow(): Locator {
  return page.getByTestId('plugin-picker').locator(`[data-testid="picker-install"][data-file="${path.basename(PLUGIN!)}"]`);
}

type Install = { format: string; path: string; uid: string | null; approved: boolean };

async function installOf(file: string): Promise<Install | undefined> {
  const registry = (await client!.call('plugin.registry')) as { plugins: Install[] };
  return registry.plugins.find((p) => path.basename(p.path) === file);
}

// The requests the window sent, by method (the test hook's log).
async function sentMethods(): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string }> } }).__siannClient.sent().map((r) => r.method));
}

// Approve and insert the test plugin through the protocol (the setup of the later tests).
async function insertByProtocol(trackId = TRACK, count = 1): Promise<string[]> {
  const registry = (await client!.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; approved: boolean }> };
  const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(PLUGIN!))!;
  expect(install, 'the test plugin is registered').toBeTruthy();
  if (!install.approved) await client!.call('plugin.approve', { format: install.format, path: install.path, approved: true });
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const job = (await client!.call('plugin.instantiate', { trackId, index: 99, descriptor: { format: install.format, path: install.path } })) as { state: string; result: { slotId: string } };
    expect(job.state).toBe('done');
    ids.push(job.result.slotId);
  }
  await expect(slots(trackId)).toHaveCount(ids.length);
  return ids;
}

test.describe('block A: the test plugin on the core engine', () => {
  test.skip(!PLUGIN, 'set SIANN_TEST_PLUGIN_CLAP');

  test('(a) the picker at the slot: the keys, the question naming the file before any approval, never skipped; the dot and Delete, each undone', async () => {
    await launch();
    const file = path.basename(PLUGIN!);
    expect((await installOf(file))?.approved, 'unapproved in this user data').toBe(false);
    // Two empty slots in the rack of a track without inserts; the rack carries its fidelity id.
    await expect(rack()).toHaveAttribute('data-part-of', 'inserts');
    await expect(rack().locator('.slot.empty')).toHaveCount(2);
    const empty = rack().locator('.slot.empty').first();
    const slotBox = (await empty.boundingBox())!;
    await empty.click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    // At the slot (D1), not a centred dialog: its left edge on the slot's right edge and its top on
    // the slot's top (this window leaves room for both, so nothing moves it), inside the window. No
    // close button.
    const box = (await picker.boundingBox())!;
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    const slotRight = slotBox.x + slotBox.width;
    expect(slotRight + box.width, 'the test window leaves room right of the slot').toBeLessThanOrEqual(viewport.width);
    expect(Math.abs(box.x - slotRight), 'the picker\'s left edge is on the slot\'s right edge').toBeLessThanOrEqual(2);
    expect(slotBox.y + box.height, 'the test window leaves room under the slot\'s top').toBeLessThanOrEqual(viewport.height);
    expect(Math.abs(box.y - slotBox.y), 'the picker\'s top is on the slot\'s top').toBeLessThanOrEqual(2);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    await expect(picker.locator('.ph')).toHaveText('Insert on FX · slot 1');
    await expect(picker.locator('dialog, [data-testid="picker-close"]')).toHaveCount(0);
    const search = picker.getByTestId('picker-search');
    await expect(search).toBeFocused();
    await page.keyboard.type(path.basename(PLUGIN!, '.clap'));
    const row = testPluginRow();
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(row.locator('.need')).toHaveText('First use: needs your permission');
    // The arrows stop at the ends: one match stays the active row.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(search).toHaveAttribute('aria-activedescendant', (await row.getAttribute('id'))!);

    // Enter asks first: the question names the file's whole path; Cancel approves nothing.
    const unchanged = await revisions();
    await page.keyboard.press('Enter');
    const confirm = picker.getByTestId('allow-dialog');
    await expect(confirm).toBeVisible();
    const fullPath = (await row.getAttribute('data-path'))!;
    // The shared dialog's question (.dlg.ask): the path in .code, Cancel quiet and focused first, the dialogs' primary.
    await expect(confirm).toHaveClass('dlg ask');
    await expect(confirm.getByTestId('allow-path')).toHaveText(fullPath);
    await expect(confirm.getByTestId('allow-cancel')).toBeFocused();
    await expect(confirm.getByTestId('allow-ok')).toHaveText('Allow and insert');
    await expect(confirm.getByTestId('allow-ok')).toHaveClass('btn primary');
    await confirm.getByTestId('allow-cancel').click();
    await expect(confirm).toBeHidden();
    expect((await installOf(file))?.approved, 'Cancel approves nothing').toBe(false);
    expect(await revisions()).toBe(unchanged);
    expect(await sentMethods()).not.toContain('plugin.approve');
    // The next Enter asks again: the question is never skipped.
    await search.focus();
    await page.keyboard.press('Enter');
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('allow-ok').click();
    // Allowed and inserted: one revision; the picker closes; the slot shows the plugin's name.
    await expect.poll(() => revisions()).toBe(unchanged + 1);
    await expect(picker).toBeHidden();
    expect((await installOf(file))?.approved).toBe(true);
    const methods = await sentMethods();
    expect(methods.indexOf('plugin.approve')).toBeLessThan(methods.indexOf('plugin.instantiate'));
    await expect(slots()).toHaveCount(1);
    await expect(slots().first().locator('.n')).toHaveText('SIANN Test Plugin');
    await expect(rack().locator('.slot.empty')).toHaveCount(1);
    const slotId = (await slots().first().getAttribute('data-slot-id'))!;
    expect(slotId).toMatch(/^slt_/);
    // The focus is on the new slot; no editor error after the insert (the core
    // engine reports no editor, or answers editor_failed, which stays silent).
    await expect(page.getByTestId(`slot-open-${slotId}`)).toBeFocused();
    await expect(page.getByTestId('toast-message').filter({ hasText: 'editor_failed' })).toHaveCount(0);

    // The dot: one revision through plugin.set_bypass; undo takes it back.
    const bypass = page.getByTestId(`slot-bypass-${slotId}`);
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
    let before = await revisions();
    await bypass.click();
    await expect.poll(() => revisions()).toBe(before + 1);
    await expect(bypass).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(`slot-${slotId}`)).toHaveClass(/\boff\b/);
    const fetched = (await client!.call('session.fetch', { refs: [`plugin_slot:${slotId}`] })) as { entities: Array<{ entity: { bypass: boolean } }> };
    expect(fetched.entities[0]!.entity.bypass).toBe(true);
    await client!.call('session.undo');
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');

    // Delete on the focused slot: one revision; undo brings the slot back.
    before = await revisions();
    await page.getByTestId(`slot-open-${slotId}`).focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => revisions()).toBe(before + 1);
    await expect(slots()).toHaveCount(0);
    await client!.call('session.undo');
    await expect(slots()).toHaveCount(1);

    // (b) Recently used: the other track's picker lists the install first, under its head; Esc closes it.
    const otherEmpty = rack('trk_two').locator('.slot.empty').first();
    await otherEmpty.click();
    await expect(picker).toBeVisible();
    await expect(picker.locator('.list > .mh').first()).toHaveText('Recently used');
    await expect(picker.getByTestId('picker-install').first()).toHaveAttribute('data-file', file);
    await expect(picker.getByTestId('picker-install').first()).toHaveAttribute('aria-selected', 'true');
    await expect(picker.locator('.list > .mh').nth(1)).toHaveText('All plugins');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(otherEmpty).toBeFocused();
  });

  test('(c) the slot\'s menu: Bypass, and Replace plugin… in one revision and one undo', async () => {
    await launch();
    const [slotId] = await insertByProtocol(TRACK, 1);
    const slot = page.getByTestId(`slot-${slotId}`);
    await slot.click({ button: 'right' });
    const menu = page.getByTestId('insert-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.mh')).toHaveText('SIANN Test Plugin · FX');
    await expect(menu.locator('.mi')).toHaveText(['Open editorDouble-click', 'BypassClick the dot', 'Replace plugin…', 'RemoveDelete']);
    let before = await revisions();
    await menu.getByTestId('insert-menu-bypass').click();
    await expect.poll(() => revisions()).toBe(before + 1);
    await expect(menu).toBeHidden();
    await expect(page.getByTestId(`slot-bypass-${slotId}`)).toHaveAttribute('aria-pressed', 'true');
    // Shift+F10 on the focused slot opens the same menu; Escape gives the focus back.
    await page.getByTestId(`slot-open-${slotId}`).focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('insert-menu-bypass')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(page.getByTestId(`slot-open-${slotId}`)).toBeFocused();
    // Replace plugin…: the picker names what it replaces; the choice is one revision at the same index.
    await page.getByTestId(`slot-open-${slotId}`).press('Shift+F10');
    await menu.getByTestId('insert-menu-replace').click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    await expect(picker.locator('.ph')).toHaveText('Replace SIANN Test Plugin on FX · slot 1');
    await page.keyboard.type(path.basename(PLUGIN!, '.clap'));
    await expect(testPluginRow()).toHaveAttribute('aria-selected', 'true');
    before = await revisions();
    await page.keyboard.press('Enter');
    await expect.poll(() => revisions()).toBe(before + 1);
    await expect(picker).toBeHidden();
    await expect(page.getByTestId(`slot-${slotId}`)).toHaveCount(0);
    await expect(slots()).toHaveCount(1);
    const replaced = (await slots().first().getAttribute('data-slot-id'))!;
    expect(replaced).not.toBe(slotId);
    expect(replaced).toMatch(/^slt_[0-9a-f]{16}$/);
    const sent = await page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string; params: { commands?: Array<{ op: string }> } }> } }).__siannClient.sent());
    const executes = sent.filter((r) => r.method === 'command.execute' && r.params.commands?.some((c) => c.op === 'plugin.insert'));
    expect(executes.map((r) => r.params.commands!.map((c) => c.op))).toEqual([['plugin.remove', 'plugin.insert']]);
    // One undo brings the old slot back.
    await client!.call('session.undo');
    await expect(page.getByTestId(`slot-${slotId}`)).toBeVisible();
    await expect(slots()).toHaveCount(1);
  });

  test('(d) a library that does not load: the failed panel with its code, no revision, still not allowed', async () => {
    await launch({
      dirs: (dir) => {
        const broken = path.join(dir, 'broken-plugins');
        fs.mkdirSync(broken, { recursive: true });
        fs.writeFileSync(path.join(broken, 'broken.clap'), 'not a plugin library\n');
        return [broken];
      },
    });
    expect((await installOf('broken.clap'))?.approved, 'the text file is registered, unapproved').toBe(false);
    await rack().locator('.slot.empty').first().click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    await page.keyboard.type('broken');
    const row = picker.locator('[data-testid="picker-install"][data-file="broken.clap"]');
    await expect(row).toHaveAttribute('aria-selected', 'true');
    const unchanged = await revisions();
    await page.keyboard.press('Enter');
    await picker.getByTestId('allow-dialog').getByTestId('allow-ok').click();
    const state = picker.getByTestId('picker-state');
    await expect(state).toHaveAttribute('data-phase', 'failed');
    await expect(state).toHaveAttribute('role', 'alert');
    await expect(state.locator('b')).toHaveText('broken could not be loaded');
    await expect(state).toContainText('Code plugin_load_failed');
    await expect(picker.getByTestId('picker-retry')).toBeFocused();
    expect(await revisions()).toBe(unchanged);
    expect((await installOf('broken.clap'))?.approved, 'still not allowed').toBe(false);
    await picker.getByTestId('picker-back').click();
    await expect(row).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  });

  test('(e) a missing and a not-allowed slot in words, with their menus; Allow… and Remove this slot', async () => {
    let pluginPath = '';
    await launch({
      commands: (dir) => {
        pluginPath = PLUGIN!;
        return [
          { op: 'plugin.insert', trackId: TRACK, index: 0, slotId: 'slt_gone', descriptor: { format: 'clap', uid: 'org.example.gone', name: 'Gone Comp', path: path.join(dir, 'gone', 'Gone Comp.clap') }, stateBlob: null },
          { op: 'plugin.insert', trackId: 'trk_two', index: 0, slotId: 'slt_wait', descriptor: { format: 'clap', uid: 'org.siann.test-plugin', name: 'SIANN Test Plugin', path: pluginPath }, stateBlob: null },
        ];
      },
    });
    // Missing: the warn icon, the name and the word; the sentence is its description; no code.
    const gone = page.getByTestId('slot-slt_gone');
    await expect(gone).toHaveClass(/\bmissing\b/);
    await expect(gone).toHaveAttribute('data-words', 'missing');
    await expect(gone.locator('.v')).toHaveText('Missing');
    await expect(gone).not.toHaveAttribute('title', /plugin_not/);
    await page.getByTestId('slot-open-slt_gone').click();
    const stateMenu = page.getByTestId('insert-state-menu');
    await expect(stateMenu).toBeVisible();
    await expect(stateMenu.locator('.mh')).toHaveText('Gone Comp · FX slot 1');
    await expect(stateMenu.locator('.about b')).toHaveText('Not on this computer');
    await expect(stateMenu.locator('.mi')).toHaveText(['Use another plugin…', 'Remove this slot']);
    await page.keyboard.press('Escape');
    await expect(stateMenu).toBeHidden();

    // Not allowed yet: Allow… asks, naming the file, then says the slot loads after a relaunch.
    const wait = page.getByTestId('slot-slt_wait');
    await expect(wait).toHaveAttribute('data-words', 'notAllowed');
    await expect(wait.locator('.v')).toHaveText('Locked');
    // The word stays whole inside the 80 px slot, and the name keeps room for its ellipsis.
    const room = await wait.evaluate((slot) => {
      const v = slot.querySelector<HTMLElement>('.v')!;
      const n = slot.querySelector<HTMLElement>('.n')!;
      return { right: v.getBoundingClientRect().right, inner: slot.getBoundingClientRect().left + slot.clientLeft + slot.clientWidth, name: n.getBoundingClientRect().width, em: parseFloat(getComputedStyle(n).fontSize) };
    });
    expect(room.right).toBeLessThanOrEqual(room.inner + 0.5);
    expect(room.name).toBeGreaterThanOrEqual(room.em);
    await page.getByTestId('slot-open-slt_wait').click();
    await expect(stateMenu.locator('.about b')).toHaveText('Not allowed to load yet');
    const allow = stateMenu.getByTestId('insert-state-allow');
    await expect(allow).toBeVisible();
    const unchanged = await revisions();
    await allow.click();
    const confirm = page.getByTestId('slot-slt_wait').getByTestId('allow-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toHaveClass('dlg ask');
    await expect(confirm.getByTestId('allow-path')).toContainText(path.basename(pluginPath));
    await expect(confirm.getByTestId('allow-ok')).toHaveText('Allow');
    await confirm.getByTestId('allow-ok').click();
    await expect(page.getByTestId('insert-state-allowed')).toHaveText('Allowed. It loads after SIANN restarts.');
    expect((await installOf(path.basename(pluginPath)))?.approved).toBe(true);
    expect(await revisions(), 'an approval is no revision').toBe(unchanged);
    await page.keyboard.press('Escape');
    await expect(stateMenu).toBeHidden();
    // Every slot of that install says so, from the registry: the same slot's menu opened again (no Allow…, not the
    // not-allowed sentence), and the same slot in the Channel zone's strip, a slot instance that never asked.
    for (const opener of ['slot-open-slt_wait', 'channel-slot-open-slt_wait']) {
      if (opener.startsWith('channel-')) {
        await page.getByTestId('edit-trk_two').click();
        await expect(page.getByTestId('channel-mixer-strip-trk_two')).toBeVisible();
      }
      await page.getByTestId(opener).click();
      await expect(stateMenu).toBeVisible();
      await expect(stateMenu.getByTestId('insert-state-allowed'), opener).toHaveText('Allowed. It loads after SIANN restarts.');
      await expect(stateMenu.getByTestId('insert-state-allow'), opener).toHaveCount(0);
      await expect(stateMenu, opener).not.toContainText('you have not allowed it');
      await page.keyboard.press('Escape');
      await expect(stateMenu).toBeHidden();
    }
    await page.getByTestId('edit-trk_two').click();

    // Remove this slot: one revision.
    await page.getByTestId('slot-open-slt_gone').click();
    await stateMenu.getByTestId('insert-state-removeSlot').click();
    await expect.poll(() => revisions()).toBe(unchanged + 1);
    await expect(page.getByTestId('slot-slt_gone')).toHaveCount(0);
  });

  test('a rack of three scrolls inside its row by the wheel and to a focused slot; the Inspector lists every slot', async () => {
    await launch();
    const ids = await insertByProtocol(TRACK, 3);
    await expect(rack().locator('.slot')).toHaveCount(4, { timeout: 10_000 });
    const box = await rack().evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, top: el.scrollTop, bar: el.offsetWidth - el.clientWidth }));
    expect(box.scroll).toBeGreaterThan(box.client);
    expect(box.top).toBe(0);
    expect(box.bar).toBe(0);
    // The row keeps its size (--strip-rack-h, 40 px at scale 1, m5c-ui-mixconsole).
    expect(box.client).toBeLessThanOrEqual(40);
    await rack().hover();
    await page.mouse.wheel(0, 40);
    await expect.poll(() => rack().evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await rack().evaluate((el) => (el.scrollTop = 0));
    await page.getByTestId(`slot-bypass-${ids[2]}`).focus();
    await expect.poll(() => rack().evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // The Inspector lists all three, open by itself, no empty slot; the head's + adds (m5c-ui-channel-inspector).
    await page.getByTestId(`track-header-${TRACK}`).click();
    const section = page.locator('[data-part="inspector-inserts"]');
    await expect(section).not.toHaveClass(/\bshut\b/);
    await expect(section.locator('.islot:not(.empty)')).toHaveCount(3);
    await expect(section.locator('.islot.empty')).toHaveCount(0);
    await expect(section.locator('.sec-h')).toContainText('3');
    await expect(section.getByTestId('inspector-inserts-add')).toBeVisible();
  });

  test('the Inserts switch hides and shows every rack and survives a reload', async () => {
    await launch();
    await insertByProtocol(TRACK, 1);
    const racks = page.locator('[data-part="mixer-racks"]');
    await expect(racks).toBeVisible();
    const inserts = racks.getByTestId('rack-inserts');
    await expect(inserts).toHaveAttribute('aria-pressed', 'true');
    await inserts.click();
    await expect(inserts).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.strip .ins .slot')).toHaveCount(0);
    // No rack lit: no rack row at all (m5c-ui-mixconsole, UI redesign 3.4).
    await expect(rack()).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.locator('[data-part="mixer-racks"]').getByTestId('rack-inserts')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.strip .ins .slot')).toHaveCount(0);
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-inserts').click();
    await expect(slots()).toHaveCount(1);
  });

  test('a double-click on the core engine answers editor_failed, and the editor stays shut', async () => {
    await launch();
    const [slotId] = await insertByProtocol(TRACK, 1);
    await page.getByTestId(`slot-open-${slotId}`).dblclick();
    await expect(page.getByTestId('toast-message').filter({ hasText: 'editor_failed' })).toHaveCount(1);
    await expect(page.getByTestId(`slot-${slotId}`)).not.toHaveAttribute('data-editor', 'open');
  });

  test('a plan\'s plugin.set_bypass rings the bypass button and its plugin.remove dims the slot', async () => {
    await launch();
    const [first, second] = await insertByProtocol(TRACK, 2);
    const agent: Agent = await agentFor(app!);
    const plan = (await agent.tool('submit_plan', {
      steps: [
        { op: 'plugin.set_bypass', slotId: first, bypass: true },
        { op: 'plugin.remove', slotId: second },
      ],
    })).hash as string;
    await selectPlan(page, plan);
    await expect(page.getByTestId(`slot-bypass-${first}`)).toHaveClass(/\bghost\b/);
    await expect(page.getByTestId(`slot-${second}`)).toHaveClass(/\bghost-removed\b/);
    await expect(page.getByTestId(`slot-${second}`)).toHaveAttribute('data-ghost', '2');
  });
});

test.describe('block B: the editor on the desktop engine (Windows)', () => {
  test.skip(process.platform !== 'win32', 'editor ownership (GWLP_HWNDPARENT) is Windows, as editor.spec.ts');
  test.skip(!DESKTOP || !PLUGIN, 'set SIANN_DESKTOP_ENGINE_EXE and SIANN_TEST_PLUGIN_CLAP');

  test('Enter in the picker inserts and opens the editor, owned by the window; a double-click closes it', async () => {
    await launch({ engine: DESKTOP! });
    const file = path.basename(PLUGIN!);
    const install = (await installOf(file))!;
    if (!install.approved) await client!.call('plugin.approve', { format: install.format, path: install.path, approved: true });
    await rack().locator('.slot.empty').first().click();
    await expect(page.getByTestId('plugin-picker')).toBeVisible();
    await page.keyboard.type(path.basename(PLUGIN!, '.clap'));
    await expect(testPluginRow()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(slots()).toHaveCount(1);
    const slotId = (await slots().first().getAttribute('data-slot-id'))!;
    const slot = page.getByTestId(`slot-${slotId}`);
    await expect(slot).toHaveAttribute('data-editor', 'open');
    const shellWindow = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNativeWindowHandle().readBigUInt64LE(0).toString());
    const pid = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
    const owned = () =>
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OWNED_WINDOWS, '-ProcessId', String(pid)], { encoding: 'utf8' })
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .map((line) => line.trim().split(' '))
        .filter(([, owner, visible]) => owner === shellWindow && visible === 'True').length;
    await expect.poll(owned).toBe(1);
    await page.getByTestId(`slot-open-${slotId}`).dblclick();
    await expect(slot).not.toHaveAttribute('data-editor', 'open');
    await expect.poll(owned).toBe(0);
  });
});

test.describe('block C: reduced capabilities', () => {
  test('without features.plugins: no slot, switch or picker; no rack row; the Inspector\'s box; the tab row ends at its spacer', async () => {
    await launch({ plugin: false, env: { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-plugins.json') } });
    await expect(page.locator('.slot')).toHaveCount(0);
    await expect(page.locator('.islot')).toHaveCount(0);
    // No Inserts switch; Routing and Sends stay (m5b-ui-sends-buses: the fixture lists buses and sends).
    await expect(page.getByTestId('rack-inserts')).toHaveCount(0);
    await expect(page.locator('[data-part="mixer-racks"] button')).toHaveCount(2);
    await expect(page.getByTestId('plugin-picker')).toHaveCount(0);
    // Inserts lit by default but not available: no rack is shown, so no rack row (m5c-ui-mixconsole).
    for (const id of [TRACK, 'trk_two']) {
      await expect(rack(id)).toHaveCount(0);
      await expect(strip(id)).toHaveAttribute('data-racks', '0');
    }
    const last = await page.locator('[data-part="lower-tabs"]').evaluate((el) => el.lastElementChild?.className);
    expect(last).toBe('mixer-racks');
    await page.getByTestId(`track-header-${TRACK}`).click();
    // Left out, taking no space (11.2, m5c-ui-channel-inspector).
    await expect(page.locator('[data-part="inspector-inserts"]')).toHaveCount(0);
    await expect(page.locator('.inspector-hold')).toHaveCount(0);
  });

  test('without features.masterGain the master is the M5 meter', async () => {
    await launch({ plugin: false, env: { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-master.json') } });
    const master = page.getByTestId('mixer-strip-master');
    await expect(master.getByTestId('meter-master')).toBeVisible();
    await expect(master.getByTestId('peak-value-master')).toBeVisible();
    await expect(master.getByTestId('fader-master')).toHaveCount(0);
    await expect(master.locator('[role="slider"]')).toHaveCount(0);
    await expect(master.getByTestId('fader-value-master')).toHaveCount(0);
  });
});

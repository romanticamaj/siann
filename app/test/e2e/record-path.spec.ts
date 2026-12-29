// From plugged in to recording (m5c-ui-record-path; UI redesign 11.1, "From
// plugged in to recording"; UX review audio-setup, record-path), on the real
// engine with the fake device:
//
// a. a first start with the fake device's input, an empty project: T, Enter,
//    R and Record make a recording, and what the window sent between the open
//    project and the recording is one command.execute (track.add with its
//    track.set_input), one record.arm and one transport.record, with no
//    engine.select_device and no Studio Setup; after a restart with the same
//    user data the same actions record again. On macOS the input waits for
//    the first record enable (UI redesign 11.1, macOS; device-choice.ts): the
//    track is added without an input, and R opens the input, gives the track
//    the first free port and arms it, still one action: one
//    engine.select_device and one track.set_input more, no card;
// b. Record without an input open, by mouse and by keyboard: the card, its
//    focus, Escape, its action opening Studio Setup; Ctrl+Shift+R opens it too;
// c. nothing armed: the card's action arms the selected track;
// d. a track without an input: the input card from the header and from R,
//    the listbox's keys, a choice is one track.set_input and one record.arm
//    (on every OS: with a kept choice the input opens at once on macOS too);
// e. no device (every open of the fake device fails): the card;
// f. monitor: the menu (right-click, Shift+F10), the notice once per run and
//    never again after a restart, the latency row against engine.status and
//    its link to Studio Setup;
// g. a track whose input is beyond the open input: the input card with its
//    own title and sentence, and a choice replaces the input and arms;
// h. while a proposal is heard the input card opens from record enable with
//    its options aria-disabled and the edit guard's reason: a click, Enter
//    and Space choose nothing and send nothing, the listbox's keys and Escape
//    still work; with main heard again a choice sets the input and arms;
// i. on an engine without Studio Setup (engine.capabilities without
//    engine.devices and engine.select_device) the no-input and the no-device
//    cards are their title and sentence with no action, take the focus
//    themselves and close on Escape with the focus back on the button, and
//    the latency row is the figure alone.
//
// Waits are condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { translator } from '../../src/renderer/i18n/t';
import { inputLabel } from '../../src/renderer/model/input-ports';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT, type AudioChoice } from './support/launch';
import { agentFor, APP_DIR, launchApp, openSection, seedBundle, type SeedTrack } from './support/seed';

const MAC = process.platform === 'darwin';
const MOD = MAC ? 'Meta' : 'Control';
const RATE = 48000;
const t = translator('en');

interface Request {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.setTimeout(150_000);

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

function seed(tracks: readonly SeedTrack[]): void {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-record-path-'));
  sessionDir = seedBundle(scratch, tracks);
}

async function launch(options: { audio?: AudioChoice | null; engineArgs?: readonly string[]; env?: Record<string, string> } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], ...(options.audio !== undefined ? { audio: options.audio } : {}), ...(options.engineArgs ? { extraEngineArgs: options.engineArgs } : {}), ...(options.env ? { env: options.env } : {}) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  engine = await engineClient(page);
}

async function quit(): Promise<void> {
  engine?.close();
  engine = undefined;
  await app!.close();
  app = undefined;
}

async function inputOpen(): Promise<void> {
  await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null, { timeout: 20_000 }).not.toBeNull();
  await expect(page.getByTestId('transport-record')).not.toHaveAttribute('title', new RegExp(en['record.reason.noInput']));
}

async function sent(): Promise<Request[]> {
  return page.evaluate(() => {
    const client = (window as unknown as { __siannClient?: { sent(): Request[] } }).__siannClient;
    if (!client) throw new Error('window.__siannClient is missing (SIANN_SHELL_TEST=1)');
    return client.sent().map((r) => ({ method: r.method, params: r.params }));
  });
}

// The requests a gesture caused: polls and reads (a sync after a commit, the plan list) are not gestures.
const READ = /\.(status|devices|sync|fetch|list|capabilities|describe|get|subscribe|unsubscribe)$/;
// Nor is the Meter tab's reset when playback (here recording) starts (m5c-ui-media-meter).
const gestures = (requests: readonly Request[]) => requests.filter((r) => !READ.test(r.method) && r.method !== 'meter.reset_loudness');

async function armed(): Promise<string[]> {
  return (await engine!.call('engine.status')).armed as string[];
}

const card = () => page.getByTestId('record-card');

// A card's actions sit flush under its sentence, as the mockup's
// `.pop .acts{display:flex;gap:6px;flex-wrap:wrap}`: no line above them, no
// inset, nothing below (not the Plans tab's .acts).
async function actsFlush(root: Locator): Promise<void> {
  const acts = root.locator('.acts');
  const style = await acts.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { border: cs.borderTopWidth, padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' ') };
  });
  expect(style).toEqual({ border: '0px', padding: '0px 0px 0px 0px' });
  const text = (await root.locator('p').boundingBox())!;
  const button = (await acts.locator('button').first().boundingBox())!;
  expect(Math.abs(button.x - text.x)).toBeLessThan(1);
}
const header = (id: string) => page.getByTestId(`track-header-${id}`);

// The latency row is the mockup's .mini (`display:flex;justify-content:
// space-between;padding:2px 0 0 46px`): it starts under the In picker, past
// the label column, and the figure and the link stand on one line.
async function latencyRowAsDrawn(latency: Locator): Promise<void> {
  const figure = (await latency.locator('> span').boundingBox())!;
  const link = (await latency.getByRole('button').boundingBox())!;
  const pick = (await page.locator('[data-part="inspector-routing"] .irow .pick').first().boundingBox())!;
  expect(Math.abs(figure.x - pick.x), 'indented under the picker').toBeLessThan(1);
  expect(link.x, 'the link after the figure').toBeGreaterThanOrEqual(figure.x + figure.width - 0.5);
  expect(link.y < figure.y + figure.height && figure.y < link.y + link.height, 'one line').toBe(true);
}

async function focusProject(): Promise<void> {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
}

async function selectTrack(id: string): Promise<void> {
  await header(id).locator('.name').click();
  await expect(header(id)).toHaveAttribute('aria-selected', 'true');
  // The Inspector's Routing (the In row and its latency line) is shut by default (m5c-ui-channel-inspector).
  if ((await page.getByTestId('inspector-routing-toggle').count()) > 0) await openSection(page, 'routing');
}

// The running device's listed name (engine.devices), as the app names it.
async function deviceName(): Promise<string> {
  const id = ((await engine!.call('engine.status')).device as { id: string } | null)?.id ?? '';
  const listed = ((await engine!.call('engine.devices')).devices as Array<{ id: string; name?: string }> | undefined)?.find((d) => d.id === id);
  return listed?.name ?? id.slice(id.indexOf('/') + 1);
}

// T, Enter, R, Record: the three actions (adding a track as the panel proposes
// it, record enable, Record). Returns the new track's id once it records.
async function threeActions(): Promise<string> {
  const before = (await sent()).length;
  const count = ((await engine!.call('session.sync')).chunk as { root: { trackOrder: string[] } }).root.trackOrder.length;
  await focusProject();
  await page.keyboard.press('KeyT');
  // The panel proposes the first input no track uses (m0, then m1 after a restart that kept the first track).
  // On macOS no input is open yet: the panel has no port to propose.
  if (MAC) await expect(page.getByTestId('add-track-panel')).toBeVisible({ timeout: 15_000 });
  else await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', /^m\d$/, { timeout: 15_000 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('add-track-panel')).toBeHidden();
  const order = async () => ((await engine!.call('session.sync')).chunk as { root: { trackOrder: string[] } }).root.trackOrder;
  await expect.poll(async () => (await order()).length).toBeGreaterThan(count);
  const added = (await order()).at(-1)!;
  await expect(header(added)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('KeyR');
  await expect(page.getByTestId(`track-record-${added}`)).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  const caused = gestures((await sent()).slice(before));
  if (MAC) {
    // R opened the waiting input, the track took the first free port and was armed: no card.
    expect(caused.map((r) => r.method)).toEqual(['command.execute', 'engine.select_device', 'command.execute', 'record.arm', 'transport.record']);
    expect((caused[0]!.params.commands as Array<{ op: string }>).map((c) => c.op)).toEqual(['track.add']);
    expect(caused[1]!.params).toEqual({ id: 'fake', inputId: 'fake' });
    expect(caused[2]!.params.commands).toEqual([{ op: 'track.set_input', trackId: added, input: expect.objectContaining({ port: expect.any(Number) }) }]);
    expect(caused[3]!.params).toMatchObject({ trackId: added, armed: true });
    await expect(card()).toBeHidden();
  } else {
    expect(caused.map((r) => r.method)).toEqual(['command.execute', 'record.arm', 'transport.record']);
    expect((caused[0]!.params.commands as Array<{ op: string }>).map((c) => c.op)).toEqual(['track.add', 'track.set_input']);
  }
  await expect(page.getByTestId('studio-setup')).toBeHidden();
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => ((await engine!.call('session.sync')).chunk as { clips?: Array<{ trackId: string }> }).clips?.filter((c) => c.trackId === added).length ?? 0, { timeout: 20_000 }).toBe(1);
  return added;
}

// A first start's input: open at once on Windows and Linux; on macOS it waits
// for the first record enable, and Record says nothing is armed meanwhile.
async function firstStartInput(): Promise<void> {
  if (!MAC) return inputOpen();
  // The window read the device list (device-choice.ts) and the engine runs its device without an input.
  await expect.poll(async () => (await sent()).some((r) => r.method === 'engine.devices'), { timeout: 20_000 }).toBe(true);
  // 'none' while no device runs; the running device's input is null while none is open.
  await expect
    .poll(async () => {
      const device = (await engine!.call('engine.status')).device as { input: unknown } | null;
      return device ? device.input : 'none';
    }, { timeout: 20_000 })
    .toBeNull();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('title', en['record.reason.nothingArmed'], { timeout: 20_000 });
  expect((await sent()).filter((r) => r.method === 'engine.select_device')).toEqual([]);
}

test('a: from a first start with an interface, T, Enter, R and Record record; after a restart nothing has to be set again', async () => {
  seed([]);
  // A first start: no kept device, so the window opens the fake device with its input (on macOS at R).
  await launch({ audio: null });
  await firstStartInput();
  await expect(page.getByTestId('start-view')).toBeHidden();
  const selectsBefore = (await sent()).filter((r) => r.method === 'engine.select_device').length;
  await threeActions();
  expect((await sent()).filter((r) => r.method === 'engine.select_device').length).toBe(selectsBefore + (MAC ? 1 : 0));
  await page.keyboard.press(`${MOD}+KeyS`);
  await quit();

  // The same user data: SIANN's own choice was not kept (only the user's is),
  // so the restart opens the device with its input again, by itself.
  await launch({ audio: null });
  await firstStartInput();
  await threeActions();
  expect((await sent()).filter((r) => r.method === 'engine.select_device' && r.params.inputId !== 'fake')).toEqual([]);
});

test('b: Record without an input open opens its card by mouse and by keyboard; Escape returns the focus; the action opens Studio Setup', async () => {
  seed([{ id: 'trk_vox', name: 'Vox', input: { port: 0, channels: 1 } }]);
  await launch();
  const record = page.getByTestId('transport-record');
  await expect(record).toHaveAttribute('title', en['record.reason.noInput']);
  await expect(record).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(record).toHaveAttribute('aria-expanded', 'false');
  await record.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card()).toHaveAttribute('role', 'dialog');
  await expect(record).toHaveAttribute('aria-expanded', 'true');
  await expect(card().locator('b.t')).toHaveText(t('record.card.title'));
  await expect(card().locator('p')).toHaveText(t('record.card.noInput', { device: await deviceName() }));
  await expect(page.getByTestId('record-card-action')).toBeFocused();
  await expect(page.getByTestId('record-card-action')).toHaveText(t('record.card.studioSetup'));
  await actsFlush(card());
  // The card is labelled and described by its text.
  await expect(card()).toHaveAccessibleName(t('record.card.title'));
  await page.keyboard.press('Escape');
  await expect(card()).toBeHidden();
  await expect(record).toBeFocused();
  // Enter on the focused button opens it again; a click outside closes it.
  await page.keyboard.press('Enter');
  await expect(card()).toBeVisible();
  await page.mouse.click(700, 500);
  await expect(card()).toBeHidden();
  // Ctrl+Shift+R (the transport's record key) opens it at Record and sends nothing.
  await focusProject();
  await page.keyboard.press(`${MOD}+Shift+KeyR`);
  await expect(card()).toBeVisible();
  expect((await sent()).filter((r) => r.method === 'transport.record')).toEqual([]);
  await page.getByTestId('record-card-action').press('Enter');
  await expect(card()).toBeHidden();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
});

test('c: nothing armed: the card names the selected track and its action arms it', async () => {
  seed([
    { id: 'trk_a', name: 'Alpha', input: { port: 0, channels: 1 } },
    { id: 'trk_b', name: 'Beta', input: { port: 1, channels: 1 } },
  ]);
  await launch({ audio: FAKE_INPUT });
  await inputOpen();
  await selectTrack('trk_b');
  const record = page.getByTestId('transport-record');
  await expect(record).toHaveAttribute('title', en['record.reason.nothingArmed']);
  await record.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('p')).toHaveText(t('record.card.nothingArmed'));
  await expect(page.getByTestId('record-card-action')).toHaveText(t('record.card.arm', { track: 'Beta' }));
  await page.getByTestId('record-card-action').click();
  await expect(card()).toBeHidden();
  await expect.poll(armed).toEqual(['trk_b']);
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  expect((await sent()).filter((r) => r.method === 'transport.record')).toEqual([]);
});

test('d: a track without an input: the input card from its record enable and from R; a choice sets the input and arms it', async () => {
  seed([
    { id: 'trk_a', name: 'Alpha' },
    { id: 'trk_m', name: 'Bare' },
  ]);
  await launch({ audio: FAKE_INPUT });
  await inputOpen();
  const button = page.getByTestId('track-record-trk_m');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
  await button.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('b.t')).toHaveText(t('record.card.trackInputTitle', { track: 'Bare' }));
  const list = card().getByRole('listbox');
  const options = list.getByRole('option');
  // The track's width first (a seeded track is stereo): the pair, then the two mono ports.
  // m5c-ui-io-names: the fake device's channel names, the pair's their stem.
  await expect(options).toHaveText([/1\/2\s*Fake In$/, /1\s*Fake In 1$/, /2\s*Fake In 2$/]);
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(options.nth(2)).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Escape');
  await expect(card()).toBeHidden();
  await expect(button).toBeFocused();
  // R on the selected track opens the same card.
  await selectTrack('trk_m');
  await focusProject();
  await selectTrack('trk_m');
  await page.keyboard.press('KeyR');
  await expect(card()).toBeVisible();
  const before = (await sent()).length;
  await page.keyboard.press('Enter');
  await expect(card()).toBeHidden();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  // The card's levels (engine.input_meters while it shows them, m5c-ui-io-names) are no gesture.
  const caused = gestures((await sent()).slice(before)).filter((r) => r.method !== 'engine.input_meters');
  expect(caused.map((r) => r.method)).toEqual(['command.execute', 'record.arm']);
  expect(caused[0]!.params.commands).toEqual([{ op: 'track.set_input', trackId: 'trk_m', input: { port: 0, channels: 2 } }]);
  expect(caused[1]!.params).toMatchObject({ trackId: 'trk_m', armed: true });
  expect(await armed()).toEqual(['trk_m']);
});

test('e: with no device Record and record enable open the no-device card', async () => {
  seed([{ id: 'trk_vox', name: 'Vox', input: { port: 0, channels: 1 } }]);
  // Every open of the fake device fails.
  await launch({ engineArgs: ['--fake-open-failures', '1000'] });
  const record = page.getByTestId('transport-record');
  await expect(record).toHaveAttribute('title', en['record.reason.noDevice']);
  await record.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('p')).toHaveText(t('record.card.noDevice'));
  await page.keyboard.press('Escape');
  await page.getByTestId('track-record-trk_vox').click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('p')).toHaveText(t('record.card.noDevice'));
  await page.getByTestId('record-card-action').click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  // No code in the transport's tooltips (11.1).
  await page.keyboard.press('Escape');
  expect(await page.getByTestId('transport-play').getAttribute('title')).not.toMatch(/device_open_failed/);
});

test('f: the monitor menu, the notice once per run and never after Don\'t remind again, the latency row and its link', async () => {
  seed([{ id: 'trk_vox', name: 'Vox', input: { port: 0, channels: 1 } }]);
  await launch({ audio: FAKE_INPUT });
  await inputOpen();
  await selectTrack('trk_vox');
  const monitor = page.locator('[data-part="inspector-monitor"]');
  const latency = page.getByTestId('monitor-latency');
  await expect(monitor).toHaveAttribute('aria-haspopup', 'menu');
  await expect(latency).toBeHidden();
  await expect(latency).toHaveAttribute('aria-hidden', 'true');
  // Its kept box is one line of the row's small text, not a field's height.
  const kept = { height: await latency.evaluate((el) => el.getBoundingClientRect().height) };
  expect(kept.height).toBeLessThan((await page.locator('[data-part="inspector-routing"] .irow .pick').first().boundingBox())!.height);

  // The menu: a right-click; Off is checked.
  await monitor.click({ button: 'right' });
  const menu = page.getByTestId('monitor-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('role', 'menu');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
  await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveText(new RegExp(t('monitor.menu.off')));
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A click turns it on: one track.set_monitor input, then the notice.
  await monitor.click();
  await expect.poll(async () => (await sent()).filter((r) => r.method === 'command.execute').flatMap((r) => r.params.commands as Array<Record<string, unknown>>).filter((c) => c.op === 'track.set_monitor')).toEqual([{ op: 'track.set_monitor', trackId: 'trk_vox', monitor: 'input' }]);
  const notice = page.getByTestId('monitor-notice');
  await expect(notice).toBeVisible();
  await expect(notice.locator('b.t')).toHaveText(t('monitor.notice.title', { track: 'Vox' }));
  await expect(page.getByTestId('monitor-notice-ok')).toBeFocused();
  await actsFlush(notice);
  // The latency row: the engine's round trip at the session rate.
  const frames = (await engine!.call('engine.status')).monitorRoundTripFrames as number;
  expect(frames).toBeGreaterThan(0);
  await expect(latency).toBeVisible();
  await expect(latency.locator('b.num')).toHaveText(`${((frames / RATE) * 1000).toFixed(1)} ms`);
  await latencyRowAsDrawn(latency);
  expect((await latency.boundingBox())!.height, 'shown or hidden, the row is as high').toBeCloseTo(kept.height, 0);
  await page.getByTestId('monitor-notice-ok').click();
  await expect(notice).toBeHidden();
  // Off and on again: no notice in this run.
  await monitor.click();
  await expect(latency).toBeHidden();
  await monitor.click();
  await expect(monitor).toHaveAttribute('aria-pressed', 'true');
  await expect(notice).toBeHidden();
  // Shift+F10: the menu by keyboard, on the checked item; Auto.
  await monitor.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused();
  await menu.getByRole('menuitemradio', { name: new RegExp(t('monitor.menu.auto')) }).click();
  await expect(menu).toBeHidden();
  await expect(monitor).toHaveAttribute('title', t('monitor.tooltip', { mode: t('monitor.mode.auto') }));
  // The link opens Studio Setup (auto while not armed: no latency; back to always).
  await monitor.click({ button: 'right' });
  await menu.getByRole('menuitemradio', { name: new RegExp(t('monitor.menu.always')) }).click();
  await expect(latency).toBeVisible();
  await latency.getByRole('button', { name: t('monitor.adjustBuffer') }).click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  // The buffer is chosen there (m5c-ui-setup-complete): another size of the
  // fake device, and the row shows the engine's new round trip.
  const sizes = page.getByTestId('setup-buffer').getByRole('radio');
  await expect(sizes.first()).toBeEnabled();
  const other = page.getByTestId('setup-buffer').locator('[role="radio"][aria-checked="false"]').last();
  const size = (await other.textContent())!;
  await other.click();
  await expect(page.getByTestId('setup-buffer').locator('[role="radio"][aria-checked="true"]')).toHaveText(size);
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
  await expect.poll(async () => ((await engine!.call('engine.status')).device as { bufferFrames: number } | null)?.bufferFrames).toBe(Number(size));
  await page.getByTestId('setup-close').click();
  await expect(page.getByTestId('studio-setup')).toBeHidden();
  await expect.poll(async () => (await engine!.call('engine.status')).monitorRoundTripFrames as number).not.toBe(frames);
  const after = (await engine!.call('engine.status')).monitorRoundTripFrames as number;
  await expect(latency.locator('b.num')).toHaveText(`${((after / RATE) * 1000).toFixed(1)} ms`);
  await monitor.click();
  await expect(monitor).toHaveAttribute('aria-pressed', 'false');
  await quit();

  // A new run: the notice again; Don't remind again ends it for good.
  await launch();
  await inputOpen();
  await selectTrack('trk_vox');
  await page.locator('[data-part="inspector-monitor"]').click();
  await expect(page.getByTestId('monitor-notice')).toBeVisible();
  await page.getByTestId('monitor-notice-never').click();
  await expect(page.getByTestId('monitor-notice')).toBeHidden();
  await page.locator('[data-part="inspector-monitor"]').click();
  await quit();
  await launch();
  await inputOpen();
  await selectTrack('trk_vox');
  await page.locator('[data-part="inspector-monitor"]').click();
  await expect(page.locator('[data-part="inspector-monitor"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('monitor-latency')).toBeVisible();
  await expect(page.getByTestId('monitor-notice')).toBeHidden();
});

// The input a track records from, as the document has it (null: none).
async function trackInput(id: string): Promise<{ port: number; channels: number } | null> {
  const chunk = (await engine!.call('session.sync')).chunk as { tracks?: Array<{ id: string; input?: { port: number; channels: number } }> };
  return chunk.tracks?.find((track) => track.id === id)?.input ?? null;
}

test('g: a track whose input is beyond the open input: its own card; a choice replaces the input and arms it', async () => {
  // The fake device opens two inputs: the fifth is beyond them.
  const beyond = { port: 4, channels: 1 };
  seed([
    { id: 'trk_a', name: 'Alpha', input: { port: 0, channels: 1 } },
    { id: 'trk_far', name: 'Far', input: beyond },
  ]);
  await launch({ audio: FAKE_INPUT });
  await inputOpen();
  const button = page.getByTestId('track-record-trk_far');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toHaveAttribute('title', new RegExp(t('record.reason.inputUnavailable', { track: 'Far' })));
  await button.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('b.t')).toHaveText(t('record.card.unavailableTitle', { track: 'Far' }));
  await expect(card().locator('p')).toHaveText(t('record.card.unavailable', { input: inputLabel(beyond, Number.MAX_SAFE_INTEGER, t) }));
  await expect(card().getByRole('listbox')).toHaveAttribute('aria-label', t('record.card.inputs', { track: 'Far' }));
  const options = card().getByRole('option');
  await expect(options).toHaveCount(3);
  await expect(options.first()).toBeFocused();
  for (const option of await options.all()) await expect(option).not.toHaveAttribute('aria-disabled', 'true');
  const before = (await sent()).length;
  await page.getByTestId('record-card-option-m1').click();
  await expect(card()).toBeHidden();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  const caused = gestures((await sent()).slice(before)).filter((r) => r.method !== 'engine.input_meters');
  expect(caused.map((r) => r.method)).toEqual(['command.execute', 'record.arm']);
  expect(caused[0]!.params.commands).toEqual([{ op: 'track.set_input', trackId: 'trk_far', input: { port: 1, channels: 1 } }]);
  expect(await armed()).toEqual(['trk_far']);
  expect(await trackInput('trk_far')).toEqual({ port: 1, channels: 1 });
});

test('h: while a proposal is heard the input card\'s options are disabled with the guard\'s reason and choose nothing; with main heard a choice sets the input and arms', async () => {
  seed([
    { id: 'trk_a', name: 'Alpha', input: { port: 0, channels: 1 } },
    { id: 'trk_m', name: 'Bare' },
  ]);
  await launch({ audio: FAKE_INPUT });
  await inputOpen();
  // A proposal, heard: a plan on Alpha, approved and proposed, its branch chosen.
  const agent = await agentFor(app!);
  const plan = (await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: 'trk_a', gainMilliDb: -6000 }] })).hash as string;
  await engine!.call('plan.approve', { plan });
  const branch = (await engine!.call('plan.propose', { plan })).branch as string;
  await engine!.call('audition.hear', { side: branch });
  expect((await engine!.call('session.inspect')).heard).toBe(branch);
  const head = (await engine!.call('session.inspect')).revision as string;

  // Record enable is engine state, so its card still opens (UI redesign 10.11, 22).
  const button = page.getByTestId('track-record-trk_m');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
  await button.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card().locator('b.t')).toHaveText(t('record.card.trackInputTitle', { track: 'Bare' }));
  await expect(card().locator('p')).toHaveText(t('record.card.trackInput'));
  const options = card().getByRole('option');
  await expect(options).toHaveCount(3);
  // Every option says why it chooses nothing.
  for (const option of await options.all()) {
    await expect(option).toHaveAttribute('aria-disabled', 'true');
    await expect(option).toHaveAttribute('title', en['guard.structural']);
  }
  // The list keeps its one tab stop and its keys.
  await expect(options.first()).toBeFocused();
  await expect(card().locator('[role="option"][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toBeFocused();
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  // A click, Enter and Space choose nothing: the card stays and nothing is sent.
  const before = (await sent()).length;
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  await options.first().click({ force: true });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await engine!.call('session.inspect');
  await expect(card()).toBeVisible();
  expect(gestures((await sent()).slice(before)).filter((r) => r.method !== 'engine.input_meters')).toEqual([]);
  expect(await armed()).toEqual([]);
  expect(await trackInput('trk_m')).toBeNull();
  expect((await engine!.call('session.inspect')).revision).toBe(head);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  // Escape closes it with the focus back on its button.
  await page.keyboard.press('Escape');
  await expect(card()).toBeHidden();
  await expect(button).toBeFocused();

  // An open card follows the guard: with main heard again its options choose.
  await button.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(options.first()).toHaveAttribute('aria-disabled', 'true');
  await engine!.call('audition.hear', { side: 'main' });
  for (const option of await options.all()) {
    await expect(option).not.toHaveAttribute('aria-disabled', 'true');
    await expect(option).not.toHaveAttribute('title', en['guard.structural']);
  }
  const then = (await sent()).length;
  await page.getByTestId('record-card-option-m0').click();
  await expect(card()).toBeHidden();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  // The Plans tab reads its plan's preview again after the commit: a read, no gesture.
  const caused = gestures((await sent()).slice(then)).filter((r) => r.method !== 'engine.input_meters' && r.method !== 'plan.preview');
  expect(caused.map((r) => r.method)).toEqual(['command.execute', 'record.arm']);
  expect(caused[0]!.params.commands).toEqual([{ op: 'track.set_input', trackId: 'trk_m', input: { port: 0, channels: 1 } }]);
  expect(await armed()).toEqual(['trk_m']);
});

// engine.capabilities as the full engine answers it, without Studio Setup's two methods.
function withoutStudioSetup(): string {
  const file = path.join(scratch, 'caps-no-studio-setup.json');
  const fixture = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as { methods: string[] };
  fixture.methods = fixture.methods.filter((m) => m !== 'engine.devices' && m !== 'engine.select_device');
  fs.writeFileSync(file, JSON.stringify(fixture));
  return file;
}

// A card without an action: its title and sentence, nothing to press, the
// focus on the card itself; Escape closes it with the focus back on `button`.
async function reasonAlone(button: Locator, sentence: string | RegExp): Promise<void> {
  await button.click({ force: true });
  await expect(card()).toBeVisible();
  await expect(card()).toHaveAttribute('role', 'dialog');
  await expect(card().locator('b.t')).toHaveText(t('record.card.title'));
  await expect(card().locator('p')).toHaveText(sentence);
  await expect(page.getByTestId('record-card-action')).toHaveCount(0);
  await expect(card().locator('button, [role="option"], .acts')).toHaveCount(0);
  await expect(card()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card()).toBeHidden();
  await expect(button).toBeFocused();
}

test('i: without Studio Setup the no-input and no-device cards are the reason alone, and the latency row has no link', async () => {
  seed([{ id: 'trk_vox', name: 'Vox', input: { port: 0, channels: 1 } }]);
  const env = { SIANN_TEST_CAPABILITIES: withoutStudioSetup() };
  // No input open: the window cannot ask for one.
  await launch({ env });
  const record = page.getByTestId('transport-record');
  // The reason alone in the tooltip too: no hint at a Studio Setup that is not there.
  await expect(record).toHaveAttribute('title', en['record.reason.noInput']);
  const before = (await sent()).length;
  const noInput = new RegExp(`^${en['record.card.noInput'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{device\\}', '.+')}$`);
  await reasonAlone(record, noInput);
  await reasonAlone(page.getByTestId('track-record-trk_vox'), noInput);
  await expect(page.getByTestId('studio-setup')).toHaveCount(0);
  expect(gestures((await sent()).slice(before))).toEqual([]);
  expect((await sent()).filter((r) => r.method === 'engine.devices' || r.method === 'engine.select_device')).toEqual([]);

  // The latency row: with an input open (opened from outside the window) and
  // the track monitoring, the figure alone, no Adjust buffer.
  await engine!.call('engine.select_device', { id: 'fake', inputId: 'fake' });
  await inputOpen();
  await selectTrack('trk_vox');
  await page.locator('[data-part="inspector-monitor"]').click();
  await expect(page.getByTestId('monitor-notice')).toBeVisible();
  await page.getByTestId('monitor-notice-ok').click();
  const latency = page.getByTestId('monitor-latency');
  await expect(latency).toBeVisible();
  const frames = (await engine!.call('engine.status')).monitorRoundTripFrames as number;
  await expect(latency.locator('b.num')).toHaveText(`${((frames / RATE) * 1000).toFixed(1)} ms`);
  await expect(latency.getByRole('button')).toHaveCount(0);
  await expect(latency).not.toContainText(t('monitor.adjustBuffer'));

  // No device (every open of the fake device fails): the same, for Record and record enable.
  await quit();
  await launch({ env, engineArgs: ['--fake-open-failures', '1000'] });
  const blocked = page.getByTestId('transport-record');
  await expect(blocked).toHaveAttribute('title', en['record.reason.noDevice']);
  await reasonAlone(blocked, t('record.card.noDevice'));
  await reasonAlone(page.getByTestId('track-record-trk_vox'), t('record.card.noDevice'));
  await expect(page.getByTestId('studio-setup')).toHaveCount(0);
});

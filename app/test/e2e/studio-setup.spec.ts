// Studio Setup end to end (m5c-ui-device-choice; UI redesign 11.1; Protocol
// engine v0, engine.devices, engine.select_device, engine.status): the real
// siann-engine on the fake device. Choosing is one engine.select_device at
// once, with no Apply; the choice is kept in <userData>/audio-device.json and
// selected again after a restart; a kept device that is missing falls back,
// says so and is not overwritten; a first start opens an input (at the first
// record enable on macOS). With every open of the fake device refused
// (--fake-open-failures) and a device backoff long enough that the engine does
// not retry during the test, the transport's tooltip names Studio Setup, a
// click on a transport button opens it, and a refusal is said in words with
// the engine's message behind Details. A Windows computer's devices are
// answered by support/device-route.ts, for the driver kinds, the locked
// controls and the return to the device that ran.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { contrastOf } from './support/contrast';
import { routeDevices } from './support/device-route';
import { engineClient } from './support/engine-client';
import { audioChoicePath, type AudioChoice } from './support/launch';
import { launchApp, seedBundle } from './support/seed';

// The button on the device line (model/studio-setup.ts, panelAction): a Mac's
// window offers Audio MIDI Setup there whatever runs; elsewhere it is the
// driver's control panel, and absent for a device without one (the fake device).
const MAC = process.platform === 'darwin';

let scratch = '';
let sessionDir = '';
let userData = '';
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-studio-setup-'));
  userData = path.join(scratch, 'user-data');
  sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Alpha', input: { port: 0, channels: 1 } }]);
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(options: { audio?: AudioChoice | null; args?: readonly string[] } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData, languages: ['en-US'], extraEngineArgs: options.args ?? [], ...(options.audio !== undefined ? { audio: options.audio } : {}) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

async function selects(): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(() => window.__siannClient!.sent().filter((r) => r.method === 'engine.select_device').map((r) => ({ ...r.params })));
}

async function openFromMenu(): Promise<void> {
  await expect
    .poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('studio.setup')?.label ?? null))
    .toBe(en['menu.studioSetup']);
  await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
  await expect(page.getByTestId('studio-setup')).toBeVisible();
}

const kept = () => JSON.parse(fs.readFileSync(audioChoicePath(userData), 'utf8')) as Record<string, unknown>;
const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);

test('choosing the input takes effect at once, is kept, and is selected again after a restart; the session holds no device id', async () => {
  await launch();
  await openFromMenu();
  await phase('running');
  const dialog = page.getByTestId('studio-setup');
  await expect(page.getByTestId('setup-output').locator('option:checked')).toHaveText('fake');
  await expect(page.getByTestId('setup-input').locator('option:checked')).toHaveText(en['setup.noInput']);
  // One kind of device: no driver row (the footer's buffer sizes are the one radio group). No Apply, and no control panel
  // (on macOS the device line's button is Audio MIDI Setup).
  await expect(dialog.locator('.setup-dev').getByRole('radiogroup')).toHaveCount(0);
  // The port columns' own buttons (link, main output, Test; m5c-ui-io-names) aside.
  await expect(dialog.locator('button:not([role]):not([data-testid=io-ports] button)')).toHaveText(['', ...(MAC ? [en['setup.audioMidiSetup']] : []), en['setup.done']]);
  expect(await selects()).toEqual([]);

  await page.getByTestId('setup-input').selectOption('fake');
  await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake' }]);
  await phase('running');
  await expect(page.getByTestId('setup-input')).toHaveValue('fake');
  await expect(page.getByTestId('setup-banner')).toHaveCount(0);
  await expect(page.getByTestId('setup-rate')).toContainText('48 kHz');
  await expect(page.getByTestId('setup-rate')).toContainText(en['setup.rateSame']);
  await expect(page.getByTestId('setup-buffer')).toContainText(/\d+/);
  await expect(page.getByTestId('setup-roundtrip')).toContainText(/\d+\.\d ms/);
  expect(await selects()).toHaveLength(1);
  await expect.poll(() => kept()).toEqual({ schema: 'siann.audio-device.v1', output: 'fake', input: 'fake' });
  await page.getByTestId('setup-close').click();
  await expect(dialog).toBeHidden();
  expect(await selects()).toHaveLength(1);

  await app!.close();
  await launch();
  await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake' }]);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('title', en['record.reason.nothingArmed']);
  expect(await page.evaluate(() => JSON.stringify(window.__siannClient!.sent().filter((r) => r.method === 'command.execute')))).not.toContain('fake');
  await app!.close();
  app = undefined;
  // No file of the project names the device.
  const files = fs.readdirSync(sessionDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(fs.readFileSync(file).includes('fake'), file).toBe(false);
});

test('a first start opens an input of the default output: at once on Windows and Linux, at the first record enable on macOS', async () => {
  await launch({ audio: null });
  const record = page.getByTestId('track-record-trk_a');
  if (MAC) {
    await expect(record).not.toHaveAttribute('aria-disabled', 'true');
    expect(await selects()).toEqual([]);
  } else {
    await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake' }]);
    await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  }
  await record.click();
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  expect(await selects()).toEqual([{ id: 'fake', inputId: 'fake' }]);
  // SIANN made that selection, not the user: nothing is kept.
  expect(fs.existsSync(audioChoicePath(userData))).toBe(false);
});

test('a kept device that is missing: the default runs, a toast and the dialog say so, and the kept choice stays', async () => {
  const choice = { output: 'ASIO/Scarlett 4i4 USB', input: null };
  await launch({ audio: choice });
  const line = en['setup.notice.missing'].replace('{device}', 'Scarlett 4i4 USB');
  await expect(page.getByTestId('toast-message')).toContainText(line);
  expect(await page.getByTestId('toast-message').textContent()).not.toContain('ASIO/');
  await page.getByTestId('toast-action').click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await expect(page.getByTestId('setup-banner')).toContainText(line);
  await phase('running');
  expect(kept()).toEqual({ schema: 'siann.audio-device.v1', ...choice });
});

test('with no device a click on the transport opens Studio Setup, and a refusal is said in words with the code behind Details', async () => {
  // Every open of the fake device refused; no retry while the test runs.
  await launch({ args: ['--fake-open-failures', '5', '--device-backoff', '600000:600000:600000'] });
  const play = page.getByTestId('transport-play');
  await expect(play).toHaveAttribute('aria-disabled', 'true');
  await expect(play).toHaveAttribute('title', `${en['transport.noDevice']}\n${en['transport.studioSetupHint']}`);
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  await play.click({ force: true });
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  expect(await page.evaluate(() => window.__siannClient!.sent().filter((r) => r.method.startsWith('transport.')).length)).toBe(0);
  await phase('failed');
  // The engine retries its current device by itself: the start sent nothing.
  expect(await selects()).toEqual([]);
  // Nothing runs, so the list asks for a device and the failed one can be chosen.
  await expect(page.getByTestId('setup-output').locator('option:checked')).toHaveText(en['setup.choose']);
  await page.getByTestId('setup-output').selectOption('fake');
  const banner = page.locator('.banner.err');
  await expect(banner).toContainText(en['setup.refused.title'].replace('{device}', 'fake'));
  await expect(banner).toContainText(en['setup.reason.inUse']);
  await expect(banner).not.toContainText('Switched back');
  const code = banner.locator('code');
  await expect(code).toBeHidden();
  await banner.locator('summary').click();
  await expect(code).toBeVisible();
  await expect(code).toContainText('device_open_failed');
  // No device ran before it, so there is nothing to go back to: one selection.
  expect(await selects()).toEqual([{ id: 'fake' }]);
  await page.getByTestId('setup-retry').click();
  await expect.poll(selects).toEqual([{ id: 'fake' }, { id: 'fake' }]);
  await phase('failed');
});

test('choosing while recording asks first: Cancel sends nothing, the confirmation ends the recording and sends one selection', async () => {
  await launch({ audio: { output: 'fake', input: 'fake' } });
  const enable = page.getByTestId('track-record-trk_a');
  await expect(enable).not.toHaveAttribute('aria-disabled', 'true');
  await enable.click();
  await expect(enable).toHaveAttribute('aria-pressed', 'true');
  const record = page.getByTestId('transport-record');
  await record.click();
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  const before = (await selects()).length;
  await openFromMenu();
  await page.getByTestId('setup-input').selectOption('');
  const confirm = page.locator('.setup-confirm');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(en['setup.confirm.recording']);
  // The shared question (m5c-ui-feedback-window): Keep recording is the safe answer.
  await confirm.getByTestId('setup-confirm-1').click();
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId('setup-input')).toHaveValue('fake');
  expect(await selects()).toHaveLength(before);
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('setup-input').selectOption('');
  await confirm.getByTestId('setup-confirm-0').click();
  await expect.poll(async () => (await selects()).slice(before)).toEqual([{ id: 'fake' }]);
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => kept().input).toBe(null);
});

test('a Windows computer: the driver kinds by keyboard, one ASIO list, locked while opening, and a refusal that returns to the device that ran', async () => {
  const asio = 'ASIO/Focusrite USB ASIO';
  await launch({ audio: { output: asio, input: asio } });
  const route = await routeDevices(page, { id: asio, inputId: asio });
  await openFromMenu();
  await phase('running');
  const radios = page.getByTestId('studio-setup').locator('.setup-dev').getByRole('radio');
  await expect(radios).toHaveText([en['setup.kind.asio'], en['setup.kind.shared'], en['setup.kind.exclusive'], en['setup.kind.lowLatency']]);
  await expect(page.getByTestId('setup-kind-asio')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('studio-setup')).toContainText(en['setup.hint.asio']);
  await expect(page.getByTestId('setup-input')).toHaveCount(0);

  // The arrow keys choose the next kind, as a radio group does.
  const release = route.hold();
  await page.getByTestId('setup-kind-asio').focus();
  await page.keyboard.press('ArrowRight');
  await phase('opening');
  await expect(page.getByTestId('setup-state')).toHaveText(en['setup.state.opening']);
  for (const control of await page.getByTestId('studio-setup').locator('select, [role=radio]').all()) await expect(control).toBeDisabled();
  await expect(page.getByTestId('setup-kind-shared')).toHaveAttribute('aria-checked', 'true');
  release();
  await phase('running');
  const speakers = { id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' };
  expect(route.selects).toEqual([speakers]);
  await expect(page.getByTestId('setup-kind-shared')).toBeFocused();
  await expect(page.getByTestId('setup-output').locator('option:checked')).toHaveText('Speakers (Realtek)');
  await expect(page.getByTestId('setup-input').locator('option:checked')).toHaveText('Microphone (Realtek)');
  await expect.poll(() => kept()).toEqual({ schema: 'siann.audio-device.v1', output: speakers.id, input: speakers.inputId });

  route.refused.add(asio);
  await page.getByTestId('setup-kind-asio').click();
  const banner = page.getByTestId('setup-banner');
  await expect(banner).toContainText(en['setup.refused.title'].replace('{device}', 'Focusrite USB ASIO'));
  await expect(banner).toContainText(en['setup.refused.returned'].replace('{device}', 'Speakers (Realtek)'));
  await phase('running');
  expect(route.selects.slice(1)).toEqual([{ id: asio, inputId: asio }, speakers]);
  // What is kept is still the last device that worked.
  expect(kept().output).toBe(speakers.id);
  // Escape closes the dialog alone.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('studio-setup')).toBeHidden();
});

// ---- m5c-ui-status-first-run: the device list follows engine.devices_changed
// (the test-only --test-device-list, whose file the engine reads again when it
// changes), a device that cannot open and comes back, no device, and a device
// lost while it ran (support/device-route.ts's `lost`).

const fakeRow = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, type: 'fake', name, inputChannels: 2, outputChannels: 2, ...extra });

function writeList(file: string, rows: readonly unknown[]): void {
  // Written whole, then renamed: the engine never reads half a file.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(rows));
  // On Windows the rename is refused (EPERM) while the engine has the list open
  // to read it; try again for a moment.
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(`${file}.tmp`, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt >= 50) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

const deviceReads = () => page.evaluate(() => window.__siannClient!.sent().filter((r) => r.method === 'engine.devices').length);

test('the device lists follow the engine\'s devices_changed while the dialog is open', async () => {
  const list = path.join(scratch, 'devices.json');
  writeList(list, [fakeRow('fake', 'fake', { isDefault: true })]);
  await launch({ audio: { output: 'fake', input: 'fake' }, args: ['--test-device-list', list] });
  await openFromMenu();
  await phase('running');
  await expect(page.getByTestId('setup-output').locator('option')).toHaveText(['fake']);
  // A device is connected: the list grows without reopening the window.
  writeList(list, [fakeRow('fake', 'fake', { isDefault: true }), fakeRow('fake/USB Interface', 'USB Interface')]);
  await expect(page.getByTestId('setup-output').locator('option')).toHaveText(['fake', 'USB Interface']);
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  // And it goes again.
  writeList(list, [fakeRow('fake', 'fake', { isDefault: true })]);
  await expect(page.getByTestId('setup-output').locator('option')).toHaveText(['fake']);
});

test('a device that cannot open: the error banner, the code only behind Details, gone once the engine\'s own retry opens it', async () => {
  // Three refused opens, the engine retrying every 2 s: it opens after about 6 s.
  await launch({ args: ['--fake-open-failures', '3', '--device-backoff', '2000:2000:600000'] });
  await page.getByTestId('device').click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  const banner = page.getByTestId('setup-banner');
  await expect(banner).toHaveAttribute('data-kind', 'failed');
  await expect(banner).toHaveClass(/\bbanner err\b/);
  await expect(banner).toContainText(en['setup.reason.inUse']);
  await expect(banner.getByTestId('setup-retry')).toHaveText(en['setup.retry']);
  const code = banner.locator('code');
  await expect(code).toBeHidden();
  await expect(banner.locator('p')).not.toContainText('device_open_failed');
  // Nothing was chosen: the engine opens the device by itself, and the banner goes.
  await expect(banner).toHaveCount(0, { timeout: 20_000 });
  await phase('running');
  expect(await selects()).toEqual([]);
});

test('no device: the empty state with its checks, and Rescan reads the list again', async () => {
  const list = path.join(scratch, 'devices.json');
  writeList(list, []);
  await launch({ args: ['--test-device-list', list] });
  await openFromMenu();
  await phase('none');
  const empty = page.getByTestId('setup-empty');
  await expect(empty).toContainText(en['setup.noneFound']);
  await expect(empty.locator('li')).toHaveCount(2);
  await expect(empty.locator('li').first()).toHaveText(en['setup.none.check1']);
  const before = await deviceReads();
  await page.getByTestId('setup-rescan').click();
  await expect.poll(deviceReads).toBeGreaterThan(before);
  await phase('none');
  // The device is connected: the window shows it without being reopened.
  writeList(list, [fakeRow('fake', 'fake', { isDefault: true })]);
  await phase('running');
  await expect(empty).toHaveCount(0);
});

test('a device lost while it ran: a toast, the warning banner with Retry now and Use the default output, and both gone when it returns', async () => {
  const asio = 'ASIO/Focusrite USB ASIO';
  await launch({ audio: { output: asio, input: asio } });
  const route = await routeDevices(page, { id: asio, inputId: asio });
  await openFromMenu();
  await phase('running');
  route.lost = true;
  await phase('lost');
  // The segment's sentence is small text that carries meaning: at least 4.5:1 (UI redesign 11.2).
  await expect(page.getByTestId('device')).toHaveAttribute('data-state', 'lost');
  expect(await contrastOf(page.getByTestId('device'))).toBeGreaterThanOrEqual(4.5);
  const banner = page.getByTestId('setup-banner');
  await expect(banner).toHaveAttribute('data-kind', 'lost');
  await expect(banner).toHaveClass(/\bbanner warn\b/);
  await expect(banner).toContainText(en['setup.lost.title'].replace('{device}', 'Focusrite USB ASIO'));
  await expect(banner.getByTestId('setup-retry')).toHaveText(en['setup.retryNow']);
  await expect(banner.getByTestId('setup-fallback')).toHaveText(en['setup.useDevice'].replace('{device}', 'Speakers (Realtek)'));
  await expect(page.getByTestId('studio-setup')).not.toContainText('device_lost');
  await expect(page.getByTestId('toast-message').first()).toContainText(en['setup.toast.lost'].replace('{device}', 'Focusrite USB ASIO'));
  // Use the default output: one selection, through the same choice as the lists.
  await banner.getByTestId('setup-fallback').click();
  await expect.poll(() => route.selects).toEqual([{ id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' }]);
  await phase('running');
  await expect(banner).toHaveCount(0);
  // Lost again, then back by itself: the banner goes and a toast says so.
  route.lost = true;
  await phase('lost');
  route.lost = false;
  await phase('running');
  await expect(page.getByTestId('setup-banner')).toHaveCount(0);
  await expect(page.getByTestId('toast-message').last()).toContainText(en['setup.toast.back'].replace('{device}', 'Speakers (Realtek)'));
});

test('the start view\'s Use it opens Studio Setup, where the ASIO driver opening, its refusal and the return are seen', async () => {
  // A first start (no bundle, no kept choice) on a Windows computer with an ASIO driver.
  app = await launchApp({ sessionDir: null, userData, languages: ['en-US'], audio: null });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const asio = 'ASIO/Focusrite USB ASIO';
  const speakers = { id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' };
  const route = await routeDevices(page, speakers);
  await expect(page.getByTestId('start-asio')).toBeVisible();
  // The ASIO line is small text that carries meaning: at least 4.5:1 (UI redesign 11.2).
  expect(await contrastOf(page.getByTestId('start-asio'))).toBeGreaterThanOrEqual(4.5);
  // The driver is busy: Use it opens the window, which shows it opening, then the refusal and the return.
  route.refused.add(asio);
  const release = route.hold();
  await page.getByTestId('start-asio-use').click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await phase('opening');
  release();
  const banner = page.getByTestId('setup-banner');
  await expect(banner).toContainText(en['setup.refused.title'].replace('{device}', 'Focusrite USB ASIO'));
  await expect(banner).toContainText(en['setup.refused.returned'].replace('{device}', 'Speakers (Realtek)'));
  await phase('running');
  expect(route.selects).toEqual([{ id: asio, inputId: asio }, speakers]);
  await page.getByTestId('setup-close').click();
  await expect(page.getByTestId('studio-setup')).toBeHidden();
  // Nothing was kept: the line is still there.
  await expect(page.getByTestId('start-asio')).toBeVisible();
  // Free again: Use it opens the window and the driver runs there.
  route.refused.clear();
  await page.getByTestId('start-asio-use').click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await phase('running');
  await expect(page.getByTestId('setup-kind-asio')).toHaveAttribute('aria-checked', 'true');
  expect(route.selects.at(-1)).toEqual({ id: asio, inputId: asio });
});

// ---- m5c-ui-setup-complete: the rate and the buffer size, remembered per
// device and applied at the next start (a restart with the same user data), a
// remembered value the device no longer offers dropped with the device open,
// and the control panel. On the real engine's fake device (rates 44.1, 48 and
// 96 kHz, sizes 64 to 1024, one buffer of latency each way, no control panel);
// a Windows computer's kinds through support/device-route.ts, since the fake
// device has no control panel and never a fixed value.

const deviceNow = async () => {
  const engine = await engineClient(page);
  try {
    return (await engine.call('engine.status', {})).device as { sampleRate: number; bufferFrames: number };
  } finally {
    engine.close();
  }
};

test('rate and buffer are chosen from the device\'s own values, follow engine.status, and are applied again at the next start', async () => {
  await launch({ audio: { output: 'fake', input: 'fake' } });
  await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake' }]);
  await openFromMenu();
  await phase('running');
  const buffer = page.getByTestId('setup-buffer');
  const radios = buffer.getByRole('radio');
  await expect(radios).toHaveText(['64', '128', '256', '512', '1024']);
  await expect(radios.nth(2)).toHaveAttribute('aria-checked', 'true');
  await expect(buffer.locator('.scale')).toHaveText(en['setup.scale.low'] + en['setup.scale.stable']);
  // Each size says its round trip: the open one measured, the others estimated.
  await expect(radios.nth(2)).toHaveAttribute('title', en['setup.bufferRadio'].replace('{size}', '256').replace('{ms}', '10.7 ms'));
  await expect(radios.nth(1)).toHaveAttribute('title', en['setup.bufferRadio'].replace('{size}', '128').replace('{ms}', en['setup.estimate'].replace('{ms}', '5.3')));
  // The fake device has no control panel of its own.
  if (MAC) await expect(page.getByTestId('setup-panel')).toHaveText(en['setup.audioMidiSetup']);
  else await expect(page.getByTestId('setup-panel')).toHaveCount(0);
  // An unselected size is small text that carries meaning (UI redesign 11.2).
  expect(await contrastOf(radios.nth(0))).toBeGreaterThanOrEqual(4.5);

  await radios.nth(1).click();
  await expect.poll(async () => (await selects()).at(-1)).toEqual({ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 128 });
  await phase('running');
  await expect.poll(deviceNow).toMatchObject({ sampleRate: 48000, bufferFrames: 128 });
  await expect(page.getByTestId('setup-roundtrip').locator('.big')).toHaveText('5.3 ms');
  await expect(radios.nth(1)).toBeFocused();
  // The arrow keys move the choice, as a radio group does.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await selects()).at(-1)).toEqual({ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 64 });
  await phase('running');
  await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(radios.nth(0)).toBeFocused();
  await radios.nth(1).click();
  await phase('running');

  const rate = page.getByTestId('setup-rate').locator('select');
  await expect(rate.locator('option')).toHaveText(['44.1 kHz', en['setup.projectRate'].replace('{khz}', '48'), '96 kHz']);
  await rate.selectOption('44100');
  await expect.poll(async () => (await selects()).at(-1)).toEqual({ id: 'fake', inputId: 'fake', sampleRate: 44100, bufferFrames: 128 });
  await phase('running');
  await expect.poll(deviceNow).toMatchObject({ sampleRate: 44100, bufferFrames: 128 });
  await expect(page.getByTestId('setup-rate')).toContainText(en['setup.rateDiffers'].replace('{khz}', '48'));
  await expect(page.getByTestId('setup-roundtrip').locator('.big')).toHaveText('5.8 ms');
  await expect(page.getByTestId('setup-roundtrip').locator('.big')).not.toHaveClass(/\bwarn\b/);
  // 1024 samples at 44.1 kHz: 46.4 ms, in the warning colour.
  await radios.nth(4).click();
  await phase('running');
  const big = page.getByTestId('setup-roundtrip').locator('.big');
  await expect(big).toHaveText('46.4 ms');
  await expect(big).toHaveClass(/\bwarn\b/);
  const colours = await big.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--warn-2)';
    el.parentElement!.appendChild(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(el).color, want];
  });
  expect(colours[0]).toBe(colours[1]);
  await expect.poll(() => kept()).toEqual({ schema: 'siann.audio-device.v1', output: 'fake', input: 'fake', settings: { fake: { sampleRate: 44100, bufferFrames: 1024 } } });

  // The next start opens the device at the remembered values.
  await app!.close();
  await launch();
  await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake', sampleRate: 44100, bufferFrames: 1024 }]);
  await expect.poll(deviceNow).toMatchObject({ sampleRate: 44100, bufferFrames: 1024 });
  await openFromMenu();
  await phase('running');
  await expect(page.getByTestId('setup-buffer').getByRole('radio').nth(4)).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('setup-rate').locator('select')).toHaveValue('44100');
});

test('a remembered size the device does not offer is dropped, with the device opened all the same', async () => {
  await launch({ audio: { output: 'fake', input: 'fake', settings: { fake: { bufferFrames: 2048 } } } });
  await expect.poll(selects).toEqual([{ id: 'fake', inputId: 'fake', bufferFrames: 2048 }, { id: 'fake', inputId: 'fake' }]);
  await expect.poll(deviceNow).toMatchObject({ bufferFrames: 256 });
  await expect.poll(() => kept()).toEqual({ schema: 'siann.audio-device.v1', output: 'fake', input: 'fake' });
  await openFromMenu();
  await phase('running');
  await expect(page.getByTestId('setup-banner')).toHaveCount(0);
});

test('a Windows computer: Windows audio\'s rate and size are read-only and say so, ASIO has its Control Panel, exclusive mode lists its many sizes', async () => {
  const asio = 'ASIO/Focusrite USB ASIO';
  await launch({ audio: { output: asio, input: asio } });
  const route = await routeDevices(page, { id: asio, inputId: asio });
  await openFromMenu();
  await phase('running');
  // ASIO: the driver's own panel, one request per click; its six sizes a row.
  // A Mac's window has Audio MIDI Setup on that button, whatever the answered devices are
  // (panelAction; both in test/unit/studio-setup.test.tsx): it is read here and not pressed.
  const panel = page.getByTestId('setup-panel');
  if (MAC) {
    await expect(panel).toHaveText(en['setup.audioMidiSetup']);
  } else {
    await expect(panel).toHaveText(en['setup.controlPanel']);
    await panel.click();
    await expect.poll(() => route.panels).toBe(1);
    await panel.click();
    await expect.poll(() => route.panels).toBe(2);
  }
  await expect(page.getByTestId('setup-buffer').getByRole('radio')).toHaveCount(6);
  await expect(page.getByTestId('setup-rate').locator('select')).toBeEnabled();

  // Windows audio: Windows sets the rate and the one size.
  await page.getByTestId('setup-kind-shared').click();
  await phase('running');
  if (!MAC) await expect(panel).toHaveCount(0);
  const fixed = (value: string) => en['setup.fixed'].replace('{value}', value).replace('{by}', en['setup.fixedBy.windows']);
  const rate = page.getByTestId('setup-rate').locator('select');
  const size = page.getByTestId('setup-buffer').locator('select');
  await expect(rate).toBeDisabled();
  await expect(rate).toHaveText(fixed('48 kHz'));
  await expect(size).toBeDisabled();
  await expect(size).toHaveText(fixed('480'));
  // A read-only value's text is the whole message: it keeps 4.5:1 (UI redesign 11.2).
  expect(await contrastOf(rate)).toBeGreaterThanOrEqual(4.5);
  expect(await contrastOf(size)).toBeGreaterThanOrEqual(4.5);
  await expect(page.getByTestId('setup-buffer').getByRole('radio')).toHaveCount(0);
  expect(route.selects.at(-1)).toEqual({ id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' });

  // Exclusive mode: nine sizes, a list whose options carry the round trip.
  await page.getByTestId('setup-kind-exclusive').click();
  await phase('running');
  await expect(size).toBeEnabled();
  await expect(size.locator('option')).toHaveCount(9);
  await size.selectOption('128');
  await expect.poll(() => route.selects.at(-1)).toEqual({ id: 'Windows Audio (Exclusive Mode)/Speakers (Realtek)', inputId: 'Windows Audio (Exclusive Mode)/Microphone (Realtek)', sampleRate: 48000, bufferFrames: 128 });
  await phase('running');
  await expect(size).toHaveValue('128');
});

test('a rate or a size the running device refuses: the host goes back, nothing more is sent, the record is kept and the banner names the value', async () => {
  const asio = 'ASIO/Focusrite USB ASIO';
  await launch({ audio: { output: asio, input: asio } });
  const route = await routeDevices(page, { id: asio, inputId: asio });
  await openFromMenu();
  await phase('running');
  const radios = page.getByTestId('setup-buffer').getByRole('radio');
  await expect(radios).toHaveText(['32', '64', '128', '256', '512', '1024']);
  await expect(radios.nth(3)).toHaveAttribute('aria-checked', 'true');
  const before = fs.readFileSync(audioChoicePath(userData), 'utf8');
  route.refuseValue = (selection) => selection.bufferFrames === 1024 || selection.sampleRate === 96000;
  const banner = page.getByTestId('setup-banner');
  const q = (key: 'setup.refused.buffer' | 'setup.refused.rate' | 'setup.refused.kept', values: Record<string, string>) => Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, v), en[key] as string);

  await radios.nth(5).click();
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(q('setup.refused.buffer', { device: 'Focusrite USB ASIO', size: '1024' }));
  await expect(banner).toContainText(q('setup.refused.kept', { device: 'Focusrite USB ASIO' }));
  await expect(banner).toContainText(en['setup.reason.value']);
  await expect(banner).not.toContainText(en['setup.reason.inUse']);
  await expect(banner.locator('summary')).toBeVisible();
  await phase('running');
  await expect(radios.nth(3)).toHaveAttribute('aria-checked', 'true');
  // One request, no bare selection after it (it would reset the device), and the record as it was.
  expect(route.selects).toEqual([{ id: asio, inputId: asio, sampleRate: 48000, bufferFrames: 1024 }]);
  expect(fs.readFileSync(audioChoicePath(userData), 'utf8')).toBe(before);

  // A rate: the same, and the banner says the rate.
  const rate = page.getByTestId('setup-rate').locator('select');
  await rate.selectOption('96000');
  await expect(banner).toContainText(q('setup.refused.rate', { device: 'Focusrite USB ASIO', khz: '96' }));
  await expect(banner).toContainText(en['setup.reason.value']);
  await expect(rate).toHaveValue('48000');
  expect(route.selects).toEqual([
    { id: asio, inputId: asio, sampleRate: 48000, bufferFrames: 1024 },
    { id: asio, inputId: asio, sampleRate: 96000, bufferFrames: 256 },
  ]);
  expect(fs.readFileSync(audioChoicePath(userData), 'utf8')).toBe(before);

  // A size the device takes clears the banner.
  route.refuseValue = null;
  await radios.nth(2).click();
  await phase('running');
  await expect(banner).toHaveCount(0);
  await expect(radios.nth(2)).toHaveAttribute('aria-checked', 'true');
});

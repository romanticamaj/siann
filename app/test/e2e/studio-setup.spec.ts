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
import { routeDevices } from './support/device-route';
import { audioChoicePath, type AudioChoice } from './support/launch';
import { launchApp, seedBundle } from './support/seed';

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
  // One kind of device: no driver row. No Apply, and nothing of the second phase.
  await expect(dialog.getByRole('radiogroup')).toHaveCount(0);
  await expect(dialog.getByRole('button')).toHaveText(['', en['setup.done']]);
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
  if (process.platform === 'darwin') {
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
  // The start's own selection of the kept device was refused too.
  await expect(page.getByTestId('toast-message')).toContainText(en['setup.notice.refused'].replace('{device}', 'fake'));
  const before = (await selects()).length;
  const play = page.getByTestId('transport-play');
  await expect(play).toHaveAttribute('aria-disabled', 'true');
  await expect(play).toHaveAttribute('title', `device_open_failed: ${en['transport.noDevice']}\n${en['transport.studioSetupHint']}`);
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  await play.click({ force: true });
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  expect(await page.evaluate(() => window.__siannClient!.sent().filter((r) => r.method.startsWith('transport.')).length)).toBe(0);
  await phase('failed');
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
  expect((await selects()).slice(before)).toEqual([{ id: 'fake' }]);
  await page.getByTestId('setup-retry').click();
  await expect.poll(async () => (await selects()).slice(before)).toEqual([{ id: 'fake' }, { id: 'fake' }]);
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
  await confirm.getByTestId('confirm-cancel').click();
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId('setup-input')).toHaveValue('fake');
  expect(await selects()).toHaveLength(before);
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('setup-input').selectOption('');
  await confirm.getByTestId('confirm-ok').click();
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
  const radios = page.getByTestId('studio-setup').getByRole('radio');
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

// Recording in the UI end to end (m5b-ui-recording; UI redesign UR-8, 3.1,
// 3.3, 3.5; 10.11, 16 to 21): the app on the real siann-engine and the paced
// fake device, whose two outputs loop back to two inputs once the input is
// opened (engine.select_device {id: "fake", inputId: "fake"}, from a second
// protocol client). The input a recording takes is the loopback of a seeded
// clip playing on another track. At 240 BPM a bar is one second.
//
// - Record enable from the header, the strip, the Inspector and R; a second
//   client arms and sets an input and the window follows; the input selector
//   sends track.set_input.
// - Record's disabled reasons: no input open (a click opens its card,
//   m5c-ui-record-path), nothing armed.
// - A recording after a one-bar count-in starts at the record position and,
//   stopped after four bars, is one clip of at least four bars; while it
//   runs a red clip grows on the armed track with no React commit per frame;
//   Ctrl+Z removes the committed clip.
// - Ctrl+Shift+R (Cmd+Shift+R on macOS), sent as the window receives a key
//   (through before-input-event), records: exactly one transport.record.
// - Punch in and out at the locators give a clip of exactly [left, right).
// - Monitor: the monitored track's meter shows its input (the seeded clip's
//   loopback, the track's fader lowered so the loop decays), and nothing with
//   monitoring off.
// - The engine killed while recording: the restarted engine lists the takes
//   and the window offers Keep and Discard per take.
// - The edit guard (4.5 C5; 10.11, 22): while a proposal is heard Record, the
//   In selector and the monitor are disabled with the guard's reason and the
//   keys send nothing; record enable still arms.
// - Against capabilities without features.recording none of the controls
//   exists.
// - A loop recording (m6b-ui-loop-record): the red clip is the running pass, its
//   passes are clips with the heard one on top, Record and the In selector wait
//   for the commit (the engine's --test-hold-commit), a recording that went on
//   after an overflow (--record-ring-frames, --test-writer-stall-millis) is one
//   toast when it ends; without features.loopRecording the app is M5b's.
//
// Waits are condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT } from './support/launch';
import { agentFor, launchApp, openSection, seedBundle, selectPlan } from './support/seed';

const RATE = 48000;
// 240 BPM: one bar of four quarter notes is one second.
const BAR = RATE;
const FIXTURES = path.resolve(__dirname, '..', 'unit', 'fixtures');

interface Request {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

interface Clip {
  readonly id: string;
  readonly trackId: string;
  readonly position: { readonly value: string };
  readonly length: string;
}

interface RecordingClip {
  readonly takeId: string;
  readonly trackId: string;
  readonly start: string;
  readonly end: string;
  readonly columns: number;
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.setTimeout(120_000);

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-recording-'));
  // The source plays the seeded square wave every second for twelve seconds.
  sessionDir = seedBundle(
    scratch,
    [
      { id: 'trk_src', name: 'Source' },
      { id: 'trk_rec', name: 'Vox', input: { port: 0, channels: 1 } },
      { id: 'trk_rec2', name: 'Keys', input: { port: 1, channels: 1 } },
    ],
    Array.from({ length: 12 }, (_, i) => ({ id: `clp_src_${i}`, trackId: 'trk_src', at: i })),
    { tempoMilliBpm: 240000 },
  );
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(env: Record<string, string> = {}, options: { input?: boolean } = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env, ...(options.input === false ? {} : { audio: FAKE_INPUT }) });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  engine = await engineClient(page);
  await expect(page.getByTestId('clip-count')).toHaveText('12');
  if (options.input !== false) await inputOpen();
}

// The fake device with its input: the outputs loop back to the inputs.
async function openInput(): Promise<void> {
  await engine!.call('engine.select_device', { id: 'fake', inputId: 'fake' });
  await inputOpen();
}

async function inputOpen(): Promise<void> {
  await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  // The window's engine.status poll has seen the input.
  await expect(page.getByTestId('transport-record')).not.toHaveAttribute('title', new RegExp(en['record.reason.noInput']));
}

async function sent(): Promise<Request[]> {
  return page.evaluate(() => {
    const client = (window as unknown as { __siannClient?: { sent(): Request[] } }).__siannClient;
    if (!client) throw new Error('window.__siannClient is missing (SIANN_SHELL_TEST=1)');
    return client.sent().map((r) => ({ method: r.method, params: r.params }));
  });
}

async function commands(op: string): Promise<Array<Record<string, unknown>>> {
  return (await sent())
    .filter((r) => r.method === 'command.execute')
    .flatMap((r) => (r.params.commands as Array<Record<string, unknown>>) ?? [])
    .filter((c) => c.op === op);
}

async function hook<T>(name: string): Promise<T> {
  return page.evaluate((called) => {
    const hooks = (window as unknown as { __siannTimeline?: Record<string, () => unknown> }).__siannTimeline;
    if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
    return hooks[called]!();
  }, name) as Promise<T>;
}

async function playhead(): Promise<number> {
  const at = await page.evaluate(() => (window as unknown as { __siannTransport?: { playhead(): string | null } }).__siannTransport?.playhead() ?? null);
  return at === null ? -1 : Number(at);
}

async function clips(): Promise<Clip[]> {
  const sync = await engine!.call('session.sync');
  return ((sync.chunk as { clips?: Clip[] }).clips ?? []).filter((c) => !c.id.startsWith('clp_src_'));
}

async function armed(): Promise<string[]> {
  return (await engine!.call('engine.status')).armed as string[];
}

// The computed colour of a token, resolved by a probe element (the form
// getComputedStyle gives a button's colour in).
async function tokenColor(name: string): Promise<string> {
  return page.evaluate((token) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${token})`;
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);
}

const recordColor = () => page.getByTestId('transport-record').evaluate((el) => getComputedStyle(el).color);

const header = (id: string) => page.getByTestId(`track-header-${id}`);

async function selectTrack(id: string): Promise<void> {
  await header(id).locator('.name').click();
  await expect(header(id)).toHaveAttribute('aria-selected', 'true');
}

async function focusProject(): Promise<void> {
  const box = await page.getByTestId('timeline-canvas').boundingBox();
  if (!box) throw new Error('no canvas');
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
}

async function openOptions() {
  // force: Record may be aria-disabled (nothing armed), which Playwright's actionability check refuses; a person's right-click is not.
  await page.getByTestId('transport-record').click({ button: 'right', force: true });
  const panel = page.getByTestId('record-options');
  await expect(panel).toBeVisible();
  return panel;
}

test('record enable from the header, the strip, the Inspector and R; another client\'s arming and input show; the input selector sends track.set_input', async () => {
  await launch();
  // Each id of the mockup's recording parts is in the window.
  for (const part of ['transport-record']) await expect(page.locator(`[data-part="${part}"]`)).toHaveCount(1);
  await expect(header('trk_rec').locator('[data-part-of="record"]')).toHaveCount(1);
  await expect(page.getByTestId('mixer-strip-trk_rec').locator('[data-part-of="record"]')).toHaveCount(1);

  const headerRecord = page.getByTestId('track-record-trk_rec');
  const stripRecord = page.getByTestId('strip-record-trk_rec');
  await headerRecord.click();
  await expect(headerRecord).toHaveAttribute('aria-pressed', 'true');
  await expect(stripRecord).toHaveAttribute('aria-pressed', 'true');
  expect(await armed()).toEqual(['trk_rec']);
  await stripRecord.click();
  await expect(headerRecord).toHaveAttribute('aria-pressed', 'false');
  expect(await armed()).toEqual([]);

  await selectTrack('trk_rec');
  for (const part of ['inspector-record', 'inspector-monitor']) await expect(page.locator(`[data-part="${part}"]`)).toHaveCount(1);
  await page.locator('[data-part="inspector-record"]').click();
  await expect(headerRecord).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-part="inspector-record"]').click();
  await expect(headerRecord).toHaveAttribute('aria-pressed', 'false');
  // R arms the selected track from the project zone.
  await focusProject();
  await selectTrack('trk_rec');
  await page.keyboard.press('KeyR');
  await expect(headerRecord).toHaveAttribute('aria-pressed', 'true');
  const arms = (await sent()).filter((r) => r.method === 'record.arm');
  expect(arms.map((r) => r.params.armed)).toEqual([true, false, true, false, true]);

  // Another connection sets an input on the source and arms it: the window follows.
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_src', input: { port: 1, channels: 1 } }] });
  await engine!.call('record.arm', { trackId: 'trk_src', armed: true });
  await expect(page.getByTestId('track-record-trk_src')).toHaveAttribute('aria-pressed', 'true');
  await selectTrack('trk_src');
  // m5c-ui-io-names: the port's number and the fake device's channel name.
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input-name')).toHaveText('Fake In 2');

  // The input picker (track-io's listbox): the open input's mono ports, its stereo pair and No input.
  await selectTrack('trk_rec2');
  const select = page.getByTestId('inspector-input');
  await select.click();
  await expect(page.locator('.input-menu [role=option]')).toHaveCount(4);
  await page.getByTestId('input-option-s0').click();
  await expect.poll(async () => (await commands('track.set_input')).at(-1)).toEqual({ op: 'track.set_input', trackId: 'trk_rec2', input: { port: 0, channels: 2 } });
  await expect(page.getByTestId('inspector-input-name')).toHaveText('Fake In');
});

test('Record is disabled with its reason: no input open opens its card; nothing armed', async () => {
  await launch({}, { input: false });
  const record = page.getByTestId('transport-record');
  await expect(record).toHaveAttribute('aria-disabled', 'true');
  // Drawn as a disabled transport button: dimmed, not the red of .tbtn.rec.
  expect(await recordColor()).toBe(await tokenColor('--tx-4'));
  await expect(record).toHaveAttribute('title', en['record.reason.noInput']);
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  // The click opens the card (m5c-ui-record-path), not Studio Setup itself.
  await record.click({ force: true });
  await expect(page.getByTestId('record-card')).toBeVisible();
  await expect(page.getByTestId('studio-setup')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('record-card')).toBeHidden();
  await openInput();
  await expect(record).toHaveAttribute('title', en['record.reason.nothingArmed']);
  expect(await recordColor()).toBe(await tokenColor('--tx-4'));
  await record.click({ force: true });
  expect((await sent()).filter((r) => r.method === 'transport.record')).toEqual([]);
  // Arming enables it.
  await page.getByTestId('track-record-trk_rec').click();
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  expect(await recordColor()).toBe(await tokenColor('--rec'));
});

test('a recording after a one-bar count-in starts at the record position, grows a red clip with no React commit per frame, and Ctrl+Z removes it', async () => {
  await launch({ SIANN_SHELL_PROFILING: '1' });
  // The source's loopback is the only input: the recording track's monitor is off.
  const panel = await openOptions();
  // The box shows the engine's state, so it turns once the answer is in.
  await panel.getByTestId('record-option-count-in').click();
  await expect(panel.getByTestId('record-option-count-in')).toBeChecked();
  await panel.getByTestId('record-option-count-in-bars').fill('1');
  await panel.getByTestId('record-option-count-in-bars').press('Enter');
  await expect.poll(async () => (await engine!.call('engine.status')).countIn).toEqual({ enabled: true, bars: 1 });
  await page.keyboard.press('Escape');
  await page.getByTestId('track-record-trk_rec').click();
  await expect(page.getByTestId('track-record-trk_rec')).toHaveAttribute('aria-pressed', 'true');
  // Armed, Record's tooltip says what it will do (m5c-ui-transport: the line under the top bar).
  await expect(page.getByTestId('transport-record')).toHaveAttribute('title', /count-in 1 bar/);
  const before = (await clips()).length;
  const recordAt = 0;
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  // The red clip appears once the take has its first frame, at the record position.
  await expect.poll(async () => (await hook<RecordingClip[]>('recordingClips')).length, { timeout: 10_000 }).toBe(1);
  const first = (await hook<RecordingClip[]>('recordingClips'))[0]!;
  expect(first.trackId).toBe('trk_rec');
  expect(Number(first.start)).toBe(recordAt);
  // It grows at display rate with a live waveform, and React commits nothing per frame.
  const commits = () => page.evaluate(() => (window as unknown as { __siannCommits?: number }).__siannCommits ?? 0);
  const startCommits = await commits();
  const startEnd = Number(first.end);
  await expect.poll(async () => Number((await hook<RecordingClip[]>('recordingClips'))[0]?.end ?? 0)).toBeGreaterThan(startEnd + BAR);
  expect(await commits()).toBeLessThanOrEqual(startCommits + 2);
  expect((await hook<RecordingClip[]>('recordingClips'))[0]!.columns).toBeGreaterThan(0);
  // Past four bars, stop.
  await expect.poll(playhead, { timeout: 20_000 }).toBeGreaterThan(recordAt + 4 * BAR + BAR / 4);
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await clips()).length).toBe(before + 1);
  const recorded = (await clips()).find((c) => c.trackId === 'trk_rec')!;
  expect(recorded.id).toMatch(/^clp_take_/);
  expect(Number(recorded.position.value)).toBe(recordAt);
  expect(Number(recorded.length)).toBeGreaterThanOrEqual(4 * BAR);
  // The red clip gave way to the committed one.
  await expect.poll(async () => (await hook<RecordingClip[]>('recordingClips')).length).toBe(0);
  // One revision: Ctrl+Z removes it.
  await focusProject();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => (await clips()).length).toBe(before);
});

test('Ctrl/Cmd+Shift+R, as the window receives it, reaches the renderer and records: exactly one transport.record', async () => {
  await launch();
  await page.getByTestId('track-record-trk_rec').click();
  await expect(page.getByTestId('track-record-trk_rec')).toHaveAttribute('aria-pressed', 'true');
  await focusProject();
  // sendInputEvent goes through before-input-event, where the main process
  // takes the reload keys; Playwright's keyboard (CDP input) would bypass it.
  const modifier = process.platform === 'darwin' ? 'meta' : 'control';
  await app!.evaluate(({ BrowserWindow }, mod) => {
    const contents = BrowserWindow.getAllWindows()[0]!.webContents;
    const modifiers: Array<'control' | 'meta' | 'shift'> = [mod, 'shift'];
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers });
  }, modifier);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  const records = async () => (await sent()).filter((r) => r.method === 'transport.record').length;
  await expect.poll(records).toBe(1);
  // No second one follows (a menu accelerator or a repeat).
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  expect(await records()).toBe(1);
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  expect(await records()).toBe(1);
});

test('punch in and out at the locators record exactly [left, right)', async () => {
  await launch();
  const left = 1 * BAR;
  const right = 3 * BAR;
  await engine!.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(left), right: String(right) }] });
  // I and O toggle the punch; the panel shows it.
  await focusProject();
  await page.keyboard.press('KeyI');
  await page.keyboard.press('KeyO');
  await expect.poll(async () => (await engine!.call('engine.status')).punch).toEqual({ in: true, out: true });
  const panel = await openOptions();
  await expect(panel.getByTestId('record-option-punch-in')).toBeChecked();
  await expect(panel.getByTestId('record-option-punch-out')).toBeChecked();
  await page.keyboard.press('Escape');
  await page.getByTestId('track-record-trk_rec').click();
  await expect(page.getByTestId('track-record-trk_rec')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  // The punch-out ends the recording by itself; playback goes on.
  await expect.poll(async () => (await clips()).length, { timeout: 20_000 }).toBe(1);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  const recorded = (await clips())[0]!;
  expect(recorded.trackId).toBe('trk_rec');
  expect(recorded.position.value).toBe(String(left));
  expect(recorded.length).toBe(String(right - left));
  await page.getByTestId('transport-stop').click();
});

test('monitor shows the input on the track\'s meter, and nothing with monitoring off', async () => {
  await launch();
  // The monitored track's fader 20 dB down: its output loops back into its input and decays.
  await engine!.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_rec', gainMilliDb: -20000 }] });
  await selectTrack('trk_rec');
  const monitor = page.locator('[data-part="inspector-monitor"]');
  await expect(monitor).toHaveAttribute('aria-pressed', 'false');
  const peak = () => page.evaluate(() => (window as unknown as { __siannMeters?: { read(ref: string): { peak: number } | null } }).__siannMeters?.read('track:trk_rec')?.peak ?? 0);
  await page.getByTestId('transport-play').click();
  await expect.poll(playhead).toBeGreaterThan(BAR / 2);
  // Off: the track has no clip, its meter reads nothing.
  for (let i = 0; i < 5; i += 1) expect(await peak()).toBe(0);
  await monitor.click();
  await expect(monitor).toHaveAttribute('aria-pressed', 'true');
  await expect(monitor).toHaveAttribute('title', new RegExp(en['monitor.mode.input']));
  expect((await commands('track.set_monitor')).at(-1)).toEqual({ op: 'track.set_monitor', trackId: 'trk_rec', monitor: 'input' });
  await expect.poll(peak, { timeout: 10_000 }).toBeGreaterThan(0.01);
  await monitor.click();
  await expect(monitor).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(peak, { timeout: 10_000 }).toBe(0);
  await page.getByTestId('transport-stop').click();
});

test('after the engine dies while recording, the pending takes are listed with Keep and Discard', async () => {
  await launch();
  await page.getByTestId('track-record-trk_rec').click();
  await page.getByTestId('track-record-trk_rec2').click();
  await expect.poll(armed).toEqual(['trk_rec', 'trk_rec2']);
  const watcher = await engineClient(page, { events: true });
  await page.getByTestId('transport-record').click();
  // Both takes made a second durable before the kill.
  await expect
    .poll(
      () => {
        const last = watcher.ofType('record.changed').at(-1) as { takes?: Array<{ durableFrames: string }> } | undefined;
        return (last?.takes ?? []).filter((t) => Number(t.durableFrames) >= RATE).length;
      },
      { timeout: 20_000 },
    )
    .toBe(2);
  const takes = (watcher.ofType('record.changed').at(-1) as unknown as { takes: Array<{ takeId: string; trackId: string }> }).takes;
  watcher.close();
  engine?.close();
  engine = undefined;
  const pid = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
  expect(pid).not.toBeNull();
  process.kill(pid!);
  await expect(page.getByTestId('status')).not.toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 30_000 });
  engine = await engineClient(page);
  expect(((engine.auth.pendingTakes as Array<{ takeId: string }>) ?? []).map((t) => t.takeId).sort()).toEqual(takes.map((t) => t.takeId).sort());
  const dialog = page.getByTestId('pending-takes');
  await expect(dialog).toBeVisible();
  const keep = takes.find((t) => t.trackId === 'trk_rec')!;
  const discard = takes.find((t) => t.trackId === 'trk_rec2')!;
  await expect(dialog.getByTestId(`pending-take-${keep.takeId}`)).toContainText('Vox');
  await expect(dialog.getByTestId(`pending-take-${discard.takeId}`)).toContainText('Keys');
  await dialog.getByTestId(`pending-take-keep-${keep.takeId}`).click();
  await expect.poll(async () => (await clips()).map((c) => c.id)).toEqual([`clp_${keep.takeId}`]);
  // Discard asks first (m5c-ui-feedback-window, fix round 2; UI redesign
  // 11.1, "What is asked"): Cancel is the default, Enter on Discard take does
  // nothing, Escape is Cancel; Discard take, pressed, discards.
  await dialog.getByTestId(`pending-take-discard-${discard.takeId}`).click();
  const ask = page.locator('dialog[open][data-testid="discard-take"]');
  await expect(ask).toBeVisible();
  await expect(ask.locator('h3')).toHaveText('Discard the take on “Keys”?');
  await expect(ask.getByTestId('discard-take-0')).toBeFocused();
  await ask.getByTestId('discard-take-1').focus();
  await page.keyboard.press('Enter');
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  expect((await sent()).filter((r) => r.method === 'record.recover_take')).toHaveLength(1);
  await dialog.getByTestId(`pending-take-discard-${discard.takeId}`).click();
  await expect(ask).toBeVisible();
  await ask.getByTestId('discard-take-1').click();
  await expect(dialog).toHaveCount(0);
  const recovers = (await sent()).filter((r) => r.method === 'record.recover_take').map((r) => r.params);
  expect(recovers).toEqual([
    { takeId: keep.takeId, accept: true },
    { takeId: discard.takeId, accept: false },
  ]);
  // The discarded take is in the bundle's trash, not committed.
  expect((await clips()).length).toBe(1);
});

test('while a proposal is heard Record, the In selector and the monitor are disabled with the guard\'s reason and send nothing; record enable still arms', async () => {
  await launch();
  // The Plans tab in the right zone (a drawer under 1280 px).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('track-record-trk_rec').click();
  await expect.poll(armed).toEqual(['trk_rec']);
  const record = page.getByTestId('transport-record');
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  // A plan on the source track, listened to (B, a preview): the plan is heard.
  const agent = await agentFor(app!);
  const hash = (await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: 'trk_src', gainMilliDb: -6000 }] })).hash as string;
  await selectPlan(page, hash);
  await page.getByTestId('plan-listen-b').click();
  await expect.poll(async () => (await engine!.call('session.inspect')).heard as string).not.toBe('main');
  await expect(page.getByTestId('plan-listen-b')).toHaveAttribute('aria-pressed', 'true');
  const head = (await engine!.call('session.inspect')).revision as string;
  const guarded = async (control: Locator) => expect(control).toHaveAttribute('title', en['guard.structural']);

  await expect(record).toHaveAttribute('aria-disabled', 'true');
  await guarded(record);
  await selectTrack('trk_rec');
  await openSection(page, 'routing');
  const select = page.getByTestId('inspector-input');
  await expect(select).toBeDisabled();
  await guarded(select);
  const monitor = page.locator('[data-part="inspector-monitor"]');
  await expect(monitor).toBeDisabled();
  await guarded(monitor);
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  await record.click({ force: true });
  await focusProject();
  await page.keyboard.press('NumpadMultiply');
  await page.keyboard.press('ControlOrMeta+Shift+KeyR');
  await engine!.call('session.inspect');
  expect((await sent()).filter((r) => r.method === 'transport.record')).toEqual([]);
  expect(await commands('track.set_input')).toEqual([]);
  expect(await commands('track.set_monitor')).toEqual([]);
  expect((await engine!.call('engine.status')).recording).toBe(false);
  expect((await engine!.call('session.inspect')).revision).toBe(head);
  // Record enable is engine state: it still arms and disarms.
  await page.getByTestId('track-record-trk_rec2').click();
  await expect.poll(armed).toEqual(['trk_rec', 'trk_rec2']);
  await page.getByTestId('track-record-trk_rec2').click();
  await expect.poll(armed).toEqual(['trk_rec']);

  // With main heard every control goes again.
  await engine!.call('audition.hear', { side: 'main' });
  await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  await expect(select).toBeEnabled();
  await expect(monitor).toBeEnabled();
});

test('against capabilities without features.recording none of the recording controls is in the DOM', async () => {
  await launch({ SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-reduced.json') }, { input: false });
  await selectTrack('trk_rec');
  await expect(page.locator('[data-part$="-record"]')).toHaveCount(0);
  await expect(page.locator('[data-part-of="record"]')).toHaveCount(0);
  await expect(page.locator('[data-part="inspector-monitor"]')).toHaveCount(0);
  await expect(page.getByTestId('inspector-input')).toHaveCount(0);
  await expect(page.getByTestId('record-options')).toHaveCount(0);
  // The keys send nothing.
  await focusProject();
  await page.keyboard.press('KeyR');
  await page.keyboard.press('ControlOrMeta+Shift+KeyR');
  await page.keyboard.press('KeyI');
  expect((await sent()).filter((r) => /^record\.|^transport\.(record|set_punch)/.test(r.method))).toEqual([]);
});

// ---- loop recording (m6b-ui-loop-record)

interface TakeState {
  readonly takeId: string;
  readonly startFrame: string | null;
  readonly durableFrames: string;
  readonly pass: number;
  readonly endedBy?: string;
}

const NO_LOOP = { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-loop-recording.json') };
const engineArgs = (...args: string[]) => ({ SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', ...args]) });
// The writer of the first take sleeps 1.2 s over a ring of 0.7 s: one overflow.
const OVERFLOW = ['--record-ring-frames', '32768', '--test-writer-stall-millis', '1200'];

const LEFT = 1 * BAR;
const RIGHT = 3 * BAR;

async function cycleOn(): Promise<void> {
  await engine!.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(LEFT), right: String(RIGHT) }] });
  await engine!.call('transport.set_cycle', { enabled: true });
}

async function arm(id: string): Promise<void> {
  await page.getByTestId(`track-record-${id}`).click();
  await expect(page.getByTestId(`track-record-${id}`)).toHaveAttribute('aria-pressed', 'true');
}

const recordState = (watcher: EngineClient) => watcher.ofType('record.changed').at(-1) as unknown as { recording: boolean; committing: boolean; takes: TakeState[] } | undefined;
const redClips = () => hook<RecordingClip[]>('recordingClips');

// Every toast raised from now on, dismissed or not.
async function logToasts(): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __siannToasts: { subscribe(fn: () => void): void; getSnapshot(): ReadonlyArray<{ id: number; text: string }> }; __toastLog: Map<number, string> };
    w.__toastLog = new Map();
    w.__siannToasts.subscribe(() => w.__siannToasts.getSnapshot().forEach((toast) => w.__toastLog.set(toast.id, toast.text)));
  });
  return () => page.evaluate(() => [...(window as unknown as { __toastLog: Map<number, string> }).__toastLog.values()]);
}

test('a loop recording: the red clip is the running pass; three passes become three clips in one revision, the heard one is the one clicked, and one undo removes them all', async () => {
  await launch();
  const watcher = await engineClient(page, { events: true });
  await cycleOn();
  await arm('trk_rec');
  await page.getByTestId('transport-record').click();
  // Pass 1 runs from the recording's start, before the left locator.
  await expect.poll(async () => Number((await redClips())[0]?.end ?? 0)).toBeGreaterThan(LEFT);
  const first = (await redClips())[0]!;
  expect(first.trackId).toBe('trk_rec');
  expect(Number(first.start)).toBeLessThan(LEFT);
  // After the wrap it starts at the left locator, its waveform anew.
  await expect.poll(async () => (await redClips())[0]?.start, { timeout: 15_000 }).toBe(String(LEFT));
  const second = (await redClips())[0]!;
  expect(recordState(watcher)!.takes).toHaveLength(1);
  expect(second.columns).toBeLessThanOrEqual((RIGHT - LEFT) / 1200 + 1);
  // Half a second into the third pass, or a later one on a slow machine.
  await expect.poll(() => recordState(watcher)?.takes[0]?.pass ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  await expect.poll(async () => Number((await redClips())[0]?.end ?? 0), { timeout: 15_000 }).toBeGreaterThan(LEFT + BAR / 2);
  expect((await redClips())[0]!.start).toBe(String(LEFT));
  expect((await redClips())[0]!.columns).toBeGreaterThan(0);
  await page.getByTestId('transport-stop').click();
  await expect.poll(async () => (await clips()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);

  // One clip per pass, all from one revision; the last pass that reached the right locator is heard.
  const take = recordState(watcher)!.takes[0]!;
  const passes = take.pass;
  expect(passes).toBeGreaterThanOrEqual(3);
  const placed = (await clips()) as Array<Clip & { muted?: boolean }>;
  expect(placed.map((c) => c.id).sort()).toEqual([`clp_${take.takeId}`, ...Array.from({ length: passes - 1 }, (_, i) => `clp_${take.takeId}_${i + 2}`)].sort());
  const heard = placed.filter((c) => c.muted !== true);
  expect(heard).toHaveLength(1);
  expect(Number(heard[0]!.position.value) + Number(heard[0]!.length)).toBe(RIGHT);
  await expect.poll(async () => (await redClips()).length).toBe(0);

  // In the range every pass shares, a click takes the heard one.
  const rects = await expect
    .poll(async () => (await hook<Array<{ clipId: string; takeRow?: number }>>('clips')).filter((r) => r.clipId.startsWith('clp_take_') && r.takeRow === undefined).length)
    .toBe(passes)
    .then(async () => (await hook<Array<{ clipId: string; x: number; y: number; width: number; height: number; length: string; takeRow?: number }>>('clips')).filter((r) => r.takeRow === undefined));
  const rect = rects.find((r) => r.clipId === heard[0]!.id)!;
  const x = rect.x + (rect.width * (BAR / 4)) / Number(rect.length);
  const under = rects.filter((r) => r.clipId.startsWith('clp_take_') && x >= r.x && x < r.x + r.width);
  expect(under).toHaveLength(passes);
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(canvas.x + x, canvas.y + rect.y + rect.height / 2);
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual([heard[0]!.id]);

  await focusProject();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => (await clips()).length).toBe(0);
  watcher.close();
});

test('while a recording commits Record and the In selector of its track are disabled with the reason and send nothing, and the red clip stays; the revision enables them', async () => {
  const gate = path.join(scratch, 'commit-now');
  await launch(engineArgs('--test-hold-commit', gate));
  const watcher = await engineClient(page, { events: true });
  await arm('trk_rec');
  await selectTrack('trk_rec');
  const record = page.getByTestId('transport-record');
  await openSection(page, 'routing');
  const select = page.getByTestId('inspector-input');
  await record.click();
  await expect.poll(async () => Number((await redClips())[0]?.end ?? 0)).toBeGreaterThan(BAR / 2);
  await page.getByTestId('transport-stop').click();
  await expect.poll(() => recordState(watcher)?.committing ?? false).toBe(true);
  const ended = recordState(watcher)!.takes[0]!;

  await expect(record).toHaveAttribute('aria-disabled', 'true');
  await expect(record).toHaveAttribute('title', en['record.reason.committing']);
  expect(await recordColor()).toBe(await tokenColor('--tx-4'));
  await expect(select).toHaveAttribute('aria-disabled', 'true');
  await expect(select).toHaveAttribute('title', en['input.reason.committing']);
  // The red clip stands as the take ended, until its clip is there.
  const frozen = (await redClips())[0]!;
  // Compensated for the latency, a take of a recording from 0 starts before it: the clip is trimmed there.
  expect(Number(frozen.start)).toBe(Math.max(0, Number(ended.startFrame)));
  expect(Number(frozen.end)).toBe(Number(ended.startFrame) + Number(ended.durableFrames));
  expect(frozen.columns).toBeGreaterThan(0);
  // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
  const before = (await sent()).length;
  await record.click({ force: true });
  await select.click({ force: true });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await focusProject();
  await page.keyboard.press('NumpadMultiply');
  await engine!.call('session.inspect');
  expect((await sent()).slice(before).filter((r) => r.method === 'transport.record' || r.method === 'command.execute')).toEqual([]);
  // Another track's input is free, and so is record enable.
  await selectTrack('trk_rec2');
  await expect(select).not.toHaveAttribute('aria-disabled', 'true');
  await selectTrack('trk_rec');
  await expect(page.getByTestId('track-record-trk_rec2')).not.toHaveAttribute('aria-disabled', 'true');
  expect(await clips()).toEqual([]);

  fs.writeFileSync(gate, '');
  await expect.poll(async () => (await clips()).map((c) => c.id)).toEqual([`clp_${ended.takeId}`]);
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  await expect(select).not.toHaveAttribute('aria-disabled', 'true');
  await expect.poll(async () => (await redClips()).length).toBe(0);
  await select.click();
  await page.getByTestId('input-option-m1').click();
  await expect.poll(async () => (await commands('track.set_input')).length).toBe(1);
  watcher.close();
});

// The engine finishes the commit while it opens the other session, so the
// record.changed that ends it is covered by the window's sync.
test('a project created while a recording commits leaves Record and the In selector enabled', async () => {
  const gate = path.join(scratch, 'commit-now');
  await launch(engineArgs('--test-hold-commit', gate));
  const watcher = await engineClient(page, { events: true });
  await arm('trk_rec');
  const record = page.getByTestId('transport-record');
  await record.click();
  await expect.poll(async () => Number((await redClips())[0]?.end ?? 0)).toBeGreaterThan(BAR / 2);
  await page.getByTestId('transport-stop').click();
  await expect(record).toHaveAttribute('title', en['record.reason.committing']);

  const other = path.join(scratch, 'Other.siann');
  const created = engine!.call('session.create', { path: other });
  // The engine is in session.create once the new bundle is there: it waits for the commit then.
  await expect.poll(() => fs.existsSync(path.join(other, 'session.json'))).toBe(true);
  fs.writeFileSync(gate, '');
  await created;
  await expect.poll(() => recordState(watcher)!.committing).toBe(false);
  watcher.close();
  engine!.close();
  // The same track id in the new session: the old takes name it.
  engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'track.add', trackId: 'trk_rec', name: 'New', channels: 2 }, { op: 'track.set_input', trackId: 'trk_rec', input: { port: 0, channels: 1 } }] });
  await expect(header('trk_rec').locator('.name')).toHaveText('New');
  // Before anything is armed: record.arm's result would tell the window that the commit is over.
  await expect(record).toHaveAttribute('title', en['record.reason.nothingArmed']);
  await selectTrack('trk_rec');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input')).not.toHaveAttribute('aria-disabled', 'true');
  expect(await redClips()).toEqual([]);
  await arm('trk_rec');
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  await record.click();
  await expect(record).toHaveAttribute('aria-pressed', 'true');
});

// transport.record's result comes before record.changed and names no takes (a
// stop by transport-stop never reaches the record state with one).
test('a recording stopped with Record keeps its red clip and the live waveform while it commits', async () => {
  const gate = path.join(scratch, 'commit-now');
  await launch(engineArgs('--test-hold-commit', gate));
  const watcher = await engineClient(page, { events: true });
  await arm('trk_rec');
  const record = page.getByTestId('transport-record');
  await record.click();
  await expect.poll(async () => Number((await redClips())[0]?.end ?? 0)).toBeGreaterThan(BAR / 2);
  const before = (await redClips())[0]!;
  expect(before.columns).toBeGreaterThan(0);
  await record.click();
  await expect.poll(() => recordState(watcher)?.committing ?? false).toBe(true);
  await expect(record).toHaveAttribute('title', en['record.reason.committing']);
  const ended = recordState(watcher)!.takes[0]!;
  const frozen = (await redClips())[0]!;
  expect(Number(frozen.end)).toBe(Number(ended.startFrame) + Number(ended.durableFrames));
  expect(frozen.columns).toBeGreaterThanOrEqual(before.columns);
  fs.writeFileSync(gate, '');
  await expect.poll(async () => (await clips()).map((c) => c.id)).toEqual([`clp_${ended.takeId}`]);
  await expect.poll(async () => (await redClips()).length).toBe(0);
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  watcher.close();
});

test('a recording that goes on after an overflow is one toast when it ends, naming the track and the gap', async () => {
  await launch(engineArgs(...OVERFLOW));
  const watcher = await engineClient(page, { events: true });
  const toasts = await logToasts();
  await arm('trk_rec');
  await page.getByTestId('transport-record').click();
  // The take that goes on has its first frames.
  await expect
    .poll(() => {
      const takes = recordState(watcher)?.takes ?? [];
      return takes[0]?.endedBy === 'overflow' && Number(takes.at(-1)!.durableFrames) > 0 && takes.length > 1;
    }, { timeout: 20_000 })
    .toBe(true);
  expect(recordState(watcher)!.recording).toBe(true);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  expect(await toasts()).toEqual([]);
  await page.getByTestId('transport-stop').click();
  await expect.poll(async () => (await toasts()).length).toBe(1);
  // The sum of the gaps between one take's last frame and the next one's first.
  await expect.poll(() => recordState(watcher)!.committing).toBe(false);
  const takes = recordState(watcher)!.takes.filter((t) => t.startFrame !== null && Number(t.durableFrames) > 0);
  const gap = takes.slice(1).reduce((sum, t, i) => sum + Number(t.startFrame) - Number(takes[i]!.startFrame) - Number(takes[i]!.durableFrames), 0);
  expect(gap).toBeGreaterThan(0);
  expect(await toasts()).toEqual([en['record.continued'].replace('{track}', 'Vox').replace('{time}', `${Math.round((gap * 1000) / RATE)} ms`)]);
  await expect.poll(async () => (await clips()).length).toBe(takes.length);
  watcher.close();
});

test('against capabilities without features.loopRecording the app is M5b\'s: the red clip keeps its start over the wrap, a commit blocks nothing, an overflow is an early end at once', async () => {
  const gate = path.join(scratch, 'commit-now');
  await launch({ ...NO_LOOP, ...engineArgs(...OVERFLOW, '--test-hold-commit', gate) });
  const watcher = await engineClient(page, { events: true });
  const toasts = await logToasts();
  await cycleOn();
  await arm('trk_rec');
  await selectTrack('trk_rec');
  await page.getByTestId('transport-record').click();
  await expect.poll(async () => (await toasts()).length, { timeout: 20_000 }).toBe(1);
  expect((await toasts())[0]).toBe(en['record.ended.overflow'].replace('{track}', 'Vox').replace('{frames}', recordState(watcher)!.takes[0]!['overflows' as keyof TakeState] as string));
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  // Two wraps on, the red clip still starts where its take does.
  await expect.poll(() => recordState(watcher)?.takes.at(-1)?.pass ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  const running = recordState(watcher)!.takes.at(-1)!;
  await expect.poll(async () => (await redClips())[0]?.start).toBe(running.startFrame);
  expect(running.startFrame).not.toBe(String(LEFT));
  await page.getByTestId('transport-stop').click();
  await expect.poll(() => recordState(watcher)!.committing).toBe(true);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('transport-record')).not.toHaveAttribute('aria-disabled', 'true');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input')).not.toHaveAttribute('aria-disabled', 'true');
  expect(await redClips()).toEqual([]);
  fs.writeFileSync(gate, '');
  await expect.poll(async () => (await clips()).length).toBeGreaterThan(0);
  expect((await toasts()).length).toBe(1);
  watcher.close();
});

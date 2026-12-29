// The MixConsole end to end (m5-ui-mixer; UI redesign spec 3.4, 4.5 C7, 5.3,
// 5.6; spec "Gestures", Protocol v0 item 24). The bundle is prepared with
// siann-cli (SIANN_CLI_EXE): trk_mix with a 10 s square wave at 0.9 of full
// scale, and trk_two, empty. The app runs the real siann-engine
// (SIANN_ENGINE_EXE) on the fake device, which meters only while playing, so
// every meter assertion plays the transport. A second protocol client (the
// "other client") reads revisions and commits, and a third watches events.
//
// Covered: strip order and the master strip; values in dB and L/C/R; a fader
// drag is one gesture (nothing committed while held, a value tooltip, one
// revision and one gesture.ended at release); a fader held still keeps its
// lease; Shift-drag moves a tenth as far; Ctrl-click resets gain and pan in
// one revision, on the strip and in the Inspector; a typed gain and pan; a
// gain above +6 dB pins the cap; the Inspector agrees with the strip; the
// meter canvases (the strips' and the pinned master's, m5c-ui-mixconsole)
// whose peak, hold and clip come from the realtime frames; clip
// latch and reset; zero React commits while playing (profiling bundle);
// mute and solo; a reload during a held drag. Waits are Playwright condition
// waits with bounded timeouts; none sleeps.

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { engineClient, type EngineClient } from './support/engine-client';
import { launchElectron } from './support/launch';

const APP_DIR = path.resolve(__dirname, '..', '..');
const MAIN = path.join(APP_DIR, 'dist', 'src', 'main', 'main.js');
const TRACK = 'trk_mix';
const OTHER = 'trk_two';
const RATE = 48000;
const FRAMES = RATE * 10;
const LEASE_MS = 5000;
const INT32_MIN = -2147483648;

function exeFromEnv(name: string): string {
  const exe = process.env[name];
  if (!exe) throw new Error(`set ${name} to the built executable`);
  if (!fs.existsSync(exe)) throw new Error(`${name} points at a missing file: ${exe}`);
  return exe;
}

function cli(...args: string[]): void {
  const result = spawnSync(exeFromEnv('SIANN_CLI_EXE'), args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`siann-cli ${args.join(' ')}: ${result.stdout} ${result.stderr}`);
}

// A mono 16-bit PCM WAV: a square wave at 0.9 of full scale.
function loudWav(file: string): void {
  const data = Buffer.alloc(FRAMES * 2);
  const level = Math.round(0.9 * 32767);
  for (let i = 0; i < FRAMES; i += 1) data.writeInt16LE(Math.floor(i / 240) % 2 === 0 ? level : -level, i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

let scratch: string;
let app: ElectronApplication;
let page: Page;
let client: EngineClient;
let watcher: EngineClient | null = null;

function prepare(): void {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-mixer-'));
  const bundle = path.join(scratch, 'sessions', 'Untitled.siann');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  cli('create', bundle, '--name', 'Mixer', '--rate', String(RATE));
  cli('exec', bundle, JSON.stringify({ op: 'track.add', trackId: TRACK, name: 'Mix', channels: 2 }));
  cli('exec', bundle, JSON.stringify({ op: 'track.add', trackId: OTHER, name: 'Two', channels: 2 }));
  loudWav(path.join(scratch, 'loud.wav'));
  cli('import', bundle, path.join(scratch, 'loud.wav'), '--media-id', 'med_loud');
  cli(
    'exec',
    bundle,
    JSON.stringify({ op: 'clip.place', clipId: 'clp_loud', trackId: TRACK, mediaId: 'med_loud', position: { domain: 'audio', value: '0' }, sourceStart: '0', length: String(FRAMES) }),
  );
}

async function launch(env: Record<string, string> = {}): Promise<void> {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  app = await launchElectron({
    args: [MAIN],
    cwd: APP_DIR,
    env: {
      ...process.env,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      SIANN_SESSION_DIR: path.join(scratch, 'sessions'),
      SIANN_USER_DATA: path.join(scratch, 'user-data'),
      SIANN_SHELL_BACKOFF_MS: '50',
      SIANN_SHELL_TEST: '1',
      SIANN_ENGINE_TEST_ARGS: '--device fake',
      ...env,
    },
  });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId(`mixer-strip-${TRACK}`)).toBeVisible();
  client = await engineClient(page);
}

test.beforeEach(() => {
  prepare();
});

test.afterEach(async () => {
  watcher?.close();
  watcher = null;
  client?.close();
  await app?.close().catch(() => undefined);
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function revisions(): Promise<number> {
  return (await client.call('session.inspect')).revisions as number;
}

async function fetchedTrack(id = TRACK): Promise<Record<string, unknown>> {
  const fetched = (await client.call('session.fetch', { refs: [`track:${id}`] })) as {
    entities: Array<{ entity: Record<string, unknown> }>;
  };
  return fetched.entities[0]!.entity;
}

async function setGain(milliDb: number, id = TRACK): Promise<void> {
  await client.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: id, gainMilliDb: milliDb }] });
  await expect(page.getByTestId(`fader-${id}`)).toHaveAttribute('aria-valuenow', String(milliDb));
}

async function valueNow(control: Locator): Promise<number> {
  return Number(await control.getAttribute('aria-valuenow'));
}

// The centre of a fader's cap, where a drag starts.
async function capCentre(fader: Locator): Promise<{ x: number; y: number }> {
  await fader.scrollIntoViewIfNeeded();
  // The strip's cap is the mockup's .cap; the Inspector's slider thumb its .hs u.
  const box = await fader.locator('.cap, u').boundingBox();
  if (!box) throw new Error('the fader cap has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Mouse down on the cap and a move by (dx, dy) in a few steps; the button stays down.
async function dragWithoutRelease(control: Locator, dx: number, dy: number): Promise<void> {
  const start = await capCentre(control);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 4 });
}

// The renderer's gesture controller has nothing in flight and nothing unsent.
async function gestureSettled(): Promise<void> {
  await page.waitForFunction(() => {
    const controller = (window as unknown as { __siannGestures?: { settled: boolean } }).__siannGestures;
    return controller?.settled === true;
  });
}

async function gestureIdle(): Promise<void> {
  await page.waitForFunction(() => {
    const controller = (window as unknown as { __siannGestures?: { active: boolean } }).__siannGestures;
    return controller?.active === false;
  });
}

type MeterReading = { peak: number; hold: number; clip: boolean } | null;

async function meter(ref: string): Promise<MeterReading> {
  return page.evaluate((r) => {
    const hooks = (window as unknown as { __siannMeters?: { read(ref: string): MeterReading } }).__siannMeters;
    if (!hooks) throw new Error('window.__siannMeters is missing (SIANN_SHELL_TEST=1)');
    return hooks.read(r);
  }, ref);
}

async function meterEpoch(): Promise<string | null> {
  return page.evaluate(() => (window as unknown as { __siannMeters: { epoch(): string | null } }).__siannMeters.epoch());
}

async function meterFrames(): Promise<number> {
  return page.evaluate(() => (window as unknown as { __siannMeters: { frames(): number } }).__siannMeters.frames());
}

// A modifier held around a click or a drag.
async function withKey<T>(key: 'Control' | 'Shift', action: () => Promise<T>): Promise<T> {
  await page.keyboard.down(key);
  try {
    return await action();
  } finally {
    await page.keyboard.up(key);
  }
}

test('strips in track order, a master strip, values in dB and L/C/R', async () => {
  await launch();
  const strips = page.locator('[data-testid^="mixer-strip-"]');
  await expect(strips).toHaveCount(3);
  expect(await strips.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))).toEqual([
    `mixer-strip-${TRACK}`,
    `mixer-strip-${OTHER}`,
    'mixer-strip-master',
  ]);
  const master = page.getByTestId('mixer-strip-master');
  await expect(master.getByTestId('meter-master')).toBeVisible();
  // Two channels per meter, as the mockup draws them: --meter-w (6 px) on a
  // track, --meter-master-w (9 px) on the master (UI redesign 1.4; m5-ui-port-mixer-strip).
  for (const [meter, width] of [[page.getByTestId(`meter-${TRACK}`), 6], [master.getByTestId('meter-master'), 9]] as const) {
    const channels = meter.locator('.ch');
    await expect(channels).toHaveCount(2);
    for (const box of await channels.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))) expect(box).toBe(width);
  }
  await expect(master.getByTestId('peak-value-master')).toBeVisible();
  // m5b-ui-inserts-master: the master's one slider is its fader.
  await expect(master.locator('[role="slider"]')).toHaveCount(1);
  await expect(master.getByTestId('fader-master')).toHaveAttribute('aria-valuetext', '0.0 dB');
  // Its pressable buttons are M and e (m6c-ui-master-channel), then R and W (m6a-ui-automation).
  expect(await master.locator('button[aria-pressed]').evaluateAll((els) => els.map((el) => el.getAttribute('data-part-of') ?? el.parentElement!.getAttribute('data-part-of')))).toEqual(['mute', 'edit', 'automation', 'automation']);
  await expect(master.getByTestId('strip-master-mute')).toHaveAttribute('aria-pressed', 'false');
  await expect(master.getByTestId('strip-master-edit')).toHaveAttribute('aria-pressed', 'false');
  // Its Inserts rack: two empty slots while the master has no insert (m6c-ui-master-channel).
  await expect(master.locator('.ins[data-part-of="inserts"] .slot.empty')).toHaveCount(2);

  await client.call('command.execute', {
    commands: [
      { op: 'track.set_gain', trackId: TRACK, gainMilliDb: -6500 },
      { op: 'track.set_pan', trackId: TRACK, pan: -3500 },
    ],
  });
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('-6.5 dB');
  await expect(page.getByTestId(`fader-${TRACK}`)).toHaveAttribute('aria-valuetext', '-6.5 dB');
  await expect(page.getByTestId(`pan-value-${TRACK}`)).toHaveText('L35');
  await expect(page.getByTestId(`pan-${TRACK}`)).toHaveAttribute('aria-valuetext', 'L35');
  await expect(page.getByTestId(`fader-value-${OTHER}`)).toHaveText('0.0 dB');
  await expect(page.getByTestId(`pan-value-${OTHER}`)).toHaveText('C');
  // No milli-dB or internal pan unit anywhere in the lower zone.
  expect(await page.getByTestId('mixer').innerText()).not.toMatch(/\d{4,}/);
});

// m5-ui-port-mixer-strip (UI redesign 10.9, 10.10): the window carries every
// lower-zone id of the mockup whose gate in app/test/fidelity/manifest.json is
// report, and none whose gate is pending. The ids are counted as
// mockup-fidelity.spec.ts counts them: data-region, data-part, and
// data-part-item (numbered in document order, or named by data-part-key) with
// its data-part-of children.
test('the lower zone carries the mockup\'s ids of every landed part and none of a pending one', async () => {
  await launch();
  const manifest = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
    gates: Record<string, string>;
    rules: Array<{ match: string[]; gate: string }>;
  };
  const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const gateOf = (id: string) => manifest.gates[manifest.rules.find((rule) => rule.match.some((p) => glob(p).test(id)))!.gate];
  // The ids the mockup's strip() and master give (two tracks here, and the master).
  const STRIP = ['', '-inserts', '-pan', '-pan-knob', '-buttons', '-mute', '-solo', '-edit', '-fader-area', '-scale', '-fader', '-cap', '-meter', '-readout', '-automation', '-read', '-write', '-record', '-name'];
  const MASTER = ['', '-inserts', '-loudness', '-buttons', '-mute', '-edit', '-fader-area', '-scale', '-fader', '-cap', '-meter', '-readout', '-automation', '-name'];
  const ids = [
    'lower-zone', 'lower-tabs', 'tab-mixconsole', 'tab-editor', 'mixer-racks', 'mixer',
    ...['1', '2'].flatMap((n) => STRIP.map((suffix) => `strip-${n}${suffix}`)),
    ...MASTER.map((suffix) => `strip-master${suffix}`),
  ];
  const shown = await page.evaluate(() => {
    const out = new Set<string>();
    for (const el of Array.from(document.querySelectorAll('[data-region]'))) out.add(el.getAttribute('data-region')!);
    for (const el of Array.from(document.querySelectorAll('[data-part]'))) out.add(el.getAttribute('data-part')!);
    const counts = new Map<string, number>();
    for (const item of Array.from(document.querySelectorAll('[data-part-item]'))) {
      const name = item.getAttribute('data-part-item')!;
      let key = item.getAttribute('data-part-key');
      if (!key) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        key = String(counts.get(name));
      }
      out.add(`${name}-${key}`);
      for (const child of Array.from(item.querySelectorAll('[data-part-of]'))) {
        if (child.closest('[data-part-item]') === item) out.add(`${name}-${key}-${child.getAttribute('data-part-of')}`);
      }
    }
    return [...out];
  });
  const landed = ids.filter((id) => gateOf(id) === 'report');
  const pending = ids.filter((id) => gateOf(id) === 'pending');
  // m6c-ui-master-channel landed the master's M, rack, e and its buttons row.
  expect(landed).toEqual(expect.arrayContaining(['strip-master-mute', 'strip-master-inserts', 'strip-master-edit', 'strip-master-buttons']));
  expect(pending.filter((id) => id.startsWith('strip-master'))).toEqual([]);
  // m5b-ui-editor-channel landed the Editor tab and the strips' e.
  expect(landed).toEqual(expect.arrayContaining(['tab-editor', 'strip-1-edit', 'strip-2-edit']));
  // m5b-ui-inserts-master landed the racks, the master fader and its cap, and the rack switches.
  expect(landed).toEqual(expect.arrayContaining(['strip-1-inserts', 'strip-2-inserts', 'strip-master-fader', 'strip-master-cap', 'mixer-racks']));
  expect(landed.filter((id) => !shown.includes(id))).toEqual([]);
  expect(pending.filter((id) => shown.includes(id))).toEqual([]);
  // Every strip's button row is M, S and e (m5b-ui-editor-channel: Edit Channel Settings).
  for (const id of [TRACK, OTHER]) {
    const buttons = page.getByTestId(`mixer-strip-${id}`).locator('.btns').first();
    await expect(buttons.locator('> *')).toHaveCount(3);
    const e = buttons.locator('> *').nth(2);
    await expect(e).toHaveClass('msr e');
    await expect(e).toHaveText('e');
    await expect(e).toHaveAttribute('aria-pressed', 'false');
    await expect(e).toHaveAttribute('data-part-of', 'edit');
  }
});

test('a fader drag commits exactly one revision at release, shows a tooltip, and nothing while held', async () => {
  await launch();
  watcher = await engineClient(page, { events: true });
  const before = await revisions();
  const fader = page.getByTestId(`fader-${TRACK}`);
  const tooltip = page.getByTestId(`fader-${TRACK}-tooltip`);
  await expect(tooltip).toBeHidden();

  await dragWithoutRelease(fader, 0, 25);
  await gestureSettled();
  const moved = await valueNow(fader);
  expect(moved).toBeLessThan(0);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(/^-\d+\.\d dB$/);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText(await tooltip.innerText());
  // The engine holds the gesture: another client cannot take the fader.
  expect(await client.refused('gesture.begin', { target: { ref: `track:${TRACK}`, param: 'gain' } })).toBe('gesture_held');
  expect(await revisions()).toBe(before);

  await page.mouse.up();
  await expect(tooltip).toBeHidden();
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).gainMilliDb).toBe(moved);
  await expect.poll(() => watcher!.ofType('gesture.ended').length).toBe(1);
  const ended = watcher.ofType('gesture.ended')[0]!;
  expect(ended.reason).toBe('ended');
  expect(ended.value).toBe(moved);
  const changed = watcher.ofType('session.changed');
  expect(changed).toHaveLength(1);
  expect(changed[0]!.revision).toBe(ended.committed);
  await expect(fader).toHaveAttribute('aria-valuenow', String(moved));
  expect(await revisions()).toBe(before + 1);
});

test('a fader held still past the lease keeps it: the holds renew it and nothing ends', async () => {
  await launch();
  watcher = await engineClient(page, { events: true });
  const fader = page.getByTestId(`fader-${TRACK}`);
  await dragWithoutRelease(fader, 0, 20);
  await gestureSettled();
  // gesture.hold goes out every leaseMs / 2: three answered holds span more than one lease.
  await page.waitForFunction(
    () => ((window as unknown as { __siannGestures: { holdsAnswered: number } }).__siannGestures.holdsAnswered ?? 0) >= 3,
    undefined,
    { timeout: LEASE_MS * 4 },
  );
  expect(watcher.ofType('gesture.ended')).toHaveLength(0);
  expect(await client.refused('gesture.begin', { target: { ref: `track:${TRACK}`, param: 'gain' } })).toBe('gesture_held');
  await page.mouse.up();
  await expect.poll(() => watcher!.ofType('gesture.ended').length).toBe(1);
  expect(watcher.ofType('gesture.ended')[0]!.reason).toBe('ended');
});

test('Shift-drag moves a tenth as far as the same plain drag', async () => {
  await launch();
  const fader = page.getByTestId(`fader-${TRACK}`);
  // From -4 dB, 12 px down stays between the -12 and 0 dB breakpoints (linear in dB).
  await setGain(-4000);
  await dragWithoutRelease(fader, 0, 12);
  await page.mouse.up();
  await gestureIdle();
  await expect.poll(async () => (await fetchedTrack()).gainMilliDb).not.toBe(-4000);
  const plain = ((await fetchedTrack()).gainMilliDb as number) + 4000;

  await setGain(-4000);
  await withKey('Shift', async () => {
    await dragWithoutRelease(fader, 0, 12);
    await page.mouse.up();
  });
  await gestureIdle();
  await expect.poll(async () => (await fetchedTrack()).gainMilliDb).not.toBe(-4000);
  const fine = ((await fetchedTrack()).gainMilliDb as number) + 4000;
  expect(plain).toBeLessThan(-1000);
  expect(Math.abs(fine - plain / 10)).toBeLessThanOrEqual(2);
});

test('Ctrl-click resets a fader to 0.0 dB and a pan to C in one revision each, on the strip and in the Inspector', async () => {
  await launch();
  await client.call('command.execute', {
    commands: [
      { op: 'track.set_gain', trackId: TRACK, gainMilliDb: -4000 },
      { op: 'track.set_pan', trackId: TRACK, pan: -3500 },
    ],
  });
  const fader = page.getByTestId(`fader-${TRACK}`);
  const pan = page.getByTestId(`pan-${TRACK}`);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('-4.0 dB');
  await expect(page.getByTestId(`pan-value-${TRACK}`)).toHaveText('L35');

  let before = await revisions();
  await withKey('Control', () => fader.click());
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).gainMilliDb).toBe(0);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('0.0 dB');

  before = await revisions();
  await withKey('Control', () => pan.click());
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).pan).toBe(0);
  await expect(page.getByTestId(`pan-value-${TRACK}`)).toHaveText('C');
  await gestureIdle();
  expect(await revisions()).toBe(before + 1);

  // The Inspector's controls: select the track's clip.
  await client.call('command.execute', {
    commands: [
      { op: 'track.set_gain', trackId: TRACK, gainMilliDb: -4000 },
      { op: 'track.set_pan', trackId: TRACK, pan: -3500 },
    ],
  });
  await selectClip();
  const volume = page.getByTestId('inspector-volume');
  const inspectorPan = page.getByTestId('inspector-pan');
  await expect(volume).toHaveAttribute('aria-valuetext', '-4.0 dB');
  before = await revisions();
  await withKey('Control', () => volume.click());
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).gainMilliDb).toBe(0);
  before = await revisions();
  await withKey('Control', () => inspectorPan.click());
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).pan).toBe(0);
  await gestureIdle();
  expect(await revisions()).toBe(before + 1);
});

// m5b-ui-inserts-master: the master fader, bound to master:master (absent at
// 0 dB), with the track fader's taper and modifiers and one revision per gesture.
async function fetchedMaster(): Promise<number> {
  const fetched = (await client.call('session.fetch', { refs: ['master:master'] })) as { entities: Array<{ entity?: { gainMilliDb: number }; missing?: boolean }> };
  return fetched.entities[0]?.entity?.gainMilliDb ?? 0;
}

test('the master fader: a drag commits one master.set_gain, Shift is fine, Ctrl-click sets 0.0 dB, undo restores', async () => {
  await launch();
  const fader = page.getByTestId('fader-master');
  await expect(fader).toHaveAttribute('aria-valuenow', '0');
  await expect(fader).toHaveAttribute('data-position', '0.75');
  await expect(page.getByTestId('fader-value-master')).toHaveText('0.0 dB');
  // The fidelity ids of the master's fader and cap.
  const ids = await page.getByTestId('mixer-strip-master').evaluate((el) => Array.from(el.querySelectorAll('[data-part-of]')).map((c) => c.getAttribute('data-part-of')));
  expect(ids).toEqual(expect.arrayContaining(['fader', 'cap']));

  watcher = await engineClient(page, { events: true });
  let before = await revisions();
  await dragWithoutRelease(fader, 0, 30);
  await gestureSettled();
  const moved = await valueNow(fader);
  expect(moved).toBeLessThan(0);
  expect(await revisions()).toBe(before);
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  expect(await fetchedMaster()).toBe(moved);
  await expect.poll(() => watcher!.ofType('gesture.ended').length).toBe(1);
  await gestureIdle();
  expect(await revisions()).toBe(before + 1);
  await expect(page.getByTestId('fader-value-master')).toHaveText(/^-\d+\.\d dB$/);

  // Shift-drag moves a tenth as far.
  const coarse = moved;
  before = await revisions();
  await withKey('Shift', () => dragWithoutRelease(fader, 0, 30));
  await gestureSettled();
  const fine = (await valueNow(fader)) - coarse;
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  expect(fine).toBeLessThan(0);
  expect(Math.abs(fine)).toBeLessThan(Math.abs(coarse) / 3);
  await gestureIdle();

  // Ctrl-click: 0.0 dB, which removes master:master, in one revision.
  before = await revisions();
  await withKey('Control', () => fader.click());
  await expect.poll(() => revisions()).toBe(before + 1);
  await expect(fader).toHaveAttribute('aria-valuenow', '0');
  await expect(page.getByTestId('fader-value-master')).toHaveText('0.0 dB');
  const fetched = (await client.call('session.fetch', { refs: ['master:master'] })) as { entities: Array<{ missing?: boolean }> };
  expect(fetched.entities[0]?.missing).toBe(true);
  await gestureIdle();

  // Undo restores the gain before the Ctrl-click.
  const restored = await valueNowAfterUndo(fader);
  expect(restored).toBeLessThan(0);
  expect(await fetchedMaster()).toBe(restored);
});

async function valueNowAfterUndo(fader: Locator): Promise<number> {
  const before = await revisions();
  await client.call('session.undo');
  await expect.poll(() => revisions()).toBe(before + 1);
  await expect(fader).not.toHaveAttribute('aria-valuenow', '0');
  return valueNow(fader);
}

test('with its fader, the master meter keeps its clip latch and the peak value that resets on click', async () => {
  await launch();
  await setGain(6000);
  await client.call('command.execute', { commands: [{ op: 'master.set_gain', gainMilliDb: 6000 }] });
  await expect(page.getByTestId('fader-master')).toHaveAttribute('aria-valuenow', '6000');
  await client.call('transport.play');
  await expect.poll(async () => (await meter('master'))?.clip ?? false).toBe(true);
  await client.call('transport.stop');
  await expect.poll(async () => (await meter('master'))?.peak ?? 1).toBe(0);
  const peakValue = page.getByTestId('peak-value-master');
  await expect(peakValue).toHaveText(/^\+\d+\.\d$/);
  await expect(peakValue).toHaveClass(/\bclip\b/);
  await peakValue.click();
  await expect.poll(async () => (await meter('master'))!.clip).toBe(false);
  await expect(peakValue).toHaveText('-inf');
});

test('double-clicking a value takes a typed gain or pan; Enter commits one revision, Escape nothing', async () => {
  await launch();
  let before = await revisions();
  await page.getByTestId(`fader-value-${TRACK}`).dblclick();
  const input = page.getByTestId(`gain-input-${TRACK}`);
  await expect(input).toBeFocused();
  await input.fill('-6.5');
  await input.press('Enter');
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).gainMilliDb).toBe(-6500);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('-6.5 dB');
  await expect(input).toHaveCount(0);

  before = await revisions();
  await page.getByTestId(`fader-value-${TRACK}`).dblclick();
  await input.fill('-20');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await gestureIdle();
  expect(await revisions()).toBe(before);
  expect((await fetchedTrack()).gainMilliDb).toBe(-6500);

  await page.getByTestId(`pan-${TRACK}`).dblclick();
  const panInput = page.getByTestId(`pan-input-${TRACK}`);
  await expect(panInput).toBeFocused();
  await panInput.fill('R40');
  await panInput.press('Enter');
  await expect.poll(() => revisions()).toBe(before + 1);
  expect((await fetchedTrack()).pan).toBe(4000);
  await expect(page.getByTestId(`pan-value-${TRACK}`)).toHaveText('R40');
});

test('a gain above +6 dB stored by another client pins the cap at the top and shows the true value', async () => {
  await launch();
  await setGain(9000);
  const fader = page.getByTestId(`fader-${TRACK}`);
  await expect(fader).toHaveAttribute('data-position', '1');
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('+9.0 dB');
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveClass(/\bwarn\b/);
  const track = (await fader.boundingBox())!;
  // The mockup's cap is centred on its position: at the top, its centre is the track's top.
  const cap = (await fader.locator('.cap').boundingBox())!;
  expect(Math.abs(cap.y + cap.height / 2 - track.y)).toBeLessThanOrEqual(1);
  await setGain(6000);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).not.toHaveClass(/\bwarn\b/);
  await setGain(INT32_MIN);
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText('-inf dB');
});

// Selects the track's clip on the timeline (the Inspector shows the selected clip's track).
async function selectClip(): Promise<void> {
  type Rect = { clipId: string; x: number; y: number; width: number; height: number };
  const drawn = () =>
    page.evaluate(() => {
      const hooks = (window as unknown as { __siannTimeline?: { clips(): Rect[] } }).__siannTimeline;
      return hooks?.clips().find((r) => r.clipId === 'clp_loud') ?? null;
    });
  // The timeline draws the clip once the session snapshot has arrived.
  await expect.poll(drawn, { message: 'clp_loud is drawn' }).not.toBeNull();
  const rect = (await drawn())!;
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(box.x + rect.x + Math.min(20, rect.width / 2), box.y + rect.y + rect.height / 2);
  await expect(page.getByTestId('inspector-track')).toHaveText('Mix');
}

test('the Inspector agrees with the strip, during a held drag and after the commit, in both directions', async () => {
  await launch();
  await selectClip();
  const fader = page.getByTestId(`fader-${TRACK}`);
  const volume = page.getByTestId('inspector-volume');
  const same = async () => {
    expect(await volume.getAttribute('aria-valuenow')).toBe(await fader.getAttribute('aria-valuenow'));
    expect(await volume.getAttribute('aria-valuetext')).toBe(await fader.getAttribute('aria-valuetext'));
    await expect(page.getByTestId('inspector-volume-value')).toHaveText((await page.getByTestId(`fader-value-${TRACK}`).innerText()).trim());
  };
  await same();

  let before = await revisions();
  await dragWithoutRelease(fader, 0, 25);
  await gestureSettled();
  expect(await valueNow(fader)).toBeLessThan(0);
  await same();
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  await gestureIdle();
  await same();

  // The Inspector's volume is horizontal: a drag to the left lowers it.
  before = await revisions();
  const stripValue = await valueNow(fader);
  await dragWithoutRelease(volume, -30, 0);
  await gestureSettled();
  expect(await valueNow(volume)).toBeLessThan(stripValue);
  await same();
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  await gestureIdle();
  await same();
  expect((await fetchedTrack()).gainMilliDb).toBe(await valueNow(fader));
});

// The Inspector port (m5-ui-port-inspector): volume, pan, M and S from the
// Inspector issue the strip's commands, one revision each, and the strip and
// the track header follow; the zone carries the mockup's ids of its landed
// parts and none of a pending one; with no track selected it shows its head
// and the empty state (m5c-ui-channel-inspector: no foot).
test('volume, pan, mute and solo from the Inspector make one revision each, and the strip and the header follow', async () => {
  await launch();
  // No track selected: the head and inspector-a's empty state.
  const zone = page.getByTestId('zone-left-body');
  expect(await zone.evaluate((el) => Array.from(el.children).map((c) => c.className))).toEqual(['z-head', 'i-empty']);
  await selectClip();
  expect(await zone.evaluate((el) => Array.from(el.children).map((c) => c.className.split(' ')[0]))).toEqual([
    // Routing and Sends (m5b-ui-sends-buses), Inserts (m5b-ui-inserts-master), Automation (m6a-ui-automation), Notepad (m5b-ui-notepad);
    // Agent changes only with a pending change, and no foot (m5c-ui-channel-inspector).
    'z-head', 'i-track', 'sec', 'sec', 'sec', 'sec', 'sec',
  ]);
  await expect(page.locator('[data-part="inspector-name"] small')).toHaveText('Stereo');

  // The ids: every landed one of the left zone, no pending one.
  const manifest = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
    gates: Record<string, string>;
    rules: Array<{ match: string[]; gate: string }>;
  };
  const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const gateOf = (id: string) => manifest.gates[manifest.rules.find((rule) => rule.match.some((p) => glob(p).test(id)))!.gate];
  // The ids of the mockup's left zone.
  // Agent changes is shown only with a pending change and the foot (inspector-tabs) is gone (m5c-ui-channel-inspector).
  const ids = ['left-zone', 'inspector-head', 'inspector-track', 'inspector-name', 'inspector-buttons', 'inspector-mute', 'inspector-solo', 'inspector-record', 'inspector-monitor', 'inspector-read', 'inspector-write', 'inspector-edit', 'inspector-volume', 'inspector-pan', 'inspector-routing', 'inspector-inserts', 'inspector-sends', 'inspector-automation', 'inspector-notepad'];
  const shown = await page.evaluate(() => [
    ...Array.from(document.querySelectorAll('[data-region]')).map((el) => el.getAttribute('data-region')!),
    ...Array.from(document.querySelectorAll('[data-part]')).map((el) => el.getAttribute('data-part')!),
  ]);
  const landed = ids.filter((id) => gateOf(id) === 'report');
  const pending = ids.filter((id) => gateOf(id) === 'pending');
  // inspector-inserts landed with m5b-ui-inserts-master (its gate report, its section in the window).
  // inspector-record and inspector-monitor landed with m5b-ui-recording, inspector-notepad with m5b-ui-notepad,
  // inspector-routing and inspector-sends with m5b-ui-sends-buses.
  // Read, write and the Automation section landed with m6a-ui-automation: the left zone has no pending part.
  expect(pending).toEqual([]);
  // m5b-ui-editor-channel landed the Inspector's e.
  expect(landed).toContain('inspector-edit');
  expect(landed).toContain('inspector-inserts');
  expect(landed).toContain('inspector-notepad');
  expect(landed.filter((id) => !shown.includes(id))).toEqual([]);
  expect(pending.filter((id) => shown.includes(id))).toEqual([]);

  // Volume: a drag to the left lowers it, one revision at release.
  const volume = page.getByTestId('inspector-volume');
  let before = await revisions();
  await dragWithoutRelease(volume, -40, 0);
  await gestureSettled();
  expect(await revisions()).toBe(before);
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  await gestureIdle();
  expect(await revisions()).toBe(before + 1);
  const gain = (await fetchedTrack()).gainMilliDb as number;
  expect(gain).toBeLessThan(0);
  const gainText = (await page.getByTestId('inspector-volume-value').innerText()).trim();
  await expect(page.getByTestId(`fader-value-${TRACK}`)).toHaveText(gainText);
  await expect(page.getByTestId(`fader-${TRACK}`)).toHaveAttribute('aria-valuenow', String(gain));
  await expect(page.getByTestId(`track-gain-${TRACK}`)).toHaveText(gainText);

  // Pan: a drag to the right, one revision.
  const pan = page.getByTestId('inspector-pan');
  before = await revisions();
  await dragWithoutRelease(pan, 30, 0);
  await page.mouse.up();
  await expect.poll(() => revisions()).toBe(before + 1);
  await gestureIdle();
  expect(await revisions()).toBe(before + 1);
  const panValue = (await fetchedTrack()).pan as number;
  expect(panValue).toBeGreaterThan(0);
  const panText = (await page.getByTestId('inspector-pan-value').innerText()).trim();
  expect(panText).toMatch(/^R\d+$/);
  await expect(page.getByTestId(`pan-value-${TRACK}`)).toHaveText(panText);
  await expect(page.getByTestId(`track-pan-${TRACK}`)).toHaveText(panText);

  // M and S: one revision each, the strip's and the header's buttons follow.
  for (const [what, field] of [['mute', 'mute'], ['solo', 'solo']] as const) {
    before = await revisions();
    await page.getByTestId(`inspector-${what}`).click();
    await expect.poll(() => revisions()).toBe(before + 1);
    expect((await fetchedTrack())[field]).toBe(true);
    await expect(page.getByTestId(`inspector-${what}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(`inspector-${what}`)).toHaveClass(/\bon\b/);
    await expect(page.getByTestId(`${what}-${TRACK}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(`track-${what}-${TRACK}`)).toHaveAttribute('aria-pressed', 'true');
  }

  // A change made elsewhere (another client) shows in the Inspector without a reload.
  await client.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: TRACK, gainMilliDb: -6500 }, { op: 'track.set_pan', trackId: TRACK, pan: -3500 }] });
  await expect(page.getByTestId('inspector-volume-value')).toHaveText('-6.5 dB');
  await expect(page.getByTestId('inspector-pan-value')).toHaveText('L35');
});

test('the meter canvases draw every strip from the realtime frames while playing', async () => {
  await launch();
  // m5c-ui-mixconsole (UI redesign 11.1): one canvas for the scrolling strips and one for the pinned master,
  // over the one meter store; still no canvas per strip.
  await expect(page.getByTestId('mixer').locator('canvas')).toHaveCount(2);
  await expect(page.getByTestId('mixer').locator('.mixer-scroll canvas.mixer-meters')).toHaveCount(1);
  await expect(page.getByTestId('mixer').locator('canvas.master-meters')).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { __siannMeters: { canvases: number } }).__siannMeters.canvases)).toBe(2);
  expect((await client.call('transport.play')).playing).toBe(true);
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.peak ?? 0).toBeGreaterThan(0.5);
  await expect.poll(async () => (await meter('master'))?.peak ?? 0).toBeGreaterThan(0.3);
  expect((await meter(`track:${OTHER}`))?.peak ?? 0).toBe(0);
  const frames = await meterFrames();
  await expect.poll(() => meterFrames()).toBeGreaterThan(frames + 5);
  // The peak value reads in dBFS with one decimal.
  await expect(page.getByTestId(`peak-value-${TRACK}`)).toHaveText(/^[-+]?\d+\.\d$/);
  expect((await meter(`track:${TRACK}`))!.clip).toBe(false);
  await client.call('transport.stop');
});

test('a clip latches after stop until the peak value is clicked', async () => {
  await launch();
  await setGain(6000);
  await client.call('transport.play');
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.clip ?? false).toBe(true);
  await client.call('transport.stop');
  // Stopped: the peak decays, the clip stays.
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.peak ?? 1).toBe(0);
  expect((await meter(`track:${TRACK}`))!.clip).toBe(true);
  const peakValue = page.getByTestId(`peak-value-${TRACK}`);
  await expect(peakValue).toHaveText(/^\+\d+\.\d$/);
  await expect(peakValue).toHaveClass(/\bclip\b/);
  await peakValue.click();
  await expect.poll(async () => (await meter(`track:${TRACK}`))!.clip).toBe(false);
  await expect(peakValue).toHaveText('-inf');
  await expect(peakValue).not.toHaveClass(/\bclip\b/);
});

// A solo republishes the graph, and every publication brings a new
// meters.legend epoch (protocol item 12); the peak value and the latched clip
// are cleared only by clicking the peak value (UI redesign spec 1.6).
test('a latched clip and the peak value survive a solo (a new legend epoch)', async () => {
  await launch();
  await setGain(6000);
  await client.call('transport.play');
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.clip ?? false).toBe(true);
  await client.call('transport.stop');
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.peak ?? 1).toBe(0);
  const peakValue = page.getByTestId(`peak-value-${TRACK}`);
  await expect(peakValue).toHaveText(/^\+\d+\.\d$/);
  const shown = await peakValue.textContent();
  const epoch = await meterEpoch();
  expect(epoch).not.toBeNull();
  const solo = page.getByTestId(`solo-${TRACK}`);
  await solo.click();
  await expect(solo).toHaveAttribute('aria-pressed', 'true');
  // The store takes the new legend with the next realtime frame.
  await expect.poll(() => meterEpoch()).not.toBe(epoch);
  expect((await meter(`track:${TRACK}`))!.clip).toBe(true);
  await expect(peakValue).toHaveText(shown!);
  await expect(peakValue).toHaveClass(/\bclip\b/);
});

// The status bar commits whenever engine.status answers differently: the
// xrun count rises when the fake device misses a deadline, as it does now and
// then on a loaded runner (the macOS one). So the count is taken under the
// mixer, the timeline and the transport bar (Counted), which no status answer
// reaches, not at the root; and every callback misses its deadline here
// (--fake-callback-nanos 20 ms against a 256-frame buffer), so the status bar
// does commit about once a second while the count must stay put.
test('zero React commits while playing (profiling bundle), and the counter does count commits', async () => {
  await launch({ SIANN_SHELL_PROFILING: '1', SIANN_ENGINE_TEST_ARGS: '--device fake --fake-callback-nanos 20000000' });
  const commits = () =>
    page.evaluate(() => {
      const by = (window as unknown as { __siannCommitsBy?: Record<string, number> }).__siannCommitsBy ?? {};
      // The DSP load (m5b-ui-meter) changes every poll and must not commit either.
      return (by.mixer ?? 0) + (by.timeline ?? 0) + (by.transport ?? 0) + (by['dsp-load'] ?? 0);
    });
  const root = () => page.evaluate(() => (window as unknown as { __siannCommits?: number }).__siannCommits ?? 0);
  // The counter moves on a commit: a mute click re-renders the strip.
  const first = await commits();
  await page.getByTestId(`mute-${TRACK}`).click();
  await expect(page.getByTestId(`mute-${TRACK}`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(commits).toBeGreaterThan(first);
  await page.getByTestId(`mute-${TRACK}`).click();
  await expect(page.getByTestId(`mute-${TRACK}`)).toHaveAttribute('aria-pressed', 'false');

  await client.call('transport.play');
  await expect.poll(async () => (await meter(`track:${TRACK}`))?.peak ?? 0).toBeGreaterThan(0.5);
  // Let the commits a play causes (the playing flag) settle, then count over meter frames.
  const startFrames = await meterFrames();
  await expect.poll(() => meterFrames()).toBeGreaterThan(startFrames + 10);
  const before = await commits();
  const rootBefore = await root();
  // About three seconds of display frames: longer than the status bar's
  // engine.status poll (1 s).
  const frames = await meterFrames();
  await expect.poll(() => meterFrames()).toBeGreaterThan(frames + 180);
  expect(await commits()).toBe(before);
  // The status bar did commit meanwhile (the rising xrun count), and the count above did not see it.
  expect(await root()).toBeGreaterThan(rootBefore);
  await client.call('transport.stop');
});

// A token's computed colour, read through a probe element, so the
// expectations below come from tokens.css and not from a literal.
async function tokenColour(token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('i');
    probe.style.background = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }, token);
}

// The drawn chip of M or S: ui/project-zone.css's .msr (the mockup's grey
// box, --ms-w by --ms-h with a hairline border) and its .on colours, not
// bare letters.
async function chip(testId: string): Promise<{ background: string; border: string; width: number; height: number }> {
  return page.getByTestId(testId).evaluate((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return { background: style.backgroundColor, border: style.borderTopWidth, width: Math.round(box.width), height: Math.round(box.height) };
  });
}

test('mute and solo commit one revision each and the buttons show the commit', async () => {
  await launch();
  const before = await revisions();
  const mute = page.getByTestId(`mute-${TRACK}`);
  const solo = page.getByTestId(`solo-${TRACK}`);
  const [idle, muteOn, soloOn] = [await tokenColour('--bg-4'), await tokenColour('--mute'), await tokenColour('--solo')];
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  // Off: the mockup's .msr chip, drawn by the shared rules.
  const size = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.cssText = 'position:absolute;width:var(--ms-w);height:var(--ms-h);border-top:var(--hairline) solid';
    document.body.append(probe);
    const box = probe.getBoundingClientRect();
    const border = getComputedStyle(probe).borderTopWidth;
    probe.remove();
    return { border, width: Math.round(box.width), height: Math.round(box.height) };
  });
  for (const id of [`mute-${TRACK}`, `solo-${TRACK}`]) {
    expect(await chip(id)).toEqual({ background: idle, ...size });
  }
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  expect(await revisions()).toBe(before + 1);
  expect((await fetchedTrack()).mute).toBe(true);
  // On: M is lit with --mute, S stays the idle chip.
  await expect.poll(async () => (await chip(`mute-${TRACK}`)).background).toBe(muteOn);
  expect((await chip(`solo-${TRACK}`)).background).toBe(idle);
  await solo.click();
  await expect(solo).toHaveAttribute('aria-pressed', 'true');
  expect(await revisions()).toBe(before + 2);
  expect((await fetchedTrack()).solo).toBe(true);
  await expect.poll(async () => (await chip(`solo-${TRACK}`)).background).toBe(soloOn);

  // The Inspector's M and S are the same .msr chips (m5-ui-port-inspector):
  // --ms-w by --ms-h with a hairline border, lit with --mute and --solo.
  await selectClip();
  for (const [id, on] of [['inspector-mute', muteOn], ['inspector-solo', soloOn]] as const) {
    await expect(page.getByTestId(id)).toHaveAttribute('aria-pressed', 'true');
    expect(await chip(id)).toEqual({ background: on, ...size });
  }
});

test('a reload during a held drag ends the gesture as disconnected within the lease, and the renderer syncs to it', async () => {
  await launch();
  watcher = await engineClient(page, { events: true });
  const before = await revisions();
  const fader = page.getByTestId(`fader-${TRACK}`);
  await dragWithoutRelease(fader, 0, 25);
  await gestureSettled();
  const held = await valueNow(fader);
  expect(held).toBeLessThan(0);
  const reloaded = Date.now();
  await page.reload();
  await expect.poll(() => watcher!.ofType('gesture.ended').length, { timeout: LEASE_MS }).toBe(1);
  expect(Date.now() - reloaded).toBeLessThan(LEASE_MS);
  await page.mouse.up();
  const ended = watcher.ofType('gesture.ended')[0]!;
  expect(ended.reason).toBe('disconnected');
  expect(ended.value).toBe(held);
  expect(await revisions()).toBe(before + 1);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId(`fader-${TRACK}`)).toHaveAttribute('aria-valuenow', String(held));
});

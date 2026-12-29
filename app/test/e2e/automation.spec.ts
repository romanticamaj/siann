// Automation in the UI end to end (m6a-ui-automation; UI redesign 3.0, 3.2
// "Automation lanes", 3.5): the app on the real siann-engine and the paced
// fake device, a seeded bundle of two tracks with clips and one bus.
//
// (1) Every data-part id of the feature is in the window.
// (2) R: lit after a point is drawn; a click turns reading off in one
//     revision, undo lights it again; a second client's set_read and an
//     applied plan's move it.
// (3) W: a click arms gain and pan in Touch; a second connection's arm lights
//     it; undo does not move it; the Automation section's mode and Trim re-arm
//     the selected track; the session reopened leaves it off.
// (4) A lane: the arrow opens it, key 8 draws and drags a point, Object
//     Selection moves and deletes it; one revision and one undo each.
// (5) A Touch pass is one revision whose lane shows in the row; under Latch
//     the control keeps the pass's value until the pass ends.
// (6) A bus's pan sounds as a gesture: one gesture and one revision.
// (7) Reduced capabilities: without the lanes no control and the neighbours
//     at the same boxes; without the write passes W alone is gone.
//
// Waits are Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { agentFor, exeFromEnv, launchApp, seedBundle, selectPlan } from './support/seed';

const TRK = 'trk_a';
const REF = `track:${TRK}`;
const BUS = 'bus_v';

interface LaneJson {
  readonly id: string;
  readonly target: { ref: string; param: string };
  readonly points: Array<{ position: string; value: number }>;
  // Omitted while true.
  readonly read?: false;
}

interface RowHook {
  readonly key: string;
  readonly trackId: string;
  readonly y: number;
  readonly height: number;
  readonly lane: string | null;
  readonly points: Array<{ position: string; value: number; x: number; y: number }>;
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

async function start(env: Record<string, string> = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('tool-select')).toBeVisible();
  await expect(page.getByTestId('transport-play')).toBeEnabled();
  engine = await engineClient(page, { events: true });
}

async function quit(): Promise<void> {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
}

test.beforeEach(async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-automation-'));
  sessionDir = seedBundle(
    scratch,
    [{ id: TRK, name: 'Keys' }, { id: 'trk_b', name: 'Vox' }],
    [0, 1, 2, 3].map((at) => ({ id: `clp_${at}`, trackId: TRK, at })),
  );
  const result = spawnSync(exeFromEnv('SIANN_CLI_EXE'), ['exec', path.join(sessionDir, 'Untitled.siann'), JSON.stringify({ op: 'bus.add', busId: BUS, name: 'Verb' })], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`siann-cli exec bus.add: ${result.stdout} ${result.stderr}`);
});

test.afterEach(async () => {
  await quit();
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function hook<T>(name: string, arg?: string): Promise<T> {
  return page.evaluate(
    ({ called, value }) => (window as unknown as { __siannTimeline: Record<string, (a?: string) => unknown> }).__siannTimeline[called]!(value),
    { called: name, value: arg },
  ) as Promise<T>;
}

const row = async (param: string): Promise<RowHook> => {
  const key = `${REF}/${param}`;
  await expect.poll(async () => (await hook<RowHook[]>('laneRows')).some((r) => r.key === key)).toBe(true);
  return (await hook<RowHook[]>('laneRows')).find((r) => r.key === key)!;
};

async function at(x: number, y: number): Promise<[number, number]> {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  return [box.x + x, box.y + y];
}

async function press(x: number, y: number): Promise<void> {
  await page.mouse.click(...(await at(x, y)));
}

async function drag(from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...(await at(...from)));
  await page.mouse.down();
  await page.mouse.move(...(await at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2)), { steps: 4 });
  await page.mouse.move(...(await at(...to)), { steps: 4 });
  await page.mouse.up();
}

const number = (revision: unknown) => Number(/^r(\d+)$/.exec(String(revision))![1]);
const head = async () => {
  const sync = await engine!.call('session.inspect');
  return { revision: number(sync.revision), hash: sync.documentHash as string };
};

async function lanes(): Promise<LaneJson[]> {
  const sync = (await engine!.call('session.sync')) as { chunk: { automationLanes?: LaneJson[] } };
  return sync.chunk.automationLanes ?? [];
}
const laneOf = async (param: string, ref = REF) => (await lanes()).find((l) => l.target.ref === ref && l.target.param === param);

// One act: exactly one new revision, shown by the app.
async function oneRevision(name: string, act: () => Promise<void>): Promise<void> {
  const before = await head();
  await act();
  await expect(page.getByTestId('revision'), name).toHaveText(`r${before.revision + 1}`);
  expect((await head()).revision, `${name}: exactly one revision`).toBe(before.revision + 1);
}

// The same, then one undo restores the document.
async function undoable(name: string, act: () => Promise<void>, check: () => Promise<void>): Promise<void> {
  const before = await head();
  await oneRevision(name, act);
  await check();
  await undo();
  expect((await head()).hash, `${name}: one undo restores the document`).toBe(before.hash);
}

async function undo(): Promise<void> {
  const before = await head();
  await engine!.call('session.undo');
  await expect(page.getByTestId('revision')).toHaveText(`r${before.revision + 1}`);
}

type Armed = Array<{ target: { ref: string; param: string }; mode: string; trim: boolean }>;
const armed = async (): Promise<Armed> => ((await engine!.call('automation.arm_state')).armed as Armed).slice().sort((a, b) => `${a.target.ref}/${a.target.param}`.localeCompare(`${b.target.ref}/${b.target.param}`));
const arms = (mode: string, trim = false, ref = REF): Armed => ['gain', 'pan'].map((param) => ({ target: { ref, param }, mode, trim }));

async function pressed(testid: string, on: boolean): Promise<void> {
  await expect(page.getByTestId(testid), testid).toHaveAttribute('aria-pressed', String(on));
}

async function openLanes(): Promise<void> {
  const arrow = page.getByTestId(`track-lanes-${TRK}`);
  if ((await arrow.getAttribute('aria-expanded')) !== 'true') await arrow.click();
  await expect(arrow).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId(`lane-head-${REF}/gain`)).toBeVisible();
}

async function selectTool(key: string, testid: string): Promise<void> {
  // Focus the project zone on empty space under the lanes; with Object Selection that changes nothing.
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.keyboard.press('Escape');
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
  await page.keyboard.press(key);
  await pressed(testid, true);
}

// Key 8 and one press on the gain row: the first point of the lane.
async function drawPoint(x: number, down: number): Promise<void> {
  await openLanes();
  await selectTool('Digit8', 'tool-draw');
  const gain = await row('gain');
  await oneRevision('a drawn point', () => press(x, gain.y + gain.height * down));
}

// The centre of a control's grip.
async function grip(testid: string): Promise<{ x: number; y: number }> {
  const control = page.getByTestId(testid);
  await control.scrollIntoViewIfNeeded();
  const cap = control.locator('.cap');
  const box = (await ((await cap.count()) > 0 ? cap : control).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('(1) every part of the feature is in the window: R and W on the header, the strips and the Inspector, the master\'s pair, the section and tool 8', async () => {
  await start();
  await page.getByTestId(`track-header-${TRK}`).click();
  for (const id of ['inspector-read', 'inspector-write', 'inspector-automation', 'tool-8']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(1);
  const header = page.getByTestId(`track-header-${TRK}`);
  for (const part of ['read', 'write']) await expect(header.locator(`[data-part-of="${part}"]`), part).toHaveCount(1);
  for (const strip of [`mixer-strip-${TRK}`, `mixer-strip-bus-${BUS}`]) {
    for (const part of ['automation', 'read', 'write']) await expect(page.getByTestId(strip).locator(`[data-part-of="${part}"]`), `${strip} ${part}`).toHaveCount(1);
  }
  const master = page.getByTestId('mixer-strip-master').locator('[data-part-of="automation"]');
  await expect(master.locator('button')).toHaveText(['R', 'W']);
  await expect(page.getByTestId(`track-lanes-${TRK}`)).toBeVisible();
});

test('(2) R follows the lanes: a click is one set_read revision, undo, a second client and an applied plan move it', async () => {
  await start();
  const read = page.getByTestId(`track-read-${TRK}`);
  await expect(read).toHaveAttribute('aria-disabled', 'true');
  await expect(read).toHaveAttribute('title', en['automation.reason.noLane']);
  await drawPoint(200, 0.5);
  await pressed(`track-read-${TRK}`, true);
  await pressed(`strip-read-${TRK}`, true);
  await oneRevision('R off', () => read.click());
  expect((await laneOf('gain'))!.read).toBe(false);
  await pressed(`track-read-${TRK}`, false);
  await undo();
  await pressed(`track-read-${TRK}`, true);
  const laneId = (await laneOf('gain'))!.id;
  await engine!.call('command.execute', { commands: [{ op: 'automation.set_read', laneId, read: false }] });
  await pressed(`track-read-${TRK}`, false);
  const agent = await agentFor(app!);
  const hash = (await agent.tool('submit_plan', { steps: [{ op: 'automation.set_read', laneId, read: true }] })).hash as string;
  await selectPlan(page, hash);
  await page.getByTestId('plan-approve-apply').click();
  await pressed(`track-read-${TRK}`, true);
});

test('(3) W is the arm state: Touch on gain and pan, another connection\'s too, unmoved by undo; the section re-arms the selected track; off after a reopen', async () => {
  await start();
  const before = await head();
  await page.getByTestId(`track-header-${TRK}`).click();
  await page.getByTestId(`track-write-${TRK}`).click();
  await pressed(`track-write-${TRK}`, true);
  await pressed('inspector-write', true);
  expect(await armed()).toEqual(arms('touch'));
  expect((await head()).revision, 'arming commits nothing').toBe(before.revision);
  // Undo moves the document and not the arm state.
  await engine!.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: TRK, gainMilliDb: -1000 }] });
  await undo();
  await pressed(`track-write-${TRK}`, true);
  expect(await armed()).toEqual(arms('touch'));
  // The mode and Trim of the Automation section.
  await page.getByTestId('inspector-automation-toggle').click();
  await page.getByTestId('automation-mode').selectOption('latch');
  await expect.poll(armed).toEqual(arms('latch'));
  await page.getByTestId('automation-trim').click();
  await expect.poll(armed).toEqual(arms('latch', true));
  await page.getByTestId('automation-mode').selectOption('write');
  await expect.poll(armed).toEqual(arms('write'));
  await expect(page.getByTestId('automation-trim')).toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId(`track-write-${TRK}`).click();
  await pressed(`track-write-${TRK}`, false);
  expect(await armed()).toEqual([]);
  // Another connection arms the bus and the master.
  await engine!.call('automation.arm', { targets: [{ ref: `bus:${BUS}`, param: 'gain' }, { ref: 'master:master', param: 'gain' }], mode: 'touch' });
  await pressed(`strip-write-bus-${BUS}`, true);
  await pressed('strip-master-write', true);
  await quit();
  await start();
  await pressed(`strip-write-bus-${BUS}`, false);
  await pressed('strip-master-write', false);
  expect(await armed()).toEqual([]);
});

test('(4) a lane: the arrow opens it, key 8 adds and drags a point, Object Selection moves, drags a segment and deletes; one revision and one undo each', async () => {
  await start();
  await openLanes();
  await expect(page.getByTestId(`lane-param-${REF}/gain`)).toHaveAttribute('title', /Volume.*sample-accurate/);
  await selectTool('Digit8', 'tool-draw');
  const gain = await row('gain');
  const mid = gain.y + gain.height / 2;
  await undoable('a point on an empty row', () => press(200, mid), async () => {
    const made = (await laneOf('gain'))!;
    expect(made.read, 'it reads').toBeUndefined();
    expect(made.points).toHaveLength(1);
    expect(made.id).toMatch(/^lane_[0-9a-f]{16}$/);
  });
  await oneRevision('a press dragged before its release', () => drag([200, mid], [200, gain.y + gain.height - 6]));
  const first = (await laneOf('gain'))!.points;
  expect(first).toHaveLength(1);
  expect(first[0]!.value).toBeLessThan(0);
  await oneRevision('a second point', () => press(400, mid));
  await expect.poll(async () => (await row('gain')).points.length).toBe(2);
  // Draw drags the point under the pointer.
  let points = (await row('gain')).points;
  await undoable('Draw drags a point', () => drag([points[0]!.x, points[0]!.y], [points[0]!.x, gain.y + 8]), async () => {
    const now = (await laneOf('gain'))!.points;
    expect(now).toHaveLength(2);
    expect(now[0]!.position).toBe(first[0]!.position);
    expect(now[0]!.value).toBeGreaterThan(first[0]!.value);
  });
  // Object Selection.
  await selectTool('Digit1', 'tool-select');
  points = (await row('gain')).points;
  const before = (await laneOf('gain'))!.points;
  const still = await head();
  await press(points[1]!.x, points[1]!.y);
  await expect.poll(() => hook<string[]>('selectedPoints')).toEqual([before[1]!.position]);
  expect((await head()).revision, 'a selection sends nothing').toBe(still.revision);
  await undoable('a selected point moved in time and value', () => drag([points[1]!.x, points[1]!.y], [points[1]!.x + 80, points[1]!.y + 12]), async () => {
    const now = (await laneOf('gain'))!.points;
    expect(now[0]).toEqual(before[0]);
    expect(Number(now[1]!.position)).toBeGreaterThan(Number(before[1]!.position));
    expect(now[1]!.value).toBeLessThan(before[1]!.value);
  });
  // A segment: its two ends in value only. Both points on one height first.
  const laneId = (await laneOf('gain'))!.id;
  await engine!.call('command.execute', { commands: [{ op: 'automation.set_points', laneId, points: before.map((p) => ({ ...p, value: -6000 })) }] });
  await expect.poll(async () => (await row('gain')).points.map((p) => p.value)).toEqual([-6000, -6000]);
  points = (await row('gain')).points;
  await undoable('a segment dragged', () => drag([(points[0]!.x + points[1]!.x) / 2, points[0]!.y], [(points[0]!.x + points[1]!.x) / 2 + 30, points[0]!.y + 10]), async () => {
    const now = (await laneOf('gain'))!.points;
    expect(now.map((p) => p.position)).toEqual(before.map((p) => p.position));
    expect(now[0]!.value).toBeLessThan(-6000);
    expect(now[1]!.value).toBe(now[0]!.value);
  });
  await press(points[0]!.x, points[0]!.y);
  await expect.poll(() => hook<string[]>('selectedPoints')).toEqual([before[0]!.position]);
  await undoable('Delete removes the selected point', () => page.keyboard.press('Delete'), async () => {
    expect((await laneOf('gain'))!.points.map((p) => p.position)).toEqual([before[1]!.position]);
    expect(((await engine!.call('session.sync')) as { chunk: { clips: unknown[] } }).chunk.clips, 'no clip went').toHaveLength(4);
  });
});

test('(5) a Touch pass is one revision whose lane shows in the row; under Latch the cap keeps the pass\'s value until the pass ends', async () => {
  await start();
  await openLanes();
  const write = async (mode: string) => engine!.call('automation.arm', { targets: [{ ref: REF, param: 'gain' }], mode });
  await page.getByTestId(`strip-write-${TRK}`).click();
  await pressed(`strip-write-${TRK}`, true);
  const before = await head();
  const ends = () => engine!.ofType('automation.pass_ended') as unknown as Array<{ target: { param: string }; committed: string | null }>;
  const pull = async (dy: number) => {
    const start = await grip(`fader-${TRK}`);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x, start.y + dy, { steps: 8 });
    await page.mouse.up();
  };
  await page.getByTestId('transport-play').click();
  await pressed('transport-play', true);
  await pull(40);
  await expect.poll(() => ends().length).toBe(1);
  await page.getByTestId('transport-stop').click();
  await pressed('transport-play', false);
  expect(ends()[0]!.committed).toBe(`r${before.revision + 1}`);
  expect((await head()).revision, 'one pass is one revision').toBe(before.revision + 1);
  await expect.poll(async () => (await row('gain')).points.length).toBeGreaterThan(0);
  const lane = (await laneOf('gain'))!;
  expect((await row('gain')).lane).toBe(lane.id);
  await pressed(`strip-read-${TRK}`, true);
  expect(await page.getByTestId(`fader-${TRK}`).getAttribute('aria-valuenow'), 'the static value again').toBe('0');

  // Latch: the pass goes on after the release, and the cap with it.
  await write('latch');
  await page.getByTestId('transport-play').click();
  await pressed('transport-play', true);
  await pull(40);
  // gesture.end is answered: from here the value is the pass's, not the gesture's.
  await page.waitForFunction(() => !(window as unknown as { __siannGestures: { active: boolean } }).__siannGestures.active);
  expect(Number(await page.getByTestId(`fader-${TRK}`).getAttribute('aria-valuenow')), 'the pass\'s value').toBeLessThan(0);
  expect(ends(), 'the pass is still open').toHaveLength(1);
  await page.getByTestId('transport-stop').click();
  await expect.poll(() => ends().length).toBe(2);
  await expect(page.getByTestId(`fader-${TRK}`)).toHaveAttribute('aria-valuenow', '0');
  expect((await head()).revision).toBe(before.revision + 2);
});

test('(6) a bus\'s pan is one gesture and one revision', async () => {
  await start();
  const knob = await grip(`pan-${BUS}`);
  await oneRevision('the bus pan', async () => {
    await page.mouse.move(knob.x, knob.y);
    await page.mouse.down();
    await page.mouse.move(knob.x - 30, knob.y, { steps: 5 });
    // The engine holds the target while the knob is dragged.
    await page.waitForFunction(() => (window as unknown as { __siannGestures: { settled: boolean } }).__siannGestures.settled);
    expect(await engine!.refused('gesture.begin', { target: { ref: `bus:${BUS}`, param: 'pan' } })).toBe('gesture_held');
    await page.mouse.up();
  });
});

test('(7) without the lanes no control is in the DOM and the neighbours keep their boxes; without the write passes W alone is gone', async () => {
  await start();
  await page.getByTestId(`track-header-${TRK}`).click();
  const boxes = async () => {
    const out: Record<string, readonly [number, number]> = {};
    for (const id of [`track-record-${TRK}`, `pan-${TRK}`, 'tool-play', 'tool-mute', 'inspector-edit']) {
      const el = page.locator(`[data-testid="${id}"], [data-part="${id}"]`).first();
      const box = (await el.boundingBox())!;
      out[id] = [box.x, box.y];
    }
    for (const id of [TRK, `bus-${BUS}`, 'master']) {
      const box = (await page.getByTestId(`mixer-strip-${id}`).locator('.nametag').boundingBox())!;
      out[id] = [box.x, box.y];
    }
    // The Inspector's sections below Automation move up when it is left out (11.2, m5c-ui-channel-inspector): not measured.
    return out;
  };
  // Unrounded: the Inspector's sections start at fractions of a pixel, so two
  // rounded boxes can differ by 1 over a shift nobody can see.
  const sameBoxes = (now: Awaited<ReturnType<typeof boxes>>, playMayMove = 0.5) => {
    for (const [id, box] of Object.entries(full)) {
      const shift = Math.max(Math.abs(now[id]![0] - box[0]), Math.abs(now[id]![1] - box[1]));
      expect(shift, `${id}: ${box.join(', ')} -> ${now[id]!.join(', ')}`).toBeLessThan(id === 'tool-play' ? playMayMove : 0.5);
    }
  };
  const full = await boxes();
  // An absent tool takes no space (m5c-ui-toolbar-ruler): without the lanes Play moves left by Draw's box and the gap between tools.
  const draw = (await page.locator('[data-part="tool-8"]').boundingBox())!;
  const caps = (await engine!.call('engine.capabilities')) as { commands: string[]; methods: string[]; features: Record<string, unknown> };
  const passes = ['automation.arm', 'automation.arm_state'];
  const noWrite = { ...caps, features: { ...caps.features, automationWritePasses: false }, methods: caps.methods.filter((m) => !passes.includes(m)) };
  const noLanes = { ...noWrite, features: { ...noWrite.features, automationLanes: false } };
  const reduced = async (name: string, value: unknown) => {
    const file = path.join(scratch, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify(value));
    await quit();
    await start({ SIANN_TEST_CAPABILITIES: file });
    await page.getByTestId(`track-header-${TRK}`).click();
  };
  const R = '[data-part$="-read"], [data-part-of="read"], [data-testid="strip-master-read"]';
  const W = '[data-part$="-write"], [data-part-of="write"], [data-testid="strip-master-write"]';

  await reduced('without-write-passes', noWrite);
  await expect(page.getByTestId(`track-read-${TRK}`)).toBeVisible();
  await expect(page.locator(W)).toHaveCount(0);
  await page.getByTestId('inspector-automation-toggle').click();
  await expect(page.getByTestId('automation-mode')).toHaveCount(0);
  await page.getByTestId('inspector-automation-toggle').click();
  sameBoxes(await boxes());

  await reduced('without-lanes', noLanes);
  await expect(page.getByTestId('tool-play')).toBeVisible();
  await expect(page.locator(R)).toHaveCount(0);
  await expect(page.locator(W)).toHaveCount(0);
  await expect(page.locator('[data-part="inspector-automation"], [data-part="tool-8"], [data-testid^="track-lanes-"], [data-testid^="lane-head-"]')).toHaveCount(0);
  expect(await hook<unknown[]>('laneRows')).toEqual([]);
  // Play moves left by Draw's box (and the hairline gap); nothing else moves.
  sameBoxes(await boxes(), draw.width + 2.01);
});

// m5c-ui-clips-automation (UI redesign 11.1, "Rows and the lane header", "A
// click adds a point, and W's menu"; the arrange review's automation-a).
const commits = async (id?: string): Promise<number> =>
  page.evaluate((counted) => {
    const w = window as unknown as { __siannCommits?: number; __siannCommitsBy?: Record<string, number> };
    return (counted === null ? w.__siannCommits : w.__siannCommitsBy?.[counted]) ?? 0;
  }, id ?? null);
const laneFrames = (): Promise<number> => page.evaluate(() => (window as unknown as { __siannTransport: { laneValueFrames(): number } }).__siannTransport.laneValueFrames());

test('(8) a lane header: its parameter, the value at the cursor, its own R, the close button and the point count; rows 72 px with an add row', async () => {
  await start();
  await drawPoint(200, 0.5);
  const gainHead = page.getByTestId(`lane-head-${REF}/gain`);
  await expect(gainHead.locator('.param')).toHaveText('Volume');
  await expect(gainHead.locator('.l2')).toContainText('At cursor');
  await expect(gainHead.locator('.l2')).toContainText('1 point');
  await expect(page.getByTestId(`lane-value-${REF}/gain`)).toHaveText(/dB$/);
  await expect(page.getByTestId(`lane-value-${REF}/pan`)).toHaveText('C');
  const gain = await row('gain');
  expect(gain.height).toBe(72);
  const box = (await gainHead.boundingBox())!;
  expect(Math.round(box.height)).toBe(72);
  await expect(page.getByTestId(`lane-add-${TRK}`)).toBeVisible();
  expect(Math.round((await page.getByTestId(`lane-add-${TRK}`).boundingBox())!.height)).toBe(24);
  // Its R: one automation.set_read of its own lane; the pan row's is disabled without a lane.
  await expect(page.getByTestId(`lane-read-${REF}/pan`)).toHaveAttribute('aria-disabled', 'true');
  await undoable('a lane\'s R', () => page.getByTestId(`lane-read-${REF}/gain`).click(), async () => {
    expect((await laneOf('gain'))!.read).toBe(false);
    await pressed(`lane-read-${REF}/gain`, false);
  });
  // The scale: drawn on the canvas, its marks at the row's values.
  const scale = await hook<Array<{ label: string; y: number }>>('laneScale', `${REF}/gain`);
  expect(scale.map((m) => m.label)).toEqual(['+6', '0', '-12', '-40']);
  // The close button hides the row and keeps the lane; the add row's menu shows it again.
  await page.getByTestId(`lane-close-${REF}/gain`).click();
  await expect(gainHead).toHaveCount(0);
  expect(await laneOf('gain'), 'the data stays').toBeDefined();
  await page.getByTestId(`lane-add-${TRK}`).click();
  const add = page.getByTestId('lane-add-menu');
  await expect(add).toBeVisible();
  await add.getByRole('menuitem', { name: 'Volume' }).click();
  await expect(gainHead).toBeVisible();
  // The parameter's menu changes the row to another parameter in place (a send of the track to Verb).
  await engine!.call('command.execute', { commands: [{ op: 'send.add', sendId: 'snd_v', trackId: TRK, busId: BUS, levelMilliDb: 0, pre: false }] });
  await page.getByTestId(`lane-param-${REF}/gain`).click();
  const params = page.getByTestId('lane-param-menu');
  await expect(params.getByRole('menuitemradio', { name: 'Volume' })).toHaveAttribute('aria-checked', 'true');
  await params.getByRole('menuitemradio', { name: /Send: Verb level/ }).click();
  // The row re-added from the add menu came last (after Pan); the change keeps its place.
  await expect(page.getByTestId('lane-head-send:snd_v/level').locator('.param')).toHaveText('Send: Verb level');
  await expect(page.locator('.lane-head').last()).toHaveAttribute('data-testid', 'lane-head-send:snd_v/level');
  await expect(page.locator('.lane-head')).toHaveCount(2);
});

test('(9) Object Selection: a click on empty row space adds a point, a click on a segment adds one on the curve, one revision each', async () => {
  await start();
  await drawPoint(200, 0.5);
  await oneRevision('a second point', async () => press(500, (await row('gain')).y + 20));
  await selectTool('Digit1', 'tool-select');
  const gain = await row('gain');
  const [a, b] = gain.points;
  // A press on the segment released where it was: a point with the curve's value.
  const mx = (a!.x + b!.x) / 2;
  const my = (a!.y + b!.y) / 2;
  await undoable('a click on a segment', () => press(mx, my), async () => {
    const now = (await laneOf('gain'))!.points;
    expect(now).toHaveLength(3);
    expect(now[1]!.value).toBeGreaterThan(Math.min(now[0]!.value, now[2]!.value) - 1);
    expect(now[1]!.value).toBeLessThan(Math.max(now[0]!.value, now[2]!.value) + 1);
    expect(await hook<string[]>('selectedPoints')).toEqual([now[1]!.position]);
  });
  // A click on empty row space: a point there.
  await undoable('a click on empty row space', () => press(320, gain.y + gain.height - 8), async () => {
    expect((await laneOf('gain'))!.points).toHaveLength(3);
  });
});

test('(10) W\'s menu: right-click, the menu key and a long press open it; a choice re-arms that channel; a long press sends no toggle', async () => {
  await start();
  const w = page.getByTestId(`track-write-${TRK}`);
  await w.click({ button: 'right' });
  const menu = page.getByTestId('write-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.mh')).toHaveText(en['writeMenu.title']);
  await expect(menu.getByRole('menuitemradio')).toHaveText([/Touch/, /Latch/, /Write/]);
  await expect(menu.getByRole('menuitemradio', { name: /Touch/ })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemcheckbox', { name: /Trim/ })).toHaveAttribute('aria-checked', 'false');
  await menu.getByRole('menuitemradio', { name: /Latch/ }).click();
  expect(await armed(), 'not armed: nothing is armed').toEqual([]);
  await w.click();
  await expect.poll(armed).toEqual(arms('latch'));
  await w.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /^Write/ }).click();
  await expect.poll(armed).toEqual(arms('write'));
  // A long press opens it and sends no toggle.
  const box = (await w.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(menu).toBeVisible({ timeout: 2_000 });
  await page.mouse.up();
  await expect(menu.getByRole('menuitemcheckbox', { name: /Trim/ })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  expect(await armed(), 'the long press toggled nothing').toEqual(arms('write'));
  // On a mixer strip too.
  await page.getByTestId(`strip-write-${TRK}`).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
});

test('(11) the value at the cursor follows the playhead with zero React commits; a stopped window runs no animation frame (profiling bundle)', async () => {
  test.setTimeout(180_000);
  await start({ SIANN_SHELL_PROFILING: '1' });
  await drawPoint(200, 0.2);
  await oneRevision('a second point', async () => press(600, (await row('gain')).y + 60));
  const value = page.getByTestId(`lane-value-${REF}/gain`);
  // Stopped: no animation frame for the lane values over a while.
  const idle = await laneFrames();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await expect.poll(async () => (await laneFrames()) - idle, { timeout: 3_000, intervals: [500, 500, 500] }).toBe(0);
  await engine!.call('transport.locate', { frames: '0' });
  const first = await value.textContent();
  await engine!.call('transport.play');
  const startFrames = await laneFrames();
  await expect.poll(laneFrames).toBeGreaterThan(startFrames + 10);
  const before = { timeline: await commits('timeline') };
  await expect(value).not.toHaveText(first ?? '', { timeout: 20_000 });
  await expect.poll(laneFrames).toBeGreaterThan(startFrames + 60);
  expect(await commits('timeline'), 'the value is written without a React commit').toBe(before.timeline);
  await engine!.call('transport.stop');
  // Stopped again: the frames stop.
  await expect.poll(async () => {
    const a = await laneFrames();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
    return (await laneFrames()) - a;
  }).toBe(0);
});

// Fix round 1 of m5c-ui-clips-automation (UI redesign 11.1, "Which rows a
// track shows"). The two menus of the lane headers are drawn where they open
// and on top: every item's centre is inside the window and hits the item
// itself (inside the track list they were clipped by its overflow and placed
// by its transform, and a click only reached them because Playwright scrolls
// first, so the check reads the page, it does not click). Add with nothing
// left is aria-disabled with its reason and opens nothing.
test('(12) the parameter menu and the add menu are seen where they open; Add with nothing left is aria-disabled "Every parameter is shown"', async () => {
  await start();
  await openLanes();
  const seen = async (testid: string, from: string) => {
    const menu = page.getByTestId(testid);
    await expect(menu).toBeVisible();
    const found = await page.evaluate(
      ({ id, opener }) => {
        const root = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        const button = document.querySelector<HTMLElement>(`[data-testid="${opener}"]`)!.getBoundingClientRect();
        const out: string[] = [];
        const box = root.getBoundingClientRect();
        // Under its button, or above it when the window has no room below.
        if (Math.abs(box.left - button.left) > 1 || (Math.abs(box.top - button.bottom) > 1 && Math.abs(box.bottom - button.top) > 1)) out.push(`the menu at ${box.left},${box.top}, not at its button at ${button.left},${button.bottom}`);
        for (const item of root.querySelectorAll<HTMLElement>('.mi')) {
          const r = item.getBoundingClientRect();
          const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) out.push(`"${item.textContent}" outside the window`);
          else if (!item.contains(document.elementFromPoint(x, y))) out.push(`"${item.textContent}" is under ${document.elementFromPoint(x, y)?.className ?? 'nothing'}`);
        }
        if (root.querySelectorAll('.mi').length === 0) out.push('no item');
        return out;
      },
      { id: testid, opener: from },
    );
    expect(found, testid).toEqual([]);
  };
  // Volume and Pan shown, no send: nothing to add.
  const add = page.getByTestId(`lane-add-${TRK}`);
  await expect(add).toHaveAttribute('aria-disabled', 'true');
  await expect(add).toHaveAttribute('title', en['automationRows.allShown']);
  await add.click({ force: true });
  await expect(page.getByTestId('lane-add-menu')).toHaveCount(0);
  // The parameter menu at its button.
  await page.getByTestId(`lane-param-${REF}/gain`).click();
  await seen('lane-param-menu', `lane-param-${REF}/gain`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('lane-param-menu')).toHaveCount(0);
  // Pan closed: Add offers it, at the add row.
  await page.getByTestId(`lane-close-${REF}/pan`).click();
  await expect(add).not.toHaveAttribute('aria-disabled', 'true');
  await add.click();
  await seen('lane-add-menu', `lane-add-${TRK}`);
  await page.getByTestId('lane-add-menu').getByRole('menuitem', { name: 'Pan' }).click();
  await expect(page.getByTestId(`lane-head-${REF}/pan`)).toBeVisible();
});

test('(13) the lanes arrow has automation-a\'s .aut look: 16 by 14 px with a 3 px radius in --tx-hint, --bg-4 and --tx-1 on hover, in its place', async () => {
  await start();
  const header = page.getByTestId(`track-header-${TRK}`);
  const arrow = page.getByTestId(`track-lanes-${TRK}`);
  await expect(arrow).toBeVisible();
  // The colours the tokens give, read from a probe.
  const tokens = await page.evaluate(() => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);
    const read = (name: string) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    };
    // --tx-hint where the mockup says --tx-3, which reads under 4.5:1 (m5c-ui-feedback-window, 11.1 "Contrast and size").
    const out = { tx3: read('--tx-hint'), tx1: read('--tx-1'), bg4: '' };
    probe.style.backgroundColor = 'var(--bg-4)';
    out.bg4 = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return out;
  });
  const look = () => arrow.evaluate((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return { width: box.width, height: box.height, radius: style.borderTopLeftRadius, color: style.color, background: style.backgroundColor };
  });
  await page.mouse.move(1, 1);
  const rest = await look();
  expect({ width: rest.width, height: rest.height, radius: rest.radius, color: rest.color }).toEqual({ width: 16, height: 14, radius: '3px', color: tokens.tx3 });
  // Its place: the header's lower-left corner, inside the number's column.
  const [h, a, idx] = [(await header.boundingBox())!, (await arrow.boundingBox())!, (await header.locator('.idx').boundingBox())!];
  expect(Math.abs(a.y + a.height - (h.y + h.height))).toBeLessThanOrEqual(1);
  expect(a.x).toBeGreaterThanOrEqual(idx.x - 0.5);
  expect(a.x + a.width).toBeLessThanOrEqual(idx.x + idx.width + 0.5);
  await arrow.hover();
  await expect.poll(async () => {
    const over = await look();
    return { color: over.color, background: over.background };
  }).toEqual({ color: tokens.tx1, background: tokens.bg4 });
});

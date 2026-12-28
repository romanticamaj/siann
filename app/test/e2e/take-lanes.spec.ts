// Takes in lanes end to end (m6b-ui-take-lanes; UI redesign 3.5 (a) to (e),
// 3.6; the arrange mockup's takes-a): the app on the real siann-engine and the
// paced fake device, whose outputs loop back to its inputs, after a loop
// recording of three passes (or more on a slow machine) over the locators, as
// recording.spec.ts makes one. At 240 BPM a bar is one second.
//
// - The lanes open once by themselves when the recording's clips arrive; one
//   row per pass, each clip selectable in its own row; the header's button
//   closes and opens them, and a closed track stays closed after a later
//   revision. When they open so, a message says how many takes the loop
//   recorded and which one is heard (takes-a's status line).
// - A take control below the view that takes the focus scrolls the lanes, not
//   the list, so every header stays beside its row.
// - Closed, the clip's title opens the take menu (the shared .menu / .mi with
//   .chk on the heard take), which changes the take; Up and Down move the
//   choice and the selection.
// - Each lane's listen button plays its take without choosing it (take
//   audition; 3.5 (f)): the engine says the take is heard, the button is lit,
//   the status bar names it, and nothing is committed or submitted; a second
//   press, Escape, an edit and choosing a take stop it.
// - Each choice, Keep the chosen one and Takes to tracks is exactly one new
//   revision, the mutes and lanes the session reads are the rule's, the media
//   entity stays, and one undo restores the document.
// - Against capabilities without features.clipLanes no control is in the DOM,
//   no row is added and the clips stay in the track's one row.
//
// Waits are condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT } from './support/launch';
import { launchApp, seedBundle } from './support/seed';

const RATE = 48000;
// 240 BPM: one bar is one second.
const BAR = RATE;
const LEFT = 1 * BAR;
const RIGHT = 3 * BAR;
const FIXTURES = path.resolve(__dirname, '..', 'unit', 'fixtures');
const NO_LANES = { SIANN_TEST_CAPABILITIES: path.join(FIXTURES, 'capabilities-no-clip-lanes.json') };

interface ClipJson {
  readonly id: string;
  readonly trackId: string;
  readonly mediaId: string;
  readonly position: { readonly value: string };
  readonly length: string;
  readonly muted?: boolean;
  readonly lane?: number;
}

interface Rect {
  readonly clipId: string;
  readonly trackId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly length: string;
  readonly takeRow?: number;
  readonly takeMenu?: boolean;
}

interface TakeRow {
  readonly trackId: string;
  readonly index: number;
  readonly lane: number;
  readonly y: number;
  readonly height: number;
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.setTimeout(150_000);

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-take-lanes-'));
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

async function launch(env: Record<string, string> = {}): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env, audio: FAKE_INPUT });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  engine = await engineClient(page);
  await expect(page.getByTestId('clip-count')).toHaveText('12');
  await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await expect(page.getByTestId('transport-record')).not.toHaveAttribute('title', new RegExp(en['record.reason.noInput']));
}

async function hook<T>(name: string): Promise<T> {
  return page.evaluate((called) => {
    const hooks = (window as unknown as { __siannTimeline?: Record<string, () => unknown> }).__siannTimeline;
    if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
    return hooks[called]!();
  }, name) as Promise<T>;
}

async function sync(): Promise<{ clips: ClipJson[]; media: Array<{ id: string }>; tracks: Array<{ id: string }> }> {
  const answer = (await engine!.call('session.sync')) as { chunk: { clips?: ClipJson[]; media?: Array<{ id: string }>; tracks?: Array<{ id: string }> } };
  return { clips: answer.chunk.clips ?? [], media: answer.chunk.media ?? [], tracks: answer.chunk.tracks ?? [] };
}

const takes = async () => (await sync()).clips.filter((c) => !c.id.startsWith('clp_src_'));
const heardLanes = async () => (await takes()).filter((c) => c.trackId === 'trk_rec' && c.muted !== true).map((c) => c.lane ?? 0);

function number(revision: string): number {
  const match = /^r(\d+)$/.exec(revision);
  if (!match) throw new Error(`not a revision: ${revision}`);
  return Number(match[1]);
}

async function head(): Promise<{ revision: string; documentHash: string }> {
  const inspect = await engine!.call('session.inspect');
  return { revision: inspect.revision as string, documentHash: inspect.documentHash as string };
}

async function painted(): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

// One operation: exactly one new revision (the window's counter and the
// engine's), then `check`, then one session.undo restores the documentHash.
async function operation(name: string, act: () => Promise<void>, check: () => Promise<void>): Promise<void> {
  const before = await head();
  const next = `r${number(before.revision) + 1}`;
  await act();
  await expect(page.getByTestId('revision'), name).toHaveText(next);
  expect((await head()).revision, `${name}: exactly one revision`).toBe(next);
  await check();
  await engine!.call('session.undo');
  const undone = await head();
  expect(undone.documentHash, `${name}: one undo restores the document`).toBe(before.documentHash);
  await expect(page.getByTestId('revision')).toHaveText(undone.revision);
  await painted();
}

async function canvasAt(x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  return { x: box.x + x, y: box.y + y };
}

async function clickCanvas(x: number, y: number): Promise<void> {
  const at = await canvasAt(x, y);
  await page.mouse.click(at.x, at.y);
}

// A loop recording on trk_rec over [LEFT, RIGHT), stopped in its third pass
// (or a later one on a slow machine); resolves to the number of passes.
async function recordPasses(): Promise<number> {
  const watcher = await engineClient(page, { events: true });
  await engine!.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(LEFT), right: String(RIGHT) }] });
  await engine!.call('transport.set_cycle', { enabled: true });
  await page.getByTestId('track-record-trk_rec').click();
  await expect(page.getByTestId('track-record-trk_rec')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  const state = () => watcher.ofType('record.changed').at(-1) as unknown as { takes: Array<{ pass: number }> } | undefined;
  await expect.poll(() => state()?.takes[0]?.pass ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  await page.getByTestId('transport-stop').click();
  const passes = state()!.takes[0]!.pass;
  await expect.poll(async () => (await takes()).length, { timeout: 15_000 }).toBe(passes);
  // Disarm, so R and the record keys are idle.
  await page.getByTestId('track-record-trk_rec').click();
  watcher.close();
  return passes;
}

// The middle of the part of a clip in view (auto-scroll may have moved its start or its end out).
const inside = async (r: { x: number; width: number }) => {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  return (Math.max(r.x, 0) + Math.min(r.x + r.width, box.width)) / 2 - r.x;
};
const rects = () => hook<Rect[]>('clips');
const rowRects = async () => (await rects()).filter((r) => r.takeRow !== undefined);
const lanes = (p: Page) => p.getByTestId('take-lanes-trk_rec');

test('after a three-pass loop recording the lanes open once, each pass in its own row; a click chooses it, the button closes and opens them, the title menu and Up and Down change the take, each choice one revision and one undo', async () => {
  await launch();
  const passes = await recordPasses();
  const button = page.getByTestId('track-takes-trk_rec');

  // Open by themselves, one row per pass, takes-a's words.
  await expect(lanes(page)).toBeVisible();
  // And say so: takes-a's line, "循環錄了 4 次，目前聽到第 4 次".
  const said = (await heardLanes())[0]! + 1;
  await expect(page.getByTestId('toast-message').filter({ hasText: en['takes.opened']({ n: passes, take: said }) })).toHaveCount(1);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(button).toHaveText(String(passes));
  await expect(button).toHaveAccessibleName(`${passes} takes`);
  await expect(lanes(page).locator('.tk-head')).toHaveCount(passes);
  await expect(lanes(page).locator('.tk-foot .pickbtn')).toHaveText([en['takes.keep'], en['takes.toTracks']]);
  // Each lane's listen button (takes-a's speaker), named for its take and not lit.
  await expect(lanes(page).locator('.tk-head .msr.s')).toHaveCount(passes);
  for (let lane = 0; lane < passes; lane += 1) {
    await expect(page.getByTestId(`take-listen-trk_rec-${lane}`)).toHaveAccessibleName(en['takes.listen'].replace('{n}', String(lane + 1)));
    await expect(page.getByTestId(`take-listen-trk_rec-${lane}`)).toHaveAttribute('aria-pressed', 'false');
  }
  const heard = (await heardLanes())[0]!;
  await expect(page.getByTestId(`take-head-trk_rec-${heard}`)).toHaveClass(/\bon\b/);
  await expect(page.getByTestId(`take-use-trk_rec-${heard}`)).toHaveText(en['takes.used']);

  // Every clip can be seen and selected in its own row (acceptance 2).
  await expect.poll(async () => (await rowRects()).length).toBe(passes);
  const rows = await rowRects();
  expect(new Set(rows.map((r) => r.takeRow)).size).toBe(passes);
  const heardRow = rows.find((r) => r.takeRow === heard)!;
  await clickCanvas(heardRow.x + (await inside(heardRow)), heardRow.y + heardRow.height / 2);
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual([heardRow.clipId]);

  // A click on a muted pass in its row selects and chooses it: one revision, one undo.
  const first = rows.find((r) => r.takeRow === 0)!;
  await operation(
    'a click in a take lane',
    async () => clickCanvas(first.x + (await inside(first)), first.y + first.height / 2),
    async () => {
      await expect.poll(heardLanes).toEqual([0]);
      await expect.poll(() => hook<string[]>('selectedClips')).toEqual([first.clipId]);
      await expect(page.getByTestId('take-head-trk_rec-0')).toHaveClass(/\bon\b/);
    },
  );
  await expect.poll(heardLanes).toEqual([heard]);

  // Use on a lane header chooses the whole take (a lane neither heard nor 0).
  const other = Array.from({ length: passes }, (_, lane) => lane).find((lane) => lane !== heard && lane !== 0)!;
  await operation(
    'Use',
    () => page.getByTestId(`take-use-trk_rec-${other}`).click(),
    async () => {
      await expect.poll(heardLanes).toEqual([other]);
      await expect(page.getByTestId(`take-use-trk_rec-${other}`)).toHaveText(en['takes.used']);
    },
  );

  // The header's button closes them: no row in the DOM or on the canvas.
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(lanes(page)).toHaveCount(0);
  await expect.poll(async () => (await rowRects()).length).toBe(0);

  // Closed, the heard clip's title opens the take menu, which changes the take.
  const titled = await expect
    .poll(async () => (await rects()).find((r) => r.takeMenu === true && r.trackId === 'trk_rec')?.clipId ?? null)
    .not.toBeNull()
    .then(async () => (await rects()).filter((r) => r.takeMenu === true && r.trackId === 'trk_rec'));
  const top = titled.at(-1)!;
  await clickCanvas(top.x + (await inside(top)), top.y + 3 + 6);
  const menu = page.getByTestId('take-menu');
  await expect(menu).toBeVisible();
  // Fixed at the press, inside the window (a .menu alone is absolute in the lanes' frame).
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu).toHaveClass(/\bmenu\b/);
  await expect(menu.locator('.mi[data-lane]')).toHaveCount(passes);
  await expect(menu.locator(`.mi[data-lane="${heard}"]`)).toHaveClass(/\bchk\b/);
  await operation(
    'the title menu',
    () => menu.locator('.mi[data-lane="0"]').click(),
    async () => {
      await expect.poll(heardLanes).toEqual([0]);
      await expect(menu).toHaveCount(0);
    },
  );
  // A revision later the lanes stay closed: they opened once.
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  // Up and Down move the choice and the selection.
  const heardRect = (await rects()).find((r) => r.trackId === 'trk_rec' && r.takeMenu === true && r.takeRow === undefined && r.clipId === top.clipId)!;
  const selectHeard = async () => clickCanvas(heardRect.x + (await inside(heardRect)), heardRect.y + heardRect.height - 14);
  await selectHeard();
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual([heardRect.clipId]);
  await operation(
    'Up',
    () => page.keyboard.press('ArrowUp'),
    async () => {
      await expect.poll(heardLanes).toEqual([heard - 1]);
      const now = (await takes()).find((c) => c.trackId === 'trk_rec' && (c.lane ?? 0) === heard - 1)!;
      await expect.poll(() => hook<string[]>('selectedClips')).toEqual([now.id]);
    },
  );
  // From the heard take again: Down chooses the lane below it (the last pass, cut by Stop).
  await selectHeard();
  await expect.poll(() => hook<string[]>('selectedClips')).toEqual([heardRect.clipId]);
  if (heard + 1 < passes) {
    await operation(
      'Down',
      () => page.keyboard.press('ArrowDown'),
      async () => {
        await expect.poll(heardLanes).toEqual([heard + 1]);
      },
    );
  }

  // The button opens them again.
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(lanes(page).locator('.tk-head')).toHaveCount(passes);
});

// The list is no DOM scroll (TrackList.tsx): its column follows the lanes'
// scroll by a transform. A control below the view that takes the focus (Tab,
// or the scroll into view before a click) scrolls the list natively; that
// scroll goes to the lanes, so the list stays at 0 and every header stays
// beside its row (fix round 2: the tour's state after Takes to tracks had the
// headers two rows off their lanes).
test('a lane\'s listen button plays its take without choosing it: the engine hears the take, no revision and no plan, the button lit and the status bar naming it; another lane moves it, and a second press, Escape, choosing a take and an edit stop it', async () => {
  await launch();
  const passes = await recordPasses();
  await expect(lanes(page)).toBeVisible();
  const before = await head();
  const chosen = await heardLanes();
  expect(chosen).toHaveLength(1);
  const plansBefore = ((await engine!.call('plan.list')).plans as unknown[]).length;
  const sent = (pattern: string) => page.evaluate((source) => (window as unknown as { __siannClient: { sent(): Array<{ method: string }> } }).__siannClient.sent().filter((r) => new RegExp(source).test(r.method)).length, pattern);
  const mutating = '^(command\\.execute|plan\\.(submit|approve|propose|apply))$';
  const mutatingBefore = await sent(mutating);
  const others = Array.from({ length: passes }, (_, lane) => lane).filter((lane) => !chosen.includes(lane));
  const [first, second] = [others[0]!, others[1]!];
  const listen = (lane: number) => page.getByTestId(`take-listen-trk_rec-${lane}`);
  const heardBy = async () => {
    const inspect = await engine!.call('session.inspect');
    return { heard: inspect.heard, take: inspect.take ?? null, revision: inspect.revision, documentHash: inspect.documentHash };
  };
  const untouched = async (what: string) => {
    expect((await head()), `${what}: no revision`).toEqual(before);
    expect(await heardLanes(), `${what}: the chosen take is the chosen take`).toEqual(chosen);
    await expect(page.getByTestId('revision')).toHaveText(before.revision);
    expect(((await engine!.call('plan.list')).plans as unknown[]).length, `${what}: no plan`).toBe(plansBefore);
    // (sent() keeps the last requests only, so the count can fall, never rise.)
    expect(await sent(mutating), `${what}: the window sent no command and no plan`).toBeLessThanOrEqual(mutatingBefore);
    // Use and the lit head stay the chosen take's.
    await expect(page.getByTestId(`take-use-trk_rec-${chosen[0]}`)).toHaveText(en['takes.used']);
    await expect(lanes(page).locator('.tk-head.on')).toHaveCount(1);
    await expect(page.getByTestId(`take-head-trk_rec-${chosen[0]}`)).toHaveClass(/\bon\b/);
  };
  const main = async () => {
    await expect(page.getByTestId('status-heard')).toHaveAttribute('data-heard', 'main');
    await expect(lanes(page).locator('.msr.on')).toHaveCount(0);
    expect((await heardBy()).heard).toBe('main');
  };
  await expect(page.getByTestId('status-heard')).toHaveText(en['status.hearMain']);

  // A press: the engine hears the take, the button is lit, the status bar names it.
  await listen(first).click();
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  await expect(listen(first)).toHaveClass(/\bon\b/);
  await expect(lanes(page).locator('.msr.on')).toHaveCount(1);
  await expect(page.getByTestId('status-heard')).toHaveAttribute('data-heard', 'take');
  await expect(page.getByTestId('status-heard')).toHaveText(en['status.hearTake'].replace('{n}', String(first + 1)));
  await expect(page.locator('[data-part=status-hearing]')).toHaveAttribute('title', new RegExp(`Take ${first + 1} of Vox`));
  expect(await heardBy()).toEqual({ heard: 'take', take: { trackId: 'trk_rec', lane: first }, ...before });
  await untouched('listening');
  // The hearing switch and the edit guard treat it as main: Use is enabled.
  await expect(page.getByTestId(`take-use-trk_rec-${first}`)).toBeEnabled();

  // Another lane's button moves the audition: one take is heard at a time.
  await listen(second).click();
  await expect(listen(second)).toHaveAttribute('aria-pressed', 'true');
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('status-heard')).toHaveText(en['status.hearTake'].replace('{n}', String(second + 1)));
  expect((await heardBy()).take).toEqual({ trackId: 'trk_rec', lane: second });
  await untouched('another take');

  // A second press stops it.
  await listen(second).click();
  await expect(listen(second)).toHaveAttribute('aria-pressed', 'false');
  await main();
  await untouched('stopped by a second press');

  // The keyboard: the button takes the focus, Enter presses it, Escape stops it.
  await listen(first).focus();
  await expect(listen(first)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  expect((await heardBy()).take).toEqual({ trackId: 'trk_rec', lane: first });
  await page.keyboard.press('Escape');
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'false');
  await main();
  await untouched('stopped by Escape');

  // The transport is not touched, and the take stays heard while it plays.
  await listen(first).click();
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  expect((await engine!.call('transport.play')).playing).toBe(true);
  await expect.poll(async () => (await hook<number | null>('cursorX')) ?? 0).toBeGreaterThan(0);
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  expect((await heardBy()).heard).toBe('take');
  expect((await engine!.call('transport.stop')).playing).toBe(false);
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  expect((await heardBy()).heard).toBe('take');

  // An edit anywhere stops it: main's new head is heard.
  await engine!.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_src', gainMilliDb: -1000 }] });
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'false');
  await main();
  await engine!.call('session.undo');
  await expect(page.getByTestId('revision')).toHaveText((await head()).revision);

  // Choosing the take heard stops the audition: it is the chosen one now.
  await listen(first).click();
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'true');
  const at = await head();
  await page.getByTestId(`take-use-trk_rec-${first}`).click();
  await expect(page.getByTestId('revision')).toHaveText(`r${number(at.revision) + 1}`);
  await expect.poll(heardLanes).toEqual([first]);
  await expect(listen(first)).toHaveAttribute('aria-pressed', 'false');
  await main();
  await expect(page.getByTestId(`take-use-trk_rec-${first}`)).toHaveText(en['takes.used']);
});

test('a take control below the view that takes the focus scrolls the lanes, and the headers stay beside their rows', async () => {
  await launch();
  await recordPasses();
  await expect(lanes(page)).toBeVisible();
  // A short window (the shortest the window allows) puts the lanes' foot
  // below the event display.
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 600));
  const body = page.getByTestId('track-list-body');
  const split = page.getByTestId('take-split-trk_rec');
  const below = async () => {
    const box = (await body.boundingBox())!;
    return (await split.boundingBox())!.y >= box.y + box.height;
  };
  // And taller tracks (Ctrl+Shift with the wheel), as many steps as it takes.
  const inCanvas = await canvasAt(200, 100);
  await page.mouse.move(inCanvas.x, inCanvas.y);
  await expect
    .poll(async () => {
      if (await below()) return true;
      await page.keyboard.down('Control');
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, -120);
      await page.keyboard.up('Shift');
      await page.keyboard.up('Control');
      return false;
    })
    .toBe(true);
  await expect.poll(async () => (await hook<{ scrollY?: number }>('view')).scrollY ?? 0).toBe(0);
  const aligned = async () => {
    await painted();
    expect(await body.evaluate((el) => el.scrollTop), 'the list keeps no native scroll').toBe(0);
    const scrollY = (await hook<{ scrollY?: number }>('view')).scrollY ?? 0;
    expect(scrollY, 'the lanes scrolled instead').toBeGreaterThan(0);
    expect(await page.locator('.track-list-column').evaluate((el) => (el as HTMLElement).style.transform)).toBe(`translateY(${-scrollY}px)`);
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    const rows = await hook<TakeRow[]>('takeRows');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const head = (await page.getByTestId(`take-head-trk_rec-${row.lane}`).boundingBox())!;
      expect(Math.abs(head.y - (canvas.y + row.y)), `take ${row.lane + 1}'s header beside its row`).toBeLessThanOrEqual(1);
    }
    const box = (await body.boundingBox())!;
    const shown = (await split.boundingBox())!;
    expect(shown.y + shown.height, 'the focused control is in view').toBeLessThanOrEqual(box.y + box.height + 1);
  };

  // The keyboard's way: the focus lands on the foot's button below the view.
  await split.focus();
  await expect(split).toBeFocused();
  await expect.poll(async () => (await hook<{ scrollY?: number }>('view')).scrollY ?? 0).toBeGreaterThan(0);
  await aligned();

  // Back to the top, then the pointer's way, as the tour takes it: the scroll
  // into view before the click (here alone, without the click's revision).
  await page.mouse.move(inCanvas.x, inCanvas.y);
  await page.mouse.wheel(0, -2000);
  await expect.poll(async () => (await hook<{ scrollY?: number }>('view')).scrollY ?? 0).toBe(0);
  await expect.poll(below).toBe(true);
  await split.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await hook<{ scrollY?: number }>('view')).scrollY ?? 0).toBeGreaterThan(0);
  await aligned();
});

test('Keep the chosen one and Takes to tracks are one revision and one undo each, and the media stays in the session', async () => {
  await launch();
  const passes = await recordPasses();
  await expect(lanes(page)).toBeVisible();
  const recorded = await takes();
  const media = recorded[0]!.mediaId;
  const heard = (await heardLanes())[0]!;

  await operation(
    'Keep the chosen one',
    () => page.getByTestId('take-keep-trk_rec').click(),
    async () => {
      const after = (await sync()).clips.filter((c) => c.trackId === 'trk_rec');
      expect(after.map((c) => [c.lane ?? 0, c.muted === true])).toEqual([[0, false]]);
      expect(after[0]!.id).toBe(recorded.find((c) => (c.lane ?? 0) === heard)!.id);
      expect((await sync()).media.map((m) => m.id)).toContain(media);
      await expect(lanes(page)).toHaveCount(0);
      await expect(page.getByTestId('track-takes-trk_rec')).toHaveCount(0);
    },
  );

  const tracksBefore = (await sync()).tracks.length;
  await operation(
    'Takes to tracks',
    () => page.getByTestId('take-split-trk_rec').click(),
    async () => {
      const state = await sync();
      expect(state.tracks.length).toBe(tracksBefore + passes - 1);
      const added = state.tracks.map((t) => t.id).filter((id) => !['trk_src', 'trk_rec', 'trk_rec2'].includes(id));
      expect(added).toHaveLength(passes - 1);
      const moved = state.clips.filter((c) => added.includes(c.trackId));
      expect(moved).toHaveLength(passes - 1);
      expect(moved.every((c) => (c.lane ?? 0) === 0 && c.muted !== true)).toBe(true);
      const kept = state.clips.filter((c) => c.trackId === 'trk_rec');
      expect(kept.map((c) => [c.lane ?? 0, c.muted === true])).toEqual([[0, false]]);
      expect(state.media.map((m) => m.id)).toContain(media);
      for (const id of added) await expect(page.getByTestId(`track-header-${id}`)).toBeVisible();
    },
  );
});

test('against capabilities without features.clipLanes no take control is in the DOM, no row is added and the clips stay in the track\'s one row', async () => {
  await launch(NO_LANES);
  const below = await page.getByTestId('track-header-trk_rec2').boundingBox();
  const passes = await recordPasses();
  expect(passes).toBeGreaterThanOrEqual(3);
  await painted();
  await expect(page.locator('.pickbtn, .take-lanes, .tk-head, .tk-foot, .use')).toHaveCount(0);
  await expect(page.getByTestId('track-takes-trk_rec')).toHaveCount(0);
  expect(await page.getByTestId('track-header-trk_rec2').boundingBox()).toEqual(below);
  const all = (await rects()).filter((r) => r.trackId === 'trk_rec');
  expect(all).toHaveLength(passes);
  expect(all.every((r) => r.takeRow === undefined && r.takeMenu !== true)).toBe(true);
  expect(new Set(all.map((r) => r.y)).size).toBe(1);
  expect(await hook<TakeRow[]>('takeRows')).toEqual([]);
});

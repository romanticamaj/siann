// The Cubase user's walkthrough (m5b-cubase-walkthrough; UI redesign spec,
// "Usable release", criteria B to G, UR-12 and 10.11, 27): one session driven
// as a Cubase user drives it, by key presses and pointer gestures, on the
// paced fake device whose outputs loop back to its inputs. Used by
// cubase-walkthrough.spec.ts (one test per criterion) and by ux-tour.spec.ts
// ("Cubase walkthrough tour", states 46 onward, through `onState`).
//
// What is not a key or a pointer gesture in the window, and why (10.11, 27):
// Project > Add Bus is the application menu's item, clicked in the main
// process through Electron's Menu; the save dialog of New Project and the open
// dialog of the Media tab's Import are answered in the main process; the drop
// of files from the OS is the window's drag events through CDP; quit and
// relaunch are the driver's close and launch; the three native <select>s
// (Studio Setup's output and input, the Inspector's input) are set with
// selectOption, since the list a <select> opens is not the page's. The plans
// of G come from an MCP client, which is the agent. Everything else is a key
// or a pointer gesture: the focus moves by F6 and clicks, text is typed, the
// Media tab row is dragged with the mouse (test/walkthrough-guard.test.js).
//
// State is read, never written, through a second engine client that refuses
// every method outside READ_METHODS before it is sent, and through the read
// hooks of SIANN_SHELL_TEST=1. Controls are found by test id, role and data
// attributes only, never by text, so the walkthrough runs in every locale.
// Waits are condition polls, never sleeps.

import { expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { HeardLatchReading } from '../../../src/renderer/model/heard-latch';
import { engineClient, type EngineClient } from './engine-client';
import { launchElectron } from './launch';
import { agentFor, APP_DIR, exeFromEnv, hash8, MAIN, openSection, selectPlan, type Agent } from './seed';
import { pointerDragMediaRow } from './toolbar';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { writeWav } = require('../../../../scripts/create-demo-audio.js') as {
  writeWav(file: string, frequency: number, seconds?: number, sampleRate?: number, amplitude?: number): void;
};

export const RATE = 48000;
// The tempo B types (Shift+T): at 240 BPM a bar is one second, a beat 12000 frames.
export const TEMPO = '240';
export const BAR = RATE;
export const BEAT = RATE / 4;
const MOD = 'ControlOrMeta';
// Full scale for the hot signal of E (16-bit PCM).
const FULL_SCALE = 32767;
// An input meter's hold line (dB): silence below QUIET_DB, a click (at the
// click's -12 dB gain) or a clip heard on the loopback above HEARD_DB.
const FLOOR_DB = -120;
const QUIET_DB = -60;
const HEARD_DB = -40;
// The reason G types when it rejects the second plan (the user's words, not a catalog string).
const REJECT_NOTE = 'Keep the snare in';

// The only methods the walkthrough's own engine client may send.
export const READ_METHODS: ReadonlySet<string> = new Set(['session.sync', 'session.fetch', 'session.inspect', 'engine.status', 'plugin.registry', 'plan.status']);

export interface ReadClient {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}

// A second protocol client that only reads: anything else is refused here,
// before a request leaves the test.
export function readOnly(inner: Pick<EngineClient, 'call' | 'close'>): ReadClient {
  return {
    call(method, params = {}) {
      if (!READ_METHODS.has(method)) return Promise.reject(new Error(`the walkthrough's client only reads: ${method} is not sent`));
      return inner.call(method, params);
    },
    close: () => inner.close(),
  };
}

export type Criterion = 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

export interface WalkState {
  readonly criterion: Criterion;
  // A short English name (the tour's file name slug) and what the state shows.
  readonly name: string;
  readonly notes: string;
}

export interface WalkOptions {
  readonly scratch: string;
  // The system languages the app reports (en-US, zh-TW, zh-CN).
  readonly languages: readonly string[];
  // Called where the tour shoots a state; the window is in that state while it runs.
  readonly onState?: (page: Page, state: WalkState) => Promise<void>;
}

interface Track {
  readonly id: string;
  readonly name: string;
  readonly gainMilliDb?: number;
  readonly pan?: number;
  readonly mute?: boolean;
  readonly solo?: boolean;
  readonly sends?: readonly string[];
  readonly input?: { readonly port: number; readonly channels: number } | null;
  readonly monitor?: string;
}

export interface Clip {
  readonly id: string;
  readonly trackId: string;
  readonly mediaId: string;
  readonly position: { readonly value: string };
  readonly length: string;
  readonly sourceStart?: string;
  readonly gainMilliDb?: number;
  readonly fadeIn?: { readonly length: string } | null;
  readonly fadeOut?: { readonly length: string } | null;
}

interface Marker {
  readonly id: string;
  readonly position: string;
  readonly length?: string | null;
}

interface Doc {
  readonly revision: string;
  readonly documentHash: string;
  readonly tracks: Track[];
  readonly clips: Clip[];
  readonly markers: Marker[];
}

interface View {
  readonly framesPerPixel: number;
  readonly scrollFrames: string;
  readonly rulerHeight: number;
  readonly lanesTop: number;
  readonly laneHeight: number;
  readonly laneHeights?: Record<string, number>;
  readonly width: number;
}

interface Rect {
  readonly clipId: string;
  readonly trackId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface FadeDrawn {
  readonly clipId: string;
  readonly length: string;
  readonly handles: { readonly fadeIn: Rect; readonly fadeOut: Rect } | null;
}

const PACKAGED = process.env.SIANN_PACKAGED_EXE;

// siann_test_plugin's CLAP: E inserts it, and its directory is the engine's
// --plugin-dir. The walkthrough fails, it does not skip, without it.
export function testPlugin(): string {
  const plugin = process.env.SIANN_TEST_PLUGIN_CLAP;
  if (!plugin) throw new Error('set SIANN_TEST_PLUGIN_CLAP to siann_test_plugin\'s CLAP: criterion E inserts it');
  if (!fs.existsSync(plugin)) throw new Error(`SIANN_TEST_PLUGIN_CLAP points at a missing file: ${plugin}`);
  return plugin;
}

export class Walkthrough {
  app!: ElectronApplication;
  page!: Page;
  read!: ReadClient;
  readonly #options: WalkOptions;
  readonly #userData: string;
  readonly #audio: string;
  readonly #bundle: string;
  #cdp: { page: Page; session: CDPSession } | null = null;
  #agent: Agent | null = null;
  // What the steps learn and the later ones use.
  trackA = '';
  trackB = '';
  trackC = '';
  trackD = '';
  kick = '';
  snare = '';
  hot = '';
  locators: { left: string; right: string } | null = null;
  savedHash = '';
  bus = '';

  constructor(options: WalkOptions) {
    this.#options = options;
    this.#userData = path.join(options.scratch, 'user-data');
    this.#audio = path.join(options.scratch, 'audio');
    this.#bundle = path.join(options.scratch, 'projects', 'Walk.siann');
    fs.mkdirSync(this.#userData, { recursive: true });
    fs.mkdirSync(this.#audio, { recursive: true });
    fs.mkdirSync(path.dirname(this.#bundle), { recursive: true });
  }

  // ------------------------------------------------------------ app

  // The app with no SIANN_SESSION_DIR: the shell opens the bundle opened last,
  // or the scratch bundle with the start view. Packaged (SIANN_PACKAGED_EXE)
  // it starts the engine in its resources directory, as packaged.spec.ts.
  async launch(): Promise<void> {
    const plugin = testPlugin();
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.SIANN_SESSION_DIR;
    delete env.ELECTRON_RUN_AS_NODE;
    env.SIANN_USER_DATA = this.#userData;
    // The start view's folder (m5c-ui-start-projects), standing in for Documents.
    env.SIANN_PROJECTS_DIR = path.dirname(this.#bundle);
    env.SIANN_SHELL_TEST = '1';
    env.SIANN_SHELL_BACKOFF_MS = '50';
    env.SIANN_ENGINE_TEST_ARGS = JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(plugin)]);
    if (PACKAGED) {
      if (!fs.existsSync(PACKAGED)) throw new Error(`SIANN_PACKAGED_EXE points at a missing file: ${PACKAGED}`);
      delete env.SIANN_ENGINE_EXE;
      this.app = await launchElectron({ executablePath: PACKAGED, args: [], env, languages: this.#options.languages });
    } else {
      if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
      env.SIANN_ENGINE_EXE = exeFromEnv('SIANN_ENGINE_EXE');
      this.app = await launchElectron({ args: [MAIN], cwd: APP_DIR, env, languages: this.#options.languages });
    }
    this.page = await this.app.firstWindow();
    this.#cdp = null;
    this.#agent = null;
    await expect(this.page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    // The window runs in the locale the reported language detects (zh-TW, zh-CN or en).
    const lang = this.#options.languages[0] ?? 'en-US';
    await expect(this.page.locator('html')).toHaveAttribute('lang', lang.startsWith('zh') ? lang : 'en');
    // Until engine.capabilities answers, New, Open and Save decline their keys;
    // the File menu lists New once the renderer has the answer.
    await expect.poll(() => this.app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('project.new') !== undefined && Menu.getApplicationMenu()?.getMenuItemById('project.new') !== null)).toBe(true);
    this.read = readOnly(await engineClient(this.page));
  }

  async quit(): Promise<void> {
    this.read?.close();
    await this.app?.close().catch(() => undefined);
  }

  async relaunch(): Promise<void> {
    await this.quit();
    await this.launch();
    await expect(this.page.getByTestId('session-name')).toHaveAttribute('data-name', 'Walk');
  }

  async #state(criterion: Criterion, name: string, notes: string): Promise<void> {
    if (this.#options.onState) await this.#options.onState(this.page, { criterion, name, notes });
  }

  // ------------------------------------------------------------ reading

  async doc(): Promise<Doc> {
    const inspect = await this.read.call('session.inspect');
    const sync = (await this.read.call('session.sync')) as { revision?: string; chunk: { tracks?: Track[]; clips?: Clip[]; markers?: Marker[] }; next: string | null };
    expect(sync.next, 'the document fits one chunk').toBeNull();
    return {
      revision: inspect.revision as string,
      documentHash: inspect.documentHash as string,
      tracks: sync.chunk.tracks ?? [],
      clips: sync.chunk.clips ?? [],
      markers: sync.chunk.markers ?? [],
    };
  }

  async hash(): Promise<string> {
    return (await this.read.call('session.inspect')).documentHash as string;
  }

  async revision(): Promise<number> {
    return Number(/^r(\d+)$/.exec((await this.read.call('session.inspect')).revision as string)![1]);
  }

  async entity(ref: string): Promise<Record<string, unknown> | null> {
    const fetched = (await this.read.call('session.fetch', { refs: [ref] })) as { entities: Array<{ entity?: Record<string, unknown>; missing?: boolean }> };
    return fetched.entities[0]?.entity ?? null;
  }

  async clip(id: string): Promise<Clip> {
    const found = (await this.entity(`clip:${id}`)) as Clip | null;
    if (!found) throw new Error(`no clip ${id}`);
    return found;
  }

  async track(id: string): Promise<Track> {
    const found = (await this.entity(`track:${id}`)) as Track | null;
    if (!found) throw new Error(`no track ${id}`);
    return found;
  }

  async status(): Promise<Record<string, unknown>> {
    return this.read.call('engine.status');
  }

  async clipsOn(trackId: string): Promise<Clip[]> {
    return (await this.doc()).clips.filter((c) => c.trackId === trackId).sort((a, b) => Number(a.position.value) - Number(b.position.value));
  }

  // One user action and exactly one revision; the hash after it. The page must
  // show the engine's head first: an edit carries the revision the page is at,
  // and the engine refuses one behind the head (after a run of redos, say).
  async oneRevision(name: string, act: () => Promise<void>): Promise<string> {
    const before = await this.revision();
    await expect(this.page.getByTestId('revision'), `${name}: the page is at the head`).toHaveText(new RegExp(`^r${before}$`));
    await act();
    await expect.poll(() => this.revision(), { message: `${name}: a revision` }).toBeGreaterThan(before);
    await expect(this.page.getByTestId('revision'), name).toHaveText(new RegExp(`^r${before + 1}$`));
    expect(await this.revision(), `${name}: exactly one revision`).toBe(before + 1);
    await this.painted();
    return this.hash();
  }

  async hook<T>(name: string, ...args: unknown[]): Promise<T> {
    return this.page.evaluate(
      ({ name: called, args: values }) => {
        const hooks = (window as unknown as { __siannTimeline?: Record<string, (...a: unknown[]) => unknown> }).__siannTimeline;
        if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
        return hooks[called]!(...values);
      },
      { name, args },
    ) as Promise<T>;
  }

  view(): Promise<View> {
    return this.hook<View>('view');
  }

  async painted(): Promise<void> {
    await this.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }

  async playhead(): Promise<number> {
    const at = await this.page.evaluate(() => (window as unknown as { __siannTransport?: { playhead(): string | null } }).__siannTransport?.playhead() ?? null);
    return at === null ? -1 : Number(at);
  }

  async meter(ref: string): Promise<{ peak: number; hold: number; clip: boolean } | null> {
    return this.page.evaluate((r) => {
      const hooks = (window as unknown as { __siannMeters?: { read(ref: string): { peak: number; hold: number; clip: boolean } | null } }).__siannMeters;
      if (!hooks) throw new Error('window.__siannMeters is missing (SIANN_SHELL_TEST=1)');
      return hooks.read(r);
    }, ref);
  }

  async ghosts(): Promise<Array<{ kind: string; step: number }>> {
    return this.page.evaluate(() => {
      const hook = (window as unknown as { __siannGhosts?: { list(): Array<{ kind: string; step: number }> } }).__siannGhosts;
      if (!hook) throw new Error('window.__siannGhosts is missing (SIANN_SHELL_TEST=1)');
      return hook.list().map((g) => ({ kind: g.kind, step: g.step }));
    });
  }

  // ------------------------------------------------------------ geometry

  async canvas(): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await this.page.getByTestId('timeline-canvas').boundingBox();
    if (!box) throw new Error('the timeline canvas is not laid out');
    return box;
  }

  // A window point from canvas coordinates.
  async at(x: number, y: number): Promise<{ x: number; y: number }> {
    const box = await this.canvas();
    return { x: box.x + x, y: box.y + y };
  }

  async xOf(frame: number): Promise<number> {
    const v = await this.view();
    return (frame - Number(v.scrollFrames)) / v.framesPerPixel;
  }

  async pxOf(frames: number): Promise<number> {
    return frames / (await this.view()).framesPerPixel;
  }

  // The clip as drawn, once it is drawn with the same box in two reads running.
  async rect(clipId: string): Promise<Rect> {
    let last = '';
    let found: Rect | undefined;
    await expect
      .poll(async () => {
        found = (await this.hook<Rect[]>('clips')).find((c) => c.clipId === clipId);
        const now = found ? JSON.stringify(found) : '';
        const settled = now !== '' && now === last;
        last = now;
        return settled;
      }, { message: `${clipId} drawn` })
      .toBe(true);
    return found!;
  }

  async middle(clipId: string, dx = 0): Promise<{ x: number; y: number }> {
    const r = await this.rect(clipId);
    return this.at(r.x + r.width / 2 + dx, r.y + r.height / 2);
  }

  // The vertical middle of a track's lane, canvas y.
  async laneY(trackId: string | 'below'): Promise<number> {
    const v = await this.view();
    const order = await this.hook<string[]>('lanes');
    let top = v.lanesTop;
    for (const id of order) {
      if (id === trackId) break;
      top += v.laneHeights?.[id] ?? v.laneHeight;
    }
    const height = trackId === 'below' ? v.laneHeight : (v.laneHeights?.[trackId] ?? v.laneHeight);
    return top + height / 2;
  }

  async drag(from: { x: number; y: number }, dx: number, dy: number, modifiers: readonly string[] = []): Promise<void> {
    for (const key of modifiers) await this.page.keyboard.down(key);
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    await this.page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
    await this.page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
    await this.page.mouse.up();
    for (const key of [...modifiers].reverse()) await this.page.keyboard.up(key);
  }

  // An empty spot of the event display (right of every clip, in the last
  // lane's band or below it): focuses the project zone and selects nothing.
  async focusProject(): Promise<void> {
    const box = await this.canvas();
    await this.page.mouse.click(box.x + box.width - 12, box.y + box.height - 8);
    await expect(this.page.getByTestId('zone-project')).toHaveAttribute('data-focused', 'true');
  }

  // A click in the ruler's lower half locates the cursor there.
  async locateBy(frame: number): Promise<void> {
    const v = await this.view();
    const x = await this.xOf(frame);
    const box = await this.canvas();
    await this.page.mouse.click(box.x + x, box.y + v.rulerHeight * 0.75);
    await expect.poll(async () => Math.abs(((await this.hook<number | null>('cursorX')) ?? -1000) - x)).toBeLessThanOrEqual(2);
  }

  async selectClip(clipId: string): Promise<void> {
    const point = await this.middle(clipId);
    await this.page.mouse.click(point.x, point.y);
    await expect.poll(() => this.hook<string[]>('selectedClips')).toEqual([clipId]);
  }

  async selectTrack(trackId: string): Promise<void> {
    const header = this.page.getByTestId(`track-header-${trackId}`);
    await header.locator('.name').click();
    await expect(header).toHaveAttribute('aria-selected', 'true');
  }

  // Files dropped from the OS at a window point: the window's own drag events
  // through CDP (one session per window, kept open: detached at once, the
  // drop's file data can be gone before the renderer reads it).
  async dropFiles(files: readonly string[], at: { x: number; y: number }): Promise<void> {
    if (this.#cdp?.page !== this.page) this.#cdp = { page: this.page, session: await this.page.context().newCDPSession(this.page) };
    const data = { items: [], files: [...files], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await this.#cdp.session.send('Input.dispatchDragEvent', { type, x: Math.round(at.x), y: Math.round(at.y), data });
    }
  }

  // An application menu item, clicked in the main process (10.11, 27).
  async clickMenu(id: string): Promise<void> {
    await expect.poll(() => this.app.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()?.getMenuItemById(itemId)?.enabled ?? null, id)).toBe(true);
    await this.app.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()!.getMenuItemById(itemId)!.click(), id);
  }

  // The shell's open dialog answers these paths from now on (10.11, 27).
  async dialogsAnswer(answers: { open: readonly string[] }): Promise<void> {
    await this.app.evaluate(({ dialog }, { open }) => {
      const d = dialog as unknown as Record<string, unknown>;
      d.showOpenDialog = async () => ({ canceled: false, filePaths: open });
    }, answers);
  }

  async capCentre(control: Locator): Promise<{ x: number; y: number }> {
    await control.scrollIntoViewIfNeeded();
    // The cap at rest: the same box in two reads a frame apart (a zone just
    // opened by F3 is still being laid out).
    const cap = control.locator('[data-part-of="cap"], .cap').first();
    let last = '';
    const seen: { box: { x: number; y: number; width: number; height: number } | null } = { box: null };
    await expect
      .poll(async () => {
        await this.painted();
        seen.box = await cap.boundingBox();
        const now = seen.box ? JSON.stringify(seen.box) : '';
        const settled = now !== '' && now === last;
        last = now;
        return settled;
      }, { message: 'the fader cap at rest' })
      .toBe(true);
    const at = seen.box!;
    return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  }

  async gestureIdle(): Promise<void> {
    await this.page.waitForFunction(() => (window as unknown as { __siannGestures?: { active: boolean } }).__siannGestures?.active === false);
  }

  async heard(): Promise<string> {
    return (await this.read.call('session.inspect')).heard as string;
  }

  // ------------------------------------------------------------ B

  // New Project, Studio Setup, a drop of two files, a third from the Media
  // tab, a track from T, Save, quit, relaunch: the same document hash.
  async b(): Promise<void> {
    const { page } = this;
    // The read client sends nothing that is not a read.
    await expect(this.read.call('command.execute', { commands: [] })).rejects.toThrow(/only reads/);
    await expect(page.getByTestId('start-view')).toBeVisible();

    // New Project: the start view's form, its name and Enter (m5c-ui-start-projects).
    await expect(page.getByTestId('start-name')).toBeFocused();
    // The field has the focus with the default name: select it all and type over it, as a user does.
    await page.keyboard.press(`${MOD}+KeyA`);
    await page.keyboard.type('Walk');
    await expect(page.getByTestId('start-where')).toHaveText(this.#bundle);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'Walk');
    await expect(page.getByTestId('start-view')).toHaveCount(0);
    expect(fs.existsSync(path.join(this.#bundle, 'session.json'))).toBe(true);
    // The engine serves the new session: the read client connects to it.
    this.read.close();
    this.read = readOnly(await engineClient(page));

    // Studio Setup from a click on Record, disabled while no input is open.
    await this.openStudioSetupFromRecord();

    // 240 BPM (Shift+T): a bar is one second.
    await this.focusProject();
    await this.oneRevision('tempo', async () => {
      await page.keyboard.press('Shift+KeyT');
      const field = page.getByTestId('tempo-field');
      await this.typeInFocused(field, TEMPO);
      await page.keyboard.press('Enter');
      await expect(field).toHaveCount(0);
    });
    await expect(page.getByTestId('transport-tempo')).toHaveText(/^240\.00$/);

    // Two files dropped below the (no) tracks: two tracks, two clips.
    const kick = path.join(this.#audio, 'kick.wav');
    const snare = path.join(this.#audio, 'snare.wav');
    const hot = path.join(this.#audio, 'hot.wav');
    writeWav(kick, 110, 2);
    writeWav(snare, 220, 2);
    writeWav(hot, 440, 2, RATE, FULL_SCALE);
    const box = await this.canvas();
    // At bar 2, clear of the track list's divider over the display's left edge.
    await this.dropFiles([kick, snare], { x: box.x + (await this.xOf(BAR)) + 4, y: box.y + (await this.laneY('below')) });
    await expect.poll(async () => (await this.doc()).clips.length, { timeout: 30_000 }).toBe(2);
    await expect(page.getByTestId('clip-count')).toHaveText('2');
    let doc = await this.doc();
    expect(doc.tracks).toHaveLength(2);
    const order = await this.hook<string[]>('lanes');
    expect(order).toHaveLength(2);
    [this.trackA, this.trackB] = order as [string, string];
    this.kick = doc.clips.find((c) => c.trackId === this.trackA)!.id;
    this.snare = doc.clips.find((c) => c.trackId === this.trackB)!.id;
    expect(this.kick && this.snare).toBeTruthy();

    // The third from the Media tab: Import (the open dialog answered), then its row dragged to a lane with the mouse.
    await this.dialogsAnswer({ open: [hot] });
    await page.keyboard.press(`${MOD}+KeyP`);
    await expect(page.getByTestId('media-tab')).toBeVisible();
    await page.getByTestId('media-import').click();
    // The import options (m5c-ui-media-meter): the media list only, Enter imports.
    await expect(page.getByTestId('import-mode-list')).toBeChecked();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    await expect(page.locator('[data-testid^="media-row-"]')).toHaveCount(3, { timeout: 30_000 });
    const used = new Set((await this.doc()).clips.map((c) => c.mediaId));
    const rows = await page.locator('[data-testid^="media-row-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.slice('media-row-'.length)));
    const hotMedia = rows.find((id) => !used.has(id))!;
    expect(hotMedia).toBeTruthy();
    // Bar 5 in view for the mouse: G zooms out until it is.
    await this.focusProject();
    while ((await this.xOf(5 * BAR)) > (await this.view()).width - 8) {
      const before = (await this.view()).framesPerPixel;
      await page.keyboard.press('KeyG');
      await expect.poll(async () => (await this.view()).framesPerPixel, { message: 'G zooms out' }).toBeGreaterThan(before);
    }
    const canvas = await this.canvas();
    await this.oneRevision('media row to a lane', async () => {
      await pointerDragMediaRow(page, hotMedia, { x: canvas.x + (await this.xOf(4 * BAR)) + 4, y: canvas.y + (await this.laneY(this.trackA)) });
    });
    doc = await this.doc();
    expect(doc.clips).toHaveLength(3);
    const placed = doc.clips.find((c) => c.mediaId === hotMedia)!;
    expect(placed.trackId).toBe(this.trackA);
    this.hot = placed.id;

    // T opens the add panel and Enter adds a track on the first free input (m5c-ui-add-track).
    await this.focusProject();
    await this.oneRevision('T, Enter', () => this.addTrack('m0'));
    doc = await this.doc();
    expect(doc.tracks).toHaveLength(3);
    this.trackC = (await this.hook<string[]>('lanes')).find((id) => id !== this.trackA && id !== this.trackB)!;
    expect(this.trackC).toBeTruthy();

    // Save, then quit and relaunch: the shell reopens the bundle, with the same document.
    await this.save();
    this.savedHash = await this.hash();
    await this.#state('B', 'walkthrough B new project with imported clips', 'Criterion B: a new project (Ctrl+N), Studio Setup opened from a click on the disabled Record (the fake input chosen), two files dropped from the OS on the event display (two tracks, two clips titled with their names), a third imported in the Media tab (Ctrl+P, Import) and dragged to the first track at bar 5, a track added with T, saved with Ctrl+S, and the app relaunched on the same bundle: the document hash is unchanged.');
    await this.relaunch();
    await expect.poll(async () => (await this.hook<Rect[]>('clips')).length).toBe(3);
    expect(await this.hash()).toBe(this.savedHash);
  }

  // T, then Enter on the name, once the panel offers `input`, the first free one.
  async addTrack(input: string): Promise<void> {
    const { page } = this;
    await page.keyboard.press('KeyT');
    await expect(page.getByTestId('add-track-name')).toBeFocused();
    await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', input);
    await page.keyboard.press('Enter');
  }

  // A click on Record while no input is open opens its card, whose action opens Studio Setup
  // (m5c-ui-record-path); the input fake (the output already runs), Done.
  async openStudioSetupFromRecord(): Promise<void> {
    const { page } = this;
    const record = page.getByTestId('transport-record');
    await expect(record).toHaveAttribute('aria-disabled', 'true');
    // aria-disabled: Playwright's actionability check refuses it, a person's click does not.
    await record.click({ force: true });
    await expect(page.getByTestId('record-card')).toBeVisible();
    await page.getByTestId('record-card-action').click();
    const setup = page.getByTestId('studio-setup');
    await expect(setup).toBeVisible();
    await expect(page.getByTestId('setup-output')).toHaveValue('fake');
    await page.getByTestId('setup-input').selectOption('fake');
    await expect.poll(async () => ((await this.status()).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
    await expect(page.getByTestId('setup-input')).toHaveValue('fake');
    await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
    await page.getByTestId('setup-close').click();
    await expect(setup).toBeHidden();
  }

  // Mod+S, answered by session.save.
  async save(): Promise<void> {
    const saves = () => this.page.evaluate(() => window.__siannClient!.answered().filter((r) => r.method === 'session.save' && r.code === null).length);
    const before = await saves();
    await this.page.keyboard.press(`${MOD}+KeyS`);
    await expect.poll(saves).toBe(before + 1);
  }

  // Text typed into the field that has the keyboard focus: its text selected
  // with Mod+A and replaced by the typed keys.
  async typeInFocused(field: Locator, text: string): Promise<void> {
    await expect(field).toBeFocused();
    await this.page.keyboard.press(`${MOD}+KeyA`);
    await this.page.keyboard.type(text);
  }

  // The input open, after a relaunch too.
  async ensureInput(): Promise<void> {
    const input = ((await this.status()).device as { input: unknown } | null)?.input ?? null;
    if (input === null) await this.openStudioSetupFromRecord();
  }

  // ------------------------------------------------------------ C

  async c(): Promise<void> {
    const { page } = this;
    // The ruler counts bars (and beats zoomed in), the display reads bars.beats first.
    await expect.poll(async () => (await this.hook<string[]>('rulerLabels')).length).toBeGreaterThan(1);
    const labels = await this.hook<string[]>('rulerLabels');
    expect(labels[0]).toBe('1');
    expect(labels.every((l) => /^\d+(\.\d+)*$/.test(l))).toBe(true);
    await expect(page.getByTestId('position-primary')).toHaveText(/^\d+\.\d+\.\d+/);

    // J toggles snap, both ways; the edits below run with it on.
    const snap = page.getByTestId('snap-toggle');
    await this.focusProject();
    const on = (await snap.getAttribute('aria-pressed')) === 'true';
    await page.keyboard.press('KeyJ');
    await expect(snap).toHaveAttribute('aria-pressed', String(!on));
    await page.keyboard.press('KeyJ');
    await expect(snap).toHaveAttribute('aria-pressed', String(on));
    if (!on) await page.keyboard.press('KeyJ');
    await expect(snap).toHaveAttribute('aria-pressed', 'true');
    expect((await this.hook<{ on: boolean }>('snap')).on).toBe(true);

    // H and G zoom, Ctrl+wheel zooms at the pointer, Shift+wheel scrolls.
    for (const [key, closer] of [['KeyH', true], ['KeyG', false]] as const) {
      const before = (await this.view()).framesPerPixel;
      await page.keyboard.press(key);
      await expect.poll(async () => (await this.view()).framesPerPixel < before).toBe(closer);
      await expect.poll(async () => (await this.view()).framesPerPixel).not.toBe(before);
    }
    const box = await this.canvas();
    await page.mouse.move(box.x + 200, box.y + (await this.laneY(this.trackA)));
    let before = await this.view();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await this.view()).framesPerPixel).toBeLessThan(before.framesPerPixel);
    before = await this.view();
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 120);
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await this.view()).scrollFrames).not.toBe(before.scrollFrames);
    // Shift+F: the whole project in the width, the view every gesture below reads.
    await this.fitView();

    // The edits, one revision each.
    const hashes = [await this.hash()];
    const snareAt = Number((await this.clip(this.snare)).position.value);
    hashes.push(await this.oneRevision('move', async () => this.drag(await this.middle(this.snare), await this.pxOf(BAR), 0)));
    const moved = Number((await this.clip(this.snare)).position.value);
    expect(moved).toBeGreaterThan(snareAt);
    expect(moved % BEAT, 'moved onto the grid').toBe(0);

    const copiesBefore = (await this.clipsOn(this.trackB)).length;
    hashes.push(await this.oneRevision('Alt-drag copy', async () => this.drag(await this.middle(this.snare), await this.pxOf(2.5 * BAR), 0, ['Alt'])));
    const onB = await this.clipsOn(this.trackB);
    expect(onB).toHaveLength(copiesBefore + 1);
    const copy = onB.find((c) => c.id !== this.snare)!;
    expect(Number((await this.clip(this.snare)).position.value)).toBe(moved);
    expect(Number(copy.position.value)).toBeGreaterThan(moved);

    // Select the copy, locate into it, Alt+X: two pieces.
    await this.selectClip(copy.id);
    const copyStart = Number(copy.position.value);
    await this.locateBy(copyStart + Number(copy.length) / 2);
    await expect.poll(() => this.hook<string[]>('selectedClips')).toEqual([copy.id]);
    hashes.push(await this.oneRevision('Alt+X', () => page.keyboard.press('Alt+KeyX')));
    expect(await this.clipsOn(this.trackB)).toHaveLength(copiesBefore + 2);

    // Tool 4 (Glue): a click on the first piece joins it with the next.
    await this.focusProject();
    await page.keyboard.press('Digit4');
    await expect(page.getByTestId('tool-glue')).toHaveAttribute('aria-pressed', 'true');
    hashes.push(await this.oneRevision('glue', async () => {
      const point = await this.middle(copy.id, -4);
      await page.mouse.click(point.x, point.y);
    }));
    expect(await this.clipsOn(this.trackB)).toHaveLength(copiesBefore + 1);
    await page.keyboard.press('Digit1');
    await expect(page.getByTestId('tool-glue')).toHaveAttribute('aria-pressed', 'false');

    // The kick: a lower corner trims it, the upper corners fade it in and out,
    // the volume control sets its gain, Ctrl+D duplicates it.
    await this.selectClip(this.kick);
    const kickLength = Number((await this.clip(this.kick)).length);
    let r = await this.rect(this.kick);
    hashes.push(await this.oneRevision('lower-right corner', async () => this.drag(await this.at(r.x + r.width - 2, r.y + r.height - 6), -(await this.pxOf(BAR / 2)), 0)));
    expect(Number((await this.clip(this.kick)).length)).toBeLessThan(kickLength);
    await this.painted();
    hashes.push(await this.oneRevision('fade in', async () => this.drag(await this.fadeHandle(this.kick, 'fadeIn'), await this.pxOf(BEAT), 0, [MOD])));
    expect(Number((await this.clip(this.kick)).fadeIn?.length ?? 0)).toBeGreaterThan(0);
    hashes.push(await this.oneRevision('fade out', async () => this.drag(await this.fadeHandle(this.kick, 'fadeOut'), -(await this.pxOf(BEAT)), 0, [MOD])));
    expect(Number((await this.clip(this.kick)).fadeOut?.length ?? 0)).toBeGreaterThan(0);
    r = await this.rect(this.kick);
    hashes.push(await this.oneRevision('clip volume', async () => this.drag(await this.at(r.x + 20, r.y + r.height - 10), 0, -20)));
    expect((await this.clip(this.kick)).gainMilliDb ?? 0).toBeGreaterThan(0);
    const onA = (await this.clipsOn(this.trackA)).length;
    await expect.poll(() => this.hook<string[]>('selectedClips')).toEqual([this.kick]);
    hashes.push(await this.oneRevision('Ctrl+D', () => page.keyboard.press(`${MOD}+KeyD`)));
    expect(await this.clipsOn(this.trackA)).toHaveLength(onA + 1);

    // Undo back to the hash before the edits, one step at a time, and redo forward again.
    for (let i = hashes.length - 2; i >= 0; i -= 1) {
      await page.keyboard.press(`${MOD}+KeyZ`);
      await expect.poll(() => this.hash(), { message: `undo to edit ${i}` }).toBe(hashes[i]);
    }
    for (let i = 1; i < hashes.length; i += 1) {
      await page.keyboard.press(`${MOD}+Shift+KeyZ`);
      await expect.poll(() => this.hash(), { message: `redo to edit ${i}` }).toBe(hashes[i]);
    }
    await this.painted();

    // Markers: Insert puts a position marker at the cursor; a Ctrl-drag on the
    // marker row's empty space draws a cycle marker.
    await this.focusProject();
    await this.locateBy(BAR / 2);
    const markersBefore = (await this.doc()).markers.length;
    await this.oneRevision('Insert', () => page.keyboard.press('Insert'));
    const row = (await this.hook<Array<{ id: string; y: number; h: number }>>('parts')).find((p) => p.id === 'marker-track')!;
    expect(row).toBeTruthy();
    const rowY = row.y + row.h / 2;
    await this.oneRevision('Ctrl-drag on the marker row', async () => this.drag(await this.at(await this.xOf(2 * BAR + BEAT), rowY), await this.pxOf(BAR), 0, [MOD]));
    const markers = (await this.doc()).markers;
    expect(markers).toHaveLength(markersBefore + 2);
    expect(markers.filter((m) => m.length !== undefined && m.length !== null && Number(m.length) > 0)).toHaveLength(1);

    // Locators: a drag in the ruler's upper half from bar 2 to bar 4.
    const upper = (await this.view()).rulerHeight / 4;
    await this.oneRevision('locators', async () => this.drag(await this.at(await this.xOf(BAR), upper), (await this.xOf(3 * BAR)) - (await this.xOf(BAR)), 0));
    const locators = (await this.entity('locators:locators')) as { left: string; right: string } | null;
    expect(locators).not.toBeNull();
    expect(Number(locators!.left)).toBe(BAR);
    expect(Number(locators!.right)).toBe(3 * BAR);
    this.locators = { left: locators!.left, right: locators!.right };

    await this.#state('C', 'walkthrough C edited arrangement', 'Criterion C: the snare moved a bar on the grid, an Alt-drag copy split with Alt+X at the cursor and glued again with the Glue tool, the kick trimmed from its lower-right corner, faded in and out from its upper corners, its volume raised and duplicated with Ctrl+D; every edit undone with Ctrl+Z back to the hash before them and redone with Ctrl+Shift+Z; a position marker from Insert, a cycle marker drawn with a Ctrl-drag on the marker row, and the locators from bar 2 to bar 4 drawn in the ruler\'s upper half.');

    // Saved and reopened: the locators, the markers and the hash.
    const saved = await this.doc();
    await this.save();
    await this.relaunch();
    const reopened = await this.doc();
    expect(reopened.documentHash).toBe(saved.documentHash);
    expect(reopened.markers.map((m) => [m.id, m.position, m.length ?? null])).toEqual(saved.markers.map((m) => [m.id, m.position, m.length ?? null]));
    expect(await this.entity('locators:locators')).toMatchObject(this.locators);
    await expect.poll(async () => (await this.hook<{ left: string; right: string } | null>('locatorBand'))?.left ?? null).toBe(this.locators.left);
  }

  // The grab point of a selected clip's fade handle (fades.spec.ts): its tip
  // column, a pixel below the triangle's top edge.
  async fadeHandle(clipId: string, side: 'fadeIn' | 'fadeOut'): Promise<{ x: number; y: number }> {
    // The handles of the clip as the engine has it (a handle read before the
    // frame that draws the last edit is the old one).
    const stored = await this.clip(clipId);
    await expect
      .poll(async () => {
        const drawn = (await this.hook<FadeDrawn[]>('fades')).find((f) => f.clipId === clipId);
        return drawn?.handles != null && drawn.length === stored.length;
      })
      .toBe(true);
    const drawn = (await this.hook<FadeDrawn[]>('fades')).find((f) => f.clipId === clipId)!;
    const box = drawn.handles![side];
    return this.at(box.x + box.width / 2 - (side === 'fadeOut' ? 1 : 0), box.y + 1);
  }

  // ------------------------------------------------------------ D

  async d(): Promise<void> {
    const { page } = this;
    await this.ensureInput();
    const play = page.getByTestId('transport-play');
    const display = page.getByTestId('position-primary');
    const playing = (on: boolean) => expect(play).toHaveAttribute('aria-pressed', String(on));
    await this.focusProject();
    await page.keyboard.press('NumpadDecimal');

    // Space starts and stops; the playhead and the display move while it plays.
    const shown = await display.textContent();
    await page.keyboard.press('Space');
    await playing(true);
    await expect.poll(() => this.playhead()).toBeGreaterThan(BEAT);
    await expect(display).not.toHaveText(shown ?? '');
    await page.keyboard.press('Space');
    await playing(false);
    // Num Enter starts, Num 0 stops; Shift+Enter and Shift+0 on a laptop.
    for (const [start, stop] of [['NumpadEnter', 'Numpad0'], ['Shift+Enter', 'Shift+Digit0']] as const) {
      const from = await this.playhead();
      await page.keyboard.press(start);
      await playing(true);
      await expect.poll(() => this.playhead()).toBeGreaterThan(from);
      await page.keyboard.press(stop);
      await playing(false);
    }
    // The third track will record the loopback of the clips playing: its
    // input (the first one, from the add panel), armed with R. Its input meter is what the loopback carries,
    // which is how the click and the count-in are heard below.
    await this.selectTrack(this.trackC);
    // The Inspector's Routing is shut by default (m5c-ui-channel-inspector): opened once, it stays open.
    await openSection(page, 'routing');
    await expect(page.getByTestId('inspector-input')).toHaveAttribute('data-value', 'm0');
    expect((await this.track(this.trackC)).input).toEqual({ port: 0, channels: 1 });
    await this.focusProject();
    await this.selectTrack(this.trackC);
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('KeyR');
    await expect(page.getByTestId(`track-record-${this.trackC}`)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await this.status()).armed).toEqual([this.trackC]);

    // Cycle on / : the engine's cycle flag, and played from the left locator
    // the playhead wraps from the right locator back to the left one. Num / turns it off.
    const cycle = page.getByTestId('transport-cycle');
    await page.keyboard.press('Slash');
    await expect(cycle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await this.status()).cycle).toBe(true);
    await this.cycleWraps();
    await page.keyboard.press('NumpadDivide');
    await expect(cycle).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await this.status()).cycle).toBe(false);

    // The metronome on C: the engine's click, heard on the loopback past the
    // last clip, where nothing else sounds. C again turns it off.
    const metronome = page.getByTestId('transport-metronome');
    await page.keyboard.press('KeyC');
    await expect(metronome).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => ((await this.status()).click as { enabled: boolean }).enabled).toBe(true);
    await this.clickHeard();
    await page.keyboard.press('KeyC');
    await expect(metronome).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => ((await this.status()).click as { enabled: boolean }).enabled).toBe(false);

    // Count-in of two bars in the record options panel (Record's right-click).
    await page.getByTestId('transport-record').click({ button: 'right', force: true });
    const panel = page.getByTestId('record-options');
    await expect(panel).toBeVisible();
    await panel.getByTestId('record-option-count-in').click();
    await expect(panel.getByTestId('record-option-count-in')).toBeChecked();
    const bars = panel.getByTestId('record-option-count-in-bars');
    await bars.click();
    await this.typeInFocused(bars, '2');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await this.status()).countIn).toEqual({ enabled: true, bars: 2 });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();

    // Record with Num * from the project start: the count-in's clicks are
    // heard while the playhead holds at the start and no take has begun.
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('NumpadDecimal');
    const before = (await this.clipsOn(this.trackC)).length;
    await this.inputQuiet(this.trackC);
    await this.armCountIn(this.trackC, 0);
    await page.keyboard.press('NumpadMultiply');
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
    await this.countInHeard();
    await this.#state('D', 'walkthrough D count-in running', 'Criterion D: Record pressed with Num * after the transport keys (Space, Num Enter and Num 0, Shift+Enter and Shift+0), cycle on / (the playhead wrapped from the right locator to the left) and off on Num /, the metronome on C (its click heard on the loopback) and off again; the two-bar count-in set in the record options panel is running, its clicks heard while the playhead holds at the start, the third track armed with R on Mono In 1.');
    await expect.poll(async () => (await this.hook<unknown[]>('recordingClips')).length, { timeout: 15_000 }).toBe(1);
    await expect.poll(() => this.playhead(), { timeout: 15_000 }).toBeGreaterThan(BAR + BEAT);
    await page.keyboard.press('Numpad0');
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await this.clipsOn(this.trackC)).length).toBe(before + 1);
    const take = (await this.clipsOn(this.trackC)).at(-1)!;
    expect(Number(take.position.value)).toBe(0);
    // One revision: Ctrl+Z removes it.
    await page.keyboard.press(`${MOD}+KeyZ`);
    await expect.poll(async () => (await this.clipsOn(this.trackC)).length).toBe(before);
    // Disarmed again with R.
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('KeyR');
    await expect.poll(async () => (await this.status()).armed).toEqual([]);
  }

  // Shift+F: the whole project in the event display's width.
  async fitView(): Promise<void> {
    await this.focusProjectKeepingSelection();
    await this.page.keyboard.press('Shift+KeyF');
    await expect.poll(async () => (await this.view()).scrollFrames).toBe('0');
    // At rest: the same zoom in two reads a frame apart.
    let last = -1;
    await expect
      .poll(async () => {
        await this.painted();
        const fpp = (await this.view()).framesPerPixel;
        const settled = fpp === last;
        last = fpp;
        return settled;
      })
      .toBe(true);
  }

  // The project zone focused without changing the track selection: F6 cycles
  // the zones (UI redesign 2.1, 3.6) until the project zone's frame has the
  // focus; a click would select or locate.
  async focusProjectKeepingSelection(): Promise<void> {
    const zone = this.page.getByTestId('zone-project');
    // Five zones at most: the channel, left, project, right and lower zones.
    for (let i = 0; i < 6 && !(await zone.evaluate((el) => el === document.activeElement)); i += 1) {
      await this.page.keyboard.press('F6');
    }
    await expect(zone).toBeFocused();
    await expect(zone).toHaveAttribute('data-focused', 'true');
  }

  // The hold line of an armed track's input meter (what the loopback
  // carries), in dB, from the read hooks; the floor while the legend does not
  // have it. A walkthrough step that reads it first sees the meter in the legend.
  async inputHold(trackId: string): Promise<number> {
    return (await this.meter(`input:${trackId}`))?.hold ?? FLOOR_DB;
  }

  // The armed track's input meter is in the legend and has fallen back to silence.
  async inputQuiet(trackId: string): Promise<void> {
    await expect.poll(async () => (await this.meter(`input:${trackId}`)) !== null, { message: `input:${trackId} metered` }).toBe(true);
    await expect.poll(() => this.inputHold(trackId), { message: `input:${trackId} quiet`, timeout: 15_000 }).toBeLessThan(QUIET_DB);
  }

  // Cycle on: played from the left locator, the playhead reaches the second
  // half of the cycle and comes back into the first half, never past the
  // right locator (a quarter beat of tolerance for the frame read). Stopped with Space.
  async cycleWraps(): Promise<void> {
    const { page } = this;
    const left = Number(this.locators!.left);
    const right = Number(this.locators!.right);
    const middle = (left + right) / 2;
    await this.fitView();
    await page.keyboard.press('Numpad1');
    await expect.poll(async () => Math.abs(((await this.hook<number | null>('cursorX')) ?? -1000) - (await this.xOf(left)))).toBeLessThanOrEqual(2);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
    let late = false;
    let wrapped = false;
    let furthest = 0;
    await expect
      .poll(
        async () => {
          const at = await this.playhead();
          furthest = Math.max(furthest, at);
          if (at >= middle + BEAT) late = true;
          else if (late && at >= left && at < middle) wrapped = true;
          return wrapped;
        },
        { message: 'the playhead wraps from the right locator to the left', intervals: [50], timeout: 20_000 },
      )
      .toBe(true);
    expect(furthest, 'never past the right locator').toBeLessThan(right + BEAT / 4);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  }

  // The metronome on: located two bars past the last clip's end (Shift+P,
  // the bar typed) and played, the click comes back on the armed third
  // track's input meter, where nothing else sounds. Stopped with Space.
  async clickHeard(): Promise<void> {
    const { page } = this;
    const end = Math.max(...(await this.doc()).clips.map((c) => Number(c.position.value) + Number(c.length)));
    const bar = Math.ceil(end / BAR) + 2;
    await this.inputQuiet(this.trackC);
    await page.keyboard.press('Shift+KeyP');
    const field = page.getByTestId('position-field');
    await this.typeInFocused(field, `${bar}.1.000`);
    await page.keyboard.press('Enter');
    await expect(field).toBeHidden();
    await expect(page.getByTestId('position-primary')).toHaveText(new RegExp(`^${bar}\\.1\\.`));
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await this.playhead()) > end && (await this.inputHold(this.trackC)) > HEARD_DB, { message: 'the click on the loopback past the last clip', timeout: 15_000 })
      .toBe(true);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  }

  // A count-in after Record from `from`: its clicks come back on the armed
  // track's input meter (quiet before Record) while the playhead holds at the
  // record position, before the take begins (it begins as the playhead leaves
  // the record position). Armed before Record, the page's latch reads every
  // realtime frame as it arrives (window.__siannTransport.latch), so the
  // count-in (two seconds at 240 BPM) is not missed on a slow runner, as a
  // poll of the meter canvas, which takes the newest frame per animation
  // frame, could; countInHeard waits for it to have heard the clicks. Each
  // click lasts 10 ms: a frame carries it because the engine's input meter
  // holds the loudest peak since the previous frame (CaptureBank::takeMeter),
  // however slowly a loaded engine ticks, and the latch reads a frame that
  // came before its epoch's legend once that legend has come.
  async armCountIn(trackId: string, from: number): Promise<void> {
    const level = 10 ** (HEARD_DB / 20);
    await this.page.evaluate(
      ({ ref, at, min }) => {
        const transport = (window as unknown as { __siannTransport?: { latch(ref: string, at: string, level: number): void } }).__siannTransport;
        if (!transport) throw new Error('window.__siannTransport is missing (SIANN_SHELL_TEST=1)');
        transport.latch(ref, at, min);
      },
      { ref: `input:${trackId}`, at: String(from), min: level },
    );
  }

  // The latch only turns on, so a poll of it cannot miss the count-in. The
  // whole reading is polled, so a miss names what the latch saw: no frames,
  // none at the position, frames waiting for their epoch's legend, frames
  // without the meter, or the loudest peak at the position.
  async countInHeard(): Promise<void> {
    const read = () => this.page.evaluate(() => (window as unknown as { __siannTransport?: { latched(): HeardLatchReading | null } }).__siannTransport?.latched() ?? null);
    expect(await read(), 'the count-in latch is armed').not.toBeNull();
    await expect
      .poll(read, { message: 'the count-in heard on the loopback while the playhead held at the record position', timeout: 15_000 })
      .toMatchObject({ heard: true });
  }

  // ------------------------------------------------------------ E

  async e(): Promise<void> {
    const { page } = this;
    // F3 toggles the MixConsole in the lower zone: shown from the start, it closes and opens again.
    await this.focusProject();
    await expect(page.getByTestId('mixer')).toBeVisible();
    await page.keyboard.press('F3');
    await expect(page.getByTestId('mixer')).toBeHidden();
    await page.keyboard.press('F3');
    await expect(page.getByTestId('mixer')).toBeVisible();
    const fader = page.getByTestId(`fader-${this.trackA}`);
    await expect(fader).toBeVisible();

    // The first track's fader dragged to the top: +6.0 dB.
    await this.oneRevision('fader to the top', async () => {
      const cap = await this.capCentre(fader);
      await page.mouse.move(cap.x, cap.y);
      await page.mouse.down();
      await page.mouse.move(cap.x, cap.y - 20, { steps: 4 });
      // Held: the cap follows the pointer before it goes on to the top.
      await expect.poll(async () => Number(await fader.getAttribute('aria-valuenow')), { message: 'the fader follows the drag' }).toBeGreaterThan(0);
      await page.mouse.move(cap.x, cap.y - 200, { steps: 6 });
      await page.mouse.move(cap.x, cap.y - 400, { steps: 6 });
      await expect(fader).toHaveAttribute('aria-valuenow', '6000');
      await page.mouse.up();
    });
    await this.gestureIdle();
    await expect(fader).toHaveAttribute('aria-valuenow', '6000');
    await expect(page.getByTestId(`fader-value-${this.trackA}`)).toHaveText(/^\+6\.0\b/);
    expect((await this.track(this.trackA)).gainMilliDb).toBe(6000);

    // The pan knob dragged right.
    await this.oneRevision('pan', async () => {
      const knob = page.getByTestId(`pan-${this.trackA}`);
      await knob.scrollIntoViewIfNeeded();
      const b = (await knob.boundingBox())!;
      await this.drag({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, 30, -30);
    });
    await this.gestureIdle();
    expect((await this.track(this.trackA)).pan ?? 0).toBeGreaterThan(0);

    // M and S on the strips, on and off again (F still hears every track).
    for (const [id, field] of [[`mute-${this.trackB}`, 'mute'], [`solo-${this.trackA}`, 'solo']] as const) {
      const button = page.getByTestId(id);
      const trackId = id.endsWith(this.trackA) ? this.trackA : this.trackB;
      await this.oneRevision(`${field} on`, () => button.click());
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      expect((await this.track(trackId))[field]).toBe(true);
      await this.oneRevision(`${field} off`, () => button.click());
      await expect(button).toHaveAttribute('aria-pressed', 'false');
    }

    // The full-scale file at +6 dB: the meter clips; after stop the peak hold
    // stays above the level and the clip stays latched until its value is clicked.
    const hotAt = Number((await this.clip(this.hot)).position.value);
    await this.fitView();
    await this.locateBy(hotAt);
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await this.meter(`track:${this.trackA}`))?.clip ?? false, { timeout: 15_000 }).toBe(true);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await this.meter(`track:${this.trackA}`))?.peak ?? 1).toBeLessThan(0.01);
    const held = (await this.meter(`track:${this.trackA}`))!;
    expect(held.hold).toBeGreaterThan(held.peak);
    expect(held.clip).toBe(true);
    const peakValue = page.getByTestId(`peak-value-${this.trackA}`);
    await expect(peakValue).toHaveClass(/\bclip\b/);
    await peakValue.click();
    await expect.poll(async () => (await this.meter(`track:${this.trackA}`))!.clip).toBe(false);
    await expect(peakValue).not.toHaveClass(/\bclip\b/);

    // An insert: an empty slot, the picker at the slot, the test plugin found
    // by a search and chosen with Enter (allowed after the question when it
    // is not yet; m5c-ui-inserts).
    const plugin = path.basename(testPlugin());
    const strip = page.getByTestId(`mixer-strip-${this.trackA}`);
    await expect(page.getByTestId('rack-inserts')).toHaveAttribute('aria-pressed', 'true');
    await strip.locator('.ins[data-rack="inserts"] .slot.empty').first().click();
    const picker = page.getByTestId('plugin-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('picker-search')).toBeFocused();
    await page.keyboard.type(path.basename(plugin, '.clap'));
    const row = picker.locator(`[data-testid="picker-install"][data-file="${plugin}"]`);
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('aria-selected', 'true');
    const asks = (await row.getAttribute('data-approved')) === 'false';
    await this.oneRevision('insert', async () => {
      await page.keyboard.press('Enter');
      if (asks) await picker.getByTestId('allow-dialog').getByTestId('allow-ok').click();
    });
    await expect(picker).toBeHidden();
    const slot = strip.locator('.ins[data-rack="inserts"] .slot:not(.empty)');
    await expect(slot).toHaveCount(1);
    const slotId = (await slot.first().getAttribute('data-slot-id'))!;
    expect(await this.entity(`plugin_slot:${slotId}`)).toMatchObject({ trackId: this.trackA });

    // Project > Add Bus (the application menu, 10.11, 27), a send to it from the Sends rack.
    const busesBefore = ((await this.entity('root:root'))?.busOrder as string[] | undefined) ?? [];
    await this.oneRevision('Add Bus', () => this.clickMenu('mixer.bus.add'));
    const buses = ((await this.entity('root:root'))?.busOrder as string[] | undefined) ?? [];
    this.bus = buses.find((b) => !busesBefore.includes(b))!;
    await expect(page.getByTestId(`mixer-strip-bus-${this.bus}`)).toBeVisible();
    await page.getByTestId('rack-sends').click();
    await expect(page.getByTestId('rack-sends')).toHaveAttribute('aria-pressed', 'true');
    await this.oneRevision('send', async () => {
      // Two racks lit now (m5c-ui-mixconsole): the Sends rack's slot.
      await strip.locator('.ins[data-rack="sends"] .slot.empty').first().click();
      const sendMenu = page.getByTestId('send-menu');
      await expect(sendMenu).toBeVisible();
      await sendMenu.getByTestId(`send-menu-bus-${this.bus}`).click();
    });
    const sends = (await this.track(this.trackA)).sends ?? [];
    expect(sends).toHaveLength(1);
    expect(await this.entity(`send:${sends[0]}`)).toMatchObject({ trackId: this.trackA, busId: this.bus });

    // The bus fader and the master fader: one revision per gesture each. A short
    // drag: with two racks lit the fader is shorter (m5c-ui-mixconsole), and the
    // master must stay loud enough for F's loopback.
    for (const [testId, ref] of [[`fader-${this.bus}`, `bus:${this.bus}`], ['fader-master', 'master:master']] as const) {
      await this.oneRevision(testId, async () => {
        const cap = await this.capCentre(page.getByTestId(testId));
        await this.drag(cap, 0, 10);
      });
      await this.gestureIdle();
      expect(((await this.entity(ref))?.gainMilliDb as number | undefined) ?? 0).toBeLessThan(0);
    }
    await this.#state('E', 'walkthrough E mixconsole', 'Criterion E: the MixConsole (F3) with the first track\'s fader dragged to the top (+6.0 dB) and its pan knob turned right, M and S tried on the strips, the peak value latched red after the full-scale file played at +6 dB, SIANN Test Plugin inserted from the picker, a bus added with Project > Add Bus, a send to it from the Sends rack, and the bus and master faders each lowered in one gesture.');
  }

  // ------------------------------------------------------------ F

  async f(): Promise<void> {
    const { page } = this;
    await this.ensureInput();
    // A fourth track for the take (T, then its input in the Inspector), a
    // low fader (its own output loops back while it is monitored), record
    // enable and monitor.
    await this.focusProject();
    await this.oneRevision('T, Enter', () => this.addTrack('m1'));
    this.trackD = (await this.hook<string[]>('lanes')).find((id) => ![this.trackA, this.trackB, this.trackC].includes(id))!;
    expect(this.trackD).toBeTruthy();
    await this.selectTrack(this.trackD);
    // The input picker (m5c-ui-io-names): its menu, then mono input 1.
    await this.oneRevision('input', async () => {
      await page.getByTestId('inspector-input').click();
      await page.getByTestId('input-option-m0').click();
    });
    await this.oneRevision('fader -20 dB', async () => {
      await page.getByTestId(`fader-value-${this.trackD}`).dblclick();
      await this.typeInFocused(page.getByTestId(`gain-input-${this.trackD}`), '-20');
      await page.keyboard.press('Enter');
    });
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('KeyR');
    await expect.poll(async () => (await this.status()).armed).toEqual([this.trackD]);
    const monitor = page.locator('[data-part="inspector-monitor"]');
    await this.oneRevision('monitor', () => monitor.click());
    await expect(monitor).toHaveAttribute('aria-pressed', 'true');
    expect((await this.track(this.trackD)).monitor).toBe('input');

    // While the imported clips play, the armed track's meter shows the loopback.
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('NumpadDecimal');
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await this.meter(`track:${this.trackD}`))?.peak ?? 0, { timeout: 15_000 }).toBeGreaterThan(0.01);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');

    // Record from the left locator (Num 1), stop once the playhead has passed four bars.
    const left = Number(this.locators!.left);
    await this.fitView();
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('Numpad1');
    await expect.poll(async () => Math.abs(((await this.hook<number | null>('cursorX')) ?? -1000) - (await this.xOf(left)))).toBeLessThanOrEqual(2);
    await this.inputQuiet(this.trackD);
    await this.armCountIn(this.trackD, left);
    await page.keyboard.press('NumpadMultiply');
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => this.playhead(), { timeout: 20_000 }).toBeGreaterThan(left + 2 * BAR);
    await expect.poll(async () => (await this.hook<Array<{ trackId: string }>>('recordingClips')).map((c) => c.trackId)).toEqual([this.trackD]);
    // The two-bar count-in ran first, its clicks on the loopback while the playhead held at the left locator.
    await this.countInHeard();
    await this.#state('F', 'walkthrough F recording', 'Criterion F: a fourth track (T) on Mono In 1, its fader at -20 dB, armed with R and monitored; recording from the left locator (Num 1, Num *) after the two-bar count-in (its clicks heard on the loopback while the playhead held at the locator), the red clip growing with the loopback of the clips playing.');
    await expect.poll(() => this.playhead(), { timeout: 20_000 }).toBeGreaterThan(left + 4 * BAR + BEAT);
    await page.keyboard.press('Numpad0');
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await this.clipsOn(this.trackD)).length).toBe(1);
    const take = (await this.clipsOn(this.trackD))[0]!;
    expect(Number(take.position.value)).toBe(left);
    expect(Number(take.length)).toBeGreaterThanOrEqual(4 * BAR);

    // Monitor off and disarmed.
    await this.oneRevision('monitor off', () => monitor.click());
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('KeyR');
    await expect.poll(async () => (await this.status()).armed).toEqual([]);
  }

  // ------------------------------------------------------------ G

  async agent(): Promise<Agent> {
    this.#agent ??= await agentFor(this.app);
    return this.#agent;
  }

  async submit(steps: ReadonlyArray<Record<string, unknown>>): Promise<string> {
    const hash = (await (await this.agent()).tool('submit_plan', { steps })).hash as string;
    await selectPlan(this.page, hash);
    return hash;
  }

  async g(): Promise<void> {
    const { page } = this;
    // The right zone shows the Media tab since B: its Plans tab, where the agent's plans arrive.
    await page.getByTestId('tab-right-plans').click();
    await expect(page.getByTestId('tab-right-plans')).toHaveAttribute('aria-selected', 'true');
    const track = await this.track(this.trackB);
    const snareAt = Number((await this.clip(this.snare)).position.value);
    const plan = await this.submit([
      { op: 'track.set_gain', trackId: this.trackB, gainMilliDb: -3000 },
      { op: 'clip.move', clipId: this.snare, position: { domain: 'audio', value: String(snareAt + BAR) } },
      { op: 'track.set_pan', trackId: this.trackB, pan: 2500 },
    ]);
    // Ghosts in the event display and on the MixConsole.
    await expect.poll(async () => (await this.ghosts()).map((g) => `${g.kind} ${g.step}`)).toEqual(['gain 1', 'clip-move 2', 'pan 3']);
    await expect(page.getByTestId(`mixer-strip-${this.trackB}`).locator('[data-part-of="cap-ghost"]')).toHaveCount(1);
    await expect.poll(async () => (await this.hook<Array<{ kind: string }>>('ghosts')).some((g) => g.kind === 'clip-move')).toBe(true);

    // Step 3 unticked: the primary reads Apply 2 / 3, and the card says what happens to the rest.
    await page.getByTestId('step-2').getByRole('checkbox').uncheck();
    await expect.poll(async () => (await this.ghosts()).map((g) => `${g.kind} ${g.step}`)).toEqual(['gain 1', 'clip-move 2']);
    const primary = page.getByTestId('plan-approve-apply');
    await expect(primary).toHaveText(/2\D+3|3\D+2/);
    await expect(page.getByTestId('plan-rest')).toBeVisible();

    // Listen (B): the two ticked steps heard as a preview, the project unchanged;
    // Shift+A flips back to the original (A) and to B again.
    await page.getByTestId('plan-listen-b').click();
    await expect(page.getByTestId('shell')).toHaveAttribute('data-hearing', 'proposal');
    await expect.poll(() => this.heard()).toBe('preview');
    await this.#state('G', 'walkthrough G listening to a partial plan', 'Criterion G: an agent\'s plan of three steps (gain, a clip move, pan) submitted over MCP, its ghosts in the event display and on the MixConsole; step 3 unticked, the primary reading Apply 2 / 3 with the line on what happens to the rest, and the two steps heard (B: the frame, the banner, the ticks locked).');
    await this.focusProjectKeepingSelection();
    await page.keyboard.press('Shift+KeyA');
    await expect.poll(() => this.heard()).toBe('main');
    // The window has the flip (audition.changed) before the next key reads it.
    await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Shift+KeyA');
    await expect.poll(() => this.heard()).toBe('preview');
    await expect(page.getByTestId('plan-listen-b')).toHaveAttribute('aria-pressed', 'true');

    // Apply 2 / 3: two steps applied, the third not.
    await primary.click();
    await expect(page.getByTestId('shell')).not.toHaveAttribute('data-hearing', 'proposal');
    await expect.poll(async () => (await this.track(this.trackB)).gainMilliDb ?? 0).toBe(-3000);
    expect(Number((await this.clip(this.snare)).position.value)).toBe(snareAt + BAR);
    expect((await this.track(this.trackB)).pan ?? 0).toBe(track.pan ?? 0);
    void plan;

    // A second plan, rejected with a reason.
    const second = await this.submit([{ op: 'track.set_mute', trackId: this.trackB, mute: true }]);
    await page.getByTestId('plan-reject').click();
    const note = page.getByTestId('plan-note');
    await this.typeInFocused(note, REJECT_NOTE);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`plan-state-${hash8(second)}`)).toHaveAttribute('data-state', 'rejected');
    // The user's own words, shown in every locale.
    await expect(page.getByTestId(`plan-detail-${hash8(second)}`)).toContainText(REJECT_NOTE);
    const status = await this.read.call('plan.status', { plan: second });
    expect(status.state).toBe('rejected');
    expect(status.rejectionNote).toBe(REJECT_NOTE);
    expect((await this.track(this.trackB)).mute ?? false).toBe(false);
    await this.#state('G', 'walkthrough G rejected plan', 'Criterion G: a second plan (mute the snare) rejected with the reason typed in its row; its History row reads Rejected with the reason the engine recorded.');
  }
}

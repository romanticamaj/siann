// A screenshot tour of the shell for UX review (not a correctness test): the
// real siann-engine (SIANN_ENGINE_EXE) on the fake device, a bundle prepared
// with siann-cli (SIANN_CLI_EXE) like timeline.spec.ts, an MCP agent submitting
// plans like plan-review.spec.ts, and a full-window PNG of each state the
// window shows, written to <SIANN_UX_OUT>/<locale>/ (SIANN_UX_OUT defaults to
// a new temp directory) as NN-description.png with an index.json of {file,
// state, notes}. SIANN_UX_LOCALE=en|zh-Hant|zh-Hans (default en) picks the
// locale: the launches report the system language that detects it (en-US,
// zh-TW, zh-CN) on a fresh profile. File names keep the English slugs, so the
// numbers line up across locales; waits use test ids and data attributes, not
// text, so the tour runs in every locale.
//
// It runs only with SIANN_UX_TOUR=1 (playwright.config.ts ignores this file
// otherwise, so the normal e2e run and CI never see it):
//
//   SIANN_UX_TOUR=1 SIANN_UX_OUT=<dir> [SIANN_UX_LOCALE=zh-Hant] npx playwright test ux-tour
//
// The audio is generated into the scratch directory (synthetic drums, bass,
// keys, voices and a riser) and removed with it; nothing is written into the
// repository. The tour drives the UI as a user does wherever the UI offers the
// action, and leaves a note where it does not (zoom, plugins).

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Locale } from '../../src/renderer/i18n/locale';
import { formatMilliDb } from '../../src/renderer/format';
import { translator } from '../../src/renderer/i18n/t';
import { planArrivedMessage } from '../../src/renderer/i18n/messages';
import { RULER_UPPER } from '../../src/renderer/timeline/geometry';
import { snappedMoveDelta, snapperFor } from '../../src/renderer/timeline/snap';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT, launchElectron, type AudioChoice } from './support/launch';
import { routeDevices } from './support/device-route';
import { MAC, WINDOWS } from '../unit/support/devices';
import { launchApp, openSection, seedBundle, selectPlan } from './support/seed';
import { Walkthrough, type Criterion } from './support/walkthrough';

const APP_DIR = path.resolve(__dirname, '..', '..');
const MAIN = path.join(APP_DIR, 'dist', 'src', 'main', 'main.js');
const RATE = 48000;
const WIDE = { width: 1440, height: 900 };
const SMALL = { width: 1024, height: 700 };
// The restart delay after the tour kills the engine: long enough to photograph
// the disconnected window before the shell starts a new engine.
const RESTART_MS = 12_000;

test.skip(process.env.SIANN_UX_TOUR !== '1', 'set SIANN_UX_TOUR=1 to run the UX screenshot tour');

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

// siann-cli exec: one command on the bundle (no shell involved).
function cliExec(bundle: string, command: Record<string, unknown>): void {
  cli('exec', bundle, JSON.stringify(command));
}

// ---------------------------------------------------------------- audio

// A deterministic PRNG, so every run draws the same waveforms.
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

// A mono 16-bit PCM WAV of `seconds`, each sample from `sample(t)` in [-1, 1].
function writeWav(file: string, seconds: number, sample: (t: number, i: number) => number): number {
  const frames = Math.round(seconds * RATE);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    const value = Math.max(-1, Math.min(1, sample(i / RATE, i)));
    data.writeInt16LE(Math.round(value * 32000), i * 2);
  }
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
  return frames;
}

const TAU = Math.PI * 2;
const BEAT = 0.5; // 120 bpm

// Synthetic stems: enough shape that each waveform reads as its instrument.
const STEMS: Record<string, { seconds: number; sample: (t: number) => number }> = (() => {
  const noise = prng(7);
  const vox = prng(11);
  const bg = prng(13);
  const syllables = (rand: () => number, count: number, length: number) => {
    const out: Array<[number, number, number]> = [];
    let t = 0.05;
    for (let i = 0; i < count && t < length; i += 1) {
      const d = 0.12 + rand() * 0.3;
      out.push([t, d, 0.4 + rand() * 0.6]);
      t += d + (rand() < 0.25 ? 0.25 : 0.04);
    }
    return out;
  };
  const leadSyllables = syllables(vox, 40, 3);
  const bgSyllables = syllables(bg, 20, 3);
  const voice = (t: number, list: Array<[number, number, number]>, pitch: number) => {
    let env = 0;
    for (const [start, d, level] of list) {
      if (t >= start && t < start + d) env = level * Math.sin((Math.PI * (t - start)) / d);
    }
    const tone = Math.sin(TAU * pitch * t) * 0.6 + Math.sin(TAU * pitch * 2 * t) * 0.25 + Math.sin(TAU * pitch * 3 * t) * 0.1;
    return env * tone;
  };
  return {
    kick: {
      seconds: 4,
      sample: (t) => {
        const local = t % BEAT;
        const f = 50 + 90 * Math.exp(-local * 30);
        return Math.exp(-local * 9) * Math.sin(TAU * f * local) * 0.95;
      },
    },
    snare: {
      seconds: 4,
      sample: (t) => {
        const bar = t % (BEAT * 2);
        if (bar < BEAT) return (noise() * 2 - 1) * 0.04 * Math.exp(-bar * 40);
        const local = bar - BEAT;
        return ((noise() * 2 - 1) * 0.7 + Math.sin(TAU * 190 * local) * 0.3) * Math.exp(-local * 14);
      },
    },
    bass: {
      seconds: 4,
      sample: (t) => {
        const notes = [55, 55, 73.4, 65.4, 55, 82.4, 73.4, 61.7];
        const step = Math.floor(t / BEAT) % notes.length;
        const local = t % BEAT;
        const env = Math.min(1, local / 0.01) * Math.exp(-local * 2.5);
        return Math.tanh(Math.sin(TAU * notes[step]! * t) * 2) * env * 0.7;
      },
    },
    keys: {
      seconds: 4,
      sample: (t) => {
        const chords = [
          [261.6, 329.6, 392],
          [220, 261.6, 329.6],
        ];
        const chord = chords[Math.floor(t / 2) % 2]!;
        const local = t % 2;
        const env = Math.min(1, local / 0.3) * Math.min(1, (2 - local) / 0.4) * (0.75 + 0.25 * Math.sin(TAU * 3 * t));
        return (chord.reduce((sum, f) => sum + Math.sin(TAU * f * t), 0) / chord.length) * env * 0.6;
      },
    },
    voxLead: { seconds: 3, sample: (t) => voice(t, leadSyllables, 220) * 0.9 },
    voxBg: { seconds: 3, sample: (t) => voice(t, bgSyllables, 330) * 0.5 },
    fx: {
      seconds: 2,
      sample: (t) => (noise() * 2 - 1) * Math.pow(t / 2, 2) * 0.9 * (0.6 + 0.4 * Math.sin(TAU * (2 + t * 6) * t)),
    },
  };
})();

// The tracks in order, each with its media, mixer settings and clips
// ([start, sourceStart, length] in seconds).
const TRACKS: ReadonlyArray<{
  id: string;
  name: string;
  media: keyof typeof STEMS;
  gain: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  clips: ReadonlyArray<[number, number, number]>;
}> = [
  { id: 'trk_kick', name: 'Kick', media: 'kick', gain: 0, clips: [[0, 0, 2], [2, 0, 2]] },
  { id: 'trk_snare', name: 'Snare', media: 'snare', gain: -2500, clips: [[0, 0, 3]] },
  { id: 'trk_bass', name: 'Bass', media: 'bass', gain: -4000, clips: [[0, 0, 1.5], [1.5, 2, 1.5]] },
  { id: 'trk_keys', name: 'Keys', media: 'keys', gain: -8000, pan: -3500, clips: [[0.25, 0, 2.5]] },
  { id: 'trk_voxlead', name: 'Vox Lead', media: 'voxLead', gain: 1500, solo: true, clips: [[0.5, 0, 1.1], [1.8, 1.2, 1]] },
  { id: 'trk_voxbg', name: 'Vox BG', media: 'voxBg', gain: -9000, pan: 4000, clips: [[1, 0.2, 1.6]] },
  { id: 'trk_fx', name: 'FX', media: 'fx', gain: -12000, mute: true, clips: [[2, 0, 2]] },
];

// ---------------------------------------------------------------- shots

interface Shot {
  // null for a state the window has no surface for (noted, not captured).
  readonly file: string | null;
  readonly state: string;
  readonly notes: string;
  // The usable-release criterion (B to G) a walkthrough state shows: states 46
  // onward (m5b-cubase-walkthrough; scripts/check-tour-output.js).
  readonly criterion?: Criterion;
  // The feature a state after the walkthrough's shows (m6a-ui-tools on): in
  // place of a criterion (scripts/check-tour-output.js).
  readonly feature?: string;
}

// The locale of the run and the system languages that select it.
const UX_LOCALES: Record<string, readonly string[]> = { en: ['en-US'], 'zh-Hant': ['zh-TW'], 'zh-Hans': ['zh-CN'] };
const LOCALE = process.env.SIANN_UX_LOCALE || 'en';
const LANGUAGES = UX_LOCALES[LOCALE];
if (!LANGUAGES) throw new Error(`SIANN_UX_LOCALE must be one of ${Object.keys(UX_LOCALES).join(', ')}, not ${LOCALE}`);
const OUT = path.join(
  process.env.SIANN_UX_OUT ? path.resolve(process.env.SIANN_UX_OUT) : fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-')),
  LOCALE,
);
const shots: Shot[] = [];

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Two animation frames: whatever changed has been drawn.
async function painted(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

// What every state shows of m5b-ui-editor-channel's parts, wherever the window
// shows the top bar, the lower zone and the Inspector.
const EDITOR_CHANNEL_NOTE =
  'The top bar\'s zone buttons start with the Channel zone\'s (zCh; off unless a state opens the zone), the lower zone\'s tab row has the Editor tab (wave) after MixConsole, and e (Edit Channel Settings: the Channel zone on that track) follows M and S on every track strip and ends the Inspector\'s button row.';

// A state is numbered by its order, or by `number` when a later ticket's
// state goes after numbers left free for another (UI redesign spec, section 7:
// new states are appended, never renumbered; 23 and 24 are m5-ui-loop-click's).
async function shoot(page: Page, state: string, notes: string, options: { fullPage?: boolean; number?: number; criterion?: Criterion; feature?: string } = {}): Promise<void> {
  await painted(page);
  const size = await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`);
  const number = options.number ?? shots.filter((s) => s.file !== null).length + 1;
  const file = `${String(number).padStart(2, '0')}-${slug(state)}.png`;
  await page.screenshot({ path: path.join(OUT, file), fullPage: options.fullPage === true });
  shots.push({
    file,
    state,
    notes: `${notes} ${EDITOR_CHANNEL_NOTE} [viewport ${size}${options.fullPage ? ', full page' : ''}]`,
    ...(options.criterion ? { criterion: options.criterion } : {}),
    ...(options.feature ? { feature: options.feature } : {}),
  });
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
}

// ---------------------------------------------------------------- app

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;

async function launch(sessionDir: string, extraEnv: Record<string, string> = {}, audio?: AudioChoice): Promise<void> {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  app = await launchElectron({
    args: [MAIN],
    languages: LANGUAGES,
    audio,
    cwd: APP_DIR,
    env: {
      ...process.env,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      SIANN_SESSION_DIR: sessionDir,
      SIANN_USER_DATA: path.join(scratch, `user-data-${path.basename(sessionDir)}`),
      SIANN_SHELL_BACKOFF_MS: '50',
      SIANN_SHELL_TEST: '1',
      SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', ...(process.env.SIANN_TEST_PLUGIN_CLAP ? ['--plugin-dir', path.dirname(process.env.SIANN_TEST_PLUGIN_CLAP)] : [])]),
      ...extraEnv,
    },
  });
  page = await app.firstWindow();}

// The window's content area at `size` (what a screenshot captures).
// The Inspector's Routing is shut until its head is pressed (m5c-ui-channel-inspector,
// 11.1 (f)): a state that shows its rows opens it first.
async function openRouting(): Promise<void> {
  const head = page.getByTestId('inspector-routing-toggle');
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
}

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(width, height);
    win.center();
  }, size);
  // Windows clamps a window to the screen's work area (after the resize, so a
  // check could pass before it): the page's viewport is pinned to the size too.
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
}

async function scrollTo(testId: string): Promise<void> {
  await page.getByTestId(testId).evaluate((el) => el.scrollIntoView({ block: 'start' }));
}

async function scrollTop(): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, 0));
}

// The newest linear peak of a metered entity, from the mixer's one meter
// canvas (window.__siannMeters under SIANN_SHELL_TEST=1; m5-ui-mixer).
async function meterPeak(p: Page, ref: string): Promise<number> {
  return p.evaluate((r) => {
    const hooks = (window as unknown as { __siannMeters?: { read(ref: string): { peak: number } | null } }).__siannMeters;
    return hooks?.read(r)?.peak ?? 0;
  }, ref);
}

// The meters.legend epoch the mixer's meter store follows.
async function meterEpoch(p: Page): Promise<string | null> {
  return p.evaluate(() => {
    const hooks = (window as unknown as { __siannMeters?: { epoch(): string | null } }).__siannMeters;
    return hooks?.epoch() ?? null;
  });
}

type PeakLatch = { max: Record<string, number>; on: boolean };

// From now on, the loudest linear peak of each metered entity on every animation
// frame (the meter store takes the newest realtime frame once a frame). A poll of
// meterPeak samples one frame a few times a second, and an entity sounds only
// while the transport is inside one of its clips: a stem with gaps, or one whose
// clips the transport has passed by the time a slow poll gets to it, can read 0
// at every sample. The latch sees every frame the meters drew. Stopped frames
// read as silence (meter-store.ts), so a latched peak above 0 is a playing frame.
async function latchPeaks(p: Page, refs: readonly string[]): Promise<void> {
  await p.evaluate((list) => {
    const w = window as unknown as {
      __siannMeters?: { read(ref: string): { peak: number } | null };
      __siannTourPeaks?: PeakLatch;
    };
    if (w.__siannTourPeaks) w.__siannTourPeaks.on = false;
    const latch: PeakLatch = { max: Object.fromEntries(list.map((ref) => [ref, 0])), on: true };
    w.__siannTourPeaks = latch;
    const tick = () => {
      if (!latch.on) return;
      for (const ref of list) {
        const peak = w.__siannMeters?.read(ref)?.peak ?? 0;
        if (peak > latch.max[ref]!) latch.max[ref] = peak;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, refs);
}

async function latchedPeak(p: Page, ref: string): Promise<number> {
  return p.evaluate((r) => (window as unknown as { __siannTourPeaks?: PeakLatch }).__siannTourPeaks?.max[r] ?? 0, ref);
}

async function stopLatch(p: Page): Promise<void> {
  await p.evaluate(() => {
    const w = window as unknown as { __siannTourPeaks?: PeakLatch };
    if (w.__siannTourPeaks) w.__siannTourPeaks.on = false;
    delete w.__siannTourPeaks;
  });
}

type Rect = { clipId: string; trackId: string; position: string; length: string; x: number; y: number; width: number; height: number };

async function timeline<T>(name: 'clips' | 'peakColumns' | 'view' | 'cursorX' | 'locatorBand', arg?: string): Promise<T> {
  return page.evaluate(
    ({ name: called, arg: value }) => {
      const hooks = (window as unknown as { __siannTimeline?: Record<string, (a?: string) => unknown> }).__siannTimeline;
      if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
      return hooks[called]!(value);
    },
    { name, arg },
  ) as Promise<T>;
}

async function canvasBox(): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId('timeline-canvas').boundingBox();
  if (!box) throw new Error('the timeline canvas is not laid out');
  return box;
}

async function clipRect(clipId: string): Promise<Rect> {
  await expect.poll(async () => (await timeline<Rect[]>('clips')).some((r) => r.clipId === clipId)).toBe(true);
  return (await timeline<Rect[]>('clips')).find((r) => r.clipId === clipId)!;
}

// Every clip in view has its waveform drawn from the engine's peaks.
async function waveformsDrawn(): Promise<void> {
  // The canvas has laid out every clip the read model holds.
  const count = Number(await page.getByTestId('clip-count').textContent());
  await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBe(count);
  const rects = await timeline<Rect[]>('clips');
  for (const rect of rects) {
    // drawn, not nonZero: a clip whose visible part is silence (the riser's
    // quiet start) has its columns drawn, all zero. The view's width is read
    // in the poll: after a resize the zones animate to their sizes (120 ms),
    // so a clip at the right edge may leave the view while this waits. While
    // a proposal is heard a moved clip's original is main's place as a faint
    // outline with no waveform (peakColumns says outline), and is passed by.
    await expect
      .poll(async () => {
        const width = (await timeline<{ width: number }>('view')).width;
        const columns = await timeline<{ drawn: number; outline?: true }>('peakColumns', rect.clipId);
        return rect.x >= width || columns.outline === true || columns.drawn > 0;
      })
      .toBe(true);
  }
}

async function gestureSettled(): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { __siannGestures?: { settled: boolean } }).__siannGestures?.settled === true);
}

// The agent of plan-review.spec.ts: MCP JSON-RPC over POST /v0/mcp.
class Agent {
  #session = '';
  #id = 0;
  constructor(
    private readonly port: number,
    private readonly token: string,
  ) {}

  async rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${this.token}` };
    if (this.#session) headers['mcp-session-id'] = this.#session;
    const response = await fetch(`http://127.0.0.1:${this.port}/v0/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.#id, method, params }),
    });
    expect(response.status).toBe(200);
    const session = response.headers.get('mcp-session-id');
    if (session) this.#session = session;
    return (await response.json()) as Record<string, unknown>;
  }

  async initialize(): Promise<void> {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ux-tour', version: '1' } });
  }

  async tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await this.rpc('tools/call', { name, arguments: args });
    const result = reply.result as { isError: boolean; structuredContent: Record<string, unknown> };
    if (result.isError) throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.structuredContent;
  }
}

async function agent(): Promise<Agent> {
  const ready = await app!.evaluate(() => {
    const shell = (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } | null } }).__siannShell;
    return shell.current();
  });
  if (!ready) throw new Error('the shell has no engine');
  const client = new Agent(ready.port, ready.mcpToken);
  await client.initialize();
  return client;
}

function hash8(hash: string): string {
  return hash.slice('sha256:'.length, 'sha256:'.length + 8);
}

async function submit(client: Agent, steps: ReadonlyArray<Record<string, unknown>>): Promise<string> {
  const plan = await client.tool('submit_plan', { steps });
  const hash = plan.hash as string;
  // The card by the default selection, or a click on its history row (m5-ui-port-plans).
  await selectPlan(page, hash);
  return hash;
}

// ---------------------------------------------------------------- bundle

function prepareBundle(): string {
  const bundle = path.join(scratch, 'sessions', 'Untitled.siann');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  const audio = path.join(scratch, 'audio');
  fs.mkdirSync(audio, { recursive: true });
  cli('create', bundle, '--name', 'UX Tour', '--rate', String(RATE));
  for (const [name, stem] of Object.entries(STEMS)) {
    const file = path.join(audio, `${name}.wav`);
    writeWav(file, stem.seconds, stem.sample);
    cli('import', bundle, file, '--media-id', `med_${slug(name).replace(/-/g, '')}`);
    // Named as the Media tab's import names a file (m5b-ui-media): the clips
    // of states 01, 02, 06, 10, 11, 12 and 25 are titled with it, without the
    // extension (UI redesign 3.0, decided 2026-12-27).
    cliExec(bundle, { op: 'media.rename', mediaId: `med_${slug(name).replace(/-/g, '')}`, name: `${name}.wav` });
  }
  let clipNumber = 0;
  for (const track of TRACKS) {
    cliExec(bundle, { op: 'track.add', trackId: track.id, name: track.name, channels: 1 });
    if (track.gain !== 0) cliExec(bundle, { op: 'track.set_gain', trackId: track.id, gainMilliDb: track.gain });
    if (track.pan !== undefined) cliExec(bundle, { op: 'track.set_pan', trackId: track.id, pan: track.pan });
    if (track.mute) cliExec(bundle, { op: 'track.set_mute', trackId: track.id, mute: true });
    if (track.solo) cliExec(bundle, { op: 'track.set_solo', trackId: track.id, solo: true });
    for (const [start, sourceStart, length] of track.clips) {
      clipNumber += 1;
      cliExec(bundle, {
        op: 'clip.place',
        clipId: `clp_${String(clipNumber).padStart(2, '0')}_${track.id.slice(4)}`,
        trackId: track.id,
        mediaId: `med_${slug(track.media).replace(/-/g, '')}`,
        position: { domain: 'audio', value: String(Math.round(start * RATE)) },
        sourceStart: String(Math.round(sourceStart * RATE)),
        length: String(Math.round(length * RATE)),
      });
    }
  }
  return bundle;
}

// ---------------------------------------------------------------- tour

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

// siann_test_plugin's CLAP (m5b-ui-inserts-master): its directory is a
// --plugin-dir of every launch, and state 34 and the racks of 04 onward need it.
const TEST_PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;

// The test plugin's install in the engine's registry, approved.
async function testPluginInstall(client: EngineClient): Promise<{ format: string; path: string }> {
  const registry = (await client.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; approved: boolean }> };
  const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(TEST_PLUGIN!));
  if (!install) throw new Error(`the engine did not register ${TEST_PLUGIN}`);
  if (!install.approved) await client.call('plugin.approve', { format: install.format, path: install.path, approved: true });
  return install;
}

test('UX screenshot tour', async () => {
  if (!TEST_PLUGIN) throw new Error('set SIANN_TEST_PLUGIN_CLAP to siann_test_plugin\'s CLAP (state 34 and the racks need it)');
  test.setTimeout(420_000);
  fs.mkdirSync(OUT, { recursive: true });
  for (const old of fs.readdirSync(OUT).filter((f) => /^\d\d-.*\.png$/.test(f) || f === 'index.json')) {
    fs.rmSync(path.join(OUT, old));
  }
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-'));
  let watcher: EngineClient | null = null;

  // ---- 1. A first launch on an empty session directory: a new, empty session.
  await launch(path.join(scratch, 'empty-sessions'));
  await resize(WIDE);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('about-track-count')).toHaveText('0');
  await shoot(page, 'Empty session', 'First launch on an empty session directory: the engine created a new session with no tracks, clips or plans. The Plans tab is open: the agent row reads "No AI assistant connected" and, at the foot of the tab, the "ask the agent" box is disabled, its tooltip giving the reason (m5b-ui-composer).');
  await app!.close();
  app = undefined;

  // ---- 2. The prepared session: 7 tracks, 10 clips, mixer settings.
  const bundle = prepareBundle();
  await launch(path.dirname(bundle), { SIANN_SHELL_BACKOFF_MS: String(RESTART_MS) });
  await resize(WIDE);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('about-track-count')).toHaveText(String(TRACKS.length));
  await expect(page.getByTestId('clip-count')).toHaveText('10');
  await waveformsDrawn();
  watcher = await engineClient(page, { events: true });
  const summary = 'Kick 0 dB, Snare -2.5 dB, Bass -4 dB, Keys -8 dB pan L35, Vox Lead +1.5 dB solo, Vox BG -9 dB pan R40, FX -12 dB muted';
  await shoot(page, 'Session loaded', `A 7-track session (${summary}); 10 clips with waveforms from the engine's peaks. Transport stopped. The Plans tab is open: the agent row reads "No AI assistant connected" and, at the tab's foot, the "ask the agent" box is disabled, its tooltip giving the reason (m5b-ui-composer).`);
  await shoot(page, 'Session loaded full page', 'The same state as the whole page: since m5-ui-shell the page never scrolls, so this is the window.', { fullPage: true });

  // m5b-ui-inserts-master: Vox Lead gets the test plugin as an insert (approved
  // and instantiated through the protocol), so the racks of 04 onward show a slot.
  const install = await testPluginInstall(watcher);
  await watcher.call('plugin.instantiate', { trackId: 'trk_voxlead', index: 0, descriptor: { format: install.format, path: install.path } });
  await expect(page.getByTestId('mixer-strip-trk_voxlead').locator('.slot:not(.empty)')).toHaveCount(1);

  // Playing: the meters read (fake device). Vox Lead's solo is clicked off
  // first, so every unmuted track sounds, and back on after. The solo
  // republishes the graph, which brings a new meters.legend epoch; until the
  // store follows it, every frame of the new epoch is dropped, so the play
  // waits for it. Vox Lead sounds only from 1.8 s to 2.8 s of the session, the
  // first second of this play: its meter is latched over every drawn frame
  // (latchPeaks), not sampled by a poll after the kick's.
  const solo = page.getByTestId('solo-trk_voxlead');
  const epoch = await meterEpoch(page);
  await solo.click();
  await expect(solo).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => meterEpoch(page)).not.toBe(epoch);
  await watcher.call('transport.locate', { frames: String(Math.round(1.2 * RATE)) });
  const metered = ['trk_kick', 'trk_voxlead'].map((id) => `track:${id}`);
  await latchPeaks(page, metered);
  // Started from the top bar's transport (m5-ui-transport); auto-scroll is
  // turned off first so the shot keeps the session's first page in view.
  const autoScroll = page.getByTestId('auto-scroll');
  if ((await autoScroll.getAttribute('aria-pressed')) === 'true') await autoScroll.click();
  await expect(autoScroll).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('transport-play').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
  await scrollTo('timeline-canvas');
  for (const ref of metered) {
    await expect.poll(() => latchedPeak(page, ref), { message: `${ref} metered while playing` }).toBeGreaterThan(0.05);
  }
  await stopLatch(page);
  await expect.poll(async () => (await timeline<number | null>('cursorX')) ?? 0).toBeGreaterThan(0);
  const peaks: string[] = [];
  for (const track of TRACKS) {
    const peak = await meterPeak(page, `track:${track.id}`);
    peaks.push(`${track.name} ${peak.toFixed(3)}`);
  }
  peaks.push(`master ${(await meterPeak(page, 'master')).toFixed(3)}`);
  await shoot(
    page,
    'Playing meters',
    `Transport playing from 1.2 s on the fake device, started with the top bar's start button (pressed), with Vox Lead's solo clicked off (FX stays muted) and auto-scroll off; the timeline and the mixer are both in view. The position display reads ${await page.getByTestId('position-primary').textContent()} (Bars+Beats; no time cell since m5c-ui-transport). Meter peaks (linear) at the shot: ${peaks.join(', ')}. The project cursor is drawn on the overlay layer at x = ${Math.round((await timeline<number | null>('cursorX')) ?? -1)} px. The lower zone's tab row ends with the rack switches Routing, Inserts and Sends (m5b-ui-sends-buses), Inserts lit: one rack at a time in the strips' rack row.`,
  );
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  await autoScroll.click();
  await expect(autoScroll).toHaveAttribute('aria-pressed', 'true');
  await solo.click();
  await expect(solo).toHaveAttribute('aria-pressed', 'true');
  await scrollTop();

  // The smaller window.
  await resize(SMALL);
  await waveformsDrawn();
  await shoot(page, 'Session loaded small window', 'The loaded session at 1024x700; the MixConsole keeps the strip width of the mockup and scrolls sideways, the master strip at the end.');
  await resize(WIDE);
  await waveformsDrawn();

  // ---- 3. Timeline scroll and zoom: wheel and Ctrl+wheel over the canvas.
  const box = await canvasBox();
  const before = await timeline<{ framesPerPixel: number; scrollFrames: string }>('view');
  await page.mouse.move(box.x + 400, box.y + 100);
  await page.mouse.wheel(600, 0);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await painted(page);
  const after = await timeline<{ framesPerPixel: number; scrollFrames: string }>('view');
  const zoom = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
  const viewNote =
    after.framesPerPixel === before.framesPerPixel && after.scrollFrames === before.scrollFrames
      ? `the timeline view did not change (still ${before.framesPerPixel} frames/px, scroll ${before.scrollFrames}): the timeline has no scroll or zoom control`
      : `the timeline view went from ${before.framesPerPixel} frames/px, scroll ${before.scrollFrames} to ${after.framesPerPixel} frames/px, scroll ${after.scrollFrames}`;
  await shoot(page, 'Timeline after scroll and zoom', `Horizontal wheel then Ctrl+wheel over the timeline canvas: ${viewNote}; page zoom factor ${zoom}.`);
  if (zoom !== 1) await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
  // A vertical wheel scrolls inside the event display, never the page (m5-ui-shell).
  await page.mouse.move(box.x + 400, box.y + 100);
  await page.mouse.wheel(0, 400);
  await painted(page);
  expect(await page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight - document.documentElement.clientHeight])).toEqual([0, 0]);
  const inside = (await timeline<{ scrollY?: number }>('view')).scrollY ?? 0;
  await shoot(page, 'Page scrolled to mixer', `A vertical wheel over the timeline: the page does not scroll (the zones keep their place); the lanes scrolled ${inside} px under the ruler (a transform, not a DOM scroll). The mixer is always in the lower zone. The lower zone's tab row ends with the rack switches Routing, Inserts and Sends (m5b-ui-sends-buses), Inserts lit: one rack at a time in the strips' rack row.`);
  await scrollTop();
  // Back to the whole session (Shift+F in the project zone) so the later
  // states show every clip; a click below the lanes focuses the zone.
  const reset = await canvasBox();
  await page.mouse.click(reset.x + 20, reset.y + (await page.getByTestId('timeline-canvas').boundingBox())!.height - 10);
  await page.keyboard.press('Shift+KeyF');
  await expect.poll(async () => (await timeline<{ scrollFrames: string }>('view')).scrollFrames).toBe('0');
  await waveformsDrawn();

  // ---- 4. A fader held mid-drag (one gesture, nothing committed yet).
  const fader = page.getByTestId('fader-trk_bass');
  await scrollTo('mixer');
  // The fader is vertical (UI redesign spec 3.4): the drag starts on its cap
  // and moves up, toward 0 dB at three quarters of the travel.
  const capBox = (await fader.locator('.cap').boundingBox())!;
  const grabCap = { x: capBox.x + capBox.width / 2, y: capBox.y + capBox.height / 2 };
  const startValue = (await fader.getAttribute('aria-valuetext')) ?? '';
  await page.mouse.move(grabCap.x, grabCap.y);
  await page.mouse.down();
  for (const dy of [-6, -12, -18]) {
    await page.mouse.move(grabCap.x, grabCap.y + dy, { steps: 3 });
  }
  await gestureSettled();
  const held = (await fader.getAttribute('aria-valuetext')) ?? '';
  await shoot(page, 'Fader drag held', `Bass fader held mid-drag (pointer down) at ${held} from ${startValue}: the cap, the level value and the tooltip show the gesture's value; no revision is committed until release. The MixConsole is the mockup's strip() (m5-ui-port-mixer-strip): the insert rack (m5b-ui-inserts-master: Vox Lead's SIANN Test Plugin, whose bypass, e and Remove show while the slot is hovered or focused, and the empty + slots), pan knob, M and S, the dB scale, the fader with its unity line, two meter channels, the level and peak readout and the name tag; the automation row is an empty box. The lower zone's tab row ends with the rack switches Routing, Inserts and Sends (m5b-ui-sends-buses), Inserts lit: one rack at a time in the strips' rack row. The Inspector's Routing section (In and Out rows) and its Sends section (+ Add send) are the mockup's sec().`);
  await page.mouse.up();
  await expect(page.getByTestId('fader-value-trk_bass')).toHaveText(held);
  await shoot(page, 'Fader released', `Bass fader released: one revision committed at ${held}; the strip's cap and readout show it. The master strip has its insert rack with two empty + slots, M and e (m6c-ui-master-channel), its fader at 0.0 dB (m5b-ui-inserts-master), its meter, its level and peak value, R and W and its name. The lower zone's tab row ends with the rack switches Routing, Inserts and Sends (m5b-ui-sends-buses), Inserts lit: one rack at a time in the strips' rack row.`);
  await scrollTop();

  // ---- 5. A clip selected, mid-move, and moved.
  const target = await clipRect('clp_06_keys');
  const cbox = await canvasBox();
  const grab = { x: cbox.x + target.x + target.width / 2, y: cbox.y + target.y + target.height / 2 };
  await page.mouse.click(grab.x, grab.y);
  await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_06_keys');
  await shoot(page, 'Clip selected', `The Keys clip clicked: a 2 px outline on the overlay with its handles (the fade triangles at the upper corners, m5b-ui-fades, the resize squares in the lower corners and the volume control just inside the lower-left one); the info line (the mockup's, m5-ui-port-toolbar) shows its name in its track's colour (${await page.getByTestId('info-name').textContent()}), then its start ${await page.getByTestId('info-start').textContent()} and end ${await page.getByTestId('info-end').textContent()} in bar.beat.sixteenth.tick, its length and offset counted from zero, its volume (${await page.getByTestId('info-volume').textContent()}) and its Fade In and Fade Out (${await page.getByTestId('info-fade-in').textContent()} and ${await page.getByTestId('info-fade-out').textContent()}: no fade yet). From here to state 21, and again from 25 while a clip is selected, the info line ends with the two fade fields and the selected clip carries its fade handles. Delete and Backspace remove it; the toolbar has no Delete clip button.`);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 60, grab.y, { steps: 5 });
  await page.mouse.move(grab.x + 120, grab.y, { steps: 5 });
  await painted(page);
  await shoot(page, 'Clip drag in progress', 'The Keys clip held mid-drag 120 px to the right: the canvas previews the move snapped to the grid (snap on, grid Adapt to Zoom, the defaults), with the snap guide at its new start; nothing is committed yet.');
  const revisionBefore = await page.getByTestId('revision').textContent();
  await page.mouse.up();
  await expect(page.getByTestId('revision')).not.toHaveText(revisionBefore ?? '');
  // Snapped: the start lands on the grid line nearest to 120 px later.
  const moveView = await timeline<{ framesPerPixel: number; scrollFrames: string }>('view');
  const snapToGrid = snapperFor({ on: true, grid: 'adapt' }, moveView.framesPerPixel, [], RATE);
  const startFrame = BigInt(target.position);
  const movedFrames = snappedMoveDelta(startFrame, BigInt(120 * moveView.framesPerPixel), snapToGrid);
  await expect.poll(async () => Math.round((await clipRect('clp_06_keys')).x)).toBe(Math.round(target.x + Number(movedFrames) / moveView.framesPerPixel));
  await waveformsDrawn();
  const movedSeconds = (Number(movedFrames) / RATE).toFixed(2);
  await shoot(page, 'Clip moved', `Released: one clip.move committed; the Keys clip starts ${movedSeconds} s later on its lane, on the nearest grid line to where it was dropped, and stays selected; the info line shows its new start.`);

  // ---- 6. The Plans tab (m5-ui-plan-panel): an agent's plan as a card, in user wording.
  const client = await agent();
  const mixPass = [
    { op: 'track.add', trackId: 'trk_pad', name: 'Pad', channels: 2 },
    { op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -6000 },
    { op: 'track.set_pan', trackId: 'trk_keys', pan: -2000 },
    { op: 'track.set_mute', trackId: 'trk_fx', mute: false },
    { op: 'track.rename', trackId: 'trk_fx', name: 'FX Riser' },
  ];
  const mixHash = await submit(client, mixPass);
  await expect(page.getByTestId('plan-card')).toBeVisible();
  await expect(page.getByTestId('toast')).toBeVisible();
  await scrollTo('plan-review');
  await shoot(
    page,
    'Plan submitted with diff',
    `An MCP agent submitted a 5-step mix plan (${hash8(mixHash)}): a toast says a plan arrived and the Plans button counts it. The Plans tab is plans-a (m5c-ui-plans): the agent row heads it ("ux-tour · MCP", connected, its last tool in user wording), then "Waiting for you" with the plan as its one card: the badge "Waiting for you", the plan named by its first step (submitted without a title), "by ux-tour · <time> · 5 changes" (no hash, no revision), the changes numbered from 1 and all ticked under "Changes · 5 / 5 selected" with its Select none link, each in user wording with the old value and the new one (dB, L/C/R pan, names, no ids); the A/B block ("Original" and "With changes"), Reject... and the violet primary "Apply 5 / 5" with its key; Technical details closed at the card's foot. At the tab's foot the "ask the agent" box. The plan's ghosts are drawn in place (UI redesign 4.2): the proposed Pad as a dashed header, a hatched lane and a dashed strip labelled NEW · STEP 1; the Vox BG fader's ghost cap, the violet tick on the Keys pan knob, the dashed ring on FX's M and both names of the rename; the toolbar ends with the proposal pill naming the plan (its first step and "5 changes") with its Ghosts toggle.`,
  );
  await shoot(page, 'Plan submitted full page', 'The same state as the whole page (the window: the page never scrolls), with the plan\'s ghosts and the proposal pill.', { fullPage: true });

  // A partial apply: changes 3 and 5 unticked, the primary reads "Apply 3 / 5" and the card says what becomes of the rest.
  for (const step of [2, 4]) await page.getByTestId(`step-${step}`).getByRole('checkbox').uncheck();
  await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
  await expect(page.getByTestId('plan-rest')).toBeVisible();
  await scrollTo('plan-review');
  await shoot(page, 'Partial approval steps checked', 'Changes 3 and 5 unticked (pan Keys, rename FX): their boxes empty, the head reads "Changes · 3 / 5 selected" with its link now Select all, the line above the actions says the 2 unticked changes go back to ux-tour, and the primary reads "Apply 3 / 5". The ghosts of the unticked changes are gone: the picture shows what Apply 3 / 5 would do.');
  await page.getByTestId('plan-approve-apply').click();
  const listed = (await watcher.call('plan.list')).plans as Array<Record<string, unknown>>;
  const subHash = listed.find((p) => p.parentPlan === mixHash)!.hash as string;
  await expect(page.getByTestId(`plan-state-${hash8(subHash)}`)).toHaveAttribute('data-state', 'applied');
  await expect(page.getByTestId(`plan-${hash8(mixHash)}`)).toHaveCount(0);
  await expect(page.getByTestId(`plan-undo-${hash8(subHash)}`)).toBeVisible();
  await scrollTo('plan-review');
  await shoot(
    page,
    'Partial approval sub-plan approved',
    `"Apply 3 / 5" applied the three ticked changes as one revision (Pad added, Vox BG volume, FX unmuted): the plan left "Waiting for you" and is one row under History, "Applied 3 / 5", "2 changes returned to ux-tour" under its name, with "Undo this plan". An applied plan has no ghosts and the toolbar no pill.`,
  );

  // Listening (B): a plan heard as a preview, the project unchanged.
  const lift = [
    { op: 'track.set_gain', trackId: 'trk_keys', gainMilliDb: -5000 },
    { op: 'track.set_pan', trackId: 'trk_voxbg', pan: 2500 },
    { op: 'track.set_solo', trackId: 'trk_voxlead', solo: false },
  ];
  const liftHash = await submit(client, lift);
  await page.getByTestId('plan-listen-b').click();
  await expect(page.getByTestId('audition-banner')).toBeVisible();
  await expect(page.getByTestId('plan-listen-b')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('plan-ticks-locked')).toBeVisible();
  // The ghosts are what is heard: solid.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannGhosts?: { list(): Array<{ mode?: string }> } }).__siannGhosts?.list().every((g) => g.mode === 'solid') ?? false)).toBe(true);
  await scrollTo('plan-review');
  await shoot(
    page,
    'Audition active',
    `B pressed on a waiting 3-change plan (${hash8(liftHash)}): its changes are heard as a preview (audition.preview), the project is unchanged and the plan stays waiting and whole. The window has the 2 px violet frame; the banner says "Listening to <plan>: 3 of 3 changes. The project is unchanged." with Stop listening; on the card "With changes" is pressed, the ticks are locked with the line saying so, and Apply 3 / 5 and Reject... stay. The ghosts are solid, what is playing: the Keys and Vox BG caps and the pan tick, the ring on Vox Lead's S, the real values as faint outlines. Structural edits are disabled with the reason as their tooltip.`,
  );
  await page.getByTestId('plan-listen-a').click();
  await expect(page.getByTestId('audition-banner')).toHaveCount(0);
  await expect(page.getByTestId(`plan-state-${hash8(liftHash)}`)).toHaveAttribute('data-state', 'validated');

  // A rejected plan with a reason.
  const tidy = [
    { op: 'track.remove', trackId: 'trk_fx' },
    { op: 'track.set_gain', trackId: 'trk_kick', gainMilliDb: 3000 },
  ];
  const tidyHash = await submit(client, tidy);
  await expect(page.getByTestId('plan-card')).toHaveAttribute('data-plan', hash8(tidyHash));
  // Reject... asks why first (UI redesign 10.10, P1-13).
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-note').fill('Keep the FX riser; kick is loud enough');
  await scrollTo('plan-review');
  await shoot(page, 'Reject note typed', `A second plan (${hash8(tidyHash)}: remove FX, kick +3 dB) on the card; Reject... opened "Why not? (ux-tour reads this)" above the actions, with Cancel and Send rejection, and a reason is typed (Enter sends it, Escape closes it). The plan is still waiting: its ghosts (FX's strip dimmed and its clip cross-hatched, the Kick ghost cap) and the pill stay until it is rejected.`);
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId(`plan-state-${hash8(tidyHash)}`)).toHaveAttribute('data-state', 'rejected');
  await expect(page.getByTestId(`plan-detail-${hash8(tidyHash)}`)).toBeVisible();
  const rejected = await watcher.call('plan.status', { plan: tidyHash });
  await scrollTo('plan-review');
  await shoot(page, 'Plan rejected with note', `Rejected: the plan is a row under History, its badge Rejected and under its name the reason the engine recorded ("${String(rejected.rejectionNote)}") and who rejected it. "Waiting for you" keeps the plan still waiting.`);

  // A plan that needs an update: another client commits to an entity of the plan.
  const vox = [{ op: 'track.set_gain', trackId: 'trk_voxlead', gainMilliDb: -1000 }, { op: 'track.set_solo', trackId: 'trk_voxlead', solo: false }];
  const voxHash = await submit(client, vox);
  await expect(page.getByTestId('plan-card')).toHaveAttribute('data-plan', hash8(voxHash));
  await watcher.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_voxlead', gainMilliDb: 500 }] });
  await expect(page.getByTestId(`plan-state-${hash8(voxHash)}`)).toHaveAttribute('data-status', 'needsUpdate');
  await expect(page.getByTestId('plan-stale-reasons')).toBeVisible();
  await expect(page.getByTestId('plan-redo')).toBeVisible();
  await expect(page.getByTestId('plan-approve-apply')).toHaveCount(0);
  await scrollTo('plan-review');
  await shoot(
    page,
    'Plan stale error',
    `A third plan (${hash8(voxHash)}) needs an update since another client set the Vox Lead volume: its badge reads "Needs update", the notice says what changed in dB ("Vox Lead: volume was ${formatMilliDb(1500)}, now ${formatMilliDb(500)}"), the changes have no boxes, and the actions are Reject... and "Ask ux-tour to redo it" (an agent.request naming the plan and what changed); nothing to hear and nothing to apply.`,
  );

  // ---- 7. The engine dies: the window while the shell waits to restart it.
  const pid = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
  watcher.close();
  watcher = null;
  await scrollTop();
  process.kill(pid!);
  await expect(page.getByTestId('status')).not.toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('connection-banner')).toBeVisible();
  await expect(page.getByTestId('zone-project')).toHaveAttribute('data-offline', 'true');
  const down = await page.getByTestId('status').textContent();
  await shoot(
    page,
    'Engine disconnected',
    `The engine process was killed; status "${down}" while the shell waits ${RESTART_MS / 1000} s to restart it. A full-width banner under the top bar says the audio engine stopped responding, counts down to the next try with Retry now and Details, and says whether anything may be lost; the agent row reads "No AI assistant connected" (the agents are forgotten with the engine) and the "ask the agent" box is disabled with its reason; the four zones are dimmed and inert, so no control can send a request (the top bar's zone buttons and the status bar stay live).`,
  );
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: RESTART_MS + 30_000 });
  // The toast is shot while it shows (it dismisses itself after a few seconds).
  const toast = page.getByTestId('toast');
  await expect(toast).toBeVisible();
  await expect(page.getByTestId('about-track-count')).not.toHaveText('');
  await expect(page.getByTestId('connection-banner')).toHaveCount(0);
  const toastText = await toast.getByTestId('toast-message').textContent();
  await painted(page);
  await expect(toast).toBeVisible();
  await shoot(
    page,
    'Engine reconnected',
    `The shell restarted the engine on the same bundle and the renderer reconnected to a new session. The banner is gone, the zones are live again, the clip selection is cleared, and a done message at the project zone's lower edge says the engine is back, with no revision number ("${toastText}"). The new engine has no agent yet: the agent row reads "No AI assistant connected" and the "ask the agent" box at the tab's foot is disabled, its tooltip giving the reason, until state 26 connects an agent.`,
  );

  // ---- 25 (m5-ui-edit-basics; 23 and 24 are m5-ui-loop-click's): the
  // Keys clip zoomed to with Shift+E, split at the cursor with Alt+X, both
  // pieces selected (click, Shift-click) and duplicated with Ctrl+D.
  await expect(toast).toBeHidden({ timeout: 30_000 });
  await waveformsDrawn();
  const editor = await engineClient(page);
  const keysBox = await canvasBox();
  const keysAt = await clipRect('clp_06_keys');
  await page.mouse.click(keysBox.x + Math.max(0, keysAt.x) + 20, keysBox.y + keysAt.y + keysAt.height / 2);
  await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_06_keys');
  await page.keyboard.press('Shift+KeyE');
  const viewWidth = (await timeline<{ width: number }>('view')).width;
  await expect.poll(async () => (await clipRect('clp_06_keys')).width).toBeLessThan(viewWidth);
  const keys = await clipRect('clp_06_keys');
  const keysView = await timeline<{ framesPerPixel: number; scrollFrames: string }>('view');
  const cut = BigInt(keysView.scrollFrames) + BigInt(Math.round((keys.x + keys.width / 2) * keysView.framesPerPixel));
  await editor.call('transport.locate', { frames: cut.toString() });
  await expect.poll(async () => Math.abs(((await timeline<number | null>('cursorX')) ?? -100) - (keys.x + keys.width / 2))).toBeLessThan(2);
  const clipsBefore = Number(await page.getByTestId('clip-count').textContent());
  await page.keyboard.press('Alt+KeyX');
  await expect(page.getByTestId('clip-count')).toHaveText(String(clipsBefore + 1));
  await expect.poll(async () => (await timeline<Rect[]>('clips')).filter((r) => r.trackId === 'trk_keys').length).toBeGreaterThan(1);
  const right = (await timeline<Rect[]>('clips')).find((r) => r.trackId === 'trk_keys' && BigInt(r.position) === cut)!;
  await page.keyboard.down('Shift');
  await page.mouse.click(keysBox.x + right.x + right.width / 2, keysBox.y + right.y + right.height / 2);
  await page.keyboard.up('Shift');
  await page.keyboard.press('ControlOrMeta+KeyD');
  await expect(page.getByTestId('clip-count')).toHaveText(String(clipsBefore + 3));
  await page.keyboard.press('Shift+KeyF');
  await waveformsDrawn();
  editor.close();
  await shoot(
    page,
    'Clip split and duplicated',
    'The Keys clip split at the project cursor with Alt+X (its two pieces play the same audio as before: the right one continues in the file where the left one ends), then both pieces selected (click, Shift-click) and duplicated with Ctrl+D: the copies land directly after them on the same lane, as one unit. Each edit was one revision. Zoomed full (Shift+F) to show the whole session; the selected clips carry their fade handles and the info line ends with Fade In and Fade Out (0 ms) of the primary one.',
    { number: 25 },
  );

  // ---- 23 and 24 (m5-ui-loop-click; numbered explicitly, written after 25).
  // 23: a locator range drawn in the ruler's upper half over bars 2 to 4 of
  // the zoomed-full view and cycle turned on with the cycle button.
  const loopView = await timeline<{ framesPerPixel: number; scrollFrames: string }>('view');
  const loopBox = await canvasBox();
  const barX = (bar: number) => (2 * (bar - 1) * RATE - Number(loopView.scrollFrames)) / loopView.framesPerPixel;
  await page.mouse.move(loopBox.x + barX(2), loopBox.y + RULER_UPPER / 2);
  await page.mouse.down();
  await page.mouse.move(loopBox.x + barX(4), loopBox.y + RULER_UPPER / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('locator-left')).not.toHaveText('–.–');
  await page.getByTestId('transport-cycle').click();
  await expect(page.getByTestId('transport-cycle')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await timeline<{ cycle: boolean } | null>('locatorBand'))?.cycle).toBe(true);
  const locatorText = await page.getByTestId('display-locators-value').textContent();
  await shoot(
    page,
    'Locators set, cycle on',
    `A locator range drawn by dragging in the ruler's upper half (one session.set_locators on release, snapped to the grid), then cycle turned on with the cycle button between go to start and stop. The band is light with its L and R flags, the lanes under the range are tinted, the cycle button is lit, and the locator display in the top bar reads ${locatorText}.`,
    { number: 23 },
  );
  // 24: the metronome on (its button after the displays).
  await page.getByTestId('transport-metronome').click();
  await expect(page.getByTestId('transport-metronome')).toHaveAttribute('aria-pressed', 'true');
  await shoot(
    page,
    'Metronome on',
    'The metronome turned on with its button (transport.set_click; C does the same, a right-click on it gives its level): the button is lit. The click is generated from the tempo map and added to the device output after the master meter; nothing else in the window changes.',
    { number: 24 },
  );

  // ---- 31 (m5b-ui-media; the Pool's state until the Media tab replaced it,
  // UI redesign 10.11, 8): the Media tab with imported files, opened with
  // Ctrl+P (Cmd+P on macOS). The mockup draws the tab but not its content, so
  // the review reads this state alone.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+KeyP');
  await expect(page.getByTestId('media-tab')).toBeVisible();
  const mediaItems = await page.locator('[data-testid^="media-row-"]').count();
  await shoot(
    page,
    'Media tab with imported files',
    `The right zone's Media tab (UR-5), opened with Ctrl+P (Cmd+P on macOS; the event display's context menu opens it too): the session's ${mediaItems} imported files by name with their length, channels, sample rate and use count, a search field and Import (the shell's file dialog). A row drags to the event display to place a clip, a double-click renames it, and Remove is enabled only for media no clip uses. Files dropped from the desktop on the event display import and land at the drop position.`,
    { number: 31 },
  );
  await page.getByTestId('tab-right-plans').click();
  await expect(page.getByTestId('media-tab')).toBeHidden();

  // ---- 32 (m5b-ui-edit-more; UI redesign 3.2): the two pieces of the Keys
  // clip split at 25 glued again with the Glue tool (4; a click on a selected
  // piece joins the selection's run in one revision), then the snap type menu
  // open from the snap field's chevron. The mockup has no such menu, so the
  // review reads this state alone.
  await waveformsDrawn();
  const glueBox = await canvasBox();
  const leftPiece = await clipRect('clp_06_keys');
  const rightPiece = (await timeline<Rect[]>('clips')).find((r) => r.trackId === 'trk_keys' && BigInt(r.position) === cut)!;
  await page.mouse.click(glueBox.x + leftPiece.x + leftPiece.width / 2, glueBox.y + leftPiece.y + leftPiece.height / 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(glueBox.x + rightPiece.x + rightPiece.width / 2, glueBox.y + rightPiece.y + rightPiece.height / 2);
  await page.keyboard.up('Shift');
  const clipsBeforeGlue = Number(await page.getByTestId('clip-count').textContent());
  await page.keyboard.press('Digit4');
  await expect(page.getByTestId('tool-glue')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(glueBox.x + leftPiece.x + leftPiece.width / 2, glueBox.y + leftPiece.y + leftPiece.height / 2);
  await expect(page.getByTestId('clip-count')).toHaveText(String(clipsBeforeGlue - 1));
  await expect.poll(async () => (await clipRect('clp_06_keys')).width).toBeGreaterThan(leftPiece.width);
  await page.getByTestId('snap-type').click();
  await expect(page.getByTestId('snap-type-menu')).toBeVisible();
  await shoot(
    page,
    'Pieces glued, snap type menu open',
    'The Keys clip\'s two pieces (split at the cursor in state 25) selected and glued with the Glue tool (key 4, lit in the toolbar): one clip.remove and one clip.trim in one revision, so the clip is whole again with its fades and volume (its fade handles at the upper corners, the info line\'s Fade In and Fade Out at 0 ms). The snap type menu is open under the snap field\'s chevron: Grid (checked), Grid Relative, Events (magnetic to the other clips\' starts and ends) and Magnetic Cursor. The mockup does not show this menu.',
    { number: 32 },
  );
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('snap-type-menu')).toHaveCount(0);
  await page.keyboard.press('Digit1');
  await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');

  // ---- 26 and 27 (m5b-ui-ghosts; UI redesign 4.2, 5.2): a plan's ghosts in
  // the event display and on the MixConsole.
  const ghostPlan = [
    { op: 'track.add', trackId: 'trk_strings', name: 'Strings', channels: 2 },
    { op: 'clip.place', clipId: 'clp_ghost_strings', trackId: 'trk_strings', mediaId: 'med_keys', position: { domain: 'audio', value: String(RATE) }, sourceStart: '0', length: String(2 * RATE) },
    { op: 'clip.move', clipId: 'clp_01_kick', position: { domain: 'audio', value: String(RATE / 2) } },
    { op: 'track.set_gain', trackId: 'trk_bass', gainMilliDb: -1000 },
    { op: 'track.set_pan', trackId: 'trk_keys', pan: 3000 },
    { op: 'track.set_mute', trackId: 'trk_kick', mute: true },
  ];
  // The engine restarted at 21: a new agent connection.
  const ghostHash = await submit(await agent(), ghostPlan);
  await expect(page.getByTestId('plan-card')).toHaveAttribute('data-plan', hash8(ghostHash));
  await expect(page.locator('[data-part="proposal-pill"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannGhosts?: { list(): unknown[] } }).__siannGhosts?.list().length ?? 0)).toBe(ghostPlan.length);
  await page.keyboard.press('Shift+KeyF');
  await waveformsDrawn();
  await shoot(
    page,
    'Ghosts in the event display',
    `A 6-step plan (${hash8(ghostHash)}) selected: its ghosts on the event display's content layer in the agent violet, dashed and hatched, each with its step number: the proposed Strings track as a hatched lane under the last one with a dashed header, a ghost clip with its waveform placed on it, the first Kick clip moved half a second earlier (its original at 38 %, the ghost at the new place, an arrow between them), and in the headers the Bass gain with both values and the dashed ring on Kick's M. The toolbar's pill names the plan; Ctrl+Alt+G hides the ghosts.`,
    { number: 26 },
  );
  await page.getByTestId('step-3').hover();
  await shoot(
    page,
    'Ghosts on the MixConsole',
    'The same plan on the MixConsole, the pointer on step 4 (Bass gain): its ghosts outlined; the Bass strip\'s ghost cap joined to the real cap with its step badge and both values in the readout, the violet tick on the Keys pan knob with the new value, the dashed ring on Kick\'s M with its badge, and the dashed Strings strip labelled NEW · STEP 1 before the master, its insert row empty.',
    { number: 27 },
  );

  // ---- 28 (m5b-ui-audition; UI redesign 4.3, 4.5 C5; m5c-ui-plans): the
  // same plan heard with B: its clip and track ghosts solid in the event display, the
  // frame and the banner, and a structural control disabled with its reason.
  await page.mouse.move(0, 0);
  await page.getByTestId('plan-listen-b').click();
  await expect(page.getByTestId('audition-banner')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannGhosts?: { list(): Array<{ mode?: string }> } }).__siannGhosts?.list().filter((g) => g.mode === 'solid').length ?? 0)).toBeGreaterThanOrEqual(ghostPlan.length);
  await expect(page.getByTestId('tool-split')).toBeDisabled();
  await page.getByTestId('tool-split').hover();
  await waveformsDrawn();
  await shoot(
    page,
    'Hearing a proposal with clip and track ghosts',
    `The 6-step plan (${hash8(ghostHash)}) heard with B (a preview; m5c-ui-plans): the 2 px violet frame, the banner naming it, and its ghosts solid in the event display (the Strings lane, unhatched, and its placed clip; the moved Kick clip, its original now main's place as a faint outline), on the headers and the MixConsole (the Strings header and strip unhatched, the Bass cap solid with the real cap as a faint outline; Kick's M and the Keys knob solid, the real value the control itself), what is playing. Structural edits are disabled while the plan is heard: the Split tool, under the pointer, is dimmed and its tooltip gives the reason (the tooltip is the system's and is not in the capture); the fader and pan stay live and go to the side heard. The mockup has no hearing state: this state is the app's alone.`,
    { number: 28 },
  );
  // Stop listening (A), so what follows is as before.
  await page.getByTestId('banner-hear-main').click();
  await expect(page.getByTestId('audition-banner')).toHaveCount(0);
  // ---- 40 (m5b-ui-meter): the Meter tab while playing: the master's meters
  // with peak hold, its peak value, momentary, short-term and integrated
  // loudness and the reset; the top bar's DSP load and the master strip's LUFS-S.
  await page.getByTestId('tab-right-meter').click();
  await expect(page.getByTestId('meter-panel')).toBeVisible();
  await page.getByTestId('transport-play').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('loudness-integrated')).toHaveText(/^[-+]?\d+\.\d$/, { timeout: 15_000 });
  await expect(page.getByTestId('strip-master-lufs')).toHaveText(/^[-+]?\d+\.\d$/);
  await expect(page.locator('[data-part="dsp-load"] .num')).toHaveText(/^\d+%$/);
  await shoot(
    page,
    'Meter tab while playing',
    `The right zone's Meter tab while the session plays (m5b-ui-meter): the master's two channel meters with their hold lines, the peak value (${await page.getByTestId('meter-panel-peak').locator('.num').textContent()}), momentary ${await page.getByTestId('loudness-momentary').textContent()}, short-term ${await page.getByTestId('loudness-short-term').textContent()} and integrated ${await page.getByTestId('loudness-integrated').textContent()} LUFS, and Reset for the integrated value; the master strip reads LUFS-S ${await page.getByTestId('strip-master-lufs').textContent()} and the top bar's DSP load ${await page.locator('[data-part="dsp-load"] .num').textContent()} (the fake device's load).`,
    { number: 40 },
  );
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('tab-right-plans').click();

  // ---- 41 (m5b-ui-plan-metadata): a titled plan with its intent, the agent
  // row connected. The tour's MCP client keeps its name (ux-tour).
  const titledClient = await agent();
  const titled = await titledClient.tool('submit_plan', {
    steps: [
      { op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -6000 },
      { op: 'track.set_pan', trackId: 'trk_keys', pan: -2000 },
    ],
    title: 'Lift the chorus',
    intent: 'Bring the backing vocals forward and narrow the keys so the lead vocal sits on top.',
  });
  await selectPlan(page, titled.hash as string);
  await expect(page.locator('[data-part="plan-title"]')).toHaveText('Lift the chorus');
  await expect(page.locator('[data-part="agent-row"] b')).toHaveText('ux-tour');
  await scrollTo('plan-review');
  await shoot(
    page,
    'Titled plan with intent',
    `An MCP agent (clientInfo.name "ux-tour") submitted a plan with a title and an intent (${hash8(titled.hash as string)}): the agent row heads the Plans tab with the agent's name, MCP and "connected · submitted a plan" (the time in its tooltip); the card leads with the title "Lift the chorus" and the intent under it, then "by ux-tour · <time> · N changes"; the toast named the plan by its title.`,
    { number: 41 },
  );

  // ---- 42 (m5b-ui-composer): a request sent from the "ask the agent" box,
  // taken by the agent and answered by a plan; the row reads answered and the
  // card shows the plan it led to.
  const composerField = page.locator('[data-part="composer"] textarea');
  await expect(composerField).toBeEnabled();
  await composerField.click();
  await page.keyboard.type('Bring the backing vocals up a little');
  await page.keyboard.press('Enter');
  await expect(composerField).toHaveValue('');
  const asked = (await titledClient.tool('next_request', { waitMs: 0 })).request as { id: string; text: string };
  const answeredPlan = await titledClient.tool('submit_plan', {
    steps: [{ op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -4500 }],
    title: 'Backing vocals up',
    request: asked.id,
  });
  await expect(page.getByTestId(`request-${asked.id}`)).toHaveAttribute('data-state', 'answered');
  await expect(page.getByTestId('plan-card')).toHaveAttribute('data-plan', hash8(answeredPlan.hash as string));
  await scrollTo('plan-review');
  await shoot(
    page,
    'Request answered by a plan',
    `A request typed in the "ask the agent" box at the foot of the Plans tab ("${asked.text}") and sent with Enter: the agent took it with next_request and answered it with a plan (${hash8(answeredPlan.hash as string)}, submit_plan with the request). Above the box the request's row reads answered, with its dismiss control; the card shows the plan the request led to, waiting for you: nothing changed in the session until it is applied.`,
    { number: 42 },
  );

  // ---- 43 (m5b-ui-notepad; UI redesign 3.4): the Inspector's Notepad
  // section open with text. The text is a draft, discarded afterwards with
  // Escape, so no revision is added and the later states keep their heads;
  // the section is closed again, as every earlier state shows it.
  const notepad = page.locator('[data-part="inspector-notepad"]');
  if ((await notepad.count()) === 0) {
    await page.getByTestId('track-header-trk_voxlead').locator('.name').click();
    await expect(page.getByTestId('track-header-trk_voxlead')).toHaveAttribute('aria-selected', 'true');
  }
  await expect(notepad).toHaveClass(/\bshut\b/);
  await notepad.getByRole('button').click();
  await expect(notepad).not.toHaveClass(/\bshut\b/);
  const notepadText = page.getByTestId('notepad-text');
  await notepadText.click();
  await page.keyboard.type('Double the chorus vocal at bar 17.\nBreath before the bridge: keep it.');
  await shoot(
    page,
    'Notepad open with text',
    `The Inspector's Notepad section (sec('Notepad',''), m5b-ui-notepad), opened by a click on its head (shut by default, as every earlier state shows it; kept in siann.layout.v1), with text typed into its text area for ${await page.getByTestId('inspector-track').textContent()}. Leaving the area or Ctrl+Enter commits one track.set_notes (one revision, one undo); Escape discards the draft. While the area has the focus no command key but the focus keys runs, so typing m does not mute. The mockup draws the section shut only: the open state is the app's, built from the shared .sec and .sec-b rules.`,
    { number: 43 },
  );
  await page.keyboard.press('Escape');
  await expect(notepadText).toHaveValue(/^(?!Double the chorus)/);
  await notepad.getByRole('button').click();
  await expect(notepad).toHaveClass(/\bshut\b/);
  await composerField.click();

  // ---- 34 (m5b-ui-inserts-master; UI redesign 3.4): an insert rack with a
  // plugin, and the picker open from an empty slot.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mixer-strip-trk_voxlead').locator('.slot:not(.empty)')).toHaveCount(1);
  await page.getByTestId('mixer-strip-trk_bass').locator('.slot.empty').first().click();
  await expect(page.getByTestId('plugin-picker')).toBeVisible();
  await expect(page.getByTestId('picker-install').first()).toBeVisible();
  const installs = await page.getByTestId('picker-install').count();
  await shoot(
    page,
    'Insert rack and plugin picker',
    `Vox Lead's insert rack holds the SIANN Test Plugin (the mix-ai mockup's inserts-a slot: the dot bypasses it, a double-click or Enter opens its editor, a right-click or Shift+F10 its menu, Delete removes it) above one empty + slot; a click on an empty slot of Bass opened the plugin picker at that slot (m5c-ui-inserts): "Insert on Bass · slot 1", the search field with the focus, the ${installs} installs of plugin.registry under All plugins (Recently used comes first once one was inserted), each with its format or "First use: needs your permission", and the key hints. Enter inserts the active row at the end of the chain as one revision and opens its editor; an install not yet allowed asks first, naming the file. Esc closes it. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/inserts-a.png.`,
    { number: 34 },
  );
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plugin-picker')).toBeHidden();

  // ---- 35 and 36 (m5b-ui-recording; UI redesign 3.1, 3.5; 10.11, 16 and 17):
  // the fake device with its input (its outputs loop back), Vox Lead on Mono
  // In 1 and armed, a recording in progress; then the record options panel
  // with punch in and out and a one-bar count-in.
  const recorder = await engineClient(page);
  await recorder.call('engine.select_device', { id: 'fake', inputId: 'fake' });
  await expect.poll(async () => ((await recorder.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await recorder.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_voxlead', input: { port: 0, channels: 1 } }] });
  await page.getByTestId('track-record-trk_voxlead').click();
  await expect(page.getByTestId('track-record-trk_voxlead')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(async () => page.evaluate(() => ((window as unknown as { __siannTimeline?: { recordingClips(): Array<{ columns: number }> } }).__siannTimeline?.recordingClips() ?? []).filter((c) => c.columns > 4).length), { timeout: 20_000 })
    .toBe(1);
  await shoot(
    page,
    'Recording in progress',
    'Vox Lead armed (its record enable lit on the header, the strip and the Inspector, whose In row reads Mono In 1) and Record pressed: a red clip grows on its lane from the take\'s first frame to the playhead with the live waveform of its input meter (input:trk_voxlead), drawn on the overlay at display rate with no React commit; the header and strip meters of the armed track read its input. The fake device\'s input is the loopback of what plays.',
    { number: 35 },
  );
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('transport-record').click({ button: 'right' });
  const options = page.getByTestId('record-options');
  await expect(options).toBeVisible();
  // The box shows the engine's state, so it turns once the answer is in.
  await options.getByTestId('record-option-punch-in').click();
  await expect(options.getByTestId('record-option-punch-in')).toBeChecked();
  // The box shows the engine's state, so it turns once the answer is in.
  await options.getByTestId('record-option-punch-out').click();
  await expect(options.getByTestId('record-option-punch-out')).toBeChecked();
  // The box shows the engine's state, so it turns once the answer is in.
  await options.getByTestId('record-option-count-in').click();
  await expect(options.getByTestId('record-option-count-in')).toBeChecked();
  await expect.poll(async () => (await recorder.call('engine.status')).punch).toEqual({ in: true, out: true });
  await expect.poll(async () => ((await recorder.call('engine.status')).countIn as { enabled: boolean }).enabled).toBe(true);
  await shoot(
    page,
    'Punch and count-in on',
    'A right-click on Record opened the record options panel (app-only, styled in shell.css on existing tokens; UI redesign 10.11, 17): punch in and punch out at the locators (I and O), pre-roll and count-in with their bar counts (1 to 8), each showing the engine\'s state from transport.changed; Record\'s tooltip names the options that are on. The mockup draws no such panel, so the review reads this state alone.',
    { number: 36 },
  );
  await page.keyboard.press('Escape');

  // ---- 33 (m5b-ui-fades; UI redesign 3.2, "Clip handles" and "How a fade is
  // drawn"; numbered explicitly, written after 36): the Keys clip zoomed to and
  // selected with a linear fade in of an eighth of its length and an equal
  // power fade out of a quarter, set as one clip.set_fade.
  await page.keyboard.press('Shift+KeyF');
  await waveformsDrawn();
  const fadeBox = await canvasBox();
  const fadeKeys = await clipRect('clp_06_keys');
  await page.mouse.click(fadeBox.x + Math.max(0, fadeKeys.x) + 20, fadeBox.y + fadeKeys.y + fadeKeys.height / 2);
  await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_06_keys');
  await page.keyboard.press('Shift+KeyE');
  const keysLength = BigInt(fadeKeys.length);
  await recorder.call('command.execute', {
    commands: [{ op: 'clip.set_fade', clipId: 'clp_06_keys', fadeIn: { length: String(keysLength / 8n), curve: 'linear' }, fadeOut: { length: String(keysLength / 4n), curve: 'equal_power' } }],
  });
  const fadeMs = (frames: bigint) => `${(frames * 1000n * 2n + BigInt(RATE)) / (2n * BigInt(RATE))} ms`;
  await expect(page.getByTestId('info-fade-in')).toHaveText(fadeMs(keysLength / 8n));
  await expect(page.getByTestId('info-fade-out')).toHaveText(fadeMs(keysLength / 4n));
  await waveformsDrawn();
  await painted(page);
  await shoot(
    page,
    'Clip with fades',
    `The Keys clip selected with a linear fade in (${fadeMs(keysLength / 8n)}) and an equal power fade out (${fadeMs(keysLength / 4n)}), one clip.set_fade: each fade is drawn as draw() draws it, the --bg-0-a550 shade between the real gain curve and the top edge below the title strip and a 1 px --select line, at its real length, with the waveform scaled by the gain; the 8 x 6 px --select triangles at the fades' ends are the handles (drag: the length, snapped, Ctrl unsnapped; double-click: linear or equal power). The info line ends with Fade In and Fade Out in whole milliseconds, typed values in ms.`,
    { number: 33 },
  );

  // ---- 44 and 45 (m5b-ui-editor-channel; UI redesign 2.1, 5.2, UR-18): the
  // selected Keys clip in the lower zone's Editor tab (Return on the project
  // zone with a clip selected is editor.open), then the Channel zone open on
  // its track. The mockup draws the tab's label and the zone button only.
  await page.getByTestId('zone-project').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tab-lower-editor')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('editor')).toHaveAttribute('data-clip', 'clp_06_keys');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannEditor?: { columns(): number } }).__siannEditor?.columns() ?? 0)).toBeGreaterThan(0);
  await shoot(
    page,
    'Editor tab with a clip',
    'Return on the project zone with the Keys clip selected (editor.open; a double-click on a clip\'s body does the same): the lower zone on its Editor tab, the sample editor of the selected clip. Its ruler reads the session\'s bars; the whole source\'s waveform is drawn from the peak pyramid, the part outside the clip\'s range dimmed and the range\'s ends as 1 px lines; the volume control is the clip\'s. Dragging an end resizes the clip and the volume control sets its gain, with the event display\'s snap and modifiers, one revision each; H and G zoom it while the lower zone has the focus. App-only content: the mockup draws the tab\'s label only.',
    { number: 44 },
  );
  await page.getByTestId('zone-button-channel').click();
  await expect(page.getByTestId('zone-channel')).toBeVisible();
  // channel-a's column (.cz), no longer a mixer strip (m5c-ui-channel-inspector).
  await expect(page.getByTestId('zone-channel').locator('.cz')).toHaveCount(1);
  // The zone's opening animates the columns: the editor has followed the last size and drawn at it.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const hooks = (window as unknown as { __siannEditor?: { view(): { width: number } } }).__siannEditor;
        const el = document.querySelector<HTMLElement>('[data-testid="editor"]');
        return hooks !== undefined && el !== null && hooks.view().width === Math.max(1, Math.round(el.clientWidth));
      }),
    )
    .toBe(true);
  // ...and has stopped redrawing: two animation frames draw nothing more.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const hooks = (window as unknown as { __siannEditor?: { contentDraws(): number } }).__siannEditor;
        const before = hooks?.contentDraws() ?? -1;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        return before === (hooks?.contentDraws() ?? -2);
      }),
    )
    .toBe(true);
  await shoot(
    page,
    'Channel zone open',
    'The first zone button (or Ctrl+Alt+C) shows the Channel zone at the window\'s left edge, left of the Inspector, 96 px: one full MixConsole strip of the selected track (the one the Inspector shows), the strip component of the MixConsole with its controls, gestures and meter; its e is lit (Ctrl+Alt+C, e again or the Inspector\'s e hide it). Its boundary with the Inspector is a divider (80 to 160 px). App-only content: the mockup draws the zone button only.',
    { number: 45 },
  );
  await page.getByTestId('zone-button-channel').click();
  await expect(page.getByTestId('zone-channel')).toBeHidden();
  await page.getByTestId('tab-lower-mixconsole').click();

  // ---- 37 (m5b-ui-markers; UI redesign 3.2, "Marker track"; numbered
  // explicitly, written after 33): two position markers and a cycle marker on
  // the marker track, added by another connection, then removed again so the
  // later launches are as before.
  const bar = (n: number) => String(Math.round(((n - 1) * 4 * 60 * RATE) / 120));
  await recorder.call('command.execute', {
    commands: [
      { op: 'marker.add', markerId: 'mk_tour_verse', position: bar(1), name: 'Verse' },
      { op: 'marker.add', markerId: 'mk_tour_chorus', position: bar(3), name: 'Chorus' },
      { op: 'marker.add', markerId: 'mk_tour_loop', position: bar(2), length: String(Number(bar(3)) - Number(bar(2))), name: 'Fill' },
    ],
  });
  await expect
    .poll(async () => page.evaluate(() => ((window as unknown as { __siannTimeline?: { markers(): unknown[] } }).__siannTimeline?.markers() ?? []).length))
    .toBe(3);
  await painted(page);
  await shoot(
    page,
    'Marker track with markers',
    'The marker track (m5b-ui-markers) under the ruler, as draw() draws it: position markers 1 Verse and 2 Chorus as numbered flags (the 2 px bar, the 14 % tint to the next marker or the end of the last clip, the label "N  name") and cycle marker 1 Fill as a tinted range with a bar at each end; each marker\'s colour is a track-palette token by the hash of its id. Insert adds a position marker at the cursor, Alt-click one on the track, Ctrl-drag on empty space a cycle marker; Shift+3..9 and Num 3..9 go to position markers 3 to 9, Shift+N / Shift+B to the next and previous marker. The head beside it is the mockup\'s .mk with the flag icon and "Markers".',
    { number: 37 },
  );
  await recorder.call('command.execute', {
    commands: ['mk_tour_verse', 'mk_tour_chorus', 'mk_tour_loop'].map((markerId) => ({ op: 'marker.remove', markerId })),
  });
  recorder.close();
  // ---- 38 (m5b-ui-sends-buses; UI redesign 3.4; 10.11, 25; numbered
  // explicitly): a bus strip after the tracks' strips, and Vox Lead's send to
  // it in the Sends rack and in the Inspector's Sends section.
  const mixing = await engineClient(page);
  await mixing.call('command.execute', {
    commands: [
      { op: 'bus.add', busId: 'bus_tour', name: 'Verb' },
      { op: 'send.add', sendId: 'snd_tour', trackId: 'trk_voxlead', busId: 'bus_tour', levelMilliDb: -6000, pre: false },
    ],
  });
  mixing.close();
  await expect(page.getByTestId('mixer-strip-bus-bus_tour')).toBeVisible();
  await page.locator('[data-part="mixer-racks"]').getByTestId('rack-sends').click();
  await expect(page.getByTestId('send-snd_tour')).toBeVisible();
  await page.getByTestId('track-header-trk_voxlead').click({ position: { x: 30, y: 30 } });
  await expect(page.locator('[data-part="inspector-sends"] .islot:not(.empty)')).toHaveCount(1);
  await scrollTo('mixer');
  await shoot(
    page,
    'Bus strip and send slot',
    'A bus (Verb, bus.add) has its strip after the tracks\' strips and before the master, with the track strip\'s controls: pan, M and S, the fader to +6 dB on bus:<id> with its meter, the level and peak values and its name tag, the mix-ai mockup\'s dark tag with the bar in the palette colour of its id (m5c-ui-sends); its e and record boxes stay empty. The Sends switch is lit beside Inserts (two racks at most, m5c-ui-mixconsole): each track strip shows its insert rack, then its sends rack, Vox Lead\'s holding one send slot to Verb, sends-a\'s slot (m5c-ui-sends): the on dot, the bus name as the level control with its fill, and the value -6.0 always shown (pre and post, 0 dB and Remove are in its menu), above one empty + slot that opens the send menu; a bus\'s Sends rack is an empty box. The Add Bus button stands before the master. The Inspector\'s Sends section lists the same send and "+ Add send", open where the mockup draws it shut. App-only parts: the review reads them by eye.',
    { number: 38 },
  );
  // Sends pressed again turns it off: Inserts alone, as before.
  await page.locator('[data-part="mixer-racks"]').getByTestId('rack-sends').click();

  // ---- 39 (m5b-ui-keymap; UI redesign 3.6, UR-11; numbered explicitly):
  // Help > Key Commands, the read-only list of every command with its keys
  // by category. The mockup draws no such dialog: the review reads it alone.
  await expect(async () => {
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('help.keyCommands')?.click());
    await expect(page.getByTestId('key-commands')).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(page.getByTestId('key-commands-search')).toBeFocused();
  await shoot(
    page,
    'Key Commands',
    'Help > Key Commands: every command of the Cubase preset once, grouped by category (Transport, Markers, Tools, Edit, Track, Zoom, Navigate, Zones and windows, File, Plans), each row the command\'s name from the catalogs and its keys written for the platform (Ctrl+Alt+L, Num 0; a command Cubase gives no key, such as Glue or Add Bus, has an empty key cell), under a search field that narrows the list by name or key. Read-only: rebinding is the key-command editor of phase 3. App-only state: the mockup has no such dialog. The application menu (File, Edit, Project, Transport, Studio, Window, Help) and the tooltips read their keys from the same table in every state.',
    { number: 39 },
  );
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('key-commands')).toBeHidden();


  // ---- 29 and 30 (m5b-ui-project): the start view, on a launch of its own
  // without SIANN_SESSION_DIR and with a recent list whose last bundle is
  // gone, then Studio Setup from the Studio menu. The mockup draws neither:
  // the review reads these states alone.
  await app!.close();
  app = undefined;
  const projectData = path.join(scratch, 'user-data-projects');
  fs.mkdirSync(projectData, { recursive: true });
  fs.writeFileSync(
    path.join(projectData, 'recent-projects.json'),
    JSON.stringify({ schema: 'siann.recent.v2', recent: [{ path: path.join(scratch, 'Deleted song.siann'), openedAt: new Date(Date.now() - 600_000).toISOString() }, { path: bundle, openedAt: new Date(Date.now() - 86_400_000).toISOString() }] }),
  );
  const projectsDir = path.join(scratch, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const projectEnv: Record<string, string | undefined> = {
    ...process.env,
    SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
    SIANN_USER_DATA: projectData,
    SIANN_PROJECTS_DIR: projectsDir,
    SIANN_SHELL_BACKOFF_MS: '50',
    SIANN_SHELL_TEST: '1',
    SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake']),
  };
  delete projectEnv.SIANN_SESSION_DIR;
  app = await launchElectron({ args: [MAIN], languages: LANGUAGES, cwd: APP_DIR, env: projectEnv });
  page = await app.firstWindow();
  await resize(WIDE);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('start-view')).toBeVisible();
  await expect(page.getByTestId('start-recent-1')).toBeVisible();
  await shoot(
    page,
    'Start view',
    'A launch whose last bundle was deleted (no SIANN_SESSION_DIR): the engine runs on a scratch bundle in user data, never listed as recent, and the start view over the zones has the new project form (name, place, tempo; the name field focused with "Untitled Project 1" and the path it will create) and the recent projects with when each was opened; the deleted one stays listed as "Folder not found" until Remove from list. The top bar has the brand and "No project open", no transport. Reference: arrange/shots/start-a.png (m5c-ui-start-projects).',
    { number: 29 },
  );
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
  await expect(page.getByTestId('setup-rate')).toBeVisible();
  await shoot(
    page,
    'Studio Setup',
    'Studio > Studio Setup on a computer with one kind of device (the test engine\'s fake device): no driver row, the output list and the input list by name, "Running" with its dot, and the sample rate (the same as the project\'s), the buffer size and the round trip latency as figures. The mockup is docs/superpowers/specs/2026-12-20-siann-ux-review/audio-setup/mockup.html.',
    { number: 30 },
  );
  await page.getByTestId('setup-close').click();
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: ${shots.filter((s) => s.file !== null).length} screenshots in ${OUT}`);
});

// The Cubase user's walkthrough (m5b-cubase-walkthrough): the steps of
// cubase-walkthrough.spec.ts, driven by the same helper in this tour's locale,
// shot from 46 on, each state with the criterion (B to G) it shows. The
// states 01 to 45 above are not touched; this test appends to their index.
test('Cubase walkthrough tour', async () => {
  test.setTimeout(600_000);
  fs.mkdirSync(OUT, { recursive: true });
  for (const old of fs.readdirSync(OUT).filter((f) => /^(4[6-9]|[5-9]\d)-.*\.png$/.test(f))) fs.rmSync(path.join(OUT, old));
  // Run on its own (a new worker), it keeps the earlier states of the index it finds.
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) {
    for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) {
      if (shot.file === null || parseInt(shot.file, 10) < 46) shots.push(shot);
    }
  }
  for (let i = shots.length - 1; i >= 0; i -= 1) if (shots[i]!.file !== null && parseInt(shots[i]!.file!, 10) >= 46) shots.splice(i, 1);
  const walkScratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-walk-'));
  let number = 46;
  const walk = new Walkthrough({
    scratch: walkScratch,
    languages: LANGUAGES,
    onState: async (p, state) => {
      await shoot(p, state.name, state.notes, { number, criterion: state.criterion });
      number += 1;
    },
  });
  try {
    await walk.launch();
    await walk.b();
    await walk.c();
    await walk.d();
    await walk.e();
    await walk.f();
    await walk.g();
  } finally {
    await walk.quit();
    fs.rmSync(walkScratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: walkthrough states 46 to ${number - 1} in ${OUT}`);
});

// The rest of the toolbox (m6a-ui-tools; UI redesign 3.2): states appended
// after the walkthrough's last, each naming its feature (no criterion; the
// walkthrough's are the usable release's). Every earlier state's toolbar shows
// the four new tools, which the earlier tests retake by running.
const TOOLS_FEATURE = 'm6a-ui-tools';

test('Tools tour (m6a-ui-tools)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  // Run on its own, it keeps the states before its own from the index it finds.
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== TOOLS_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(45, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-tools-'));
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('tool-mute')).toBeVisible();
    const hooks = <T,>(name: string, arg?: string) =>
      page.evaluate(
        ({ called, value }) => (window as unknown as { __siannTimeline: Record<string, (a?: string) => unknown> }).__siannTimeline[called]!(value),
        { called: name, value: arg },
      ) as Promise<T>;
    await expect.poll(async () => (await hooks<unknown[]>('clips')).length).toBeGreaterThan(1);
    const rects = await hooks<Array<{ clipId: string; trackId: string; x: number; y: number; width: number; height: number }>>('clips');
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    const lanes = [...new Set(rects.map((r) => r.y))].sort((a, b) => a - b);
    const first = rects.filter((r) => r.y === lanes[0]).sort((a, b) => a.x - b.x)[0]!;
    // Focus the project zone on empty space under the lanes, then key 2 and a range over the first two lanes.
    await page.mouse.click(canvas.x + 20, canvas.y + canvas.height - 10);
    await page.keyboard.press('Digit2');
    await expect(page.getByTestId('tool-range')).toHaveAttribute('aria-pressed', 'true');
    const x0 = Math.max(4, first.x + first.width / 4);
    await page.mouse.move(canvas.x + x0, canvas.y + lanes[0]! + 20);
    await page.mouse.down();
    await page.mouse.move(canvas.x + x0 + 160, canvas.y + (lanes[1] ?? lanes[0]!) + 20, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => hooks<unknown>('range')).not.toBeNull();
    await shoot(page, 'Tools: a range selected', 'Key 2 chooses the Range Selection tool (tool-2 on); a drag over two lanes selects a range of time, drawn as the rubber band (a --select outline over a 12 % fill). Split Range (Shift+X), Delete Time (Shift+Backspace), Cut Time (Ctrl+Shift+X), Insert Silence (Ctrl+Shift+E) and Crop act on it. App-only state: the mockup draws no range.', { number: next(), feature: TOOLS_FEATURE });
    shots.push({
      file: null,
      state: 'Tools: the Edit menu\'s range and mute items (not captured)',
      notes: 'Edit > Split Range, Crop, Delete Time, Cut Time, Insert Silence; Mute, Unmute, Toggle Mute: a native menu, which a page screenshot does not show.',
      feature: TOOLS_FEATURE,
    });
    // A muted clip: key 7 and a click on the first clip.
    await page.keyboard.press('Digit7');
    await expect(page.getByTestId('tool-mute')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(canvas.x + first.x + Math.min(30, first.width / 2), canvas.y + first.y + first.height / 2);
    await expect.poll(() => hooks<number | null>('clipAlpha', first.clipId)).toBe(0.5);
    await shoot(page, 'Tools: a muted clip', 'Key 7 chooses the Mute tool (tool-7 on); a click muted the first clip (one clip.set_mute), which is drawn at 50 %, as draw() draws a clip of a muted track.', { number: next(), feature: TOOLS_FEATURE });
    // The Zoom tool after a click: zoomed in one step about the pointer.
    await page.keyboard.press('Digit6');
    await expect(page.getByTestId('tool-zoom')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(canvas.x + canvas.width / 3, canvas.y + lanes[0]! + 20);
    await shoot(page, 'Tools: the Zoom tool', 'Key 6 chooses the Zoom tool (tool-6 on); a click zoomed in one step about the pointer, Alt-click zooms out and a drag zooms to the dragged range. It sends nothing.', { number: next(), feature: TOOLS_FEATURE });
    await app!.close();
    app = undefined;
    // The Play tool without an audio device: every open of the fake device fails.
    await launch(path.dirname(bundle), { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--fake-open-failures', '1000']) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('tool-play')).toBeDisabled();
    await page.getByTestId('tool-play').hover({ force: true });
    await shoot(page, 'Tools: the Play tool without a device', 'With no audio device the Play tool (tool-9) is disabled and its tooltip names the reason (UI redesign 3.0), as the transport\'s buttons are.', { number: next(), feature: TOOLS_FEATURE });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: tools states to ${number - 1} in ${OUT}`);
});

// Automation in the UI (m6a-ui-automation; UI redesign 3.2, 3.5): states
// appended after the tools tour's. Every earlier state shows the new R and W,
// the Automation section's head and tool 8, which the earlier tests retake.
const AUTOMATION_FEATURE = 'm6a-ui-automation';

test('Automation tour (m6a-ui-automation)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== AUTOMATION_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(49, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-automation-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('tool-draw')).toBeVisible();
    engine = await engineClient(page);
    // A quarter of a second apart: all five stand in the view.
    const points = [[0, -24000], [1, -6000], [2, -6000], [3, 3000], [4, -12000]].map(([quarter, value]) => ({ position: String((quarter! * RATE) / 4), value }));
    await engine.call('command.execute', { commands: [
      { op: 'automation.add_lane', laneId: 'lane_kick_gain', target: { ref: 'track:trk_kick', param: 'gain' }, points },
      { op: 'automation.add_lane', laneId: 'lane_kick_pan', target: { ref: 'track:trk_kick', param: 'pan' }, points: [{ position: '0', value: -5000 }, { position: String((3 * RATE) / 4), value: 5000 }], read: false },
    ] });
    await expect(page.getByTestId('track-read-trk_kick')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('track-header-trk_kick').locator('.name').click();
    await page.getByTestId('track-write-trk_kick').click();
    await expect(page.getByTestId('track-write-trk_kick')).toHaveAttribute('aria-pressed', 'true');
    await shoot(page, 'Automation: R and W lit', 'The first track has a reading volume lane, so its R is lit on the header, the strip and the Inspector; a click on W armed its volume and pan in Touch, so W is lit red on all three (app-only: the mockup draws no lit W). The other channels\' R is dimmed, since they have no lane.', { number: next(), feature: AUTOMATION_FEATURE });
    await page.getByTestId('inspector-automation-toggle').click();
    await expect(page.getByTestId('automation-mode')).toBeVisible();
    await page.getByTestId('automation-mode').scrollIntoViewIfNeeded();
    await shoot(page, 'Automation: the Automation section open', 'The Inspector\'s Automation section: Read at the right of its head, the write mode (Write, Touch, Latch) and the Trim switch, showing the selected track\'s armed mode. App-only body: the mockup draws the section shut.', { number: next(), feature: AUTOMATION_FEATURE });
    await page.getByTestId('track-lanes-trk_kick').click();
    await expect(page.locator('.lane-head')).toHaveCount(2);
    await shoot(page, 'Automation: a track\'s lanes open', 'The arrow at the header\'s lower-left corner opened two lane rows under the track: Volume with a curve of five points on the fader\'s taper, and Pan with two points, dimmed because its read is off. App-only: the mockup draws no lane.', { number: next(), feature: AUTOMATION_FEATURE });
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.mouse.click(canvas.x + 20, canvas.y + canvas.height - 10);
    await page.keyboard.press('Digit8');
    await expect(page.getByTestId('tool-draw')).toHaveAttribute('aria-pressed', 'true');
    const rows = await page.evaluate(() => (window as unknown as { __siannTimeline: { laneRows(): Array<{ y: number; height: number; points: Array<{ x: number; y: number }> }> } }).__siannTimeline.laneRows());
    const gain = rows[0]!;
    const from = gain.points[1]!;
    await page.mouse.move(canvas.x + from.x, canvas.y + from.y);
    await page.mouse.down();
    await page.mouse.move(canvas.x + from.x, canvas.y + gain.y + gain.height / 4, { steps: 4 });
    await shoot(page, 'Automation: the Draw tool dragging a point', 'Key 8 chooses the Draw tool (tool-8 on); a press on a point drags it, its value beside the pointer, and the release is one automation.set_points.', { number: next(), feature: AUTOMATION_FEATURE });
    await page.mouse.up();
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: automation states to ${number - 1} in ${OUT}`);
});

// Loop recording with the parts M5b built (m6b-ui-loop-record; UI redesign
// 3.5): states appended after the automation tour's. The mockup shows no
// recording, so the review reads these states alone.
const LOOP_FEATURE = 'm6b-ui-loop-record';

test('Loop recording tour (m6b-ui-loop-record)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== LOOP_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(53, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-loop-'));
  const gate = path.join(scratch, 'commit-now');
  let engine: EngineClient | undefined;
  interface LoopState {
    readonly recording: boolean;
    readonly committing: boolean;
    readonly takes: ReadonlyArray<{ takeId: string; pass: number; durableFrames: string }>;
  }
  const state = () => engine!.ofType('record.changed').at(-1) as unknown as LoopState | undefined;
  const redEnd = () =>
    page.evaluate(() => Number((window as unknown as { __siannTimeline: { recordingClips(): Array<{ end: string }> } }).__siannTimeline.recordingClips()[0]?.end ?? 0));
  // The whole song in view (Shift+F in the project zone), where the takes fit.
  const zoomFull = async () => {
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.mouse.click(canvas.x + canvas.width - 20, canvas.y + canvas.height - 14);
    await page.keyboard.press('Shift+KeyF');
  };
  // An empty track under the song's, its input the loopback of the song.
  const ready = async (extra: readonly string[]) => {
    await launch(path.join(scratch, 'sessions'), { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', ...extra]) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page, { events: true });
    // The app opens its kept device at the start (m5c-ui-device-choice), which can
    // land after this selection and close the input: select again until the app
    // shows an input open.
    const recordEnable = page.getByTestId('track-record-trk_take');
    await expect
      .poll(async () => {
        if ((await recordEnable.getAttribute('aria-disabled')) !== 'true') return true;
        await engine!.call('engine.select_device', { id: 'fake', inputId: 'fake' });
        return false;
      }, { timeout: 30_000, intervals: [500, 1000, 2000] })
      .toBe(true);
    await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
    await page.getByTestId('track-header-trk_take').locator('.name').click();
    await recordEnable.click();
    await expect(page.getByTestId('track-record-trk_take')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('transport-record')).not.toHaveAttribute('aria-disabled', 'true');
    await zoomFull();
    await page.getByTestId('track-header-trk_take').locator('.name').click();
  };
  try {
    const bundle = prepareBundle();
    cliExec(bundle, { op: 'track.add', trackId: 'trk_take', name: 'Take', channels: 1 });
    cliExec(bundle, { op: 'track.set_input', trackId: 'trk_take', input: { port: 0, channels: 1 } });
    cliExec(bundle, { op: 'track.set_solo', trackId: 'trk_voxlead', solo: false });
    cliExec(bundle, { op: 'session.set_locators', left: String(RATE / 2), right: String(2 * RATE + RATE / 2) });
    await ready(['--test-hold-commit', gate]);
    await engine!.call('transport.set_cycle', { enabled: true });
    await page.getByTestId('transport-record').click();
    await expect.poll(() => state()?.takes[0]?.pass ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    await expect.poll(redEnd, { timeout: 20_000 }).toBeGreaterThan(RATE * 1.25);
    await shoot(page, 'Loop recording: a later pass', 'Cycle is on over the locators and the recording is in its third pass: the red clip on the armed track starts at the left locator and grows to the cursor, its live waveform begun again at the wrap. App-only state: the mockup shows no recording.', { number: next(), feature: LOOP_FEATURE });
    await page.getByTestId('transport-stop').click();
    await expect.poll(() => state()?.committing ?? false).toBe(true);
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('transport-record').hover({ force: true });
    await shoot(page, 'Loop recording: saving the takes', 'The recording ended and its takes are being saved (the commit held by a test gate): Record is dimmed, aria-disabled with the reason in its tooltip, and so is the In selector of the recorded track; the red clip stands as the last pass ended. App-only state: the mockup shows no recording.', { number: next(), feature: LOOP_FEATURE });
    const passes = state()!.takes[0]!.pass;
    fs.writeFileSync(gate, '');
    const recorded = () =>
      page.evaluate(() => (window as unknown as { __siannTimeline: { clips(): Array<{ clipId: string; x: number; y: number; width: number; height: number; takeRow?: number }> } }).__siannTimeline.clips().filter((c) => c.clipId.startsWith('clp_take_') && c.takeRow === undefined));
    await expect.poll(async () => (await recorded()).length).toBe(passes);
    await expect(page.getByTestId('transport-record')).not.toHaveAttribute('aria-disabled', 'true');
    const heard = (await recorded()).at(-1)!;
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.mouse.click(canvas.x + heard.x + heard.width / 2, canvas.y + heard.y + heard.height / 2);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __siannTimeline: { selectedClips(): string[] } }).__siannTimeline.selectedClips()))
      .toEqual([heard.clipId]);
    await shoot(page, 'Loop recording: the takes with the heard one on top', `The ${passes} passes are ${passes} clips on the track, one revision: the last complete one is heard, drawn over the muted ones (50 %) and selected by a click where they all lie; the take lanes opened under the track by themselves (m6b-ui-take-lanes). App-only state: the mockup shows no recording.`, { number: next(), feature: LOOP_FEATURE });
    // One undo takes every pass away, so the next recording's gap is not covered.
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect.poll(async () => (await recorded()).length).toBe(0);
    engine!.close();
    engine = undefined;
    await app!.close();
    app = undefined;
    // A writer held for 1.2 s over a 0.7 s ring: the take overflows and the track records on.
    await ready(['--record-ring-frames', '32768', '--test-writer-stall-millis', '1200']);
    await page.getByTestId('transport-record').click();
    await expect.poll(() => (state()?.takes.length ?? 0) > 1 && Number(state()!.takes.at(-1)!.durableFrames) > 0, { timeout: 20_000 }).toBe(true);
    await page.getByTestId('transport-stop').click();
    await expect(page.getByTestId('transport-play')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('toast')).toHaveCount(1);
    await expect(page.getByTestId('toast')).toHaveCSS('opacity', '1');
    await shoot(page, 'Loop recording: a recording that went on after an overflow', 'The disk stalled during the recording and the track recorded on in a new take: one toast when the recording ended, naming the track and the length of the gap. App-only state: the mockup shows no recording.', { number: next(), feature: LOOP_FEATURE });
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: loop recording states to ${number - 1} in ${OUT}`);
});

// Studio Setup's states (m5c-ui-device-choice; UI redesign 11.1; the accepted
// mockup, 2026-12-20-siann-ux-review/audio-setup), appended after the
// loop recording tour's: a Windows computer's devices (support/device-route.ts)
// for the driver kinds, the fake device for a recording and a missing device.
const DEVICE_FEATURE = 'm5c-ui-device-choice';

test('Studio Setup tour (m5c-ui-device-choice)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== DEVICE_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-devices-'));
  const start = async (sessionDir: string, name: string, audio: { output: string; input: string | null }) => {
    app = await launchApp({ sessionDir, userData: path.join(scratch, name), languages: LANGUAGES, audio });
    page = await app.firstWindow();
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  };
  const setup = async () => {
    // The menu holds it once the window (reloaded by the device route) has the engine's capabilities.
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);
  try {
    const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } }]);
    await start(sessionDir, 'windows', { output: 'ASIO/Focusrite USB ASIO', input: 'ASIO/Focusrite USB ASIO' });
    const route = await routeDevices(page, { id: 'ASIO/Focusrite USB ASIO', inputId: 'ASIO/Focusrite USB ASIO' });
    await setup();
    await phase('running');
    await shoot(page, 'Studio Setup: an ASIO device running', 'Windows: the driver kinds with a line on the chosen one, one device list (an ASIO driver is output and input), "Running", and the figures. The input levels, the channel names, the test tone and the control panel of the mockup are the second phase\'s and are absent.', { number: next(), feature: DEVICE_FEATURE });
    const release = route.hold();
    await page.getByTestId('setup-kind-shared').click();
    await phase('opening');
    await shoot(page, 'Studio Setup: a device opening', 'A click on Windows audio sent one engine.select_device at once: the choice is shown, every control is locked and the state reads "Opening..." until the engine answers.', { number: next(), feature: DEVICE_FEATURE });
    release();
    await phase('running');
    await shoot(page, 'Studio Setup: separate output and input', 'Windows audio: an output list and an input list, the default output with its first input-only device chosen.', { number: next(), feature: DEVICE_FEATURE });
    route.refused.add('ASIO/Focusrite USB ASIO');
    await page.getByTestId('setup-kind-asio').click();
    await expect(page.getByTestId('setup-banner')).toBeVisible();
    await phase('running');
    await page.getByTestId('setup-banner').locator('summary').click();
    await shoot(page, 'Studio Setup: a device refused', 'The ASIO driver was refused (device_open_failed): the banner names it, gives the reason in words and the device SIANN went back to, with Retry; the engine\'s message shows only after Details was opened.', { number: next(), feature: DEVICE_FEATURE });
    await app!.close();
    app = undefined;
    await start(sessionDir, 'recording', { output: 'fake', input: 'fake' });
    await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('track-record-trk_vox').click();
    await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('transport-record').click();
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
    await setup();
    await page.getByTestId('setup-input').selectOption('');
    await expect(page.locator('.setup-confirm')).toBeVisible();
    await shoot(page, 'Studio Setup: choosing while recording', 'A choice while recording asks first, since opening a device ends the recording; nothing is sent before the answer.', { number: next(), feature: DEVICE_FEATURE });
    await page.locator('.setup-confirm').getByTestId('setup-confirm-1').click();
    await page.getByTestId('setup-close').click();
    await page.getByTestId('transport-stop').click();
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');
    // The take commits after the stop (Record is disabled meanwhile); closing before
    // that leaves it pending, and the next start would open the pending takes dialog.
    await expect(page.getByTestId('transport-record')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
    await expect.poll(async () => Number(await page.getByTestId('clip-count').textContent()), { timeout: 30_000 }).toBeGreaterThan(0);
    await app!.close();
    app = undefined;
    await start(sessionDir, 'missing', { output: 'ASIO/Scarlett 4i4 USB', input: 'ASIO/Scarlett 4i4 USB' });
    await expect(page.getByTestId('toast-action')).toBeVisible();
    // Slid in (--toast-motion), not on the way.
    await page.locator('.toast').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
    await shoot(page, 'A missing audio device at the start', 'The kept device is not connected: SIANN runs on the default and says so in a toast with a Studio Setup button. The kept choice is not overwritten.', { number: next(), feature: DEVICE_FEATURE });
    await page.getByTestId('toast-action').click();
    await expect(page.getByTestId('setup-banner')).toBeVisible();
    await shoot(page, 'Studio Setup: the missing device', 'The same notice in Studio Setup, until the next choice succeeds.', { number: next(), feature: DEVICE_FEATURE });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: Studio Setup states to ${number - 1} in ${OUT}`);
});

// Adding a track (m5c-ui-add-track; UI redesign 11.1, 5A): states appended
// after the automation tour's. Every earlier state shows the mono or stereo
// label in the track headers, which the earlier tests retake.
const ADD_TRACK_FEATURE = 'm5c-ui-add-track';

test('Add track tour (m5c-ui-add-track)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== ADD_TRACK_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-add-track-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle), {}, FAKE_INPUT);
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page);
    await page.getByTestId('track-header-trk_kick').locator('.name').click();
    await page.keyboard.press('KeyT');
    const panel = page.getByTestId('add-track-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', 'm0', { timeout: 15_000 });
    await shoot(page, 'Add track: the panel', 'T, or the + button, opens the panel under the button: type, channels, input (the first one no track uses), output, name (its placeholder is the default name) and count. Reference: 2026-12-20-siann-ux-review/arrange/shots/add-track-a.png.', { number: next(), feature: ADD_TRACK_FEATURE });
    await page.getByTestId('add-track-channels-2').click();
    await page.getByTestId('add-track-name').fill('Gtr');
    await page.getByTestId('add-track-count').fill('3');
    await expect(page.getByTestId('add-track-add')).toBeVisible();
    await shoot(page, 'Add track: several stereo tracks', 'Stereo, the name Gtr and the count 3: the line beside the count names the inputs they take and the button their number.', { number: next(), feature: ADD_TRACK_FEATURE });
    await page.getByTestId('add-track-add').click();
    await expect(panel).toBeHidden();
    const added = page.locator('.track-list-column > .th', { hasText: 'Gtr 3' });
    await expect(added).toBeVisible();
    await expect.poll(() => added.evaluate((el) => el.getAnimations().length)).toBe(0);
    await shoot(page, 'Add track: the new tracks below the selected one', 'One revision added Gtr 1 to 3 below the selected first track; the last is selected. Each header\'s second row starts with its mono or stereo label.', { number: next(), feature: ADD_TRACK_FEATURE });
    await page.getByTestId('track-header-trk_kick').click({ button: 'right', position: { x: 80, y: 20 } });
    await expect(page.getByTestId('track-menu')).toBeVisible();
    await shoot(page, 'Add track: a header\'s menu', 'Right-click (or Shift+F10 on a focused header): rename, add below, duplicate, show automation and remove, with their keys. Moving, colour and splitting are absent. Reference: arrange/shots/add-track-a-state1.png.', { number: next(), feature: ADD_TRACK_FEATURE });
    await page.keyboard.press('Escape');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: add track states to ${number - 1} in ${OUT}`);
});

// Export and the File menu (m5c-ui-export; UI redesign 11.1): states appended
// after the automation tour's.
const EXPORT_FEATURE = 'm5c-ui-export';

test('Export tour (m5c-ui-export)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== EXPORT_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-export-'));
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    const menu = async (item: string, dialog: string) => {
      await expect.poll(() => app!.evaluate(({ Menu }, id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.enabled ?? false, item)).toBe(true);
      await app!.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), item);
      await expect(page.getByTestId(dialog)).toBeVisible();
    };
    shots.push({
      file: null,
      state: 'Export: the File menu (not captured)',
      notes: 'File > Save, Rename Project, Show in File Manager; Export Audio Mixdown: a native menu, which a page screenshot does not show.',
      feature: EXPORT_FEATURE,
    });
    await menu('project.exportAudio', 'export-dialog');
    await shoot(page, 'Export: the dialog', 'File > Export Audio Mixdown: the name proposed from the project\'s, the whole project or between the locators with from, to and length, the fixed format and where the file goes.', { number: next(), feature: EXPORT_FEATURE });
    await page.getByTestId('export-name').fill('夜車 mix');
    await shoot(page, 'Export: a refused name', 'A name the engine does not accept is explained while it is typed, its field is marked and Export is disabled.', { number: next(), feature: EXPORT_FEATURE });
    await page.getByTestId('export-name').fill('tour-mix');
    await page.getByTestId('export-go').click();
    await expect(page.getByTestId('export-dialog')).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
    await shoot(page, 'Export: done', 'The bar is full, the line gives the length and the size, and the primary button shows the file in the file manager. While the job runs the bar has no percentage, since a render reports none.', { number: next(), feature: EXPORT_FEATURE });
    await page.getByTestId('export-name').fill('tour-mix-1');
    await page.getByTestId('export-name').fill('tour-mix');
    await page.getByTestId('export-go').click();
    await expect(page.getByTestId('export-exists')).toBeVisible();
    await shoot(page, 'Export: the file exists', 'Asked before anything is written: Cancel, the next free name (the default) or Replace.', { number: next(), feature: EXPORT_FEATURE });
    await page.getByTestId('export-exists-cancel').click();
    await page.getByTestId('export-cancel').click();
    await menu('project.rename', 'rename-dialog');
    await shoot(page, 'Rename Project', 'File > Rename Project: the session\'s name, one revision; the folder keeps its name.', { number: next(), feature: EXPORT_FEATURE });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: export states to ${number - 1} in ${OUT}`);
});

// The status bar and the first start (m5c-ui-status-first-run; UI redesign
// 11.1; the accepted mockup's status-bar, setup-lost, setup-busy, setup-none,
// setup-mac and first-run), appended after the export tour's: the device
// segment's seven states, Studio Setup's lost, cannot open and no device, the
// start view's audio row with and without an ASIO driver, and macOS's
// microphone refusal (the notice the window raises there, through the test
// hook, on any computer). A Windows computer's devices are
// support/device-route.ts's; no device is the test-only --test-device-list
// with an empty list; the dropouts are engine.status' xruns as an engine with
// dropouts answers them (this tour's own socket route).
const STATUS_FEATURE = 'm5c-ui-status-first-run';

test('Status bar and first start tour (m5c-ui-status-first-run)', async () => {
  test.setTimeout(420_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== STATUS_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: STATUS_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-status-'));
  const start = async (options: { sessionDir: string | null; name: string; audio?: AudioChoice | null; args?: readonly string[] }) => {
    app = await launchApp({ sessionDir: options.sessionDir, userData: path.join(scratch, options.name), languages: LANGUAGES, extraEngineArgs: options.args ?? [], ...(options.audio !== undefined ? { audio: options.audio } : {}) });
    page = await app.firstWindow();
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  };
  const stop = async () => {
    await app!.close();
    app = undefined;
  };
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);
  const segment = (state: string) => expect(page.getByTestId('device')).toHaveAttribute('data-state', state);
  const close = async () => {
    await page.getByTestId('setup-close').click();
    await expect(page.getByTestId('studio-setup')).toBeHidden();
  };
  const speakers = { id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' };
  try {
    // A first start on a Windows computer with an ASIO driver: the start view's audio row.
    await start({ sessionDir: null, name: 'first-run', audio: null });
    const route = await routeDevices(page, speakers);
    await expect(page.getByTestId('start-asio')).toBeVisible();
    await shoot(page, 'Start view: the audio row with an ASIO driver', 'The output and the input in use by name, Studio Setup, and the ASIO driver that was found with Use it; nothing is switched by itself.', { number: next(), ...feature });
    // Use it: Studio Setup opens, its choice opens the ASIO driver there, and the line goes.
    await page.getByTestId('start-asio-use').click();
    await expect(page.getByTestId('studio-setup')).toBeVisible();
    await phase('running');
    await expect(page.getByTestId('setup-kind-asio')).toHaveAttribute('aria-checked', 'true');
    await close();
    await segment('running');
    await expect(page.getByTestId('device')).toContainText('ASIO');
    await expect(page.getByTestId('start-asio')).toHaveCount(0);
    await shoot(page, 'Status bar: an ASIO device running', 'Kind, name, kHz / buffer and the round trip in ms; the start view\'s ASIO line is gone once a choice is kept.', { number: next(), ...feature });
    // Running without an input: the No input tag.
    await page.getByTestId('start-audio-setup').click();
    await page.getByTestId('setup-kind-shared').click();
    await phase('running');
    await page.getByTestId('setup-input').selectOption('');
    await phase('running');
    await close();
    await expect(page.locator('.devseg .tag.warn')).toBeVisible();
    await shoot(page, 'Status bar: running without an input', 'The device segment is a button that opens Studio Setup; an output without an input says No input, the commonest reason a recording cannot start.', { number: next(), ...feature });
    // The same at 1024x700: the kind is left out, and the tag and the figures stay whole.
    await resize(SMALL);
    await expect(page.locator('.devseg .tag.warn')).toBeVisible();
    await expect(page.locator('.devseg .kind')).toBeHidden();
    await shoot(page, 'Status bar: running without an input, small window', 'At 1024x700 the segment leaves the kind out and the about line\'s start shortens before the device\'s name does; No input, the figures, the licence and the source stay whole.', { number: next(), ...feature });
    await resize(WIDE);
    // Lost while it ran: the segment, the toast and Studio Setup.
    route.lost = true;
    await segment('lost');
    await shoot(page, 'Status bar: the device lost', 'device_lost in words: the name, disconnected, reconnecting, with a pulsing dot; a toast with a Studio Setup button.', { number: next(), ...feature });
    await setup();
    await phase('lost');
    await shoot(page, 'Studio Setup: the device lost', 'Warn banner: it comes back by itself; Retry now, or Use the default output. No code is shown.', { number: next(), ...feature });
    route.lost = false;
    await phase('running');
    // Cannot open: every device refused, nothing runs.
    for (const id of ['ASIO/Focusrite USB ASIO', speakers.id, 'Windows Audio/Monitor (HDMI)']) route.refused.add(id);
    await page.getByTestId('setup-kind-asio').click();
    await phase('failed');
    await page.getByTestId('setup-banner').locator('summary').click();
    await shoot(page, 'Studio Setup: a device that cannot open', 'Err banner: the device and the reason in words, Retry, and the engine\'s code and message only behind Details.', { number: next(), ...feature });
    await close();
    await segment('failed');
    await shoot(page, 'Status bar: a device that cannot open', 'device_open_failed in words: cannot open the device, click to fix.', { number: next(), ...feature });
    await stop();

    // A first start on a computer without an ASIO driver; then macOS's microphone refusal.
    await start({ sessionDir: null, name: 'no-asio', audio: null });
    await routeDevices(page, speakers, WINDOWS.devices.filter((d) => d.type !== 'ASIO'));
    await expect(page.getByTestId('start-audio')).toBeVisible();
    await shoot(page, 'Start view: the audio row without an ASIO driver', 'The output and the input in use, and Studio Setup; no driver line.', { number: next(), ...feature });
    await page.getByTestId('start-audio-setup').click();
    await expect(page.getByTestId('studio-setup')).toBeVisible();
    await page.evaluate(() => window.__siannSetup!.notice({ reason: 'microphone', role: 'input', device: 'MacBook Pro Microphone', used: 'MacBook Pro Speakers' }));
    await expect(page.getByTestId('setup-mic-settings')).toBeVisible();
    await shoot(page, 'Studio Setup: macOS refused the microphone', 'Warn banner: the input is silent until SIANN is turned on in System Settings, with a button that opens the Microphone pane. Raised here through the test hook; on a Mac the system\'s answer raises it.', { number: next(), ...feature });
    await stop();

    // No device: an empty device list.
    const list = path.join(scratch, 'devices.json');
    fs.writeFileSync(list, '[]');
    const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead' }]);
    await start({ sessionDir, name: 'none', audio: null, args: ['--test-device-list', list] });
    await segment('none');
    await shoot(page, 'Status bar: no audio device', 'no_device in words: no audio device, click to set up.', { number: next(), ...feature });
    await setup();
    await phase('none');
    await shoot(page, 'Studio Setup: no audio device', 'The empty state: two things to check and Rescan, which reads the list again.', { number: next(), ...feature });
    await stop();

    // A project at 44.1 kHz on a device at 48 kHz: the rate converted. The
    // session directory holds the Untitled.siann the engine runs; the fake
    // device opens at the project's rate, so the device is the Windows
    // computer's (support/device-route.ts), which runs at 48 kHz.
    const converted = path.join(scratch, 'converted');
    fs.mkdirSync(converted, { recursive: true });
    cli('create', path.join(converted, 'Untitled.siann'), '--name', 'Converted', '--rate', '44100');
    await start({ sessionDir: converted, name: 'converted', audio: null });
    await routeDevices(page, speakers);
    await segment('running');
    // The project's tag (its rate, in every locale), not the passing No input of an input still opening.
    await expect(page.locator('.devseg .tag.warn')).toHaveCount(1);
    await expect(page.locator('.devseg .tag.warn')).toContainText('44.1 kHz');
    await shoot(page, 'Status bar: the project\'s rate converted', 'The device runs at 48 kHz, the project is at 44.1 kHz: the tag says the engine converts.', { number: next(), ...feature });
    await resize(SMALL);
    await expect(page.locator('.devseg .tag.warn')).toBeVisible();
    await shoot(page, 'Status bar: the project\'s rate converted, small window', 'At 1024x700 with a project open: the tag stays whole; the about line\'s start and then the device\'s name are what shorten.', { number: next(), ...feature });
    await resize(WIDE);
    await stop();

    // Dropouts: engine.status' xruns as an engine with dropouts answers them,
    // on the fake device (a new window, so no other route answers the socket).
    await start({ sessionDir: converted, name: 'dropouts', audio: { output: 'fake', input: 'fake' } });
    await segment('running');
    await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:\d+\/$/, (ws) => {
      const server = ws.connectToServer();
      const statuses = new Set<string>();
      ws.onMessage((frame) => {
        const message = JSON.parse(String(frame)) as { requestId?: string; method?: string };
        if (message.method === 'engine.status' && message.requestId) statuses.add(message.requestId);
        server.send(frame);
      });
      server.onMessage((frame) => {
        const message = JSON.parse(String(frame)) as { requestId?: string; result?: Record<string, unknown> };
        if (!message.requestId || !statuses.delete(message.requestId) || !message.result) return ws.send(frame);
        ws.send(JSON.stringify({ ...message, result: { ...message.result, xruns: '7' } }));
      });
    });
    await page.reload();
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.locator('.xruns-warn')).toBeVisible();
    await shoot(page, 'Status bar: dropouts', 'More than zero xruns: the count in the warning colour, with the hint that a larger buffer may help.', { number: next(), ...feature });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: status bar and first start states to ${number - 1} in ${OUT}`);
});

// The transport's record options and typed values (m5c-ui-transport; UI
// redesign 11.1, 2A and 2B, the transport's decisions of 2026-12-22),
// appended after the status bar's: the toggles lit with the line under the top
// bar, the bars popover, a typed tempo refused, the bar at 1361 px (the
// session's name gives way) and at 1360 px (the options in one button, the
// line under it), and the collapsed button at 1280 px with its panel. Every earlier state shows the top bar without the
// time cell and with the toggles off, which the earlier tests retake.
const TRANSPORT_FEATURE = 'm5c-ui-transport';

test('Transport tour (m5c-ui-transport)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== TRANSPORT_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: TRANSPORT_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-transport-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle), {}, FAKE_INPUT);
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('record-toggle-count-in')).toBeEnabled();
    engine = await engineClient(page);
    await engine.call('command.execute', { commands: [{ op: 'session.set_locators', left: String(8 * 2 * RATE), right: String(12 * 2 * RATE) }] });
    await page.getByTestId('record-toggle-count-in').click();
    await page.getByTestId('record-toggle-punch-in').click();
    await expect(page.getByTestId('record-toggle-punch-in')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('record-line')).toBeVisible();
    await shoot(page, 'Transport: record options lit, and the line under the top bar', `Count-in and punch in are on in the bar (lit; punch in in the record colour), and the line under the top bar says what Record will do: "${(await page.getByTestId('record-line').textContent()) ?? ''}". The position cell has no time cell beside it. Reference: 2026-12-20-siann-ux-review/arrange/shots/transport-a.png.`, { number: next(), ...feature });
    await page.getByTestId('record-toggle-count-in').locator('.caret').click();
    await expect(page.getByTestId('record-bars-pop')).toBeVisible();
    await shoot(page, 'Transport: the count-in\'s bars', 'The caret of a toggle opens its bar count (1 to 8) with its switch and a line on what it does. Reference: arrange/shots/transport-a-state2.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.locator('[data-part=display-tempo]').click();
    await page.getByTestId('tempo-field').fill('1200');
    await page.getByTestId('tempo-field').press('Enter');
    await expect(page.getByTestId('tempo-field')).toHaveAttribute('aria-invalid', 'true');
    await shoot(page, 'Transport: a typed tempo refused', 'A click on the tempo opens its field; 1200 is beyond 999.99, so the field is marked, its tooltip says the range, and nothing is sent. Reference: arrange/shots/transport-a-state5.png.', { number: next(), ...feature });
    await page.getByTestId('tempo-field').press('Escape');
    // The widths either side of the collapse, with the line under the bar: at
    // 1361 px the session's name is what gives way (UI redesign 11.1, the top
    // bar's order of 2026-12-22); at 1360 px the options are one button.
    await resize({ width: 1361, height: 900 });
    await expect(page.getByTestId('record-toggle-count-in')).toBeVisible();
    await expect(page.getByTestId('dsp-load')).toBeVisible();
    await shoot(page, 'Transport at 1361 px: the toggles stay and the session name gives way', `The narrowest window that keeps the four toggles, the branch chip and the DSP load: the session's name shortens with an ellipsis (its tooltip: "${(await page.getByTestId('session-name').getAttribute('title')) ?? ''}"), and the DSP load stays whole, clear of the click group. The line under the bar is unchanged.`, { number: next(), ...feature });
    await resize({ width: 1360, height: 900 });
    await expect(page.getByTestId('record-options-button')).toBeVisible();
    await expect(page.getByTestId('record-line')).toBeVisible();
    await shoot(page, 'Transport at 1360 px: the options in one button, the line under the top bar', 'At 1360 px and less the four toggles are one button naming how many are on (2), the branch chip and the DSP load are gone, and the session\'s name is whole again. The line under the top bar still says what Record will do.', { number: next(), ...feature });
    await resize({ width: 1280, height: 900 });
    await expect(page.getByTestId('record-options-button')).toBeVisible();
    await page.getByTestId('record-options-button').click();
    await expect(page.getByTestId('record-options')).toBeVisible();
    await shoot(page, 'Transport at 1280 px: the collapsed record options and their panel', 'At 1360 px and less the four toggles are one button naming how many are on (2); it opens the panel with all four. The branch chip and the DSP load are gone at this width. Reference: arrange/shots/transport-a-state4.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: transport states to ${number - 1} in ${OUT}`);
});

// Takes in lanes (m6b-ui-take-lanes; UI redesign 3.5; the arrange mockup's
// takes-a, 2026-12-20-siann-ux-review/arrange/shots/takes-a.png and
// takes-a-state1.png), appended after the earlier tours: a loop recording of
// three passes or more on an empty track, then the lanes open (as they open by
// themselves), closed with the title's take menu, and after Takes to tracks.
const TAKES_FEATURE = 'm6b-ui-take-lanes';

test('Take lanes tour (m6b-ui-take-lanes)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== TAKES_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? Number(s.file.slice(0, 2)) : 0))) + 1;
  const next = () => number++;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-takes-'));
  let engine: EngineClient | undefined;
  const state = () => engine!.ofType('record.changed').at(-1) as unknown as { takes: ReadonlyArray<{ pass: number }> } | undefined;
  interface TourRect { clipId: string; trackId: string; x: number; y: number; width: number; height: number; takeMenu?: boolean; takeRow?: number }
  const rects = () => page.evaluate(() => (window as unknown as { __siannTimeline: { clips(): TourRect[] } }).__siannTimeline.clips());
  try {
    const bundle = prepareBundle();
    cliExec(bundle, { op: 'track.add', trackId: 'trk_take', name: 'Take', channels: 1 });
    cliExec(bundle, { op: 'track.set_input', trackId: 'trk_take', input: { port: 0, channels: 1 } });
    cliExec(bundle, { op: 'track.set_solo', trackId: 'trk_voxlead', solo: false });
    cliExec(bundle, { op: 'session.set_locators', left: String(RATE / 2), right: String(2 * RATE + RATE / 2) });
    await launch(path.join(scratch, 'sessions'), { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake']) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page, { events: true });
    const recordEnable = page.getByTestId('track-record-trk_take');
    await expect
      .poll(async () => {
        if ((await recordEnable.getAttribute('aria-disabled')) !== 'true') return true;
        await engine!.call('engine.select_device', { id: 'fake', inputId: 'fake' });
        return false;
      }, { timeout: 30_000, intervals: [500, 1000, 2000] })
      .toBe(true);
    await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
    await page.getByTestId('track-header-trk_take').locator('.name').click();
    await recordEnable.click();
    await expect(recordEnable).toHaveAttribute('aria-pressed', 'true');
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.mouse.click(canvas.x + canvas.width - 20, canvas.y + canvas.height - 14);
    await page.keyboard.press('Shift+KeyF');
    await engine!.call('transport.set_cycle', { enabled: true });
    await page.getByTestId('transport-record').click();
    await expect.poll(() => state()?.takes[0]?.pass ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    await page.getByTestId('transport-stop').click();
    const passes = state()!.takes[0]!.pass;
    await recordEnable.click();
    await expect(page.getByTestId('take-lanes-trk_take')).toBeVisible();
    await expect(page.getByTestId('take-lanes-trk_take').locator('.tk-head')).toHaveCount(passes);
    // The Take track is the last: a vertical wheel brings its lanes under the ruler.
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await page.mouse.wheel(0, 600);
    await expect(page.getByTestId('take-lanes-trk_take')).toBeInViewport();
    await page.getByTestId('track-header-trk_take').locator('.name').click();
    await expect(page.getByTestId('toast-message').filter({ hasText: String(passes) })).toHaveCount(1);
    await shoot(page, 'Take lanes: open after a loop recording', `The ${passes} passes of the loop recording opened in ${passes} take lanes under the track (they open once by themselves), and a message says so, takes-a's status line ("Loop recorded ${passes} takes; take N is heard", N the heard one): each lane's head has its colour bar, number, "Take N", its length and Use, the heard one lit (Used); its clip is drawn full, the others dimmed. The header's button reads "${passes} takes"; the foot holds Keep the chosen one and Takes to tracks. Each head has takes-a's listen button (the speaker) before Use, not lit: no take is listened to. Reference: arrange/shots/takes-a.png.`, { number: next(), feature: TAKES_FEATURE });

    // A take heard without being chosen (take audition; 3.5 (f)): the first lane that is not the chosen one.
    const usedLane = Number(((await page.getByTestId('take-lanes-trk_take').locator('.tk-head.on').getAttribute('data-testid')) ?? '').split('-').at(-1));
    const listened = usedLane === 0 ? 1 : 0;
    await page.getByTestId(`take-listen-trk_take-${listened}`).click();
    await expect(page.getByTestId(`take-listen-trk_take-${listened}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('status-heard')).toHaveAttribute('data-heard', 'take');
    await shoot(page, 'Take lanes: a take listened to', `Take ${listened + 1}'s listen button (the speaker before Use, where takes-a draws it) was pressed: the engine plays that take in place of the chosen one (audition.take) without choosing it, so the button is lit, the status bar reads "Hearing take ${listened + 1}", and Use, the lit head and the clips' mutes stay the chosen take's; no revision, no plan. A second press or Escape stops it, as does any edit. Reference: arrange/shots/takes-a.png (its lit speaker).`, { number: next(), feature: TAKES_FEATURE });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('status-heard')).toHaveAttribute('data-heard', 'main');

    await page.getByTestId('track-takes-trk_take').click();
    await expect(page.getByTestId('take-lanes-trk_take')).toHaveCount(0);
    // The loop recording's message is at the project zone's lower edge (m5c-ui-feedback-window),
    // over the last track's row once its lanes are closed: closed before the click on the title.
    while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();
    const titledRects = async () => (await rects()).filter((r) => r.trackId === 'trk_take' && r.takeMenu === true);
    await expect.poll(async () => (await titledRects()).length).toBeGreaterThan(0);
    const titled = (await titledRects()).at(-1)!;
    await page.mouse.click(canvas.x + Math.max(titled.x, 0) + Math.min(12, titled.width / 2), canvas.y + titled.y + 9);
    await expect(page.getByTestId('take-menu')).toBeVisible();
    await shoot(page, 'Take lanes: closed, the take menu', 'Closed, the track is one row again and its heard clip\'s title ends in ▾: a click there opens the take menu, which names every take with a check on the heard one, and Show take lanes. Reference: arrange/shots/takes-a-state1.png.', { number: next(), feature: TAKES_FEATURE });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('take-menu')).toHaveCount(0);

    await page.getByTestId('track-takes-trk_take').click();
    await page.getByTestId('take-split-trk_take').click();
    await expect(page.getByTestId('take-lanes-trk_take')).toHaveCount(0);
    await expect(page.getByTestId('track-takes-trk_take')).toHaveCount(0);
    await shoot(page, 'Take lanes: after Takes to tracks', `One revision moved every take but the heard one to a new track under it (named after the track and the take), each heard there; the track keeps its heard take alone, so its button and lanes are gone. App-only state: the mockup does not draw it.`, { number: next(), feature: TAKES_FEATURE });
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: take lanes states to ${number - 1} in ${OUT}`);
});

// From plugged in to recording (m5c-ui-record-path; UI redesign 11.1): states
// appended after the transport tour's. References:
// 2026-12-20-siann-ux-review/audio-setup/shots/record-path*.png.
const RECORD_PATH_FEATURE = 'm5c-ui-record-path';

test('Record path tour (m5c-ui-record-path)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== RECORD_PATH_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: RECORD_PATH_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-record-path-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    // The kept fake device without an input.
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page);
    await page.getByTestId('track-header-trk_voxlead').locator('.name').click();
    const record = page.getByTestId('transport-record');
    const card = page.getByTestId('record-card');
    await record.click({ force: true });
    await expect(card).toBeVisible();
    await shoot(page, 'Record path: Record without an input', `Record is blocked (no input open on the running device); a press opens a card under it with the reason and one action, Open Studio Setup, which has the focus: "${(await card.locator('p').textContent()) ?? ''}". Reference: audio-setup/shots/record-path.step1-record-blocked.png.`, { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await engine.call('engine.select_device', { id: 'fake', inputId: 'fake' });
    await expect.poll(async () => ((await engine!.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
    await expect(record).toHaveAttribute('title', translator(LOCALE as Locale)('record.reason.nothingArmed'));
    await record.click({ force: true });
    await expect(card).toBeVisible();
    await shoot(page, 'Record path: nothing armed', 'The input is open and no track is record-enabled: the card names the selected track and its action record-enables it.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.getByTestId('track-record-trk_voxlead').click({ force: true });
    await expect(card.getByRole('option').first()).toBeFocused({ timeout: 15_000 });
    await shoot(page, 'Record path: a track without an input', 'Vox Lead has no input: its record enable opens the input card, the open input\'s ports with the track\'s width first. A choice sets the input and record-enables the track in one action. Reference: audio-setup/shots/record-path.png (the cards row).', { number: next(), ...feature });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('track-record-trk_voxlead')).toHaveAttribute('aria-pressed', 'true');
    const monitor = page.locator('[data-part="inspector-monitor"]');
    await monitor.click({ button: 'right' });
    await expect(page.getByTestId('monitor-menu')).toBeVisible();
    await shoot(page, 'Record path: the monitor menu', 'A right-click on the Inspector\'s monitor (or the menu key, Shift+F10, a long press): Off, Auto with its sentence, Always input; the current one checked.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await monitor.click();
    await expect(page.getByTestId('monitor-notice')).toBeVisible();
    await shoot(page, 'Record path: the feedback notice', 'The first turn-on in a run: a notice under the monitor about feedback through speakers, with Got it and Don\'t remind again. Reference: audio-setup/shots/record-path.step3-monitor-notice.png.', { number: next(), ...feature });
    await page.getByTestId('monitor-notice-ok').click();
    await openRouting();
    await expect(page.getByTestId('monitor-latency')).toBeVisible();
    await shoot(page, 'Record path: monitoring with its latency', `Vox Lead monitors its input: the Routing section's last row shows the engine's round trip as the monitoring latency (${(await page.getByTestId('monitor-latency').locator('b.num').textContent()) ?? ''}) with Adjust buffer, which opens Studio Setup.`, { number: next(), ...feature });
    await record.click();
    await expect(record).toHaveAttribute('aria-pressed', 'true');
    await shoot(page, 'Record path: recording', 'Record pressed with Vox Lead record-enabled: the take grows on its lane. Reference: audio-setup/shots/record-path.step4-recording.png.', { number: next(), ...feature });
    await page.getByTestId('transport-stop').click();
    await expect(record).toHaveAttribute('aria-pressed', 'false');
    // The take commits after the stop (Record is blocked meanwhile); closing before
    // that leaves it pending, and the next start would open the pending takes dialog
    // over Record (seen on the Windows installer job).
    await expect(record).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
    // No device: every open of the fake device fails.
    engine.close();
    engine = undefined;
    await app!.close();
    app = undefined;
    await launch(path.dirname(bundle), { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--fake-open-failures', '1000']) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    const blocked = page.getByTestId('transport-record');
    await expect(blocked).toHaveAttribute('title', translator(LOCALE as Locale)('record.reason.noDevice'));
    await blocked.click({ force: true });
    await expect(page.getByTestId('record-card')).toBeVisible();
    await expect(page.getByTestId('record-card-action')).toBeFocused();
    await shoot(page, 'Record path: Record without a device', 'No audio device runs: Record\'s card says so and its one action opens Studio Setup. Record enable on a track opens the same card.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: record path states to ${number - 1} in ${OUT}`);
});

// Studio Setup's second phase (m5c-ui-setup-complete; UI redesign 11.1, the
// second phase's list; the accepted mockup's audio-setup-a footer and
// setup-options), appended after the transport's: the rate and the buffer
// choosers on the fake device, a converted rate with the round trip in the
// warning colour, ASIO with its Control Panel and a size it refuses (the
// host's return, named in the banner), Windows audio read-only and
// exclusive mode's list of sizes (support/device-route.ts), and macOS with
// Audio MIDI Setup (the window told it runs on a Mac, as the setup-mac state
// is raised on any computer).
const SETUP_FEATURE = 'm5c-ui-setup-complete';

test('Studio Setup second phase tour (m5c-ui-setup-complete)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== SETUP_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: SETUP_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-setup-complete-'));
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);
  // Each computer its own start, its kept device the one that runs, so no notice stands in a shot.
  let run = 0;
  const start = async (audio: { output: string; input: string | null }) => {
    await app?.close().catch(() => undefined);
    run += 1;
    const sessionDir = seedBundle(path.join(scratch, `run-${run}`), [{ id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } }]);
    app = await launchApp({ sessionDir, userData: path.join(scratch, `user-data-${run}`), languages: LANGUAGES, audio });
    page = await app.firstWindow();
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  };
  try {
    await start(FAKE_INPUT);
    await setup();
    await phase('running');
    await expect(page.getByTestId('setup-buffer').getByRole('radio')).toHaveCount(5);
    await shoot(page, 'Studio Setup: the rate and the buffer size', 'The footer of audio-setup-a: the device\'s own rates in a list with the project\'s marked, its five buffer sizes as a row of radios (each with its round trip in the tooltip, the open one measured, the others estimated with ≈) above "Lower latency (recording)" and "More stable (mixing)", and the round trip. A choice takes effect at once. Reference: 2026-12-20-siann-ux-review/audio-setup/shots/audio-setup-a.png.', { number: next(), ...feature });
    await page.getByTestId('setup-rate').locator('select').selectOption('44100');
    await phase('running');
    await page.getByTestId('setup-buffer').getByRole('radio').last().click();
    await phase('running');
    await expect(page.getByTestId('setup-roundtrip').locator('.big')).toHaveClass(/\bwarn\b/);
    await shoot(page, 'Studio Setup: a converted rate and a slow round trip', 'The device at 44.1 kHz under a 48 kHz project: the note says SIANN converts. 1024 samples: 46.4 ms, above 15 ms, in the warning colour (the big figure only). Both are remembered for the device and opened again at the next start.', { number: next(), ...feature });
    await page.getByTestId('setup-close').click();

    const asio = 'ASIO/Focusrite USB ASIO';
    await start({ output: asio, input: asio });
    const route = await routeDevices(page, { id: asio, inputId: asio });
    await setup();
    await phase('running');
    await expect(page.getByTestId('setup-panel')).toBeVisible();
    await shoot(page, 'Studio Setup: ASIO with its Control Panel', 'The ASIO driver runs: its control panel button on the device line (the driver has one and the engine can show it), the driver\'s four rates, its six sizes a row. A size changed in the panel becomes the remembered one.', { number: next(), ...feature });
    // The driver refuses 1024 samples: the host goes back to 256 (item 44).
    route.refuseValue = (selection) => selection.bufferFrames === 1024;
    await page.getByTestId('setup-buffer').getByRole('radio').last().click();
    await expect(page.getByTestId('setup-banner')).toContainText(translator(LOCALE as Locale)('setup.reason.value'));
    await phase('running');
    await shoot(page, 'Studio Setup: a size the running device refuses', 'The driver did not take 1024 samples: the host went back to what ran, so 256 stays selected, nothing more is sent and the remembered values stay. The error banner names the size ("could not run at a buffer of 1024 samples"), says the device did not accept the setting and that it runs as before, with the code behind Details and Retry. A refused rate reads the same with the rate.', { number: next(), ...feature });
    route.refuseValue = null;
    await page.getByTestId('setup-kind-shared').click();
    await phase('running');
    await expect(page.getByTestId('setup-rate').locator('select')).toBeDisabled();
    await shoot(page, 'Studio Setup: Windows audio, read-only', 'Windows audio sets its own rate and JUCE reports one size for it: both read-only, "(Set by Windows)", never sent nor remembered. No Control Panel. Reference: setup-options, the foot of the buffer list.', { number: next(), ...feature });
    await page.getByTestId('setup-kind-exclusive').click();
    await phase('running');
    await page.getByTestId('setup-buffer').locator('select').focus();
    await shoot(page, 'Studio Setup: exclusive mode, many sizes', 'Nine sizes are more than a row holds (six): a list whose options read "<size> · <round trip>" (setup-options draws it so), above the same scale.', { number: next(), ...feature });
    await page.getByTestId('setup-close').click();

    // macOS: the window told it runs on a Mac.
    const mac = 'CoreAudio/MacBook Pro Speakers';
    await start({ output: mac, input: null });
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
    await routeDevices(page, { id: 'CoreAudio/MacBook Pro Speakers', inputId: null }, MAC.devices);
    await setup();
    await phase('running');
    await expect(page.getByTestId('setup-panel')).toHaveText(translator(LOCALE as Locale)('setup.audioMidiSetup'));
    await shoot(page, 'Studio Setup on macOS: Audio MIDI Setup', 'CoreAudio has no engine panel: the button reads Audio MIDI Setup… and the shell opens that application (setup-mac draws it). Raised here by telling the window it runs on a Mac.', { number: next(), ...feature });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: Studio Setup second phase states to ${number - 1} in ${OUT}`);
});

// Names, stereo pairs and levels of inputs and outputs (m5c-ui-io-names; UI
// redesign 11.1, "Names, pairs and levels"), appended after the others: Studio
// Setup's port columns on the fake device with four outputs, a renamed and
// linked input pair, the one input picker in the Inspector, the add-track
// panel and the MixConsole's In slot, the record path's input card with its
// levels, the level row under In, and the In row with no input open.
// References: 2026-12-20-siann-ux-review/audio-setup/shots/audio-setup-a.png
// and track-io.png.
const IO_FEATURE = 'm5c-ui-io-names';

test('Inputs and outputs tour (m5c-ui-io-names)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== IO_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(57, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: IO_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-io-names-'));
  const t = translator(LOCALE as Locale);
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  let run = 0;
  const start = async (audio: AudioChoice) => {
    await app?.close().catch(() => undefined);
    run += 1;
    const sessionDir = seedBundle(path.join(scratch, `run-${run}`), [
      { id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } },
      { id: 'trk_keys', name: 'Keys' },
    ]);
    app = await launchApp({ sessionDir, userData: path.join(scratch, `user-data-${run}`), languages: LANGUAGES, audio, extraEngineArgs: ['--fake-outputs', '4'] });
    page = await app.firstWindow();
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  };
  try {
    await start(FAKE_INPUT);
    await setup();
    await expect(page.getByTestId('io-ports')).toBeVisible();
    await expect(page.getByTestId('io-main-0')).toHaveAttribute('aria-pressed', 'true');
    await shoot(page, 'Studio Setup: inputs and outputs', 'The fake device\'s two inputs with their live levels and its four outputs as two pairs: each row the channel, the driver\'s name and a name field with the default as placeholder; the pair that plays carries the main output mark and the master\'s level, the other pair a quiet Set as main output; every output row has Test. Reference: audio-setup/shots/audio-setup-a.png.', { number: next(), ...feature });
    await page.getByTestId('io-name-in-0').fill('Vox mic');
    await page.getByTestId('io-name-in-0').press('Enter');
    await page.getByTestId('io-link-in-0').click();
    await expect(page.getByTestId('io-link-in-0')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('io-name-out-2').fill(LOCALE === 'en' ? 'Phones' : '耳機');
    await page.getByTestId('io-name-out-2').press('Enter');
    await shoot(page, 'Studio Setup: a named stereo pair', 'Inputs 1 and 2 linked: one row with a two-bar level, the name "Vox mic" kept for this device on this computer only; output 3/4 named too. Nothing of it reaches the project.', { number: next(), ...feature });
    await page.getByTestId('setup-close').click();
    await expect(page.getByTestId('studio-setup')).toBeHidden();

    await page.getByTestId('track-header-trk_vox').locator('.name').click();
    await openSection(page, 'routing');
    await page.getByTestId('inspector-input').click();
    await expect(page.locator('.input-menu')).toBeVisible();
    await shoot(page, 'Input picker: the Inspector', `The In row's picker: the open device's inputs by name with live levels, the track's own width first (a seeded track is stereo: the pair "Vox mic", then its sides "${t('io.left', { name: 'Vox mic' })}" and the right), No input, and Studio Setup… to rename or pair. Reference: audio-setup/shots/track-io.png.`, { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.locator('.input-menu')).toBeHidden();

    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-routing').click();
    await expect(page.getByTestId('strip-input-trk_vox')).toBeVisible();
    await shoot(page, 'MixConsole: the In slot', 'The routing rack of each audio track: In first, with the port\'s number and name, then Out. A bus has no input: its strip keeps In\'s row empty, so Out lines up across the strips. The slot opens the same picker.', { number: next(), ...feature });
    await page.getByTestId('strip-input-trk_keys').click();
    await expect(page.locator('.input-menu')).toBeVisible();
    await shoot(page, 'MixConsole: the In slot\'s picker', 'Keys is stereo: the pair first, then the mono inputs, each with its level.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.locator('.input-menu')).toBeHidden();
    await page.getByTestId('track-header-trk_keys').locator('.name').click();
    await page.keyboard.press('KeyT');
    await expect(page.getByTestId('add-track-panel')).toBeVisible();
    await page.getByTestId('add-track-input').click();
    await expect(page.locator('.input-menu')).toBeVisible();
    await shoot(page, 'Add track: the input picker', 'The add-track panel\'s Input is the same picker over the panel, which stays open: the proposed track\'s width first, the first free port chosen; a port of the other width takes the new track to it.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-track-panel')).toBeHidden();

    // The record path's input card: Keys has no input, so its record enable opens it.
    await page.getByTestId('track-record-trk_keys').click({ force: true });
    await expect(page.getByTestId('record-card').getByRole('option').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('record-card').locator('.lvl').first()).toBeVisible();
    await shoot(page, 'Record enable: the input card with levels', 'Keys has no input, so its record enable opens the card: each input on one row, its number, its name and its live level at the right end in the menu\'s small size, the track\'s own width first. Reference: audio-setup/shots/record-path.png (the card) and the mockup\'s popup().', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('record-card')).toBeHidden();
    // The level row under In reads the armed track's own meter.
    await page.getByTestId('track-record-trk_vox').click({ force: true });
    await page.getByTestId('track-header-trk_vox').locator('.name').click();
    await expect(page.getByTestId('inspector-input-level').locator('.lvl')).not.toHaveClass(/idle/);
    await shoot(page, 'Inspector: the level under In', 'Vox Lead is record-enabled: the row under In draws its input\'s level with the dB figure, starting where In\'s picker starts (the fake device is silent, so the bar is empty and the figure reads -inf); it is idle with no figure while the track is not armed. Reference: audio-setup/shots/track-io.png.', { number: next(), ...feature });

    await start({ output: 'fake', input: null });
    await page.getByTestId('track-header-trk_vox').locator('.name').click();
    await openRouting();
    await expect(page.getByTestId('inspector-input')).toHaveClass(/unset/);
    await shoot(page, 'Inspector: no input device open', `No input is open: the In row reads "${t('io.unset')}" and opens Studio Setup; the line under it keeps the track's own setting, which nothing changed.`, { number: next(), ...feature });
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: inputs and outputs states to ${number - 1} in ${OUT}`);
});

// Sends and buses (m5c-ui-sends; UI redesign 3.4, 11.1; the UX review's
// mix-ai mockup, sends-a and dialogs), appended after Studio Setup's: the
// empty send slot's menu in a project without a bus, the name of the bus
// that "Add bus and send" made being edited, a send slot with its value and
// its menu open, a bus's output menu with a looping destination disabled,
// and the MixConsole's Add Bus button.
const SENDS_FEATURE = 'm5c-ui-sends';

test('Sends and buses tour (m5c-ui-sends)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== SENDS_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(66, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: SENDS_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-sends-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle), {}, FAKE_INPUT);
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page);
    await expect(page.getByTestId('mixer-strip-trk_voxlead')).toBeVisible();
    await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(0);
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-sends').click();
    await scrollTo('mixer');
    const slot = page.getByTestId('mixer-strip-trk_voxlead').locator('.ins[data-rack="sends"] .slot.empty').first();
    await slot.click();
    await expect(page.getByTestId('send-menu')).toBeVisible();
    await shoot(page, 'Sends: the empty slot\'s menu, no bus yet', 'A project without a bus: the empty send slot opens a menu at the slot whose only item is "Add bus and send", never a dead end. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/sends-a.png (with buses, the add item comes last).', { number: next(), ...feature });
    await page.getByTestId('send-menu-add-bus').click();
    await expect(page.locator('[data-testid^="bus-rename-"]')).toBeFocused();
    await shoot(page, 'Sends: added a bus and sent to it, its name being edited', 'One revision added "Bus 1" and a post-fader send at 0 dB to it (one undo removes both); the new bus\'s name is in its rename field with the text selected, and its strip scrolled into view.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    const busId = ((await engine.call('session.fetch', { refs: ['root:root'] })) as { entities: Array<{ entity?: { busOrder?: string[] } }> }).entities[0]!.entity!.busOrder![0]!;
    const sendId = await page.getByTestId('mixer-strip-trk_voxlead').locator('.send-slot').first().getAttribute('data-send-id');
    await engine.call('command.execute', { commands: [{ op: 'send.set_level', sendId, levelMilliDb: -6000 }, { op: 'bus.add', busId: 'bus_tour_delay', name: 'Delay' }, { op: 'bus.set_output', busId: 'bus_tour_delay', output: { busId } }] });
    await expect(page.getByTestId(`send-value-${sendId}`)).toHaveText('-6.0');
    await page.getByTestId(`send-level-${sendId}`).click({ button: 'right' });
    await expect(page.getByTestId('send-options-menu')).toBeVisible();
    await shoot(page, 'Sends: a send slot with its value and its menu', 'A send slot: the on dot, the bus name (drag, Shift fine, Ctrl-click 0 dB, the arrow keys) and the value, always shown. A right-click, Shift+F10 or the menu key opens its menu: on, post-fader, pre-fader, 0 dB, type the level and Remove, with their hints. Reference: mix-ai/shots/dialogs.png (the send slot\'s options).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-routing').click();
    await page.getByTestId(`output-${busId}`).click();
    await expect(page.getByTestId('output-menu-bus_tour_delay')).toBeDisabled();
    await shoot(page, 'Routing: a bus\'s output menu with a looping destination', 'Bus 1\'s output menu at its routing slot: the master checked, Delay disabled because it already outputs to Bus 1, with the reason. Reference: mix-ai/shots/dialogs.png (the output menu) and sends-a\'s #rt-menu.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.getByTestId('mixer-add-bus').hover();
    await shoot(page, 'MixConsole: the Add Bus button', 'The button before the master adds "Bus N", selects it and scrolls to it, as Project > Add Bus does. Reference: mix-ai/shots/sends-a.png.', { number: next(), ...feature });
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: sends states to ${number - 1} in ${OUT}`);
});

// ---- 72 to 74 (m5c-ui-mixconsole; UI redesign 3.4, 11.1 "MixConsole
// strips"; the mix-ai mockup's mixconsole-a): the MixConsole with 24 tracks
// and two buses, two racks lit (Inserts and Sends); the 24 strips scrolled
// to the buses at the lower zone's 372 px with the master pinned at the
// right; a strip clicked and selected. Appended after the sends states.
const MIXCONSOLE_FEATURE = 'm5c-ui-mixconsole';

test('MixConsole tour (m5c-ui-mixconsole)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== MIXCONSOLE_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(71, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: MIXCONSOLE_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-mixconsole-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle), {}, FAKE_INPUT);
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page);
    await expect(page.getByTestId('mixer-strip-trk_voxlead')).toBeVisible();
    // 24 tracks in all and two buses, a send from Vox Lead to each.
    const extra = Array.from({ length: 24 - TRACKS.length }, (_, i) => ({ op: 'track.add', trackId: `trk_mx${String(i + 1).padStart(2, '0')}`, name: `Track ${TRACKS.length + i + 1}`, channels: 1 }));
    await engine.call('command.execute', {
      commands: [
        ...extra,
        { op: 'bus.add', busId: 'bus_mx_verb', name: 'Verb' },
        { op: 'bus.add', busId: 'bus_mx_delay', name: 'Delay' },
        { op: 'send.add', sendId: 'snd_mx_verb', trackId: 'trk_voxlead', busId: 'bus_mx_verb', levelMilliDb: -6000, pre: false },
        { op: 'send.add', sendId: 'snd_mx_delay', trackId: 'trk_voxlead', busId: 'bus_mx_delay', levelMilliDb: -12000, pre: true },
      ],
    });
    await expect(page.locator('[data-part-item="strip"]:not([data-part-key])')).toHaveCount(24);
    const racks = page.locator('[data-part="mixer-racks"]');
    await racks.getByTestId('rack-sends').click();
    await expect(racks.locator('button[aria-pressed="true"]')).toHaveCount(2);
    await scrollTo('mixer');
    await shoot(
      page,
      'MixConsole: two racks lit',
      'mixconsole-a: the rack switches as a labelled segmented control, Inserts and Sends lit (two at most; a third lit drops the earliest), each strip showing its insert rack and then its sends rack in boxes of the same height, Vox Lead\'s sends to Verb and Delay, a bus\'s Sends and the master\'s Sends empty boxes, the master\'s Inserts its insert rack (m6c-ui-master-channel). The scale reads +6, 0, -6, -12, -24, -40, -60 with signs; at the default 280 px the labels that would collide leave. The master stays at the right with a shadow on its left. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/mixconsole-a.png.',
      { number: next(), ...feature },
    );
    // The lower zone at 372 px: the fader grows to two cap heights and the scale shows every label.
    const separator = page.getByTestId('separator-lower');
    const zone = page.getByTestId('zone-lower');
    const height = async () => Math.round((await zone.boundingBox())!.height);
    const resizeLower = async (to: number) => {
      const box = (await separator.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const delta = to - (await height());
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - delta / 2, { steps: 4 });
      await page.mouse.move(x, y - delta, { steps: 4 });
      await page.mouse.up();
      await expect.poll(height).toBeGreaterThanOrEqual(to - 1);
      await expect.poll(height).toBeLessThanOrEqual(to + 1);
    };
    await resizeLower(372);
    await page.getByTestId('mixer-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await shoot(
      page,
      'MixConsole: the lower zone at 372 px, scrolled to the buses',
      'The same at a taller lower zone: the fixed rows first, then the fader up to two cap heights, then the two racks at their full 40 px. Scrolled to the end, the buses and Add Bus meet the pinned master, which never scrolls away. Reference: mix-ai/shots/mixconsole-a.png.',
      { number: next(), ...feature },
    );
    await resizeLower(280);
    await page.getByTestId('mixer-scroll').evaluate((el) => (el.scrollLeft = 0));
    await page.getByTestId('mixer-strip-trk_voxlead').locator('.nametag').click();
    await expect(page.getByTestId('mixer-strip-trk_voxlead').locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('track-header-trk_voxlead')).toHaveClass(/\bsel\b/);
    await shoot(
      page,
      'MixConsole: a strip clicked and selected',
      'A click on Vox Lead\'s name tag (or the strip\'s blank area) selects the track, as a click on its header does: the strip\'s top line and its name tag pressed (aria-pressed), the header\'s selection, the Inspector and the Channel zone follow. Ctrl toggles and Shift extends as in the track list; a fader, a button, a knob or a slot selects nothing; Enter or Space on the focused name tag selects too. Reference: mix-ai/shots/mixconsole-a.png (the selected strip).',
      { number: next(), ...feature },
    );
    await racks.getByTestId('rack-sends').click();
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: MixConsole states to ${number - 1} in ${OUT}`);
});

// ---- 75 to 80 (m5c-ui-start-projects; UI redesign 11.1): the start view's form and
// recent list, its states, and the project menu, appended after the states
// before it (state 29 shows the start view on a relaunch). References:
// arrange/shots/start-a.png and transport-a-state3.png.
const START_FEATURE = 'm5c-ui-start-projects';

test('Start view and project menu tour (m5c-ui-start-projects)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== START_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(74, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: START_FEATURE };
  // The start view shows its folders: SIANN_UX_SCRATCH names a folder to seed them in, so that
  // no home path is in a screenshot meant for a public pull request (default: the temp folder).
  scratch = fs.mkdtempSync(path.join(process.env.SIANN_UX_SCRATCH || os.tmpdir(), 'siann-ux-start-'));
  try {
    const bundle = prepareBundle();
    const projectsDir = path.join(scratch, 'projects');
    fs.mkdirSync(projectsDir, { recursive: true });
    const userData = path.join(scratch, 'user-data-start');
    fs.mkdirSync(userData, { recursive: true });
    const day = 86_400_000;
    fs.writeFileSync(
      path.join(userData, 'recent-projects.json'),
      JSON.stringify({
        schema: 'siann.recent.v2',
        recent: [
          { path: path.join(scratch, 'Deleted song.siann'), openedAt: new Date(Date.now() - 3_600_000).toISOString() },
          { path: bundle, openedAt: new Date(Date.now() - day).toISOString() },
        ],
        folder: projectsDir,
      }),
    );
    const env: Record<string, string | undefined> = {
      ...process.env,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      SIANN_USER_DATA: userData,
      SIANN_PROJECTS_DIR: projectsDir,
      SIANN_SHELL_BACKOFF_MS: '50',
      SIANN_SHELL_TEST: '1',
      SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake']),
    };
    delete env.SIANN_SESSION_DIR;
    app = await launchElectron({ args: [MAIN], languages: LANGUAGES, cwd: APP_DIR, env });
    page = await app.firstWindow();
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('start-where')).toHaveText(/\.siann$/);
    await page.getByTestId('start-recent-2').hover();
    await shoot(page, 'Start view: the form and the recent list', 'The new project form (its name, its place with Browse…, "Will create" and the full path, the tempo and the device\'s sample rate, Create with Enter) beside the recent projects: a filter, each row its name over its folder and when it was opened (the full date in the tooltip), the missing one as "Folder not found", the row under the pointer with its ⋯ button, Open other… with its key and the count. Reference: arrange/shots/start-a.png.', { number: next(), ...feature });
    // A name that exists: the clash line with the free name.
    fs.mkdirSync(path.join(projectsDir, 'Night Drive.siann'), { recursive: true });
    fs.writeFileSync(path.join(projectsDir, 'Night Drive.siann', 'session.json'), '{}');
    await page.getByTestId('start-name').fill('Night Drive');
    await expect(page.getByTestId('start-clash')).toBeVisible();
    await shoot(page, 'Start view: a name that is taken', '"Night Drive" exists in the folder: Create is disabled, nothing is sent and nothing on disk changes; the line under the name says so and offers the first free name ("Night Drive 2") as a button. Reference: arrange/mockup.html, start-a\'s name check.', { number: next(), ...feature });
    await page.getByTestId('start-name').fill('Night Drive Remix');
    // The filter with nothing matching.
    await page.getByTestId('start-filter').fill('zzz');
    await shoot(page, 'Start view: a filter with no match', 'The filter narrows the list by name; with nothing left, one quiet row says so, and the count line counts the rows shown (0 projects), as the mockup\'s does.', { number: next(), ...feature });
    await page.getByTestId('start-filter').fill('');
    // The missing row's menu, from its "⋯" button (Enter on the row asks where the project went:
    // m5c-ui-feedback-window, the Messages tour's last state).
    await page.getByTestId('start-recent-1').hover();
    await page.getByTestId('start-more-1').click();
    await expect(page.getByTestId('start-row-menu')).toBeVisible();
    await shoot(page, 'Start view: a missing project\'s menu', 'The "⋯" button of a project whose folder is gone opens its menu at the row, which holds Remove from list alone: the record loses the entry, the disk is not touched. A live row\'s menu has Open, Show in folder and Remove from list. Enter on the missing row asks where the project went (the Messages tour).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('start-row-menu')).toHaveCount(0);
    // The project open: the top bar's name with its menu.
    await page.getByTestId('start-recent-2').click();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('start-view')).toHaveCount(0);
    const name = page.getByTestId('session-name');
    await expect(name).toHaveAttribute('aria-haspopup', 'menu');
    const engine = await engineClient(page);
    await engine.call('command.execute', { commands: [{ op: 'track.add', trackId: 'trk_tour_new', name: 'New idea', channels: 2 }] });
    engine.close();
    await expect(name).toHaveAttribute('data-unsaved', 'true');
    await name.click();
    await expect(page.getByTestId('project-menu')).toBeVisible();
    await shoot(page, 'Project menu: changed since the save', 'A click on the project\'s name (its dot: changed since the last save) opens its menu: the first line says the saved state in words (no Save yet in this run, so "1 change since it was opened"; after a Save, "Last saved 14:02, 1 change since"), then Save, Rename Project…, Show in File Manager, Export Audio Mixdown… and Close Project; the recent projects stand before Close Project when another one can be opened (none here: the only other entry is missing). Reference: arrange/shots/transport-a-state3.png.', { number: next(), ...feature });
    await page.getByTestId('project-menu-project.save').click();
    await expect(name).not.toHaveAttribute('data-unsaved', 'true');
    await name.click();
    await shoot(page, 'Project menu: saved', 'After Save the dot is gone and the first line reads "Saved" with the time.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: start view states to ${number - 1} in ${OUT}`);
});

// ---- 81 to 90 (AI plans tour; m5c-ui-plans; UI redesign 4.4, 4.5, 11.1 "AI plans";
// mix-ai/shots/plans-a.png): the Plans tab with no agent (how to connect:
// the address and Copy, the key never drawn), then with one: a waiting plan
// with a partial selection (what becomes of the rest), listening (B: the
// ticks locked), Reject... asking why, a plan that needs an update with "Ask
// <agent> to redo it", and History: Applied N / M with Undo this plan,
// Rejected with the reason, Undone; Technical details open; and the
// composer's context tag for a selected track, the toasts gone.
const PLANS_FEATURE = 'm5c-ui-plans';

test('AI plans tour (m5c-ui-plans)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== PLANS_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(80, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: PLANS_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-plans-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    engine = await engineClient(page);
    if ((await page.getByTestId('zone-right').getAttribute('data-visible')) !== 'true') await page.getByTestId('plans-button').click();
    await page.getByTestId('tab-right-plans').click();
    // No agent: how to connect.
    await expect(page.getByTestId('agent-connect')).toBeVisible();
    await expect(page.getByTestId('agent-connect-address')).toContainText('127.0.0.1');
    await shoot(page, 'AI plans: no agent connected', 'No AI assistant is connected: the Plans tab explains how to connect one: the MCP address (127.0.0.1 and the engine\'s port) with Copy, which puts the address and the key on the clipboard from the main process (the key is never drawn and never reaches the window), and the warning that whoever has the key can change the project. At the tab\'s foot the box is dimmed and reads "Connect an AI assistant to ask it for changes here" (plans-a\'s column D). Reference: mix-ai/shots/plans-a.png (the empty state).', { number: next(), ...feature });
    await page.getByTestId('agent-connect-copy').click();
    await expect(page.getByTestId('agent-connect-copied')).toHaveAttribute('data-ok', 'true');
    await shoot(page, 'AI plans: connection copied', 'Copy pressed: "Copied" beside the button; the clipboard holds the address and the Authorization header with the key, none of it in the page.', { number: next(), ...feature });

    const client = await agent();
    const lift = [
      { op: 'track.add', trackId: 'trk_pad', name: 'Pad', channels: 2 },
      { op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -6000 },
      { op: 'track.set_pan', trackId: 'trk_keys', pan: -2000 },
      { op: 'track.set_mute', trackId: 'trk_fx', mute: false },
      { op: 'track.rename', trackId: 'trk_fx', name: 'FX Riser' },
    ];
    const liftHash = (await client.tool('submit_plan', { steps: lift, title: 'Lift the chorus', intent: 'Add a pad under the chorus, bring the backing vocals forward and wake the riser up.' })).hash as string;
    const tidy = [{ op: 'track.set_gain', trackId: 'trk_kick', gainMilliDb: 3000 }];
    const tidyHash = (await client.tool('submit_plan', { steps: tidy, title: 'Louder kick' })).hash as string;
    // Both arrived (the newest takes the card), then the first one chosen.
    await selectPlan(page, tidyHash);
    await selectPlan(page, liftHash);
    await expect(page.getByTestId('plan-group-waiting')).toBeVisible();
    await scrollTo('plan-review');
    // A plan that has just taken the card settles first (plans/selection.ts, APPLY_SETTLE_MS): the shot shows Apply as it is at rest.
    await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
    await shoot(page, 'AI plans: waiting for you', `Two plans wait (${hash8(liftHash)} on the card, ${hash8(tidyHash)} as a row under it): "Waiting for you · 2" heads them apart from History, with "No. 1" at the right (the card's place among them by arrival: it came first; plans-a's "第 1 份"). The card: the badge, the title and the intent, "by ux-tour · <time> · 5 changes" (no hash, no revision), the five changes in user wording, the A/B block, Reject... and "Apply 5 / 5". Reference: mix-ai/shots/plans-a.png.`, { number: next(), ...feature });
    for (const step of [2, 4]) await page.getByTestId(`step-${step}`).getByRole('checkbox').uncheck();
    await expect(page.getByTestId('plan-rest')).toBeVisible();
    await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
    await shoot(page, 'AI plans: a partial selection says what happens to the rest', 'Changes 3 and 5 unticked: the primary reads "Apply 3 / 5" and the line above it says the 2 unticked changes go back to ux-tour; the plan stays waiting and whole until Apply.', { number: next(), ...feature });
    await page.getByTestId('plan-listen-b').click();
    await expect(page.getByTestId('plan-ticks-locked')).toBeVisible();
    await expect(page.getByTestId('audition-banner')).toBeVisible();
    // What is heard is what is ticked, so Apply 3 / 5 can run from here.
    await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
    await shoot(page, 'AI plans: listening to the plan', 'B ("Changed") pressed: the three ticked changes are heard as a preview and the project is unchanged; the banner says so with Stop listening (Esc); the steps head reads "Changes · listening to 3" with "Ticks locked" at its right, on one line (the whole reason in its tooltip); Apply 3 / 5 stays enabled, since what is heard is what is ticked; the plan is still waiting and whole. A ("Original") stops.', { number: next(), ...feature });
    await page.getByTestId('plan-listen-a').click();
    await expect(page.getByTestId('audition-banner')).toHaveCount(0);
    await page.getByTestId('plan-technical').click();
    await expect(page.getByTestId('plan-technical-body')).toBeVisible();
    await shoot(page, 'AI plans: technical details', 'Technical details opened at the card\'s foot: the plan\'s hash, its base revision and each change\'s raw command, here and nowhere else on the card.', { number: next(), ...feature });
    await page.getByTestId('plan-technical').click();
    await page.getByTestId('plan-approve-apply').click();
    const listed = (await engine.call('plan.list')).plans as Array<Record<string, unknown>>;
    const subHash = listed.find((p) => p.parentPlan === liftHash)!.hash as string;
    await expect(page.getByTestId(`plan-undo-${hash8(subHash)}`)).toBeVisible();

    // Reject... asks why.
    await selectPlan(page, tidyHash);
    await page.getByTestId('plan-reject').click();
    await page.getByTestId('plan-note').fill('Kick is loud enough already');
    await scrollTo('plan-review');
    await shoot(page, 'AI plans: Reject asks why', 'Reject... opened "Why not? (ux-tour reads this)" with Cancel and Send rejection; History below holds the applied plan, "Applied 3 / 5", "2 changes returned to ux-tour" and Undo this plan.', { number: next(), ...feature });
    await page.getByTestId('plan-reject').click();
    await expect(page.getByTestId(`plan-state-${hash8(tidyHash)}`)).toHaveAttribute('data-state', 'rejected');

    // Needs update, and Ask ux-tour to redo it.
    const vox = [{ op: 'track.set_gain', trackId: 'trk_voxlead', gainMilliDb: -1000 }];
    const voxHash = (await client.tool('submit_plan', { steps: vox, title: 'Tuck the lead vocal' })).hash as string;
    await selectPlan(page, voxHash);
    await engine.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_voxlead', gainMilliDb: 500 }] });
    await expect(page.getByTestId('plan-stale-reasons')).toBeVisible();
    await expect(page.getByTestId('plan-redo')).toBeVisible();
    await scrollTo('plan-review');
    await shoot(page, 'AI plans: needs update', `The plan (${hash8(voxHash)}) needs an update: another client set the Vox Lead volume, and the notice says what changed ("Vox Lead: volume was ${formatMilliDb(1500)}, now ${formatMilliDb(500)}"); nothing to hear or apply; "Ask ux-tour to redo it" sends ux-tour a request naming the plan and the change. History: Applied 3 / 5 with Undo, Rejected with the reason.`, { number: next(), ...feature });

    // History: Undo this plan.
    await page.getByTestId(`plan-undo-${hash8(subHash)}`).click();
    await expect(page.getByTestId(`plan-undo-${hash8(subHash)}`)).toHaveCount(0);
    await scrollTo('plan-review');
    await shoot(page, 'AI plans: history after Undo this plan', 'Undo this plan (plan.rollback) took the applied changes back out as one new revision: its row reads Undone; the rejected plan keeps its reason; the plan that needs an update still waits.', { number: next(), ...feature });

    // The composer's context tag: Vox BG selected, the plan toasts gone so the box shows.
    await page.getByTestId('track-header-trk_voxbg').click({ position: { x: 4, y: 4 } });
    await expect(page.getByTestId('composer-about')).toBeVisible();
    await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 30_000 });
    await shoot(page, 'AI plans: the composer names the selected track', 'Vox BG selected: inside the "ask the agent" box, above its input row, the tag "About: Vox BG (the selected track)" with the track\'s colour dot and its x, which sends the next request without the selection (until the selection changes). The group heads carry plans-a\'s right-hand figures: the history\'s count beside "History". Reference: mix-ai/shots/plans-a.png column A.', { number: next(), ...feature });
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: AI plans states to ${number - 1} in ${OUT}`);
});

// ---- 91 to 98: the toolbar, the ruler and the marker head
// (m5c-ui-toolbar-ruler; UI redesign 3.2, 3.6, 11.1; the UX review's arrange
// mockup, toolbar-a and ruler-markers), appended after the AI plans tour's: the grid menu with its
// note values and Triplets, a tool's tooltip, the hint line, the zoom control,
// the ruler's menu, the marker head's Go to list; then, with the locators at
// 5.1 and 9.1, cycle on, a named marker and a cycle marker, the locator band's
// text, the Go to list with its Cycle markers section and a cycle marker's
// menu (ruler-markers.png, ruler-markers-state2.png and -state3.png).
const TOOLBAR_RULER_FEATURE = 'm5c-ui-toolbar-ruler';

test('Toolbar and ruler tour (m5c-ui-toolbar-ruler)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== TOOLBAR_RULER_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(90, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: TOOLBAR_RULER_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-toolbar-ruler-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    await page.getByTestId('grid-type').click();
    await expect(page.getByTestId('grid-type-menu')).toBeVisible();
    await shoot(page, 'Toolbar: the grid menu', 'The grid field opens "Grid spacing": Bar, Beat, 1/2 to 1/32, Triplets (disabled with its reason for Bar, Beat and Adapt to Zoom) and Adapt to Zoom, the default, with "finer as you zoom in". The hint at the toolbar\'s right says what snapping does. Reference: 2026-12-20-siann-ux-review/arrange/shots/toolbar-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    // Opened by the keyboard's focus, with the pointer off the tools: a
    // hover's tooltip closes when the pointer leaves the tool, and the window
    // can report a leave before the screenshot is taken.
    await page.mouse.move(canvas.x + 300, canvas.y + 200);
    await page.getByTestId('tool-split').focus();
    await expect(page.getByTestId('tool-tooltip')).toBeVisible();
    await expect(page.getByTestId('tool-tooltip').locator('small')).not.toBeEmpty();
    await shoot(page, 'Toolbar: a tool\'s tooltip and the hint line', 'The keyboard\'s focus on the Split tool (or the pointer over it) opens the shared two-line tooltip: the name, its key from the preset and one sentence of how to use it. With no clip selected the info line names the active tool, its sentence and F9 / F10. Reference: toolbar-a-state3.png.', { number: next(), ...feature });
    // Still open once the screenshot is taken: the shot shows it.
    await expect(page.getByTestId('tool-tooltip')).toBeVisible();
    await page.getByTestId('tool-split').blur();
    await expect(page.getByTestId('tool-tooltip')).toHaveCount(0);
    await page.locator('.zoomer [data-command="view.zoomIn"]').hover();
    await shoot(page, 'Event display: the zoom control', 'The zoom control at the event display\'s lower right: zoom out, the slider, zoom in, Full, Selection (disabled while no clip is selected), tracks shorter and taller; each names its key. Reference: toolbar-a.png.', { number: next(), ...feature });
    await page.mouse.click(canvas.x + 300, canvas.y + 20, { button: 'right' });
    await expect(page.getByTestId('ruler-menu')).toBeVisible();
    await shoot(page, 'Ruler: its context menu', 'A right-click on the ruler: the position in bars and beats, Move cursor here, Set left locator here (Ctrl+click), Set right locator here (Alt+click), and Add marker here. Reference: ruler-markers.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.getByTestId('marker-add').click();
    await page.getByTestId('marker-go-to').click();
    await expect(page.getByTestId('marker-go-menu')).toBeVisible();
    await shoot(page, 'Marker head: + Marker, + Cycle and the Go to list', 'The marker head has + Marker, + Cycle (disabled until the locators are set, with the reason) and Go to, which lists the position markers with their positions and keys, then the cycle markers. Reference: ruler-markers.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('marker-go-menu')).toHaveCount(0);
    // The locators at 5.1 and 9.1 (120 BPM in 4/4: a bar is two seconds), a
    // named marker at 3.1 and a cycle marker "Loop" over 9.1 to 13.1; cycle on.
    const BAR = 2 * RATE;
    engine = await engineClient(page);
    await engine.call('command.execute', {
      commands: [
        { op: 'session.set_locators', left: String(4 * BAR), right: String(8 * BAR) },
        { op: 'marker.add', markerId: 'mk_tour_verse', position: String(2 * BAR), name: 'Verse' },
        { op: 'marker.add', markerId: 'mk_tour_loop', position: String(8 * BAR), length: String(4 * BAR), name: 'Loop' },
      ],
    });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): unknown[] } }).__siannTimeline.markers().length)).toBe(3);
    // From the session's start, zoomed out until 28 seconds (bar 15) are in view.
    const viewOf = () => page.evaluate(() => (window as unknown as { __siannTimeline: { view(): { framesPerPixel: number; width: number } } }).__siannTimeline.view());
    await page.mouse.click(canvas.x + canvas.width - 20, canvas.y + canvas.height - 40);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+KeyF');
    for (let i = 0; i < 16; i += 1) {
      const v = await viewOf();
      if (v.framesPerPixel * v.width >= RATE * 28) break;
      await page.keyboard.press('KeyG');
      await expect.poll(async () => (await viewOf()).framesPerPixel).toBeGreaterThan(v.framesPerPixel);
    }
    await page.getByTestId('transport-cycle').click();
    await expect(page.getByTestId('transport-cycle')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await shoot(page, 'Ruler: the locator band with cycle on, and the markers', 'The locators at 5.1 and 9.1 with cycle on: the band reads "L 5.1", the catalog\'s Cycle and "9.1 R" (bar.beat, as the top bar\'s locator cell; no tick count), the lanes under it tinted. The marker row shows marker 1 at the cursor, "Verse" at 3.1 and the cycle marker "Loop" over 9.1 to 13.1. Reference: ruler-markers.png.', { number: next(), ...feature });
    await page.getByTestId('marker-go-to').click();
    await expect(page.getByTestId('marker-go-menu')).toBeVisible();
    await expect(page.getByTestId('marker-go-menu').locator('.mh')).toHaveCount(2);
    await shoot(page, 'Marker head: the Go to list with its cycle markers', 'Go to lists, under "Markers", the position markers in position order with their bar.beat position, number and name ("(unnamed)" without one) and the key of Go to Marker N, then, under "Cycle markers", "Loop", which sets the locators to its range. + Cycle is enabled now that the locators are set. Reference: ruler-markers-state3.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('marker-go-menu')).toHaveCount(0);
    const loop = (await page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): Array<{ id: string; label: { x: number } }> } }).__siannTimeline.markers())).find((s) => s.id === 'mk_tour_loop')!;
    await page.mouse.click(canvas.x + loop.label.x + 4, canvas.y + 50, { button: 'right' });
    await expect(page.getByTestId('marker-menu')).toBeVisible();
    await shoot(page, 'Marker row: a cycle marker\'s menu', 'A right-click on the cycle marker "Loop" selects it and opens its menu: Rename (double-click), Move cursor to marker, Set locators to this range, Zoom to this range, and Delete marker (Delete). Reference: ruler-markers-state2.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: toolbar and ruler states to ${number - 1} in ${OUT}`);
});

// m5c-ui-media-meter (UI redesign 11.1, "The Media tab", "Import options",
// "The Meter tab", "The DSP panel"): appended states. References (Chinese
// only): 2026-12-20-siann-ux-review/mix-ai/shots/media.png, meter.png and
// dialogs.png.
const MEDIA_METER_FEATURE = 'm5c-ui-media-meter';

test('Media and meter tour (m5c-ui-media-meter)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== MEDIA_METER_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(98, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: MEDIA_METER_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-media-meter-'));
  let engine: EngineClient | undefined;
  try {
    // The empty project's drop zone (the mix-ai mockup's media section, 空白專案時): a project with no media.
    const empty = path.join(scratch, 'empty', 'Untitled.siann');
    fs.mkdirSync(path.dirname(empty), { recursive: true });
    cli('create', empty, '--name', 'UX Tour', '--rate', String(RATE));
    await launch(path.dirname(empty));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await page.getByTestId('tab-right-media').click();
    await expect(page.getByTestId('media-drop-zone')).toBeVisible();
    await shoot(page, 'Media tab: the empty project\'s drop zone', 'A project with no media: the tool row (the search, All 0 / Unused 0 and "Import audio files…") over the drop zone, which names the formats it takes and the session\'s rate files are converted to; no head, no rows and no footer. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/media.png (空白專案時).', { number: next(), ...feature });
    await app!.close();
    app = undefined;
    const bundle = prepareBundle();
    // An unused file for the Unused filter and the footer's Remove.
    const extra = path.join(scratch, 'audio', 'pad_swell.wav');
    writeWav(extra, 2, (t) => 0.3 * Math.sin(TAU * 220 * t) * Math.min(1, t));
    cli('import', bundle, extra, '--media-id', 'med_padswell');
    cliExec(bundle, { op: 'media.rename', mediaId: 'med_padswell', name: 'pad_swell.wav' });
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await page.getByTestId('tab-right-media').click();
    await expect(page.getByTestId('media-tab')).toBeVisible();
    await page.getByTestId('media-row-med_padswell').click();
    await expect(page.locator('.mrow canvas.wf').first()).toBeVisible();
    // Every row's waveform is drawn before the shot (the peaks arrive per file).
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLCanvasElement>('.media-tab .mrow canvas.wf')].filter((el) => {
            const context = el.getContext('2d');
            if (!context || el.width === 0 || el.height === 0) return true;
            const data = context.getImageData(0, 0, el.width, el.height).data;
            for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
            return true;
          }).length,
        ),
      )
      .toBe(0);
    await shoot(page, 'Media tab: waveforms, the filter and the footer', 'The Media tab: the search, All N / Unused N and "Import audio files…"; one row per file with its waveform, name, length, the channel badge and its use count or "Unused" (no rate column). The unused pad_swell.wav is selected: the footer names it and holds Insert at cursor (Enter), Rename (F2) and Remove. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/media.png.', { number: next(), ...feature });
    await page.getByTestId('media-row-med_kick').click();
    await expect(page.getByTestId('media-remove')).toBeDisabled();
    await shoot(page, 'Media tab: a used file cannot be removed', 'A file that clips use is selected: Remove is disabled and the footer says why ("used by N clips, so it cannot be removed"). Reference: media.png.', { number: next(), ...feature });
    await app!.evaluate(({ dialog }, files) => {
      (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, [extra, path.join(scratch, 'audio', 'kick.wav'), path.join(scratch, 'audio', 'snare.wav')]);
    await page.getByTestId('track-header-trk_voxbg').click();
    await page.getByTestId('tab-right-media').click();
    await page.getByTestId('media-import').click();
    await expect(page.getByTestId('import-dialog')).toBeVisible();
    await shoot(page, 'Import options', 'After files are chosen (or dropped on the Media tab) the import options ask where they go: the media list only, on the selected track (Vox BG) one after another from the cursor, or each file on a new track; the formats and the conversion to the project\'s rate, and "Remember my choice". Reference: 2026-12-20-siann-ux-review/mix-ai/shots/dialogs.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    // A damaged file: the import fails and a sentence says why, never the bare code (report section 6).
    const broken = path.join(scratch, 'audio', 'broken.wav');
    writeWav(broken, 1, (t) => 0.3 * Math.sin(TAU * 330 * t));
    fs.truncateSync(broken, 200);
    await app!.evaluate(({ dialog }, files) => {
      (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, [broken]);
    await page.getByTestId('media-import').click();
    await expect(page.getByTestId('import-dialog')).toBeVisible();
    await page.getByTestId('import-mode-list').check();
    await page.getByTestId('import-confirm').click();
    await expect(page.getByTestId('toast-message').last()).toContainText('broken.wav');
    await expect(page.locator('[data-testid^="media-importing-"]')).toHaveCount(0);
    // The toast has slid in (1.6: 160 ms) before the shot.
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.toast')].flatMap((el) => el.getAnimations()).filter((a) => a.playState === 'running').length)).toBe(0);
    await shoot(page, 'Media tab: an explained import failure', 'A damaged WAV chosen with Import: the import fails, nothing is added to the list, and the toast says in one sentence which file and why ("the file is damaged or cannot be read as audio"), never the engine\'s code. Reference: the UX report, section 6.', { number: next(), ...feature });
    while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();
    await expect(page.getByTestId('toast')).toHaveCount(0);
    // The Meter tab while the session plays.
    await page.getByTestId('tab-right-meter').click();
    await expect(page.getByTestId('meter-panel')).toBeVisible();
    engine = await engineClient(page);
    await engine.call('transport.play');
    await expect(page.getByTestId('loudness-short-term')).toHaveText(/^[-+]?\d+\.\d$/, { timeout: 10_000 });
    await expect(page.getByTestId('meter-delta')).not.toBeEmpty({ timeout: 10_000 });
    await shoot(page, 'Meter tab: the big meter and the loudness target', 'The Meter tab while the session plays: the master\'s two channels over the tab\'s height with the scale, the peak value; short-term loudness large with its bar and the target\'s line, momentary and integrated, the target (-14 LUFS by default) and the line comparing the integrated value, "Reset on play" and Reset meters. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/meter.png.', { number: next(), ...feature });
    await page.getByTestId('meter-options').click();
    await expect(page.getByTestId('meter-options-menu')).toBeVisible();
    await shoot(page, 'Meter tab: the options menu', 'The gear at the head\'s right opens the meter options: the peak line\'s hold (1.5 s or until reset), reset loudness when playback starts, and the loudness target. Reference: dialogs.png (電平表選項).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.locator('[data-part="dsp-load"]').click();
    await expect(page.getByTestId('dsp-panel')).toBeVisible();
    await expect(page.getByTestId('dsp-average')).toHaveText(/^\d+%$/);
    await shoot(page, 'DSP panel', 'A click on the top bar\'s DSP load opens its panel: the average and peak load with bars, the dropouts, the device line (device · buffer · latency) and "Audio settings…", which opens Studio Setup. Reference: meter.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await engine.call('transport.stop');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: media and meter states to ${number - 1} in ${OUT}`);
});

// ---- 107 onward (m5c-ui-inserts; UI redesign 3.4, 11.1 "Inserts and the
// plugin picker"; the mix-ai mockup's inserts-a and inserts-states), appended
// after the toolbar and ruler tour's: the first-use question naming the file,
// the picker at the slot with Recently used and All plugins, a loaded slot's
// menu, the failed panel of a library that does not load (a text file named
// broken.clap in a second plugin folder), a missing slot and its menu, a slot
// not allowed yet and its menu. Reading the list, none found and being
// checked cannot be held against the real engine: unit renders only.
const INSERTS_FEATURE = 'm5c-ui-inserts';

test('Inserts tour (m5c-ui-inserts)', async () => {
  test.skip(!TEST_PLUGIN, 'set SIANN_TEST_PLUGIN_CLAP');
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== INSERTS_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(106, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: INSERTS_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-inserts-'));
  try {
    const bundle = prepareBundle();
    // A slot whose plugin is not on this computer, and one of the test plugin, not allowed yet in this user data.
    cliExec(bundle, { op: 'plugin.insert', trackId: 'trk_keys', index: 0, slotId: 'slt_tour_gone', descriptor: { format: 'clap', uid: 'org.example.lsp-compressor', name: 'LSP Compressor', path: path.join(scratch, 'gone', 'LSP Compressor.clap') }, stateBlob: null });
    cliExec(bundle, { op: 'plugin.insert', trackId: 'trk_voxbg', index: 0, slotId: 'slt_tour_wait', descriptor: { format: 'clap', uid: 'org.siann.test-plugin', name: 'SIANN Test Plugin', path: TEST_PLUGIN! }, stateBlob: null });
    const broken = path.join(scratch, 'broken-plugins');
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, 'broken.clap'), 'not a plugin library\n');
    await launch(path.dirname(bundle), { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(TEST_PLUGIN!), '--plugin-dir', broken]) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBeGreaterThan(0);
    await waveformsDrawn();
    await scrollTo('mixer');
    // A missing slot and its menu.
    await expect(page.getByTestId('slot-slt_tour_gone')).toHaveAttribute('data-words', 'missing');
    await page.getByTestId('slot-open-slt_tour_gone').click();
    await expect(page.getByTestId('insert-state-menu')).toBeVisible();
    await shoot(page, 'Insert slot: a plugin missing on this computer', 'Keys\' first slot names a plugin this computer does not have: the warn icon, its name and "Missing" on the warn frame (no code). Any activation opens its menu: "LSP Compressor · Keys slot 1", "Not on this computer" and what that means, Use another plugin… and Remove this slot. Reference: mix-ai/shots/inserts-states.png (state 5).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    // A slot not allowed yet and its menu (before the question below allows the test plugin).
    await expect(page.getByTestId('slot-slt_tour_wait')).toHaveAttribute('data-words', 'notAllowed');
    await page.getByTestId('slot-open-slt_tour_wait').click();
    await expect(page.getByTestId('insert-state-allow')).toBeVisible();
    await shoot(page, 'Insert slot: a plugin not allowed yet', 'Vox BG\'s first slot names a plugin installed but not allowed on this computer: "Locked" on the slot; its menu says the project uses it and you have not allowed it here, then Use another plugin…, Allow… (the question naming the file; the slot loads after SIANN restarts) and Remove this slot. Reference: mix-ai/shots/inserts-states.png (state 6).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    const picker = page.getByTestId('plugin-picker');
    const row = picker.locator(`[data-testid="picker-install"][data-file="${path.basename(TEST_PLUGIN!)}"]`);
    // The first-use question.
    await page.getByTestId('mixer-strip-trk_voxlead').locator('.ins[data-rack="inserts"] .slot.empty').first().click();
    await expect(picker).toBeVisible();
    await page.keyboard.type(path.basename(TEST_PLUGIN!, '.clap'));
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(picker.getByTestId('allow-dialog')).toBeVisible();
    await shoot(page, 'Plugin picker: the first-use question', 'Enter on an install not allowed yet asks first, every time until it is allowed: "Allow "SIANN Test Plugin" to load?", why SIANN asks, and the file\'s whole path; "Allow and insert" is an ordinary primary button (not the agent violet), Cancel allows nothing. Only that button runs plugin.approve, then the insert. Reference: mix-ai/shots/inserts-a.png (#pk) and inserts-states.png.', { number: next(), ...feature });
    await picker.getByTestId('allow-dialog').getByTestId('allow-ok').click();
    await expect(picker).toBeHidden();
    await expect(page.getByTestId('mixer-strip-trk_voxlead').locator('.ins[data-rack="inserts"] .slot:not(.empty)')).toHaveCount(1);
    // The picker with Recently used and All plugins.
    await page.getByTestId('mixer-strip-trk_bass').locator('.ins[data-rack="inserts"] .slot.empty').first().click();
    await expect(picker.locator('.list > .mh').first()).toHaveText(translator(LOCALE as Locale)('picker.recent'));
    await shoot(page, 'Plugin picker: at the slot, Recently used and All plugins', 'A click on an empty slot of Bass opens the picker at that slot: "Insert on Bass · slot 1", the search field with the focus, Recently used (the five last inserted on this computer that are still installed) then All plugins by name, each with its format or "First use: needs your permission", and the key hints. Up and Down move the active row, typing filters, Enter inserts and opens the editor, Esc closes. No categories or vendors. Reference: mix-ai/shots/inserts-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    // A loaded slot's menu.
    const loaded = page.getByTestId('mixer-strip-trk_voxlead').locator('.ins[data-rack="inserts"] .slot:not(.empty)').first();
    await loaded.click({ button: 'right' });
    await expect(page.getByTestId('insert-menu')).toBeVisible();
    await shoot(page, 'Insert slot: its menu', 'A right-click, Shift+F10 or the menu key on a loaded slot: "SIANN Test Plugin · Vox Lead", Open editor (Double-click), Bypass (Click the dot), then Replace plugin… (one revision, one undo) and Remove (Delete) on the error colour. Reference: mix-ai/shots/inserts-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    // The failed panel.
    await page.getByTestId('mixer-strip-trk_bass').locator('.ins[data-rack="inserts"] .slot.empty').first().click();
    await page.keyboard.type('broken');
    await expect(picker.locator('[data-testid="picker-install"][data-file="broken.clap"]')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await picker.getByTestId('allow-dialog').getByTestId('allow-ok').click();
    await expect(picker.getByTestId('picker-state')).toHaveAttribute('data-phase', 'failed');
    await shoot(page, 'Plugin picker: a plugin that could not be loaded', 'Allowed, a library that does not load (a text file named broken.clap): the picker says so in words, that it was not added to the project, Try again and Back to list, and the engine\'s code small at the end. No revision; the install stays not allowed. Reference: mix-ai/shots/inserts-states.png (state 4).', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: inserts states to ${number - 1} in ${OUT}`);
});

// The event display's menus and the automation lanes
// (m5c-ui-clips-automation; UI redesign 11.1; the arrange review's
// event-display-a and automation-a): states appended after the others, their
// numbers from the highest so far plus one.
const CLIPS_AUTOMATION_FEATURE = 'm5c-ui-clips-automation';

test('Event display menus and automation lanes tour (m5c-ui-clips-automation)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== CLIPS_AUTOMATION_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(112, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: CLIPS_AUTOMATION_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-clips-automation-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    // The session's clips are in the read model before they are counted (connected comes first).
    await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBeGreaterThan(0);
    await waveformsDrawn();
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    engine = await engineClient(page);
    const clips = await timeline<Rect[]>('clips');
    const first = clips.find((c) => c.width > 120) ?? clips[0]!;
    await page.mouse.click(canvas.x + first.x + first.width / 2, canvas.y + first.y + first.height / 2, { button: 'right' });
    await expect(page.getByTestId('clip-menu')).toBeVisible();
    await shoot(page, 'Event display: a clip\'s menu', 'A right-click on a clip selects it and opens its menu: its title, then Cut, Copy, Duplicate, Repeat… and Delete; Split at Cursor (disabled with its reason while the cursor is not over the clip), Glue and Mute; Locators to Selection, Loop Selection and Zoom to Clip; Open in Editor and Show in Media, each with its key from the preset. Reference: 2026-12-20-siann-ux-review/arrange/shots/event-display-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('clip-menu')).toHaveCount(0);
    // At this window with the side zones open the tip is whole in every language, also beside a fade's curve button
    // (the review of 2026-12-29: an English tip cut to "Underlined values can b..." in these shots).
    const tipWhole = async (state: string): Promise<void> => {
      const tip = page.getByTestId('info-line').locator('.tip');
      for (const zone of ['left', 'right']) await expect(page.getByTestId(`zone-${zone}`), state).toBeVisible();
      await expect(tip, `${state}: the tip is shown`).toBeVisible();
      expect(await tip.evaluate((el) => el.scrollWidth - el.clientWidth), `${state}: the tip is whole`).toBeLessThanOrEqual(0);
    };
    await tipWhole('a selected clip');
    await shoot(page, 'Info line: a selected clip', 'The selected clip\'s info line: its colour and title, then Start, End, Length, Offset, Volume, Fade In and Fade Out; the six values that can be typed are underlined, and the tip at the right says so, whole. Reference: event-display-a.png.', { number: next(), ...feature });
    // The fade curve's menu: the clip gets a fade in, whose curve button opens it.
    await engine.call('command.execute', { commands: [{ op: 'clip.set_fade', clipId: first.clipId, fadeIn: { length: '4800', curve: 'linear' } }] });
    await expect(page.getByTestId('info-curve-fadeIn')).toBeVisible();
    await tipWhole('a clip with a fade and its curve button');
    await page.getByTestId('info-curve-fadeIn').click();
    await expect(page.getByTestId('fade-curve-menu')).toBeVisible();
    await shoot(page, 'Info line: the fade curve menu', 'Beside a fade\'s value the curve button opens its menu: Linear and Equal power, the clip\'s curve checked; a choice is one command over every selected clip with that fade (a double-click on the fade still switches it). Reference: event-display-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('fade-curve-menu')).toHaveCount(0);
    await engine.call('session.undo');
    await page.mouse.click(canvas.x + canvas.width - 20, canvas.y + canvas.height - 40, { button: 'right' });
    await expect(page.getByTestId('event-display-menu')).toBeVisible();
    await shoot(page, 'Event display: the menu of empty space', 'A right-click on empty space: Paste and Paste at Origin (disabled, "Nothing copied"), Move cursor here, Add marker here, Import audio here…, Select All, Zoom Full, Media, and under "Tools" the tools with their keys, the active one checked. Reference: event-display-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.mouse.move(canvas.x + first.x + first.width / 2, canvas.y + first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + first.x + first.width / 2 + 60, canvas.y + first.y + first.height / 2, { steps: 6 });
    await expect(page.getByTestId('drag-tooltip').locator('small')).not.toBeEmpty();
    await shoot(page, 'Event display: a clip dragged', 'A clip dragged: the shared two-line tooltip gives the new position and, under it, the move in words ("1 beat later").', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    const points = [[0, -24000], [1, -6000], [2, -6000], [3, 3000], [4, -12000]].map(([quarter, value]) => ({ position: String((quarter! * RATE) / 4), value }));
    await engine.call('command.execute', { commands: [{ op: 'automation.add_lane', laneId: 'lane_kick_gain', target: { ref: 'track:trk_kick', param: 'gain' }, points }] });
    await page.getByTestId('track-lanes-trk_kick').click();
    await expect(page.locator('.lane-head')).toHaveCount(2);
    await shoot(page, 'Automation: a track\'s lanes with their headers and scale', 'The arrow opened Volume and Pan under the first track, 72 px each: each header has the parameter and its menu, its own R and the close button, then "At cursor" and the value at the cursor, and the point count; the rows carry their scale (+6, 0, -12, -40 dB; R, C, L). "+ Add automation lane" ends the track\'s rows. Reference: automation-a.png.', { number: next(), ...feature });
    await page.getByTestId('lane-param-track:trk_kick/gain').click();
    await expect(page.getByTestId('lane-param-menu')).toBeVisible();
    await shoot(page, 'Automation: the parameter menu', 'The parameter\'s button opens the parameters of the channel (Volume, Pan, a send\'s level) and of each insert, the shown one checked. Reference: automation-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    // Volume and Pan shown, no send: nothing to add until Pan's row is closed.
    await expect(page.getByTestId('lane-add-trk_kick')).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('lane-close-track:trk_kick/pan').click();
    await page.getByTestId('lane-add-trk_kick').click();
    await expect(page.getByTestId('lane-add-menu')).toBeVisible();
    await shoot(page, 'Automation: the add menu', 'Pan\'s row closed (its lane stays), "+ Add automation lane" lists the parameters not shown; with every one shown it is disabled, "Every parameter is shown". Reference: automation-a.png.', { number: next(), ...feature });
    await page.getByTestId('lane-add-menu-track:trk_kick/pan').click();
    await expect(page.locator('.lane-head')).toHaveCount(2);
    await page.getByTestId('track-write-trk_kick').click({ button: 'right' });
    await expect(page.getByTestId('write-menu')).toBeVisible();
    await shoot(page, 'Automation: W\'s menu', 'A right-click (or a long press) on W opens "Write mode": Touch, Latch and Write, each with its sentence, then Trim. Reference: automation-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: event display menus and automation lanes states to ${number - 1} in ${OUT}`);
});

// The Channel zone and the Inspector (m5c-ui-channel-inspector; UI redesign
// 11.1; the mix-ai review's channel-a and the arrange review's inspector-a):
// six states appended after the others, their numbers from the highest so far
// plus one.
const CHANNEL_INSPECTOR_FEATURE = 'm5c-ui-channel-inspector';

test('Channel zone and Inspector tour (m5c-ui-channel-inspector)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== CHANNEL_INSPECTOR_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(118, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: CHANNEL_INSPECTOR_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-channel-inspector-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    cliExec(bundle, { op: 'bus.add', busId: 'bus_tour_verb', name: 'Verb' });
    cliExec(bundle, { op: 'send.add', sendId: 'snd_tour_verb', trackId: 'trk_voxlead', busId: 'bus_tour_verb', levelMilliDb: -12000, pre: true });
    cliExec(bundle, { op: 'track.set_notes', trackId: 'trk_voxlead', notes: 'Double the chorus at bar 17\nKeep the breath before the bridge.' });
    await launch(path.dirname(bundle));
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBeGreaterThan(0);
    await waveformsDrawn();
    engine = await engineClient(page);
    await expect(page.locator('.i-empty')).toBeVisible();
    await shoot(page, 'Inspector: nothing selected', 'With no track selected the Inspector shows the project (its name, tracks and buses, length, tempo and rate), Add Track with its key, and the first steps with their keys. Reference: 2026-12-20-siann-ux-review/arrange/shots/inspector-a.png.', { number: next(), ...feature });
    await page.getByTestId('track-header-trk_voxlead').locator('.name').click();
    await expect(page.locator('[data-part="inspector-sends"]')).not.toHaveClass(/\bshut\b/);
    await shoot(page, 'Inspector: a track\'s sections', 'A track selected: each section is one line with its summary (Routing "Input → Output", Inserts "None", Automation "Read", Notepad its first line); Sends holds a send, so it opened by itself. Reference: inspector-a.png.', { number: next(), ...feature });
    await page.getByTestId('inspector-notepad-toggle').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
    await expect(page.locator('[data-part="inspector-notepad"]')).not.toHaveClass(/\bshut\b/);
    await shoot(page, 'Inspector: one section by Ctrl-click', 'Ctrl-click (Cmd-click on macOS) on Notepad\'s head opened it and shut every other section; the sections stay as left for every track and after a restart. Reference: inspector-a.png.', { number: next(), ...feature });
    await page.getByTestId('inspector-sends-add').click();
    await expect(page.getByTestId('send-menu')).toBeVisible();
    await shoot(page, 'Inspector: + on a shut head', 'The + beside a shut head (here Sends) opens its menu and leaves the section shut. Reference: inspector-a.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await page.getByTestId('zone-button-channel').click();
    await expect(page.getByTestId('channel-mixer-strip-trk_voxlead')).toBeVisible();
    await shoot(page, 'Channel zone: the selected track', 'The Channel zone at 148 px: the track\'s head, Routing, Inserts with "+ Insert", Sends with the value whole and "+ Send", then pan, M S R W and record, the fader (at most 240 px), its readout and the name. Reference: 2026-12-20-siann-ux-review/mix-ai/shots/channel-a.png.', { number: next(), ...feature });
    await resize({ width: 1440, height: 600 });
    await expect(page.getByTestId('channel-mixer-strip-trk_voxlead')).toBeVisible();
    await shoot(page, 'Channel zone: a short window', 'A shorter window: the fader gives way down to 140 px and the sections above it scroll as one, with no scrollbar, while pan, the buttons, the readout and the name stay. Reference: channel-a.png.', { number: next(), ...feature });
    await resize(WIDE);
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: Channel zone and Inspector states to ${number - 1} in ${OUT}`);
});


// Messages, the disconnect banner, the Undo offer, About, the dialogs and
// Window > Language (m5c-ui-feedback-window; UI redesign 11.1 "Messages",
// "What is not asked", "What is asked", "The status bar and About"):
// appended after the others, their numbers from the highest so far plus one.
// Every message is raised by the window: a removal's done message, a plan an
// agent submits, Redo with nothing to redo, and an import of a damaged file.
// The Repeat dialog, the close question while recording and the missing
// recent project are the arrange review's dialogs
// (2026-12-20-siann-ux-review/arrange/shots/dialogs.png).
const FEEDBACK_FEATURE = 'm5c-ui-feedback-window';

test('Messages, disconnection and About tour (m5c-ui-feedback-window)', async () => {
  test.setTimeout(420_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== FEEDBACK_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(124, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: FEEDBACK_FEATURE };
  const tr = translator(LOCALE as Locale);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-feedback-'));
  try {
    const bundle = prepareBundle();
    // A recent project whose folder is gone, for the missing project's question.
    const userData = path.join(scratch, `user-data-${path.basename(path.dirname(bundle))}`);
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'recent-projects.json'), JSON.stringify({ schema: 'siann.recent.v2', recent: [{ path: path.join(scratch, 'Old Laptop', 'Old Song.siann'), openedAt: null }] }));
    await launch(path.dirname(bundle), { SIANN_SHELL_BACKOFF_MS: String(RESTART_MS) });
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBeGreaterThan(0);
    await waveformsDrawn();
    // A removal is not asked: its done message offers Undo.
    await page.getByTestId('track-header-trk_voxbg').locator('.name').click();
    await page.keyboard.press('Shift+Delete');
    const removed = page.locator('[data-testid="toast"][data-kind="done"]').filter({ has: page.getByTestId('toast-action') });
    await expect(removed).toBeVisible();
    // An agent submits a plan: the assistant's message with View.
    const client = await agent();
    await client.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: 'trk_kick', gainMilliDb: 3000 }], title: 'Louder kick' });
    await expect(page.locator('[data-testid="toast"][data-kind="assistant"]')).toBeVisible();
    // Redo with nothing to redo: a notice, without a code.
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await expect(page.locator('[data-testid="toast"][data-kind="notice"]')).toBeVisible();
    // A damaged file imported: an error that stays, saying which file and why.
    const broken = path.join(scratch, 'audio', 'broken.wav');
    writeWav(broken, 1, (t) => 0.3 * Math.sin(TAU * 330 * t));
    fs.truncateSync(broken, 200);
    await app!.evaluate(({ dialog }, files) => {
      (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, [broken]);
    await page.getByTestId('tab-right-media').click();
    await page.getByTestId('media-import').click();
    await expect(page.getByTestId('import-dialog')).toBeVisible();
    await page.getByTestId('import-mode-list').check();
    await page.getByTestId('import-confirm').click();
    await expect(page.locator('[data-testid="toast"][data-kind="error"]')).toContainText('broken.wav');
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.toast')].flatMap((el) => el.getAnimations()).filter((a) => a.playState === 'running').length)).toBe(0);
    await page.mouse.move(WIDE.width - 2, 1);
    await shoot(page, 'Messages: the four kinds at the project zone\'s edge', 'Each raised by the window: removing Vox BG was not asked, so its done message says what went and offers Undo (while that revision is the head); an agent\'s plan arrived, so the assistant\'s message offers View; Redo with nothing to redo is a notice without a code; a damaged WAV imported is an error that says which file and why, and stays until closed (the others go by themselves). Each has its kind\'s icon and colour bar; they sit at the lower edge of the project zone, above the zoom control, never over the transport or the mixer. Reference: mix-ai/shots/feedback-a.png.', { number: next(), ...feature });
    await page.getByTestId('messages-button').click();
    await expect(page.getByTestId('message-list')).toBeVisible();
    await shoot(page, 'Messages: Recent messages', 'The status bar\'s Messages opens Recent messages, newest first, each with its kind and time; opening it clears the unread count. Reference: mix-ai/shots/feedback-b.png.', { number: next(), ...feature });
    // Escape closes it, wherever the focus is.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('message-list')).toHaveCount(0);
    await removed.getByTestId('toast-action').click();
    await expect(page.getByTestId('track-header-trk_voxbg')).toBeVisible();
    while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();
    // The engine stops: the banner counts down, with Retry now and Details.
    const pid = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
    process.kill(pid!);
    await expect(page.getByTestId('connection-banner')).toBeVisible();
    await expect(page.getByTestId('connection-banner-seconds')).toBeVisible();
    await shoot(page, 'Disconnected: the banner with its countdown', 'The engine process was killed: the banner (the mockup\'s .banner) says the audio engine stopped responding, counts down to the next start, offers Retry now and Details, and says nothing is lost only because no change was waiting for its answer. Reference: mix-ai/shots/feedback-a.png.', { number: next(), ...feature });
    await page.getByTestId('connection-retry').click();
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 60_000 });
    await expect(page.getByTestId('connection-banner')).toHaveCount(0);
    while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();
    await page.getByTestId('about').click();
    await expect(page.getByTestId('about-panel')).toBeVisible();
    await shoot(page, 'About SIANN: version, licence and source', 'About, as the mix-ai dialogs mockup draws it: the app\'s version, the audio engine with its version and the first 7 characters of its commit, the licence, the source as an underlined link and the language. Only the figures are in the monospaced face. The diagnostics are closed until asked for; the status bar keeps the source link and About. Reference: mix-ai/shots/dialogs.png.', { number: next(), ...feature });
    await page.locator('.about-panel .about-diag > summary').click();
    await expect(page.getByTestId('about-copy')).toBeVisible();
    await shoot(page, 'About SIANN: the diagnostics opened', 'The diagnostics opened: the session, the head revision, what the window holds, the engine\'s whole commit, and the last exit with its last lines (the engine was killed for the banner). Copy diagnostics puts these rows on the clipboard as text, without the engine\'s token or MCP key. Reference: mix-ai/shots/dialogs.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('about-panel')).toBeHidden();

    // Window > Language: the window in Traditional Chinese at once, then back.
    const languageItem: Record<Locale, string> = { en: 'locale.en', 'zh-Hant': 'locale.zhHant', 'zh-Hans': 'locale.zhHans' };
    const other: Locale = LOCALE === 'zh-Hant' ? 'en' : 'zh-Hant';
    await app!.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), languageItem[other]);
    await expect(page.locator('html')).toHaveAttribute('data-locale', other);
    await painted(page);
    await shoot(page, 'Window > Language: the window switched', `Window > Language chose ${other === 'zh-Hant' ? '繁體中文' : 'English'}: every word of the window changed at once, without a restart, and the menu checks the language in use (the native menu itself is not in the screenshot). The run's language is chosen again after this state.`, { number: next(), ...feature });
    await app!.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), languageItem[LOCALE as Locale]);
    await expect(page.locator('html')).toHaveAttribute('data-locale', LOCALE);

    // Repeat (Ctrl+K) on the Keys clip: where the copies go, before anything changes.
    const keys = await clipRect('clp_06_keys');
    const cbox = await canvasBox();
    // Near its start: with the Media tab open the clip runs past the canvas's right edge.
    await page.mouse.click(cbox.x + keys.x + 40, cbox.y + keys.y + keys.height / 2);
    await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_06_keys');
    await page.keyboard.press('ControlOrMeta+KeyK');
    await expect(page.getByTestId('repeat-dialog')).toBeVisible();
    await page.getByTestId('repeat-count').fill('3');
    await expect(page.getByTestId('repeat-range')).toBeVisible();
    await page.mouse.move(WIDE.width - 2, 1);
    await painted(page);
    await shoot(page, 'Repeat: where the copies go', 'Ctrl+K on the Keys clip: the shared dialog names the clip in its title, the row "Number of copies" holds the stepper (1 to 64; Up and Down change it) and its hint, the strip draws the clip and its three copies, one sentence says where they go in bar.beat.sixteenth, and the button says "Repeat 3 times". Enter repeats (it can be undone), Esc cancels. Reference: arrange/shots/dialogs.png.', { number: next(), ...feature });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('repeat-dialog')).toBeHidden();

    // Closing the project while recording: the question.
    const recorder = await engineClient(page);
    await recorder.call('engine.select_device', { id: 'fake', inputId: 'fake' });
    await expect.poll(async () => ((await recorder.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
    await recorder.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_voxlead', input: { port: 0, channels: 1 } }] });
    recorder.close();
    await expect(page.getByTestId('track-record-trk_voxlead')).not.toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('track-record-trk_voxlead').click();
    await expect(page.getByTestId('track-record-trk_voxlead')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('transport-record').click();
    await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
    const closeProject = async () => {
      await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('project.close')?.enabled ?? false)).toBe(true);
      await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('project.close')!.click());
    };
    await closeProject();
    const leave = page.locator('dialog[open][data-testid="leave-dialog"]');
    await expect(leave).toBeVisible();
    // A few recorded seconds, as the body says them.
    await expect.poll(async () => Number(((await leave.locator('.bd p b.mono').textContent()) ?? '0:00').split(':')[1]), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
    await page.mouse.move(WIDE.width - 2, 1);
    await shoot(page, 'Closing while recording: the question', 'Project > Close while Vox Lead records: what cannot be undone is asked, in the shared question, as the arrange mockup draws it. The title asks; the body names the track and how long it has recorded, then says closing stops the recording first and what was recorded stays in the project; Keep recording, the primary button, comes first, is the default and has the focus; Stop and close cannot be undone, so Enter never presses it; Esc keeps recording. Reference: arrange/shots/dialogs.png.', { number: next(), ...feature });
    await leave.getByTestId('leave-dialog-stop').click();
    await expect(page.getByTestId('start-view')).toBeVisible({ timeout: 30_000 });

    // The missing recent project, from Enter on its row.
    const missingRow = page.locator('[data-testid^="start-recent-"].missing').first();
    await missingRow.click();
    await page.keyboard.press('Enter');
    const missing = page.locator('dialog[open][data-testid="missing-project"]');
    await expect(missing).toBeVisible();
    await page.mouse.move(WIDE.width - 2, 1);
    await shoot(page, 'Start: a recent project that is gone', 'Enter on a recent project whose folder is gone: the question names it, says where it last was and why it may be missing, and offers Remove from list at the row\'s start, Cancel and Locate folder… (the default) at its end. Reference: arrange/shots/dialogs.png.', { number: next(), ...feature });
    await missing.getByTestId('missing-project-1').click();
    await expect(missing).toHaveCount(0);
  } finally {
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: messages, disconnection, About, the dialogs and Window > Language states to ${number - 1} in ${OUT}`);
});

// The master's M, insert rack and e (m6c-ui-master-channel; UI redesign 3.4;
// 10.11, 28): five states appended after the others, their numbers from the
// highest so far plus one. The insert and the picker need the test plugin.
const MASTER_CHANNEL_FEATURE = 'm6c-ui-master-channel';

test('Master channel tour (m6c-ui-master-channel)', async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });
  const index = path.join(OUT, 'index.json');
  if (shots.length === 0 && fs.existsSync(index)) for (const shot of JSON.parse(fs.readFileSync(index, 'utf8')) as Shot[]) shots.push(shot);
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (shots[i]!.feature !== MASTER_CHANNEL_FEATURE) continue;
    if (shots[i]!.file) fs.rmSync(path.join(OUT, shots[i]!.file!), { force: true });
    shots.splice(i, 1);
  }
  let number = Math.max(124, ...shots.map((s) => (s.file ? parseInt(s.file, 10) : 0))) + 1;
  const next = () => number++;
  const feature = { feature: MASTER_CHANNEL_FEATURE };
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-ux-master-channel-'));
  let engine: EngineClient | undefined;
  try {
    const bundle = prepareBundle();
    await launch(path.dirname(bundle), TEST_PLUGIN ? { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(TEST_PLUGIN)]) } : {});
    await resize(WIDE);
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await expect.poll(async () => (await timeline<Rect[]>('clips')).length).toBeGreaterThan(0);
    await waveformsDrawn();
    engine = await engineClient(page);
    const master = page.getByTestId('mixer-strip-master');
    await expect(master.locator('.ins[data-part-of="inserts"] .slot.empty')).toHaveCount(2);
    await shoot(page, 'Master: M, e and the insert rack', 'The pinned master strip: its insert rack with two empty + slots, the LUFS-S row, M and e in its buttons row (the old mockup\'s master, lines 199-208), its fader, meter, readout, R and W and its name. Reference: mockup.png (the master strip).', { number: next(), ...feature });
    await page.getByTestId('strip-master-mute').click();
    await expect(page.getByTestId('strip-master-mute')).toHaveAttribute('aria-pressed', 'true');
    await shoot(page, 'Master: muted', 'M pressed: one master.set_mute, one revision; M lit as a track\'s M is. The master outputs silence while every meter before it keeps running. App-only state: the review reads it by eye.', { number: next(), ...feature });
    await engine.call('session.undo');
    await expect(page.getByTestId('strip-master-mute')).toHaveAttribute('aria-pressed', 'false');
    if (TEST_PLUGIN) {
      const install = await testPluginInstall(engine);
      await master.locator('.slot.empty').first().click();
      const picker = page.getByTestId('plugin-picker');
      await expect(picker).toBeVisible();
      await expect(page.getByTestId('picker-install').first()).toBeVisible();
      await shoot(page, 'Master: the picker at its slot', 'The master\'s empty slot opens the plugin picker at the slot, "Insert on Master · slot 1": the search field, the recently used and the installed plugins. Reference: mix-ai/shots/inserts-a.png (the picker).', { number: next(), ...feature });
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await engine.call('plugin.instantiate', { master: true, index: 0, descriptor: { format: install.format, path: install.path } });
      await expect(master.locator('.slot:not(.empty)')).toHaveCount(1);
      await shoot(page, 'Master: an insert', 'A plugin on the master (plugin.instantiate {master: true}): the track strips\' slot, its bypass dot, its name, then one empty + slot; a double-click or Enter opens its editor, its menu has Replace and Remove. Reference: mockup.png (the master\'s Limiter slot).', { number: next(), ...feature });
    }
    await page.getByTestId('strip-master-edit').click();
    await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
    await expect(page.getByTestId('strip-master-edit')).toHaveAttribute('aria-pressed', 'true');
    await shoot(page, 'Master: e and the Channel zone on the master', 'The master\'s e lit: the Channel zone shows the master (its head, Inserts with every slot and "+ Insert", M R W, the fader, its readout and the name), the track selection unchanged and no track\'s e lit. Reference: mix-ai/shots/channel-a.png.', { number: next(), ...feature });
  } finally {
    engine?.close();
    await app?.close().catch(() => undefined);
    app = undefined;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`UX tour: master channel states to ${number - 1} in ${OUT}`);
});

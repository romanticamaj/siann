// The mockup fidelity gate, layers 2 and 3 (docs/harness/agent-rules.md, "UI
// fidelity"; UI redesign spec, "Mockup fidelity"). It opens the redesign's
// mockup in Chromium and the app in Electron, both at 1440x900 and device
// scale factor 1, the app on a session that reproduces the mockup's ("Night
// Drive": the same 7 tracks with their colours, levels, pans and mute, 17
// clips on the same bars, the same clip and track selected, and the pending
// 6-step plan), and compares, for every data-region / data-part id of the
// mockup that app/test/fidelity/manifest.json does not skip:
//
//   geometry  the bounding box, within 1 px on x, y, width and height;
//   styles    the computed styles the manifest lists, exactly;
//   pixels    each region, chrome only: waveform interiors, dynamic content
//             (times, meter levels, counts, hashes) and skipped parts are
//             masked; at most 0.5 % of the rest may differ.
//
// It writes report.md, report.json and the mockup, app and diff PNGs of every
// region to <SIANN_FIDELITY_OUT>/<locale>/ (a new temp directory by default),
// and fails on a mismatch whose gate is `enforce` in the manifest (`report`
// gates are measured and reported only). Both locales run: en against
// mockup.html and zh-TW against mockup.html?lang=zh-TW.
//
// It runs only with SIANN_FIDELITY=1 (playwright.config.ts ignores this file
// otherwise), in the "fidelity" project:
//
//   SIANN_FIDELITY=1 SIANN_FIDELITY_OUT=<dir> npx playwright test --project fidelity
//
// The mockup links the app's own stylesheets (app/renderer/tokens.css and
// app/renderer/ui) and so loads the fonts the app bundles: the run needs no
// network and both sides rasterise the same font files. The audio is
// generated into the scratch directory.
//
// A second mode measures the mockup alone, with no engine and no Electron
// (m5-ui-tokens-spacing: a change of the shared stylesheets or of the
// mockup's script that must not move anything the mockup draws):
//
//   SIANN_FIDELITY=1 SIANN_FIDELITY_MOCKUP_ONLY=1 SIANN_FIDELITY_MOCKUP_ROOT=<checkout> \
//     SIANN_FIDELITY_OUT=<dir> npx playwright test --project fidelity
//
// opens <checkout>/<manifest.mockup> (this checkout by default) and writes,
// per locale, <dir>/<locale>/mockup-parts.json (every part's box and listed
// computed styles, the canvas parts and the waveform masks), mockup.png (the
// window) and <region>.mockup.png (each region's crop), measured with this
// branch's manifest. scripts/fidelity-mockup-compare.js runs it on the base
// commit and on the branch and compares the two
// (compareMockupMeasurements in support/fidelity-core.ts).

import { chromium, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { LANES_TOP } from '../../src/renderer/timeline/geometry';
import {
  compareParts,
  crop,
  decodePng,
  diffRegion,
  encodePng,
  failures,
  markdownReport,
  maskOf,
  matches,
  ownerOf,
  type GateReport,
  type LocaleReport,
  type Manifest,
  type Part,
  type Image,
  type Rect,
  type RegionReport,
} from './support/fidelity-core';
import { engineClient } from './support/engine-client';
import { automationLaneId, BAR, eventDisplaySettled, hook, painted, prepareBundle, RATE, stageSession, TRACK_IDS } from './support/fidelity-session';
import { launchElectron } from './support/launch';
import { agentFor, exeFromEnv } from './support/seed';

const APP_DIR = path.resolve(__dirname, '..', '..');
const REPO = path.resolve(APP_DIR, '..');
// The UX review's mockups and their shots, the reference of the modules UI redesign 11.2 lists.
const UX_REVIEW = path.join(REPO, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review');
const MAIN = path.join(APP_DIR, 'dist', 'src', 'main', 'main.js');
const MANIFEST: Manifest = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'test', 'fidelity', 'manifest.json'), 'utf8'));
const VIEW = { width: MANIFEST.viewport.width, height: MANIFEST.viewport.height };
// The mockup-only measurement, and the checkout whose mockup it opens.
const MOCKUP_ONLY = process.env.SIANN_FIDELITY_MOCKUP_ONLY === '1';
const MOCKUP_ROOT = process.env.SIANN_FIDELITY_MOCKUP_ROOT ? path.resolve(process.env.SIANN_FIDELITY_MOCKUP_ROOT) : REPO;
const OUT = process.env.SIANN_FIDELITY_OUT ? path.resolve(process.env.SIANN_FIDELITY_OUT) : fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fidelity-'));

test.skip(process.env.SIANN_FIDELITY !== '1', 'set SIANN_FIDELITY=1 to run the mockup fidelity gate');

// ---------------------------------------------------------------- collecting parts

interface Collected {
  readonly parts: Part[];
  // Waveform interiors, window coordinates.
  readonly masks: Rect[];
}

// Runs in the page: every [data-region], [data-part] and [data-part-item]
// (with its [data-part-of] children) that is laid out, with its box and the
// computed styles asked for. An item is numbered in document order, or named
// by its data-part-key: <item>-<n>, and <item>-<n>-<of> for a child.
function collectDom(properties: readonly string[]): Part[] {
  const out: Part[] = [];
  const add = (id: string, el: Element) => {
    const box = el.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return;
    if ((el as HTMLElement).closest?.('[hidden]')) return;
    const computed = getComputedStyle(el);
    if (computed.visibility === 'hidden' || computed.display === 'none') return;
    const styles: Record<string, string> = {};
    for (const property of properties) styles[property] = computed.getPropertyValue(property);
    out.push({ id, x: box.x, y: box.y, w: box.width, h: box.height, styles });
  };
  for (const el of Array.from(document.querySelectorAll('[data-region]'))) add(el.getAttribute('data-region')!, el);
  for (const el of Array.from(document.querySelectorAll('[data-part]'))) add(el.getAttribute('data-part')!, el);
  const counts = new Map<string, number>();
  for (const item of Array.from(document.querySelectorAll('[data-part-item]'))) {
    const name = item.getAttribute('data-part-item')!;
    let key = item.getAttribute('data-part-key');
    if (!key) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      key = String(counts.get(name));
    }
    const id = `${name}-${key}`;
    add(id, item);
    for (const child of Array.from(item.querySelectorAll('[data-part-of]'))) {
      if (child.closest('[data-part-item]') === item) add(`${id}-${child.getAttribute('data-part-of')}`, child);
    }
  }
  return out;
}

async function collectMockup(page: Page): Promise<Collected> {
  const parts = await page.evaluate(collectDom, MANIFEST.styles);
  const canvas = await page.evaluate(() => {
    const box = document.getElementById('tl')!.getBoundingClientRect();
    const drawn = (window as unknown as { __fidelity: { parts: Part[]; masks: Rect[] } }).__fidelity;
    return { x: box.x, y: box.y, parts: drawn.parts, masks: drawn.masks };
  });
  const display = parts.find((part) => part.id === 'event-display')!;
  // What the canvas draws, clipped to the event display as the window shows it.
  const clip = (rect: Rect): Rect => {
    const x = Math.max(display.x, rect.x + canvas.x);
    const y = Math.max(display.y, rect.y + canvas.y);
    return {
      x,
      y,
      w: Math.max(0, Math.min(display.x + display.w, rect.x + canvas.x + rect.w) - x),
      h: Math.max(0, Math.min(display.y + display.h, rect.y + canvas.y + rect.h) - y),
    };
  };
  for (const part of canvas.parts) parts.push({ id: part.id, ...clip(part) });
  return { parts, masks: canvas.masks.map(clip) };
}

// The surface's parts and waveform masks as its last frames drew them
// (TimelineCanvas.ts, testHooks().parts() and masks(); m5-ui-port-arrange-canvas),
// in the event display's coordinates, as the mockup's draw() records them
// in window.__fidelity: the canvas begins at the event display's corner.
async function collectApp(page: Page): Promise<Collected> {
  const parts = await page.evaluate(collectDom, MANIFEST.styles);
  const masks: Rect[] = [];
  const display = parts.find((part) => part.id === 'event-display');
  if (!display) return { parts, masks };
  const drawn = await hook<Array<{ id: string } & Rect>>(page, 'parts');
  const waves = await hook<Rect[]>(page, 'masks');
  const at = (rect: Rect): Rect => {
    const x = Math.max(display.x, display.x + rect.x);
    const y = Math.max(display.y, display.y + rect.y);
    return {
      x,
      y,
      w: Math.max(0, Math.min(display.x + display.w, display.x + rect.x + rect.w) - x),
      h: Math.max(0, Math.min(display.y + display.h, display.y + rect.y + rect.h) - y),
    };
  };
  // ruler-upper, ruler-lower, lane-N, clip-N (in lane order, as the mockup's
  // CLIPS), locator-band, cursor and cursor-head.
  for (const part of drawn) parts.push({ id: part.id, ...at(part) });
  for (const wave of waves) masks.push(at(wave));
  return { parts, masks };
}

// ---------------------------------------------------------------- the two windows

async function openMockup(root: string, query: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const browser = await chromium.launch({ args: ['--force-device-scale-factor=1'] });
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: MANIFEST.viewport.deviceScaleFactor });
  // The mockup loads the app's stylesheets and fonts from the checkout; nothing
  // may leave the machine.
  await context.route(/^https?:\/\//, (route) => route.abort());
  const page = await context.newPage();
  await page.goto(`${pathToFileURL(path.join(root, MANIFEST.mockup)).href}${query}`);
  await page.waitForSelector('body[data-ready="1"]');
  await page.evaluate(() => document.fonts.ready);
  return { page, close: () => browser.close() };
}

// The mockup in a window of the app's own Electron (the gate's comparison):
// the same Chromium, the same font configuration and the same text rendering
// as the app, so a box differs only when the app's markup or styles do. On
// Linux, Playwright's Chromium and Electron's lay text out with different
// glyph advances (hinting and subpixel positioning come from different
// defaults), which moved every text-sized box by a few pixels while the fonts
// were the same bundled files. The window has a session of its own, which
// lets nothing leave the machine and shares no state with the app's.
async function openMockupInApp(electronApp: ElectronApplication, root: string, query: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const url = `${pathToFileURL(path.join(root, MANIFEST.mockup)).href}${query}`;
  const [page] = await Promise.all([
    electronApp.waitForEvent('window'),
    electronApp.evaluate(({ BrowserWindow, session }, { url, width, height }) => {
      const partition = 'siann-fidelity-mockup';
      session.fromPartition(partition).webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
      const win = new BrowserWindow({
        width,
        height,
        useContentSize: true,
        title: 'SIANN mockup',
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      });
      (globalThis as unknown as { __siannMockupWindow?: number }).__siannMockupWindow = win.id;
      void win.loadURL(url);
    }, { url, ...VIEW }),
  ]);
  await electronApp.evaluate(({ BrowserWindow }, { width, height }) => {
    const id = (globalThis as unknown as { __siannMockupWindow?: number }).__siannMockupWindow!;
    BrowserWindow.fromId(id)!.setContentSize(width, height);
  }, VIEW);
  await page.setViewportSize(VIEW);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio])).toEqual([VIEW.width, VIEW.height, 1]);
  await page.waitForSelector('body[data-ready="1"]');
  await page.evaluate(() => document.fonts.ready);
  await painted(page);
  return {
    page,
    close: async () => {
      await electronApp.evaluate(({ BrowserWindow }) => {
        const id = (globalThis as unknown as { __siannMockupWindow?: number }).__siannMockupWindow;
        if (id !== undefined) BrowserWindow.fromId(id)?.destroy();
      });
      await page.waitForEvent('close').catch(() => undefined);
    },
  };
}

let app: ElectronApplication | undefined;
let scratch = '';
// The folder the seeded projects stand in (seedProjects), outside the home
// folder where the system allows it.
let projectsRoot = '';

// A scratch folder whose path names no user: on Windows the temporary folder
// is under the user's profile, so the seeded projects go to the system
// drive's root (any signed-in user may make a folder there), falling back to
// the temporary folder; elsewhere the temporary folder (/tmp, or macOS's
// /var/folders) names no user either.
function neutralScratch(): string {
  if (process.platform === 'win32') {
    try {
      return fs.mkdtempSync(path.join(`${process.env.SystemDrive ?? 'C:'}\\`, 'siann-fidelity-'));
    } catch {
      // Not allowed here: the temporary folder.
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fidelity-projects-'));
}

// The recent projects start-a lists (m5c-ui-start-projects): three bundles in
// the projects folder and one elsewhere, opened today, yesterday, last week and
// a month ago, and a fourth whose folder is gone, so the start view and the
// project menu's "Recent projects" are set beside the mockup with rows. A
// bundle is listed as there when it has its session.json; none is opened.
// The record goes to <dir>/user-data, the bundles to a neutralScratch()
// folder, so no home path shows in the screenshots. Returns the projects
// folder (SIANN_PROJECTS_DIR).
const SEEDED_RECENT = ['UX Tour', 'Walk', 'Demo Pack'] as const;
function seedProjects(dir: string): string {
  projectsRoot = neutralScratch();
  const projects = path.join(projectsRoot, 'projects');
  const samples = path.join(projectsRoot, 'samples');
  const userData = path.join(dir, 'user-data');
  for (const folder of [projects, samples, userData]) fs.mkdirSync(folder, { recursive: true });
  const bundles = [path.join(projects, `${SEEDED_RECENT[0]}.siann`), path.join(projects, `${SEEDED_RECENT[1]}.siann`), path.join(samples, `${SEEDED_RECENT[2]}.siann`)];
  for (const bundle of bundles) {
    fs.mkdirSync(bundle, { recursive: true });
    fs.writeFileSync(path.join(bundle, 'session.json'), '{}');
  }
  const day = 86_400_000;
  const now = Date.now();
  const recent = [
    { path: bundles[0]!, openedAt: new Date(now - 3_600_000).toISOString() },
    { path: bundles[1]!, openedAt: new Date(now - day).toISOString() },
    { path: bundles[2]!, openedAt: new Date(now - 6 * day).toISOString() },
    { path: path.join(projectsRoot, 'backup', 'Old laptop song.siann'), openedAt: new Date(now - 30 * day).toISOString() },
  ];
  fs.writeFileSync(path.join(userData, 'recent-projects.json'), JSON.stringify({ schema: 'siann.recent.v2', recent, folder: projects }));
  return projects;
}

// `beforeSetup` runs once the app's window is up and sized, before the spec
// touches it (the gate measures the mockup there, in the same Electron).
async function openApp(locale: string, languages: readonly string[], notes: string[], beforeSetup?: (electronApp: ElectronApplication) => Promise<void>): Promise<Page> {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fidelity-run-'));
  const sessionDir = prepareBundle(scratch);
  const projects = seedProjects(scratch);
  app = await launchElectron({
    args: ['--force-device-scale-factor=1', MAIN],
    languages,
    cwd: APP_DIR,
    viewport: VIEW,
    env: {
      ...process.env,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      SIANN_SESSION_DIR: sessionDir,
      SIANN_USER_DATA: path.join(scratch, 'user-data'),
      // The form's folder is the scratch one, not the machine's Documents:
      // the default name does not depend on what is there, and no home path
      // reaches a screenshot (architecture spec, SIANN_PROJECTS_DIR).
      SIANN_PROJECTS_DIR: projects,
      SIANN_SHELL_BACKOFF_MS: '50',
      SIANN_SHELL_TEST: '1',
      // The test plugin's directory, for the mockup's insert racks (m5b-ui-inserts-master).
      SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', ...(process.env.SIANN_TEST_PLUGIN_CLAP ? ['--plugin-dir', path.dirname(process.env.SIANN_TEST_PLUGIN_CLAP)] : [])]),
      // The mockup's device and build in the status bar (UI redesign 10.2).
      SIANN_FIDELITY_ENVIRONMENT: JSON.stringify(MANIFEST.environment),
    },
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }, { width, height }) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, height), VIEW);
  await page.setViewportSize(VIEW);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio])).toEqual([VIEW.width, VIEW.height, 1]);
  if (beforeSetup) {
    await beforeSetup(app);
    await page.bringToFront();
  }
  await stageSession(app, page, notes, locale);
  return page;
}

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  // The engine may still hold the bundle for a moment after the window closes.
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  scratch = '';
  if (projectsRoot) fs.rmSync(projectsRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  projectsRoot = '';
});

// Two images side by side, the mockup's on the left, on the window's
// background colour where one is shorter (m5c-ui-start-projects).
function sideBySide(left: Image, right: Image): Image {
  const gap = 16;
  const width = left.width + gap + right.width;
  const height = Math.max(left.height, right.height);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 9;
    data[i + 1] = 10;
    data[i + 2] = 13;
    data[i + 3] = 255;
  }
  const blit = (image: Image, x0: number) => {
    for (let y = 0; y < image.height; y += 1) data.set(image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), (y * width + x0) * 4);
  };
  blit(left, 0);
  blit(right, left.width + gap);
  return { width, height, data };
}

// m5c-ui-start-projects' states, beside the arrange mockup's shots (the
// mockup is Chinese only, 11.2): the project menu open on the session name
// (transport-a state 3), then Close Project and the start view (start-a).
// Last, as Close Project leaves the measured session. With `leaving`
// (m5c-ui-feedback-window), the menu is closed after its shot and `leaving`
// closes the project instead: its states, the last of them the close
// question while recording, answered Stop and close. On the start view, last
// of all, the missing recent project's question beside the arrange review's
// dialogs.
async function startProjectStates(page: Page, dir: string, locale: string, notes: string[], leaving?: () => Promise<void>): Promise<void> {
  const shots = path.join(REPO, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'shots');
  const pair = async (file: string, mockup: string) => {
    await painted(page);
    const app = decodePng(await page.screenshot());
    fs.writeFileSync(path.join(dir, `${file}.app.png`), encodePng(app));
    fs.writeFileSync(path.join(dir, `${file}.side-by-side.png`), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(shots, mockup))), app)));
  };
  const name = page.getByTestId('session-name');
  await expect(name).toHaveAttribute('aria-haspopup', 'menu');
  await name.click();
  await expect(page.getByTestId('project-menu')).toBeVisible();
  // The menu's "Recent projects" lists the seeded bundles (seedProjects).
  await expect(page.getByTestId('project-menu-recent-1')).toBeVisible();
  await expect(page.locator('[data-testid^="project-menu-recent-"]', { hasText: SEEDED_RECENT[0] })).toHaveCount(1);
  await pair('project-menu', 'transport-a-state3.png');
  notes.push(`The project menu open on the session name (the saved state in words, Save, Rename, Show in File Manager, Export Audio Mixdown, the recent projects, Close Project) is ${locale}/project-menu.app.png; ${locale}/project-menu.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/transport-a-state3.png (left).`);
  if (leaving) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-menu')).toHaveCount(0);
    await leaving();
  } else {
    await page.getByTestId('project-menu-project.close').click();
  }
  await expect(page.getByTestId('start-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('start-name')).not.toHaveValue('');
  // start-a's right half with rows: the seeded bundles, the missing one, and
  // the form in the scratch projects folder (seedProjects), whose path names no user.
  await expect(page.getByTestId('start-place')).toHaveValue(path.join(projectsRoot, 'projects'));
  for (const bundle of SEEDED_RECENT) await expect(page.locator('.start-view .rec-list li[role="option"]', { hasText: bundle })).toHaveCount(1);
  await expect(page.locator('.start-view .rec-list li.missing', { hasText: 'Old laptop song' })).toHaveCount(1);
  await page.mouse.move(VIEW.width - 2, 1);
  await pair('start-view', 'start-a.png');
  notes.push(`The start view after Close Project (the new project form and the recent projects, the audio row under them; the top bar the brand, SIANN and the hint) is ${locale}/start-view.app.png, with seeded recent projects (three there, one missing) and the form in a scratch projects folder; ${locale}/start-view.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/start-a.png (left). The mockup has no audio row (m5c-ui-status-first-run's) and draws the time signature, which this version leaves out (11.3).`);

  // The missing recent project (m5c-ui-feedback-window), from Enter on its row.
  await page.locator('.start-view .rec-list li.missing', { hasText: 'Old laptop song' }).click();
  await page.keyboard.press('Enter');
  const missing = page.locator('dialog[open][data-testid="missing-project"]');
  await expect(missing).toBeVisible();
  await page.mouse.move(VIEW.width - 2, 1);
  await pair('missing-project', 'dialogs.png');
  notes.push(`The missing recent project's question (Enter on the row whose folder is gone: it names the project, says where it last was, and offers Remove from list at the row's start, Cancel and Locate folder… at its end) is ${locale}/missing-project.app.png; ${locale}/missing-project.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/dialogs.png (left; "找不到「舊筆電帶回來的歌」").`);
  await missing.getByTestId('missing-project-1').click();
  await expect(missing).toHaveCount(0);
}

// A WAV file cut short: its header promises a second of audio it does not hold.
function writeCutWav(file: string): void {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + RATE * 2, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(RATE * 2, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, Buffer.alloc(156)]));
}

// m5c-ui-feedback-window's states beside the accepted UX-review shots (UI
// redesign 11.1; the review's mockups are Chinese only, 11.2), each the whole
// window at the right of the shot: the four kinds of message at the project
// zone's lower edge and the disconnect banner with its countdown (mix-ai
// feedback-a), About (mix-ai dialogs), and the close question while Vox Lead
// records (arrange dialogs). Run after the project menu's shot, as the last
// state answers Stop and close and so leaves the session for the start view;
// the Repeat dialog and the missing project's question are shot where their
// states are (the gate's test, startProjectStates). The removed track is
// brought back with the message's own Undo; the plan the agent submits and
// the take that is recorded stay in the session, which is left right after.
async function feedbackStates(page: Page, dir: string, locale: string, notes: string[]): Promise<void> {
  const shot = (review: 'mix-ai' | 'arrange', mockup: string) => `docs/superpowers/specs/2026-12-20-siann-ux-review/${review}/shots/${mockup}`;
  const pair = async (file: string, review: 'mix-ai' | 'arrange', mockup: string, what: string) => {
    await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    const whole = decodePng(await page.screenshot());
    fs.writeFileSync(path.join(dir, `${file}.app.png`), encodePng(whole));
    fs.writeFileSync(path.join(dir, `${file}.side-by-side.png`), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, review, 'shots', mockup))), whole)));
    notes.push(`${what} is ${locale}/${file}.app.png; ${locale}/${file}.side-by-side.png sets it beside ${shot(review, mockup)} (left).`);
  };
  const closeMessages = async () => {
    while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();
  };
  // The supervisor's first restart delay (its `backoff` is private to TypeScript only), and the engine's pid.
  const restartDelay = (ms: number) =>
    app!.evaluate((_electron, initialMs) => {
      const supervisor = (globalThis as unknown as { __siannShell: { pid(): number | null; backoff: { initialMs: number } } }).__siannShell;
      supervisor.backoff.initialMs = initialMs;
      return supervisor.pid();
    }, ms);
  const vox = TRACK_IDS[4]!;
  await closeMessages();

  // The four kinds, the error first because it alone stays: a WAV cut short imported (error), a
  // plan an agent submits (assistant, with View), a track removed without a question (done, with
  // Undo) and Redo with nothing to redo (notice).
  const cut = path.join(scratch, 'audio', 'demo-take.wav');
  writeCutWav(cut);
  await app!.evaluate(({ dialog }, files) => {
    (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, [cut]);
  await page.getByTestId('tab-right-media').click();
  await page.getByTestId('media-import').click();
  await expect(page.getByTestId('import-dialog')).toBeVisible();
  await page.getByTestId('import-mode-list').check();
  await page.getByTestId('import-confirm').click();
  await expect(page.locator('[data-testid="toast"][data-kind="error"]')).toContainText('demo-take.wav');
  await page.getByTestId('tab-right-plans').click();
  const agent = await agentFor(app!);
  await agent.tool('submit_plan', { steps: [{ op: 'track.set_gain', trackId: TRACK_IDS[0]!, gainMilliDb: 3000 }], title: locale === 'en' ? 'Louder kick' : '大鼓大聲一點' });
  await expect(page.locator('[data-testid="toast"][data-kind="assistant"]')).toBeVisible();
  await page.getByTestId(`track-header-${TRACK_IDS[5]!}`).locator('.name').click();
  await page.keyboard.press('Shift+Delete');
  const removed = page.locator('[data-testid="toast"][data-kind="done"]').filter({ has: page.getByTestId('toast-action') });
  await expect(removed).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
  await expect(page.locator('[data-testid="toast"][data-kind="notice"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.toast')].flatMap((el) => el.getAnimations()).filter((a) => a.playState === 'running').length)).toBe(0);
  await expect(page.locator('[data-testid="toast"]')).toHaveCount(4);
  await pair('feedback-messages', 'mix-ai', 'feedback-a.png', 'The four kinds of message at the project zone\'s lower edge, above the zoom control (a WAV cut short imported: the error, which stays; an agent\'s plan: the assistant\'s, with View; a track removed without a question: done, with Undo; Redo with nothing to redo: the notice)');
  await removed.getByTestId('toast-action').click();
  await expect(page.getByTestId(`track-header-${TRACK_IDS[5]!}`)).toBeVisible();
  await closeMessages();

  // The disconnect banner: the engine is killed with nine seconds before the shell's next start
  // (the mockup's countdown; the run's 50 ms would leave no banner to shoot), then Retry now.
  const pid = await restartDelay(9000);
  if (pid === null) throw new Error('the shell has no engine');
  process.kill(pid);
  await expect(page.getByTestId('connection-banner')).toBeVisible();
  await expect(page.getByTestId('connection-banner-seconds')).toBeVisible();
  await pair('feedback-banner', 'mix-ai', 'feedback-a.png', 'The disconnect banner (the engine process killed: the title, the countdown to the next start, what was kept, Retry now and Details; the status bar says the engine is not connected)');
  await page.getByTestId('connection-retry').click();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 60_000 });
  await expect(page.getByTestId('connection-banner')).toHaveCount(0);
  await restartDelay(50);
  // The take the recording states left pending is offered again by the engine that is back: later.
  const pending = page.getByTestId('pending-takes');
  if (await pending.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
    await page.getByTestId('pending-takes-later').click();
    await expect(pending).toBeHidden();
  }
  await closeMessages();

  // About: the mockup's panel, its diagnostics closed.
  await page.getByTestId('about').click();
  await expect(page.getByTestId('about-panel')).toBeVisible();
  await expect(page.getByTestId('about-version')).not.toHaveText('');
  await pair('about', 'mix-ai', 'dialogs.png', 'About SIANN (the app\'s version, the engine with the first 7 characters of its commit, the licence, the source link, the language, and the diagnostics closed)');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('about-panel')).toBeHidden();

  // The close question: Vox Lead records on the fake input, then Project > Close.
  const engine = await engineClient(page);
  try {
    await engine.call('engine.select_device', { id: 'fake', inputId: 'fake' });
    await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  } finally {
    engine.close();
  }
  const arm = page.getByTestId(`track-record-${vox}`);
  await expect(arm).not.toHaveAttribute('aria-disabled', 'true');
  if ((await arm.getAttribute('aria-pressed')) !== 'true') await arm.click();
  await expect(arm).toHaveAttribute('aria-pressed', 'true');
  const record = page.getByTestId('transport-record');
  await expect(record).not.toHaveAttribute('aria-disabled', 'true');
  await record.click();
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('project.close')?.enabled ?? false)).toBe(true);
  await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('project.close')!.click());
  const leave = page.locator('dialog[open][data-testid="leave-dialog"]');
  await expect(leave).toBeVisible();
  // A few recorded seconds, as the body says them (the engine's durable frames).
  await expect.poll(async () => Number(((await leave.locator('.bd p b.mono').textContent()) ?? '0:00').split(':')[1]), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  await pair('close-question', 'arrange', 'dialogs.png', 'The close question while Vox Lead records (Project > Close: the title asks, the body names the track and how long it has recorded, Keep recording first and focused, then Stop and close)');
  // Stop and close: the take is committed and the project closes, to the start view.
  await leave.getByTestId('leave-dialog-stop').click();
}

// m5c-ui-clips-automation's states beside the arrange review's shots (UI
// redesign 11.1, 11.2; the review's mockup is Chinese only): the window with
// a clip selected and the info line's underlined values and tip
// (event-display-a), the clip's menu (its state 1), the menu of empty space
// (state 2); Vox Lead's lanes open with Volume and Pan (automation-a), a
// lane's parameter menu (state 1), W's menu (state 2) and the add menu
// (state 3); and, the app's alone, the info line's fade curve menu. Every
// menu is closed with Escape; the fade a clip may get for the curve menu, the
// row closed for the add menu and the lanes are taken back.
async function clipsAutomationStates(page: Page, dir: string, locale: string, notes: string[]): Promise<void> {
  const shots = path.join(REPO, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'shots');
  const shotPath = (mockup: string) => `docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/${mockup}`;
  const pair = async (file: string, mockup: string, what: string) => {
    await painted(page);
    const app = decodePng(await page.screenshot());
    fs.writeFileSync(path.join(dir, `${file}.app.png`), encodePng(app));
    fs.writeFileSync(path.join(dir, `${file}.side-by-side.png`), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(shots, mockup))), app)));
    notes.push(`${what} is ${locale}/${file}.app.png; ${locale}/${file}.side-by-side.png sets it beside ${shotPath(mockup)} (left).`);
  };
  const vox = TRACK_IDS[4]!;
  const engine = await engineClient(page);
  try {
    // A clip of Vox Lead selected: the info line's values underlined, its tip at the right.
    await eventDisplaySettled(page);
    const rects = await hook<Array<{ clipId: string; trackId: string; x: number; y: number; width: number; height: number }>>(page, 'clips');
    const clip = rects.find((r) => r.trackId === vox) ?? rects[0]!;
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    // The middle of the clip's visible part, clear of its handles at the corners.
    const [left, right] = [Math.max(0, clip.x), Math.min(canvas.width, clip.x + clip.width)];
    const at = { x: canvas.x + (left + right) / 2, y: canvas.y + clip.y + clip.height / 2 };
    await page.mouse.click(at.x, at.y);
    await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', clip.clipId);
    await expect(page.locator('[data-testid="info-line"] .tip')).toBeVisible();
    await page.mouse.move(VIEW.width - 2, 1);
    await pair('event-display', 'event-display-a.png', 'A selected clip with the info line\'s editable values underlined and its tip at the right');

    // The clip's menu at the pointer.
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await expect(page.getByTestId('clip-menu')).toBeVisible();
    await pair('clip-menu', 'event-display-a-state1.png', 'The clip\'s menu (its items with their keys; Rename is absent, E-4)');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('clip-menu')).toHaveCount(0);

    // The menu of empty space: bars 1 and 2 of Bass's lane are empty (the resting state's spot).
    const display = (await page.locator('[data-part="event-display"]').boundingBox())!;
    await page.mouse.click(display.x + 20, display.y + LANES_TOP + 2 * 53 + 25, { button: 'right' });
    await expect(page.getByTestId('event-display-menu')).toBeVisible();
    await pair('space-menu', 'event-display-a-state2.png', 'The menu of empty space (Paste, Move cursor here, Add marker here, Select All, Zoom Full and the tools)');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('event-display-menu')).toHaveCount(0);

    // The fade curve's menu from the info line, on the clip selected again (with a fade in if it has none).
    await page.mouse.click(at.x, at.y);
    await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', clip.clipId);
    let faded = false;
    if ((await page.locator('[data-testid^="info-curve-"]').count()) === 0) {
      await engine.call('command.execute', { commands: [{ op: 'clip.set_fade', clipId: clip.clipId, fadeIn: { length: '4800', curve: 'linear' } }] });
      faded = true;
    }
    const curve = page.locator('[data-testid^="info-curve-"]').first();
    await curve.click();
    await expect(page.getByTestId('fade-curve-menu')).toBeVisible();
    await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, 'fade-curve-menu.app.png'), await page.screenshot());
    notes.push(`The info line's fade curve menu (Linear and Equal power, the clip's checked) is ${locale}/fade-curve-menu.app.png, the app's alone: event-display-a lists the curve beside the fade fields but does not draw its menu.`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('fade-curve-menu')).toHaveCount(0);
    if (faded) await engine.call('session.undo');

    // Vox Lead's lanes: Volume and Pan with their headers and the add row.
    const arrow = page.getByTestId(`track-lanes-${vox}`);
    await arrow.click();
    await expect(arrow).toHaveAttribute('aria-expanded', 'true');
    const gain = `track:${vox}/gain`;
    const pan = `track:${vox}/pan`;
    await expect(page.getByTestId(`lane-head-${gain}`)).toBeVisible();
    await eventDisplaySettled(page);
    await page.mouse.move(VIEW.width - 2, 1);
    await pair('automation-lanes', 'automation-a.png', 'Vox Lead\'s automation rows open (each header: the parameter\'s menu, the value at the cursor, its own R, the close button and the point count; the scale on the canvas; the add row last)');

    // A lane's parameter menu at its button.
    await page.getByTestId(`lane-param-${gain}`).click();
    await expect(page.getByTestId('lane-param-menu')).toBeVisible();
    await pair('lane-param-menu', 'automation-a-state1.png', 'The Volume row\'s parameter menu (Channel: Volume checked, the send levels; the slots\' parameters that have a lane; no "other parameters" item, as the engine lists none)');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('lane-param-menu')).toHaveCount(0);

    // W's menu: a right-click on Vox Lead's W, which arms nothing.
    await page.getByTestId(`track-write-${vox}`).click({ button: 'right' });
    await expect(page.getByTestId('write-menu')).toBeVisible();
    await pair('write-menu', 'automation-a-state2.png', 'W\'s menu on Vox Lead\'s header (the write modes with a sentence each, and Trim)');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('write-menu')).toHaveCount(0);

    // The add menu: with every parameter shown, Pan's row is closed first so that it lists something.
    const add = page.getByTestId(`lane-add-${vox}`);
    const closed = (await add.getAttribute('aria-disabled')) === 'true';
    if (closed) {
      await page.getByTestId(`lane-close-${pan}`).click();
      await expect(add).not.toHaveAttribute('aria-disabled', 'true');
    }
    await add.click();
    await expect(page.getByTestId('lane-add-menu')).toBeVisible();
    await pair('lane-add-menu', 'automation-a-state3.png', `The add row's menu (what the track does not show${closed ? '; Pan\'s row closed first, since Vox Lead shows every parameter it has' : ''})`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('lane-add-menu')).toHaveCount(0);
    if (closed) {
      await add.click();
      await page.getByTestId('lane-add-menu').getByTestId(`lane-add-menu-${pan}`).click();
      await expect(page.getByTestId(`lane-head-${pan}`)).toBeVisible();
    }
    await arrow.click();
    await expect(arrow).toHaveAttribute('aria-expanded', 'false');
    await eventDisplaySettled(page);
  } finally {
    engine.close();
  }
}

// m5b-ui-recording's app-only states (see the call in the gate's test). Vox
// Lead is armed on Mono In 1 with the fake device's input open (stageSession).
async function recordingStates(page: Page, dir: string, locale: string, notes: string[], parts: readonly Part[]): Promise<void> {
  const region = (id: string) => parts.find((part) => part.id === id) ?? null;
  const shootRegion = async (id: string, file: string) => {
    const rect = region(id);
    if (!rect) throw new Error(`the mockup has no region ${id}`);
    await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, file), encodePng(crop(decodePng(await page.screenshot()), rect)));
  };
  const shootWindow = async (file: string, away = true) => {
    if (away) await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, file), await page.screenshot());
  };
  const vox = TRACK_IDS[4]!;
  const record = page.getByTestId('transport-record');
  const engine = await engineClient(page, { events: true });
  try {
    await expect(page.getByTestId(`track-record-${vox}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(record).not.toHaveAttribute('aria-disabled', 'true');

    // The record options panel, opened by a right-click on Record.
    await record.click({ button: 'right' });
    await expect(page.getByTestId('record-options')).toBeVisible();
    await shootWindow('record-options.app.png', false);
    notes.push(`The record options panel (a right-click on Record: punch in and out, pre-roll and count-in with their bars) is ${locale}/record-options.app.png, the app's alone: the mockup draws no such panel.`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('record-options')).toHaveCount(0);

    // Record pressed: a red clip grows on Vox Lead from the take's first frame to the playhead.
    await record.click();
    await expect(record).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await hook<Array<{ trackId: string; columns: number }>>(page, 'recordingClips')).filter((c) => c.trackId === vox && c.columns > 4).length, { timeout: 20_000 }).toBe(1);
    await shootWindow('recording.app.png');
    notes.push(`A recording in progress (Record pressed, Vox Lead armed, its red clip growing to the playhead with the live waveform of its input) is ${locale}/recording.app.png, the app's alone: the mockup draws Record released and no recording clip.`);
    await page.getByTestId('transport-stop').click();
    await expect(record).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await hook<unknown[]>(page, 'recordingClips')).length).toBe(0);

    // The lit monitor: Vox Lead selected, its monitor on input (the app-only rule .i-btns > [data-part="inspector-monitor"].on).
    await page.getByTestId(`track-header-${vox}`).click({ position: { x: 30, y: 30 } });
    const monitor = page.locator('[data-part="inspector-monitor"]');
    await monitor.click();
    await expect(monitor).toHaveAttribute('aria-pressed', 'true');
    // The run's first monitor shows the feedback notice (m5c-ui-record-path) over the Inspector: dismissed before the shot.
    const feedback = page.getByTestId('monitor-notice');
    await feedback
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => page.getByTestId('monitor-notice-ok').click())
      .catch(() => undefined);
    await expect(feedback).toBeHidden();
    await shootRegion('left-zone', 'left-zone.monitor-on.app.png');
    notes.push(`The Inspector with Vox Lead's monitor on (input; lit by the app-only rule .i-btns > [data-part="inspector-monitor"].on) is ${locale}/left-zone.monitor-on.app.png, the app's alone: the mockup draws the monitor off. Compare it with ${locale}/left-zone.mockup.png.`);
    await monitor.click();
    await expect(monitor).toHaveAttribute('aria-pressed', 'false');

    // The Notepad open with a draft (m5b-ui-notepad): the mockup draws the section shut only.
    const notepadHead = page.locator('[data-part="inspector-notepad"] > .sec-h');
    await notepadHead.click();
    await expect(notepadHead).toHaveAttribute('aria-expanded', 'true');
    await page.getByTestId('notepad-text').fill(locale === 'en' ? 'Double the chorus vocal at bar 17.\nBreath before the bridge: keep it.' : '第 17 小節的副歌人聲加倍。\n橋段前的換氣保留。');
    await shootRegion('left-zone', 'left-zone.notepad-open.app.png');
    notes.push(`The Notepad section open with a draft in its text area (app-only rules .notepad-text on existing tokens; UI redesign 3.4) is ${locale}/left-zone.notepad-open.app.png, the app's alone: the mockup draws the section shut. Compare its head with ${locale}/left-zone.mockup.png.`);
    await page.getByTestId('notepad-text').press('Escape');
    await notepadHead.click();
    await expect(notepadHead).toHaveAttribute('aria-expanded', 'false');

    // Record disabled: nothing armed (aria-disabled, the reason in its tooltip).
    await page.getByTestId(`track-record-${vox}`).click();
    await expect(page.getByTestId(`track-record-${vox}`)).toHaveAttribute('aria-pressed', 'false');
    await expect(record).toHaveAttribute('aria-disabled', 'true');
    const reason = (await record.getAttribute('title')) ?? '';
    await shootRegion('top-bar', 'top-bar.record-disabled.app.png');
    notes.push(`Record disabled with nothing armed (aria-disabled, its tooltip "${reason}") is ${locale}/top-bar.record-disabled.app.png, the app's alone: the mockup draws Record enabled. Compare it with ${locale}/top-bar.mockup.png.`);

    // The pending takes dialog: Vox Lead armed again, a recording with a durable second, the engine killed.
    await page.getByTestId(`track-record-${vox}`).click();
    await expect(record).not.toHaveAttribute('aria-disabled', 'true');
    await record.click();
    await expect
      .poll(
        () => {
          const last = engine.ofType('record.changed').at(-1) as { takes?: Array<{ durableFrames: string }> } | undefined;
          return (last?.takes ?? []).filter((t) => Number(t.durableFrames) >= RATE).length;
        },
        { timeout: 20_000 },
      )
      .toBe(1);
    const pid = await app!.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
    if (pid === null) throw new Error('the shell has no engine');
    engine.close();
    process.kill(pid);
    await expect(page.getByTestId('status')).not.toHaveAttribute('data-status', 'connected');
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 30_000 });
    const dialog = page.getByTestId('pending-takes');
    await expect(dialog).toBeVisible();
    await shootWindow('pending-takes.app.png');
    notes.push(`The pending takes dialog (the engine killed while Vox Lead recorded; the restarted engine lists the take with Keep and Discard) is ${locale}/pending-takes.app.png, the app's alone: the mockup has no such dialog.`);
    await page.getByTestId('pending-takes-later').click();
    await expect(dialog).toBeHidden();
  } finally {
    engine.close();
  }
}

// m5b-ui-sends-buses' app-only states (UI redesign 3.4; 10.11, 25): the
// mockup draws the rack row with Inserts lit, no bus strip, no send and the
// Sends section shut. Two buses (Verb, Delay) and a post-fader send from Vox
// Lead to Verb are made through the protocol and taken back with
// session.undo at the end, so the later states see the session as before.
async function sendsBusesStates(page: Page, dir: string, locale: string, notes: string[], parts: readonly Part[]): Promise<void> {
  const region = (id: string) => {
    const rect = parts.find((part) => part.id === id);
    if (!rect) throw new Error(`the mockup has no region ${id}`);
    return rect;
  };
  const shootRegion = async (id: string, file: string, away = true) => {
    if (away) await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, file), encodePng(crop(decodePng(await page.screenshot()), region(id))));
  };
  const shootWindow = async (file: string) => {
    await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, file), await page.screenshot());
  };
  const vox = TRACK_IDS[4]!;
  const racks = page.locator('[data-part="mixer-racks"]');
  const engine = await engineClient(page);
  try {
    const before = (await engine.call('session.inspect')).revisions as number;
    await engine.call('command.execute', {
      commands: [
        { op: 'bus.add', busId: 'bus_fid_verb', name: 'Verb' },
        { op: 'bus.add', busId: 'bus_fid_delay', name: 'Delay' },
        { op: 'send.add', sendId: 'snd_fid_verb', trackId: vox, busId: 'bus_fid_verb', levelMilliDb: -6000, pre: false },
        { op: 'send.add', sendId: 'snd_fid_delay', trackId: vox, busId: 'bus_fid_delay', levelMilliDb: -12000, pre: true },
        { op: 'bus.set_output', busId: 'bus_fid_verb', output: { busId: 'bus_fid_delay' } },
      ],
    });
    await expect(page.getByTestId('mixer-strip-bus-bus_fid_delay')).toBeVisible();

    // The Inspector with Vox Lead's Sends section open, a send per slot, and the Routing section's Out row.
    await page.getByTestId(`track-header-${vox}`).click({ position: { x: 30, y: 30 } });
    await expect(page.locator('[data-part="inspector-sends"]').getByTestId('islot-send-snd_fid_verb')).toBeVisible();
    await shootRegion('left-zone', 'left-zone.sends.app.png');
    // inspector-a's selected track (m5c-ui-channel-inspector, acceptance 3, 11.2): each
    // section one line with its summary, Routing, Automation and Notepad shut, Sends
    // opened by itself as it holds a send; beside inspector-a (left), this module's reference.
    await expect(page.locator('[data-part="inspector-routing"]')).toHaveClass(/\bshut\b/);
    await expect(page.locator('[data-part="inspector-sends"]')).not.toHaveClass(/\bshut\b/);
    fs.writeFileSync(path.join(dir, 'left-zone.sends.side-by-side.png'), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, 'arrange', 'shots', 'inspector-a.png'))), decodePng(fs.readFileSync(path.join(dir, 'left-zone.sends.app.png'))))));
    notes.push(`The Inspector's Sends section open with Vox Lead's two sends (Verb post-fader, Delay pre-fader) and the + of its head, under the shut Routing section's "Input → Output" summary, is ${locale}/left-zone.sends.app.png; ${locale}/left-zone.sends.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/inspector-a.png (left), the reference that replaces the old mockup for this module (11.2). The old mockup draws the Sends section shut (sec('Sends','','0')); the app opens it by itself when it holds a send (m5c-ui-channel-inspector, UI redesign 11.1), so left-zone.app.png, with no send, has it shut as the mockup does. Compare it with ${locale}/left-zone.mockup.png.`);

    // The Sends rack: the strips' send slots (m5c-ui-sends: the on dot, the name and the value, always shown).
    await racks.getByTestId('rack-sends').click();
    await expect(page.getByTestId('send-snd_fid_verb')).toBeVisible();
    await shootRegion('lower-zone', 'lower-zone.sends.app.png');
    notes.push(`The Sends rack lit beside Inserts (two racks at most, m5c-ui-mixconsole; Vox Lead's send slots, sends-a's: the on dot, the name and the value, Verb -6.0 post-fader and Delay "pre-12" pre-fader with the catalog's pre mark; the other tracks' two empty slots; the bus strips' empty Sends box) with the bus strips Verb and Delay after the tracks is ${locale}/lower-zone.sends.app.png, the app's alone: the mockup draws Inserts lit and no bus strip. Compare it with ${locale}/lower-zone.mockup.png.`);

    // The send menu of an empty send slot (m5c-ui-sends): the buses, then add-bus-and-send.
    await page.getByTestId(`mixer-strip-${TRACK_IDS[0]!}`).locator('.ins[data-rack="sends"] .slot.empty').first().click();
    await expect(page.getByTestId('send-menu')).toBeVisible();
    await shootWindow('send-menu.app.png');
    notes.push(`The menu of an empty send slot, at the slot (the buses in busOrder, then "Add bus and send"), is ${locale}/send-menu.app.png, the app's alone: the redesign mockup has no such menu; compare it with docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/sends-a.png.`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('send-menu')).toHaveCount(0);

    // The Routing rack: every strip's output selector (Verb routed to Delay); a selected bus strip.
    await racks.getByTestId('rack-routing').click();
    await expect(page.getByTestId('output-bus_fid_delay')).toBeVisible();
    await page.getByTestId('mixer-strip-bus-bus_fid_delay').locator('.scale').click();
    await expect(page.getByTestId('mixer-strip-bus-bus_fid_delay').locator('.nametag')).toHaveAttribute('aria-pressed', 'true');
    await shootRegion('lower-zone', 'lower-zone.routing.app.png');
    notes.push(`The Routing rack lit (each strip's output selector: the tracks to the master, Verb to Delay, Delay to the master) with the bus strip Delay selected (.sel) is ${locale}/lower-zone.routing.app.png, the app's alone: the mockup draws Inserts lit and no bus strip.`);

    // Delay's output menu (m5c-ui-sends): Verb, which routes to Delay, is disabled with the reason.
    await page.getByTestId('output-bus_fid_delay').click();
    await expect(page.getByTestId('output-menu-bus_fid_verb')).toBeDisabled();
    await shootRegion('lower-zone', 'lower-zone.output-menu.app.png');
    notes.push(`Delay's output menu at its routing slot: the master checked, Verb disabled because it already outputs to Delay, with the reason, is ${locale}/lower-zone.output-menu.app.png, the app's alone; compare it with docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/dialogs.png (the output menu).`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-menu')).toHaveCount(0);

    // Remove Bus on the selected Delay, which has a send and a bus routed to it: not asked
    // (m5c-ui-feedback-window); the done message names them and offers Undo, pressed after the shot.
    await page.getByTestId('mixer-strip-bus-bus_fid_delay').locator('.scale').click();
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('mixer.bus.remove')!.click());
    const removed = page.locator('[data-testid="toast"][data-kind="done"]').filter({ has: page.getByTestId('toast-action') });
    await expect(removed).toBeVisible();
    await shootWindow('bus-remove-message.app.png');
    fs.writeFileSync(path.join(dir, 'bus-remove-message.side-by-side.png'), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, 'mix-ai', 'shots', 'feedback-a.png'))), decodePng(fs.readFileSync(path.join(dir, 'bus-remove-message.app.png'))))));
    notes.push(`The message of Remove Bus on Delay (Vox Lead's send went, Verb now outputs to the master) with Undo, at the project zone's lower edge, is ${locale}/bus-remove-message.app.png; ${locale}/bus-remove-message.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/feedback-a.png (left), whose done message (the green one, with its Undo button) is this kind; the arrange review's dialogs.png draws a removal's own message ("已移除音軌「Vox Lead」", with what went and 復原). The mix-ai dialogs' question for removing a bus is not built (UI redesign 11.1, "What is not asked").`);
    await removed.getByTestId('toast-action').click();
    await expect(page.getByTestId('mixer-strip-bus-bus_fid_delay')).toBeVisible();

    // Back as before: Inserts lit alone (Inserts lit drops Sends, the earliest; Routing pressed again turns it off), the bus selection cleared, the five commands taken back.
    await racks.getByTestId('rack-inserts').click();
    await racks.getByTestId('rack-routing').click();
    await expect(racks.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    // One command.execute was one revision, the removal and its Undo two more; the disabled routing sent none.
    expect((await engine.call('session.inspect')).revisions).toBe(before + 3);
    await engine.call('session.undo');
    await expect(page.locator('[data-testid^="mixer-strip-bus-"]')).toHaveCount(0);
  } finally {
    engine.close();
  }
}

// m5c-ui-inserts' states (UI redesign 11.1, "Inserts and the plugin
// picker"), beside the mix-ai mockup's shots (Chinese only, 11.2): the picker
// at an empty slot of Kick and a loaded slot's menu (inserts-a), then a slot
// whose plugin is not on this computer and one not allowed yet, each with
// its menu (inserts-states 5 and 6). The two slots are inserted by one
// command.execute each and taken back after; the test plugin is allowed
// again. Without SIANN_TEST_PLUGIN_CLAP the racks hold no plugin: skipped.
async function insertsStates(page: Page, dir: string, locale: string, notes: string[]): Promise<void> {
  const plugin = process.env.SIANN_TEST_PLUGIN_CLAP;
  if (!plugin) {
    notes.push('SIANN_TEST_PLUGIN_CLAP is not set: the picker and the slot states of m5c-ui-inserts were not shot.');
    return;
  }
  const shots = path.join(REPO, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'shots');
  const pair = async (file: string, mockup: string) => {
    await painted(page);
    const app = decodePng(await page.screenshot());
    fs.writeFileSync(path.join(dir, `${file}.app.png`), encodePng(app));
    fs.copyFileSync(path.join(shots, mockup), path.join(dir, `${file}.mockup.png`));
    fs.writeFileSync(path.join(dir, `${file}.side-by-side.png`), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(shots, mockup))), app)));
  };
  const kick = TRACK_IDS[0]!;
  const keys = TRACK_IDS[3]!;
  const strip = (id: string) => page.getByTestId(`mixer-strip-${id}`).locator('.ins[data-rack="inserts"]');
  await expect(strip(kick).locator('.slot:not(.empty)')).toHaveCount(1);
  // The picker at Kick's empty slot.
  await strip(kick).locator('.slot.empty').first().click();
  const picker = page.getByTestId('plugin-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('picker-install').first()).toBeVisible();
  await page.mouse.move(VIEW.width - 2, 1);
  await pair('inserts-a', 'inserts-a.png');
  notes.push(`The plugin picker at Kick's empty slot (the head with the owner, the search field, All plugins with each install's format, the key hints) is ${locale}/inserts-a.app.png; ${locale}/inserts-a.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/inserts-a.png (left; ${locale}/inserts-a.mockup.png). The mockup's picker sits over Bass with Recently used; here the slots were filled by the protocol, so no plugin was used from the picker yet.`);
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  // A loaded slot's menu.
  await strip(kick).locator('.slot:not(.empty)').first().click({ button: 'right' });
  await expect(page.getByTestId('insert-menu')).toBeVisible();
  await page.mouse.move(VIEW.width - 2, 1);
  await pair('insert-menu', 'inserts-a.png');
  notes.push(`A loaded slot's menu (Open editor, Bypass, Replace plugin…, Remove, with their hints) is ${locale}/insert-menu.app.png; ${locale}/insert-menu.side-by-side.png sets it beside inserts-a.png (left), whose slot menu is drawn beside the picker.`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('insert-menu')).toHaveCount(0);
  // A missing slot on Kick and a not-allowed one on Keys, each with its menu.
  const engine = await engineClient(page);
  try {
    const registry = (await engine.call('plugin.registry')) as { plugins: Array<{ format: string; path: string; uid: string | null }> };
    const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(plugin))!;
    await engine.call('command.execute', { commands: [{ op: 'plugin.insert', trackId: kick, index: 1, slotId: 'slt_fid_gone', descriptor: { format: 'clap', uid: 'org.example.lsp-compressor', name: 'LSP Compressor', path: path.join(os.tmpdir(), 'siann-fidelity-gone', 'LSP Compressor.clap') }, stateBlob: null }] });
    await engine.call('plugin.approve', { format: install.format, path: install.path, approved: false });
    await engine.call('command.execute', { commands: [{ op: 'plugin.insert', trackId: keys, index: 1, slotId: 'slt_fid_wait', descriptor: { format: install.format, uid: install.uid ?? 'org.siann.test-plugin', name: 'SIANN Test Plugin', path: install.path }, stateBlob: null }] });
    await expect(page.getByTestId('slot-slt_fid_gone')).toHaveAttribute('data-words', 'missing');
    await expect(page.getByTestId('slot-slt_fid_wait')).toHaveAttribute('data-words', 'notAllowed');
    await page.getByTestId('slot-open-slt_fid_gone').click();
    await expect(page.getByTestId('insert-state-menu')).toBeVisible();
    await page.mouse.move(VIEW.width - 2, 1);
    await pair('inserts-states', 'inserts-states.png');
    notes.push(`A slot whose plugin is not on this computer (Kick's second: the warn icon, the name and "Missing") with its menu (state 5: what that means, Use another plugin…, Remove this slot), and Keys' second slot not allowed yet ("Locked"), is ${locale}/inserts-states.app.png; ${locale}/inserts-states.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/inserts-states.png (left; ${locale}/inserts-states.mockup.png). The picker's reading, none found and checking states cannot be held against the real engine: unit renders only.`);
    await page.keyboard.press('Escape');
    await page.getByTestId('slot-open-slt_fid_wait').click();
    await expect(page.getByTestId('insert-state-allow')).toBeVisible();
    await page.mouse.move(VIEW.width - 2, 1);
    await pair('inserts-states.not-allowed', 'inserts-states.png');
    notes.push(`The menu of the slot not allowed yet (state 6: Use another plugin…, Allow…, Remove this slot) is ${locale}/inserts-states.not-allowed.app.png, beside inserts-states.png in ${locale}/inserts-states.not-allowed.side-by-side.png.`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('insert-state-menu')).toHaveCount(0);
    await engine.call('session.undo');
    await engine.call('session.undo');
    await engine.call('plugin.approve', { format: install.format, path: install.path, approved: true });
    await expect(page.locator('[data-testid="slot-slt_fid_gone"], [data-testid="slot-slt_fid_wait"]')).toHaveCount(0);
  } finally {
    engine.close();
  }
}

// m6a-ui-automation's app-only states (UI redesign 3.2, "Automation lanes";
// 3.5): the mockup draws W unlit, the Automation section shut, no lane row and
// the Draw tool not chosen. Vox Lead, the mockup's selected track, is armed
// with W; Kick, whose rows are at the top of the event display, gets a volume
// curve and a pan lane that does not read. Everything is taken back at the
// end: W, the section, the rows, the tool, and the two revisions by
// session.undo.
async function automationStates(page: Page, dir: string, locale: string, notes: string[], parts: readonly Part[]): Promise<void> {
  const shootRegion = async (id: string, file: string, away = true) => {
    const rect = parts.find((part) => part.id === id);
    if (!rect) throw new Error(`the mockup has no region ${id}`);
    if (away) await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, file), encodePng(crop(decodePng(await page.screenshot()), rect)));
  };
  const kick = TRACK_IDS[0]!;
  const vox = TRACK_IDS[4]!;
  const engine = await engineClient(page);
  const number = async () => Number(String((await engine.call('session.inspect')).revision).slice(1));
  try {
    const before = await number();

    // W pressed on Vox Lead: lit on its header, its strip and in the Inspector.
    await page.getByTestId(`track-header-${vox}`).click({ position: { x: 30, y: 30 } });
    const write = page.locator('[data-part="inspector-write"]');
    await write.click();
    for (const control of [write, page.getByTestId(`track-write-${vox}`), page.getByTestId(`strip-write-${vox}`)]) await expect(control).toHaveAttribute('aria-pressed', 'true');
    await shootRegion('lower-zone', 'lower-zone.write-on.app.png');
    notes.push(`W lit on Vox Lead's strip (armed in Touch; red by an app-only shell.css rule on existing tokens) beside its lit R is ${locale}/lower-zone.write-on.app.png, the app's alone: the mockup draws W unlit. Compare it with ${locale}/lower-zone.mockup.png.`);

    // The Automation section open, with W lit above it.
    const section = page.getByTestId('inspector-automation-toggle');
    await section.click();
    await expect(page.getByTestId('automation-mode')).toBeVisible();
    await page.getByTestId('automation-trim').scrollIntoViewIfNeeded();
    await shootRegion('left-zone', 'left-zone.automation-open.app.png');
    notes.push(`The Inspector's Automation section open (its head's Read, the write mode and Trim) with Vox Lead's W lit is ${locale}/left-zone.automation-open.app.png, the app's alone: the mockup draws the section shut and W unlit. Compare its head with ${locale}/left-zone.mockup.png.`);
    await section.click();
    await expect(section).toHaveAttribute('aria-expanded', 'false');

    // Kick's lanes open: a volume curve, and a pan lane with its read off (drawn at 45 %).
    const curve = [[0, -24000], [3, -6000], [6, -6000], [9, 3000], [13, -12000]].map(([bar, value]) => ({ position: String(bar! * BAR), value }));
    await engine.call('command.execute', {
      commands: [
        { op: 'automation.set_points', laneId: automationLaneId(`track:${kick}`), points: curve },
        { op: 'automation.add_lane', laneId: 'lane_fid_kick_pan', target: { ref: `track:${kick}`, param: 'pan' }, points: [{ position: '0', value: -5000 }, { position: String(10 * BAR), value: 5000 }], read: false },
      ],
    });
    await page.getByTestId(`track-lanes-${kick}`).click();
    await expect(page.locator('.lane-head')).toHaveCount(2);
    type Row = { key: string; y: number; height: number; points: Array<{ x: number; y: number; value: number }> };
    const gainRow = async () => (await hook<Row[]>(page, 'laneRows')).find((row) => row.key === `track:${kick}/gain`);
    await expect.poll(async () => (await gainRow())?.points.length ?? 0).toBe(curve.length);
    await eventDisplaySettled(page);
    await shootRegion('project-zone', 'project-zone.lanes.app.png');
    notes.push(`Kick's automation lanes open (the arrow at its header's lower-left corner; Volume with a curve of five points, Pan dimmed since its read is off) with Vox Lead's W lit on its header is ${locale}/project-zone.lanes.app.png. The redesign mockup draws no lane row; the reference for the rows is the arrange review's automation-a, which ${locale}/automation-lanes.side-by-side.png sets beside the app (m5c-ui-clips-automation's states, below).`);

    // The Draw tool chosen and dragging a point, before the release.
    await page.getByTestId('tool-draw').click();
    await expect(page.getByTestId('tool-draw')).toHaveAttribute('aria-pressed', 'true');
    const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
    const gain = (await gainRow())!;
    const from = gain.points[1]!;
    await page.mouse.move(canvas.x + from.x, canvas.y + from.y);
    await page.mouse.down();
    await page.mouse.move(canvas.x + from.x, canvas.y + gain.y + gain.height / 4, { steps: 4 });
    await shootRegion('project-zone', 'project-zone.draw.app.png', false);
    notes.push(`The Draw tool (key 8, tool-8 lit in the toolbar) dragging a point of Kick's volume lane, its value beside the pointer, is ${locale}/project-zone.draw.app.png, the app's alone: the mockup draws the Object Selection tool lit and no lane.`);
    await page.mouse.up();
    await expect.poll(number).toBe(before + 2);

    // Back as before.
    await page.getByTestId('tool-select').click();
    await page.getByTestId(`track-lanes-${kick}`).click();
    await expect(page.locator('.lane-head')).toHaveCount(0);
    // The arrow's press selected Kick: W comes off on Vox Lead's own header.
    await page.getByTestId(`track-write-${vox}`).click();
    await expect.poll(async () => (await engine.call('automation.arm_state')).armed).toEqual([]);
    await expect(page.getByTestId(`track-write-${vox}`)).toHaveAttribute('aria-pressed', 'false');
    await engine.call('session.undo');
    await engine.call('session.undo');
    await expect(page.getByTestId('revision')).toHaveText(`r${before + 4}`);
    await eventDisplaySettled(page);
  } finally {
    engine.close();
  }
}

// m6c-ui-master-channel's app-only states (UI redesign 3.4, "The Channel zone
// has a subject"; 10.11, 28): the mockup draws the master's M and e unlit and
// no Channel zone. M pressed lights it (one revision, taken back by
// session.undo); e pressed lights it and shows the Channel zone on the
// master, the track selection and every track's e unchanged; e again hides
// the zone. The master's rack holds the session's "Limiter" in all of them
// when the test plugin is there.
async function masterChannelStates(page: Page, dir: string, locale: string, notes: string[], parts: readonly Part[]): Promise<void> {
  const lowerZone = parts.find((part) => part.id === 'lower-zone');
  if (!lowerZone) throw new Error('the mockup has no region lower-zone');
  const mute = page.getByTestId('strip-master-mute');
  const edit = page.getByTestId('strip-master-edit');
  if ((await mute.count()) === 0 || (await edit.count()) === 0) {
    notes.push('The engine lists no features.masterMute: the master\'s M lit, its e lit and the Channel zone on the master were not shot.');
    return;
  }
  const rack = (await page.getByTestId('mixer-strip-master').locator('.ins[data-rack="inserts"] .slot:not(.empty) .n').allInnerTexts()).join(', ');
  const holds = rack === '' ? 'its rack empty (no test plugin)' : `its rack holding ${rack}`;
  const selected = await page.locator('.strip.sel').evaluateAll((strips) => strips.map((strip) => strip.getAttribute('data-testid')));
  const engine = await engineClient(page);
  const number = async () => Number(String((await engine.call('session.inspect')).revision).slice(1));
  try {
    const before = await number();

    // M lit: the master muted, one revision.
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await expect(mute).toHaveClass(/\bon\b/);
    await expect.poll(number).toBe(before + 1);
    await page.mouse.move(VIEW.width - 2, 1);
    await painted(page);
    fs.writeFileSync(path.join(dir, 'lower-zone.master-mute.app.png'), encodePng(crop(decodePng(await page.screenshot()), lowerZone)));
    notes.push(`The master's M lit (master.set_mute, one revision; lit as a track's M is, ${holds}) is ${locale}/lower-zone.master-mute.app.png, the app's alone: the mockup draws the master's M unlit. Compare it with ${locale}/lower-zone.mockup.png.`);
    await engine.call('session.undo');
    await expect(mute).toHaveAttribute('aria-pressed', 'false');

    // e lit: the Channel zone shows the master; the selection and the tracks' e stay.
    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    const displayAt = async () => Math.round((await page.locator('[data-part="event-display"]').boundingBox())?.width ?? -1);
    const displayBefore = await displayAt();
    await edit.click();
    const channel = page.getByTestId('zone-channel');
    await expect(channel).toBeVisible();
    await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid^="edit-"][aria-pressed="true"]')).toHaveCount(0);
    await expect(page.locator('[data-part="inspector-edit"]')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.locator('.strip.sel').evaluateAll((strips) => strips.map((strip) => strip.getAttribute('data-testid')))).toEqual(selected);
    await page.mouse.move(VIEW.width - 2, 1);
    // The zone's opening animates the columns: the event display has followed and drawn at the last size.
    await eventDisplaySettled(page);
    await painted(page);
    const shot = await page.screenshot();
    const whole = decodePng(shot);
    const lowerBox = (await page.locator('[data-region="lower-zone"]').boundingBox())!;
    fs.writeFileSync(path.join(dir, 'lower-zone.master-edit.app.png'), encodePng(crop(whole, { x: lowerBox.x, y: lowerBox.y, w: lowerBox.width, h: lowerBox.height })));
    notes.push(`The master's e lit while the Channel zone shows the master (no track's e lit, the selected strip still selected, ${holds}) is ${locale}/lower-zone.master-edit.app.png, the app's alone: the mockup draws the master's e unlit. Compare it with ${locale}/lower-zone.mockup.png.`);
    fs.writeFileSync(path.join(dir, 'channel-master.app.png'), shot);
    const zoneBox = (await channel.boundingBox())!;
    const zoneImage = crop(whole, { x: zoneBox.x, y: zoneBox.y, w: zoneBox.width, h: zoneBox.height });
    fs.writeFileSync(path.join(dir, 'channel-zone.master.app.png'), encodePng(zoneImage));
    fs.writeFileSync(path.join(dir, 'channel-zone.master.side-by-side.png'), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, 'mix-ai', 'shots', 'channel-a.png'))), zoneImage)));
    notes.push(`The Channel zone on the master (its head, the Inserts section with the master's slots and "+ Insert", M, R and W, the fader, its readout and the name; no Routing or Sends section, no pan, S or record enable: the master has none) is ${locale}/channel-master.app.png (the whole window) and ${locale}/channel-zone.master.app.png (the zone alone), the app's alone: the UI redesign mockup draws the zone button only, and the mix-ai review's channel-a draws the zone on a track. ${locale}/channel-zone.master.side-by-side.png sets the zone beside docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/channel-a.png (left) for the column's look only.`);

    // Back as before: e again hides the zone, and the columns animate back.
    await edit.click();
    await expect(channel).toBeHidden();
    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(displayAt).toBe(displayBefore);
    await eventDisplaySettled(page);
    await painted(page);
  } finally {
    engine.close();
  }
}

// ---------------------------------------------------------------- the gate

function commit(): string {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : 'unknown';
}

const report: GateReport = { generated: new Date().toISOString(), commit: commit(), platform: `${process.platform} ${os.release()}`, locales: [] };

function writeReport(): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT, 'report.md'), markdownReport(report, MANIFEST, 80));
}

for (const [locale, setting] of Object.entries(MANIFEST.locales)) {
  test(`the mockup's measurement (${locale})`, async () => {
    test.skip(!MOCKUP_ONLY, 'set SIANN_FIDELITY_MOCKUP_ONLY=1 to measure the mockup alone');
    const dir = path.join(OUT, locale);
    fs.mkdirSync(dir, { recursive: true });
    const mockup = await openMockup(MOCKUP_ROOT, setting.query);
    try {
      const measured = await collectMockup(mockup.page);
      const shot = await mockup.page.screenshot();
      fs.writeFileSync(path.join(dir, 'mockup-parts.json'), `${JSON.stringify({ root: MOCKUP_ROOT, locale, parts: measured.parts, masks: measured.masks }, null, 1)}\n`);
      fs.writeFileSync(path.join(dir, 'mockup.png'), shot);
      const image = decodePng(shot);
      for (const region of MANIFEST.regions) {
        const rect = measured.parts.find((part) => part.id === region);
        if (!rect) throw new Error(`the mockup has no region ${region}`);
        fs.writeFileSync(path.join(dir, `${region}.mockup.png`), encodePng(crop(image, rect)));
      }
      console.log(`fidelity [${locale}]: the mockup measured in ${dir}`);
    } finally {
      await mockup.close();
    }
  });

  test(`the app matches the mockup (${locale})`, async () => {
    test.skip(MOCKUP_ONLY, 'SIANN_FIDELITY_MOCKUP_ONLY=1 measures the mockup alone');
    test.setTimeout(360_000);
    const dir = path.join(OUT, locale);
    fs.mkdirSync(dir, { recursive: true });
    const notes: string[] = [];

    const measured: { parts?: Collected; shot?: Buffer } = {};
    const page = await openApp(locale, setting.languages, notes, async (electronApp) => {
      const mockup = await openMockupInApp(electronApp, REPO, setting.query);
      try {
        measured.parts = await collectMockup(mockup.page);
        measured.shot = await mockup.page.screenshot();
      } finally {
        await mockup.close();
      }
    });
    const mockupParts = measured.parts;
    const mockupShot = measured.shot;
    if (!mockupParts || !mockupShot) throw new Error('the mockup was not measured');
    // m5b-ui-plan-metadata's parts are in the window (the agent row, the plan's title and intent), and m5b-ui-composer's box.
    for (const id of ['agent-row', 'plan-title', 'plan-intent', 'composer']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(1);
    // m5b-ui-recording's parts are in the window: Record, the Inspector's record enable and monitor, and each header's and strip's record enable.
    for (const id of ['transport-record', 'inspector-record', 'inspector-monitor']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(1);
    await expect(page.locator('[data-part-item="track"] [data-part-of="record"]').first()).toBeVisible();
    await expect(page.locator('[data-part-item="strip"] [data-part-of="record"]').first()).toBeVisible();
    const appParts = await collectApp(page);
    const appShot = await page.screenshot();
    fs.writeFileSync(path.join(dir, 'mockup.png'), mockupShot);
    fs.writeFileSync(path.join(dir, 'app.png'), appShot);

    // Layer 2: geometry and computed styles.
    const comparison = compareParts(MANIFEST, mockupParts.parts, appParts.parts);
    // m6a-ui-automation: R is lit as the mockup draws it, and W as unlit, on every header, strip and the Inspector.
    const readWrite = /^(track|strip)-\d+-(read|write)$|^inspector-(read|write)$/;
    expect(mockupParts.parts.filter((part) => readWrite.test(part.id)).length).toBe(2 * (2 * TRACK_IDS.length + 1));
    expect(comparison.findings.filter((finding) => finding.kind !== 'geometry' && readWrite.test(finding.id)), "R's and W's styles are the mockup's").toEqual([]);
    const mockupIds = new Set(mockupParts.parts.map((part) => part.id));
    const extra = appParts.parts.map((part) => part.id).filter((id) => !mockupIds.has(id));

    // Layer 3: the chrome's pixels, per region. Masked on both sides:
    // waveform interiors, dynamic content, and every skipped part, each with
    // the shadow it casts beside its box (maskOf).
    const masks: Rect[] = [...mockupParts.masks, ...appParts.masks];
    for (const part of [...mockupParts.parts, ...appParts.parts]) {
      const mode = ownerOf(MANIFEST, part.id)?.mode;
      if (mode === 'pending' || mode === 'unowned' || matches(MANIFEST.pixels.dynamic, part.id)) masks.push(maskOf(part));
    }
    const mockupImage = decodePng(mockupShot);
    const appImage = decodePng(appShot);
    const regions: RegionReport[] = [];
    for (const region of MANIFEST.regions) {
      const rect = mockupParts.parts.find((part) => part.id === region);
      if (!rect) throw new Error(`the mockup has no region ${region}`);
      const owner = ownerOf(MANIFEST, region);
      if (!owner) throw new Error(`no manifest rule owns region ${region}`);
      const result = diffRegion(region, mockupImage, appImage, rect, masks, MANIFEST.pixels.channelTolerance);
      const files = { mockup: `${locale}/${region}.mockup.png`, app: `${locale}/${region}.app.png`, diff: `${locale}/${region}.diff.png` };
      fs.writeFileSync(path.join(OUT, files.mockup), encodePng(crop(mockupImage, rect)));
      fs.writeFileSync(path.join(OUT, files.app), encodePng(crop(appImage, rect)));
      fs.writeFileSync(path.join(OUT, files.diff), encodePng(result.diff));
      regions.push({
        region,
        feature: owner.feature,
        gate: owner.gate,
        mode: owner.mode,
        compared: result.compared,
        masked: result.masked,
        mismatched: result.mismatched,
        ratio: result.ratio,
        over: result.ratio > MANIFEST.pixels.maxMismatch,
        files,
      });
    }

    // m5b-ui-edit-more's states the mockup does not show, the app's alone,
    // with the mockup's clip still selected and nothing committed: the
    // repeat dialog (Ctrl+K, over the whole window), the snap type menu open
    // from the snap field's chevron and the info line's Start open as a text
    // field (each over the project zone). Each is cancelled with Escape.
    const projectZone = mockupParts.parts.find((part) => part.id === 'project-zone');
    if (projectZone && (await page.getByTestId('info-line').getAttribute('data-clip')) !== '') {
      await expect(page.getByTestId('zone-project')).toHaveAttribute('data-focused', 'true');
      await page.keyboard.press('ControlOrMeta+KeyK');
      await expect(page.getByTestId('repeat-dialog')).toBeVisible();
      await expect(page.getByTestId('repeat-count')).toBeFocused();
      // Three copies, as the arrange review's dialog draws it.
      await page.getByTestId('repeat-count').fill('3');
      await expect(page.getByTestId('repeat-range')).toBeVisible();
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      fs.writeFileSync(path.join(dir, 'repeat-dialog.app.png'), await page.screenshot());
      fs.writeFileSync(path.join(dir, 'repeat-dialog.side-by-side.png'), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, 'arrange', 'shots', 'dialogs.png'))), decodePng(fs.readFileSync(path.join(dir, 'repeat-dialog.app.png'))))));
      notes.push(`The repeat dialog (Ctrl+K on the selected clip, three copies: the stepper, the strip of the clip and its copies, where they go, and "Repeat 3 times") is ${locale}/repeat-dialog.app.png; ${locale}/repeat-dialog.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/dialogs.png (left; its first dialog, "重複「Chorus A · take 3」"). The redesign mockup has no such dialog, and the review's mockup is Chinese only.`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('repeat-dialog')).toBeHidden();

      await page.getByTestId('snap-type').click();
      await expect(page.getByTestId('snap-type-menu')).toBeVisible();
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      fs.writeFileSync(path.join(dir, 'project-zone.snap-type-menu.app.png'), encodePng(crop(decodePng(await page.screenshot()), projectZone)));
      notes.push(`The snap type menu open is ${locale}/project-zone.snap-type-menu.app.png, the app's alone: the mockup has no such menu.`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('snap-type-menu')).toHaveCount(0);

      await page.getByTestId('info-start').click();
      await expect(page.getByTestId('info-start-input')).toBeFocused();
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      fs.writeFileSync(path.join(dir, 'project-zone.info-edit.app.png'), encodePng(crop(decodePng(await page.screenshot()), projectZone)));
      notes.push(`The info line with its Start value open as a text field is ${locale}/project-zone.info-edit.app.png, the app's alone: the mockup's info line only shows its values.`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('info-start-input')).toHaveCount(0);
    }

    // m5b-ui-editor-channel's states the mockup does not draw (it draws the
    // Editor tab's label and the Channel zone button only), the app's alone,
    // with the mockup's clip and track still selected and nothing committed:
    // the Editor tab on that clip (over the lower zone), then on the
    // MixConsole tab the Channel zone open on the selected track with its e
    // lit, on the zone's strip, the MixConsole's strip and in the Inspector
    // (the whole window: the zone moves the columns). The empty Editor tab
    // follows in the resting state below.
    const lowerArea = mockupParts.parts.find((part) => part.id === 'lower-zone');
    const shownClip = await page.getByTestId('info-line').getAttribute('data-clip');
    if (lowerArea && shownClip) {
      await page.getByTestId('tab-lower-editor').click();
      await expect(page.getByTestId('editor')).toHaveAttribute('data-clip', shownClip);
      await expect.poll(() => page.evaluate(() => (window as unknown as { __siannEditor?: { columns(): number } }).__siannEditor?.columns() ?? 0)).toBeGreaterThan(0);
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      fs.writeFileSync(path.join(dir, 'lower-zone.editor.app.png'), encodePng(crop(decodePng(await page.screenshot()), lowerArea)));
      notes.push(`The Editor tab with the selected clip (${shownClip}) is ${locale}/lower-zone.editor.app.png, the app's alone: the mockup draws the tab's label only.`);

      await page.getByTestId('tab-lower-mixconsole').click();
      await expect(page.getByTestId('tab-lower-mixconsole')).toHaveAttribute('aria-selected', 'true');
      await page.getByTestId('zone-button-channel').click();
      const channel = page.getByTestId('zone-channel');
      await expect(channel).toBeVisible();
      // channel-a's column at 148 px (m5c-ui-channel-inspector).
      await expect(channel.locator('.cz')).toHaveCount(1);
      await expect.poll(async () => Math.round((await channel.boundingBox())?.width ?? 0)).toBe(148);
      await expect(page.locator('[data-part="inspector-edit"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('[data-testid^="edit-"][aria-pressed="true"]')).toHaveCount(1);
      await page.mouse.move(VIEW.width - 2, 1);
      // The zone's opening animates the columns: the event display has followed and drawn at the last size.
      await eventDisplaySettled(page);
      await painted(page);
      const channelShot = await page.screenshot();
      // The capture shows the event display drawn (its ruler, lanes and clips), not a blank canvas.
      const displayBox = await page.locator('[data-part="event-display"]').boundingBox();
      expect(displayBox).not.toBeNull();
      const drawn = crop(decodePng(channelShot), { x: displayBox!.x, y: displayBox!.y, w: displayBox!.width, h: displayBox!.height });
      const colours = new Set<number>();
      for (let i = 0; i < drawn.data.length; i += 4) colours.add((drawn.data[i]! << 16) | (drawn.data[i + 1]! << 8) | drawn.data[i + 2]!);
      fs.writeFileSync(path.join(dir, 'channel.app.png'), channelShot);
      const zoneBox = (await channel.boundingBox())!;
      const zoneImage = crop(decodePng(channelShot), { x: zoneBox.x, y: zoneBox.y, w: zoneBox.width, h: zoneBox.height });
      fs.writeFileSync(path.join(dir, 'channel-zone.app.png'), encodePng(zoneImage));
      // Acceptance 3 and 11.2: the zone beside channel-a (left), the review's Chinese-only reference.
      fs.writeFileSync(path.join(dir, 'channel-zone.side-by-side.png'), encodePng(sideBySide(decodePng(fs.readFileSync(path.join(UX_REVIEW, 'mix-ai', 'shots', 'channel-a.png'))), zoneImage)));
      expect(colours.size, 'the event display in channel.app.png has more than its background').toBeGreaterThan(16);
      notes.push(`The Channel zone open on the selected track, with its e lit on the MixConsole's strip and in the Inspector, is ${locale}/channel.app.png (the whole window); the zone alone, channel-a's column, is ${locale}/channel-zone.app.png; ${locale}/channel-zone.side-by-side.png sets it beside docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/shots/channel-a.png (left; its new design is the right-hand column; the UI redesign mockup draws the zone button only).`);
      await page.getByTestId('zone-button-channel').click();
      await expect(channel).toBeHidden();
      // The columns have animated back: the event display is where it was measured.
      const measured = appParts.parts.find((part) => part.id === 'event-display');
      if (measured) await expect.poll(async () => Math.round((await page.locator('[data-part="event-display"]').boundingBox())?.x ?? -1)).toBe(Math.round(measured.x));
      await eventDisplaySettled(page);
      await painted(page);
    }

    // The resting state (m5-ui-port-arrange-canvas): no clip selected. The
    // mockup draws its clip selected, so this is the app's project zone alone,
    // beside the selected-clip pair above. An empty spot of lane 3 (Bass,
    // bars 1 and 2) takes the selection away.
    const zone = mockupParts.parts.find((part) => part.id === 'project-zone');
    const display = appParts.parts.find((part) => part.id === 'event-display');
    if (zone && display) {
      await page.mouse.click(display.x + 20, display.y + LANES_TOP + 2 * 53 + 25);
      await expect.poll(() => hook<string[]>(page, 'selectedClips')).toEqual([]);
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      fs.writeFileSync(path.join(dir, 'project-zone.resting.app.png'), encodePng(crop(decodePng(await page.screenshot()), zone)));
      notes.push(`The resting state (no clip selected) is ${locale}/project-zone.resting.app.png, the app's alone: the mockup shows a selected clip.`);
      // The Editor tab with no clip selected (m5b-ui-editor-channel): the
      // catalog's line and nothing else. The mockup draws the tab's label only.
      const lowerEmpty = mockupParts.parts.find((part) => part.id === 'lower-zone');
      await page.getByTestId('tab-lower-editor').click();
      await expect(page.getByTestId('editor-empty')).toBeVisible();
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      if (lowerEmpty) fs.writeFileSync(path.join(dir, 'lower-zone.editor-empty.app.png'), encodePng(crop(decodePng(await page.screenshot()), lowerEmpty)));
      notes.push(`The Editor tab with no clip selected is ${locale}/lower-zone.editor-empty.app.png, the app's alone: the mockup draws the tab's label only.`);
      await page.getByTestId('tab-lower-mixconsole').click();
      await expect(page.getByTestId('tab-lower-mixconsole')).toHaveAttribute('aria-selected', 'true');
      // The Media tab open (m5b-ui-media): Ctrl+P on the right zone. The
      // mockup draws the tab but not its content: the app's alone.
      const right = mockupParts.parts.find((part) => part.id === 'right-zone');
      await page.keyboard.press('ControlOrMeta+KeyP');
      await expect(page.getByTestId('media-tab')).toBeVisible();
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      if (right) fs.writeFileSync(path.join(dir, 'right-zone.media.app.png'), encodePng(crop(decodePng(await page.screenshot()), right)));
      notes.push(`The Media tab open (Ctrl+P) is ${locale}/right-zone.media.app.png, the app's alone: the mockup does not draw the tab's content.`);
      await page.getByTestId('tab-right-plans').click();
      await expect(page.getByTestId('media-tab')).toBeHidden();
    }

    // A strip with its fader held (m5-ui-port-mixer-strip, acceptance 9):
    // Bass's cap pressed and moved up, the screenshot taken before the
    // release, so the cap, the readout and the tooltip show the gesture's
    // value and nothing is committed. The muted strip is the mockup's FX, in
    // both images above. The mockup draws no held fader: the app's alone.
    const lowerZone = mockupParts.parts.find((part) => part.id === 'lower-zone');
    if (lowerZone) {
      const fader = page.getByTestId(`fader-${TRACK_IDS[2]!}`);
      const capBox = await fader.locator('.cap').boundingBox();
      if (!capBox) throw new Error('the Bass fader has no cap');
      const grab = { x: capBox.x + capBox.width / 2, y: capBox.y + capBox.height / 2 };
      const before = (await fader.getAttribute('aria-valuetext')) ?? '';
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      for (const dy of [-6, -12, -18]) await page.mouse.move(grab.x, grab.y + dy, { steps: 3 });
      await expect(fader).not.toHaveAttribute('aria-valuetext', before);
      await expect(page.getByTestId(`fader-${TRACK_IDS[2]!}-tooltip`)).toBeVisible();
      await painted(page);
      const heldValue = (await fader.getAttribute('aria-valuetext')) ?? '';
      fs.writeFileSync(path.join(dir, 'lower-zone.fader-held.app.png'), encodePng(crop(decodePng(await page.screenshot()), lowerZone)));
      notes.push(`The held-fader state (Bass held at ${heldValue} from ${before}, before the release; FX muted) is ${locale}/lower-zone.fader-held.app.png, the app's alone: the mockup draws no held fader. Compare it with ${locale}/lower-zone.mockup.png.`);
      await page.mouse.up();
    }

    // The left zone with no track selected (m5-ui-port-inspector, acceptance
    // 7): Ctrl-click on Vox Lead's header takes it out of the track selection,
    // and the Inspector shows its head and foot only. The mockup always shows
    // a selected track: the app's alone.
    const leftZone = mockupParts.parts.find((part) => part.id === 'left-zone');
    const inspectorA = () => decodePng(fs.readFileSync(path.join(UX_REVIEW, 'arrange', 'shots', 'inspector-a.png')));
    if (leftZone) {
      await page.getByTestId(`track-header-${TRACK_IDS[4]!}`).click({ modifiers: ['ControlOrMeta'], position: { x: 4, y: 4 } });
      await expect(page.locator('[data-part="inspector-track"]')).toHaveCount(0);
      await page.mouse.move(VIEW.width - 2, 1);
      await painted(page);
      const empty = crop(decodePng(await page.screenshot()), leftZone);
      fs.writeFileSync(path.join(dir, 'left-zone.empty.app.png'), encodePng(empty));
      fs.writeFileSync(path.join(dir, 'left-zone.empty.side-by-side.png'), encodePng(sideBySide(inspectorA(), empty)));
      notes.push(`The left zone with no track selected, inspector-a's empty state (m5c-ui-channel-inspector), is ${locale}/left-zone.empty.app.png; ${locale}/left-zone.empty.side-by-side.png sets it beside the arrange mockup's docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/shots/inspector-a.png (left): the UI redesign mockup always shows a selected track.`);
    }

    // m5b-ui-sends-buses' states the mockup does not draw, the app's alone:
    // the Sends section open with sends, the Sends rack, an empty send
    // slot's menu, the Routing rack with a selected bus strip, a bus's output
    // menu with its looping destination disabled (m5c-ui-sends) and the
    // removal confirmation (taken back after).
    await sendsBusesStates(page, dir, locale, notes, mockupParts.parts);

    // m5c-ui-inserts' states beside the mix-ai mockup's shots: the picker at
    // a slot, a loaded slot's menu, a missing and a not-allowed slot with
    // their menus (taken back after).
    await insertsStates(page, dir, locale, notes);

    // m6a-ui-automation's states the mockup does not draw, the app's alone:
    // W lit, the Automation section open, a track's lanes open and the Draw
    // tool dragging a point (taken back after).
    await automationStates(page, dir, locale, notes, mockupParts.parts);

    // m6c-ui-master-channel's states the mockup does not draw, the app's
    // alone: the master's M lit, its e lit, and the Channel zone on the
    // master (taken back after).
    await masterChannelStates(page, dir, locale, notes, mockupParts.parts);

    // m5c-ui-clips-automation's states beside the arrange review's shots
    // (event-display-a and automation-a), and the fade curve menu alone.
    await clipsAutomationStates(page, dir, locale, notes);

    // m5b-ui-recording's states the mockup does not draw, the app's alone,
    // after every measurement (they commit a take and restart the engine):
    // the record options panel (a right-click on Record), Record pressed with
    // the red clip growing on Vox Lead, the lit monitor, Record disabled with
    // nothing armed, and the pending takes dialog after the engine is killed
    // while recording (the restarted engine lists the take).
    await recordingStates(page, dir, locale, notes, mockupParts.parts);

    // m5c-ui-start-projects' states beside the arrange mockup's shots: the
    // project menu, then Close Project and the start view (last, as it
    // leaves the session).
    // Between the two, m5c-ui-feedback-window's states beside the mix-ai and
    // arrange reviews' shots: the messages, the disconnect banner, About and
    // the close question while recording, whose Stop and close leaves the
    // session; then, on the start view, the missing project's question.
    await startProjectStates(page, dir, locale, notes, () => feedbackStates(page, dir, locale, notes));

    const entry: LocaleReport = { locale, comparison, regions, extra, notes };
    report.locales.push(entry);
    writeReport();
    console.log(`fidelity [${locale}]: report at ${path.join(OUT, 'report.md')}`);

    const failed = failures({ ...report, locales: [entry] });
    expect(failed, `the mockup fidelity gate failed; see ${path.join(OUT, 'report.md')}`).toEqual([]);
  });
}

// Fit check (m5-ui-i18n; UI redesign spec 6.3): in en, zh-Hant, zh-Hans and
// the pseudo-locale that pads every English string by 40 %, at 1440x900 and
// 1024x700, on a session seeded like the tour's (its seven tracks and mixer
// settings) with an agent's plan selected, a second plan listened to (B: its
// banner shown) and a plan-arrival toast in the locale, no labelled control is wider
// inside than it is shown (scrollWidth <= clientWidth), and no button, header
// cell or term breaks its label over lines (Chinese wraps between any two
// characters, so a narrow column stacks a two-character header vertically). The pseudo-locale is
// reachable only through the test hooks (window.__siannLocale under
// SIANN_SHELL_TEST=1). Waits are Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Locale } from '../../src/renderer/i18n/locale';
import { planArrivedMessage } from '../../src/renderer/i18n/messages';
import { translator } from '../../src/renderer/i18n/t';
import { MAC } from '../unit/support/devices';
import { routeDevices } from './support/device-route';
import { contrastOf } from './support/contrast';
import { engineClient } from './support/engine-client';
import { FAKE_INPUT } from './support/launch';
import { PAD_SWELL_MEDIA, planSteps, prepareBundle } from './support/fidelity-session';
import { Agent, agentFor, launchApp, openSection, seedBundle, seedUnusedMedia, selectPlan } from './support/seed';

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 700 },
];
const LOCALES = ['en', 'zh-Hant', 'zh-Hans', 'pseudo'] as const;
// The Plans tab's controls (plans-a, m5c-ui-plans): the tabs, the card's A and
// B, the steps head's link, the action buttons, the badges, the group heads,
// a history row's Undo, Technical details and the connect block's Copy.
const PLANS = '.p-head .tab, .card .ab button, .steps-h a, .acts .btn, .plans .badge, .plans .grp, .plans .hrow .btn, .plans .tech-toggle, .plans .empty .btn';
// The MixConsole (m5-ui-port-mixer-strip): the knob, the pan value, M, S, the
// readout (level and peak value) and the MixConsole tab, in the mockup's boxes.
const MIXER = '[role=slider], [data-testid^=pan-value-], .readout, [data-testid^=fader-value-]';
// The project zone toolbar (m5-ui-port-toolbar): the tools, the snap, grid
// type and auto-scroll fields and the info line's fields.
const TOOLBAR = '.arr-toolbar .b, .arr-toolbar .field, .infoline .f';
// The Media tab (m5b-ui-media): the tab, Import, the search field, the
// column heads and each row's Remove.
const MEDIA = '[data-part=tab-media], [data-testid=media-import], [data-testid=media-search], .media-list th, [data-testid^=media-remove-]';
// The ghosts (m5b-ui-ghosts): the toolbar's proposal pill and its Ghosts
// toggle, the steps' target buttons, the proposed track's header labels and
// the proposed strip's NEW · STEP label.
const GHOSTS = '.overlaypill, .overlaypill .tog, .step .go, .th.ghost .r1 > span, .th.ghost .r2 > span, .strip.ghost .btns > span';
// The track list head (m5-ui-port-track-list): the .add button is a button; its count is text that must fit too.
const LABELLED = `button, select, summary, label, th, dt, [role=tab], [role=button], [role=menuitemradio], [data-testid^=position-], [data-testid=transport-tempo], [data-testid=display-locators], [data-testid=display-signature], [data-testid=track-count], [data-testid=record-line], ${PLANS}, ${MIXER}, ${TOOLBAR}, ${GHOSTS}, ${MEDIA}`;
// A menu's items and its heads (m5c-ui-toolbar-ruler: the Go to list and a marker's menu).
const MENU_TEXT = (id: string) => `[data-testid=${id}] .mi, [data-testid=${id}] .mh`;
const ONE_LINE = `button, summary, th, dt, [role=tab], [role=menuitemradio], [data-testid^=position-], [data-testid=transport-tempo], [data-testid=display-locators-value], [data-testid=display-signature-value], [data-testid=track-count], [data-testid=record-line], ${PLANS}, ${MIXER}, ${TOOLBAR}, ${GHOSTS}, ${MEDIA}`;

// The tour's tracks (ux-tour.spec.ts), without the audio.
const TRACKS = [
  { id: 'trk_kick', name: 'Kick' },
  { id: 'trk_snare', name: 'Snare', gain: -2500 },
  { id: 'trk_bass', name: 'Bass', gain: -4000 },
  { id: 'trk_keys', name: 'Keys', gain: -8000, pan: -3500 },
  { id: 'trk_voxlead', name: 'Vox Lead', gain: 1500, solo: true },
  { id: 'trk_voxbg', name: 'Vox BG', gain: -9000, pan: 4000 },
  { id: 'trk_fx', name: 'FX', gain: -12000, mute: true },
];

// The tour's mix plan: an added track, gain, pan, unmute and rename.
const MIX_PASS = [
  { op: 'track.add', trackId: 'trk_pad', name: 'Pad', channels: 2 },
  { op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -6000 },
  { op: 'track.set_pan', trackId: 'trk_keys', pan: -2000 },
  { op: 'track.set_mute', trackId: 'trk_fx', mute: false },
  { op: 'track.rename', trackId: 'trk_fx', name: 'FX Riser' },
];

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function resize(size: { width: number; height: number }): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, { width, height }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(width, height);
  }, size);
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
}

type ShownZone = 'left' | 'lower' | 'channel' | 'right';

// Resizes, waits for the shell to lay the size out (its data-viewport), then
// shows each of `zones` a small window starts collapsed (the left and the
// Channel zone under 1100 px, the lower zone under 760 px high, the right
// zone a drawer under 1280 px; the right one through Plans) and waits until
// each is laid out visible. Visibility is read only after the layout settled.
async function layOut(size: { width: number; height: number }, zones: readonly ShownZone[] = []): Promise<void> {
  await resize(size);
  await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
  for (const zone of zones) {
    const element = page.getByTestId(`zone-${zone}`);
    if ((await element.getAttribute('data-visible')) !== 'true') await page.getByTestId(zone === 'right' ? 'plans-button' : `zone-button-${zone}`).click();
    await expect(element).toHaveAttribute('data-visible', 'true');
  }
  // A zone slides to its width (--panel-motion): nothing is measured on the way.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
}

// Labelled controls whose content is wider than their box. The status bar's
// device segment (m5c-ui-status-first-run) is measured at both sizes: in a
// bar that lacks room its device name shortens with an ellipsis inside it
// (span.lead, or the bold title of a state that does not run), so the segment
// itself never holds more than its box (UI redesign 11.1, the status bar's
// decisions of 2026-12-22 and 2026-12-23).
async function overflowing(within: string = LABELLED): Promise<string[]> {
  return page.evaluate((selector) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0) continue;
      if (el.scrollWidth > el.clientWidth) {
        const id = el.dataset.testid ? `[data-testid=${el.dataset.testid}]` : '';
        out.push(`${el.tagName.toLowerCase()}${id} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth} > ${el.clientWidth}`);
      }
    }
    return out;
  }, within);
}

// The branch chip (m5b-ui-audition), naming the auditioned plan: one line,
// inside .tb-left and clear of the separator after it, shortened with an
// ellipsis, its whole name in its title. At 1360 px and less it is not shown,
// nor in a bar that takes that step early because its parts do not fit
// (data-tight; the pseudo-locale at 1440 px). What gives way first is the
// session's name (UI redesign 2.4; 11.1, the top bar's order of 2026-12-22):
// the chip's name is shortened only beside a session name at its smallest
// width, and the right group is never run under.
async function chipFits(): Promise<string[]> {
  return page.evaluate(() => {
    const chip = document.querySelector<HTMLElement>('[data-part=branch-chip]');
    if (!chip) return ['no branch chip'];
    const tight = document.querySelector<HTMLElement>('[data-testid=top-bar]')!.hasAttribute('data-tight');
    if (window.innerWidth <= 1360) return getComputedStyle(chip).display === 'none' ? [] : ['the chip is shown at 1360 px or less'];
    const out: string[] = [];
    // The right group holds its parts whatever the left one shows.
    const right = document.querySelector<HTMLElement>('.topbar > .tb-right')!;
    for (const part of right.children) {
      const b = part.getBoundingClientRect();
      if (b.width > 0 && b.left < right.getBoundingClientRect().left - 0.5) out.push(`${(part as HTMLElement).dataset.part ?? part.className} runs out of the right group by ${(right.getBoundingClientRect().left - b.left).toFixed(1)} px`);
    }
    if (tight) {
      if (getComputedStyle(chip).display !== 'none') out.push('the chip is shown in a bar that collapsed its options');
      return out;
    }
    const box = chip.getBoundingClientRect();
    const sep = chip.parentElement!.querySelector<HTMLElement>('.sep')!.getBoundingClientRect();
    const left = chip.parentElement!.getBoundingClientRect();
    if (box.right > sep.left + 0.5 || box.right > left.right + 0.5) out.push(`the chip runs past its group: ${box.right} > ${sep.left}`);
    const name = chip.querySelector<HTMLElement>('span')!;
    if (name.getClientRects().length !== 1) out.push('the chip wraps');
    if (!chip.title || !chip.title.includes((name.textContent ?? '').slice(0, 4))) out.push(`the chip's title does not hold its name: ${chip.title}`);
    // A long name shortens; it never pushes the bar's right group out of the window.
    const plans = document.querySelector<HTMLElement>('[data-testid=plans-button]')!.getBoundingClientRect();
    if (plans.right > window.innerWidth + 0.5) out.push(`the Plans button is pushed out: ${plans.right} > ${window.innerWidth}`);
    // The session's name gives way first: a chip whose name is shortened (its
    // text wider than its box; an ellipsis shows at any fraction of a pixel
    // short) stands beside a session name at its smallest width
    // (--session-name-min-w, 24 px, or the name's own when that is less).
    const widths = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return { text: range.getBoundingClientRect().width, shown: el.getBoundingClientRect().width };
    };
    const session = widths(document.querySelector<HTMLElement>('[data-testid=session-name] > span')!);
    const proposal = widths(name);
    if (proposal.text > proposal.shown + 0.01 && session.shown > Math.min(session.text, 24) + 0.5) out.push(`the chip's name is shortened (${proposal.shown} of ${proposal.text}) before the session's (${session.shown} of ${session.text})`);
    if (session.text > session.shown + 0.01 && session.shown < Math.min(session.text, 24) - 0.5) out.push(`the session's name is under its smallest width: ${session.shown}`);
    return out;
  });
}

// m5c-ui-toolbar-ruler (UI redesign 11.1, "What snapping does" and "The zoom
// control"; acceptance 1): the toolbar stays inside the project zone, the
// proposal pill shown. When it lacks room the hint shortens to nothing first,
// then auto-scroll loses its word; the tools, the snap buttons, the grid field
// and the pill with its Ghosts toggle stay whole. The info line and the event
// display keep the zone's width, and the zoom control stands whole inside the
// event display; the hint line's keys (no clip selected) stay in view.
async function projectZoneFits(): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const zone = document.querySelector<HTMLElement>('[data-testid=zone-project]');
    if (!zone || zone.getClientRects().length === 0) return out;
    const zoneBox = zone.getBoundingClientRect();
    const inside = (name: string, el: Element | null, box: DOMRect) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width < 0.5) out.push(`${name} is not shown`);
      else if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${name} runs out: ${r.left.toFixed(1)} to ${r.right.toFixed(1)}, its box ${box.left.toFixed(1)} to ${box.right.toFixed(1)}`);
    };
    const toolbar = zone.querySelector<HTMLElement>('[data-part=toolbar]');
    const display = zone.querySelector<HTMLElement>('[data-part=event-display]');
    const line = zone.querySelector<HTMLElement>('[data-part=info-line]');
    inside('the toolbar', toolbar, zoneBox);
    inside('the info line', line, zoneBox);
    inside('the event display', display, zoneBox);
    if (!toolbar || !display) return [...out, 'no toolbar or event display'];
    const bar = toolbar.getBoundingClientRect();
    for (const selector of ['[data-part=tools]', '[data-part=snap]', '[data-testid=snap-type]', '[data-part=grid-type]', '[data-part=auto-scroll] svg', '[data-part=proposal-pill]', '[data-part=proposal-pill] .tog']) {
      inside(selector, toolbar.querySelector(selector), bar);
    }
    for (const selector of ['[data-part=tools]', '[data-part=snap]', '[data-testid=snap-type]', '[data-part=grid-type]', '[data-part=proposal-pill]']) {
      const el = toolbar.querySelector<HTMLElement>(selector);
      if (el && el.scrollWidth > el.clientWidth) out.push(`${selector} is shortened: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    const hint = toolbar.querySelector<HTMLElement>('[data-testid=snap-hint]');
    const word = toolbar.querySelector<HTMLElement>('[data-part=auto-scroll] > span');
    if (hint && word && word.scrollWidth > word.clientWidth && hint.getBoundingClientRect().width >= 1) out.push(`auto-scroll's word is shortened while the hint shows ${hint.getBoundingClientRect().width.toFixed(1)} px`);
    const zoomer = display.querySelector<HTMLElement>('.zoomer');
    const displayBox = display.getBoundingClientRect();
    inside('the zoom control', zoomer, displayBox);
    for (const control of zoomer?.querySelectorAll<HTMLElement>('button, input') ?? []) inside(`the zoom control's ${control.dataset.command ?? 'slider'}`, control, displayBox);
    if (line) for (const keys of line.querySelectorAll('.keys')) inside("the hint line's keys", keys, line.getBoundingClientRect());
    return out;
  });
}

// The marker head's fit (m5c-ui-toolbar-ruler; UI redesign 11.1, "Sizes and
// fit of the marker head"): the flag and the three buttons inside the head,
// each button's icon shown and its accessible name whole; the word "Markers"
// gives way before any button's word shortens. `whole`: which words must show
// whole, the buttons' or all of them.
async function markerHeadFits(whole: 'all' | 'buttons' | 'none'): Promise<string[]> {
  return page.evaluate((mode) => {
    const all = mode === 'all';
    const buttons = mode !== 'none';
    const out: string[] = [];
    const head = document.querySelector<HTMLElement>('[data-part=marker-head]');
    if (!head) return ['no marker head'];
    const box = head.getBoundingClientRect();
    const inside = (name: string, el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 0.5) out.push(`${name} is not shown`);
      else if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${name} leaves the head: ${r.left.toFixed(1)} to ${r.right.toFixed(1)} in ${box.left.toFixed(1)} to ${box.right.toFixed(1)}`);
    };
    inside('the flag', head.querySelector(':scope > svg')!);
    const shortened = (el: HTMLElement) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().width < 0.5;
    const word = head.querySelector<HTMLElement>('.mk-word')!;
    // The word is all or nothing in every locale and mode (the review of
    // 2026-12-28: en showed a sliver of the "M" of "Markers"): its text is
    // whole inside its box, or no part of it is drawn there, and then the
    // flag still names the row.
    const letters = document.createRange();
    letters.selectNodeContents(word);
    const drawn = letters.getBoundingClientRect();
    const frame = word.getBoundingClientRect();
    const whole = drawn.left >= frame.left - 0.5 && drawn.right <= frame.right + 0.5 && drawn.top >= frame.top - 0.5 && drawn.bottom <= frame.bottom + 0.5;
    const gone = frame.width < 0.5 || drawn.top >= frame.bottom - 0.5;
    if (!whole && !gone) out.push(`"${word.textContent}" is cut: its text ${drawn.left.toFixed(1)} to ${drawn.right.toFixed(1)} in a box ${frame.left.toFixed(1)} to ${frame.right.toFixed(1)}`);
    const flag = head.querySelector(':scope > svg')!;
    if (flag.getAttribute('role') !== 'img' || (flag.getAttribute('aria-label') ?? '') !== (word.textContent ?? '') || !(word.textContent ?? '').trim()) out.push(`the flag's accessible name is "${flag.getAttribute('aria-label')}", not "${word.textContent}"`);
    let buttonShort = false;
    for (const button of head.querySelectorAll<HTMLElement>('.mb')) {
      const name = button.dataset.testid ?? 'a button';
      inside(name, button);
      inside(`${name}'s icon`, button.querySelector('svg')!);
      if (!(button.getAttribute('aria-label') ?? '').trim()) out.push(`${name} has no accessible name`);
      const text = button.querySelector<HTMLElement>(':scope > span')!;
      if (shortened(text)) buttonShort = true;
      if (buttons && shortened(text)) out.push(`${name}'s word is shortened: "${text.textContent}" ${text.scrollWidth} > ${text.clientWidth}`);
    }
    if (all && shortened(word)) out.push(`"${word.textContent}" is shortened: ${word.scrollWidth} > ${word.clientWidth}`);
    if (buttonShort && word.getBoundingClientRect().width >= 1) out.push(`a button's word is shortened while "${word.textContent}" shows ${word.getBoundingClientRect().width.toFixed(1)} px`);
    return out;
  }, whole);
}

// Labels drawn on more than one line: the line boxes of each text node.
async function wrapped(within: string = ONE_LINE): Promise<string[]> {
  return page.evaluate((selector) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0) continue;
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
        if (tops.size > 1) out.push(`${el.tagName.toLowerCase()} "${node.textContent.trim()}" on ${tops.size} lines`);
      }
    }
    return out;
  }, within);
}

test('no labelled control overflows or wraps its label in any locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-'));
  // One clip, selected below, so the info line holds its fields.
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_fit', trackId: 'trk_kick', at: 0.25 }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('about-track-count')).toHaveText(String(TRACKS.length));
  // The clip selected first (an auditioned plan holds the event display), so the info line holds its fields.
  const clip = await page.evaluate(async () => {
    const hooks = (window as unknown as { __siannTimeline?: { clips(): Array<{ clipId: string; x: number; y: number; width: number; height: number }> } }).__siannTimeline;
    if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
    for (let i = 0; i < 200; i += 1) {
      const found = hooks.clips().find((c) => c.clipId === 'clp_fit');
      if (found) return found;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  });
  expect(clip).not.toBeNull();
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(canvas.x + clip!.x + clip!.width / 2, canvas.y + clip!.y + clip!.height / 2);
  await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_fit');
  await expect(page.getByTestId('info-line').locator('.f').first()).toBeVisible();
  // Tools 4 and 5 (m5b-ui-edit-more) and 2, 6, 7 and 9 (m6a-ui-tools) are .arr-toolbar .b too.
  for (const id of ['tool-select', 'tool-range', 'tool-split', 'tool-glue', 'tool-erase', 'tool-zoom', 'tool-mute', 'tool-play', 'snap-toggle', 'grid-type']) await expect(page.getByTestId(id)).toBeVisible();
  const agent = await agentFor(app);
  if ((await page.getByTestId('zone-right').getAttribute('data-visible')) !== 'true') await page.getByTestId('plans-button').click();
  // A plan listened to (B, a preview): its card reads Listening and the banner shows.
  const auditioned = await agent.tool('submit_plan', { steps: MIX_PASS.slice(1, 3) });
  await selectPlan(page, auditioned.hash as string);
  await page.getByTestId('plan-listen-b').click();
  await expect(page.getByTestId('audition-banner')).toBeVisible();
  // The plan under review, selected: its card (steps with the one select
  // link, A and B, the actions), the reason row opened by Reject..., and the
  // other waiting plan's row.
  const plan = await agent.tool('submit_plan', { steps: MIX_PASS });
  await selectPlan(page, plan.hash as string);
  await expect(page.getByTestId('plan-approve-apply')).toBeVisible();
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId('plan-note')).toBeFocused();
  for (const id of ['tab-right-plans', 'steps-none', 'plan-reject', 'plan-reject-cancel', 'plan-technical', `plan-${(auditioned.hash as string).slice(7, 15)}`]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  // m5b-ui-ghosts: the plan under review is reviewable, so its pill ends the toolbar and its ghosts are drawn.
  await expect(page.locator('[data-part="proposal-pill"]')).toBeVisible();
  await expect(page.locator('[data-part="proposal-pill"] .tog')).toBeVisible();
  await expect(page.locator('.step .go').first()).toBeVisible();
  // The track list (m5-ui-arrange) is in the check: its + button, M and S of
  // every header and the info line's fields (m5-ui-port-toolbar: .f, for
  // the selected clip) are labelled controls; the head's .add label and its
  // count (m5-ui-port-track-list) are text in the head.
  await expect(page.getByTestId('track-add')).toBeVisible();
  await expect(page.getByTestId('track-add')).toHaveText(/\S/);
  await expect(page.getByTestId('track-count')).toBeVisible();
  await expect(page.getByTestId('track-count')).toHaveText(`${TRACKS.length} tracks · 1 clip`);
  await expect(page.getByTestId('track-mute-trk_kick')).toBeVisible();
  // The transport bar (m5-ui-transport): its buttons, the position display,
  // the tempo, undo and redo in the top bar.
  // m5-ui-loop-click: the cycle and metronome buttons and the locator display
  // (the session has locators: set by a second connection).
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'session.set_locators', left: '768000', right: '1152000' }] });
  // m5c-ui-transport: every record option on, so the toggles are lit with
  // their bar counts and the line under the top bar shows; at 1024x700 the
  // collapsed button stands in for the toggles and is measured instead.
  await engine.call('transport.set_punch', { in: true, out: true });
  await engine.call('transport.set_preroll', { enabled: true, bars: 2 });
  await engine.call('transport.set_count_in', { enabled: true, bars: 2 });
  engine.close();
  await expect(page.getByTestId('record-toggle-punch-out')).toHaveAttribute('aria-pressed', 'true');
  for (const id of [
    'transport-to-start',
    'transport-play',
    'transport-stop',
    'position-primary',
    // The locator values, each a button (m5c-ui-transport); no time cell.
    'locator-left',
    'locator-right',
    'record-toggle-count-in',
    'record-toggle-preroll',
    'record-toggle-punch-in',
    'record-toggle-punch-out',
    'record-line',
    'transport-tempo',
    'auto-scroll',
    'undo',
    'redo',
    'transport-cycle',
    'transport-metronome',
    'display-locators',
    // The Sig cell (m5b-ui-signature): hidden under 1100 px, which fits.
    'display-signature',
    'display-signature-value',
    // The info line's fade fields (m5b-ui-fades), .f like the other fields,
    // so the locale loop below checks them in en, zh-Hant, zh-Hans and the pseudo-locale.
    'info-fade-in',
    'info-fade-out',
    // The MixConsole strip (m5-ui-port-mixer-strip) and its tab.
    'pan-trk_keys',
    'pan-value-trk_keys',
    'mute-trk_keys',
    'solo-trk_keys',
    'fader-value-trk_keys',
    'peak-value-trk_keys',
    'peak-value-master',
    'tab-lower-mixconsole',
  ]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }

  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    // A toast in this locale (a toast keeps the locale it was raised in).
    // And the new kinds (m5c-ui-feedback-window): a removal's done message
    // with Undo and an error with its detail, in this locale's words.
    const tr = translator(locale as Locale);
    await page.evaluate(({ message, removed, undo, error, detail }) => {
      type Options = { kind?: string; detail?: string; action?: { label(locale: string): string; run(): void } };
      const toasts = (window as unknown as { __siannToasts?: { push(m: string, reword?: undefined, options?: Options): number } }).__siannToasts;
      if (!toasts) throw new Error('window.__siannToasts is missing (SIANN_SHELL_TEST=1)');
      toasts.push(message, undefined, { kind: 'assistant' });
      toasts.push(removed, undefined, { kind: 'done', action: { label: () => undo, run: () => undefined } });
      toasts.push(error, undefined, { kind: 'error', detail });
    }, {
      message: planArrivedMessage(locale as Locale, { steps: MIX_PASS.length }),
      removed: tr('removed.tracks', { count: 2 }),
      undo: tr('toast.undo'),
      error: tr('toast.engineBackMoved'),
      detail: tr('toast.detailsInAbout'),
    });
    await expect(page.getByTestId('toast').last()).toBeVisible();
    // The time format menu, open, in this locale.
    await page.getByTestId('position-display').click({ button: 'right' });
    await expect(page.getByTestId('time-format-menu')).toBeVisible();
    for (const size of SIZES) {
      await resize(size);
      // The zones' grid is laid out for the new size (its data-viewport) and done animating to it.
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
      // m5c-ui-transport: the toggles at 1440 px, the collapsed button at 1024 px, the line at both.
      // The pseudo-locale's bar does not hold the toggles at 1440 px: it takes
      // the 1360 px step by what fits (data-tight), so the collapsed button.
      await expect(page.getByTestId(size.width > 1360 && locale !== 'pseudo' ? 'record-toggle-count-in' : 'record-options-button')).toBeVisible();
      await expect(page.getByTestId('record-line')).toBeVisible();
      for (const entry of await overflowing()) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped()) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await chipFits()) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await projectZoneFits()) failures.push(`${locale} ${size.width}x${size.height} (project zone): ${entry}`);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('time-format-menu')).toBeHidden();
  }
  // The Media tab (m5b-ui-media), open in each locale at both sizes (Ctrl+P,
  // which also opens the small window's drawer): the tab, Import, the search
  // field, the column heads and Remove. The reason row's text field has the
  // focus, where no key command fires: out of it first.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const locale of LOCALES) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await resize(size);
      // The shell lays out the new size a commit after the window has it (its
      // data-viewport); probe the right zone only then, or the probe reads the
      // last size's layout (at 1024 px the tab still shown, about to go with
      // the drawer) and skips the key. Ctrl+P opens the tab, never closes it,
      // so a press while the zone is still opening is harmless.
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      const shown = (await page.getByTestId('zone-right').getAttribute('data-visible')) === 'true' && (await page.getByTestId('media-tab').isVisible());
      if (!shown) await page.keyboard.press('ControlOrMeta+KeyP');
      await expect(page.getByTestId('media-tab')).toBeVisible();
      await expect(page.getByTestId('media-row-med_seed')).toBeVisible();
      for (const entry of await overflowing(MEDIA)) failures.push(`${locale} ${size.width}x${size.height} (Media tab): ${entry}`);
      for (const entry of await wrapped(MEDIA)) failures.push(`${locale} ${size.width}x${size.height} (Media tab): ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-project, m5c-ui-start-projects: the start view (its form with the
// clash line, its recent list with a missing row, the row's menu), Studio
// Setup (its lists, figures and buttons) and the project menu in the four
// locales at both sizes. The start view's words the generic selectors miss
// (the headings, the hints, the "Will create" line, the times, the count)
// are measured too; the names and folders of projects are the user's and
// shorten with their whole text in the tooltip, so they are not.
const START_TEXT = '.start-view h2, .start-view .hint, .start-view .err, .start-view time, .start-view .where, [data-testid=start-count], [data-testid=project-menu] .mh, [data-testid=top-bar-hint]';
const START_LINE = '.start-view h2, .start-view .hint, .start-view time, [data-testid=start-count], [data-testid=top-bar-hint]';

test('the start view, the project menu and Studio Setup fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-project-'));
  const userData = path.join(scratch, 'user-data');
  const projects = path.join(scratch, 'projects');
  fs.mkdirSync(projects);
  const launchProjects = () => launchApp({ sessionDir: null, userData, languages: ['en-US'], env: { SIANN_PROJECTS_DIR: projects } });
  // A launch with no bundle: the start view with an empty list; the form makes
  // a bundle with a long name, which the next launch lists beside a gone one.
  app = await launchProjects();
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('start-where')).toHaveText(/\.siann$/);
  await page.getByTestId('start-name').fill('A project with a long name');
  await page.getByTestId('start-name').press('Enter');
  await expect(page.getByTestId('start-view')).toHaveCount(0);
  await app.close();
  const bundle = path.join(projects, 'A project with a long name.siann');
  fs.writeFileSync(path.join(userData, 'recent-projects.json'), JSON.stringify({ schema: 'siann.recent.v2', recent: [{ path: path.join(projects, 'Gone.siann'), openedAt: new Date().toISOString() }, { path: bundle, openedAt: new Date(Date.now() - 86_400_000).toISOString() }], folder: projects }));
  // The last bundle is gone: the start view.
  app = await launchProjects();
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('start-view')).toBeVisible();
  await expect(page.getByTestId('start-recent-1')).toHaveClass(/missing/);
  await expect(page.getByTestId('start-recent-2')).toBeVisible();
  // The clash line in the form: the bundle's own name.
  await page.getByTestId('start-name').fill('A project with a long name');
  await expect(page.getByTestId('start-clash')).toBeVisible();

  const failures: string[] = [];
  // Small text that carries meaning has at least 4.5:1 (11.2; start view,
  // "Styles"): the folder line and a missing project's name, on the list and
  // on a hovered row's --bg-3, the hints, the chord in Open Other Project…
  // (the Plans tab's unscoped ".btn kbd" would fade it) and the filter's
  // placeholder, the field's only visible label.
  const contrastFails = async () => {
    for (const selector of ['.start-view .rec-list small', '.start-view .rec-list li.missing b', '.start-view .hint', '.start-view kbd']) {
      const all = await page.locator(selector).all();
      if (selector.endsWith('kbd') && all.length === 0) failures.push('no chord in the start view to measure');
      for (const one of all) {
        const ratio = await contrastOf(one);
        if (ratio < 4.5) failures.push(`${selector}: contrast ${ratio.toFixed(2)} under 4.5`);
      }
    }
    const placeholder = await page.getByTestId('start-filter').evaluate((input) => {
      const lum = (colour: string) => {
        const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
          const c = Number(v) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const [text, ground] = [lum(getComputedStyle(input, '::placeholder').color), lum(getComputedStyle(input).backgroundColor)];
      return (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05);
    });
    if (placeholder < 4.5) failures.push(`the filter's placeholder: contrast ${placeholder.toFixed(2)} under 4.5`);
  };
  await contrastFails();
  await page.getByTestId('start-recent-1').hover();
  await contrastFails();
  await page.getByTestId('start-recent-2').hover();
  await contrastFails();
  const check = async (what: string, locale: string) => {
    for (const size of SIZES) {
      // Measured once the shell has laid the size out (its data-viewport), not
      // while the window has it and the layout is still the last size's.
      await layOut(size);
      for (const entry of await overflowing()) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped()) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await overflowing(START_TEXT)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped(START_LINE)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
    }
  };
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    await check('start view', locale);
    // The live row's menu (Open, Show in folder, Remove from list).
    await page.getByTestId('start-recent-2').hover();
    await page.getByTestId('start-more-2').click();
    await expect(page.getByTestId('start-row-menu')).toBeVisible();
    await check('start view row menu', locale);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('start-row-menu')).toHaveCount(0);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
    // The lists stand once engine.devices has answered, the figures once
    // engine.status has: measured with both in.
    await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
    await expect(page.getByTestId('setup-output')).toHaveValue('fake');
    await expect(page.getByTestId('setup-rate')).toBeVisible();
    await check('Studio Setup', locale);
    await page.getByTestId('setup-close').click();
    await expect(page.getByTestId('studio-setup')).toBeHidden();
  }
  // The project open: its menu, with a change since the save (the longest first line).
  await page.getByTestId('start-recent-2').click();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'A project with a long name');
  await page.evaluate(() => window.__siannLocale!.setLocale('en'));
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    await page.getByTestId('session-name').click();
    await expect(page.getByTestId('project-menu')).toBeVisible();
    await check('project menu', locale);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-menu')).toHaveCount(0);
  }
  expect(failures).toEqual([]);
});

// m5c-ui-device-choice: Studio Setup on a Windows computer (the driver radios
// with each kind's line, the state texts, the refusal and the start-up notice,
// the question while recording) in the four locales at both sizes. The
// devices are support/device-route.ts's.
test('Studio Setup\'s driver kinds, states, banners and question fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-devices-'));
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox', input: { port: 0, channels: 1 } }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], audio: { output: 'ASIO/Scarlett 4i4 USB', input: 'ASIO/Scarlett 4i4 USB' } });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('toast-action')).toBeVisible();
  const ONE = '.studio-setup button, .studio-setup .setup-dev label, .studio-setup .state, .studio-setup .banner b, .studio-setup summary, .studio-setup .ff .lab, .studio-setup .ff small, .studio-setup .big, .setup-confirm button, [data-testid=toast-action]';
  const ALL = `${ONE}, .studio-setup, .studio-setup select, .studio-setup .hint, .studio-setup .banner p, .setup-confirm, .setup-confirm p`;
  const failures: string[] = [];
  const check = async (what: string, locale: string) => {
    for (const size of SIZES) {
      await layOut(size);
      for (const entry of await overflowing(ALL)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped(ONE)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      const inside = await page.getByTestId('studio-setup').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${what} ${locale} ${size.width}x${size.height}: the dialog leaves the window`);
    }
  };
  const setup = async () => {
    // The menu holds it once the window (reloaded by the device route) has the engine's capabilities.
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const locale = async (next: string) => {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);
  // The start-up notice: the toast's button (it goes by itself, so it is measured first), then the banner.
  await page.getByTestId('toast-action').click();
  await expect(page.getByTestId('setup-banner')).toBeVisible();
  for (const next of LOCALES) {
    await locale(next);
    await check('missing device', next);
  }
  await page.getByTestId('setup-close').click();
  // A recording of the real engine (the fallback opened the fake input) for the question.
  await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('track-record-trk_vox').click();
  await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  await setup();
  await page.getByTestId('setup-input').selectOption('');
  await expect(page.locator('.setup-confirm')).toBeVisible();
  for (const next of LOCALES) {
    await locale(next);
    await check('recording question', next);
  }
  await page.locator('.setup-confirm').getByTestId('setup-confirm-1').click();
  await page.getByTestId('setup-close').click();
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'false');

  const asio = 'ASIO/Focusrite USB ASIO';
  const route = await routeDevices(page, { id: asio, inputId: asio });
  await setup();
  for (const next of LOCALES) {
    await locale(next);
    route.refused.clear();
    for (const kind of ['asio', 'shared', 'exclusive', 'lowLatency']) {
      await page.getByTestId(`setup-kind-${kind}`).click();
      await expect(page.getByTestId(`setup-kind-${kind}`)).toHaveAttribute('aria-checked', 'true');
      await phase('running');
      await check(`kind ${kind}`, next);
    }
    const release = route.hold();
    await page.getByTestId('setup-kind-shared').click();
    await phase('opening');
    await check('opening', next);
    release();
    await phase('running');
    route.refused.add(asio);
    await page.getByTestId('setup-kind-asio').click();
    await expect(page.getByTestId('setup-banner')).toBeVisible();
    await page.getByTestId('setup-banner').locator('summary').click();
    await check('refused', next);
    // A size, then a rate, the running device refuses: the banner names the value and says it runs as before.
    route.refused.clear();
    await page.getByTestId('setup-kind-asio').click();
    await phase('running');
    await expect(page.getByTestId('setup-banner')).toHaveCount(0);
    route.refuseValue = (selection) => selection.bufferFrames === 1024 || selection.sampleRate === 96000;
    await page.getByTestId('setup-buffer').getByRole('radio').last().click();
    await expect(page.getByTestId('setup-banner')).toContainText(translator(next as Locale)('setup.reason.value'));
    await page.getByTestId('setup-banner').locator('summary').click();
    await check('refused size', next);
    await page.getByTestId('setup-rate').locator('select').selectOption('96000');
    await expect(page.getByTestId('setup-banner')).toContainText(translator(next as Locale)('setup.refused.rate', { device: 'Focusrite USB ASIO', khz: '96' }));
    await check('refused rate', next);
    route.refuseValue = null;
    // Back on Windows audio, where the refusal above left it.
    await page.getByTestId('setup-kind-shared').click();
    await phase('running');
  }
  // Nothing runs: "Could not open" and the line asking for a device.
  for (const id of ['Windows Audio/Speakers (Realtek)', 'Windows Audio/Monitor (HDMI)']) route.refused.add(id);
  await page.getByTestId('setup-output').selectOption('Windows Audio/Monitor (HDMI)');
  await phase('failed');
  for (const next of LOCALES) {
    await locale(next);
    await check('failed', next);
  }
  expect(failures).toEqual([]);
});

// m5c-ui-status-first-run: the status bar's device segment (running with its
// tag, lost), Studio Setup's lost, no-device and microphone states, and the
// start view's audio row with its ASIO line, in the four locales at both
// sizes. The devices are support/device-route.ts's; no device is the
// test-only --test-device-list with an empty list; macOS's refusal is the
// window's notice, raised through the test hook.
test('the device segment, Studio Setup\'s lost, none and microphone states and the start view\'s audio row fit in every locale at either window size', async () => {
  test.setTimeout(300_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-status-'));
  const ONE = '.devseg, .devseg .tag, .studio-setup button, .studio-setup .state, .studio-setup .banner b, .studio-setup .empty b, .studio-setup .empty li, .audio-row button, .audio-row .what div, [data-testid=toast-action]';
  const ALL = `${ONE}, .statusbar, .studio-setup, .studio-setup .banner p, .audio-row, .audio-row .tipline`;
  const failures: string[] = [];
  const check = async (what: string, locale: string, dialog = true) => {
    for (const size of SIZES) {
      await layOut(size);
      for (const entry of await overflowing(ALL)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped(ONE)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      if (!dialog) continue;
      const inside = await page.getByTestId('studio-setup').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${what} ${locale} ${size.width}x${size.height}: the dialog leaves the window`);
    }
  };
  const locale = async (next: string) => {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);

  // The start view on a Windows computer that lists an ASIO driver, without a kept choice.
  const userData = path.join(scratch, 'user-data');
  app = await launchApp({ sessionDir: null, userData, languages: ['en-US'], audio: null });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const speakers = { id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' };
  const route = await routeDevices(page, speakers);
  // No dropouts, whatever the engine counted on this computer: the bar with
  // them is the next test's.
  route.xruns = '0';
  await expect(page.getByTestId('start-asio')).toBeVisible();
  for (const next of LOCALES) {
    await locale(next);
    await check('start view audio row', next, false);
  }
  // Running without an input: the No input tag.
  await page.getByTestId('start-audio-setup').click();
  await page.getByTestId('setup-input').selectOption('');
  await phase('running');
  await page.getByTestId('setup-close').click();
  await expect(page.locator('.devseg .tag.warn')).toBeVisible();
  // At 1024x700 the kind is left out and the name is what shortens: the tag,
  // the figures and the xruns stay whole and inside the bar, and the about
  // line keeps its licence and source (UI redesign 11.1). The pseudo-locale's
  // 40 % is more than the bar holds there once the about line's start and the
  // name are gone: the segment is then cut from its start, so the figures are
  // measured in the three real locales and the tag in all four.
  const whole = async (what: string, next: string) => {
    await layOut(SIZES[1]!);
    await expect(page.locator('.devseg .tag.warn')).toBeVisible();
    const problems = await page.evaluate((figures) => {
      const out: string[] = [];
      const segment = document.querySelector<HTMLElement>('[data-part=status-device]')!;
      const box = segment.getBoundingClientRect();
      const bar = segment.closest<HTMLElement>('.statusbar')!.getBoundingClientRect();
      const parts = [...segment.querySelectorAll<HTMLElement>(figures ? '.tag, b, [data-testid=latency]' : '.tag'), ...document.querySelectorAll<HTMLElement>('[data-part=status-xruns], [data-testid=source-link], [data-testid=about]')];
      if (!segment.querySelector('.tag')) out.push('no tag');
      for (const el of parts) {
        const r = el.getBoundingClientRect();
        const within = el.closest('[data-part=status-device]') ? box : bar;
        const label = `"${(el.textContent ?? '').trim()}"`;
        if (r.width === 0) out.push(`${label} has no width`);
        else if (r.left < within.left - 0.5 || r.right > within.right + 0.5 || r.right > window.innerWidth) out.push(`${label} ${Math.round(r.left)}..${Math.round(r.right)} leaves ${Math.round(within.left)}..${Math.round(within.right)}`);
        if (el.classList.contains('tag') && el.scrollWidth > el.clientWidth) out.push(`${label} is cut`);
      }
      // The next part of the bar starts after the segment.
      const after = segment.nextElementSibling?.getBoundingClientRect();
      if (after && after.width > 0 && after.left < box.right - 0.5) out.push('the segment runs under the part after it');
      // The whole line is in the tooltip.
      const lead = segment.querySelector<HTMLElement>('.lead');
      if (!lead) out.push('no .lead');
      else if (!segment.title.startsWith(lead.textContent ?? '')) out.push(`the title ${JSON.stringify(segment.title)} lacks the name`);
      // The kind is left out, so the room goes to the device's name.
      const kind = segment.querySelector<HTMLElement>('.kind');
      if (!kind) out.push('no .kind');
      else if (kind.getClientRects().length !== 0) out.push('the kind is shown');
      if (figures && lead && lead.getBoundingClientRect().width < 1) out.push('the name has no width');
      return out;
    }, next !== 'pseudo');
    for (const entry of problems) failures.push(`${what} ${next} 1024x700: ${entry}`);
  };
  for (const next of LOCALES) {
    await locale(next);
    await check('device segment, no input', next, false);
    await whole('device segment, no input', next);
    // The tag is the segment's message: Chinese text is at least 11 px (UI redesign 11.2).
    if (next.startsWith('zh')) {
      const size = await page.locator('.devseg .tag.warn').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      if (size < 11) failures.push(`device segment, no input ${next}: the tag is ${size} px`);
    }
  }
  // Lost: the segment, the toast and Studio Setup's banner.
  route.lost = true;
  await expect(page.getByTestId('device')).toHaveAttribute('data-state', 'lost');
  await setup();
  await phase('lost');
  for (const next of LOCALES) {
    await locale(next);
    await check('lost', next);
  }
  route.lost = false;
  await phase('running');
  // macOS refused the microphone (the notice the window raises there).
  await page.evaluate(() => window.__siannSetup!.notice({ reason: 'microphone', role: 'input', device: 'MacBook Pro Microphone', used: 'MacBook Pro Speakers' }));
  await expect(page.getByTestId('setup-mic-settings')).toBeVisible();
  for (const next of LOCALES) {
    await locale(next);
    await check('microphone', next);
  }
  await app.close();

  // No device: an empty list.
  const list = path.join(scratch, 'devices.json');
  fs.writeFileSync(list, '[]');
  const sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Alpha' }]);
  app = await launchApp({ sessionDir, userData, languages: ['en-US'], extraEngineArgs: ['--test-device-list', list] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('device')).toHaveAttribute('data-state', 'none');
  await setup();
  await phase('none');
  for (const next of LOCALES) {
    await locale(next);
    await check('none', next);
  }
  expect(failures).toEqual([]);
});

// The status bar with dropouts and the No input tag (UI redesign 11.1, the
// status bar's decisions of 2026-12-22 and 2026-12-23): the xruns' hint makes
// the bar's longest line, and the bar gives way by what fits at any width, so
// nothing leaves it at 1440x900 either (the pseudo-locale did, by 133 px, on
// a CI runner whose engine counted real xruns). The count is the route's, not
// the engine's, so the check is the same on any computer.
test('the status bar with dropouts and the No input tag holds its parts and keeps its tags whole in every locale at either window size', async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-dropouts-'));
  app = await launchApp({ sessionDir: null, userData: path.join(scratch, 'user-data'), languages: ['en-US'], audio: null });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const route = await routeDevices(page, { id: 'Windows Audio/Speakers (Realtek)', inputId: 'Windows Audio/Microphone (Realtek)' });
  route.xruns = '7';
  await page.getByTestId('start-audio-setup').click();
  await page.getByTestId('setup-input').selectOption('');
  await expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', 'running');
  await page.getByTestId('setup-close').click();
  await expect(page.locator('.devseg .tag.warn')).toBeVisible();
  await expect(page.getByTestId('xruns')).toHaveText('7');
  await expect(page.locator('.xruns-warn')).toBeVisible();
  const failures: string[] = [];
  for (const next of LOCALES) {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
    for (const size of SIZES) {
      await layOut(size);
      await expect(page.locator('.xruns-warn')).toBeVisible();
      // With room (the three catalogs at 1440 px) nothing is shortened.
      const roomy = next !== 'pseudo' && size.width === 1440;
      const problems = await page.evaluate((roomy) => {
        const out: string[] = [];
        const bar = document.querySelector<HTMLElement>('footer.statusbar')!;
        const box = bar.getBoundingClientRect();
        const text = (el: Element) => `"${(el.textContent ?? '').trim().slice(0, 40)}"`;
        if (document.documentElement.scrollWidth > window.innerWidth) out.push(`the window scrolls sideways: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
        if (bar.scrollWidth > bar.clientWidth) out.push(`the bar holds ${bar.scrollWidth} in ${bar.clientWidth}`);
        // Each part is inside the bar, and after the part before it.
        let edge = box.left;
        for (const part of bar.children) {
          const r = part.getBoundingClientRect();
          if (r.width === 0 || part.tagName === 'DIALOG') continue;
          if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${text(part)} ${Math.round(r.left)}..${Math.round(r.right)} leaves the bar ${Math.round(box.left)}..${Math.round(box.right)}`);
          if (r.left < edge - 0.5) out.push(`${text(part)} starts at ${Math.round(r.left)}, under the part before it, which ends at ${Math.round(edge)}`);
          edge = r.right;
        }
        // The tag, the xruns' count and the about line's licence and source are whole.
        const segment = bar.querySelector<HTMLElement>('[data-part=status-device]')!;
        const within = segment.getBoundingClientRect();
        const tags = [...segment.querySelectorAll<HTMLElement>('.tag')];
        if (tags.length !== 1) out.push(`${tags.length} tags`);
        for (const tag of tags) {
          const r = tag.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(tag);
          if (r.width === 0) out.push(`the tag ${text(tag)} has no width`);
          else if (r.left < within.left - 0.5 || r.right > within.right + 0.5) out.push(`the tag ${text(tag)} ${Math.round(r.left)}..${Math.round(r.right)} leaves the segment ${Math.round(within.left)}..${Math.round(within.right)}`);
          if (tag.scrollWidth > tag.clientWidth || range.getBoundingClientRect().width > r.width + 0.5 || range.getClientRects().length !== 1) out.push(`the tag ${text(tag)} is cut`);
        }
        for (const el of bar.querySelectorAll<HTMLElement>('[data-testid=xruns], [data-testid=source-link], [data-testid=about]')) {
          const r = el.getBoundingClientRect();
          const parent = el.parentElement!.getBoundingClientRect();
          if (r.width === 0) out.push(`${text(el)} has no width`);
          else if (r.left < Math.max(box.left, parent.left) - 0.5 || r.right > Math.min(box.right, parent.right) + 0.5) out.push(`${text(el)} ${Math.round(r.left)}..${Math.round(r.right)} is not whole in the bar`);
        }
        if (!bar.querySelector('.xruns-warn')) out.push('no dropouts');
        if (roomy) {
          // Whole: no text is wider than its box, and the kind is shown.
          for (const el of bar.querySelectorAll<HTMLElement>('[data-part=status-saved], [data-part=status-device], [data-part=status-device] .lead, [data-part=status-xruns]')) {
            const range = document.createRange();
            range.selectNodeContents(el);
            if (el.scrollWidth > el.clientWidth || range.getBoundingClientRect().width > el.getBoundingClientRect().width + 0.5) out.push(`${text(el)} is shortened with room in the bar`);
          }
          if (segment.querySelector<HTMLElement>('.kind')?.getClientRects().length === 0) out.push('the kind is left out with room in the bar');
        }
        return out;
      }, roomy);
      for (const entry of problems) failures.push(`dropouts, no input ${next} ${size.width}x${size.height}: ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-plan-metadata: the agent row and a titled card with its intent, in
// en, zh-TW and zh-CN, at 1440 px and with the right zone at its minimum
// width. The row is one line (.agent is nowrap), so a long name ellipsises
// inside its span instead of pushing the state off the row.
test('the agent row and a titled card fit in every locale at 1440 px and at the right zone\'s minimum width', async () => {
  test.setTimeout(120_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-agent-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await resize({ width: 1440, height: 900 });
  if ((await page.getByTestId('zone-right').getAttribute('data-visible')) !== 'true') await page.getByTestId('plans-button').click();
  // An agent with a long name.
  const ready = await app.evaluate(() => (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } } }).__siannShell.current());
  const named = new Agent(ready.port, ready.mcpToken);
  await named.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mix-assistant for the whole chorus and the bridge', version: '1' } });
  const plan = await named.tool('submit_plan', {
    steps: MIX_PASS,
    title: 'Lift the chorus',
    intent: 'Add a pad under the chorus, bring the backing vocals forward and land the riser on the downbeat of bar 9.',
  });
  await selectPlan(page, plan.hash as string);
  const row = page.locator('[data-part="agent-row"]');
  await expect(row.locator('b')).toHaveText('mix-assistant for the whole chorus and the bridge');
  await expect(row).toHaveCSS('white-space', 'nowrap');
  await expect(page.locator('[data-part="plan-title"]')).toBeVisible();
  await expect(page.locator('[data-part="plan-intent"]')).toBeVisible();
  const separator = page.getByTestId('separator-right');
  const failures: string[] = [];
  for (const locale of ['en', 'zh-Hant', 'zh-Hans']) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const edge of ['Enter', 'Home']) {
      await separator.focus();
      await page.keyboard.press(edge);
      if (edge === 'Home') await expect(separator).toHaveAttribute('aria-valuenow', await separator.getAttribute('aria-valuemin') ?? '');
      const report = await page.evaluate(() => {
        const out: string[] = [];
        const zone = document.querySelector<HTMLElement>('[data-region="right-zone"]')!;
        const right = zone.getBoundingClientRect().right;
        const agentRow = document.querySelector<HTMLElement>('[data-part="agent-row"]')!;
        if (agentRow.scrollWidth > agentRow.clientWidth) out.push(`agent row ${agentRow.scrollWidth} > ${agentRow.clientWidth}`);
        for (const el of agentRow.querySelectorAll<HTMLElement>(':scope > span')) {
          if (el.getBoundingClientRect().right > right + 0.5) out.push(`agent row span "${el.textContent}" past the zone`);
        }
        const live = agentRow.querySelector<HTMLElement>('.live')!;
        const rects = new Set([...live.getClientRects()].map((r) => Math.round(r.top)));
        if (rects.size > 1) out.push('the state wraps');
        for (const sel of ['[data-part="plan-title"]', '[data-part="plan-intent"]', '[data-part="plan-head"]']) {
          const el = document.querySelector<HTMLElement>(sel)!;
          if (el.scrollWidth > el.clientWidth) out.push(`${sel} ${el.scrollWidth} > ${el.clientWidth}`);
        }
        return out;
      });
      for (const entry of report) failures.push(`${locale} ${edge === 'Home' ? 'minimum' : '1440'}: ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-plans (UI redesign 11.1, "AI plans"; acceptance 5): the states of
// plans-a fit in en, zh-Hant, zh-Hans and the pseudo-locale at 1440x900 and
// 1024x700: no agent (the connect block with the address and Copy), waiting
// with a partial selection (the rest line), listening (the ticks locked, A
// and B, the note), Reject... open (Why not?, Cancel, Send rejection), a plan
// that needs an update (the notice, Ask <agent> to redo it) and History
// (Applied 4 / 6 with Undo this plan, Rejected with the reason). Chinese text
// in the tab is at least 11 px, and its small text that carries meaning has
// at least 4.5:1 (11.2). The card's buttons keep plans-a's side padding
// (mix-ai/mockup.html .btn: 0 12px, --space-3) in every state, so a label
// never runs from border to border, and in the needs-update card what
// follows the notice (the button row, as plans-a C draws it, or the line on
// the unticked steps before it) stands 12 px below it.
test('the AI plans states fit in every locale at either window size, Chinese text at 11 px or more, contrast 4.5:1 (m5c-ui-plans)', async () => {
  test.setTimeout(300_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-plans-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const failures: string[] = [];
  const setLocale = async (next: string) => {
    await page.evaluate((l) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(l);
    }, next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  const ZH_TEXT = '[data-region="right-zone"] :is(.grp, .badge, .meta, h3, .steps-h, .nm, .val, .note, .rest, .notice, .reason, .acts .btn, .hrow .tt, .hrow .sub, .empty, .empty li, .warn, .tech-toggle)';
  const SMALL = ['[data-region="right-zone"] .meta > span:last-child', '[data-region="right-zone"] .steps-h > span', '[data-region="right-zone"] .note', '[data-region="right-zone"] .rest', '[data-region="right-zone"] .hrow .sub', '[data-region="right-zone"] .empty .warn', '[data-region="right-zone"] .notice li'];
  // The card's buttons without plans-a's side padding, and what follows the
  // notice without its 12 px.
  const unpadded = () =>
    page.evaluate(() => {
      const out: string[] = [];
      const probe = document.createElement('div');
      probe.style.width = 'var(--space-3)';
      document.body.append(probe);
      const space3 = probe.getBoundingClientRect().width;
      probe.remove();
      for (const btn of document.querySelectorAll<HTMLElement>('[data-region="right-zone"] .card .acts .btn')) {
        if (btn.getClientRects().length === 0) continue;
        const style = getComputedStyle(btn);
        for (const side of ['paddingLeft', 'paddingRight'] as const) {
          if (Math.abs(parseFloat(style[side]) - space3) > 0.5) out.push(`.acts .btn "${(btn.textContent ?? '').trim()}" ${side} ${style[side]}, not ${space3}px`);
        }
      }
      for (const next of document.querySelectorAll<HTMLElement>('[data-region="right-zone"] .card .notice + *')) {
        const top = getComputedStyle(next).paddingTop;
        if (Math.abs(parseFloat(top) - space3) > 0.5) out.push(`.notice + .${next.className} padding-top ${top}, not ${space3}px`);
      }
      return out;
    });
  const measure = async (state: string) => {
    for (const next of LOCALES) {
      await setLocale(next);
      for (const size of SIZES) {
        await layOut(size, ['right']);
        const at = `${state} ${next} ${size.width}x${size.height}`;
        for (const entry of await overflowing(PLANS)) failures.push(`${at}: ${entry}`);
        for (const entry of await wrapped(PLANS)) failures.push(`${at}: ${entry}`);
        for (const entry of await unpadded()) failures.push(`${at}: ${entry}`);
        // The steps head is one row: neither "Changes · listening to 3" nor
        // the words at its right take a second line in en, zh-Hant or zh-Hans
        // (the pseudo-locale's stretched words are not a locale's layout).
        if (next !== 'pseudo') for (const entry of await wrapped('.plans .steps-h > span')) failures.push(`${at}: the steps head: ${entry}`);
        // The box at the tab's foot shows its whole placeholder (with no agent: plans-a's column D sentence).
        const cut = await page.locator('[data-part="composer"] textarea').evaluateAll((els) => els.filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1).map((el) => (el as HTMLTextAreaElement).placeholder));
        for (const entry of cut) failures.push(`${at}: the composer's placeholder "${entry}" is cut`);
        if (next.startsWith('zh')) {
          const sizes = await page.locator(ZH_TEXT).evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => `${(el.textContent ?? '').trim().slice(0, 20)}: ${parseFloat(getComputedStyle(el).fontSize)}`));
          for (const entry of sizes) if (parseFloat(entry.slice(entry.lastIndexOf(':') + 1)) < 11) failures.push(`${at}: "${entry}" px under 11 px`);
        }
        for (const selector of SMALL) {
          const found = page.locator(selector).first();
          if ((await found.count()) === 0 || !(await found.isVisible())) continue;
          const ratio = await contrastOf(found);
          if (ratio < 4.5) failures.push(`${at}: ${selector}: contrast ${ratio.toFixed(2)} under 4.5`);
        }
      }
    }
    await setLocale('en');
  };
  await layOut(SIZES[0]!, ['right']);
  // No agent: the connect block.
  await expect(page.getByTestId('agent-connect')).toBeVisible();
  await measure('no agent');
  const ready = await app.evaluate(() => (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } } }).__siannShell.current());
  const agent = new Agent(ready.port, ready.mcpToken);
  await agent.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mix-assistant', version: '1' } });
  // History: an applied partial plan (Applied 3 / 5, Undo) and a rejected one with its reason.
  const applied = (await agent.tool('submit_plan', { steps: MIX_PASS, title: 'Tame the low end' })).hash as string;
  await layOut(SIZES[0]!, ['right']);
  await selectPlan(page, applied);
  for (const index of [2, 4]) await page.getByTestId(`step-${index}`).getByRole('checkbox').uncheck();
  await page.getByTestId('plan-approve-apply').click();
  await expect(page.locator('.hrow .btn.small')).toHaveCount(1);
  const rejected = (await agent.tool('submit_plan', { steps: MIX_PASS.slice(1, 2), title: 'Double the lead vocal' })).hash as string;
  await selectPlan(page, rejected);
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-note').fill('Too wide for the verse, keep it mono.');
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId('plan-group-history')).toBeVisible();
  // Waiting, a partial selection: the rest line; then Reject... open.
  const waiting = (await agent.tool('submit_plan', { steps: MIX_PASS.slice(1), title: 'Lift the chorus', intent: 'Bring the backing vocals forward and land the riser on the downbeat of bar 9.' })).hash as string;
  await selectPlan(page, waiting);
  await page.getByTestId('step-1').getByRole('checkbox').uncheck();
  await expect(page.getByTestId('plan-rest')).toBeVisible();
  await measure('waiting, partial');
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId('plan-note')).toBeFocused();
  await measure('reject open');
  await page.getByTestId('plan-reject-cancel').click();
  // Listening: B, the ticks locked, the note.
  await page.getByTestId('plan-listen-b').click();
  await expect(page.getByTestId('plan-ticks-locked')).toBeVisible();
  // en, by name: "Changes · listening to N" and "Ticks locked" share one line at either size.
  for (const size of SIZES) {
    await layOut(size, ['right']);
    const head = await page.getByTestId('plan-steps-head').evaluate((el) => [...el.children].map((child) => ({ text: (child.textContent ?? '').trim(), lines: new Set([...child.getClientRects()].map((r) => Math.round(r.top))).size, top: Math.round(child.getBoundingClientRect().top), height: Math.round(child.getBoundingClientRect().height) })));
    expect(head.map((part) => part.text), `en ${size.width}`).toEqual([translator('en')('plans.changesListening', { count: 3 }), translator('en')('plans.ticksLockedShort')]);
    expect(head.map((part) => part.lines), `en ${size.width}: one line each`).toEqual([1, 1]);
    expect(head[0]!.height, `en ${size.width}: the same height`).toBe(head[1]!.height);
  }
  await layOut(SIZES[0]!, ['right']);
  await measure('listening');
  await page.getByTestId('plan-stop-listening').click();
  await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');
  // Needs update: another client changes what the plan changes.
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_voxbg', gainMilliDb: -7000 }] });
  engine.close();
  await expect(page.getByTestId('plan-stale-reasons')).toBeVisible();
  await expect(page.getByTestId('plan-redo')).toBeVisible();
  await expect(page.locator('.card .notice + :is(.acts, .rest)')).toBeVisible();
  await measure('needs update');
  expect(failures).toEqual([]);
});

// m5c-ui-plans (UI redesign 11.1; plans-a, steps 2 and 6): on the fidelity
// session's pending plan (support/fidelity-session.ts, "Lift the chorus"), a
// step that places or moves a clip reads its whole change ("Place
// pad_swell.wav on Pad", "Move Riser on FX") beside plans-a's short value
// ("bar 9.1", "6.1 → 7.1"), and so does every other step: the value never
// squeezes the change's name to a letter or two, in en, zh-Hant and zh-Hans
// at 1440x900 and 1024x700.
test('every step of the fidelity session\'s plan, a placed and a moved clip included, shows its whole name beside a short value in every locale (m5c-ui-plans)', async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-clip-steps-'));
  const sessionDir = prepareBundle(scratch);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await layOut(SIZES[0]!, ['right']);
  const agent = await agentFor(app);
  const plan = (await agent.tool('submit_plan', { steps: planSteps() })).hash as string;
  await selectPlan(page, plan);
  await expect(page.getByTestId('step-text-1')).toContainText(PAD_SWELL_MEDIA);
  await expect(page.getByTestId('step-text-5')).toContainText('Riser');
  const failures: string[] = [];
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    await page.evaluate((l) => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale(l), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size, ['right']);
      const cut = await page.locator('[data-testid^="step-text-"] .t').evaluateAll((els) =>
        els.filter((el) => el.getClientRects().length > 0 && el.scrollWidth > el.clientWidth).map((el) => `"${(el.textContent ?? '').trim()}" ${el.scrollWidth} > ${el.clientWidth}`),
      );
      for (const entry of cut) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-inserts-master, m5c-ui-inserts: the rack switch, the strip's slot
// (its dot and the empty slot's +), the Inspector's Inserts section, the
// plugin picker at the slot (its head, search field, group heads, a row's
// format or first-use line, the key hints), the first-use question, the
// failed panel's buttons and code, a loaded slot's menu, and a missing and a
// not-allowed slot with their words and menus fit in en, zh-TW, zh-CN and the
// pseudo-locale at 1440x900 and 1024x700, the lower and the left zone shown
// (a small window starts with them collapsed). A slot's plugin name
// ellipsises inside its box by design (the word beside it stays whole), so
// the check is on the controls and the words. A word is measured against the
// slot that clips it too, not only its own box: in each shipped locale it
// ends inside the slot and leaves the name at least one em (D9; the
// pseudo-locale's padded word is no locale's layout). Chinese text of the
// module is at least 11 px (11.2, D12).
const PLUGIN = process.env.SIANN_TEST_PLUGIN_CLAP;
const RACKS = '[data-part=mixer-racks] button, .slot.empty, .insert-slot > .v, .islot button, .islot-state, [data-part=inspector-inserts] .sec-h, [data-part=inspector-inserts] .hint';
const PICKER = '.picker > .ph, .picker > input, .picker .list > .mh, .picker .fmt, .picker .need, .picker > .pf > span';
const QUESTION = '.dlg.ask h3, .dlg.ask .ft button';
const FAILED = '.picker .pk-btns button, .picker .pk-state > small';
// The module's text that the shared rules or shell.css set under 11 px in English.
const SMALL = '.insert-slot > .v, .islot-state, .picker .need, .picker > .pf > span, .picker .pk-state small, .insert-menu .mi small';
// A menu's head names the plugin, which ellipsises by design as on the slot.
// The allowed line (.done) is a sentence, as .about: it may wrap in the
// pseudo-locale, whose padded sentence is no locale's layout, and stays one
// line in the shipped locales.
const MENUS = '.insert-menu .mi';
const DONE = '.insert-menu .done';

test('the rack switch, the slots, the Inspector\'s Inserts section and the picker fit in every locale at either window size', async () => {
  test.skip(!PLUGIN, 'set SIANN_TEST_PLUGIN_CLAP');
  test.setTimeout(360_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-inserts-'));
  const broken = path.join(scratch, 'broken-plugins');
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, 'broken.clap'), 'not a plugin library\n');
  // A slot whose plugin is not on this computer, and one of the test plugin not allowed yet (it loads at open, before the approval below).
  const sessionDir = seedBundle(scratch, TRACKS, [], {
    commands: [
      { op: 'plugin.insert', trackId: 'trk_voxlead', index: 0, slotId: 'slt_fit_gone', descriptor: { format: 'clap', uid: 'org.example.lsp-compressor', name: 'LSP Compressor', path: path.join(scratch, 'gone', 'LSP Compressor.clap') }, stateBlob: null },
      { op: 'plugin.insert', trackId: 'trk_voxbg', index: 0, slotId: 'slt_fit_wait', descriptor: { format: 'clap', uid: 'org.siann.test-plugin', name: 'SIANN Test Plugin', path: PLUGIN! }, stateBlob: null },
    ],
  });
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], env: { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--plugin-dir', path.dirname(PLUGIN!), '--plugin-dir', broken]) } });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('slot-slt_fit_wait')).toHaveAttribute('data-words', 'notAllowed');
  const engine = await engineClient(page);
  const registry = (await engine.call('plugin.registry')) as { plugins: Array<{ format: string; path: string }> };
  const install = registry.plugins.find((p) => path.basename(p.path) === path.basename(PLUGIN!))!;
  await engine.call('plugin.approve', { format: install.format, path: install.path, approved: true });
  await engine.call('plugin.instantiate', { trackId: 'trk_keys', index: 0, descriptor: { format: install.format, path: install.path } });
  engine.close();
  const failures: string[] = [];
  const measure = (selector: string) => page.evaluate((selector) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0) continue;
      if (el.scrollWidth > el.clientWidth) out.push(`${el.className} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth} > ${el.clientWidth}`);
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`${el.className} "${node.textContent.trim()}" wraps`);
      }
    }
    return out;
  }, selector);
  // Each slot's word against the slot that clips it, and the room it leaves the name.
  const words = () => page.evaluate(() => {
    const out: Array<{ id: string; word: string; over: number; name: number; em: number }> = [];
    for (const slot of document.querySelectorAll<HTMLElement>('.slot.insert-slot')) {
      const v = slot.querySelector<HTMLElement>(':scope > .v');
      const n = slot.querySelector<HTMLElement>(':scope > .n');
      if (!v || !n || slot.getClientRects().length === 0) continue;
      const inner = slot.getBoundingClientRect().left + slot.clientLeft + slot.clientWidth;
      out.push({ id: slot.dataset.testid ?? '', word: v.textContent ?? '', over: v.getBoundingClientRect().right - inner, name: n.getBoundingClientRect().width, em: parseFloat(getComputedStyle(n).fontSize) });
    }
    return out;
  });
  const under11 = (selector: string) => page.evaluate((selector) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0 || !(el.textContent ?? '').trim()) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 11) out.push(`${el.className || el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" is ${size} px, under 11 px`);
    }
    return out;
  }, selector);
  const picker = page.getByTestId('plugin-picker');
  const keysSlot = page.getByTestId('mixer-strip-trk_keys').locator('.slot:not(.empty)');
  // At 1440x900 and at 1024x700 (m5b-ui-keymap, acceptance 7).
  for (const size of SIZES) {
    await layOut(size, ['lower', 'left']);
    await expect(keysSlot).toBeVisible();
    await page.getByTestId('track-header-trk_keys').click();
    await expect(page.locator('[data-part="inspector-inserts"] .islot:not(.empty)')).toBeVisible();
    for (const locale of LOCALES) {
      const at = `${locale} ${size.width}x${size.height}`;
      await page.evaluate((next) => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale(next), locale);
      await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
      for (const entry of await measure(RACKS)) failures.push(`${at}: ${entry}`);
      const zh = locale === 'zh-Hant' || locale === 'zh-Hans';
      const shown = await words();
      if (shown.length < 2) failures.push(`${at}: the missing and not-allowed slots show no word`);
      for (const w of shown) {
        if (locale !== 'pseudo' && w.over > 0.5) failures.push(`${at}: ${w.id}'s word "${w.word}" is cut by its slot by ${w.over.toFixed(1)} px`);
        if (locale !== 'pseudo' && w.name < w.em) failures.push(`${at}: ${w.id}'s name has ${w.name.toFixed(1)} px beside "${w.word}", under one em (${w.em} px)`);
      }
      if (zh) for (const entry of await under11(SMALL)) failures.push(`${at}: ${entry}`);
      // The picker, the question, the failed panel.
      await page.getByTestId('mixer-strip-trk_bass').locator('.slot.empty').first().click();
      await expect(picker).toBeVisible();
      await expect(page.getByTestId('picker-install').first()).toBeVisible();
      for (const entry of await measure(PICKER)) failures.push(`${at}: ${entry}`);
      if (zh) for (const entry of await under11(SMALL)) failures.push(`${at}: ${entry}`);
      await picker.getByTestId('picker-search').fill('broken');
      await picker.getByTestId('picker-search').press('Enter');
      await expect(picker.getByTestId('allow-dialog')).toBeVisible();
      for (const entry of await measure(QUESTION)) failures.push(`${at}: ${entry}`);
      await picker.getByTestId('allow-ok').click();
      await expect(picker.getByTestId('picker-state')).toHaveAttribute('data-phase', 'failed');
      for (const entry of await measure(FAILED)) failures.push(`${at}: ${entry}`);
      if (zh) for (const entry of await under11(SMALL)) failures.push(`${at}: ${entry}`);
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      // A loaded slot's menu, then the menus of a missing and a not-allowed slot.
      await keysSlot.click({ button: 'right' });
      await expect(page.getByTestId('insert-menu')).toBeVisible();
      for (const entry of await measure(MENUS)) failures.push(`${at}: ${entry}`);
      if (zh) for (const entry of await under11(SMALL)) failures.push(`${at}: ${entry}`);
      await page.keyboard.press('Escape');
      for (const id of ['slt_fit_gone', 'slt_fit_wait']) {
        await page.getByTestId(`slot-open-${id}`).click();
        await expect(page.getByTestId('insert-state-menu')).toBeVisible();
        for (const entry of await measure(MENUS)) failures.push(`${at}: ${entry}`);
        if (locale !== 'pseudo') for (const entry of await measure(DONE)) failures.push(`${at}: ${entry}`);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('insert-state-menu')).toHaveCount(0);
      }
    }
  }
  expect(failures).toEqual([]);
});


// m5b-ui-sends-buses (UI redesign 3.4, 6.3): the three rack switches, a send
// slot's controls and the empty slot's +, the output selector's slot, the
// Inspector's Routing and Sends sections and the Add Bus and Remove Bus menu
// labels fit in en, zh-TW, zh-CN and the pseudo-locale at 1440x900 and
// 1024x700, the lower and the left zone shown (a small window starts with
// them collapsed). m5c-ui-sends (11.1, 11.2): the strip's send slot is the
// on dot, the name and the value (.v, with the pre mark), the name keeping a
// measured minimum width beside the value in the 80 px slot; the three menus
// (the empty slot's, a send's, a bus's output menu with its loop reason) and
// the MixConsole's Add Bus button fit too. The bus name in a slot ellipsises
// inside its box by design, so the check is on the controls and the value.
const SENDS = '[data-part=mixer-racks] button, [data-part=mixer-racks] .seglab, .send-slot .v, .slot.empty, .islot button, .islot .v, [data-part=inspector-routing] .irow > span:first-child, [data-part=inspector-sends] .sec-h, [data-part=inspector-routing] .sec-h';
const ROUTING = '.ins[data-rack=routing] .slot, [data-part=inspector-routing] .pick';
const MENU = (root: string) => `.${root} .mh, .${root} .mi, .${root} .mi small, .${root} .mi kbd`;

test('the rack switches, the send slots, the output selector, the Routing and Sends sections, the send and output menus and Add Bus fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-sends-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await engine.call('command.execute', {
    commands: [
      { op: 'bus.add', busId: 'bus_fit', name: 'Verb' },
      { op: 'send.add', sendId: 'snd_fit', trackId: 'trk_keys', busId: 'bus_fit', levelMilliDb: 0, pre: false },
      { op: 'bus.add', busId: 'bus_fit_pre', name: 'Delay' },
      { op: 'send.add', sendId: 'snd_fit_pre', trackId: 'trk_bass', busId: 'bus_fit_pre', levelMilliDb: -12000, pre: true },
      // Delay outputs to Verb: Verb's output menu shows Delay disabled with the loop reason.
      { op: 'bus.set_output', busId: 'bus_fit_pre', output: { busId: 'bus_fit' } },
    ],
  });
  engine.close();
  const failures: string[] = [];
  // Each locale at 1440x900, then each at 1024x700 (m5b-ui-keymap, acceptance 7).
  for (const [size, locale] of SIZES.flatMap((s) => LOCALES.map((l) => [s, l] as const))) {
    if (locale === LOCALES[0]) {
      await layOut(size, ['lower', 'left']);
      await expect(page.getByTestId('mixer-strip-bus-bus_fit')).toBeVisible();
      await page.getByTestId('track-header-trk_keys').click();
      await expect(page.locator('[data-part="inspector-routing"]')).toBeVisible();
      // Routing is shut by default (m5c-ui-channel-inspector): opened once, it stays open for the run.
      if ((await page.getByTestId('inspector-routing-toggle').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('inspector-routing-toggle').click();
      await expect(page.getByTestId('inspector-out-row')).toBeVisible();
    }
    const at = `${locale} ${size.width}x${size.height}`;
    await page.evaluate((next) => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale(next), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    const measure = (selector: string) => page.evaluate((selector) => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        if (el.getClientRects().length === 0) continue;
        // A strip's send value gives way to the bus's name in whole pieces (the pre mark, then the
        // level), each on a line the value's box does not show: measured piece by piece below.
        if (el.matches('.slot.send-slot > .v')) continue;
        if (el.scrollWidth > el.clientWidth) out.push(`${el.className} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth} > ${el.clientWidth}`);
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`${el.className} "${node.textContent.trim()}" wraps`);
        }
      }
      return out;
    }, selector);
    // A menu's hints and reasons carry meaning: Chinese text is at least 11 px (UI redesign 11.2).
    const zhSmall = async (what: string, root: string) => {
      if (locale !== 'zh-Hant' && locale !== 'zh-Hans') return;
      const sizes = await page.locator(`.${root} .mi small`).evaluateAll((els) => els.map((el) => `${(el.textContent ?? '').trim()}: ${parseFloat(getComputedStyle(el).fontSize)}`));
      if (sizes.length === 0) failures.push(`${at}: ${what} has no hint to measure`);
      for (const entry of sizes) if (parseFloat(entry.slice(entry.lastIndexOf(':') + 1)) < 11) failures.push(`${at}: ${what} hint "${entry}" px under 11 px`);
    };
    // The Sends rack: the strip's slots show the dot, the name and the value at rest.
    // Inserts and Sends lit (two racks at most, m5c-ui-mixconsole; the loop ends with Routing and Inserts).
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-sends').click();
    await expect(page.locator('[data-part="mixer-racks"] button[aria-pressed="true"]')).toHaveCount(2);
    await page.mouse.move(1, 1);
    // The rack label and the switches stay inside the tab row (m5c-ui-mixconsole): nothing overflows it.
    const tabRow = await page.locator('[data-part="lower-tabs"]').evaluate((row) => {
      const box = row.getBoundingClientRect();
      const group = row.querySelector('[data-part="mixer-racks"]')!.getBoundingClientRect();
      return { over: row.scrollWidth - row.clientWidth, inside: group.left >= box.left - 0.5 && group.right <= box.right + 0.5 };
    });
    if (tabRow.over > 0 || !tabRow.inside) failures.push(`${at}: the tab row overflows by ${tabRow.over} px with the rack switches`);
    // The name keeps at least a quarter of the strip's 80 px slot beside the value (a pre-fader one's too)
    // in every shipped locale; the pseudo-locale's pre mark, padded to twice its length, may take the
    // name's room there, but the value stays whole inside the slot.
    const room = (id: string) => page.getByTestId(`send-${id}`).evaluate((slot) => ({
      name: slot.querySelector('.n')!.getBoundingClientRect().width,
      slot: slot.getBoundingClientRect().width,
      value: (slot.querySelector('.v') as HTMLElement).getBoundingClientRect().right,
      right: slot.getBoundingClientRect().right,
    }));
    for (const id of ['snd_fit', 'snd_fit_pre']) {
      const r = await room(id);
      if (locale !== 'pseudo' && r.name < r.slot / 4) failures.push(`${at}: ${id}, the name has ${r.name.toFixed(1)} of ${r.slot.toFixed(1)} px`);
      if (r.value > r.right) failures.push(`${at}: ${id}, the value ends past the slot`);
    }
    await expect(page.getByTestId('send-value-snd_fit_pre').locator('.pre')).toHaveText(new RegExp('.'));
    // The value's pieces: each whole inside the value's box or gone from it, never cut; the level
    // shows in every shipped locale beside this bus's short name, and the name is never shortened for them.
    const pieces = await page.locator('.slot.send-slot').evaluateAll((slots) =>
      slots.map((slot) => {
        const value = slot.querySelector<HTMLElement>('.v')!;
        const name = slot.querySelector<HTMLElement>('.n')!;
        const box = value.getBoundingClientRect();
        const state = (rect: DOMRect) => (rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 && rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5 ? 'whole' : rect.top >= box.bottom - 0.5 ? 'gone' : 'cut');
        const range = document.createRange();
        range.selectNodeContents([...value.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!);
        const pre = value.querySelector<HTMLElement>('.pre');
        return { id: (slot as HTMLElement).dataset.sendId ?? '', level: state(range.getBoundingClientRect()), pre: pre ? state(pre.getBoundingClientRect()) : 'none', nameCut: name.scrollWidth > name.clientWidth };
      }),
    );
    if (pieces.length < 2) failures.push(`${at}: ${pieces.length} send slots to measure`);
    for (const piece of pieces) {
      if (piece.level === 'cut' || piece.pre === 'cut') failures.push(`${at}: ${piece.id}, the value is cut (level ${piece.level}, pre mark ${piece.pre})`);
      if (piece.pre === 'whole' && piece.level !== 'whole') failures.push(`${at}: ${piece.id}, the pre mark shows without the level`);
      if (locale !== 'pseudo' && piece.level !== 'whole') failures.push(`${at}: ${piece.id}, the level is not shown`);
      if (piece.nameCut && piece.level !== 'gone') failures.push(`${at}: ${piece.id}, the name is shortened while the value shows`);
    }
    for (const entry of await measure(SENDS)) failures.push(`${at}: ${entry}`);
    // A send's menu (a right-click on its name).
    await page.getByTestId('send-level-snd_fit').click({ button: 'right' });
    await expect(page.getByTestId('send-options-menu')).toBeVisible();
    for (const entry of await measure(MENU('send-menu'))) failures.push(`${at}: send menu ${entry}`);
    await zhSmall('send menu', 'send-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('send-options-menu')).toHaveCount(0);
    // The empty slot's menu: the buses and add-bus-and-send.
    await page.getByTestId('mixer-strip-trk_kick').locator('.ins[data-rack="sends"] .slot.empty').first().click();
    await expect(page.getByTestId('send-menu')).toBeVisible();
    await expect(page.getByTestId('send-menu-add-bus')).toBeVisible();
    for (const entry of await measure(MENU('send-menu'))) failures.push(`${at}: add menu ${entry}`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('send-menu')).toHaveCount(0);
    // The Add Bus button before the master: its words stay inside it.
    const addBus = await page.getByTestId('mixer-add-bus').evaluate((button) => {
      const box = button.getBoundingClientRect();
      const words = button.querySelector('span')!.getBoundingClientRect();
      return words.left >= box.left - 0.5 && words.right <= box.right + 0.5 && words.top >= box.top - 0.5 && words.bottom <= box.bottom + 0.5;
    });
    if (!addBus) failures.push(`${at}: the Add Bus button's words leave it`);
    // The Routing rack: the output selectors' slots and the Inspector's Out row.
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-routing').click();
    for (const entry of await measure(ROUTING)) failures.push(`${at}: ${entry}`);
    // Verb's output menu: Delay disabled with the loop reason.
    await page.getByTestId('output-bus_fit').click();
    await expect(page.getByTestId('output-menu')).toBeVisible();
    await expect(page.getByTestId('output-menu-bus_fit_pre').locator('small')).toBeVisible();
    for (const entry of await measure(MENU('output-menu'))) failures.push(`${at}: output menu ${entry}`);
    // The loop reason on the disabled destination is the only explanation of why it cannot be chosen.
    await zhSmall('output menu, the loop reason', 'output-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-menu')).toHaveCount(0);
    // The menu labels: the catalog's words, different from the English ones in Chinese.
    const labels = await app.evaluate(({ Menu }) => ['mixer.bus.add', 'mixer.bus.remove'].map((id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.label ?? null));
    expect(labels.every((l) => typeof l === 'string' && l.length > 0), `${at}: ${labels.join(', ')}`).toBe(true);
    if (locale === 'zh-Hant' || locale === 'zh-Hans') expect(labels.some((l) => /\p{Script=Han}/u.test(l ?? '')), locale).toBe(true);
    await page.locator('[data-part="mixer-racks"]').getByTestId('rack-inserts').click();
  }
  expect(failures).toEqual([]);
});
// m5b-ui-edit-more (UI redesign 3.2, 6.3): the snap type menu, open, and the
// repeat dialog (Ctrl+K), open, fit in every locale at both window sizes: no
// item or label overflows its box or wraps.
test('the snap type menu and the repeat dialog fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-edit-'));
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_fit', trackId: 'trk_kick', at: 0.25 }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('tool-glue')).toBeVisible();
  const clip = await page.evaluate(async () => {
    const hooks = (window as unknown as { __siannTimeline?: { clips(): Array<{ clipId: string; x: number; y: number; width: number; height: number }> } }).__siannTimeline;
    if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
    for (let i = 0; i < 200; i += 1) {
      const found = hooks.clips().find((c) => c.clipId === 'clp_fit');
      if (found) return found;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  });
  expect(clip).not.toBeNull();
  const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
  // m5c-ui-toolbar-ruler: a position marker and a cycle marker, for the Go to list and a marker's menu.
  const engine = await engineClient(page);
  await engine.call('command.execute', {
    commands: [
      { op: 'marker.add', markerId: 'mk_fit', position: '6000', name: 'Chorus' },
      { op: 'marker.add', markerId: 'mk_fit_cycle', position: '30000', length: '24000', name: 'Loop' },
    ],
  });
  engine.close();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): unknown[] } }).__siannTimeline.markers().length)).toBe(2);
  const failures: string[] = [];
  const DIALOG = '[data-testid=repeat-dialog] label, [data-testid=repeat-dialog] button, [data-testid=repeat-dialog] p';
  // `open` shows what is measured again at each size, once the size is laid
  // out (a tooltip is placed where its control is when it opens). A selector
  // that matches nothing is a failure: the check would have measured nothing.
  const check = async (what: string, selector?: string, open?: () => Promise<void>) => {
    for (const size of SIZES) {
      await resize(size);
      // Measured once the shell has laid the size out and its zones stopped animating.
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
      if (open) await open();
      for (const entry of await overflowing()) failures.push(`${what} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped()) failures.push(`${what} ${size.width}x${size.height}: ${entry}`);
      if (selector) {
        const report = await page.evaluate((sel) => {
          const found = document.querySelectorAll<HTMLElement>(sel);
          if (found.length === 0) return [`nothing matches ${sel}`];
          const out: string[] = [];
          for (const el of found) {
            if (el.scrollWidth > el.clientWidth) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim()}" ${el.scrollWidth} > ${el.clientWidth}`);
          }
          return out;
        }, selector);
        for (const entry of report) failures.push(`${what} ${size.width}x${size.height}: ${entry}`);
      }
    }
    await resize(SIZES[0]!);
    if (open) await open();
  };
  // m5c-ui-toolbar-ruler (UI redesign 11.1, "Styles"; 11.2): a menu's hints,
  // gestures and reasons carry meaning, so Chinese text in them is at least
  // 11 px, though the shared `.menu .mi kbd` is 10.5 px. Every <small> is
  // measured, and every kbd with Chinese in it ("Ctrl+按一下", "連按兩下").
  const zhHints = async (locale: string, what: string, id: string) => {
    if (locale !== 'zh-Hant' && locale !== 'zh-Hans') return;
    const sizes = await page.locator(`[data-testid=${id}] .mi small, [data-testid=${id}] .mi kbd`).evaluateAll((els) =>
      els.filter((el) => el.tagName === 'SMALL' || /[\u3400-\u9fff]/.test(el.textContent ?? '')).map((el) => ({ text: (el.textContent ?? '').trim(), px: parseFloat(getComputedStyle(el).fontSize) })));
    if (sizes.length === 0) failures.push(`${locale}: the ${what} has no hint to measure`);
    for (const { text, px } of sizes) if (px < 11) failures.push(`${locale}: the ${what}'s hint "${text}" is ${px} px, under 11 px`);
  };
  for (const locale of LOCALES) {
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    // The snap type menu, from the snap field's chevron.
    await page.getByTestId('snap-type').click();
    await expect(page.getByTestId('snap-type-menu')).toBeVisible();
    await expect(page.getByTestId('snap-type-menu').getByRole('menuitemradio')).toHaveCount(4);
    await check(`${locale} snap type menu`);
    await zhHints(locale, 'snap type menu', 'snap-type-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('snap-type-menu')).toHaveCount(0);
    // m5c-ui-toolbar-ruler: the grid menu, the ruler's menu and the marker head's Go to list.
    await page.getByTestId('grid-type').click();
    await expect(page.getByTestId('grid-type-menu')).toBeVisible();
    await check(`${locale} grid menu`);
    await zhHints(locale, 'grid menu', 'grid-type-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('grid-type-menu')).toHaveCount(0);
    await page.mouse.click(canvas.x + 200, canvas.y + 20, { button: 'right' });
    await expect(page.getByTestId('ruler-menu')).toBeVisible();
    await check(`${locale} ruler menu`);
    await zhHints(locale, 'ruler menu', 'ruler-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ruler-menu')).toHaveCount(0);
    // The marker head's Go to list, and a cycle marker's menu (every item a
    // position marker's has, and the two range items).
    await page.getByTestId('marker-go-to').click();
    await expect(page.getByTestId('marker-go-menu')).toBeVisible();
    await expect(page.getByTestId('marker-go-menu').getByRole('menuitem')).toHaveCount(2);
    await check(`${locale} Go to list`, MENU_TEXT('marker-go-menu'));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('marker-go-menu')).toHaveCount(0);
    const cycle = (await page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): Array<{ kind: string; label: { x: number; y: number; width: number } }> } }).__siannTimeline.markers())).find((s) => s.kind === 'cycle')!;
    await page.mouse.click(canvas.x + cycle.label.x + 4, canvas.y + 50, { button: 'right' });
    await expect(page.getByTestId('marker-menu')).toBeVisible();
    await expect(page.getByTestId('marker-menu').getByRole('menuitem')).toHaveCount(5);
    await check(`${locale} marker menu`, MENU_TEXT('marker-menu'));
    await zhHints(locale, 'marker menu', 'marker-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('marker-menu')).toHaveCount(0);
    // A tool's tooltip (its name, key and sentence on two lines), the zoom
    // control's words and, with no clip selected, the hint line (the tool's
    // name, its sentence and the F9 / F10 keys at the right). The tooltip is
    // opened by the keyboard's focus, with the pointer off the tools, and
    // again at each size: a hover's tooltip closes as soon as the pointer
    // leaves the tool, which a resize of the window or a leave of the
    // document does without the test moving it.
    const rangeTool = page.getByTestId('tool-range');
    const openTip = async () => {
      await rangeTool.blur();
      await expect(page.getByTestId('tool-tooltip')).toHaveCount(0);
      await rangeTool.focus();
      await expect(page.getByTestId('tool-tooltip')).toBeVisible();
      await expect(rangeTool).toHaveAttribute('aria-describedby', 'tool-tooltip');
    };
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await check(`${locale} tool tooltip`, '[data-testid=tool-tooltip]', openTip);
    const tip = await page.getByTestId('tool-tooltip').evaluate((el) => {
      const r = el.getBoundingClientRect();
      const lines = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE || (n as Element).tagName === 'SMALL');
      const tops = new Set(lines.map((n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        return [...range.getClientRects()].map((c) => Math.round(c.top)).join(',');
      }));
      return { inside: r.left >= 0 && r.right <= window.innerWidth + 0.5, lines: tops.size };
    });
    if (!tip.inside) failures.push(`${locale}: the tool tooltip leaves the window`);
    if (tip.lines !== 2) failures.push(`${locale}: the tool tooltip is on ${tip.lines} lines, not 2`);
    await rangeTool.blur();
    await expect(page.getByTestId('tool-tooltip')).toHaveCount(0);
    await check(`${locale} zoom control`, '.zoomer button');
    await page.mouse.click(canvas.x + canvas.width - 20, canvas.y + canvas.height - 40);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('info-line')).toHaveClass(/hintmode/);
    await check(`${locale} hint line`, '[data-part=info-line].hintmode');
    for (const size of SIZES) {
      await resize(size);
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
      const keys = await page.locator('[data-part=info-line] .keys').evaluate((el) => {
        const line = el.parentElement!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.left >= line.left - 0.5 && r.right <= line.right + 0.5;
      });
      if (!keys) failures.push(`${locale} ${size.width}x${size.height}: the hint line's keys are not whole in view`);
    }
    await resize(SIZES[0]!);
    // The repeat dialog: the clip selected, Ctrl+K.
    await page.mouse.click(canvas.x + clip!.x + clip!.width / 2, canvas.y + clip!.y + clip!.height / 2);
    await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_fit');
    await page.keyboard.press('ControlOrMeta+KeyK');
    await expect(page.getByTestId('repeat-dialog')).toBeVisible();
    await check(`${locale} repeat dialog`, DIALOG);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('repeat-dialog')).toBeHidden();
  }
  expect(failures).toEqual([]);
});

// m5b-ui-meter: the DSP load, the Meter tab, the master's loudness row and the
// panel's controls (its head, the four readouts and Reset) fit on one line in
// en, zh-TW, zh-CN and the pseudo-locale, at 1440x900 and 1024x700, each with
// the right zone at its default and at its minimum width (the DSP load goes
// under 1300 px, spec 2.4), the lower zone shown for the loudness row (a
// small window starts with it collapsed).
test('the DSP load, the Meter tab, the loudness row and the Meter panel fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-meter-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const separator = page.getByTestId('separator-right');
  // m5c-ui-media-meter: the panel's head, the loudness column's labels, the option and the reset.
  // The head's hint (span.st) is not among them: it shortens with an ellipsis, its whole text in its title (checked below).
  const PARTS = ['[data-part="tab-meter"]', '[data-part="tab-plans"]', '[data-part-of="loudness"]', '.meter-panel .agent b', '.meter-panel .mv .k', '.meter-panel .chkrow', '[data-testid="meter-reset-loudness"]', '[data-testid="meter-panel-peak"]'];
  const failures: string[] = [];
  // Each locale at 1440x900, then each at 1024x700 (m5b-ui-keymap, acceptance 7).
  for (const [size, locale] of SIZES.flatMap((s) => LOCALES.map((l) => [s, l] as const))) {
    const wide = size.width > 1300;
    if (locale === LOCALES[0]) {
      await layOut(size, ['lower', 'right']);
      await page.getByTestId('tab-right-meter').click();
      await expect(page.getByTestId('meter-panel')).toBeVisible();
      for (const id of ['strip-master-loudness', 'meter-reset-loudness', 'loudness-momentary', 'loudness-short-term', 'loudness-integrated']) await expect(page.getByTestId(id)).toBeVisible();
      // The DSP load shows at 1440 px and goes under 1300 px (spec 2.4).
      if (wide) await expect(page.getByTestId('dsp-load')).toBeVisible();
      else await expect(page.getByTestId('dsp-load')).toBeHidden();
    }
    const SELECTORS = wide ? ['[data-part="dsp-load"]', ...PARTS] : PARTS;
    await page.evaluate((next) => {
      const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
      if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
      store.setLocale(next);
    }, locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const edge of ['Enter', 'Home']) {
      await separator.focus();
      await page.keyboard.press(edge);
      const report = await page.evaluate((selectors) => {
        const out: string[] = [];
        const zone = document.querySelector<HTMLElement>('[data-region="right-zone"]')!.getBoundingClientRect();
        for (const selector of selectors) {
          const all = [...document.querySelectorAll<HTMLElement>(selector)];
          if (all.length === 0) out.push(`${selector} is missing`);
          for (const el of all) {
            if (el.scrollWidth > el.clientWidth) out.push(`${selector} "${(el.textContent ?? '').trim()}" ${el.scrollWidth} > ${el.clientWidth}`);
            for (const node of el.childNodes) {
              if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
              if (tops.size > 1) out.push(`${selector} "${node.textContent.trim()}" on ${tops.size} lines`);
            }
            if (el.closest('[data-region="right-zone"]') && el.getBoundingClientRect().right > zone.right + 0.5) out.push(`${selector} past the zone`);
          }
        }
        return out;
      }, SELECTORS);
      for (const entry of report) failures.push(`${locale} ${size.width}x${size.height} ${edge === 'Home' ? 'minimum' : 'default'}: ${entry}`);
      const hint = await page.locator('.meter-panel .agent .st').evaluate((el) => ({ title: el.title, text: el.textContent, line: getComputedStyle(el).textOverflow === 'ellipsis' && getComputedStyle(el).whiteSpace === 'nowrap', inside: el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 0.5 }));
      if (hint.title !== hint.text || !hint.line || !hint.inside) failures.push(`${locale} ${size.width}x${size.height}: the head's hint ${JSON.stringify(hint)}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-composer: the "ask the agent" box, its send control, the request
// rows' state texts and their cancel and dismiss controls, in en, zh-TW, zh-CN
// and the pseudo-locale, at 1440x900 and 1024x700: an open request sent and one taken,
// under them the closed one in each closed state in turn (answered with a
// message, declined, cancelled, then expired by the agent's disconnect).
// m5c-ui-plans: with a track selected, the context tag inside the box ("About:
// Vox BG (the selected track)", plans-a) and its remove control: the tag stays
// in the box and the zone, the remove control is whole, and words cut by the
// tag's width keep their whole text in the tooltip (11.2).
test('the composer, its context tag, its send control, the request states and their controls fit in every locale at either window size', async () => {
  test.setTimeout(300_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-composer-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await layOut(SIZES[0]!, ['right']);
  const ready = await app.evaluate(() => (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } } }).__siannShell.current());
  const agent = new Agent(ready.port, ready.mcpToken);
  await agent.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mix-assistant', version: '1' } });
  const field = page.locator('[data-part="composer"] textarea');
  await expect(field).toBeEnabled();
  const send = async (text: string) => {
    const before = await page.locator('.request').count();
    await field.fill(text);
    await field.press('Enter');
    await expect(field).toHaveValue('');
    await expect(page.locator('.request[data-state="pending"]').last()).toContainText(text);
    return before;
  };
  const failures: string[] = [];
  // Each locale at 1440x900, then each at 1024x700 (m5b-ui-keymap, acceptance
  // 7); the window goes back to 1440x900 for the next step.
  const check = async (state: string, tag = false) => {
    for (const [size, locale] of SIZES.flatMap((s) => LOCALES.map((l) => [s, l] as const))) {
      if (locale === LOCALES[0]) {
        await layOut(size, ['right']);
        await expect(page.locator('[data-part="composer"]')).toBeVisible();
      }
      const what = `${size.width}x${size.height} ${state}`;
      await page.evaluate((next) => {
        const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
        if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
        store.setLocale(next);
      }, locale);
      await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
      const report = await page.evaluate((withTag) => {
        const out: string[] = [];
        const zone = document.querySelector<HTMLElement>('[data-region="right-zone"]')!.getBoundingClientRect();
        const composer = document.querySelector<HTMLElement>('[data-part="composer"]')!.getBoundingClientRect();
        const ctx = document.querySelector<HTMLElement>('[data-part="composer"] .ctx');
        if (withTag !== (ctx !== null)) out.push(withTag ? 'no context tag' : 'a context tag without a selection');
        if (ctx) {
          const box = ctx.getBoundingClientRect();
          if (box.left < composer.left - 0.5 || box.right > composer.right + 0.5 || box.top < composer.top - 0.5 || box.bottom > composer.bottom + 0.5) out.push(`tag "${ctx.textContent}" outside the box`);
          const words = ctx.querySelector<HTMLElement>(':scope > span:not(.tdot)')!;
          if (words.scrollWidth > words.clientWidth && words.title !== words.textContent) out.push(`tag "${words.textContent}" cut without its tooltip`);
          const remove = ctx.querySelector<HTMLElement>('button')!.getBoundingClientRect();
          if (remove.width < 1 || remove.right > box.right + 0.5 || remove.left < box.left - 0.5) out.push(`tag's remove control cut (${remove.left}-${remove.right} in ${box.left}-${box.right})`);
        }
        for (const el of document.querySelectorAll<HTMLElement>('[data-part="composer"], [data-part="composer"] .send, [data-part="composer"] .ctx, [data-part="composer"] .ctx button, .request-state, .request button, .composer-refusal')) {
          const box = el.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth) out.push(`${el.className} "${el.textContent}" ${el.scrollWidth} > ${el.clientWidth}`);
          if (box.right > zone.right + 0.5 || box.left < zone.left - 0.5) out.push(`${el.className} "${el.textContent}" outside the zone`);
          if (el.classList.contains('request-state')) {
            const range = document.createRange();
            range.selectNodeContents(el);
            if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`state "${el.textContent}" wraps`);
          }
        }
        // The placeholder on the box's one line.
        const area = document.querySelector<HTMLTextAreaElement>('[data-part="composer"] textarea')!;
        if (area.value === '' && area.scrollHeight > area.clientHeight + 1) out.push(`placeholder "${area.placeholder}" wraps`);
        return out;
      }, tag);
      for (const entry of report) failures.push(`${locale} ${what}: ${entry}`);
    }
    await layOut(SIZES[0]!, ['right']);
  };
  await check('empty');
  // A selected track: the context tag inside the box (the longest name of the session).
  await page.getByTestId('track-header-trk_voxlead').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('composer-about')).toBeVisible();
  await check('about', true);
  await page.getByTestId('composer-about-remove').click();
  await expect(page.getByTestId('composer-about')).toHaveCount(0);
  // next_request takes the oldest pending request.
  const take = async () => ((await agent.tool('next_request', { waitMs: 0 })).request as { id: string }).id;
  await send('Taken request');
  await take();
  await send('Open request');
  await send('Answered request');
  await take(); // "Open request" stays taken
  await agent.tool('answer_request', { request: await take(), message: 'Lowered the drums by 3 dB' });
  await expect(page.locator('.request[data-state="answered"]')).toHaveCount(1);
  await check('answered');
  await send('Declined request');
  await agent.tool('answer_request', { request: await take(), decline: true, message: 'Not now' });
  await expect(page.locator('.request[data-state="declined"]')).toHaveCount(1);
  await check('declined');
  await send('Cancelled request');
  await page.locator('.request[data-state="pending"] [data-testid="request-cancel"]').last().click();
  await expect(page.locator('.request[data-state="cancelled"]')).toHaveCount(1);
  await page.locator('.request[data-state="cancelled"]').getByTestId('request-dismiss').waitFor();
  await check('cancelled');
  await agent.end();
  await expect(page.locator('.request[data-state="expired"]')).toHaveCount(1);
  await check('expired');
  expect(failures).toEqual([]);
});

// m5b-ui-recording (UI redesign 3.1, 3.5; 10.11, 16 and 17): the record
// options panel (its four options and two bar counts), Record and the
// Inspector's In row (its .pick and the native select over it) in the four
// locales at both sizes, with an input open and a track armed.
test('the record options panel, Record and the In row fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-record-'));
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } }]);
  app = await launchApp({ audio: FAKE_INPUT, sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await page.getByTestId('track-header-trk_vox').locator('.name').click();
  // The engine has the input, and the window knows once its engine.status says so: until then record enable is aria-disabled with "No audio input is open".
  await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('track-record-trk_vox').click();
  await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
  const RECORD = '[data-testid=record-options] label, [data-testid=record-options] input, [data-part=transport-record], .irow .pick';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    await page.getByTestId('transport-record').click({ button: 'right' });
    await expect(page.getByTestId('record-options')).toBeVisible();
    for (const size of SIZES) {
      await resize(size);
      for (const entry of await overflowing(RECORD)) failures.push(`${locale} ${size.width}x${size.height} (recording): ${entry}`);
      for (const entry of await wrapped('[data-testid=record-options] label, .irow > span, .irow .pick')) failures.push(`${locale} ${size.width}x${size.height} (recording): ${entry}`);
      // The panel stays inside the window.
      const inside = await page.getByTestId('record-options').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: the record options panel leaves the window`);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('record-options')).toBeHidden();
  }
  engine.close();
  expect(failures).toEqual([]);
});

// m5b-ui-editor-channel: the Editor tab's label, the Channel zone button, e on
// the strips and in the Inspector, the Editor tab's empty text and the
// Channel zone's strip, in en, zh-TW, zh-CN and the pseudo-locale at both
// window sizes.
test('the Editor tab, the Channel zone button, e, the editor\'s empty text and the Channel zone fit in every locale', async () => {
  test.setTimeout(120_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-editor-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await page.getByTestId('track-header-trk_voxlead').click({ position: { x: 4, y: 4 } });
  await page.getByTestId('zone-button-channel').click();
  await expect(page.getByTestId('zone-channel')).toBeVisible();
  const SELECTORS = ['[data-part="tab-editor"]', '[data-part="tab-mixconsole"]', '[data-part="zone-button-channel"]', '[data-part="inspector-edit"]', '.mixer .msr.e', '.zone-channel .msr', '.zone-channel .readout', '.zone-channel .nametag', '[data-testid="editor-empty"]'];
  const failures: string[] = [];
  for (const size of SIZES) {
    await resize(size);
    await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
    // A small window starts with the lower and the Channel zone collapsed: show them.
    for (const zone of ['lower', 'channel']) {
      if ((await page.getByTestId(`zone-${zone}`).getAttribute('data-visible')) !== 'true') await page.getByTestId(`zone-button-${zone}`).click();
      await expect(page.getByTestId(`zone-${zone}`)).toBeVisible();
    }
    for (const locale of LOCALES) {
      await page.evaluate((next) => {
        const store = (window as unknown as { __siannLocale?: { setLocale(l: string): void } }).__siannLocale;
        if (!store) throw new Error('window.__siannLocale is missing (SIANN_SHELL_TEST=1)');
        store.setLocale(next);
      }, locale);
      await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
      for (const tab of ['tab-lower-editor', 'tab-lower-mixconsole']) {
        await page.getByTestId(tab).click();
        const report = await page.evaluate((selectors) => {
          const out: string[] = [];
          for (const selector of selectors) {
            for (const el of document.querySelectorAll<HTMLElement>(selector)) {
              if (el.getClientRects().length === 0) continue;
              if (el.scrollWidth > el.clientWidth) out.push(`${selector} "${(el.textContent ?? '').trim()}" ${el.scrollWidth} > ${el.clientWidth}`);
              for (const node of el.childNodes) {
                if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
                if (tops.size > 1 && !el.matches('[data-testid="editor-empty"]')) out.push(`${selector} "${node.textContent.trim()}" on ${tops.size} lines`);
              }
              const zone = el.closest<HTMLElement>('.zone');
              if (zone && el.getBoundingClientRect().right > zone.getBoundingClientRect().right + 0.5) out.push(`${selector} past its zone`);
            }
          }
          return out;
        }, SELECTORS);
        for (const entry of report) failures.push(`${size.width}x${size.height} ${locale} ${tab}: ${entry}`);
      }
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-notepad (UI redesign 3.4, 6.3): the Notepad section open with text,
// its refusal line and its "changed elsewhere" line fit in every locale at
// either window size: the head's title stays on its line, nothing overflows
// its box, and the section stays inside the left zone.
test('the Notepad section, its refusal line and its changed-elsewhere line fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-notepad-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await resize(SIZES[0]!);
  const engine = await engineClient(page);
  const header = page.getByTestId('track-header-trk_voxlead');
  await header.locator('.name').click();
  await expect(header).toHaveAttribute('aria-selected', 'true');
  const notepad = page.locator('[data-part="inspector-notepad"]');
  await notepad.getByRole('button').click();
  const area = page.getByTestId('notepad-text');
  // A refused draft (U+202E is display-unsafe), kept; then a change from another connection.
  await area.fill('Double the chorus vocal at bar 17 ‮');
  await header.locator('.name').click();
  await expect(page.getByTestId('notepad-refusal')).toHaveAttribute('data-code', 'invalid_notes');
  await engine.call('command.execute', { commands: [{ op: 'track.set_notes', trackId: 'trk_voxlead', notes: 'Set elsewhere' }] });
  await expect(page.getByTestId('notepad-changed')).toBeVisible();
  engine.close();
  const NOTEPAD = '[data-part=inspector-notepad] .sec-h, [data-part=inspector-notepad] textarea, [data-testid=notepad-refusal], [data-testid=notepad-refusal] button, [data-testid=notepad-changed]';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await resize(size);
      // Under 1100 px the left zone starts hidden: its button shows it for this window.
      // Probe only once the shell has laid out the new size (its data-viewport), or
      // the probe reads the last size's layout (the zone still shown, about to hide)
      // and skips the button, as the Media tab's probe above does.
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      if ((await page.getByTestId('zone-left').getAttribute('data-visible')) !== 'true') await page.getByTestId('zone-button-left').click();
      await expect(page.getByTestId('zone-left')).toHaveAttribute('data-visible', 'true');
      // The zones' grid animates to its new columns: measure once it has.
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition).length)).toBe(0);
      await expect(area).toBeVisible();
      for (const entry of await overflowing(NOTEPAD)) failures.push(`${locale} ${size.width}x${size.height} (notepad): ${entry}`);
      for (const entry of await wrapped('[data-part=inspector-notepad] .sec-h, [data-testid=notepad-refusal] button')) failures.push(`${locale} ${size.width}x${size.height} (notepad): ${entry}`);
      const inside = await notepad.evaluate((el) => {
        const zone = el.closest('[data-zone=left]')!.getBoundingClientRect();
        return [...el.querySelectorAll<HTMLElement>('*')].every((child) => {
          const r = child.getBoundingClientRect();
          return r.width === 0 || (r.left >= zone.left - 0.5 && r.right <= zone.right + 0.5);
        });
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: the Notepad section leaves the left zone`);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-markers (UI redesign 3.2, 6.3): the marker head's label and the
// in-place rename field fit in every locale at either window size: the label
// on one line inside the track list, the field inside the marker row of the
// event display.
test('the marker head and the marker rename field fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-markers-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await resize(SIZES[0]!);
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'marker.add', markerId: 'mk_fit', position: '48000', name: 'Chorus' }] });
  engine.close();
  const head = page.locator('[data-part="marker-head"]');
  await expect(head).toHaveCount(1);
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await resize(size);
      await expect(page.getByTestId('shell')).toHaveAttribute('data-viewport', `${size.width}x${size.height}`);
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition).length)).toBe(0);
      for (const entry of await overflowing('[data-part=marker-head]')) failures.push(`${locale} ${size.width}x${size.height} (marker head): ${entry}`);
      for (const entry of await wrapped('[data-part=marker-head]')) failures.push(`${locale} ${size.width}x${size.height} (marker head): ${entry}`);
      const inList = await head.evaluate((el) => {
        const list = el.closest('[data-part=track-list]')!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return r.left >= list.left - 0.5 && r.right <= list.right + 0.5 && Math.round(r.height) === 20;
      });
      if (!inList) failures.push(`${locale} ${size.width}x${size.height}: the marker head leaves the track list or its 20 px row`);
      // m5c-ui-toolbar-ruler (UI redesign 11.1, "Sizes and fit of the marker
      // head"): at the track list's default width the buttons' words are
      // whole, and in Chinese "Markers" too, as ruler-markers draws it (the
      // English head is wider than the list, so "Markers" gives way; the
      // pseudo-locale may shorten more); at its smallest (140 px) the head
      // gives way by what fits.
      for (const entry of await markerHeadFits(locale === 'pseudo' ? 'none' : locale === 'en' ? 'buttons' : 'all')) failures.push(`${locale} ${size.width}x${size.height} (marker head, default width): ${entry}`);
      await page.getByTestId('separator-tracklist').focus();
      await page.keyboard.press('Home');
      await expect.poll(() => head.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBeLessThanOrEqual(140);
      for (const entry of await markerHeadFits('none')) failures.push(`${locale} ${size.width}x${size.height} (marker head, smallest width): ${entry}`);
      await page.keyboard.press('Enter');
      await expect.poll(() => head.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBeGreaterThan(140);
      // The rename field over the marker's name, inside the marker row.
      await expect.poll(() => page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): unknown[] } }).__siannTimeline.markers().length)).toBe(1);
      const shape = (await page.evaluate(() => (window as unknown as { __siannTimeline: { markers(): Array<{ id: string; label: { x: number; y: number; width: number } }> } }).__siannTimeline.markers()))[0]!;
      const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
      await page.mouse.dblclick(box.x + shape.label.x + shape.label.width / 2, box.y + shape.label.y);
      const field = page.getByTestId('marker-rename');
      await expect(field).toBeFocused();
      const fits = await field.evaluate((el) => {
        const display = el.closest('[data-part=event-display]')!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return {
          inside: r.top >= display.top + 40 - 0.5 && r.bottom <= display.top + 60 + 0.5 && r.right <= display.right + 0.5,
          rect: `${r.left - display.left},${r.top - display.top} ${r.width}x${r.height} in ${display.width}`,
          label: el.getAttribute('aria-label') ?? '',
        };
      });
      if (!fits.inside) failures.push(`${locale} ${size.width}x${size.height}: the rename field leaves the marker row: ${fits.rect}`);
      if (!fits.label.includes('Chorus')) failures.push(`${locale} ${size.width}x${size.height}: the rename field's label does not name the marker: ${fits.label}`);
      await field.press('Escape');
      await expect(field).toHaveCount(0);
    }
  }
  expect(failures).toEqual([]);
});

// m5b-ui-keymap (acceptance 7): the two dialogs of M5b the fit check did not
// open yet. The Key Commands list (Help > Key Commands): its title, search
// field, category heads, command names, keys and Close, in en, zh-TW, zh-CN
// and the pseudo-locale at both window sizes, and the dialog inside the window.
test('the Key Commands list fits in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-keys-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const KEYS = '[data-testid=key-commands] h2, [data-testid=key-commands] h3, [data-testid=key-commands] th, [data-testid=key-commands] kbd, [data-testid=key-commands] button, [data-testid=key-commands-search]';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    // The menu is the renderer's from its first model; Help > Key Commands runs once the app has mounted.
    const dialog = page.getByTestId('key-commands');
    await expect(async () => {
      await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('help.keyCommands')?.click());
      await expect(dialog).toBeVisible({ timeout: 1_000 });
    }).toPass();
    for (const size of SIZES) {
      await resize(size);
      for (const entry of await overflowing(KEYS)) failures.push(`${locale} ${size.width}x${size.height} (key commands): ${entry}`);
      for (const entry of await wrapped(KEYS)) failures.push(`${locale} ${size.width}x${size.height} (key commands): ${entry}`);
      const inside = await dialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: the Key Commands list leaves the window`);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  expect(failures).toEqual([]);
});

// The add track panel and a header's menu (m5c-ui-add-track): the panel with
// several stereo tracks, which shows the longest line and button, and as a
// bus; the menu with its keys. Their controls fit, stand on one line and stay
// in the window.
test('the add track panel and the track menu fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-add-track-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ audio: FAKE_INPUT, sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  engine.close();
  const PANEL = '[data-testid=add-track-panel] .frow > span, [data-testid=add-track-panel] button, [data-testid=add-track-panel] .hint';
  const MENU = '[data-testid=track-menu] .mi, [data-testid=track-menu] .mh';
  const failures: string[] = [];
  const check = async (what: string, selector: string, box: string) => {
    for (const entry of [...(await overflowing(selector)), ...(await wrapped(selector))]) failures.push(`${what}: ${entry}`);
    const inside = await page.getByTestId(box).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5 && el.scrollWidth <= el.clientWidth;
    });
    if (!inside) failures.push(`${what}: it leaves the window or its box`);
  };
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      const where = `${locale} ${size.width}x${size.height}`;
      await layOut(size);
      await page.getByTestId('track-add').click();
      await expect(page.getByTestId('add-track-panel')).toBeVisible();
      await page.getByTestId('add-track-channels-2').click();
      await expect(page.getByTestId('add-track-input')).toHaveAttribute('data-value', 's0', { timeout: 15_000 });
      await page.getByTestId('add-track-count').fill('16');
      await expect(page.getByTestId('add-track-hint')).toHaveText(/\S/);
      await check(`${where} (panel, 16 stereo tracks)`, PANEL, 'add-track-panel');
      await page.getByTestId('add-track-channels-1').click();
      await check(`${where} (panel, 16 mono tracks)`, PANEL, 'add-track-panel');
      await page.getByTestId('add-track-kind-bus').click();
      await check(`${where} (panel, bus)`, PANEL, 'add-track-panel');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('add-track-panel')).toBeHidden();
      await page.getByTestId('track-header-trk_kick').click({ button: 'right', position: { x: 60, y: 12 } });
      await expect(page.getByTestId('track-menu')).toBeVisible();
      await check(`${where} (menu)`, MENU, 'track-menu');
      for (const entry of [...(await overflowing('.th .cfg')), ...(await wrapped('.th .cfg'))]) failures.push(`${where} (label): ${entry}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('track-menu')).toBeHidden();
    }
  }
  expect(failures).toEqual([]);
});

// The record path (m5c-ui-record-path; UI redesign 11.1): Record's card with
// no input open (the longest reason, naming the device), the nothing-armed
// card, the input card of a track without an input, the monitor menu, the
// feedback notice and the monitoring latency row. Their buttons, options and
// menu items fit and stand on one line, and each popup stays in the window.
test('the record path\'s cards, the monitor menu, the notice and the latency row fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-record-path-'));
  const sessionDir = seedBundle(scratch, [
    { id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } },
    { id: 'trk_bare', name: 'Vox BG' },
  ]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  const CARD = '[data-testid=record-card] button, [data-testid=record-card] [role=option] > span';
  const MENU = '[data-testid=monitor-menu] .mh, [data-testid=monitor-menu] .mi > span:first-child';
  const NOTICE = '[data-testid=monitor-notice] button';
  const LATENCY = '[data-testid=monitor-latency] > span, [data-testid=monitor-latency] button';
  const failures: string[] = [];
  const check = async (what: string, selector: string, box: string) => {
    for (const entry of [...(await overflowing(selector)), ...(await wrapped(selector))]) failures.push(`${what}: ${entry}`);
    const inside = await page.getByTestId(box).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5 && el.scrollWidth <= el.clientWidth;
    });
    if (!inside) failures.push(`${what}: it leaves the window or its box`);
  };
  const record = page.getByTestId('transport-record');
  // No input open: Record's card, in every locale and size.
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size);
      await record.click({ force: true });
      await expect(page.getByTestId('record-card')).toBeVisible();
      await check(`${locale} ${size.width}x${size.height} (no input card)`, CARD, 'record-card');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('record-card')).toBeHidden();
    }
  }
  await engine.call('engine.select_device', { id: 'fake', inputId: 'fake' });
  await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await expect(record).toHaveAttribute('title', translator('pseudo' as Locale)('record.reason.nothingArmed'));
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      const where = `${locale} ${size.width}x${size.height}`;
      // The Inspector is in the left zone, collapsed under 1100 px.
      await layOut(size, ['left']);
      await page.getByTestId('track-header-trk_vox').locator('.name').click();
      await record.click({ force: true });
      await expect(page.getByTestId('record-card')).toBeVisible();
      await check(`${where} (nothing armed card)`, CARD, 'record-card');
      await page.keyboard.press('Escape');
      await page.getByTestId('track-record-trk_bare').click({ force: true });
      await expect(page.getByTestId('record-card').getByRole('option')).toHaveCount(3, { timeout: 15_000 });
      await check(`${where} (input card)`, CARD, 'record-card');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('record-card')).toBeHidden();
      await page.getByTestId('track-header-trk_vox').locator('.name').click();
      const monitor = page.locator('[data-part="inspector-monitor"]');
      await monitor.click({ button: 'right' });
      await expect(page.getByTestId('monitor-menu')).toBeVisible();
      await check(`${where} (monitor menu)`, MENU, 'monitor-menu');
      await page.keyboard.press('Escape');
      await monitor.click();
      await expect(monitor).toHaveAttribute('aria-pressed', 'true');
      // The notice shows once per run: the test hook shows it again in each locale.
      if (!(await page.getByTestId('monitor-notice').isVisible())) await page.evaluate(() => (window as unknown as { __siannRecordPath: { showNotice(trackId: string): void } }).__siannRecordPath.showNotice('trk_vox'));
      await expect(page.getByTestId('monitor-notice')).toBeVisible();
      await check(`${where} (notice)`, NOTICE, 'monitor-notice');
      await page.getByTestId('monitor-notice-ok').click();
      await expect(page.getByTestId('monitor-notice')).toBeHidden();
      // Routing is shut by default (m5c-ui-channel-inspector): the latency row is in its body.
      await openSection(page, 'routing');
      await expect(page.getByTestId('monitor-latency')).toBeVisible();
      await check(`${where} (latency row)`, LATENCY, 'monitor-latency');
      // The mockup's .mini is one line: the figure, then the link. Only the pseudo-locale's long words may wrap it.
      // The figure starts at the mockup's 46 px while the words leave that room, and the indent gives way before the
      // line breaks: a platform's Chinese font is not to the pixel another's (macOS drew these words wider than the
      // 0.5 px to spare). `wider` adds to every letter, as such a font does.
      if (locale !== 'pseudo') {
        for (const wider of [0, 0.5, 1.5]) {
          const line = await page.getByTestId('monitor-latency').evaluate((el, spacing) => {
            const letters = [el, ...el.querySelectorAll<HTMLElement>('*')] as HTMLElement[];
            for (const part of letters) part.style.letterSpacing = spacing ? `${spacing}px` : '';
            const [row, a, b] = [el.getBoundingClientRect(), el.children[0]!.getBoundingClientRect(), el.children[1]!.getBoundingClientRect()];
            const gap = parseFloat(getComputedStyle(el).columnGap);
            const read = { oneLine: b.top < a.bottom && a.top < b.bottom && b.left >= a.right - 0.5, indent: a.left - row.left, room: row.width - a.width - b.width - gap, flush: row.right - b.right };
            for (const part of letters) part.style.letterSpacing = '';
            return read;
          }, wider);
          const name = `${where} (latency row${wider ? `, letters ${wider} px wider` : ''})`;
          if (!line.oneLine) failures.push(`${name}: the figure and the link are not on one line`);
          if (Math.abs(line.flush) > 0.5) failures.push(`${name}: the link ends ${line.flush.toFixed(2)} px before the row's edge`);
          if (Math.abs(line.indent - Math.min(46, line.room)) > 0.5) failures.push(`${name}: the figure starts at ${line.indent.toFixed(2)} px with ${line.room.toFixed(2)} px beside the words`);
        }
      }
      await monitor.click();
      await expect(monitor).toHaveAttribute('aria-pressed', 'false');
    }
  }
  engine.close();
  expect(failures).toEqual([]);
});

// The pending takes dialog (m5b-ui-recording): a take recorded with a durable
// second when the engine is killed; the restarted engine lists it, and the
// dialog with Keep, Discard and Later fits in every locale at both sizes.
test('the pending takes dialog fits in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-takes-'));
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } }]);
  app = await launchApp({ audio: FAKE_INPUT, sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page, { events: true });
  await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await page.getByTestId('track-header-trk_vox').locator('.name').click();
  // The engine has the input, and the window knows once its engine.status says so: until then record enable is aria-disabled with "No audio input is open".
  await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('track-record-trk_vox').click();
  await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  await expect
    .poll(
      () => {
        const last = engine.ofType('record.changed').at(-1) as { takes?: Array<{ durableFrames: string }> } | undefined;
        return (last?.takes ?? []).filter((t) => Number(t.durableFrames) >= 48000).length;
      },
      { timeout: 20_000 },
    )
    .toBe(1);
  const pid = await app.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
  if (pid === null) throw new Error('the shell has no engine');
  engine.close();
  process.kill(pid);
  await expect(page.getByTestId('status')).not.toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 30_000 });
  const dialog = page.getByTestId('pending-takes');
  await expect(dialog).toBeVisible();
  const TAKES = '[data-testid=pending-takes] h2, [data-testid=pending-takes] th, [data-testid=pending-takes] td, [data-testid=pending-takes] button';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await resize(size);
      for (const entry of await overflowing(TAKES)) failures.push(`${locale} ${size.width}x${size.height} (pending takes): ${entry}`);
      for (const entry of await wrapped('[data-testid=pending-takes] th, [data-testid=pending-takes] button')) failures.push(`${locale} ${size.width}x${size.height} (pending takes): ${entry}`);
      const inside = await dialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: the pending takes dialog leaves the window`);
    }
  }
  // The question Discard asks (m5c-ui-feedback-window, fix round 2), in every locale at both sizes.
  await page.locator('[data-testid^="pending-take-discard-"]').first().click();
  const ask = page.locator('dialog[open][data-testid="discard-take"]');
  await expect(ask).toBeVisible();
  const ASK = 'dialog[open][data-testid="discard-take"] h3, dialog[open][data-testid="discard-take"] .ft .btn';
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await resize(size);
      for (const entry of [...(await overflowing(ASK)), ...(await wrapped('dialog[open][data-testid="discard-take"] .ft .btn'))]) failures.push(`${locale} ${size.width}x${size.height} (discard question): ${entry}`);
    }
  }
  await ask.getByTestId('discard-take-0').click();
  await expect(ask).toHaveCount(0);
  expect(failures).toEqual([]);
});

// m6a-ui-automation: R and W, the lane headers with their arrow, the Automation
// section open (its head's Read or Off, the mode and Trim) and the Draw tool in
// the four locales at both sizes.
test('R and W, the lane headers, the Automation section and the Draw tool fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-automation-'));
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead' }, { id: 'trk_keys', name: 'Keys' }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [{ op: 'automation.add_lane', laneId: 'lane_vox', target: { ref: 'track:trk_vox', param: 'gain' }, points: [{ position: '0', value: -3000 }] }] });
  engine.close();
  await page.getByTestId('track-header-trk_vox').locator('.name').click();
  await page.getByTestId('track-lanes-trk_vox').click();
  await page.getByTestId('inspector-automation-toggle').click();
  await expect(page.getByTestId('automation-mode')).toBeVisible();
  await expect(page.locator('.lane-head')).toHaveCount(2);
  const AUTOMATION = '.msr, .lane-head, [data-part=inspector-automation] .sec-h, [data-part=inspector-automation] .pick, [data-part=inspector-automation] [role=switch], [data-part=tool-8]';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size, size.width < 1100 ? ['left', 'lower'] : []);
      for (const entry of await overflowing(AUTOMATION)) failures.push(`${locale} ${size.width}x${size.height} (automation): ${entry}`);
      for (const entry of await wrapped('.lane-head, [data-part=inspector-automation] .irow > span, [data-part=inspector-automation] .pick')) failures.push(`${locale} ${size.width}x${size.height} (automation): ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-export: the export dialog idle, with a refused name, with the
// question about an existing file and done, and Rename Project, in every
// locale at both sizes, inside the window.
test('the export and the rename dialogs fit in every locale at either window size', async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-export-'));
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_kick', trackId: 'trk_kick', at: 0 }]);
  fs.mkdirSync(path.join(sessionDir, 'Untitled.siann', 'renders'), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'Untitled.siann', 'renders', 'Night-Drive-mix-1.wav'), 'taken');
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const CONTROLS = '.dlg h3, .dlg .btn, .dlg .frow > span, .dlg .radio label, .dlg .radio small, .dlg .ro > span';
  const failures: string[] = [];
  const open = async (item: string, dialog: string) => {
    await expect(async () => {
      await app!.evaluate(({ Menu }, id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.click(), item);
      await expect(page.getByTestId(dialog)).toBeVisible({ timeout: 1_000 });
    }).toPass();
  };
  const check = async (locale: string, state: string, dialog: string) => {
    for (const size of SIZES) {
      await resize(size);
      const at = `${locale} ${size.width}x${size.height} (${state})`;
      for (const entry of await overflowing(CONTROLS)) failures.push(`${at}: ${entry}`);
      for (const entry of await wrapped('.dlg .btn, .dlg .frow > span, .dlg .radio small, .dlg .ro > span')) failures.push(`${at}: ${entry}`);
      const inside = await page.getByTestId(dialog).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5 && el.scrollWidth <= el.clientWidth;
      });
      if (!inside) failures.push(`${at}: the dialog leaves the window or is wider inside than shown`);
    }
  };
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    await open('project.exportAudio', 'export-dialog');
    await check(locale, 'export', 'export-dialog');
    await page.getByTestId('export-name').fill('夜車 mix');
    await check(locale, 'a refused name', 'export-dialog');
    await page.getByTestId('export-name').fill('Night-Drive-mix-1');
    await page.getByTestId('export-go').click();
    await expect(page.getByTestId('export-exists')).toBeVisible();
    await check(locale, 'an existing file', 'export-exists');
    await page.getByTestId('export-exists-cancel').click();
    await page.getByTestId('export-name').fill(`fit-${locale}`);
    await page.getByTestId('export-go').click();
    await expect(page.getByTestId('export-dialog')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
    await check(locale, 'done', 'export-dialog');
    await page.getByTestId('export-cancel').click();
    await open('project.rename', 'rename-dialog');
    await check(locale, 'rename', 'rename-dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('rename-dialog')).toBeHidden();
  }
  expect(failures).toEqual([]);
});

// m6b-ui-loop-record: Record and the Inspector's In row while a recording
// commits (held by the engine's --test-hold-commit), and the toast of a
// recording that went on after an overflow (--record-ring-frames and
// --test-writer-stall-millis), in the four locales at both sizes.
test('Record, the In row while a recording commits and the toast of a continued recording fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-commit-'));
  const gate = path.join(scratch, 'commit-now');
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } }]);
  app = await launchApp({
    sessionDir,
    userData: path.join(scratch, 'user-data'),
    languages: ['en-US'],
    env: { SIANN_ENGINE_TEST_ARGS: JSON.stringify(['--device', 'fake', '--record-ring-frames', '32768', '--test-writer-stall-millis', '1200', '--test-hold-commit', gate]) },
  });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page, { events: true });
  await engine.call('engine.select_device', { id: 'fake', inputId: 'fake' });
  await expect.poll(async () => ((await engine.call('engine.status')).device as { input: unknown } | null)?.input ?? null).not.toBeNull();
  await page.getByTestId('track-header-trk_vox').locator('.name').click();
  // The engine has the input, and the window knows once its engine.status says so: until then record enable is aria-disabled with "No audio input is open".
  await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('track-record-trk_vox').click();
  await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  const state = () => engine.ofType('record.changed').at(-1) as { committing?: boolean; takes?: Array<{ durableFrames: string }> } | undefined;
  await expect.poll(() => (state()?.takes ?? []).length > 1 && Number(state()!.takes!.at(-1)!.durableFrames) > 0, { timeout: 20_000 }).toBe(true);
  await page.getByTestId('transport-stop').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-disabled', 'true');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('toast')).toHaveCount(1);
  // The toast goes by itself: its text is raised again in each locale below.
  const english = await page.getByTestId('toast').getByTestId('toast-message').textContent();
  const gap = /(\d+) ms/.exec(english ?? '')?.[1];
  expect(gap, english ?? '').toBeTruthy();
  const CONTROLS = '[data-part=transport-record], .irow .pick, .toast, .toast .tx';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    const tr = translator(locale);
    await expect(page.getByTestId('transport-record')).toHaveAttribute('title', tr('record.reason.committing'));
    await expect(page.getByTestId('inspector-input')).toHaveAttribute('title', tr('input.reason.committing'));
    for (const size of SIZES) {
      await resize(size);
      await page.evaluate(
        (line) => (window as unknown as { __siannToasts: { push(text: string): number } }).__siannToasts.push(line),
        tr('record.continued', { track: 'Vox Lead', time: `${gap} ms` }),
      );
      await expect(page.getByTestId('toast').last()).toBeVisible();
      for (const entry of await overflowing(CONTROLS)) failures.push(`${locale} ${size.width}x${size.height} (committing): ${entry}`);
      for (const entry of await wrapped('.irow > span, .irow .pick')) failures.push(`${locale} ${size.width}x${size.height} (committing): ${entry}`);
      const inside = await page.getByTestId('toast').last().evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: the toast leaves the window`);
    }
  }
  fs.writeFileSync(gate, '');
  engine.close();
  expect(failures).toEqual([]);
});

// m6b-ui-take-lanes: the header's take button, the take lanes' heads with Use
// and Used, the foot's Keep the chosen one and Takes to tracks, and the
// closed track's take menu, in every locale at both sizes. Three clips at the
// same place on three lanes, the last one heard, as a loop recording leaves them.
// A control can be whole and still cut by the box it sits in, which
// overflowing() does not see: takesInside() keeps every part of the take
// lanes' rows and of the header's second row inside the track list and its own
// row, and the header's mini meter a well at least half as wide as the one of
// a track without takes (takes-a draws it beside the button). In the
// pseudo-locale the padded mono or stereo label already leaves a track without
// takes a 17 px meter, so there the well only has to show (4 px inside its
// border).
async function takesInside(pseudo: boolean): Promise<string[]> {
  return page.evaluate((pseudoLocale) => {
    const out: string[] = [];
    const list = document.querySelector<HTMLElement>('[data-part=track-list]')!.getBoundingClientRect();
    const describe = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
    const within = (el: Element, box: DOMRect, what: string) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0) out.push(`${describe(el)} has no width`);
      else if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`${describe(el)} ${Math.round(r.left)}..${Math.round(r.right)} leaves ${what} ${Math.round(box.left)}..${Math.round(box.right)}`);
    };
    for (const row of document.querySelectorAll('.tk-head, .tk-foot')) {
      within(row, list, 'the track list');
      const box = row.getBoundingClientRect();
      for (const el of row.querySelectorAll('.b > span, .b small, .msr, .use, .pickbtn')) {
        within(el, box, 'its row');
        within(el, list, 'the track list');
      }
    }
    const header = document.querySelector<HTMLElement>('[data-testid=track-takes-trk_vox]')!.closest<HTMLElement>('.th')!;
    const r2 = header.querySelector<HTMLElement>('.r2')!;
    for (const el of r2.children) {
      within(el, header.getBoundingClientRect(), 'its header');
      within(el, list, 'the track list');
    }
    const meter = (id: string) => document.querySelector<HTMLElement>(`[data-testid=track-meter-${id}]`)!.getBoundingClientRect().width;
    const least = pseudoLocale ? 6 : meter('trk_keys') / 2;
    if (meter('trk_vox') < least) out.push(`the meter of the track with takes is ${meter('trk_vox').toFixed(1)} px, the other track's ${meter('trk_keys').toFixed(1)} px`);
    return out;
  }, pseudo);
}

test('the take lanes\' controls fit in every locale at either window size', async () => {
  test.setTimeout(150_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-takes-'));
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox Lead' }, { id: 'trk_keys', name: 'Keys' }], [
    { id: 'clp_t', trackId: 'trk_vox', at: 1 },
    { id: 'clp_t_2', trackId: 'trk_vox', at: 1 },
    { id: 'clp_t_3', trackId: 'trk_vox', at: 1 },
  ]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await engine.call('command.execute', {
    commands: [
      { op: 'clip.set_lane', clipId: 'clp_t_2', lane: 1 },
      { op: 'clip.set_lane', clipId: 'clp_t_3', lane: 2 },
      { op: 'clip.set_mute', clipId: 'clp_t', muted: true },
      { op: 'clip.set_mute', clipId: 'clp_t_2', muted: true },
    ],
  });
  engine.close();
  await page.getByTestId('track-takes-trk_vox').click();
  await expect(page.locator('.tk-head')).toHaveCount(3);
  const TAKES = '.th .r2 .pickbtn, .tk-head .b > span, .tk-head .b small, .tk-head .use, .tk-foot .pickbtn';
  const MENU = '[data-testid=take-menu] .mi, [data-testid=take-menu] .mh';
  const failures: string[] = [];
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size, size.width < 1100 ? ['left', 'lower'] : []);
      if ((await page.getByTestId('track-takes-trk_vox').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('track-takes-trk_vox').click();
      await expect(page.locator('.tk-head')).toHaveCount(3);
      // A take's name and the foot's two commands shorten with an ellipsis
      // and keep their whole text in their title (UI redesign 11.2): in the
      // three locales nothing is cut; the pseudo-locale's 40 % is more than
      // the 216 px list holds, so there they may be cut, never their figures,
      // Use or the header's button.
      const SHORTENS = '.tk-head .b > span, .tk-foot .pickbtn';
      const whole = locale === 'pseudo' ? '.th .r2 .pickbtn, .tk-head .b small, .tk-head .use' : TAKES;
      // The listen button (take audition; 3.5 (f)) keeps its whole box (--ms-w by --ms-h) beside Use in every locale.
      await expect(page.locator('.tk-head .msr')).toHaveCount(3);
      const squeezed = await page.evaluate(() => {
        const size = (el: Element) => el.getBoundingClientRect();
        const reference = size(document.querySelector('.th .r1 .msr')!);
        return [...document.querySelectorAll('.tk-head .msr')].map(size).filter((r) => Math.abs(r.width - reference.width) > 0.5 || Math.abs(r.height - reference.height) > 0.5).map((r) => `the listen button is ${r.width.toFixed(1)} x ${r.height.toFixed(1)} px, a header's M is ${reference.width.toFixed(1)} x ${reference.height.toFixed(1)} px`);
      });
      for (const entry of squeezed) failures.push(`${locale} ${size.width}x${size.height} (take lanes): ${entry}`);
      for (const entry of await overflowing(whole)) failures.push(`${locale} ${size.width}x${size.height} (take lanes): ${entry}`);
      const untitled = await page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.title !== (el.textContent ?? '').trim()).map((el) => `"${el.textContent}" titled "${el.title}"`), SHORTENS);
      for (const entry of untitled) failures.push(`${locale} ${size.width}x${size.height} (take lanes): ${entry}`);
      for (const entry of await wrapped(TAKES)) failures.push(`${locale} ${size.width}x${size.height} (take lanes): ${entry}`);
      for (const entry of await takesInside(locale === 'pseudo')) failures.push(`${locale} ${size.width}x${size.height} (take lanes): ${entry}`);
      // Closed: the take menu from the heard clip's title.
      await page.getByTestId('track-takes-trk_vox').click();
      await expect(page.locator('.tk-head')).toHaveCount(0);
      const titled = await expect
        .poll(() => page.evaluate(() => (window as unknown as { __siannTimeline: { clips(): Array<{ takeMenu?: boolean }> } }).__siannTimeline.clips().filter((r) => r.takeMenu === true).length))
        .toBeGreaterThan(0)
        .then(() => page.evaluate(() => (window as unknown as { __siannTimeline: { clips(): Array<{ takeMenu?: boolean; x: number; y: number; width: number }> } }).__siannTimeline.clips().filter((r) => r.takeMenu === true).at(-1)!));
      const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
      await page.mouse.click(canvas.x + Math.max(titled.x, 0) + Math.min(12, titled.width / 2), canvas.y + titled.y + 9);
      await expect(page.getByTestId('take-menu'), `${locale} ${size.width}x${size.height}`).toBeVisible();
      for (const entry of await overflowing(MENU)) failures.push(`${locale} ${size.width}x${size.height} (take menu): ${entry}`);
      for (const entry of await wrapped(MENU)) failures.push(`${locale} ${size.width}x${size.height} (take menu): ${entry}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('take-menu')).toHaveCount(0);
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-setup-complete: Studio Setup's rate and buffer size (a list of
// rates, a row of six sizes with the scale under it, a list of nine sizes,
// both read-only with who sets them), the Control Panel and macOS's Audio
// MIDI Setup, in the four locales at 1440x900 and 1024x700. The devices are
// support/device-route.ts's; macOS is the window told it runs there
// (navigator.platform), so the button the Electron app shows on a Mac is the
// one measured.
test('Studio Setup\'s rate, buffer sizes, scale, read-only values and control panel button fit in every locale at either window size', async () => {
  test.setTimeout(300_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-setup-complete-'));
  const ONE = '.studio-setup button, .studio-setup .ff .lab, .studio-setup .ff small, .studio-setup .scale span, .studio-setup .big, .studio-setup .state';
  const ALL = `${ONE}, .studio-setup, .studio-setup select, .studio-setup .ff, .studio-setup .scale, .studio-setup .setup-dev .line`;
  const failures: string[] = [];
  const check = async (what: string, locale: string) => {
    for (const size of SIZES) {
      await layOut(size);
      for (const entry of await overflowing(ALL)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped(ONE)) failures.push(`${what} ${locale} ${size.width}x${size.height}: ${entry}`);
      const inside = await page.getByTestId('studio-setup').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      });
      if (!inside) failures.push(`${what} ${locale} ${size.width}x${size.height}: the dialog leaves the window`);
      // The scale's two ends stand on one line, apart.
      const scale = page.locator('.studio-setup .scale');
      if ((await scale.count()) > 0) {
        const apart = await scale.evaluate((el) => {
          const [a, b] = [...el.children].map((c) => c.getBoundingClientRect());
          return !!a && !!b && a.right <= b.left + 0.5 && Math.abs(a.top - b.top) < 1;
        });
        if (!apart) failures.push(`${what} ${locale} ${size.width}x${size.height}: the scale's ends overlap or wrap`);
      }
    }
  };
  const locale = async (next: string) => {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const phase = (value: string) => expect(page.getByTestId('setup-state')).toHaveAttribute('data-phase', value);
  const sessionDir = seedBundle(scratch, [{ id: 'trk_vox', name: 'Vox' }]);
  const asio = 'ASIO/Focusrite USB ASIO';
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], audio: { output: asio, input: asio } });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await routeDevices(page, { id: asio, inputId: asio });
  await setup();
  await phase('running');
  await expect(page.getByTestId('setup-panel')).toBeVisible();
  for (const kind of ['asio', 'shared', 'exclusive'] as const) {
    if (kind !== 'asio') {
      await page.getByTestId(`setup-kind-${kind}`).click();
      await phase('running');
    }
    for (const next of LOCALES) {
      await locale(next);
      await check(`kind ${kind}`, next);
    }
    await locale('en');
  }
  // A rate other than the project's and a round trip in the warning colour, in the row.
  await page.getByTestId('setup-kind-asio').click();
  await phase('running');
  await page.getByTestId('setup-rate').locator('select').selectOption('96000');
  await phase('running');
  await page.getByTestId('setup-buffer').getByRole('radio').last().click();
  await phase('running');
  await expect(page.getByTestId('setup-roundtrip').locator('.big')).toHaveClass(/\bwarn\b/);
  for (const next of LOCALES) {
    await locale(next);
    await check('converted, warning', next);
  }
  await locale('en');
  await page.getByTestId('setup-close').click();
  // macOS: Audio MIDI Setup in place of the engine's panel.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
  await routeDevices(page, { id: 'CoreAudio/MacBook Pro Speakers', inputId: null }, MAC.devices);
  await setup();
  await phase('running');
  await expect(page.getByTestId('setup-panel')).toBeVisible();
  for (const next of LOCALES) {
    await locale(next);
    await check('macOS', next);
  }
  expect(failures).toEqual([]);
});

// m5c-ui-io-names (UI redesign 11.1, "Names, pairs and levels"): Studio
// Setup's port columns on the fake device with four outputs, the input
// picker from the Inspector and from the MixConsole's In slot, and the In
// row with no input open fit in every locale at either window size. A
// driver's name and a slot's port name end in an ellipsis by design; the
// words around them do not.
test('Studio Setup\'s ports, the input picker, the In slot and the In row with no input fit in every locale at either window size', async () => {
  test.setTimeout(300_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-io-names-'));
  const PORTS = '.studio-setup .pcol-h h3, .studio-setup .pcol-h > span:not(.r), .studio-setup .prow .n, .studio-setup .mainmark, .studio-setup .btn0.test, .studio-setup .io-none';
  const MENU = '.input-menu [role=option] > span, .input-menu .gh > span, .input-menu .mi > span';
  const SLOT = '.strip .ins[data-rack=routing] > .slot > em';
  // The picker's words end in its ellipsis (.nm); the setting's sentence may
  // wrap only where a locale's words do not fit the Inspector (the pseudo-locale).
  const UNSET = '.irow .pick.unset';
  const SET_TO = '.io-set-to > span';
  const failures: string[] = [];
  const check = async (what: string, selector: string) => {
    for (const entry of [...(await overflowing(selector)), ...(await wrapped(selector))]) failures.push(`${what}: ${entry}`);
  };
  const inside = async (what: string, selector: string) => {
    const ok = await page.locator(selector).first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
    });
    if (!ok) failures.push(`${what}: it leaves the window`);
  };
  const locale = async (next: string) => {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  // Each port's name field (.pname) shows its name or its default name
  // whole; only the pseudo-locale's may shorten, with an ellipsis, and every
  // field keeps its whole text in its tooltip (11.2).
  const names = async (what: string, whole: boolean) => {
    const found = await page.locator('.studio-setup .pname').evaluateAll((els) =>
      (els as HTMLInputElement[]).map((el) => {
        const style = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = el.value || el.placeholder;
        const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { id: el.dataset.testid ?? '', text, room, width: ctx.measureText(text).width, title: el.title, ellipsis: style.textOverflow === 'ellipsis' };
      }),
    );
    for (const f of found) {
      if (f.title !== f.text) failures.push(`${what}: ${f.id} "${f.text}" has the tooltip "${f.title}"`);
      if (!f.ellipsis) failures.push(`${what}: ${f.id} does not shorten with an ellipsis`);
      if (whole && f.width > f.room + 0.5) failures.push(`${what}: ${f.id} "${f.text}" ${f.width.toFixed(1)} > ${f.room.toFixed(1)}`);
    }
  };
  // Chinese text of at least 11 px (11.2).
  const zhSize = async (what: string, selector: string) => {
    for (const size of await page.locator(selector).evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).fontSize)))) {
      if (size < 11) failures.push(`${what}: ${selector} at ${size}px under 11px`);
    }
  };
  // Small text that carries meaning: at least 4.5:1 (11.2).
  const contrast = async (what: string, selector: string) => {
    const ratio = await contrastOf(page.locator(selector).first());
    if (ratio < 4.5) failures.push(`${what}: ${selector}: contrast ${ratio.toFixed(2)} under 4.5`);
  };
  const setup = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()?.getMenuItemById('studio.setup')))).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
    await expect(page.getByTestId('studio-setup')).toBeVisible();
  };
  const start = async (run: string, audio: { output: string; input: string | null }) => {
    await app?.close().catch(() => undefined);
    const sessionDir = seedBundle(path.join(scratch, run), [
      { id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } },
      { id: 'trk_keys', name: 'Keys' },
    ]);
    app = await launchApp({ sessionDir, userData: path.join(scratch, `user-data-${run}`), languages: ['en-US'], audio, extraEngineArgs: ['--fake-outputs', '4'] });
    page = await app.firstWindow();
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  };
  await start('open', FAKE_INPUT);
  await setup();
  await expect(page.getByTestId('io-ports')).toBeVisible();
  await page.getByTestId('io-link-in-0').click();
  // Small text that carries meaning has at least 4.5:1 (11.2): the driver's
  // name, the channel count, the channel number and the headings.
  for (const selector of ['.studio-setup .prow .d', '.studio-setup .pcol-h > span:not(.r)', '.studio-setup .prow .n', '.studio-setup .pcol-h h3', '.studio-setup .pcol-h .r']) {
    const ratio = await contrastOf(page.locator(selector).first());
    if (ratio < 4.5) failures.push(`${selector}: contrast ${ratio.toFixed(2)} under 4.5`);
  }
  for (const next of LOCALES) {
    await locale(next);
    for (const size of SIZES) {
      await layOut(size);
      await check(`${next} ${size.width}x${size.height} (ports)`, PORTS);
      await names(`${next} ${size.width}x${size.height} (names)`, next !== 'pseudo');
      await inside(`${next} ${size.width}x${size.height} (ports)`, '[data-testid=studio-setup]');
    }
  }
  await locale('en');
  await page.getByTestId('setup-close').click();
  await expect(page.getByTestId('studio-setup')).toBeHidden();
  for (const next of LOCALES) {
    await locale(next);
    for (const size of SIZES) {
      const where = `${next} ${size.width}x${size.height}`;
      // The Inspector is in the left zone, collapsed under 1100 px.
      await layOut(size, ['left']);
      await page.getByTestId('track-header-trk_vox').locator('.name').click();
      await openSection(page, 'routing');
      await page.getByTestId('inspector-input').click();
      await expect(page.locator('.input-menu')).toBeVisible();
      await check(`${where} (Inspector's picker)`, MENU);
      await inside(`${where} (Inspector's picker)`, '.input-menu');
      await page.keyboard.press('Escape');
      await expect(page.locator('.input-menu')).toBeHidden();
      const racks = page.locator('[data-part="mixer-racks"]');
      if ((await racks.count()) > 0 && (await racks.isVisible())) {
        const routing = racks.getByTestId('rack-routing');
        if ((await routing.getAttribute('aria-pressed')) !== 'true') await routing.click();
        await expect(page.getByTestId('strip-input-trk_keys')).toBeVisible();
        await check(`${where} (In slot)`, SLOT);
        // The slot's In and Out labels and its port name: 4.5:1 and, in Chinese, 11 px.
        if (next.startsWith('zh')) await zhSize(`${where} (In slot)`, `${SLOT}, .strip .ins[data-rack=routing] > .slot > em + span`);
        await contrast(`${where} (In slot)`, SLOT);
        await page.getByTestId('strip-input-trk_keys').click();
        await expect(page.locator('.input-menu')).toBeVisible();
        await check(`${where} (In slot's picker)`, MENU);
        // The menu's Studio Setup hint.
        if (next.startsWith('zh')) await zhSize(`${where} (In slot's picker)`, '.input-menu .mi > span + span');
        await contrast(`${where} (In slot's picker)`, '.input-menu .mi > span + span');
        await inside(`${where} (In slot's picker)`, '.input-menu');
        await page.keyboard.press('Escape');
        await expect(page.locator('.input-menu')).toBeHidden();
      }
    }
  }
  // No input open: the In row opens Studio Setup and names the track's setting.
  await start('none', { output: 'fake', input: null });
  for (const next of LOCALES) {
    await locale(next);
    for (const size of SIZES) {
      await layOut(size, ['left']);
      await page.getByTestId('track-header-trk_vox').locator('.name').click();
      await openSection(page, 'routing');
      await expect(page.getByTestId('inspector-input')).toHaveClass(/unset/);
      await check(`${next} ${size.width}x${size.height} (no input)`, UNSET);
      // The MixConsole's In slot with no input open: its state at 4.5:1 and, in Chinese, 11 px.
      const racks = page.locator('[data-part="mixer-racks"]');
      if ((await racks.count()) > 0 && (await racks.isVisible())) {
        const routing = racks.getByTestId('rack-routing');
        if ((await routing.getAttribute('aria-pressed')) !== 'true') await routing.click();
        await expect(page.getByTestId('strip-input-trk_keys')).toHaveClass(/unset/);
        const unset = '.strip .ins[data-rack=routing] > .slot.unset > span';
        if (next.startsWith('zh')) await zhSize(`${next} ${size.width}x${size.height} (no input)`, unset);
        await contrast(`${next} ${size.width}x${size.height} (no input)`, unset);
      }
      for (const entry of next === 'pseudo' ? await overflowing(SET_TO) : [...(await overflowing(SET_TO)), ...(await wrapped(SET_TO))]) failures.push(`${next} ${size.width}x${size.height} (the track's setting): ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-media-meter (UI redesign 11.1): the Media tab's tool row, head,
// rows and footer, the import options dialog, the meter options menu and the
// DSP panel, in every locale at either window size, at the right zone's
// default and minimum width; Chinese small text at 11 px or more. A used and
// an unused file are listed, so a row's "Unused" (a state, never the part
// that is cut, 11.2) is measured, and the search field shows its whole
// placeholder.
test('the Media tab, the import options, the meter options and the DSP panel fit in every locale at either window size (m5c-ui-media-meter)', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-media-meter-'));
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_kick', trackId: 'trk_kick', at: 0 }]);
  seedUnusedMedia(scratch, sessionDir, 'med_pad', 'pad_swell.wav');
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], hook: true });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const separator = page.getByTestId('separator-right');
  // The controls fit in every locale; the header cells and the channel badge (not controls: a header
  // cell shortens with an ellipsis) fit in the three catalogs, the pseudo-locale aside.
  const MEDIA = '.media-tab .mtool .btn, .media-tab .mtool .seg button, .media-tab .mfoot .btn';
  const MEDIA_TEXT = '.media-tab .mhead > span, .media-tab .mrow .chn, .media-tab .mrow .unused';
  // The search field's placeholder is its label: shown whole, never "Sear".
  const placeholderCut = () =>
    page.evaluate(() => {
      const out: string[] = [];
      const context = document.createElement('canvas').getContext('2d')!;
      for (const input of document.querySelectorAll<HTMLInputElement>('.media-tab .mtool input')) {
        if (input.getClientRects().length === 0) continue;
        const style = getComputedStyle(input);
        // The longhands: the shorthand reads empty when a longhand has no shorthand value (canvas then measures 10px sans-serif).
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const needed = Math.ceil(context.measureText(input.placeholder).width);
        const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        if (needed > room) out.push(`input "${input.placeholder}" ${needed} > ${room}`);
      }
      return out;
    });
  const DIALOG = '.dlg h3, .dlg .btn, .dlg .radio label, .dlg .chkrow';
  // The Project menu's Import Audio Files... asks the shell's open dialog first: answered with two names
  // (the options dialog is closed with Escape, so nothing is read).
  await app.evaluate(({ dialog }, chosen) => {
    (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: chosen });
  }, [path.join(scratch, 'Kick Long Name.wav'), path.join(scratch, 'Snare.wav')]);
  const failures: string[] = [];
  for (const [size, locale] of SIZES.flatMap((s) => LOCALES.map((l) => [s, l] as const))) {
    if (locale === LOCALES[0]) await layOut(size, ['right']);
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    const at = (state: string) => `${locale} ${size.width}x${size.height} (${state})`;
    await page.getByTestId('tab-right-media').click();
    await page.getByTestId('media-row-med_seed').click();
    await expect(page.getByTestId('media-row-med_pad').locator('.unused')).toBeVisible();
    for (const edge of ['Enter', 'Home']) {
      await separator.focus();
      await page.keyboard.press(edge);
      for (const entry of await overflowing(locale === 'pseudo' ? MEDIA : `${MEDIA}, ${MEDIA_TEXT}`)) failures.push(`${at(`media ${edge}`)}: ${entry}`);
      if (locale !== 'pseudo') for (const entry of await placeholderCut()) failures.push(`${at(`media ${edge}`)}: ${entry}`);
      for (const entry of await wrapped('.media-tab .mfoot .btn, .media-tab .mhead > span, .media-tab .mtool .btn')) failures.push(`${at(`media ${edge}`)}: ${entry}`);
    }
    if (locale.startsWith('zh')) {
      const small = await page.locator('.media-tab .mrow .chn').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      if (small < 11) failures.push(`${at('media')}: the channel badge is ${small} px`);
    }
    await expect(async () => {
      await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('media.import')?.click());
      await expect(page.getByTestId('import-dialog')).toBeVisible({ timeout: 1_000 });
    }).toPass();
    for (const entry of await overflowing(DIALOG)) failures.push(`${at('import options')}: ${entry}`);
    for (const entry of await wrapped('.dlg .btn, .dlg h3')) failures.push(`${at('import options')}: ${entry}`);
    await page.keyboard.press('Escape');
    await page.getByTestId('tab-right-meter').click();
    await page.getByTestId('meter-options').click();
    for (const entry of await overflowing('[data-testid="meter-options-menu"] .mi, [data-testid="meter-options-menu"] .mh')) failures.push(`${at('meter options')}: ${entry}`);
    await page.keyboard.press('Escape');
    // The DSP load is not shown under 1300 px, nor in the pseudo-locale's tight top bar at 1440 px.
    if (size.width > 1300 && locale !== 'pseudo') {
      await page.locator('[data-part="dsp-load"]').click();
      await expect(page.getByTestId('dsp-panel')).toBeVisible();
      for (const entry of await overflowing('.menu.dsp .r > span, .menu.dsp .mh, .menu.dsp .btn')) failures.push(`${at('DSP panel')}: ${entry}`);
      for (const entry of await wrapped('.menu.dsp .r > span, .menu.dsp .mh, .menu.dsp .btn')) failures.push(`${at('DSP panel')}: ${entry}`);
      await page.keyboard.press('Escape');
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-clips-automation (UI redesign 11.1; event-display-a, automation-a):
// the clip's menu, the menu of empty space, the info line with its fades and
// its tip, the lane headers and the add row at the default and at the
// smallest track list width, and W's menu, in every locale at both sizes.
// A lane header's name gives way first (an ellipsis), then the point count;
// R, the close button and the value never shrink.
test('the event display\'s menus, the info line with its tip, the lane headers, the add row and W\'s menu fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-clips-automation-'));
  const sessionDir = seedBundle(scratch, TRACKS, [{ id: 'clp_fit', trackId: 'trk_kick', at: 0.25 }]);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const engine = await engineClient(page);
  await engine.call('command.execute', {
    commands: [
      { op: 'clip.set_fade', clipId: 'clp_fit', fadeIn: { length: '2400', curve: 'linear' }, fadeOut: { length: '2400', curve: 'equal_power' } },
      { op: 'automation.add_lane', laneId: 'lane_fit', target: { ref: 'track:trk_kick', param: 'gain' }, points: [{ position: '0', value: -3000 }, { position: '24000', value: -6000 }] },
    ],
  });
  engine.close();
  const clip = await page.evaluate(async () => {
    const hooks = (window as unknown as { __siannTimeline?: { clips(): Array<{ clipId: string; x: number; y: number; width: number; height: number }> } }).__siannTimeline;
    if (!hooks) throw new Error('window.__siannTimeline is missing (SIANN_SHELL_TEST=1)');
    for (let i = 0; i < 200; i += 1) {
      const found = hooks.clips().find((c) => c.clipId === 'clp_fit');
      if (found) return found;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  });
  expect(clip).not.toBeNull();
  await page.getByTestId('track-lanes-trk_kick').click();
  await expect(page.locator('.lane-head')).toHaveCount(2);
  const failures: string[] = [];
  const LANES = '.lane-head .param, .lane-head .l2, .lane-head .l2 > span, .lane-head .msr, .lane-head .x, .lane-add';
  const INFO = '[data-testid=info-line] .f, [data-testid=info-line] .tip, [data-testid=info-line] .curve';
  const lanesInside = () =>
    page.evaluate(() => {
      const out: string[] = [];
      for (const head of document.querySelectorAll<HTMLElement>('.lane-head')) {
        const box = head.getBoundingClientRect();
        for (const part of head.querySelectorAll<HTMLElement>('.msr, .x, .l2 b')) {
          const r = part.getBoundingClientRect();
          if (r.width === 0) out.push(`${part.className} has no width`);
          if (r.right > box.right + 0.5) out.push(`${part.className} "${part.textContent}" past the header's right edge`);
          if (part.scrollWidth > part.clientWidth) out.push(`${part.className} "${part.textContent}" shrank`);
        }
      }
      return out;
    });
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      const what = `${locale} ${size.width}x${size.height}`;
      await layOut(size, size.width < 1100 ? ['left', 'lower'] : []);
      const canvas = (await page.getByTestId('timeline-canvas').boundingBox())!;
      // The info line of the selected clip, with its fades and its tip.
      await page.mouse.click(canvas.x + clip!.x + clip!.width / 2, canvas.y + clip!.y + clip!.height / 2);
      await expect(page.getByTestId('info-line')).toHaveAttribute('data-clip', 'clp_fit');
      // The fields and the curve buttons stay whole; the tip gives way first (event-display-a), so it may shorten.
      for (const entry of await overflowing(INFO.replace(', [data-testid=info-line] .tip', ''))) failures.push(`${what} (info line): ${entry}`);
      for (const entry of await wrapped(INFO)) failures.push(`${what} (info line): ${entry}`);
      // At the default window with every zone open the tip is whole in the three languages, beside both curve buttons
      // (a tip cut to "Underlined values can b..." says nothing); it may shorten in the pseudo-locale and at 1024 px.
      // The tip is whole or not there: never cut to an ellipsis ("Underlined values can b..." says nothing). With both
      // fades' curve buttons the English line has no room for it at 1440 px, so it is left out; the Chinese ones hold it.
      await expect(page.locator('[data-testid=info-line] .curve')).toHaveCount(2);
      const tip = await page.locator('[data-testid=info-line] .tip').evaluate(async (el) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { shown: getComputedStyle(el).visibility !== 'hidden', cut: el.scrollWidth > el.clientWidth, text: el.textContent };
      });
      if (tip.shown && tip.cut) failures.push(`${what} (info line): the tip "${tip.text}" is shown cut`);
      if (!tip.shown && !tip.cut) failures.push(`${what} (info line): the tip "${tip.text}" has room and is hidden`);
      if (size.width >= 1440 && locale.startsWith('zh') && !tip.shown) failures.push(`${what} (info line): the tip is not shown`);
      // The clip's menu.
      await page.mouse.click(canvas.x + clip!.x + clip!.width / 2, canvas.y + clip!.y + clip!.height / 2, { button: 'right' });
      await expect(page.getByTestId('clip-menu')).toBeVisible();
      for (const entry of await overflowing(MENU_TEXT('clip-menu'))) failures.push(`${what} (clip menu): ${entry}`);
      for (const entry of await wrapped(MENU_TEXT('clip-menu'))) failures.push(`${what} (clip menu): ${entry}`);
      await page.keyboard.press('Escape');
      // The menu of empty space: the clip's lane beside the clip (below it are the open automation rows, which open none).
      const spaceX = clip!.x + clip!.width + 30 < canvas.width ? clip!.x + clip!.width + 20 : clip!.x - 20;
      await page.mouse.click(canvas.x + spaceX, canvas.y + clip!.y + clip!.height / 2, { button: 'right' });
      await expect(page.getByTestId('event-display-menu')).toBeVisible();
      for (const entry of await overflowing(MENU_TEXT('event-display-menu'))) failures.push(`${what} (empty space menu): ${entry}`);
      for (const entry of await wrapped(MENU_TEXT('event-display-menu'))) failures.push(`${what} (empty space menu): ${entry}`);
      await page.keyboard.press('Escape');
      // W's menu.
      await page.getByTestId('track-write-trk_kick').click({ button: 'right' });
      await expect(page.getByTestId('write-menu')).toBeVisible();
      for (const entry of await overflowing(MENU_TEXT('write-menu'))) failures.push(`${what} (W menu): ${entry}`);
      await page.keyboard.press('Escape');
      // The lane headers and the add row, at the default and the smallest track list width.
      for (const edge of ['default', 'min'] as const) {
        if (edge === 'min') {
          await page.getByTestId('separator-tracklist').focus();
          await page.keyboard.press('Home');
        }
        for (const entry of await lanesInside()) failures.push(`${what} ${edge} (lane head): ${entry}`);
        for (const entry of await wrapped(LANES)) failures.push(`${what} ${edge} (lane head): ${entry}`);
        if (edge === 'default') for (const entry of await overflowing('.lane-add, .lane-head .msr, .lane-head .x')) failures.push(`${what} (lane head): ${entry}`);
      }
      // 11.1, "Styles": Chinese text in .l2, .lane-add and the info line's .tip
      // is at least 11 px; the close button keeps 4.5 to 1 (--tx-hint, not --tx-3).
      if (locale.startsWith('zh')) {
        const small = await page.locator('.lane-head .l2, .lane-head .l2 > span, .lane-add, .lane-add > span, [data-testid=info-line] .tip').evaluateAll((els) =>
          els.filter((el) => el.getClientRects().length > 0).map((el) => ({ what: `${el.className} "${(el.textContent ?? '').trim().slice(0, 16)}"`, px: parseFloat(getComputedStyle(el).fontSize) })),
        );
        for (const entry of small) if (entry.px < 11) failures.push(`${what} (lane head): ${entry.what} at ${entry.px}px under 11px`);
      }
      const close = await contrastOf(page.locator('.lane-head .x').first());
      if (close < 4.5) failures.push(`${what} (lane head): the close button's contrast ${close.toFixed(2)} under 4.5`);
      await page.getByTestId('separator-tracklist').focus();
      await page.keyboard.press('Enter');
    }
  }
  expect(failures).toEqual([]);
});

// m5c-ui-channel-inspector (UI redesign 11.1 "The Channel zone and the
// Inspector", 11.2): the Inspector's heads with their summaries, the empty
// state and the Channel zone's head, section titles, empty slots and send
// values fit in every locale at either window size. A head is one line: its
// title whole, the name part of a summary shortened with an ellipsis (its
// whole text in the tooltip), a count never shortened; the Channel zone's
// text stays inside its 148 px. Chinese text of the module is at least 11 px.
// The Inspector's send slot shows its value whole with its unit, as
// inspector-a's "-12.0 dB" (11.1 (h)): inside the slot at the zone's 216 px and
// at its narrowest, on one line, the bus's name giving way to it.
test('the Inspector\'s heads, summaries and empty state and the Channel zone fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-channel-'));
  const sessionDir = seedBundle(scratch, TRACKS);
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await resize(SIZES[0]!);
  const engine = await engineClient(page);
  await engine.call('command.execute', { commands: [
    { op: 'bus.add', busId: 'bus_fit', name: 'Reverb Plate Long Tail' },
    { op: 'send.add', sendId: 'snd_fit', trackId: 'trk_voxlead', busId: 'bus_fit', levelMilliDb: -12000, pre: true },
    { op: 'track.set_notes', trackId: 'trk_voxlead', notes: 'Double the chorus vocal at bar 17 and keep the breath before the bridge.' },
  ] });
  engine.close();
  const HEADS = '[data-zone=left] .sec-h, [data-zone=left] .sum.count, [data-zone=left] .i-empty button, [data-zone=left] .i-empty kbd, [data-zone=left] .i-empty dt';
  const CHANNEL = '.channel-zone .zh .ch, .channel-zone .sec-h, .channel-zone .slot.empty, .channel-zone .send-slot .v, .channel-zone .btns';
  const failures: string[] = [];
  // The empty state first: nothing selected yet.
  await expect(page.locator('.i-empty')).toHaveCount(1);
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size, ['left']);
      for (const entry of await overflowing(HEADS)) failures.push(`${locale} ${size.width}x${size.height} (empty): ${entry}`);
      for (const entry of await wrapped('[data-zone=left] .i-empty button, [data-zone=left] .i-empty dt, [data-zone=left] .i-empty li > span')) failures.push(`${locale} ${size.width}x${size.height} (empty): ${entry}`);
    }
  }
  await page.getByTestId('track-header-trk_voxlead').locator('.name').click();
  for (const locale of LOCALES) {
    await page.evaluate((next) => window.__siannLocale!.setLocale(next as never), locale);
    await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
    for (const size of SIZES) {
      await layOut(size, ['left', 'channel']);
      for (const entry of await overflowing(`${HEADS}, ${CHANNEL}`)) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      for (const entry of await wrapped('[data-zone=left] .sec-h, .channel-zone .sec-h, .channel-zone .slot.empty')) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      // A summary that is a name shortens inside the head with its whole text in the tooltip; the title is whole.
      const heads = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-zone=left] .sec-h')].map((head) => {
        const sum = head.querySelector<HTMLElement>('.sum');
        const range = document.createRange();
        const title = [...head.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
        let titleCut = false;
        if (title) {
          range.selectNodeContents(title);
          const r = range.getBoundingClientRect();
          titleCut = r.right > head.getBoundingClientRect().right + 0.5 || (sum !== null && sum.getClientRects().length > 0 && r.right > sum.getBoundingClientRect().left + 0.5);
        }
        const cut = sum !== null && sum.scrollWidth > sum.clientWidth;
        return { head: head.dataset.testid ?? '', titleCut, cut, count: sum?.classList.contains('count') ?? false, tip: sum?.title ?? '', text: sum?.textContent ?? '' };
      }));
      for (const h of heads) {
        if (h.titleCut) failures.push(`${locale} ${size.width}x${size.height}: ${h.head} title cut`);
        if (h.cut && h.count) failures.push(`${locale} ${size.width}x${size.height}: ${h.head} count cut`);
        if (h.cut && h.tip !== h.text) failures.push(`${locale} ${size.width}x${size.height}: ${h.head} shortened without its tooltip`);
      }
      // The Inspector's send: "Pre -12.0 dB" whole inside its slot, the name shortened beside it.
      const sent = await page.getByTestId('islot-send-snd_fit').evaluate((slot) => {
        const value = slot.querySelector<HTMLElement>('.v')!;
        const name = slot.querySelector<HTMLElement>('.islot-name')!;
        const box = slot.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(slot).paddingRight);
        const v = value.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(value);
        return {
          text: value.textContent ?? '',
          zone: document.querySelector('[data-zone=left]')!.getBoundingClientRect().width,
          // The pre mark and the figures differ in face and size, so their boxes' tops differ on one
          // line: a second line is a box that starts at or under the first one's bottom.
          lines: [...range.getClientRects()].some((r, _, all) => r.width > 0 && r.top >= all[0]!.bottom - 0.5) ? 2 : 1,
          cut: value.scrollWidth > value.clientWidth,
          inside: v.left >= box.left - 0.5 && v.right <= box.right - pad + 0.5,
          over: name.getBoundingClientRect().right > v.left + 0.5,
          name: name.getBoundingClientRect().width,
          pre: parseFloat(getComputedStyle(value.querySelector('.pre')!).fontSize),
        };
      });
      const where = `${locale} ${size.width}x${size.height}: the Inspector's send value "${sent.text}" in a ${sent.zone.toFixed(0)} px zone`;
      if (!/^\S+ -12\.0 dB$/.test(sent.text)) failures.push(`${where} is not the pre mark, a space and "-12.0 dB"`);
      if (sent.zone > 216.5) failures.push(`${where}: the zone is wider than its 216 px`);
      if (sent.lines !== 1) failures.push(`${where} is on ${sent.lines} lines`);
      if (sent.cut || !sent.inside) failures.push(`${where} is cut or leaves its slot`);
      if (sent.over) failures.push(`${where} is under the bus's name`);
      if (locale !== 'pseudo' && sent.name < 40) failures.push(`${where} leaves the name ${sent.name.toFixed(1)} px`);
      if (locale.startsWith('zh') && sent.pre < 11) failures.push(`${where}: the pre mark is ${sent.pre} px`);
      // Chinese text of the module is at least 11 px.
      if (locale.startsWith('zh')) {
        const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-zone=left] .sec-h, [data-zone=left] .sum, [data-zone=left] .hint, [data-zone=left] .i-name small, .channel-zone .zh, .channel-zone .sec-h, .channel-zone .slot.empty, .channel-zone .kv, .channel-zone .kv > .slot.route, .channel-zone .panrow, .channel-zone .panrow > .lab, .channel-zone .readout, .channel-zone .readout > *, .channel-zone .nametag')]
          .filter((el) => el.getClientRects().length > 0 && parseFloat(getComputedStyle(el).fontSize) < 11)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className} ${getComputedStyle(el).fontSize}`));
        for (const entry of small) failures.push(`${locale} ${size.width}x${size.height}: under 11 px: ${entry}`);
      }
      // Small text that carries meaning has 4.5:1 (11.2): the zone's pan label,
      // peak value and scale labels (channel-a's --tx-label), the Inspector's
      // shut heads and its mono/stereo tag (inspector-a's --tx-2).
      for (const selector of ['.channel-zone .panrow > .lab', '.channel-zone .readout .pk', '.channel-zone .scale > span', '[data-zone=left] .sec.shut > .sec-h', '[data-zone=left] .i-name small']) {
        const all = await page.locator(selector).all();
        if (all.length === 0) failures.push(`${locale} ${size.width}x${size.height}: nothing to measure at ${selector}`);
        for (const one of all) {
          if (!(await one.isVisible())) continue;
          const ratio = await contrastOf(one);
          if (ratio < 4.5) failures.push(`${locale} ${size.width}x${size.height}: ${selector}: contrast ${ratio.toFixed(2)} under 4.5`);
        }
      }
      // The scale's labels are the strip's: --fs-micro (10 px) in --font-num.
      const scale = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.channel-zone .scale')].map((el) => parseFloat(getComputedStyle(el).fontSize)));
      if (scale.length === 0 || scale.some((px) => px < 10)) failures.push(`${locale} ${size.width}x${size.height}: the zone's scale labels are ${scale.join(', ')} px`);
      // The fader and the pan knob take a drag as the strip's do.
      const drag = await page.evaluate(() => (['.channel-zone .ftrack:ns-resize', '.channel-zone .knob:ew-resize'] as const).map((spec) => {
        const [selector, cursor] = spec.split(':') as [string, string];
        const el = document.querySelector<HTMLElement>(selector);
        if (!el) return `${selector}: absent`;
        const style = getComputedStyle(el);
        return style.cursor === cursor && style.touchAction === 'none' ? null : `${selector}: cursor ${style.cursor}, touch-action ${style.touchAction}`;
      }).filter((entry): entry is string => entry !== null));
      for (const entry of drag) failures.push(`${locale} ${size.width}x${size.height}: ${entry}`);
      // The Channel zone's text stays inside the zone.
      const inside = await page.evaluate(() => {
        const zone = document.querySelector('[data-zone=channel]')?.getBoundingClientRect();
        if (!zone) return true;
        return [...document.querySelectorAll<HTMLElement>('.channel-zone .zh *, .channel-zone .sec-h *, .channel-zone .btns > *, .channel-zone .readout > *')].every((el) => {
          const r = el.getBoundingClientRect();
          return r.width === 0 || (r.left >= zone.left - 0.5 && r.right <= zone.right + 0.5);
        });
      });
      if (!inside) failures.push(`${locale} ${size.width}x${size.height}: a part leaves the Channel zone`);
      // Routing's labels (In, Out) are whole inside channel-a's 30 px label column, on one line.
      const labels = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.channel-zone .kv')].map((row) => {
        const label = [...row.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
        const slot = row.querySelector<HTMLElement>(':scope > .slot.route');
        if (!label || !slot) return `${row.textContent}: no label or no slot`;
        const range = document.createRange();
        range.selectNodeContents(label);
        const r = range.getBoundingClientRect();
        if (range.getClientRects().length > 1) return `${label.textContent}: wrapped`;
        return r.right > slot.getBoundingClientRect().left + 0.5 ? `${label.textContent}: runs into the slot` : null;
      }).filter((entry): entry is string => entry !== null));
      for (const entry of labels) failures.push(`${locale} ${size.width}x${size.height}: Routing label ${entry}`);
    }
  }
  expect(failures).toEqual([]);
});


// m5c-ui-feedback-window, fix round 1 (UI redesign 11.1 "Contrast and size",
// 11.2; acceptance 3's e2e sample): in the fidelity session at 1440x900, with
// every zone shown, the window's text that carries meaning reads at 4.5:1 or
// more on what it is drawn on, and its Chinese text is at least 11 px. Left
// out, as 11.1 lets them: what is disabled, a display value's separators and
// an empty locator's dash (decoration), an empty insert slot's +, a strip's
// name tag (on the track's colour, which the computed styles do not see), a
// muted track's header and strip (the mute's dimming is its signal), and the
// shared .msr rule of M, S, R and e, which shell.css never restates. The
// sample names the rows the review measured, so the scan is never empty.
test('the window\'s meaningful text reads at 4.5:1 and its Chinese text at 11 px or more (an e2e sample, en and zh-TW)', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-contrast-'));
  const sessionDir = prepareBundle(scratch);
  const SAMPLE = ['.lcd .lbl', '[data-testid=track-count]', '.th .idx', '.th .r2 .pan', '.zone-lower .tabs .tab:not(.on)', '.zone-right .p-head .tab:not(.on)', '.statusbar .devseg', '[data-part=status-xruns]', '.z-head .k', '.zone-lower .tabs kbd'];
  const failures: string[] = [];
  for (const language of ['zh-TW', 'en-US']) {
    await app?.close().catch(() => undefined);
    app = await launchApp({ sessionDir, userData: path.join(scratch, `user-data-${language}`), languages: [language] });
    page = await app.firstWindow();
    await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
    await layOut(SIZES[0]!, ['left', 'lower', 'right']);
    await expect(page.getByTestId('xruns')).toBeVisible();
    for (const selector of SAMPLE) await expect(page.locator(selector).first(), selector).toBeVisible();
    const found = await page.evaluate((sample) => {
      type Rgba = [number, number, number, number];
      const parse = (value: string): Rgba => {
        if (value === 'transparent') return [0, 0, 0, 0];
        const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
        return [(r / 255) * a, (g / 255) * a, (b / 255) * a, a];
      };
      const over = (src: Rgba, dst: Rgba): Rgba => src.map((c, i) => c + dst[i]! * (1 - src[3])) as Rgba;
      const fade = (c: Rgba, o: number): Rgba => c.map((v) => v * o) as Rgba;
      const ratio = (el: Element) => {
        const chain: Element[] = [];
        for (let at: Element | null = el; at; at = at.parentElement) chain.push(at);
        const drawn = (withText: boolean): Rgba => {
          let inside: Rgba = withText ? parse(getComputedStyle(el).color) : [0, 0, 0, 0];
          for (const at of chain) {
            const style = getComputedStyle(at);
            inside = fade(over(inside, parse(style.backgroundColor)), Number(style.opacity));
          }
          return over(inside, [1, 1, 1, 1]);
        };
        const luminance = ([r, g, b]: Rgba) => {
          const [lr, lg, lb] = [r, g, b].map((s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
          return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
        };
        const [a, b] = [luminance(drawn(true)), luminance(drawn(false))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      const EXEMPT = '[disabled], [aria-disabled="true"], .lcd .val > em, .lcd .loc > em, .slot.empty, .nametag, .th.muted, .strip.muted, .msr';
      const out: string[] = [];
      const sampled = new Set<string>();
      for (const el of document.querySelectorAll('body *')) {
        const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim();
        if (!text || el.getClientRects().length === 0 || el.closest(EXEMPT)) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.bottom < 0 || box.top > window.innerHeight || box.right < 0 || box.left > window.innerWidth) continue;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden') continue;
        for (const selector of sample) if (el.matches(selector)) sampled.add(selector);
        const name = `${el.tagName.toLowerCase()}${(el as HTMLElement).dataset.testid ? `[data-testid=${(el as HTMLElement).dataset.testid}]` : ''}.${String(el.className).trim().split(/\s+/).join('.')} "${text.slice(0, 24)}"`;
        const contrast = ratio(el);
        if (contrast < 4.5) out.push(`${name}: contrast ${contrast.toFixed(2)} under 4.5`);
        if (/[\u3400-\u9fff]/.test(text) && parseFloat(style.fontSize) < 11) out.push(`${name}: ${style.fontSize} under 11px`);
      }
      for (const selector of sample) if (!sampled.has(selector)) out.push(`the sample ${selector} was not measured`);
      return out;
    }, SAMPLE);
    for (const entry of found) failures.push(`${language}: ${entry}`);
  }
  expect(failures).toEqual([]);
});

// m5c-ui-feedback-window, fix round 1 (UI redesign 11.1 "Messages", "The
// disconnect banner", "What is asked", "The status bar and About"; agent
// rules, test matrix rule 3): the feature's controls fit in en, zh-Hant,
// zh-Hans and the pseudo-locale at 1440x900 and 1024x700: Recent messages,
// About with its rows and its language select, the disconnect banner (its
// title, sentence, Retry now and Details), the close question while
// recording and the missing project's question. On the way, the user path of
// closing a project while it records: Enter on Stop and close does nothing,
// Escape keeps recording, Stop and close stops it and closes the project.
test('Recent messages, About, the disconnect banner, the close question while recording and the missing project fit in every locale at either window size', async () => {
  test.setTimeout(480_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-feedback-'));
  const sessionDir = seedBundle(path.join(scratch, 'run'), [
    { id: 'trk_vox', name: 'Vox Lead', input: { port: 0, channels: 1 } },
    { id: 'trk_keys', name: 'Keys' },
  ]);
  const userData = path.join(scratch, 'user-data');
  fs.mkdirSync(userData, { recursive: true });
  // A recent project whose folder is gone, for the missing project's question.
  fs.writeFileSync(path.join(userData, 'recent-projects.json'), JSON.stringify({ schema: 'siann.recent.v2', recent: [{ path: path.join(scratch, 'Gone', 'Gone Song.siann'), openedAt: null }] }));
  // A long wait before the shell starts a stopped engine again, so the banner's countdown holds still.
  app = await launchApp({ sessionDir, userData, languages: ['en-US'], audio: FAKE_INPUT, backoffMs: 600_000 });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const failures: string[] = [];
  const locale = async (next: string) => {
    await page.evaluate((to) => window.__siannLocale!.setLocale(to as never), next);
    await expect(page.locator('html')).toHaveAttribute('data-locale', next);
  };
  const check = async (what: string, fits: string, lines: string) => {
    for (const next of LOCALES) {
      await locale(next);
      for (const size of SIZES) {
        await layOut(size);
        for (const entry of [...(await overflowing(fits)), ...(await wrapped(lines))]) failures.push(`${what} ${next} ${size.width}x${size.height}: ${entry}`);
        // Nothing of it leaves the window.
        const out = await page.locator(fits).evaluateAll((els) =>
          els.filter((el) => el.getClientRects().length > 0).flatMap((el) => {
            const r = el.getBoundingClientRect();
            return r.left < -0.5 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5 ? [`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" leaves the window`] : [];
          }),
        );
        for (const entry of out) failures.push(`${what} ${next} ${size.width}x${size.height}: ${entry}`);
      }
    }
    await locale('en');
    await layOut(SIZES[0]!);
  };

  // Recent messages, with a message of each kind and a detail.
  await page.evaluate(({ removed, error, detail }) => {
    const toasts = (window as unknown as { __siannToasts: { push(m: string, reword?: undefined, options?: { kind?: string; detail?: string }): number } }).__siannToasts;
    toasts.push(removed, undefined, { kind: 'done' });
    toasts.push(error, undefined, { kind: 'error', detail });
  }, { removed: translator('en')('removed.tracks', { count: 2 }), error: translator('en')('toast.engineBackMoved'), detail: 'invalid_state' });
  await page.getByTestId('messages-button').click();
  await expect(page.getByTestId('message-list')).toBeVisible();
  await check('Recent messages', '.message-list, .message-list .mh', '.message-list .mh, .message-list .mi > small');
  // Escape closes it, whatever has the focus (fix round 2: the focus stays on the Messages button).
  await page.getByTestId('messages-button').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('message-list')).toHaveCount(0);

  // The messages clear the event display's zoom control (fix round 2): no
  // message's box meets the zoomer's, in any locale at either size.
  await page.evaluate(({ removed, undo }) => {
    type Options = { kind?: string; action?: { label(locale: string): string; run(): void } };
    const toasts = (window as unknown as { __siannToasts: { push(m: string, reword?: undefined, options?: Options): number } }).__siannToasts;
    toasts.push(removed, undefined, { kind: 'error', action: { label: () => undo, run: () => undefined } });
  }, { removed: translator('en')('removed.tracks', { count: 2 }), undo: translator('en')('toast.undo') });
  await expect(page.locator('.zone-project .zoomer')).toBeVisible();
  // Measured at rest: a message slides in from below (1.6).
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.toast')].flatMap((el) => el.getAnimations()).filter((a) => a.playState === 'running').length)).toBe(0);
  for (const next of LOCALES) {
    await locale(next);
    for (const size of SIZES) {
      await layOut(size);
      const met = await page.evaluate(() => {
        const zoomer = document.querySelector('.zone-project .zoomer')!.getBoundingClientRect();
        const toasts = [...document.querySelectorAll<HTMLElement>('.toasts .toast')].filter((el) => el.getClientRects().length > 0);
        if (toasts.length === 0) return ['no message shown'];
        return toasts.flatMap((el) => {
          const r = el.getBoundingClientRect();
          const meets = r.left < zoomer.right && r.right > zoomer.left && r.top < zoomer.bottom && r.bottom > zoomer.top;
          return meets ? [`the message "${(el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)} meets the zoomer ${Math.round(zoomer.left)},${Math.round(zoomer.top)}..${Math.round(zoomer.right)},${Math.round(zoomer.bottom)}`] : [];
        });
      });
      for (const entry of met) failures.push(`the messages and the zoomer ${next} ${size.width}x${size.height}: ${entry}`);
    }
  }
  await locale('en');
  await layOut(SIZES[0]!);
  while ((await page.getByTestId('toast').count()) > 0) await page.getByTestId('toast-close').first().click();

  // About: the version, the engine with its short commit, the licence, the source, the language select; then the diagnostics, opened.
  await page.getByTestId('about').click();
  await expect(page.getByTestId('about-panel')).toBeVisible();
  await check('About', '.about-panel h3, .about-panel .kv2 > span, .about-panel .kv2 > b, .about-panel select, .about-panel .about-diag > summary, .about-panel .ft .btn', '.about-panel h3, .about-panel .kv2 > span, .about-panel .about-diag > summary, .about-panel .ft .btn');
  await page.locator('.about-panel .about-diag > summary').click();
  await expect(page.getByTestId('about-copy')).toBeVisible();
  await check('About\'s diagnostics', '.about-panel .about-diag .kv2 > span, .about-panel .about-diag .kv2 > b, .about-panel .about-diag .btn', '.about-panel .about-diag .kv2 > span, .about-panel .about-diag .btn');
  await page.locator('.about-panel .about-diag > summary').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('about-panel')).toBeHidden();

  // The disconnect banner: the engine stops; the shell waits before the next start.
  const pid = await app.evaluate(() => (globalThis as unknown as { __siannShell: { pid(): number | null } }).__siannShell.pid());
  process.kill(pid!);
  await expect(page.getByTestId('connection-banner')).toBeVisible();
  await expect(page.getByTestId('connection-banner-seconds')).toBeVisible();
  await check('the disconnect banner', '.shell-banner > .banner, .shell-banner > .banner .btn, [data-testid=connection-banner-title]', '.shell-banner > .banner .btn, [data-testid=connection-banner-title]');
  await page.getByTestId('connection-retry').click();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected', { timeout: 60_000 });
  await expect(page.getByTestId('connection-banner')).toHaveCount(0);

  // Closing while recording: the question, and its keys.
  await expect(page.getByTestId('track-record-trk_vox')).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('track-record-trk_vox').click();
  await expect(page.getByTestId('track-record-trk_vox')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  const closeProject = async () => {
    await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('project.close')?.enabled ?? false)).toBe(true);
    await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('project.close')!.click());
  };
  await closeProject();
  const leave = page.locator('dialog[open][data-testid="leave-dialog"]');
  await expect(leave).toBeVisible();
  // The mockup's question: the body names the track that records and, in b.mono, how long it has
  // recorded, in the language in use; Keep recording, the primary, comes first, then Stop and close.
  for (const [next, said] of [['en', /^Vox Lead has recorded \d+:\d\d\. Closing stops the recording first/], ['zh-Hant', /^Vox Lead 已經錄了 \d+:\d\d。關閉前會先停止/]] as const) {
    await locale(next);
    await expect(leave.locator('.bd p').first()).toHaveText(said);
    await expect(leave.locator('.bd p b.mono')).toHaveText(/^\d+:\d\d$/);
  }
  await locale('en');
  // The time is the recording's, and goes on while the question is up.
  await expect.poll(async () => Number((await leave.locator('.bd p b.mono').innerText()).split(':')[1]), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  expect(await leave.locator('.ft .btn').evaluateAll((buttons) => buttons.map((b) => `${b.getAttribute('data-testid')}:${b.className}`))).toEqual(['leave-dialog-keep:btn primary', 'leave-dialog-stop:btn']);
  const [keepBox, stopBox] = [await leave.getByTestId('leave-dialog-keep').boundingBox(), await leave.getByTestId('leave-dialog-stop').boundingBox()];
  expect(keepBox!.x).toBeLessThan(stopBox!.x);
  // Keep recording is the default and has the focus; Stop and close cannot be undone.
  await expect(leave.getByTestId('leave-dialog-keep')).toBeFocused();
  await expect(leave.getByTestId('leave-dialog-stop')).toHaveAttribute('data-unsafe', 'true');
  await check('the close question', 'dialog[open].dlg.ask h3, dialog[open].dlg.ask .ft .btn', 'dialog[open].dlg.ask .ft .btn');
  // Enter on Stop and close does nothing: the question stays and the recording goes on.
  await leave.getByTestId('leave-dialog-stop').focus();
  await page.keyboard.press('Enter');
  await expect(leave).toBeVisible();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  // Escape is Keep recording.
  await page.keyboard.press('Escape');
  await expect(leave).toHaveCount(0);
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  // Stop and close, pressed: the recording stops, its take is kept, the project closes.
  await closeProject();
  await expect(leave).toBeVisible();
  await leave.getByTestId('leave-dialog-stop').click();
  await expect(page.getByTestId('start-view')).toBeVisible({ timeout: 30_000 });

  // The missing project's question, from Enter on its row.
  const missingRow = page.locator('[data-testid^="start-recent-"].missing').first();
  await missingRow.click();
  await page.keyboard.press('Enter');
  const missing = page.locator('dialog[open][data-testid="missing-project"]');
  await expect(missing).toBeVisible();
  await check('the missing project', 'dialog[open].dlg.ask h3, dialog[open].dlg.ask .ft .btn', 'dialog[open].dlg.ask .ft .btn');
  // As the arrange mockup's dialogs draw it (fix round 2): one row, Remove
  // from list at its start, Cancel beside Locate folder… at its end; no
  // button drawn as the start view's card. (The pseudo-locale's long words may
  // wrap the row, which the fit check above allows.)
  for (const next of ['en', 'zh-Hant', 'zh-Hans']) {
    await locale(next);
    const row = await missing.evaluate((dialog) => {
      const [remove, cancel, locate] = [0, 1, 2].map((i) => dialog.querySelector<HTMLElement>(`[data-testid="missing-project-${i}"]`)!.getBoundingClientRect());
      const ft = dialog.querySelector<HTMLElement>('.ft')!.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(dialog.querySelector('.ft')!).columnGap) || 0;
      const out: string[] = [];
      if (Math.abs(remove!.top - cancel!.top) > 1 || Math.abs(cancel!.top - locate!.top) > 1) out.push(`not one row: ${Math.round(remove!.top)}, ${Math.round(cancel!.top)}, ${Math.round(locate!.top)}`);
      if (remove!.width > ft.width / 2) out.push(`Remove from list is ${Math.round(remove!.width)} px wide`);
      if (cancel!.left - remove!.right < gap + 8) out.push('Cancel sits by Remove from list');
      if (locate!.left - cancel!.right > gap + 1) out.push(`Cancel is ${Math.round(locate!.left - cancel!.right)} px from Locate folder…`);
      return out;
    });
    for (const entry of row) failures.push(`the missing project ${next}: ${entry}`);
  }
  await locale('en');
  await missing.getByTestId('missing-project-1').click();
  await expect(missing).toHaveCount(0);
  expect(failures).toEqual([]);
});

// m6c-ui-master-channel (UI redesign 3.4, 6.3; 10.11, 28): the master's M and
// e, its insert slots (a slot whose plugin is not on this computer, with its
// word, and the empty "+") and the Channel zone on the master (its head, the
// Inserts section with "+ Insert", M, R and W) fit in en, zh-TW and zh-CN at
// 1440x900 and 1024x700: no control is wider inside than its box, no label
// wraps, the zone's parts stay inside it, and Chinese text is 11 px or more.
// A slot's plugin name ellipsises inside its box by design, so the check is on
// the controls, the word and the "+".
test('the master\'s M, e and insert slots and the Channel zone on the master fit in every locale at either window size', async () => {
  test.setTimeout(240_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-fit-master-'));
  const sessionDir = seedBundle(scratch, TRACKS, [], {
    commands: [{ op: 'plugin.insert', master: true, index: 0, slotId: 'slt_fit_master', descriptor: { format: 'clap', uid: 'org.example.lsp-limiter', name: 'LSP Limiter', path: path.join(scratch, 'gone', 'LSP Limiter.clap') }, stateBlob: null }],
  });
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  const master = page.getByTestId('mixer-strip-master');
  await expect(master.getByTestId('slot-slt_fit_master')).toBeVisible();
  const CONTROLS = '.strip.master .btns > .msr, .strip.master .slot.empty, .strip.master .slot .v, .channel-zone .zh > *, .channel-zone .sec-h > *, .channel-zone .slot.empty, .channel-zone .slot .v, .channel-zone .btns > .msr, .channel-zone .nametag';
  const failures: string[] = [];
  for (const size of SIZES) {
    await layOut(size, ['lower']);
    // The zone on the master, by its e.
    const e = page.getByTestId('strip-master-edit');
    if ((await e.getAttribute('aria-pressed')) !== 'true') await e.click();
    await expect(page.getByTestId('channel-mixer-strip-master')).toBeVisible();
    await expect(page.getByTestId('zone-channel')).toHaveAttribute('data-visible', 'true');
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
    for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
      const at = `${locale} ${size.width}x${size.height}`;
      await page.evaluate((next) => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale(next), locale);
      await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
      await expect(master.getByTestId('slot-slt_fit_master')).toHaveAttribute('data-words', 'missing');
      for (const entry of await overflowing(CONTROLS)) failures.push(`${at}: ${entry}`);
      for (const entry of await wrapped(CONTROLS)) failures.push(`${at}: ${entry}`);
      const report = await page.evaluate(() => {
        const out: string[] = [];
        const zone = document.querySelector('[data-zone=channel]')?.getBoundingClientRect();
        for (const el of document.querySelectorAll<HTMLElement>('.channel-zone .zh > *, .channel-zone .sec-h > *, .channel-zone .btns > *, .channel-zone .readout > *, .channel-zone .slot')) {
          const r = el.getBoundingClientRect();
          if (zone && r.width > 0 && (r.left < zone.left - 0.5 || r.right > zone.right + 0.5)) out.push(`${el.className || el.tagName.toLowerCase()} leaves the Channel zone`);
        }
        // M and e keep the strip's button box.
        for (const el of document.querySelectorAll<HTMLElement>('.strip.master [data-part-of=buttons] > *')) {
          const r = el.getBoundingClientRect();
          const strip = el.closest('.strip')!.getBoundingClientRect();
          if (r.left < strip.left - 0.5 || r.right > strip.right + 0.5) out.push(`${el.className} leaves the master strip`);
        }
        return out;
      });
      for (const entry of report) failures.push(`${at}: ${entry}`);
      if (locale !== 'en') {
        const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.strip.master .slot .v, .strip.master .slot.empty, .channel-zone .zh, .channel-zone .sec-h, .channel-zone .slot.empty, .channel-zone .slot .v, .channel-zone .nametag')]
          .filter((el) => el.getClientRects().length > 0 && (el.textContent ?? '').trim() !== '' && /\p{Script=Han}/u.test(el.textContent ?? '') && parseFloat(getComputedStyle(el).fontSize) < 11)
          .map((el) => `${el.className} "${(el.textContent ?? '').trim()}" ${getComputedStyle(el).fontSize}`));
        for (const entry of small) failures.push(`${at}: under 11 px: ${entry}`);
      }
    }
  }
  expect(failures).toEqual([]);
});

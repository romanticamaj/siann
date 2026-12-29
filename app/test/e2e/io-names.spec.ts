// Names, stereo pairs and levels of inputs and outputs (m5c-ui-io-names; UI
// redesign 11.1, "Names, pairs and levels"; UX review audio-setup, modules 2,
// 3 and 5), on the real engine with the fake device and four outputs
// (--fake-outputs 4):
//
// a. Studio Setup lists Fake In 1/2 with their levels and Fake Out 1..4 as
//    two linked pairs, the main mark on 1/2 and Test on each row;
// b. a rename, a link and the main output on 3/4 are kept across a restart:
//    after it the fields hold the names, the pair is linked and engine.status
//    plays the master on 3/4 (mainOutput.first 2); the document is untouched
//    (same revision and hash, no command.execute);
// c. levels are asked for only while something shows them: Studio Setup's
//    input rows, the Inspector's menu, the add-track panel's menu, the
//    MixConsole slot's menu and the record-path input card each send one
//    engine.input_meters true and one false; the Inspector's level row alone
//    sends none;
// d. the menu's keys and its width order (mono first on a mono track, stereo
//    first on a stereo one), the choice one track.set_input;
// e. with no input open the Inspector's In opens Studio Setup and the track
//    keeps its input;
// f. Test sends engine.test_tone with the row's first channel and width, and
//    is disabled while recording.
//
// Waits are condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient, type EngineClient } from './support/engine-client';
import { FAKE_INPUT, type AudioChoice } from './support/launch';
import { launchApp, openSection, seedBundle } from './support/seed';

interface Request {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

let scratch = '';
let sessionDir = '';
let app: ElectronApplication | undefined;
let page: Page;
let engine: EngineClient | undefined;

test.setTimeout(150_000);

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-io-names-'));
  sessionDir = seedBundle(scratch, [
    { id: 'trk_mono', name: 'Vox Lead' },
    { id: 'trk_st', name: 'Keys' },
  ]);
});

test.afterEach(async () => {
  engine?.close();
  engine = undefined;
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

// `kept`: the audio file the last run wrote stays as it is (names, pairs and the main pair in it).
// `hook`: the renderer's test hooks, the React commit count among them.
async function launch(audio: AudioChoice | null = FAKE_INPUT, kept = false, hook = false): Promise<void> {
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'], audio: kept ? undefined : audio, extraEngineArgs: ['--fake-outputs', '4'], hook });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  engine = await engineClient(page);
}

async function quit(): Promise<void> {
  engine?.close();
  engine = undefined;
  await app!.close();
  app = undefined;
}

async function sent(): Promise<Request[]> {
  return page.evaluate(() => window.__siannClient!.sent().map((r) => ({ method: r.method, params: { ...r.params } })));
}

const meters = async () => (await sent()).filter((r) => r.method === 'engine.input_meters').map((r) => r.params.enabled);

async function status(): Promise<Record<string, unknown>> {
  return (await engine!.call('engine.status')).device as Record<string, unknown>;
}

async function inputOpen(): Promise<void> {
  await expect.poll(async () => ((await status())?.input as unknown) ?? null, { timeout: 20_000 }).not.toBeNull();
}

async function openSetup(): Promise<void> {
  await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('studio.setup')?.label ?? null)).toBe(en['menu.studioSetup']);
  await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('studio.setup')!.click());
  await expect(page.getByTestId('studio-setup')).toBeVisible();
}

async function closeSetup(): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('studio-setup')).toBeHidden();
}

async function selectTrack(id: string): Promise<void> {
  const header = page.getByTestId(`track-header-${id}`);
  await header.locator('.name').click();
  await expect(header).toHaveAttribute('aria-selected', 'true');
}

async function focusProject(): Promise<void> {
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height - 10);
}

async function inspect(): Promise<{ revision: string; documentHash: string }> {
  const result = await engine!.call('session.inspect');
  return { revision: result.revision as string, documentHash: (result.documentHash as string) ?? '' };
}

test('a. Studio Setup lists the fake device\'s inputs with levels and its four outputs as two pairs, the main mark and Test', async () => {
  await launch();
  await inputOpen();
  await openSetup();
  const dialog = page.getByTestId('studio-setup');
  const inputs = dialog.locator('.pcol').nth(0);
  const outputs = dialog.locator('.pcol').nth(1);
  await expect(inputs.locator('.prow .d')).toHaveText(['Fake In 1', 'Fake In 2']);
  await expect(inputs.locator('.prow .lvl')).toHaveCount(2);
  await expect(outputs.locator('.prow .n')).toHaveText(['1/2', '3/4']);
  await expect(outputs.locator('.prow .d')).toHaveText(['Fake Out', 'Fake Out']);
  await expect(outputs.locator('.mainmark[aria-pressed=true]')).toHaveCount(1);
  await expect(page.getByTestId('io-main-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(outputs.locator('button.test')).toHaveCount(2);
  // The main output pair's field shows its whole default name, and keeps it in its tooltip.
  const field = page.getByTestId('io-name-out-0');
  await expect(field).toHaveAttribute('placeholder', 'Stereo Out 1/2');
  await expect(field).toHaveAttribute('title', 'Stereo Out 1/2');
  const room = await field.evaluate((el: HTMLInputElement) => {
    const style = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ctx.measureText(el.placeholder).width;
  });
  expect(room, 'the default name fits the main pair\'s field').toBeGreaterThanOrEqual(0);
});

test('b. a rename, a link and the main output on 3/4 are kept across a restart; the document is untouched', async () => {
  await launch();
  await inputOpen();
  const before = await inspect();
  const executed = (await sent()).filter((r) => r.method === 'command.execute').length;
  await openSetup();
  await page.getByTestId('io-name-in-0').fill('Vox mic');
  await page.getByTestId('io-name-in-0').press('Enter');
  await page.getByTestId('io-link-in-0').click();
  await expect(page.getByTestId('io-link-in-0')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('io-main-2').click();
  await expect.poll(async () => (await status()).mainOutput).toEqual({ first: 2, wanted: 2 });
  await expect(page.getByTestId('io-main-2')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('io-name-out-2').fill('Phones');
  await page.getByTestId('io-name-out-2').press('Tab');
  await closeSetup();
  expect(await inspect()).toEqual(before);
  expect((await sent()).filter((r) => r.method === 'command.execute').length).toBe(executed);

  await quit();
  await launch(FAKE_INPUT, true);
  await inputOpen();
  // The engine restarted with 1/2; the kept pair is sent once after the open.
  await expect.poll(async () => ((await status()).mainOutput as { first: number }).first, { timeout: 20_000 }).toBe(2);
  expect((await sent()).filter((r) => r.method === 'engine.set_main_output').map((r) => r.params)).toEqual([{ first: 2 }]);
  await openSetup();
  await expect(page.getByTestId('io-name-in-0')).toHaveValue('Vox mic');
  await expect(page.getByTestId('io-link-in-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('io-name-out-2')).toHaveValue('Phones');
  await expect(page.getByTestId('io-main-2')).toHaveAttribute('aria-pressed', 'true');
  // The names reach the Inspector's picker: Vox Lead's mono input 1 is the pair's left side.
  await closeSetup();
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 0, channels: 1 } }] });
  await selectTrack('trk_mono');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input-name')).toHaveText('Vox mic L');
});

test('c. levels are asked for while Studio Setup, a menu or the input card shows them, and never for the Inspector\'s row', async () => {
  await launch();
  await inputOpen();
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 0, channels: 1 } }] });
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: true });
  await selectTrack('trk_mono');
  // The Inspector's level row reads the armed track's own meter: nothing asked.
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input-level').locator('.lvl')).not.toHaveClass(/idle/);
  expect(await meters()).toEqual([]);

  await openSetup();
  await expect.poll(meters).toEqual([true]);
  await closeSetup();
  await expect.poll(meters).toEqual([true, false]);

  await page.getByTestId('inspector-input').click();
  await expect(page.locator('.input-menu')).toBeVisible();
  await expect.poll(meters).toEqual([true, false, true]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.input-menu')).toBeHidden();
  await expect.poll(meters).toEqual([true, false, true, false]);

  await focusProject();
  await page.keyboard.press('KeyT');
  await page.getByTestId('add-track-input').click();
  await expect(page.locator('.input-menu')).toBeVisible();
  await expect(page.getByTestId('add-track-panel')).toBeVisible();
  await expect.poll(meters).toEqual([true, false, true, false, true]);
  await page.keyboard.press('Escape');
  await expect.poll(meters).toEqual([true, false, true, false, true, false]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('add-track-panel')).toBeHidden();

  await page.locator('[data-part="mixer-racks"]').getByTestId('rack-routing').click();
  const slot = page.getByTestId('strip-input-trk_mono');
  await slot.click();
  await expect(page.locator('.input-menu')).toBeVisible();
  await expect.poll(meters).toEqual([true, false, true, false, true, false, true]);
  await page.keyboard.press('Escape');
  await expect.poll(meters).toEqual([true, false, true, false, true, false, true, false]);

  // The record path's input card: Keys has no input, so its record enable opens it.
  await page.getByTestId('track-record-trk_st').click({ force: true });
  await expect(page.getByTestId('record-card').getByRole('option').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('record-card').locator('.lvl').first()).toBeVisible();
  await expect.poll(meters).toEqual([true, false, true, false, true, false, true, false, true]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('record-card')).toBeHidden();
  await expect.poll(meters).toEqual([true, false, true, false, true, false, true, false, true, false]);
});

test('d. the menu\'s keys and width order; a choice is one track.set_input', async () => {
  await launch();
  await inputOpen();
  const options = page.locator('.input-menu [role=option]');
  // The add-track panel proposes a mono track: mono first; a stereo one: stereo first.
  await focusProject();
  await page.keyboard.press('KeyT');
  await page.getByTestId('add-track-input').click();
  await expect(options.locator('.pn')).toHaveText(['1', '2', '1/2', '']);
  await page.keyboard.press('Escape');
  await page.getByTestId('add-track-channels-2').click();
  await page.getByTestId('add-track-input').click();
  await expect(options.locator('.pn')).toHaveText(['1/2', '1', '2', '']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('add-track-panel')).toBeHidden();
  // A seeded track is stereo: in the Inspector stereo first; Down, Enter takes mono 1.
  await selectTrack('trk_st');
  await openSection(page, 'routing');
  await page.getByTestId('inspector-input').click();
  await expect(options.locator('.pn')).toHaveText(['1/2', '1', '2', '']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.input-menu')).toBeHidden();
  await expect.poll(async () => (await sent()).filter((r) => r.method === 'command.execute').map((r) => (r.params.commands as unknown[])[0]).at(-1)).toEqual({ op: 'track.set_input', trackId: 'trk_st', input: { port: 0, channels: 1 } });
  await expect(page.getByTestId('inspector-input')).toBeFocused();
});

test('e. with no input open In opens Studio Setup and the track keeps its input', async () => {
  await launch({ output: 'fake', input: null });
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 1, channels: 1 } }] });
  await selectTrack('trk_mono');
  await openSection(page, 'routing');
  const pick = page.getByTestId('inspector-input');
  await expect(pick).toHaveClass(/unset/);
  await expect(page.locator('[data-part="inspector-routing"] .mini').first()).toContainText('Input 2');
  await pick.click();
  await expect(page.getByTestId('studio-setup')).toBeVisible();
  await closeSetup();
  const track = ((await engine!.call('session.sync')).chunk as { tracks: Array<{ id: string; input?: unknown }> }).tracks.find((t) => t.id === 'trk_mono');
  expect(track?.input).toEqual({ port: 1, channels: 1 });
});

test('f. Test sends engine.test_tone with the row\'s first channel and width, and waits while recording', async () => {
  await launch();
  await inputOpen();
  await openSetup();
  await page.getByTestId('io-test-2').click();
  await expect.poll(async () => (await sent()).filter((r) => r.method === 'engine.test_tone').map((r) => r.params)).toEqual([{ first: 2, channels: 2 }]);
  await closeSetup();
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 0, channels: 1 } }] });
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: true });
  await page.getByTestId('transport-record').click();
  await expect(page.getByTestId('transport-record')).toHaveAttribute('aria-pressed', 'true');
  await openSetup();
  await expect(page.getByTestId('io-test-0')).toBeDisabled();
  await expect(page.getByTestId('io-test-0')).toHaveAttribute('title', en['io.recordingReason']);
});

test('g. the levels move with no React commit per frame, in Studio Setup and in the open menu', async () => {
  await launch(FAKE_INPUT, false, true);
  await inputOpen();
  const commits = () => page.evaluate(() => (window as unknown as { __siannCommits?: number }).__siannCommits ?? 0);
  await openSetup();
  await expect.poll(meters).toEqual([true]);
  let before = await commits();
  await page.waitForTimeout(1000);
  expect(await commits()).toBeLessThanOrEqual(before + 2);
  await closeSetup();
  await selectTrack('trk_mono');
  await openSection(page, 'routing');
  await page.getByTestId('inspector-input').click();
  await expect(page.locator('.input-menu')).toBeVisible();
  await expect.poll(meters).toEqual([true, false, true]);
  before = await commits();
  await page.waitForTimeout(1000);
  expect(await commits()).toBeLessThanOrEqual(before + 2);
});

// The Inspector's level row (track-io): the bar starts where In's picker
// starts, armed or not, and it is idle with no figure once the track is
// disarmed or another, unarmed track is selected (UI redesign 11.1, "Levels
// only while shown").
test('h. the Inspector\'s level row lines up with In\'s picker and clears its figure when the track is disarmed', async () => {
  await launch();
  await inputOpen();
  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 0, channels: 1 } }] });
  await selectTrack('trk_mono');
  await openSection(page, 'routing');
  const level = () => page.getByTestId('inspector-input-level');
  const lined = async () => {
    const pick = (await page.getByTestId('inspector-input').boundingBox())!;
    const bar = (await level().locator('.lvl').boundingBox())!;
    return Math.abs(bar.x - pick.x);
  };
  await expect(level().locator('.lvl')).toHaveClass(/idle/);
  expect(await lined()).toBeLessThanOrEqual(0.5);
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: true });
  await expect(level().locator('.lvl')).not.toHaveClass(/idle/);
  await expect(level().locator('small')).toHaveText(/\S/);
  expect(await lined()).toBeLessThanOrEqual(0.5);
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: false });
  await expect(level().locator('.lvl')).toHaveClass(/idle/);
  await expect(level().locator('small')).toHaveText('');
  expect(await lined()).toBeLessThanOrEqual(0.5);
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: true });
  await expect(level().locator('small')).toHaveText(/\S/);
  await selectTrack('trk_st');
  await expect(level().locator('.lvl')).toHaveClass(/idle/);
  await expect(level().locator('small')).toHaveText('');
});

// The colour zones of every level variant (the UX review's audio-setup
// mockup: a variant resizes the bar, and its gradient with it): the gradient
// of each bar is as wide as the bar, so a full bar ends in red at every size,
// and the Inspector's wider bar does not start over in green past 96 px. A
// linked input pair reads its second channel's own mono entry
// (protocol-engine-v0.md, engine.input_meters).
test('i. every level\'s gradient spans its own bar (Studio Setup, the main output, the menu, the Inspector), and a linked pair reads both channels', async () => {
  await launch();
  await inputOpen();
  const spans = (scope: ReturnType<Page['locator']>) =>
    scope.locator('.lvl').evaluateAll((els) =>
      els.map((el) => ({ cls: el.className, width: el.clientWidth, size: parseFloat(getComputedStyle(el.querySelector('i')!).backgroundSize) })),
    );
  const check = (found: Array<{ cls: string; width: number; size: number }>, count: number) => {
    expect(found.length).toBeGreaterThanOrEqual(count);
    for (const bar of found) expect(Math.abs(bar.size - bar.width), `${bar.cls}: gradient ${bar.size} px on a ${bar.width} px bar`).toBeLessThanOrEqual(0.5);
  };
  await openSetup();
  const dialog = page.getByTestId('studio-setup');
  await page.getByTestId('io-link-in-0').click();
  await expect(page.getByTestId('io-link-in-0')).toHaveAttribute('aria-pressed', 'true');
  const pair = dialog.locator('.pcol').nth(0).locator('.prow .lvl');
  await expect(pair).toHaveCount(1);
  await expect(pair).toHaveAttribute('data-ref', 'device_input:0');
  await expect(pair).toHaveAttribute('data-pair', 'device_input:1');
  await expect(dialog.locator('.lvl.short')).toHaveCount(1);
  check(await spans(dialog), 2);
  await closeSetup();

  await engine!.call('command.execute', { commands: [{ op: 'track.set_input', trackId: 'trk_mono', input: { port: 0, channels: 1 } }] });
  await engine!.call('record.arm', { trackId: 'trk_mono', armed: true });
  await selectTrack('trk_mono');
  await openSection(page, 'routing');
  await expect(page.getByTestId('inspector-input-level').locator('.lvl')).not.toHaveClass(/idle/);
  check(await spans(page.getByTestId('inspector-input-level')), 1);
  await page.getByTestId('inspector-input').click();
  const menu = page.locator('.input-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.lvl.two')).toHaveAttribute('data-pair', 'device_input:1');
  check(await spans(menu), 3);
  await page.keyboard.press('Escape');
});

const setLocale = async (locale: string): Promise<void> => {
  await page.evaluate((next) => (window as unknown as { __siannLocale: { setLocale(l: string): void } }).__siannLocale.setLocale(next), locale);
  await expect(page.locator('html')).toHaveAttribute('data-locale', locale);
};

test('j. a bus strip keeps the In slot\'s row empty, so its Out lines up with the tracks\' Out', async () => {
  await launch();
  await inputOpen();
  await engine!.call('command.execute', { commands: [{ op: 'bus.add', busId: 'bus_io', name: 'Delay' }] });
  await page.locator('[data-part="mixer-racks"]').getByTestId('rack-routing').click();
  await expect(page.getByTestId('strip-input-trk_mono')).toBeVisible();
  const track = page.getByTestId('mixer-strip-trk_mono').locator('.ins[data-rack="routing"]');
  const bus = page.getByTestId('mixer-strip-bus-bus_io').locator('.ins[data-rack="routing"]');
  for (const locale of ['en', 'zh-Hant']) {
    await setLocale(locale);
    const top = async (slot: ReturnType<Page['locator']>) => Math.round((await slot.boundingBox())!.y);
    const trackIn = await top(page.getByTestId('strip-input-trk_mono'));
    const trackOut = await top(track.locator('div.slot'));
    expect(trackOut, `${locale}: the track's Out is under its In`).toBeGreaterThan(trackIn);
    // The bus: an empty box on In's row, hidden from assistive technology and not focusable, then Out.
    const hold = bus.locator('.slot.hold');
    await expect(hold, locale).toHaveCount(1);
    await expect(hold).toHaveAttribute('aria-hidden', 'true');
    expect(await hold.evaluate((el) => ({ tag: el.tagName, text: el.textContent, tab: (el as HTMLElement).tabIndex, shown: getComputedStyle(el).visibility, role: el.getAttribute('role') }))).toEqual({ tag: 'DIV', text: '', tab: -1, shown: 'hidden', role: null });
    expect(await top(hold), `${locale}: the empty box is on In's row`).toBe(trackIn);
    expect(await top(bus.locator('.slot:not(.hold)')), `${locale}: the bus's Out is on the tracks' Out row`).toBe(trackOut);
  }
});

test('k. the record path\'s input card draws each option on one row, its level right of the name', async () => {
  await launch();
  await inputOpen();
  // Keys has no input, so its record enable opens the card.
  await page.getByTestId('track-record-trk_st').click({ force: true });
  const card = page.getByTestId('record-card');
  await expect(card.getByRole('option').first()).toBeVisible({ timeout: 15_000 });
  for (const locale of ['en', 'zh-Hant']) {
    await setLocale(locale);
    const rows = await card.getByRole('option').evaluateAll((els) =>
      els.map((el) => {
        const box = (part: Element) => {
          const r = part.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const [number, name, level] = Array.from(el.children);
        return { row: box(el), number: box(number!), name: box(name!), level: level?.classList.contains('lvl') ? box(level) : null, two: level?.classList.contains('two') ?? false };
      }),
    );
    expect(rows.length, locale).toBeGreaterThanOrEqual(3);
    for (const [i, r] of rows.entries()) {
      const at = `${locale}, option ${i}`;
      // The mockup's .menu [role=option]: 24 px high, 26px 1fr auto, the .lvl 56x4 (two bars: 9) at the right end.
      expect(r.row.height, `${at}: one row`).toBe(24);
      expect(r.level, `${at}: a level`).not.toBeNull();
      expect(r.level!.left, `${at}: the level is right of the name`).toBeGreaterThanOrEqual(r.name.right);
      expect(r.name.left, `${at}: the name is right of the number`).toBeGreaterThanOrEqual(r.number.right);
      expect(r.level!.top, at).toBeGreaterThanOrEqual(r.row.top);
      expect(r.level!.bottom, at).toBeLessThanOrEqual(r.row.bottom);
      expect(r.level!.right, at).toBeLessThanOrEqual(r.row.right);
      expect(Math.round(r.level!.width), `${at}: the menu's small level`).toBe(56);
      expect(Math.round(r.level!.height), at).toBe(r.two ? 9 : 4);
    }
  }
});

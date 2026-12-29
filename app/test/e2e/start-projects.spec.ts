// The start view and the project menu end to end (m5c-ui-start-projects; UI
// redesign 11.1; the arrange mockup's start-a and transport-a state 3): the
// real siann-engine on the fake device under SIANN_SHELL_TEST=1, a temporary
// user data directory (SIANN_USER_DATA) and a temporary projects folder
// (SIANN_PROJECTS_DIR, which stands in for Documents, so nothing is written to
// the real one), no SIANN_SESSION_DIR, so the shell chooses the bundle
// itself. The shell's folder dialog is replaced in the main process
// (electronApp.evaluate over dialog.showOpenDialog). Requests the renderer
// sent are read from window.__siannClient.sent(). Bundles the recent list
// names are made with siann-cli. Waits are condition polls, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { engineClient } from './support/engine-client';
import { launchElectron } from './support/launch';
import { APP_DIR, createBundle, exeFromEnv, MAIN } from './support/seed';

const MOD = 'ControlOrMeta';

let scratch = '';
let userData = '';
let projects = '';
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-start-'));
  userData = path.join(scratch, 'user-data');
  projects = path.join(scratch, 'projects');
  fs.mkdirSync(projects, { recursive: true });
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function launch(): Promise<void> {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  const env: Record<string, string | undefined> = {
    ...process.env,
    SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
    SIANN_USER_DATA: userData,
    SIANN_PROJECTS_DIR: projects,
    SIANN_SHELL_BACKOFF_MS: '50',
    SIANN_SHELL_TEST: '1',
    SIANN_ENGINE_TEST_ARGS: '--device fake',
  };
  delete env.SIANN_SESSION_DIR;
  app = await launchElectron({ args: [MAIN], cwd: APP_DIR, env });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

async function quit(): Promise<void> {
  await app!.close();
  app = undefined;
}

// The start view with its form filled by the shell (the default name and the path).
async function startView(): Promise<void> {
  await expect(page.getByTestId('start-view')).toBeVisible();
  await expect(page.getByTestId('start-where')).toHaveText(/\.siann$/);
}

async function sentParams(method: string): Promise<Array<Record<string, unknown>>> {
  return page.evaluate((m) => window.__siannClient!.sent().filter((r) => r.method === m).map((r) => r.params as Record<string, unknown>), method);
}

async function answered(method: string): Promise<Array<string | null>> {
  return page.evaluate((m) => window.__siannClient!.answered().filter((r) => r.method === m).map((r) => r.code), method);
}

function record(): { schema: string; recent: Array<{ path: string; openedAt: string | null }>; folder?: string } {
  return JSON.parse(fs.readFileSync(path.join(userData, 'recent-projects.json'), 'utf8'));
}

function writeRecord(recent: Array<{ path: string; openedAt: string | null }>, folder?: string): void {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'recent-projects.json'), JSON.stringify({ schema: 'siann.recent.v2', recent, ...(folder ? { folder } : {}) }));
}

// Every file under a folder with its bytes: what "unchanged on disk" compares.
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name !== 'lock') out[path.relative(dir, full)] = fs.readFileSync(full).toString('base64');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

async function createNamed(name: string, tempo?: string): Promise<string> {
  const field = page.getByTestId('start-name');
  await field.fill(name);
  const bundle = path.join(projects, `${name}.siann`);
  await expect(page.getByTestId('start-where')).toHaveText(bundle);
  if (tempo !== undefined) await page.getByTestId('start-tempo').fill(tempo);
  await expect(page.getByTestId('start-create')).toBeEnabled();
  await field.press('Enter');
  await expect(page.getByTestId('start-view')).toHaveCount(0);
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', name);
  return bundle;
}

test('(a) a first launch: the name field has the focus; a name and Enter create the bundle with one session.create; a tempo of 96 is the document\'s', async () => {
  await launch();
  await startView();
  const name = page.getByTestId('start-name');
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(`${en['start.untitled']} 1`);
  // The default name is selected when the field takes focus: typing replaces it.
  const selection = () => name.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length]);
  await expect.poll(async () => { const [from, to, length] = await selection(); return from === 0 && to === length; }).toBe(true);
  await page.getByTestId('start-tempo').focus();
  await name.focus();
  await expect.poll(async () => { const [from, to, length] = await selection(); return from === 0 && to === length; }).toBe(true);
  await page.keyboard.type('Typed');
  await expect(name).toHaveValue('Typed');
  await expect(page.getByTestId('start-place')).toHaveValue(projects);
  // Over the start view the top bar has no transport.
  await expect(page.getByTestId('transport-play')).toHaveCount(0);
  await expect(page.getByTestId('top-bar-hint')).toHaveText(en['topbar.noProject']);

  const alpha = await createNamed('Alpha');
  expect(await sentParams('session.create')).toEqual([{ path: alpha, name: 'Alpha' }]);
  expect(await answered('session.create')).toEqual([null]);
  expect(fs.existsSync(path.join(alpha, 'session.json'))).toBe(true);
  // Created and saved: no saved dot.
  await expect.poll(() => answered('session.save')).toEqual([null]);
  await expect(page.getByTestId('session-name')).not.toHaveAttribute('data-unsaved', 'true');
  await expect(page.getByTestId('session-name').locator('.dot')).toHaveCount(0);
  await expect(page.getByTestId('transport-tempo')).toHaveText('120.00');
  expect((await sentParams('command.execute')).length).toBe(0);

  // Ctrl+N with a project open: the start view again, the focus in the name field.
  await page.keyboard.press(`${MOD}+KeyN`);
  await startView();
  await expect(page.getByTestId('start-name')).toBeFocused();
  await createNamed('Beta', '96');
  await expect(page.getByTestId('transport-tempo')).toHaveText('96.00');
  const tempos = (await sentParams('command.execute')).filter((p) => (p.commands as Array<{ op: string }>).some((c) => c.op === 'session.set_tempo'));
  expect(tempos).toHaveLength(1);
  expect(tempos[0]!.commands).toEqual([{ op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: 96_000 }] }]);
  await expect.poll(() => answered('session.save')).toEqual([null, null]);
  await expect(page.getByTestId('session-name')).not.toHaveAttribute('data-unsaved', 'true');
});

// The review of wave 5 (2026-12-28): "Will create" broke its path inside a
// folder's name. It breaks after a separator, or at a space between the words
// of a name ("Untitled Project 1", where the browser may break as in any
// text), never inside a word: every line but the last ends with \\, / or
// white space.
test('(h) the "Will create" path wraps after a separator, never inside a name', async () => {
  await launch();
  await startView();
  const where = page.getByTestId('start-where');
  await expect(where.locator('wbr')).not.toHaveCount(0);
  const lines = await where.evaluate((el) => {
    const out = new Map<number, string>();
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i += 1) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const top = Math.round(range.getBoundingClientRect().top);
        out.set(top, (out.get(top) ?? '') + text[i]);
      }
    }
    return [...out.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]);
  });
  expect(lines.join('')).toBe(await where.textContent());
  expect(lines.length, 'the path is long enough to wrap in the form').toBeGreaterThan(1);
  for (const line of lines.slice(0, -1)) expect(line, `a line break inside a word: ${lines.join(' | ')}`).toMatch(/[\\/\s]$/);
});

test('(b) an existing name: Create disabled, nothing sent, the bundle untouched; Use "name 2" creates the sibling', async () => {
  const taken = createBundle(path.join(projects, 'Taken.siann'), 'Taken');
  const before = tree(taken);
  await launch();
  await startView();
  await page.getByTestId('start-name').fill('Taken');
  await expect(page.getByTestId('start-clash')).toBeVisible();
  await expect(page.getByTestId('start-clash')).toContainText(en['start.clash'].replace('{name}', 'Taken'));
  await expect(page.getByTestId('start-create')).toBeDisabled();
  await page.getByTestId('start-name').press('Enter');
  await page.getByTestId('start-create').click({ force: true });
  expect(await sentParams('session.create')).toEqual([]);
  expect(tree(taken)).toEqual(before);
  const use = page.getByTestId('start-use-free');
  await expect(use).toHaveText(en['start.useFree'].replace('{name}', 'Taken 2'));
  await use.click();
  await expect(page.getByTestId('start-name')).toHaveValue('Taken 2');
  await expect(page.getByTestId('start-name')).toBeFocused();
  await expect(page.getByTestId('start-create')).toBeEnabled();
  await page.getByTestId('start-name').press('Enter');
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'Taken 2');
  expect(await sentParams('session.create')).toEqual([{ path: path.join(projects, 'Taken 2.siann'), name: 'Taken 2' }]);
  expect(tree(taken)).toEqual(before);
});

test('(c) the recent list: times, a missing row, the filter and its empty row; Enter opens the first row that is not missing', async () => {
  const one = createBundle(path.join(projects, 'One.siann'), 'One');
  const two = createBundle(path.join(projects, 'Two.siann'), 'Two');
  const gone = createBundle(path.join(projects, 'Gone.siann'), 'Gone');
  fs.rmSync(gone, { recursive: true, force: true });
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const lastWeek = new Date(Date.now() - 9 * 86_400_000).toISOString();
  writeRecord([
    { path: gone, openedAt: new Date(Date.now() - 60_000).toISOString() },
    { path: one, openedAt: hourAgo },
    { path: two, openedAt: lastWeek },
  ]);
  await launch();
  await startView();
  const rows = page.getByTestId('start-recent').getByRole('option');
  await expect(rows).toHaveCount(3);
  // The missing project is listed, marked, with "Folder not found" where the time stands.
  await expect(page.getByTestId('start-recent-1')).toHaveClass(/missing/);
  await expect(page.getByTestId('start-missing-1')).toHaveText(en['start.notFound']);
  await expect(page.getByTestId('start-recent-2').locator('time')).toHaveAttribute('datetime', hourAgo);
  await expect(page.getByTestId('start-recent-3').locator('time')).toHaveAttribute('datetime', lastWeek);
  await expect(page.getByTestId('start-recent-2').locator('time')).toHaveAttribute('title', /\d\d:\d\d/);
  await expect(page.getByTestId('start-count')).toHaveText(/^3 projects · /);
  // The first row that is not missing is selected and has the focus.
  await expect(page.getByTestId('start-recent-2')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('start-recent-2')).toBeFocused();

  const filter = page.getByTestId('start-filter');
  await filter.fill('TWO');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('start-recent-1')).toContainText('Two');
  await filter.fill('zzz');
  await expect(page.getByTestId('start-recent').getByText(en['start.noMatch'])).toBeVisible();
  await filter.fill('');
  await expect(rows).toHaveCount(3);
  // Up and Down move; Enter on the first live row opens it.
  await page.getByTestId('start-recent-2').click();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('start-recent-3')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('start-recent-2')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('start-view')).toHaveCount(0);
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'One');
  expect(await sentParams('session.open')).toEqual([{ path: one }]);
});

test('(d) Remove from list on a live and on a missing row: the record loses the entry, the folders and their files stay', async () => {
  const one = createBundle(path.join(projects, 'One.siann'), 'One');
  const gone = path.join(projects, 'Gone.siann');
  writeRecord([
    { path: gone, openedAt: null },
    { path: one, openedAt: null },
  ]);
  const before = tree(projects);
  await launch();
  await startView();
  // The missing row: Enter asks where it went (m5c-ui-feedback-window; 11.1):
  // Remove from list, Cancel and Locate folder… as the primary button.
  await page.getByTestId('start-recent-1').click();
  await page.keyboard.press('Enter');
  const missing = page.locator('dialog[open][data-testid="missing-project"]');
  await expect(missing).toBeVisible();
  await expect(missing.locator('.ft button')).toHaveCount(3);
  await missing.getByTestId('missing-project-0').click();
  await expect(missing).toHaveCount(0);
  const menu = page.getByTestId('start-row-menu');
  await expect.poll(() => record().recent.map((e) => e.path)).toEqual([one]);
  await expect(page.getByTestId('start-recent').getByRole('option')).toHaveCount(1);
  // The live row: its "⋯" button, then Remove from list.
  await page.getByTestId('start-recent-1').hover();
  await page.getByTestId('start-more-1').click();
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  await menu.getByTestId('start-menu-remove').click();
  await expect.poll(() => record().recent).toEqual([]);
  expect(await sentParams('session.open')).toEqual([]);
  expect(tree(projects)).toEqual(before);
  expect(fs.existsSync(path.join(one, 'session.json'))).toBe(true);
});

test('(e) Browse changes the place and the "Will create" line; the folder is kept after a relaunch', async () => {
  const elsewhere = path.join(scratch, 'Elsewhere');
  fs.mkdirSync(elsewhere);
  await launch();
  await startView();
  await app!.evaluate(({ dialog }, folder) => {
    (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, elsewhere);
  await page.getByTestId('start-browse').click();
  await expect(page.getByTestId('start-place')).toHaveValue(elsewhere);
  await page.getByTestId('start-name').fill('Moved');
  await expect(page.getByTestId('start-where')).toHaveText(path.join(elsewhere, 'Moved.siann'));
  await page.getByTestId('start-name').press('Enter');
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'Moved');
  expect(fs.existsSync(path.join(elsewhere, 'Moved.siann', 'session.json'))).toBe(true);
  expect(record().folder).toBe(elsewhere);
  await quit();

  await launch();
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'Moved');
  await page.getByTestId('session-name').click();
  await page.getByTestId('project-menu-project.close').click();
  await startView();
  await expect(page.getByTestId('start-place')).toHaveValue(elsewhere);
});

test('(f) the project menu: Save clears the dot, the first line before and after an edit, Rename, Close Project and Enter reopening', async () => {
  await launch();
  await startView();
  const bundle = await createNamed('Menu Song');
  const button = page.getByTestId('session-name');
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const head = page.getByTestId('project-menu-head');
  await expect(head).toHaveText(new RegExp(`^Menu Song · ${en['saved.saved'].replace('{name} · ', '').replace('{time}', '\\d\\d:\\d\\d')}$`));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('project-menu')).toHaveCount(0);

  // An edit (a track from a second client): the dot and the words.
  const c = await engineClient(page);
  await c.call('command.execute', { commands: [{ op: 'track.add', trackId: 'trk_m', name: 'M', channels: 2 }] });
  c.close();
  await expect(button).toHaveAttribute('data-unsaved', 'true');
  await expect(button.locator('.dot')).toBeVisible();
  await expect(button).toHaveAttribute('title', en['session.changedTitle']);
  await button.click();
  await expect(head).toHaveText(/Menu Song · .*\d\d:\d\d/);
  await expect(head).not.toHaveText(new RegExp(en['saved.saved'].replace('{name} · ', '').replace(' {time}', '')));
  // Save from the menu clears the dot.
  await page.getByTestId('project-menu-project.save').click();
  await expect(button).not.toHaveAttribute('data-unsaved', 'true');
  await expect(button.locator('.dot')).toHaveCount(0);
  // Rename Project… opens its dialog.
  await button.click();
  await page.getByTestId('project-menu-project.rename').click();
  await expect(page.getByTestId('rename-dialog')).toBeVisible();
  await page.getByTestId('rename-cancel').click();
  // Close Project: the start view with the closed project first; Enter reopens it.
  await button.click();
  await page.getByTestId('project-menu-project.close').click();
  await startView();
  await expect(page.getByTestId('start-recent-1')).toContainText('Menu Song');
  await expect(page.getByTestId('start-recent-1')).toBeFocused();
  // The top bar over the start view: no transport, no name.
  await expect(page.getByTestId('transport-play')).toHaveCount(0);
  await expect(page.getByTestId('session-name')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('session-name')).toHaveAttribute('data-name', 'Menu Song');
  expect((await sentParams('session.open')).at(-1)).toEqual({ path: bundle });
});

// The menu's first line is read when the top bar renders. A Save that changes
// neither the mark nor the baseline (the head is the saved revision already)
// changes the time alone, and the line must follow it: the create's Save can
// answer after the menu was opened ((f) read "No changes since it was opened"
// for good on a slow machine).
test('(h) the project menu\'s first line follows a Save that answers while the menu is open', async () => {
  const one = createBundle(path.join(projects, 'One.siann'), 'One');
  writeRecord([{ path: one, openedAt: new Date(Date.now() - 3_600_000).toISOString() }]);
  // The launch opens the bundle opened last.
  await launch();
  const button = page.getByTestId('session-name');
  await expect(button).toHaveAttribute('data-name', 'One');
  await button.click();
  const head = page.getByTestId('project-menu-head');
  // Opened and not saved in this run.
  await expect(head).toHaveText(en['saved.unchanged'].replace('{name}', 'One'));
  // Save from the application menu, the project menu still open.
  await expect.poll(() => app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('project.save')?.enabled ?? false)).toBe(true);
  await app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('project.save')!.click());
  await expect(page.getByTestId('project-menu')).toBeVisible();
  await expect(head).toHaveText(new RegExp(`^One · ${en['saved.saved'].replace('{name} · ', '').replace('{time}', '\\d\\d:\\d\\d')}$`));
  await expect(button).not.toHaveAttribute('data-unsaved', 'true');
});

test('(g) the shell takes no path on the window\'s word: a folder it did not issue, a share and an invented bundle are refused, and the record does not change', async () => {
  const elsewhere = path.join(scratch, 'Elsewhere');
  fs.mkdirSync(elsewhere);
  await launch();
  await startView();
  type Bridge = { siann: { project: { newTarget(request: { folder: string; name: string }): Promise<{ path: string | null } | null>; opened(path: string, created?: boolean): void; state(): Promise<{ current: string | null; startView: boolean; folder: string } | null> } } };
  const target = (folder: string) => page.evaluate(async (f) => (await (window as unknown as Bridge).siann.project.newTarget({ folder: f, name: 'Song' }))?.path ?? null, folder);
  // The default folder answers; a folder the window made up and a share do not.
  expect(await target(projects)).toBe(path.join(projects, 'Song.siann'));
  expect(await target(elsewhere)).toBeNull();
  expect(await target('\\\\server\\share\\Songs')).toBeNull();
  expect(await target('//server/share/Songs')).toBeNull();
  // An invented bundle reported opened, as a New: not current, not recent, no folder kept.
  const invented = path.join(elsewhere, 'Invented.siann');
  await page.evaluate((bundle) => (window as unknown as Bridge).siann.project.opened(bundle, true), invented);
  await page.evaluate(() => (window as unknown as Bridge).siann.project.opened('\\\\server\\share\\x.siann', true));
  // A later call answers after the two sends were handled: the state is unchanged.
  const state = await page.evaluate(() => (window as unknown as Bridge).siann.project.state());
  expect(state).toMatchObject({ current: null, startView: true, folder: projects });
  expect(fs.existsSync(path.join(userData, 'recent-projects.json'))).toBe(false);
  // Browse… answered it: now it is a folder for a new project.
  await app!.evaluate(({ dialog }, folder) => {
    (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, elsewhere);
  await page.getByTestId('start-browse').click();
  await expect(page.getByTestId('start-place')).toHaveValue(elsewhere);
  expect(await target(elsewhere)).toBe(path.join(elsewhere, 'Song.siann'));
});

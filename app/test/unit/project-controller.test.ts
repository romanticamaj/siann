// Projects (m5b-ui-project, m5c-ui-start-projects; UI redesign 11.1;
// architecture spec, "Frontend"): the ProjectController over a scripted
// session client and a scripted shell port (the preload bridge's project
// half, which index.tsx adapts). Create sends session.create {path, name} on
// the path the shell made, then the tempo when it is not 120 and the engine
// lists the command, then session.save; a create refused sends nothing more,
// a tempo refused leaves the project open with a toast. Open sends
// session.open {path}; a cancelled dialog sends nothing; the shell hears of a
// bundle only once the engine opened it; a refusal is shown with the bundle's
// path. Close Project opens or creates the scratch bundle, tells the shell
// and brings the start view back. Remove from list asks the shell to forget
// the entry. The recent commands count only entries that are not missing.
// Without a shell port (a plain browser tab) New, Open, Close Project and the
// recent entries are not commands at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import { translator } from '../../src/renderer/i18n/t';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import type { NewTarget } from '../../src/renderer/model/new-project';
import { ProjectController, type RecentProject, type ShellPort, type ShellProjectState } from '../../src/renderer/model/project';
import { ProtocolError } from '../../src/renderer/model/session-client';

const MUSIC = path.resolve('/music');
const A = path.join(MUSIC, 'A.siann');
const B = path.join(MUSIC, 'B.siann');
const GONE = path.join(MUSIC, 'Gone.siann');
const SCRATCH = path.resolve('/user/start.siann');
const ALL = capabilitySelector({ methods: ['session.create', 'session.open', 'session.save', 'command.execute', 'engine.devices', 'engine.select_device'], commands: ['session.set_tempo'] });
const recent = (bundle: string, missing = false): RecentProject => ({ path: bundle, name: path.basename(bundle, '.siann'), folder: MUSIC, openedAt: null, missing });

type Answer = unknown | ProtocolError;

function scriptedClient(answers: Record<string, Answer> = {}) {
  const sent: Array<{ method: string; params: Record<string, unknown>; expectedRevision?: string }> = [];
  return {
    sent,
    request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> {
      sent.push(expectedRevision === undefined ? { method, params } : { method, params, expectedRevision });
      const answer = answers[method] ?? { sessionId: 'ses_1', revision: method === 'session.create' ? 'r1' : 'r2', documentHash: 'sha256:0' };
      return answer instanceof ProtocolError ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

interface ShellOptions {
  openPath?: string | null;
  folderPath?: string | null;
  state?: Partial<ShellProjectState>;
  target?: (request: { folder: string; name: string; numbered?: boolean }) => NewTarget | null;
  scratchExists?: boolean;
}

function scriptedShell(options: ShellOptions = {}) {
  const calls: string[] = [];
  const opened: Array<[string, boolean]> = [];
  const forgotten: string[] = [];
  const shown: string[] = [];
  const listeners: Array<(state: ShellProjectState) => void> = [];
  let state: ShellProjectState = { current: null, startView: true, folder: MUSIC, recent: [recent(B), recent(GONE, true)], ...options.state };
  const target =
    options.target ??
    ((request) => {
      const name = request.numbered ? `${request.name} 1` : request.name;
      return { folder: request.folder, path: path.join(request.folder, `${request.name}.siann`), exists: false, free: name, reason: null };
    });
  const shell: ShellPort = {
    state: async () => (calls.push('state'), state),
    chooseFolder: async () => (options.folderPath === undefined ? path.resolve('/elsewhere') : options.folderPath),
    newTarget: async (request) => (calls.push(`target:${request.name}`), target(request)),
    chooseOpen: async () => (options.openPath === undefined ? B : options.openPath),
    opened: (bundle, created) => {
      opened.push([bundle, created === true]);
    },
    forget: async (bundle) => {
      forgotten.push(bundle);
      state = { ...state, recent: state.recent.filter((r) => r.path !== bundle) };
      for (const listener of listeners) listener(state);
    },
    show: async (bundle) => (shown.push(bundle), bundle !== GONE),
    scratch: async () => ({ path: SCRATCH, exists: options.scratchExists ?? true }),
    closed: () => {
      calls.push('closed');
      state = { ...state, current: null, startView: true };
      for (const listener of listeners) listener(state);
    },
    onChange: (listener) => listeners.push(listener),
  };
  return {
    shell,
    calls,
    opened,
    forgotten,
    shown,
    listeners,
    set(next: Partial<ShellProjectState>) {
      state = { ...state, ...next };
    },
  };
}

function toasts() {
  const pushed: string[] = [];
  return { pushed, push: (text: string) => (pushed.push(text), pushed.length) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('create sends session.create {path, name} on the shell\'s path, the tempo on the create\'s revision, then session.save; the start view goes', async () => {
  const client = scriptedClient({ 'session.save': { revision: 'r2', path: '/x' } });
  const { shell, opened } = scriptedShell();
  const marks: string[] = [];
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts(), saved: { saved: (revision) => marks.push(revision) } });
  await project.start();
  assert.equal(project.getSnapshot().startView, true);
  assert.equal(await project.create({ folder: MUSIC, name: 'Night Drive', milliBpm: 96_000 }, ALL), true);
  const bundle = path.join(MUSIC, 'Night Drive.siann');
  assert.deepEqual(client.sent, [
    { method: 'session.create', params: { path: bundle, name: 'Night Drive' } },
    { method: 'command.execute', params: { commands: [{ op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: 96_000 }] }] }, expectedRevision: 'r1' },
    { method: 'session.save', params: {} },
  ]);
  // The shell hears of the bundle once the engine created it, as a New (it keeps the folder).
  assert.deepEqual(opened, [[bundle, true]]);
  assert.deepEqual(marks, ['r2'], 'the new project opens without the saved mark');
  assert.equal(project.getSnapshot().startView, false);
  assert.equal(project.getSnapshot().current, bundle);
  assert.equal(project.getSnapshot().createError, null);
});

test('create waits for the client to name the created session before the tempo and the Save, and tells the saved mark a project is being served', async () => {
  const client = scriptedClient({ 'session.create': { sessionId: 'ses_new', revision: 'r1', documentHash: 'sha256:0' } });
  const { shell } = scriptedShell();
  const steps: string[] = [];
  let release: () => void = () => undefined;
  const project = new ProjectController({
    client: { request: (method, params, expected) => (steps.push(method), client.request(method, params, expected)) },
    shell,
    locale: () => 'en',
    toasts: toasts(),
    saved: { saved: (revision) => steps.push(`saved ${revision}`), opening: () => steps.push('opening') },
    served: (sessionId) => {
      steps.push(`served ${sessionId}`);
      return new Promise<void>((resolve) => (release = resolve));
    },
  });
  await project.start();
  const created = project.create({ folder: MUSIC, name: 'Night Drive', milliBpm: 96_000 }, ALL);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steps, ['opening', 'session.create', 'served ses_new'], 'nothing more until the client names the session');
  release();
  assert.equal(await created, true);
  assert.deepEqual(steps, ['opening', 'session.create', 'served ses_new', 'command.execute', 'session.save', 'saved r2']);
});

test('create at 120, or on an engine without session.set_tempo, sends no tempo', async () => {
  for (const [milliBpm, can] of [
    [120_000, ALL],
    [96_000, capabilitySelector({ methods: ['session.create', 'session.save'], commands: [] })],
  ] as const) {
    const client = scriptedClient();
    const project = new ProjectController({ client, shell: scriptedShell().shell, locale: () => 'en', toasts: toasts() });
    await project.start();
    assert.equal(await project.create({ folder: MUSIC, name: 'Song', milliBpm }, can), true);
    assert.deepEqual(client.sent.map((s) => s.method), ['session.create', 'session.save']);
  }
});

test('a create refused sends nothing more; its words show under the field, without the code; the start view stays', async () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    const client = scriptedClient({ 'session.create': new ProtocolError('already_exists', 'exists') });
    const { shell, opened } = scriptedShell();
    const shown = toasts();
    const project = new ProjectController({ client, shell, locale: () => locale, toasts: shown });
    await project.start();
    assert.equal(await project.create({ folder: MUSIC, name: 'Song', milliBpm: 96_000 }, ALL), false);
    assert.deepEqual(client.sent.map((s) => s.method), ['session.create']);
    assert.equal(project.getSnapshot().createError, t('start.refused.already_exists'), locale);
    assert.deepEqual(opened, []);
    assert.equal(project.getSnapshot().startView, true);
    assert.deepEqual(shown.pushed, [], 'shown under the field, not as a toast');
  }
});

test('a name the shell refuses or finds taken sends nothing', async () => {
  for (const target of [
    { folder: MUSIC, path: path.join(MUSIC, 'Song.siann'), exists: true, free: 'Song 2', reason: null },
    { folder: MUSIC, path: null, exists: false, free: null, reason: 'device' as const },
  ]) {
    const client = scriptedClient();
    const project = new ProjectController({ client, shell: scriptedShell({ target: () => target }).shell, locale: () => 'en', toasts: toasts() });
    await project.start();
    assert.equal(await project.create({ folder: MUSIC, name: 'Song', milliBpm: 120_000 }, ALL), false);
    assert.deepEqual(client.sent, []);
  }
});

test('a tempo refused leaves the project open with a toast, and Save still runs', async () => {
  const client = scriptedClient({ 'command.execute': new ProtocolError('revision_mismatch', 'moved on') });
  const { shell, opened } = scriptedShell();
  const shown = toasts();
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: shown });
  await project.start();
  assert.equal(await project.create({ folder: MUSIC, name: 'Song', milliBpm: 96_000 }, ALL), true);
  assert.deepEqual(client.sent.map((s) => s.method), ['session.create', 'command.execute', 'session.save']);
  assert.equal(opened.length, 1);
  assert.equal(project.getSnapshot().startView, false);
  assert.equal(shown.pushed.length, 1);
  assert.ok(shown.pushed[0]!.startsWith('revision_mismatch'), shown.pushed[0]);
});

test('Open sends session.open with the folder the shell chose; a recent entry opens its path; the recent commands skip missing entries', async () => {
  const client = scriptedClient();
  const { shell, opened } = scriptedShell({ state: { recent: [recent(GONE, true), recent(B), recent(A)] } });
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  assert.deepEqual(project.openable().map((r) => r.path), [B, A]);
  assert.equal(await project.open(), true);
  assert.equal(await project.openRecent(1), true);
  assert.equal(await project.openRecent(2), true);
  assert.equal(await project.openRecent(3), false, 'only two entries that are not missing');
  assert.deepEqual(client.sent.map((s) => s.params['path']), [B, B, A]);
  assert.deepEqual(opened, [
    [B, false],
    [B, false],
    [A, false],
  ]);
});

test('a cancelled dialog sends nothing and tells the shell nothing', async () => {
  const client = scriptedClient();
  const { shell, opened } = scriptedShell({ openPath: null });
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  assert.equal(await project.open(), false);
  assert.deepEqual(client.sent, []);
  assert.deepEqual(opened, []);
});

test('a bundle another engine holds shows the lock refusal with its path; the old session stays and the shell hears nothing', async () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    const client = scriptedClient({ 'session.open': new ProtocolError('session_locked', 'session is locked by pid 42') });
    const { shell, opened } = scriptedShell();
    const shown = toasts();
    const project = new ProjectController({ client, shell, locale: () => locale, toasts: shown });
    await project.start();
    assert.equal(await project.open(), false);
    const line = `session_locked: ${t('project.locked', { path: B })}`;
    assert.equal(project.getSnapshot().error, line, locale);
    assert.deepEqual(shown.pushed, [line], locale);
    assert.deepEqual(opened, []);
    assert.equal(project.getSnapshot().startView, true, 'the start view stays where it was');
  }
});

test('Close Project opens the scratch bundle (or creates it), tells the shell, and the start view comes back with the recent list focused', async () => {
  for (const exists of [true, false]) {
    const client = scriptedClient();
    const { shell, calls } = scriptedShell({ scratchExists: exists, state: { current: A, startView: false } });
    const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
    await project.start();
    assert.equal(project.getSnapshot().startView, false);
    const focus = project.getSnapshot().focus.seq;
    assert.equal(await project.closeProject(), true);
    assert.deepEqual(client.sent, [{ method: exists ? 'session.open' : 'session.create', params: { path: SCRATCH } }]);
    assert.ok(calls.includes('closed'));
    assert.equal(project.getSnapshot().startView, true);
    assert.equal(project.getSnapshot().current, null);
    assert.ok(project.getSnapshot().focus.seq > focus);
    assert.equal(project.getSnapshot().focus.target, 'recent', 'the first live row takes the focus, so Enter reopens the project');
  }
  // A refusal of the engine: the project stays, the shell hears nothing.
  const client = scriptedClient({ 'session.open': new ProtocolError('session_locked', 'held') });
  const { shell, calls } = scriptedShell({ state: { current: A, startView: false } });
  const shown = toasts();
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: shown });
  await project.start();
  assert.equal(await project.closeProject(), false);
  assert.ok(!calls.includes('closed'));
  assert.equal(project.getSnapshot().startView, false);
  assert.equal(shown.pushed.length, 1);
});

test('Remove from list asks the shell to forget the entry, on a live and on a missing row; nothing goes to the engine', async () => {
  const client = scriptedClient();
  const { shell, forgotten } = scriptedShell();
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  await project.forget(GONE);
  await project.forget(B);
  assert.deepEqual(forgotten, [GONE, B]);
  assert.deepEqual(project.getSnapshot().recent, []);
  assert.deepEqual(client.sent, []);
});

test('Show in File Manager on a recent row; a folder that is gone is a toast with its path', async () => {
  const { shell, shown } = scriptedShell();
  const pushed = toasts();
  const project = new ProjectController({ client: scriptedClient(), shell, locale: () => 'en', toasts: pushed });
  await project.start();
  await project.showRecent(B);
  assert.deepEqual(pushed.pushed, []);
  await project.showRecent(GONE);
  assert.deepEqual(shown, [B, GONE]);
  assert.deepEqual(pushed.pushed, [translator('en')('project.notFound', { path: GONE })]);
});

test('the start view asks the shell for its state again when it shows and on refresh; the default name is the shell\'s first free one', async () => {
  const { shell, calls, listeners, set } = scriptedShell({ state: { current: A, startView: false } });
  const project = new ProjectController({ client: scriptedClient(), shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  calls.length = 0;
  set({ current: null, startView: true });
  listeners[0]!({ current: null, startView: true, folder: MUSIC, recent: [recent(B)] });
  await flush();
  // The default name: the catalog's "Untitled Project", numbered by the shell.
  assert.ok(calls.includes(`target:${translator('en')('start.untitled')}`), calls.join());
  assert.equal(project.getSnapshot().form?.name, `${translator('en')('start.untitled')} 1`);
  assert.equal(project.getSnapshot().form?.folder, MUSIC);
  calls.length = 0;
  await project.refresh();
  assert.ok(calls.includes('state'));
});

test('the shell\'s record changes reach the view; the start view comes and goes with the shell', async () => {
  const { shell, listeners } = scriptedShell();
  const project = new ProjectController({ client: scriptedClient(), shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  let told = 0;
  project.subscribe(() => (told += 1));
  listeners[0]!({ current: A, startView: false, folder: MUSIC, recent: [recent(A), recent(B)] });
  assert.ok(told > 0);
  assert.deepEqual(project.getSnapshot().recent.map((r) => r.name), ['A', 'B']);
  assert.equal(project.getSnapshot().current, A);
  assert.equal(project.getSnapshot().startView, false);
  listeners[0]!({ current: null, startView: true, folder: MUSIC, recent: [recent(A), recent(B)] });
  assert.equal(project.getSnapshot().startView, true, 'the start view comes back');
});

test('Save sends session.save and hands its revision to the saved mark; a refusal is a toast', async () => {
  const client = scriptedClient({ 'session.save': { revision: 'r7', path: '/x/session.json' } });
  const marks: string[] = [];
  const project = new ProjectController({ client, shell: null, locale: () => 'en', toasts: toasts(), saved: { saved: (revision) => marks.push(revision) } });
  await project.start();
  assert.equal(await project.save(), true);
  assert.deepEqual(client.sent, [{ method: 'session.save', params: {} }]);
  assert.deepEqual(marks, ['r7']);
  const failing = scriptedClient({ 'session.save': new ProtocolError('io_error', 'disk full') });
  const shown = toasts();
  const other = new ProjectController({ client: failing, shell: null, locale: () => 'en', toasts: shown });
  assert.equal(await other.save(), false);
  assert.deepEqual(shown.pushed, ['io_error: disk full']);
});

test('project.new over the start view focuses the name field; with a project open it closes the project first', async () => {
  const client = scriptedClient();
  const { shell } = scriptedShell();
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  const commands = new CommandRegistry();
  project.bind(commands, () => ALL);
  const before = project.getSnapshot().focus.seq;
  assert.equal(commands.run('window', 'project.new'), true);
  assert.ok(project.getSnapshot().focus.seq > before);
  assert.equal(project.getSnapshot().focus.target, 'name');
  assert.deepEqual(client.sent, [], 'nothing sent over the start view');
  await project.openPath(A);
  client.sent.length = 0;
  assert.equal(commands.run('window', 'project.new'), true);
  await flush();
  await flush();
  assert.deepEqual(client.sent, [{ method: 'session.open', params: { path: SCRATCH } }]);
  assert.equal(project.getSnapshot().startView, true);
  assert.equal(project.getSnapshot().focus.target, 'name', 'New puts the focus in the name field, not on the list');
});

test('project.close: registered with a shell port, declined over the start view, while recording or committing, and without the methods', async () => {
  let recording = false;
  const client = scriptedClient();
  const { shell } = scriptedShell({ state: { current: A, startView: false } });
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts(), recordingBusy: () => recording });
  await project.start();
  const commands = new CommandRegistry();
  project.bind(commands, () => ALL);
  recording = true;
  assert.equal(commands.run('window', 'project.close'), false, 'recording');
  assert.equal(commands.run('window', 'project.new'), false, 'New with a project open is declined while recording');
  assert.equal(project.closeBlocked(), translator('en')('project.closeRecording'));
  recording = false;
  assert.equal(project.closeBlocked(), null);
  const bare = new CommandRegistry();
  project.bind(bare, () => capabilitySelector({ methods: ['session.save'] }));
  assert.equal(bare.run('window', 'project.close'), false, 'no session.open nor session.create');
  assert.equal(commands.run('window', 'project.close'), true);
  await flush();
  await flush();
  assert.equal(project.getSnapshot().startView, true);
  assert.equal(commands.run('window', 'project.close'), false, 'over the start view');
});

test('the commands: New, Open, Close Project and Open Recent only with a shell port, Save always (with session.save)', async () => {
  const withShell = new CommandRegistry();
  const client = scriptedClient();
  const { shell } = scriptedShell();
  const project = new ProjectController({ client, shell, locale: () => 'en', toasts: toasts() });
  await project.start();
  const off = project.bind(withShell, () => ALL);
  assert.equal(withShell.run('window', 'project.open'), true);
  await flush();
  assert.equal(withShell.run('window', 'project.openRecent.1'), true);
  assert.equal(withShell.run('window', 'project.openRecent.2'), false, 'the second entry is missing: the command declines');
  assert.equal(withShell.run('window', 'project.save'), true);
  off();
  assert.equal(withShell.run('window', 'project.save'), false, 'unbound');

  const plain = new CommandRegistry();
  const tab = new ProjectController({ client: scriptedClient(), shell: null, locale: () => 'en', toasts: toasts() });
  await tab.start();
  tab.bind(plain, () => ALL);
  assert.equal(tab.getSnapshot().startView, false, 'a plain tab has no start view');
  for (const id of ['project.new', 'project.open', 'project.close', 'project.openRecent.1'] as const) assert.equal(plain.run('window', id), false, id);
  assert.equal(plain.run('window', 'project.save'), true);
  const bare = new CommandRegistry();
  tab.bind(bare, () => capabilitySelector({ methods: [] }));
  assert.equal(bare.run('window', 'project.save'), false);
});

test('Show in File Manager shows the open bundle through the shell; a folder that is gone is a toast; none without a project', async () => {
  const { shell } = scriptedShell();
  let shows = 0;
  let there = true;
  const pushed = toasts();
  const project = new ProjectController({ client: scriptedClient(), shell: { ...shell, showProject: async () => ((shows += 1), there) }, locale: () => 'en', toasts: pushed });
  await project.start();
  const commands = new CommandRegistry();
  project.bind(commands, () => ALL);
  await project.openPath(A);
  assert.equal(commands.run('window', 'project.showInFolder'), true);
  await flush();
  assert.equal(shows, 1);
  assert.deepEqual(pushed.pushed, []);
  there = false;
  commands.run('window', 'project.showInFolder');
  await flush();
  assert.deepEqual(pushed.pushed, [translator('en')('project.notFound', { path: A })]);
  const without = new CommandRegistry();
  const plain = new ProjectController({ client: scriptedClient(), shell: scriptedShell().shell, locale: () => 'en', toasts: toasts() });
  await plain.start();
  plain.bind(without, () => ALL);
  assert.equal(without.run('window', 'project.showInFolder'), false);
});

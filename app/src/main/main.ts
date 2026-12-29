// The Electron main process (architecture spec, "Process model"): serves the
// UI from siann://app (the protocol's app origin, kAppOrigin), starts and
// supervises siann-engine, and hands the renderer only {port, token} through
// the preload bridge on every launch. Quitting the app stops the engine and
// waits for it to exit. One instance per user data directory: a second launch
// focuses the first window and quits before it starts an engine. Every
// permission and device is denied, and there are no devtools and no reload,
// packaged or not.
//
// Projects (m5b-ui-project; architecture spec, "Session at launch"): the
// engine is launched on the bundle projects.ts chooses (SIANN_SESSION_DIR,
// the bundle opened last, the adopted M0 default, or the scratch bundle with
// the renderer's start view), and on the current bundle after a restart. The
// renderer reports each bundle the engine created or opened (the protocol
// names none), and the shell records it in <userData>/recent-projects.json
// with the time and, for a New, its folder (m5c-ui-start-projects). The
// start view's form gets its folder and the path of a name from the shell
// (projects.ts newTarget): the renderer never builds a bundle path. Close
// Project returns the engine to the scratch bundle; Remove from list drops a
// record entry and touches nothing on disk. The folder dialogs are the
// shell's, behind the preload bridge. The
// application menu is built from the renderer's model (menu.ts): labels from
// its catalogs, accelerators shown and not registered, clicks sent back as
// command ids. The kept audio device (m5c-ui-device-choice; audio-choice.ts)
// is read and written for the renderer in <userData>/audio-device.json. Every
// IPC handler checks that the sender is the window's
// siann://app page, and a path that it is an absolute string. The Plans tab's
// Copy connection settings (m5c-ui-plans; agent-connection.ts) has the main
// process write the MCP address and key to the clipboard and answer true or
// false: mcpToken never reaches the renderer.
//
// Environment:
//   SIANN_ENGINE_EXE          the engine executable (default: the packaged
//                             resources path, or the native dev build)
//   SIANN_SESSION_DIR         tests: the engine runs on <dir>/Untitled.siann and
//                             the renderer shows no start view (default: the
//                             bundle opened last, or the scratch bundle)
//   SIANN_SHELL_BACKOFF_MS    first restart delay (default 250; cap 40x)
//   SIANN_SHELL_MAX_RESTARTS  consecutive restarts before giving up (default 5)
//   SIANN_SHELL_READY_MS      how long a launch may take to write its ready line
//                             (default 30000)
//   SIANN_SHELL_STOP_GRACE_MS stdin EOF to SIGKILL on quit (default 5000)
//   SIANN_SHELL_KILL_GRACE_MS SIGTERM to SIGKILL on a failed launch, and SIGKILL
//                             to counting the engine gone (default 2000)
//   SIANN_SHELL_TEST=1        exposes the supervisor as globalThis.__siannShell,
//                             and the renderer's timeline as window.__siannTimeline
//   SIANN_USER_DATA           under SIANN_SHELL_TEST only: the user data directory
//                             (the single-instance lock lives there), so tests
//                             never meet the maintainer's running app
//   SIANN_PROJECTS_DIR        under SIANN_SHELL_TEST only: the folder the start
//                             view's form offers in place of Documents, so tests
//                             never write to the real one
//   SIANN_TEST_LANGS          under SIANN_SHELL_TEST only: comma-separated system
//                             languages the renderer's locale detection reads
//                             instead of navigator.languages (e2e pin)
//   SIANN_TEST_CAPABILITIES   under SIANN_SHELL_TEST only: a JSON file whose
//                             object the renderer's session client uses in
//                             place of the engine's engine.capabilities answer
//                             (an engine that lacks methods; m5-ui-loop-click)
//   SIANN_SHELL_PROFILING=1   under SIANN_SHELL_TEST only: serves the profiling
//                             bundle (react-dom/profiling) as renderer.js, so the
//                             renderer's root <Profiler> counts React commits
//   SIANN_SHELL_DEVTOOLS=1    devtools, the View menu's reload and the keys back,
//                             for debugging

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerSaveBlocker,
  protocol,
  session,
  shell,
  systemPreferences,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { keepAudioIo, keepAudioSettings, readAudioRecord, writeAudioChoice, type AudioChoiceFs } from './audio-choice';
import { copyConnectionHandler } from './agent-connection';
import { copyDiagnosticsHandler } from './diagnostics-copy';
import { sourceLinkAllowed } from './source-link';
import { audioMidiSetupHandler } from './audio-midi-setup';
import { microphoneHandlers } from './microphone';
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { isDevtoolsOrReloadKey } from './blocked-keys';
import { engineArgs, engineTestArgs, fidelityEnvironmentArgs, pluginRegistryFile, testCapabilitiesArgs } from './engine-args';
import { renderExists, showTarget, type ExportsFs } from './exports';
import { focusFirstWindow } from './focus';
import { chosenPaths, mediaDialogOptions, mediaFormats, mediaLabel } from './media';
import { menuTemplate, parseMenuModel, type MenuModel } from './menu';
import { IPC_RECORDING, PowerSaveHandler } from './power-save';
import { ProjectAccess } from './project-access';
import { addRecent, bundleExists, defaultFolder, forgetRecent, isBundlePath, launchSession, recentState, scratchBundle, writeRecord, type ProjectsFs, type RecentRecord } from './projects';
import { rendererRequestPath } from './serve';
import { DEFAULT_BACKOFF, EngineSupervisor, type Backoff, type EngineReady, type EngineState } from './supervisor';
import { WindowCloseGuard } from './close-guard';
import { engineIpcHandlers } from './engine-ipc';

// native/libs/protocol/include/siann/protocol/protocol_server.hpp, kAppOrigin.
const APP_SCHEME = 'siann';
const APP_HOST = 'app';
const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;

const IPC_CURRENT = 'siann:engine:current';
const IPC_CHANGED = 'siann:engine:changed';
// The restart state and Retry (m5c-ui-feedback-window): the disconnect banner's countdown.
const IPC_ENGINE_STATE = 'siann:engine:state';
const IPC_ENGINE_STATE_CHANGED = 'siann:engine:state-changed';
const IPC_ENGINE_RETRY = 'siann:engine:retry';
// The close question while recording (m5c-ui-feedback-window; architecture spec, "The close question").
const IPC_WINDOW_CLOSE_ASKED = 'siann:window:close-asked';
const IPC_WINDOW_CLOSE_ANSWER = 'siann:window:close-answer';
const IPC_WINDOW_CLOSE_SHOWN = 'siann:window:close-shown';
const IPC_PROJECT_STATE = 'siann:project:state';
const IPC_PROJECT_CHOOSE_FOLDER = 'siann:project:choose-folder';
const IPC_PROJECT_NEW_TARGET = 'siann:project:new-target';
const IPC_PROJECT_CHOOSE_OPEN = 'siann:project:choose-open';
const IPC_PROJECT_OPENED = 'siann:project:opened';
const IPC_PROJECT_FORGET = 'siann:project:forget';
const IPC_PROJECT_SHOW = 'siann:project:show';
const IPC_PROJECT_SCRATCH = 'siann:project:scratch';
const IPC_PROJECT_CLOSED = 'siann:project:closed';
const IPC_PROJECT_CHANGED = 'siann:project:changed';
const IPC_MEDIA_CHOOSE = 'siann:media:choose';
const IPC_AUDIO_CHOICE = 'siann:audio:choice';
const IPC_AUDIO_KEEP = 'siann:audio:keep';
const IPC_AUDIO_KEEP_SETTINGS = 'siann:audio:keep-settings';
const IPC_AUDIO_KEEP_IO = 'siann:audio:keep-io';
const IPC_AUDIO_MIDI_SETUP = 'siann:audio:audio-midi-setup';
const IPC_AUDIO_MICROPHONE = 'siann:audio:microphone';
const IPC_AUDIO_ASK_MICROPHONE = 'siann:audio:ask-microphone';
const IPC_AUDIO_MICROPHONE_SETTINGS = 'siann:audio:microphone-settings';
const IPC_EXPORT_EXISTS = 'siann:export:exists';
const IPC_SHELL_SHOW = 'siann:shell:show';
const IPC_MENU_SET = 'siann:menu:set';
const IPC_MENU_COMMAND = 'siann:menu:command';
const IPC_MENU_TEXT_FOCUS = 'siann:menu:text-focus';
const IPC_AGENT_COPY_CONNECTION = 'siann:agent:copy-connection';
const IPC_DIAGNOSTICS_COPY = 'siann:diagnostics:copy';
// Under SIANN_SHELL_TEST=1 only: when the first ready line was read (epoch ms),
// the start of the perf scenario's cold start (UI redesign spec 5.6).
const IPC_TEST_READY_AT = 'siann:test:engine-ready-at';

// app/ (this file is app/dist/src/main/main.js).
const APP_DIR = path.resolve(__dirname, '..', '..', '..');
// Static files first, then the compiled renderer scripts.
const RENDERER_ROOTS = [path.join(APP_DIR, 'renderer'), path.join(APP_DIR, 'dist', 'src', 'renderer')];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

interface EngineEndpoint {
  port: number;
  token: string;
}

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const underTest = process.env.SIANN_SHELL_TEST === '1';
const devtools = process.env.SIANN_SHELL_DEVTOOLS === '1';

if (underTest && process.env.SIANN_USER_DATA) app.setPath('userData', process.env.SIANN_USER_DATA);
// Before whenReady (spec, "Process model", Single instance): two shells would run
// two engines on one session bundle.
const primary = app.requestSingleInstanceLock();

function engineExecutable(): string {
  const fromEnv = process.env.SIANN_ENGINE_EXE;
  if (fromEnv) return fromEnv;
  const name = process.platform === 'win32' ? 'siann-engine.exe' : 'siann-engine';
  if (app.isPackaged) return path.join(process.resourcesPath, name);
  return path.join(APP_DIR, '..', 'native', 'build', 'dev', 'apps', 'engine', name);
}

const projectsFs: ProjectsFs = {
  readText: (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  writeText: (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  },
  isFile: (file) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
  isDirectory: (dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  },
  exists: (target) => {
    try {
      fs.lstatSync(target);
      return true;
    } catch {
      return false;
    }
  },
};

// The bundle the engine serves: the launch choice, then each one the renderer reports.
const launchChoice = launchSession({ sessionDir: process.env.SIANN_SESSION_DIR || undefined, userData: app.getPath('userData'), fs: projectsFs });
let currentBundle = launchChoice.bundle;
let startView = launchChoice.startView;
let record: RecentRecord = launchChoice.record;
// The paths this run issued to the renderer: the only ones it may hand back
// for a new project's folder or as the bundle the engine opened.
const access = new ProjectAccess(projectsFs);

function writeRecent(): void {
  try {
    writeRecord(app.getPath('userData'), record, projectsFs);
  } catch {
    // The record is a convenience: a read-only user data directory loses it, not the session.
  }
}
if (launchChoice.write && primary) writeRecent();

function sessionBundle(): string {
  return currentBundle;
}

// The start view's folder: the last New's while it is a directory, else Documents.
function projectsFolder(): string {
  const override = underTest && isBundlePath(process.env.SIANN_PROJECTS_DIR) ? process.env.SIANN_PROJECTS_DIR : undefined;
  return defaultFolder({ kept: record.folder, documents: app.getPath('documents'), override }, projectsFs);
}

function projectState(): { current: string | null; startView: boolean; folder: string; recent: ReturnType<typeof recentState> } {
  return {
    current: startView ? null : currentBundle,
    startView,
    folder: projectsFolder(),
    recent: recentState(record.recent, projectsFs),
  };
}

function positiveInt(name: string): number | undefined {
  const text = process.env[name];
  if (text === undefined || text === '') return undefined;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function backoffFromEnv(): Backoff {
  const backoff: Backoff = { ...DEFAULT_BACKOFF };
  const initial = positiveInt('SIANN_SHELL_BACKOFF_MS');
  if (initial !== undefined) {
    backoff.initialMs = initial;
    backoff.maxMs = initial * 40;
  }
  const maxRestarts = positiveInt('SIANN_SHELL_MAX_RESTARTS');
  if (maxRestarts !== undefined) backoff.maxRestarts = maxRestarts;
  return backoff;
}

function endpointOf(ready: EngineReady | null): EngineEndpoint | null {
  return ready ? { port: ready.port, token: ready.token } : null;
}

// Serves siann://app/<path> from RENDERER_ROOTS; nothing outside them.
async function serveApp(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.host !== APP_HOST) return new Response('not found', { status: 404 });
  const relative = rendererRequestPath(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname), process.env);
  if (relative === null) return new Response('not found', { status: 404 });
  for (const root of RENDERER_ROOTS) {
    const file = path.resolve(root, `.${relative}`);
    if (file !== root && !file.startsWith(root + path.sep)) continue;
    try {
      const body = await fs.promises.readFile(file);
      return new Response(body, {
        headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' },
      });
    } catch {
      // try the next root
    }
  }
  return new Response('not found', { status: 404 });
}

const backoff = backoffFromEnv();
const testArgs = underTest ? engineTestArgs(process.env.SIANN_ENGINE_TEST_ARGS) : undefined;

const supervisor = new EngineSupervisor({
  exe: engineExecutable(),
  args: () =>
    engineArgs({
      session: sessionBundle(),
      platform: process.platform,
      windowHandle: mainWindow && !mainWindow.isDestroyed() ? mainWindow.getNativeWindowHandle() : null,
      backoff,
      pluginRegistry: pluginRegistryFile(app.getPath('userData')),
      testArgs,
    }),
  backoff,
  readyTimeoutMs: positiveInt('SIANN_SHELL_READY_MS'),
  stopGraceMs: positiveInt('SIANN_SHELL_STOP_GRACE_MS'),
  // Epoch ms at sub-ms resolution, the clock the renderer's
  // performance.timeOrigin is on.
  now: () => performance.timeOrigin + performance.now(),
  killGraceMs: positiveInt('SIANN_SHELL_KILL_GRACE_MS'),
  spawn: (exe, args) => spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }),
  schedule: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
});

if (underTest) {
  (globalThis as { __siannShell?: EngineSupervisor }).__siannShell = supervisor;
}

let mainWindow: BrowserWindow | null = null;

function notifyRenderer(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_CHANGED, endpointOf(supervisor.current()));
}

supervisor.on('ready', notifyRenderer);
supervisor.on('exit', notifyRenderer);

// The power-save blocker while recording (m5b-ui-recording; UI redesign 3.5):
// held from the renderer's start of a recording to its end, the window's
// close or the engine's exit.
const powerSave = new PowerSaveHandler(powerSaveBlocker);
supervisor.on('exit', () => powerSave.release('engine'));
ipcMain.on(IPC_RECORDING, (event, value: unknown) => {
  if (!fromApp(event) || typeof value !== 'boolean') return;
  powerSave.recording(value);
});
supervisor.on('protocol-error', notifyRenderer);
// A give-up is the disconnect banner's (m5c-ui-feedback-window; UI redesign
// 11.1): no message box; the exit code and stderr are About's.
supervisor.on('gave-up', notifyRenderer);
supervisor.on('state', (state: EngineState) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_ENGINE_STATE_CHANGED, state);
});

// Closing the window while it records asks the renderer first (close-guard.ts).
const closeGuard = new WindowCloseGuard({
  schedule: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  recording: () => powerSave.held(),
  ask: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_WINDOW_CLOSE_ASKED);
  },
  close: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  },
});

ipcMain.handle(IPC_CURRENT, () => endpointOf(supervisor.current()));
const engineIpc = engineIpcHandlers({ fromApp: (event) => fromApp(event as IpcMainEvent), supervisor });
ipcMain.handle(IPC_ENGINE_STATE, (event) => engineIpc.state(event));
ipcMain.on(IPC_ENGINE_RETRY, (event) => engineIpc.retry(event));
ipcMain.on(IPC_WINDOW_CLOSE_SHOWN, (event) => {
  if (fromApp(event)) closeGuard.shown();
});
ipcMain.on(IPC_WINDOW_CLOSE_ANSWER, (event, close: unknown) => {
  if (fromApp(event) && typeof close === 'boolean') closeGuard.answer(close);
});
if (underTest) ipcMain.handle(IPC_TEST_READY_AT, () => supervisor.firstReadyAt());

// Only the window's own page, served from siann://app, reaches the project and menu handlers.
function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  return mainWindow !== null && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && url.startsWith(`${APP_SCHEME}://${APP_HOST}/`);
}

function notifyProject(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_PROJECT_CHANGED, projectState());
}

ipcMain.handle(IPC_PROJECT_STATE, (event) => (fromApp(event) ? projectState() : null));

// The MCP connection settings on the clipboard (m5c-ui-plans): a boolean back, never the text.
ipcMain.handle(
  IPC_AGENT_COPY_CONNECTION,
  copyConnectionHandler({
    fromApp: (event) => fromApp(event as IpcMainInvokeEvent),
    current: () => supervisor.current(),
    writeText: (text) => clipboard.writeText(text),
  }),
);
// About's Copy diagnostics (m5c-ui-feedback-window): the text the panel shows, without the engine's token or MCP key; a boolean back.
ipcMain.handle(
  IPC_DIAGNOSTICS_COPY,
  copyDiagnosticsHandler({
    fromApp: (event) => fromApp(event as IpcMainInvokeEvent),
    current: () => supervisor.current(),
    writeText: (text) => clipboard.writeText(text),
  }),
);

// The kept audio device (m5c-ui-device-choice): this computer's, in user data.
const audioFs: AudioChoiceFs = { readText: projectsFs.readText, writeText: projectsFs.writeText, rename: (from, to) => fs.renameSync(from, to) };
ipcMain.handle(IPC_AUDIO_CHOICE, (event) => (fromApp(event) ? readAudioRecord(app.getPath('userData'), audioFs) : null));
ipcMain.on(IPC_AUDIO_KEEP, (event, choice: unknown) => {
  if (fromApp(event)) writeAudioChoice(app.getPath('userData'), choice, audioFs);
});
// m5c-ui-setup-complete: a device's remembered rate and buffer size, or null to forget them.
ipcMain.on(IPC_AUDIO_KEEP_SETTINGS, (event, id: unknown, values: unknown) => {
  if (fromApp(event)) keepAudioSettings(app.getPath('userData'), id, values, audioFs);
});
// m5c-ui-io-names: a device's channel names, linked pairs and main pair, or null to forget them.
ipcMain.on(IPC_AUDIO_KEEP_IO, (event, id: unknown, entry: unknown) => {
  if (fromApp(event)) keepAudioIo(app.getPath('userData'), id, entry, audioFs);
});
// macOS: Audio MIDI Setup in place of an engine control panel (m5c-ui-setup-complete).
const audioMidiSetup = audioMidiSetupHandler(
  {
    platform: process.platform,
    open: (bundle) =>
      new Promise<void>((resolve, reject) => {
        execFile('open', ['-b', bundle], (error) => (error ? reject(error) : resolve()));
      }),
  },
  (event) => fromApp(event as IpcMainInvokeEvent),
);
ipcMain.handle(IPC_AUDIO_MIDI_SETUP, (event) => audioMidiSetup(event));
// macOS's microphone permission (m5c-ui-status-first-run): its status, asking once, and its pane of System Settings.
const microphone = microphoneHandlers(
  {
    platform: process.platform,
    systemPreferences: {
      // Electron has these on macOS only; elsewhere microphone.ts never calls them.
      getMediaAccessStatus: (type) => systemPreferences.getMediaAccessStatus(type),
      askForMediaAccess: (type) => systemPreferences.askForMediaAccess(type),
    },
    shell: { openExternal: (url) => shell.openExternal(url) },
  },
  (event) => fromApp(event as IpcMainInvokeEvent),
);
ipcMain.handle(IPC_AUDIO_MICROPHONE, (event) => microphone.status(event));
ipcMain.handle(IPC_AUDIO_ASK_MICROPHONE, (event) => microphone.ask(event));
ipcMain.handle(IPC_AUDIO_MICROPHONE_SETTINGS, (event) => microphone.openSettings(event));

// The start view's Browse…: a folder for new projects (m5c-ui-start-projects).
ipcMain.handle(IPC_PROJECT_CHOOSE_FOLDER, async (event) => {
  if (!fromApp(event) || !mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, { defaultPath: access.browseFrom(projectsFolder()), properties: ['openDirectory', 'createDirectory'] });
  return access.chosenFolder(result.canceled ? undefined : result.filePaths[0]);
});

// The form's name in a folder: the path the shell makes, whether something is
// there, the first free name, or why a folder cannot carry the name. The
// folder is the default or one Browse… returned in this run; for any other
// the answer is null and the disk is not asked (project-access.ts).
ipcMain.handle(IPC_PROJECT_NEW_TARGET, (event, request: unknown) => {
  if (!fromApp(event) || typeof request !== 'object' || request === null) return null;
  const asked = request as { folder?: unknown; name?: unknown; numbered?: unknown };
  return access.newTarget({ folder: asked.folder, name: asked.name, numbered: asked.numbered === true }, projectsFolder());
});

// Remove from list: the record loses the entry; nothing on disk changes.
ipcMain.handle(IPC_PROJECT_FORGET, (event, bundle: unknown) => {
  if (!fromApp(event) || !isBundlePath(bundle)) return;
  record = { ...record, recent: forgetRecent(record.recent, bundle) };
  writeRecent();
  notifyProject();
});

// Show in File Manager on a recent row: only a path the record holds, while it is there.
ipcMain.handle(IPC_PROJECT_SHOW, (event, bundle: unknown) => {
  if (!fromApp(event) || !isBundlePath(bundle)) return false;
  const listed = forgetRecent(record.recent, bundle).length !== record.recent.length;
  if (!listed || !projectsFs.exists(bundle)) return false;
  shell.showItemInFolder(path.resolve(bundle));
  return true;
});

// Close Project: the scratch bundle, and whether the engine must create it.
ipcMain.handle(IPC_PROJECT_SCRATCH, (event) => {
  if (!fromApp(event)) return null;
  const scratch = scratchBundle(app.getPath('userData'));
  return { path: scratch, exists: bundleExists(scratch, projectsFs) };
});

// The engine serves the scratch bundle again: the start view (an engine restart opens it).
ipcMain.on(IPC_PROJECT_CLOSED, (event) => {
  if (!fromApp(event)) return;
  currentBundle = scratchBundle(app.getPath('userData'));
  startView = true;
  notifyProject();
});

// Open: an existing bundle's folder.
ipcMain.handle(IPC_PROJECT_CHOOSE_OPEN, async (event) => {
  if (!fromApp(event) || !mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  return access.chosenBundle(result.canceled ? undefined : result.filePaths[0]);
});

// The Media tab's Import (m5b-ui-media): one or more audio files of the
// formats the engine lists, absolute paths only; [] when cancelled.
ipcMain.handle(IPC_MEDIA_CHOOSE, async (event, request: unknown) => {
  if (!fromApp(event) || !mainWindow) return [];
  const asked = (typeof request === 'object' && request !== null ? request : {}) as { formats?: unknown; label?: unknown };
  const options = mediaDialogOptions(mediaFormats(asked.formats), mediaLabel(asked.label));
  const result = await dialog.showOpenDialog(mainWindow, { properties: [...options.properties], filters: options.filters });
  return chosenPaths(result);
});

// Exports (m5c-ui-export): the renderer names a render, the path is made from the open bundle (exports.ts).
const exportsFs: ExportsFs = { exists: (file) => fs.existsSync(file) };
ipcMain.handle(IPC_EXPORT_EXISTS, (event, name: unknown) => (fromApp(event) ? renderExists(projectState().current, name, exportsFs) : null));
ipcMain.handle(IPC_SHELL_SHOW, (event, target: unknown) => {
  const file = fromApp(event) ? showTarget(projectState().current, target, exportsFs) : null;
  if (file !== null) shell.showItemInFolder(file);
  return file !== null;
});

// The engine created or opened the bundle: it is the current one (an engine
// restart opens it) and the newest of the record; a New keeps its folder for
// the next one. Only a path this run issued is taken (a new target, the Open
// dialog's, a recent entry), and the folder only from a new target's.
ipcMain.on(IPC_PROJECT_OPENED, (event, bundle: unknown, created: unknown) => {
  const opened = fromApp(event) ? access.opened(bundle, created, record.recent) : null;
  if (opened === null) return;
  currentBundle = opened.bundle;
  startView = false;
  record = {
    recent: addRecent(record.recent, currentBundle, new Date(), scratchBundle(app.getPath('userData'))),
    folder: opened.folder ?? record.folder,
  };
  writeRecent();
  notifyProject();
});

let menuModel: MenuModel | null = null;
// A text field has the focus in the window (m5b-ui-keymap): the Edit menu's text items act on it.
let textFocused = false;

function applyMenu(): void {
  const template = menuTemplate(menuModel, {
    platform: process.platform,
    devtools,
    send: (command) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_MENU_COMMAND, command);
    },
    textFocused: () => textFocused,
    textEdit: (action) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents[action]();
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.on(IPC_MENU_TEXT_FOCUS, (event, value: unknown) => {
  if (!fromApp(event) || typeof value !== 'boolean') return;
  textFocused = value;
});

ipcMain.on(IPC_MENU_SET, (event, value: unknown) => {
  if (!fromApp(event)) return;
  const model = parseMenuModel(value);
  if (!model) return;
  menuModel = model;
  applyMenu();
});


function denyPermissions(): void {
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler(() => false);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    // The redesign's reference size; the shell lays out down to 960x600 (UI
    // redesign spec 2.4).
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    useContentSize: true,
    title: 'SIANN',
    webPreferences: {
      // Meters and the transport keep running behind a plugin editor window
      // (spec 5.7); the draw loops still stop when the page is hidden.
      backgroundThrottling: false,
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: devtools,
      // The renderer's test hooks (window.__siannTimeline, window.__siannLocale)
      // and the pinned system languages, under SIANN_SHELL_TEST=1 only.
      additionalArguments: underTest
        ? [
            '--siann-test-hooks',
            ...(process.env.SIANN_TEST_LANGS ? [`--siann-test-langs=${process.env.SIANN_TEST_LANGS}`] : []),
            ...testCapabilitiesArgs(process.env, (file) => fs.readFileSync(file, 'utf8')),
            // The fidelity run's device and build (m5-ui-alignment-chrome).
            ...fidelityEnvironmentArgs(process.env),
          ]
        : [],
    },
  });
  // No window.open opens a window. The source link alone (the running engine's
  // about.source.url, or a path under it) is handed to the browser
  // (m5c-ui-feedback-window; source-link.ts); every other address is denied.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (sourceLinkAllowed(url, supervisor.current()?.about)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('close', (event) => closeGuard.onClose(event));
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (!devtools && isDevtoolsOrReloadKey(input)) event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    powerSave.release('window');
  });
  void mainWindow.loadURL(APP_URL);
}

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting) return;
  // While a recording runs the window asks first (close-guard.ts); its close quits.
  if (mainWindow && !mainWindow.isDestroyed() && powerSave.held()) {
    event.preventDefault();
    mainWindow.close();
    return;
  }
  // Stop the engine first; stop() is bounded even if the engine never exits.
  event.preventDefault();
  quitting = true;
  // The renderer's localStorage (the UI locale, siann.locale) is written lazily:
  // flush it before the process goes. (A second instance quits before ready,
  // when there is no session to touch.)
  if (app.isReady()) session.defaultSession.flushStorageData();
  void supervisor.stop().finally(() => app.quit());
});

app.on('window-all-closed', () => app.quit());

if (!primary) {
  // Another shell holds the lock and has been told (second-instance); no engine here.
  app.quit();
} else {
  app.on('second-instance', () => focusFirstWindow(app, mainWindow, process.platform));

  void app.whenReady().then(() => {
    // Before any page loads: the renderer needs no permission, the engine owns audio.
    denyPermissions();
    // Role items without toggleDevTools, reload and forceReload (and no View
    // menu, which holds them) until the renderer sends its model; the same
    // menu packaged or not.
    applyMenu();
    protocol.handle(APP_SCHEME, serveApp);
    // The window first: the engine is told its handle at launch.
    createWindow();
    supervisor.start();
  });
}

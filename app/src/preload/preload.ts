// The preload bridge (contextIsolation on, sandboxed): the renderer gets the
// engine's {port, token} and change notifications, the shell's project
// record and folder dialogs, and the application menu's two directions
// (m5b-ui-project), the audio file dialog and a dropped file's path
// (m5b-ui-media), a recording's start and end for the power-save blocker
// (m5b-ui-recording), the kept audio device (m5c-ui-device-choice), and
// whether a render exists and showing it or the project in the file manager
// (m5c-ui-export; a name goes out, never a path), and putting the MCP
// connection settings on the clipboard (m5c-ui-plans: the answer is true or
// false), nothing else. The MCP token never leaves the main process.

import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type { EngineState } from '../main/supervisor';

// The renderer arguments main.ts adds under SIANN_SHELL_TEST=1.
const TEST_HOOKS_ARG = '--siann-test-hooks';
const TEST_LANGS_ARG = '--siann-test-langs=';
const TEST_CAPABILITIES_ARG = '--siann-test-capabilities=';
const TEST_ENVIRONMENT_ARG = '--siann-test-environment=';

interface EngineEndpoint {
  port: number;
  token: string;
}

function endpoint(value: unknown): EngineEndpoint | null {
  if (typeof value !== 'object' || value === null) return null;
  const { port, token } = value as Record<string, unknown>;
  return typeof port === 'number' && typeof token === 'string' ? { port, token } : null;
}

// Under SIANN_SHELL_TEST=1 the main process adds the argument, and the renderer
// exposes its test hooks (window.__siannTimeline, window.__siannLocale);
// window.siann stays as it is. SIANN_TEST_LANGS, when set, is the system
// language list the test pins (the renderer's locale detection reads it first);
// SIANN_TEST_CAPABILITIES, when set, is the engine.capabilities answer the
// session client uses instead of the engine's.
if (process.argv.includes(TEST_HOOKS_ARG)) {
  const langs = process.argv.find((arg) => arg.startsWith(TEST_LANGS_ARG));
  const languages = langs ? langs.slice(TEST_LANGS_ARG.length).split(',').filter(Boolean) : undefined;
  const caps = process.argv.find((arg) => arg.startsWith(TEST_CAPABILITIES_ARG));
  const capabilities: unknown = caps ? JSON.parse(decodeURIComponent(caps.slice(TEST_CAPABILITIES_ARG.length))) : undefined;
  // SIANN_FIDELITY_ENVIRONMENT, when set: the device and build the fidelity run shows.
  const env = process.argv.find((arg) => arg.startsWith(TEST_ENVIRONMENT_ARG));
  const environment: unknown = env ? JSON.parse(decodeURIComponent(env.slice(TEST_ENVIRONMENT_ARG.length))) : undefined;
  contextBridge.exposeInMainWorld('siannTest', {
    timelineHooks: true,
    // When the main process read the engine's first ready line (epoch ms), or
    // null before it: the start of the perf scenario's cold start.
    engineReadyAt: async (): Promise<number | null> => {
      const at: unknown = await ipcRenderer.invoke('siann:test:engine-ready-at');
      return typeof at === 'number' && Number.isFinite(at) ? at : null;
    },
    ...(languages ? { languages } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(environment !== undefined ? { environment } : {}),
  });
}

// The shell's record of bundles (m5b-ui-project, m5c-ui-start-projects):
// {current, startView, folder, recent: [{path, name, folder, openedAt,
// missing}]}, checked field by field.
interface RecentEntry {
  path: string;
  name: string;
  folder: string;
  openedAt: string | null;
  missing: boolean;
}

interface ProjectState {
  current: string | null;
  startView: boolean;
  folder: string | null;
  recent: RecentEntry[];
}

function recentEntry(value: unknown): RecentEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const { path, name, folder, openedAt, missing } = value as Record<string, unknown>;
  if (typeof path !== 'string' || typeof name !== 'string' || typeof folder !== 'string' || typeof missing !== 'boolean') return null;
  if (openedAt !== null && typeof openedAt !== 'string') return null;
  return { path, name, folder, openedAt, missing };
}

function projectState(value: unknown): ProjectState | null {
  if (typeof value !== 'object' || value === null) return null;
  const { current, startView, folder, recent } = value as Record<string, unknown>;
  if ((current !== null && typeof current !== 'string') || typeof startView !== 'boolean' || !Array.isArray(recent)) return null;
  const entries = recent.map(recentEntry).filter((entry): entry is RecentEntry => entry !== null);
  return { current, startView, folder: typeof folder === 'string' && folder.length > 0 ? folder : null, recent: entries };
}

// The shell's answer for a folder and a name (projects.ts newTarget).
interface NewTarget {
  folder: string;
  path: string | null;
  exists: boolean;
  free: string | null;
  reason: string | null;
}

function newTarget(value: unknown): NewTarget | null {
  if (typeof value !== 'object' || value === null) return null;
  const { folder, path, exists, free, reason } = value as Record<string, unknown>;
  if (typeof folder !== 'string' || typeof exists !== 'boolean') return null;
  if ((path !== null && typeof path !== 'string') || (free !== null && typeof free !== 'string') || (reason !== null && typeof reason !== 'string')) return null;
  return { folder, path, exists, free, reason };
}

// The supervisor's restart state (m5c-ui-feedback-window), checked again here.
function engineState(value: unknown): EngineState | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.kind === 'launching' || v.kind === 'running') return { kind: v.kind };
  if (v.kind !== 'restarting' && v.kind !== 'gave-up') return null;
  const code = typeof v.code === 'number' && Number.isInteger(v.code) ? v.code : null;
  const signal = typeof v.signal === 'string' ? v.signal : null;
  const stderr = Array.isArray(v.stderr) ? v.stderr.filter((line): line is string => typeof line === 'string').slice(-50) : [];
  if (v.kind === 'gave-up') return { kind: 'gave-up', code, signal, stderr };
  if (typeof v.inMs !== 'number' || !Number.isFinite(v.inMs) || v.inMs < 0 || typeof v.attempt !== 'number' || !Number.isInteger(v.attempt)) return null;
  return { kind: 'restarting', inMs: v.inMs, attempt: v.attempt, code, signal, stderr };
}

const pathOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

contextBridge.exposeInMainWorld('siann', {
  engine: {
    current: async (): Promise<EngineEndpoint | null> => endpoint(await ipcRenderer.invoke('siann:engine:current')),
    onChange: (callback: (next: EngineEndpoint | null) => void): void => {
      ipcRenderer.on('siann:engine:changed', (_event, value: unknown) => callback(endpoint(value)));
    },
    // The restart state and Retry (m5c-ui-feedback-window: the disconnect banner).
    state: async (): Promise<EngineState | null> => engineState(await ipcRenderer.invoke('siann:engine:state')),
    onState: (callback: (state: EngineState) => void): void => {
      ipcRenderer.on('siann:engine:state-changed', (_event, value: unknown) => {
        const state = engineState(value);
        if (state) callback(state);
      });
    },
    retry: (): void => ipcRenderer.send('siann:engine:retry'),
  },
  // Closing the window while it records (m5c-ui-feedback-window): the main
  // process asks; the renderer answers whether to close.
  window: {
    onCloseAsked: (callback: () => void): void => {
      ipcRenderer.on('siann:window:close-asked', () => callback());
    },
    closeShown: (): void => ipcRenderer.send('siann:window:close-shown'),
    answerClose: (close: boolean): void => {
      if (typeof close === 'boolean') ipcRenderer.send('siann:window:close-answer', close);
    },
  },
  // Projects (m5b-ui-project, m5c-ui-start-projects): the record, the
  // shell's folder dialogs, the path of a new project's name, the report of
  // a bundle the engine created or opened, Remove from list, Show in File
  // Manager on a recent row, and Close Project's scratch bundle.
  project: {
    state: async (): Promise<ProjectState | null> => projectState(await ipcRenderer.invoke('siann:project:state')),
    chooseFolder: async (): Promise<string | null> => pathOrNull(await ipcRenderer.invoke('siann:project:choose-folder')),
    newTarget: async (request: { folder: string; name: string; numbered?: boolean }): Promise<NewTarget | null> =>
      newTarget(await ipcRenderer.invoke('siann:project:new-target', { folder: request.folder, name: request.name, numbered: request.numbered === true })),
    chooseOpen: async (): Promise<string | null> => pathOrNull(await ipcRenderer.invoke('siann:project:choose-open')),
    opened: (path: string, created?: boolean): void => {
      if (typeof path === 'string') ipcRenderer.send('siann:project:opened', path, created === true);
    },
    forget: async (path: string): Promise<void> => {
      if (typeof path === 'string') await ipcRenderer.invoke('siann:project:forget', path);
    },
    show: async (path: string): Promise<boolean> => typeof path === 'string' && (await ipcRenderer.invoke('siann:project:show', path)) === true,
    scratch: async (): Promise<{ path: string; exists: boolean } | null> => {
      const value = (await ipcRenderer.invoke('siann:project:scratch')) as { path?: unknown; exists?: unknown } | null;
      return value && typeof value.path === 'string' && typeof value.exists === 'boolean' ? { path: value.path, exists: value.exists } : null;
    },
    closed: (): void => ipcRenderer.send('siann:project:closed'),
    onChange: (callback: (state: ProjectState) => void): void => {
      ipcRenderer.on('siann:project:changed', (_event, value: unknown) => {
        const state = projectState(value);
        if (state) callback(state);
      });
    },
  },
  // Importing audio (m5b-ui-media): the shell's file dialog for the Media
  // tab's Import, and the path of a file dropped on the window.
  media: {
    choose: async (request: { formats: readonly string[]; label: string }): Promise<string[]> => {
      const chosen: unknown = await ipcRenderer.invoke('siann:media:choose', request);
      return Array.isArray(chosen) ? chosen.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
    },
    pathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
  // Exports (m5c-ui-export): the shell makes the path from the render's name.
  exports: {
    exists: async (name: string): Promise<boolean | null> => {
      const exists: unknown = await ipcRenderer.invoke('siann:export:exists', name);
      return typeof exists === 'boolean' ? exists : null;
    },
  },
  // The Plans tab's Copy connection settings (m5c-ui-plans): the main process
  // writes the MCP address and key to the clipboard; only whether it did comes back.
  copyAgentConnection: async (): Promise<boolean> => (await ipcRenderer.invoke('siann:agent:copy-connection')) === true,
  // About's Copy diagnostics (m5c-ui-feedback-window): the main process writes
  // the text the panel shows, the engine's token and MCP key taken out; only
  // whether it did comes back.
  copyDiagnostics: async (text: string): Promise<boolean> => (await ipcRenderer.invoke('siann:diagnostics:copy', text)) === true,
  shell: {
    show: async (target: { kind: 'project' } | { kind: 'render'; name: string }): Promise<boolean> => (await ipcRenderer.invoke('siann:shell:show', target)) === true,
  },
  // The power-save blocker while recording (m5b-ui-recording): the renderer
  // says when a recording starts and ends.
  power: {
    recording: (on: boolean): void => {
      if (typeof on === 'boolean') ipcRenderer.send('siann:power:recording', on);
    },
  },
  // The kept audio device (m5c-ui-device-choice): the shell's record in user
  // data, {output, input | null, settings} or null; the main process checks
  // what is kept. m5c-ui-setup-complete: `settings` holds the rate and buffer
  // size remembered per device ({} when none), and output and input are null
  // when the record holds settings without a choice. m5c-ui-io-names: `io`
  // holds the channels' names, linked pairs and main pair per device ({} when
  // none); the renderer checks each entry again (model/io-names.ts).
  audio: {
    choice: async (): Promise<{ output: string | null; input: string | null; settings: Record<string, { sampleRate?: number; bufferFrames?: number }>; io: Record<string, unknown> } | null> => {
      const value: unknown = await ipcRenderer.invoke('siann:audio:choice');
      if (typeof value !== 'object' || value === null) return null;
      const { output, input, settings, io } = value as Record<string, unknown>;
      if (!(output === null || typeof output === 'string') || !(input === null || typeof input === 'string')) return null;
      const kept = settings !== null && typeof settings === 'object' ? (settings as Record<string, { sampleRate?: number; bufferFrames?: number }>) : {};
      const names = io !== null && typeof io === 'object' && !Array.isArray(io) ? (io as Record<string, unknown>) : {};
      return { output, input: output === null ? null : input, settings: kept, io: names };
    },
    keepIo: (id: string, entry: unknown): void => {
      ipcRenderer.send('siann:audio:keep-io', id, entry === null ? null : JSON.parse(JSON.stringify(entry)));
    },
    keep: (choice: { output: string; input: string | null }): void => {
      ipcRenderer.send('siann:audio:keep', { output: choice.output, input: choice.input });
    },
    keepSettings: (id: string, values: { sampleRate?: number; bufferFrames?: number } | null): void => {
      const sent = values === null ? null : { ...(values.sampleRate !== undefined ? { sampleRate: values.sampleRate } : {}), ...(values.bufferFrames !== undefined ? { bufferFrames: values.bufferFrames } : {}) };
      ipcRenderer.send('siann:audio:keep-settings', id, sent);
    },
    // macOS: opens Audio MIDI Setup; false elsewhere.
    openAudioMidiSetup: async (): Promise<boolean> => (await ipcRenderer.invoke('siann:audio:audio-midi-setup')) === true,
    // macOS's microphone permission (m5c-ui-status-first-run): granted,
    // denied, restricted or not-determined (granted off macOS); asking once;
    // and the microphone's pane of System Settings.
    microphone: async (): Promise<string | null> => {
      const value: unknown = await ipcRenderer.invoke('siann:audio:microphone');
      return typeof value === 'string' ? value : null;
    },
    askMicrophone: async (): Promise<string | null> => {
      const value: unknown = await ipcRenderer.invoke('siann:audio:ask-microphone');
      return typeof value === 'string' ? value : null;
    },
    openMicrophoneSettings: async (): Promise<void> => {
      await ipcRenderer.invoke('siann:audio:microphone-settings');
    },
  },
  // The application menu (m5b-ui-project): the renderer's model out, the
  // command id of a click in.
  menu: {
    set: (model: unknown): void => ipcRenderer.send('siann:menu:set', model),
    // m5b-ui-keymap: whether a text field has the focus (the Edit menu's text items act on it).
    textFocus: (focused: boolean): void => {
      if (typeof focused === 'boolean') ipcRenderer.send('siann:menu:text-focus', focused);
    },
    onCommand: (callback: (command: string) => void): void => {
      ipcRenderer.on('siann:menu:command', (_event, value: unknown) => {
        if (typeof value === 'string') callback(value);
      });
    },
  },
});

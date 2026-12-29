// The renderer entry (bundled by scripts/bundle-renderer.js). It connects a
// SessionClient to the engine endpoint the preload bridge hands over
// (Protocol v0 item 2: the first frame is {type: "auth", token}), reconnects
// when the socket closes or the shell announces a new engine, keeps the read
// model in step with the engine (protocol-events-v1.md, "Client read model"),
// opens the realtime channel beside it (meters) and the fader gesture
// controller over it (protocol-gestures-v0.md), fetches peak pyramids from the
// same engine (Protocol v0 item 23), mirrors the engine's plans for plan
// review (Protocol v0 item 25), and mounts the React chrome. The UI locale
// (m5-ui-i18n) follows navigator.languages, or a stored manual choice, and
// sets <html lang> on start and on every switch. The zone layout
// (m5-ui-shell) is read from and kept in localStorage (siann.layout.v1), and
// the key commands' registry is made here for the shell and the zones. The
// connection phase and the toast store (m5-ui-connection) are made here too:
// each reconnect pushes a toast naming the recovered revision.
//
// This is the only renderer file that names the shell's preload bridge
// (UI redesign spec 5.8): in a plain browser tab it is absent and the
// renderer stays disconnected. Under SIANN_SHELL_TEST=1
// (the preload's window.siannTest) the timeline's test hooks are
// window.__siannTimeline, the mixer's meter canvas is window.__siannMeters,
// the sample editor's hooks are window.__siannEditor and the Channel zone's
// meter canvas window.__siannChannelMeters (m5b-ui-editor-channel),
// the plan review's ghosts are window.__siannGhosts (m5b-ui-ghosts),
// the locale store is window.__siannLocale (which accepts the pseudo-locale),
// window.siannTest.languages, when the test pinned them, stands in for
// navigator.languages, window.__siannClient hands the e2e tests the session
// client's log of requests refused as disconnected, of requests sent and of
// the engine's answers, window.__siannLoad the DSP load last polled
// (m5b-ui-meter), window.siannTest.capabilities, when the test gave
// SIANN_TEST_CAPABILITIES, is the engine.capabilities answer the session
// client uses instead of the engine's (m5-ui-loop-click),
// window.siannTest.environment, when the fidelity run gave
// SIANN_FIDELITY_ENVIRONMENT, is the device and build the session client
// answers in place of the engine's (m5-ui-alignment-chrome), and
// a <Profiler> at the
// root counts React commits in window.__siannCommits, and each <Counted id>
// (shell/Counted.tsx) those under it in window.__siannCommitsBy[id]. Only the profiling
// bundle (renderer.profiling.js, served under SIANN_SHELL_PROFILING=1) calls
// onRender; in the production bundle the count stays absent (UI redesign
// spec 5.6).
//
// Projects (m5b-ui-project): the bridge's project half (the shell's record of
// bundles, its folder dialogs and the report of a bundle the engine opened)
// becomes the ProjectController's ShellPort here, and its menu half carries
// the application menu's model (shell/app-menu.ts), sent again on every
// locale, capability or recent-list change, and the command ids of the
// clicks, run through the CommandRegistry. In a plain tab both are absent,
// and so are New, Open and the recent list. The window title is the
// session's name, the saved mark after it while the head is newer than the
// last save, and the app's name.

import { guardLeave, LeaveQuestion, recordedNow, RecordedWatch, waitUntilIdle, type LeaveAction } from './model/close-question';
import { EngineStateStore } from './model/engine-state';
import { liveWitness, LossWatch } from './model/loss-report';
import { UndoOffer } from './model/undo-offer';
import { retryAction } from './shell/ConnectionBanner';
import type { ShellFeedback } from './shell/Shell';
import { PanelFlag } from './shell/StatusBar';
import type { EngineState } from '../main/supervisor';
import { Profiler, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { COMMAND_IDS, CommandRegistry, type CommandId } from './keys/commands';
import { isTextField, platformOf } from './keys/dispatcher';
import { createLocaleStore, htmlLang, type Locale, type LocaleStorage, type LocaleStore } from './i18n/locale';
import { installLocaleStore, translator, useT } from './i18n/t';
import { forgetLanToken, lanEndpoint, lanStart, pairWithEngine, storeLanToken, type TokenStore } from './shell/lan-endpoint';
import { PairingScreen } from './shell/PairingScreen';
import { ConnectionPhaseStore } from './model/connection-phase';
import { EngineStatusStore, type EngineLoad } from './model/engine-status';
import { GestureController } from './model/gesture-controller';
import { PeaksCache } from './model/peaks-cache';
import { BranchSnapshotStore } from './model/branch-snapshot';
import { AgentStore } from './model/agents';
import { RequestStore } from './model/request-store';
import { PlanStore } from './model/plan-store';
import { ReviewStore } from './model/review-store';
import type { Ghost } from './plans/ghosts';
import { RealtimeClient, type RealtimeSocket } from './model/realtime-client';
import { HeardLatch, type HeardLatchReading } from './model/heard-latch';
import { UndoHistory } from './model/undo-history';
import { SessionClient, type AnsweredRequest, type EngineEndpoint, type SentRequest, type SocketLike, type TestEnvironment } from './model/session-client';
import { LoopClickController, TransportStateStore, clientCapabilities } from './model/loop-click';
import { ArmStore, passRefusalDetail, passRefusalLine } from './model/arm-store';
import { AutomationController } from './model/automation-control';
import { RecordController, RecordStore, continuedLine, earlyEndLine } from './model/record';
import { capabilitySelector, type Capabilities } from './model/capabilities';
import type { NewTarget } from './model/new-project';
import { ProjectController, SavedMark, type ShellPort, type ShellProjectState } from './model/project';
import { DeviceChoice, type DeviceNotice, type StoredAudio } from './model/device-choice';
import { deviceName, type DeviceSelection } from './model/device-groups';
import { InputLevels } from './model/input-levels';
import type { IoEntry } from './model/io-names';
import { IoNamesStore } from './model/io-names-store';
import { MainOutputKeeper } from './model/main-output';
import type { IoHost } from './shell/io-context';
import type { DeviceSettings } from './model/device-settings';
import { StudioSetupController, noticeLine } from './model/studio-setup';
import { appMenuModel, localeOfMenuCommand, runMenuCommand, type MenuModel } from './shell/app-menu';
import { TransportController } from './model/transport';
import { createLayoutStore } from './shell/layout-store';
import { RecordCards } from './shell/record-context';
import { announceDeviceChanges, announceReconnects, ToastStore } from './shell/toast-store';
import { DeviceListStore } from './model/device-list';
import { setCommitSink } from './shell/Counted';
import { displayWrites, transportEnabled } from './shell/Transport';
import { laneValueFrames } from './timeline/LaneHeads';
import type { MeterTestHooks } from './mixer/MixerMeters';
import type { EditorTestHooks } from './editor/SampleEditorCanvas';
import { PickerController } from './mixer/picker';
import { createRecentPlugins } from './mixer/plugin-recent';
import { BusSelection } from './mixer/bus-selection';
import { PluginActions } from './model/plugin-actions';
import { createFrameRecorder, installFrameMarks, readyLineAt, type FrameTestHooks } from './perf/frame-marks';
import type { TimelineTestHooks } from './timeline/TimelineCanvas';
import type { MediaBridge } from './model/media-bridge';
import { GUARD_REASON, structuralBlocked } from './model/edit-guard';
import { Exporter } from './model/export-job';
import { ExportController } from './model/export-controller';
import { RenameController } from './model/rename';
import { MediaImporter, type ImportResult } from './model/media-import';
import type { MediaHost } from './media/MediaTab';

// package.json's version, defined by scripts/bundle-renderer.js.
declare const __SIANN_APP_VERSION__: string | undefined;

declare global {
  interface Window {
    // The preload bridge; absent in a plain browser tab.
    siann?: {
      engine: {
        current(): Promise<EngineEndpoint | null>;
        onChange(callback: (next: EngineEndpoint | null) => void): void;
        state?(): Promise<EngineState | null>;
        onState?(callback: (state: EngineState) => void): void;
        retry?(): void;
      };
      window?: {
        onCloseAsked(callback: () => void): void;
        closeShown(): void;
        answerClose(close: boolean): void;
      };
      // The shell's record of bundles, its folder dialogs and the paths it
      // makes (m5b-ui-project, m5c-ui-start-projects).
      project?: {
        state(): Promise<ShellProjectState | null>;
        chooseFolder(): Promise<string | null>;
        newTarget(request: { folder: string; name: string; numbered?: boolean }): Promise<NewTarget | null>;
        chooseOpen(): Promise<string | null>;
        opened(path: string, created?: boolean): void;
        forget(path: string): Promise<void>;
        show(path: string): Promise<boolean>;
        scratch(): Promise<{ path: string; exists: boolean } | null>;
        closed(): void;
        onChange(callback: (state: ShellProjectState) => void): void;
      };
      // Importing audio (m5b-ui-media): the shell's file dialog and a dropped file's path.
      media?: MediaBridge;
      // Exports (m5c-ui-export): whether a render's file exists (null: the shell
      // cannot tell), and the project or a render in the file manager; names only.
      exports?: { exists(name: string): Promise<boolean | null> };
      shell?: { show(target: { kind: 'project' } | { kind: 'render'; name: string }): Promise<boolean> };
      // The Plans tab's Copy connection settings (m5c-ui-plans): true once the
      // main process put the MCP address and key on the clipboard; never the text.
      copyAgentConnection?(): Promise<boolean>;
      // About's Copy diagnostics (m5c-ui-feedback-window): true once the main
      // process put the text on the clipboard, without the engine's token or MCP key.
      copyDiagnostics?(text: string): Promise<boolean>;
      // The power-save blocker while recording (m5b-ui-recording).
      power?: { recording(on: boolean): void };
      // The kept audio device (m5c-ui-device-choice).
      // macOS's microphone permission (m5c-ui-status-first-run): its status, asking once, and System Settings.
      // m5c-ui-setup-complete: the rate and buffer size remembered per device, and Audio MIDI Setup.
      audio?: {
        choice(): Promise<StoredAudio | null>;
        keep(choice: DeviceSelection): void;
        keepSettings?(id: string, values: DeviceSettings | null): void;
        // m5c-ui-io-names: a device's names, stereo pairs and main pair (null forgets them).
        keepIo?(id: string, entry: IoEntry | null): void;
        openAudioMidiSetup?(): Promise<boolean>;
        microphone?(): Promise<string | null>;
        askMicrophone?(): Promise<string | null>;
        openMicrophoneSettings?(): Promise<void>;
      };
      // The application menu (m5b-ui-project): its model out, its clicks in.
      menu?: {
        set(model: MenuModel): void;
        onCommand(callback: (command: string) => void): void;
        // m5b-ui-keymap: whether a text field has the focus (the Edit menu's text items act on it).
        textFocus?(focused: boolean): void;
      };
    };
    // The gesture controller, for the e2e tests to wait on (settled).
    __siannGestures?: GestureController;
    // Present only when the shell runs under SIANN_SHELL_TEST=1.
    siannTest?: {
      timelineHooks?: boolean;
      engineReadyAt?: () => Promise<number | null>;
      languages?: readonly string[];
      capabilities?: Capabilities;
      environment?: TestEnvironment;
    };
    __siannTimeline?: TimelineTestHooks;
    __siannLocale?: LocaleStore;
    // The toast store, for the fit test to raise a toast per locale.
    __siannToasts?: ToastStore;
    // Studio Setup's notice (m5c-ui-status-first-run): the tour shows macOS's microphone refusal on any computer.
    __siannSetup?: { notice(notice: DeviceNotice): void };
    // The position display's write count (m5-ui-transport display-rate e2e)
    // and the newest realtime frame's playhead, unextrapolated (null without one);
    // latch() arms a HeardLatch over the realtime frames (a meter heard while
    // the playhead stands at a position: the walkthrough's count-in) and
    // latched() reads it.
    __siannTransport?: {
      displayWrites(): number;
      // The animation frames the lane headers' values ran (m5c-ui-clips-automation).
      laneValueFrames(): number;
      playhead(): string | null;
      latch(ref: string, at: string, level: number): void;
      latched(): HeardLatchReading | null;
    };
    __siannClient?: {
      refused(): ReadonlyArray<{ readonly method: string }>;
      sent(): ReadonlyArray<SentRequest>;
      answered(): ReadonlyArray<AnsweredRequest>;
    };
    __siannMeters?: MeterTestHooks;
    // The Channel zone's meter canvas and the sample editor (m5b-ui-editor-channel).
    __siannChannelMeters?: MeterTestHooks;
    __siannEditor?: EditorTestHooks;
    // The import's placeholders as shown and its jobs' results (m5b-ui-media).
    __siannMedia?: { seen(): ReadonlyArray<{ name: string; progress: number | null }>; results(): readonly ImportResult[] };
    __siannLoad?: () => EngineLoad | null;
    // Shows the monitoring notice again (m5c-ui-record-path's fit check: it shows once per run).
    __siannRecordPath?: { showNotice(trackId: string): void };
    // The plan review's ghosts as the window draws them (m5b-ui-ghosts).
    __siannGhosts?: { list(): readonly Ghost[]; ticked(): number[] | null; outline(): number | null };
    // The frame marks' recorder (perf scenario, test hook only).
    __siannFrames?: FrameTestHooks;
    // React commits counted at the root (profiling bundle only).
    __siannCommits?: number;
    // React commits under each <Counted id> (profiling bundle only).
    __siannCommitsBy?: Record<string, number>;
  }
}

function localStorageOrNull(): LocaleStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// localStorage for the import options and the Meter tab's settings (m5c-ui-media-meter).
function windowStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const locales = createLocaleStore({
  languages: window.siannTest?.languages ?? navigator.languages,
  storage: localStorageOrNull(),
  allowPseudo: window.siannTest !== undefined,
});
installLocaleStore(locales);
const applyLocale = () => {
  const locale = locales.getSnapshot();
  document.documentElement.lang = htmlLang(locale);
  document.documentElement.dataset.locale = locale;
};
applyLocale();
locales.subscribe(applyLocale);
if (window.siannTest) window.__siannLocale = locales;

const schedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

const bridge = window.siann;
const testHooks = window.siannTest;

// The served UI in a plain https tab (m7-lan-mode; protocol-lan-v0.md, Served
// UI): with no bridge, the page's own origin and the LAN token kept in its
// localStorage, or the pairing screen; any other plain tab stays disconnected.
function tokenStoreOrNull(): TokenStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
const tokenStore = tokenStoreOrNull();
const lan = lanStart(bridge !== undefined, window.location, tokenStore);
let lanCurrent: EngineEndpoint | null = lan.kind === 'connect' ? lan.endpoint : null;
// Whether the pairing screen shows, and the refusal it opens with.
let pairing: { readonly error: string | null } | null = lan.kind === 'pair' ? { error: null } : null;
const pairingListeners = new Set<() => void>();
function setPairing(next: { readonly error: string | null } | null): void {
  pairing = next;
  for (const listener of pairingListeners) listener();
}

const client = new SessionClient({
  createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
  currentEndpoint: () => (bridge ? bridge.engine.current() : Promise.resolve(lanCurrent)),
  schedule,
  initialStatus: bridge || lanCurrent ? 'connecting' : 'disconnected',
  ...(bridge
    ? {}
    : {
        onAuthRefused: (code: string) => {
          if (code !== 'invalid_token' || !lanCurrent) return;
          forgetLanToken(tokenStore);
          lanCurrent = null;
          connect(null);
          setPairing({ error: 'invalid_token' });
        },
      }),
  ...(testHooks?.capabilities ? { capabilities: testHooks.capabilities } : {}),
  ...(testHooks?.environment ? { environment: testHooks.environment } : {}),
});
const realtime = new RealtimeClient({
  session: client,
  createSocket: (url) => new WebSocket(url) as unknown as RealtimeSocket,
});
const gestures = new GestureController({ client, schedule });
window.__siannGestures = gestures;
const plans = new PlanStore();
plans.attach(client);
// The proposals' branch snapshots (m5b-ui-audition): the ghosts of a heard proposal are drawn solid from them.
const branches = new BranchSnapshotStore();
branches.attach(client);
// The agents the engine lists (m5b-ui-plan-metadata): engine.status, then agent.changed.
const agents = new AgentStore();
agents.attach(client);
// The requests to the agent the "ask the agent" box shows (m5b-ui-composer): agent.requests, then agent.request_changed.
const requests = new RequestStore();
requests.attach(client);
// The plan under review, its preview and its ghosts (m5b-ui-ghosts).
const review = new ReviewStore({ client, plans, branches });
if (testHooks) {
  window.__siannGhosts = {
    list: () => review.ghosts(),
    ticked: () => {
      const ticked = review.getSnapshot().ticked;
      return ticked === null ? null : [...ticked].sort((a, b) => a - b);
    },
    outline: () => review.outlineStep(),
  };
}
const engineStatus = new EngineStatusStore({ client, schedule });
if (testHooks) window.__siannClient = { refused: () => client.refused(), sent: () => client.sent(), answered: () => client.answered() };
// The DSP load the store last polled (m5b-ui-meter).
if (testHooks) window.__siannLoad = () => engineStatus.getLoad();

const connection = new ConnectionPhaseStore(client, { schedule });
const toasts = new ToastStore({ schedule });
if (testHooks) window.__siannToasts = toasts;
announceReconnects(connection, toasts, { model: client.model, locale: () => locales.getSnapshot() });
if (testHooks) {
  const heard = new HeardLatch(realtime);
  window.__siannTransport = {
    displayWrites,
    laneValueFrames,
    playhead: () => realtime.playhead()?.playheadSamples ?? null,
    latch: (ref, at, level) => heard.arm(ref, at, level),
    latched: () => heard.read(),
  };
}
// What undo and redo can do now (the top bar dims what cannot).
const history = new UndoHistory(client);
const transport = new TransportController({
  client,
  playing: () => realtime.playhead()?.playing ?? false,
  toasts,
  locale: () => locales.getSnapshot(),
  onNothingLeft: (method) => history.refused(method),
});
const transportState = new TransportStateStore(client);
const loopClick = new LoopClickController({
  client,
  model: client.model,
  state: transportState,
  deviceReady: () => transportEnabled(engineStatus.getSnapshot(), client.getState().status === 'connected'),
  capabilities: clientCapabilities(client),
  toasts,
  locale: () => locales.getSnapshot(),
});

// Recording (m5b-ui-recording): the record state (engine.status, record.changed,
// the results), its actions, a toast for an early end and one for a recording
// that went on after an overflow (m6b-ui-loop-record), and the shell's
// power-save blocker from the start of a recording to its end (a plain tab
// has no bridge and holds none).
const nameOf = (trackId: string) => (client.model.getSnapshot()?.entities[`track:${trackId}`] as { name?: string } | undefined)?.name ?? trackId;
const recordStore = new RecordStore(client, {
  onEarlyEnd: (take) => {
    const name = nameOf(take.trackId);
    toasts.push(earlyEndLine(take, name, translator(locales.getSnapshot())), (locale) => earlyEndLine(take, name, translator(locale)), { kind: 'notice' });
  },
  onContinued: (gap) => {
    const name = nameOf(gap.trackId);
    const rate = client.model.getSnapshot()?.root?.sampleRate ?? 48000;
    toasts.push(continuedLine(name, gap, rate, translator(locales.getSnapshot())), (locale) => continuedLine(name, gap, rate, translator(locale)), { kind: 'notice' });
  },
});
// The audio device (m5c-ui-device-choice): the kept choice selected at each
// connection, the first start's input, and Studio Setup, which a notice opens.
// Without the preload bridge nothing is kept and nothing is selected.
const audioBridge = bridge?.audio;
const commands = new CommandRegistry();
// The device list (m5c-ui-status-first-run): read at each connection and at
// every engine.devices_changed, which reads engine.status again too.
const deviceList = new DeviceListStore({ client, onChanged: () => void engineStatus.refresh() });
// macOS asks for the microphone before an input opens; elsewhere nothing asks.
const onMac = platformOf(navigator.platform) === 'mac';
const askMicrophone = onMac && audioBridge?.askMicrophone ? async () => (await audioBridge.askMicrophone!()) === 'granted' : undefined;
const openMicrophoneSettings = audioBridge?.openMicrophoneSettings ? () => void audioBridge.openMicrophoneSettings!() : undefined;
// The Plans tab's Copy connection settings (m5c-ui-plans): the main process
// writes the MCP address and key; the renderer learns only whether it did.
const copyAgentConnection = bridge?.copyAgentConnection ? () => bridge.copyAgentConnection!() : undefined;
const openAudioMidiSetup = onMac && audioBridge?.openAudioMidiSetup ? () => void audioBridge.openAudioMidiSetup!() : undefined;
const studioSetup: StudioSetupController = new StudioSetupController({
  client,
  status: engineStatus,
  list: deviceList,
  recording: () => recordStore.getSnapshot()?.recording === true,
  keep: (choice) => deviceChoice?.keep(choice),
  ...(askMicrophone ? { microphone: askMicrophone } : {}),
  settings: { of: (id) => deviceChoice?.settingsOf(id) ?? {}, keep: (id, values) => deviceChoice?.keepSettings(id, values) },
});
// The names, stereo pairs and main pair of the device's channels, the input
// levels while something shows them, and the kept main pair sent after an
// open (m5c-ui-io-names). Without the preload bridge nothing is kept.
const ioNames = new IoNamesStore({
  status: engineStatus,
  list: deviceList,
  bridge: audioBridge?.keepIo
    ? {
        load: async () => ((await audioBridge.choice()) as { io?: Readonly<Record<string, unknown>> } | null)?.io ?? null,
        keep: (id, entry) => audioBridge.keepIo!(id, entry),
      }
    : null,
});
const io: IoHost = {
  names: ioNames,
  levels: new InputLevels({ client }),
  main: new MainOutputKeeper({ client, status: engineStatus, names: ioNames }),
  request: (method, params) => client.request(method, params),
  deviceName: () => {
    const id = engineStatus.getSnapshot()?.device?.input?.id;
    return id ? deviceName(id, deviceList.getSnapshot().devices ?? []) : null;
  },
};
// A device lost while it ran, and its return: a toast with Studio Setup.
announceDeviceChanges(engineStatus, deviceList, toasts, { locale: () => locales.getSnapshot(), openSetup: () => void runMenuCommand(commands, 'studio.setup') });
if (testHooks) window.__siannSetup = { notice: (notice) => studioSetup.notice(notice) };
const deviceChoice = audioBridge
  ? new DeviceChoice({
      client,
      store: {
        load: () => audioBridge.choice(),
        save: (choice) => audioBridge.keep(choice),
        saveSettings: (id, values) => audioBridge.keepSettings?.(id, values),
      },
      platform: platformOf(navigator.platform),
      refresh: () => engineStatus.refresh(),
      ...(askMicrophone ? { microphone: askMicrophone } : {}),
      onOpening: (opening) => studioSetup.hold(opening),
      onCheck: () => studioSetup.clearNotice(),
      onNotice: (notice) => {
        studioSetup.notice(notice);
        const line = (locale: Locale) => noticeLine(notice, translator(locale));
        toasts.push(line(locales.getSnapshot()), line, { kind: 'notice', action: { label: (locale: Locale) => translator(locale)('setup.title'), run: () => void runMenuCommand(commands, 'studio.setup') } });
      },
    })
  : null;
const recordController = new RecordController({
  client,
  model: client.model,
  store: recordStore,
  status: engineStatus,
  capabilities: clientCapabilities(client),
  toasts,
  locale: () => locales.getSnapshot(),
  schedule,
  onTransportResult: (result) => transportState.apply(result),
  // The edit guard (UI redesign 4.5 C5): starting Record, the input, the monitor and Keep wait for main.
  blocked: () => structuralBlocked(plans.getSnapshot().heard),
  ...(deviceChoice ? { deferredInput: deviceChoice } : {}),
});
deviceChoice?.start();
// The record path's cards and the monitoring notice (m5c-ui-record-path): one
// at a time; the notice once per run, never after "Don't remind again".
const recordCards = new RecordCards({ notice: () => layout.getSnapshot().layout.monitorNotice });
const record = { controller: recordController, status: engineStatus, cards: recordCards, schedule };
if (testHooks) window.__siannRecordPath = { showNotice: (trackId: string) => recordCards.open({ button: 'monitor', trackId }, 'notice') };

// Automation (m6a-ui-automation): the arm state, a toast for a pass that wrote
// nothing, and what R, W and the Automation section do.
const armStore = new ArmStore(client, {
  onPassRefused: (pass) => {
    const detail = passRefusalDetail(pass);
    toasts.push(passRefusalLine(pass, locales.getSnapshot()), (locale) => passRefusalLine(pass, locale), { kind: 'error', ...(detail !== undefined ? { detail } : {}) });
  },
});
const automation = new AutomationController({
  client,
  model: client.model,
  arm: armStore,
  capabilities: clientCapabilities(client),
  toasts,
  locale: () => locales.getSnapshot(),
  // R commits onto main; arming W does not (UI redesign 4.5 C5).
  blocked: () => structuralBlocked(plans.getSnapshot().heard),
});
const powerBridge = bridge?.power;
if (powerBridge) {
  let held = false;
  recordStore.subscribe(() => {
    const recording = recordStore.getSnapshot()?.recording === true;
    if (recording === held) return;
    held = recording;
    powerBridge.recording(recording);
  });
}

// Importing audio (m5b-ui-media): media.import jobs for the drop and the Media
// tab's Import; the drop and Import exist only with the preload bridge.
const importer = new MediaImporter({ client, schedule, toasts, locale: () => locales.getSnapshot(), blocked: () => structuralBlocked(plans.getSnapshot().heard) });
// A removal's done message offers Undo while its revision is the head (model/undo-offer.ts).
const undoOffer = new UndoOffer({
  toasts,
  head: client.model,
  guard: {
    canUndo: () => !structuralBlocked(plans.getSnapshot().heard) && capabilitySelector(client.getState().capabilities).has('session.undo'),
    subscribe: (listener) => plans.subscribe(listener),
  },
  undo: () => void runMenuCommand(commands, 'edit.undo'),
  locale: () => locales.getSnapshot(),
});
{
  let reconnects = connection.getSnapshot().reconnect?.count ?? 0;
  connection.subscribe(() => {
    const count = connection.getSnapshot().reconnect?.count ?? 0;
    if (count === reconnects) return;
    reconnects = count;
    undoOffer.reconnected();
  });
}

const media: MediaHost = { bridge: bridge?.media ?? null, importer, toasts, undoOffer };
if (testHooks) window.__siannMedia = { seen: () => importer.seen(), results: () => importer.results() };

// The insert racks (m5b-ui-inserts-master): the plugin methods, the picker an empty slot opens, and engine.status for each slot's state.
const pluginActions = new PluginActions({ client, toasts, locale: () => locales.getSnapshot() });
// m5c-ui-inserts: the picker's recent plugins (this computer's, localStorage),
// and the methods it asks for: the editor after an insert, plugin.approve
// after the question (3.0).
const pluginsCan = () => capabilitySelector(client.getState().capabilities);
const picker = new PickerController({
  actions: pluginActions,
  recent: createRecentPlugins({ storage: localStorageOrNull() }),
  canEditor: () => pluginsCan().has('plugin.open_editor') && pluginsCan().has('plugin.close_editor'),
  canApprove: () => pluginsCan().has('plugin.approve'),
});
const inserts = { actions: pluginActions, picker, status: engineStatus };

let endpoint: EngineEndpoint | null = null;
const peaks = new PeaksCache({
  fetch: (url, init) => fetch(url, { headers: init.headers, cache: 'no-store' }),
  endpoint: () => endpoint,
  schedule,
});

function connect(next: EngineEndpoint | null): void {
  const changed = next?.port !== endpoint?.port || next?.token !== endpoint?.token || next?.origin !== endpoint?.origin;
  endpoint = next;
  client.connect(next);
  if (changed) peaks.endpointChanged();
}

const layout = createLayoutStore({ storage: localStorageOrNull() });

// Projects (m5b-ui-project, m5c-ui-start-projects).
const projectBridge = bridge?.project;
const showBridge = bridge?.shell;
const EMPTY_PROJECTS: ShellProjectState = { current: null, startView: false, folder: null, recent: [] };
const shellPort: ShellPort | null = projectBridge
  ? {
      state: async () => (await projectBridge.state()) ?? EMPTY_PROJECTS,
      chooseFolder: () => projectBridge.chooseFolder(),
      newTarget: (request) => projectBridge.newTarget(request),
      chooseOpen: () => projectBridge.chooseOpen(),
      opened: (path, created) => projectBridge.opened(path, created),
      forget: (path) => projectBridge.forget(path),
      show: (path) => projectBridge.show(path),
      scratch: async () => {
        const scratch = await projectBridge.scratch();
        if (!scratch) throw new Error('the shell names no scratch bundle');
        return scratch;
      },
      closed: () => projectBridge.closed(),
      onChange: (listener) => projectBridge.onChange(listener),
      ...(showBridge ? { showProject: () => showBridge.show({ kind: 'project' }) } : {}),
    }
  : null;
const saved = new SavedMark(client);
// How long a create waits for the client to name the new session.
const SERVED_WAIT_MS = 5000;
// Leaving a project or closing the window while it records asks first
// (m5c-ui-feedback-window; UI redesign 11.1, "What is asked").
const leaveQuestion = new LeaveQuestion();
const recordBusy = () => {
  const state = recordStore.getSnapshot();
  return state?.recording === true || state?.committing === true;
};
// The question names the tracks that record and how long they have (the mockup's "Vox Lead has recorded 0:42").
const leaveRecorded = new RecordedWatch(
  () => {
    const snapshot = client.model.getSnapshot();
    const nameOf = (id: string) => (snapshot?.entities[`track:${id}`] as { name?: string } | undefined)?.name ?? null;
    return recordedNow(recordStore.getSnapshot(), nameOf, snapshot?.root?.sampleRate ?? null, locales.getSnapshot());
  },
  (listener) => recordStore.subscribe(listener),
);
const leaveGuard = {
  busy: recordBusy,
  ask: (action: LeaveAction) => leaveQuestion.ask(action),
  // Stop and go on: the recording stops and its take is committed first (at most a minute).
  stopAndWait: () => {
    if (recordStore.getSnapshot()?.recording === true) recordController.toggleRecord();
    return waitUntilIdle(recordBusy, (listener) => recordStore.subscribe(listener), 60_000, schedule);
  },
};
const windowBridge = bridge?.window;
if (windowBridge) {
  windowBridge.onCloseAsked(() => {
    windowBridge.closeShown();
    void guardLeave(leaveGuard, 'window').then((go) => windowBridge.answerClose(go));
  });
}
const project = new ProjectController({
  askToLeave: (action) => guardLeave(leaveGuard, action),
  client,
  shell: shellPort,
  locale: () => locales.getSnapshot(),
  toasts,
  saved,
  // Close Project and New with a project open wait for a recording and its commit.
  recordingBusy: () => {
    const record = recordStore.getSnapshot();
    return record?.recording === true || record?.committing === true;
  },
  // The client adopts a created session from its session.opened event; at most a few seconds' wait.
  served: (sessionId) =>
    new Promise<void>((resolve) => {
      if (client.getState().sessionId === sessionId) {
        resolve();
        return;
      }
      const done = () => {
        off();
        clearTimeout(timer);
        resolve();
      };
      const off = client.subscribe(() => {
        if (client.getState().sessionId === sessionId) done();
      });
      const timer = setTimeout(done, SERVED_WAIT_MS);
    }),
});
void project.start();
// A folder may have gone or come back while the window was in the background: the recent list asks again.
if (shellPort) window.addEventListener('focus', () => void project.refresh());
// Export Audio Mixdown and Rename Project (m5c-ui-export). The export needs the shell to look at the project's folder.
const exportsBridge = bridge?.exports;
const exporting =
  exportsBridge && showBridge
    ? new ExportController({
        exporter: new Exporter({ client, schedule }),
        shell: { exists: (name) => exportsBridge.exists(name), show: (target) => showBridge.show(target) },
        snapshot: () => client.model.getSnapshot(),
        projectOpen: () => project.projectOpen(),
      })
    : null;
const renaming = new RenameController({
  execute: (commands, expectedRevision) => client.execute(commands, expectedRevision),
  snapshot: () => client.model.getSnapshot(),
  blocked: () => structuralBlocked(plans.getSnapshot().heard),
  projectOpen: () => project.projectOpen(),
});

// The selected bus (m5b-ui-sends-buses): the strips set it, the menu's Remove Bus follows it.
const busSelection = new BusSelection();

const menuBridge = bridge?.menu;
if (menuBridge) {
  let sentMenu = '';
  const pushMenu = () => {
    const model = appMenuModel({
      t: translator(locales.getSnapshot()),
      recent: project.getSnapshot().recent,
      shell: shellPort !== null,
      startView: shellPort !== null && !project.projectOpen(),
      can: capabilitySelector(client.getState().capabilities),
      busSelected: busSelection.getSnapshot() !== null,
      // The edit guard (4.5 C5): Add Bus and Remove Bus are disabled with its reason while a proposal is heard.
      guard: structuralBlocked(plans.getSnapshot().heard) ? translator(locales.getSnapshot())(GUARD_REASON) : null,
      platform: platformOf(navigator.platform),
      closeBlocked: project.closeBlocked(),
      locale: locales.getSnapshot(),
    });
    const text = JSON.stringify(model);
    if (text === sentMenu) return;
    sentMenu = text;
    menuBridge.set(model);
  };
  locales.subscribe(pushMenu);
  project.subscribe(pushMenu);
  client.subscribe(pushMenu);
  busSelection.subscribe(pushMenu);
  plans.subscribe(pushMenu);
  recordStore.subscribe(pushMenu);
  pushMenu();
  // A click runs the handler the command's key runs, in its key's scope (m5b-ui-keymap).
  menuBridge.onCommand((command) => {
    // Window > Language (m5c-ui-feedback-window).
    const language = localeOfMenuCommand(command);
    if (language) locales.setLocale(language);
    else if ((COMMAND_IDS as readonly string[]).includes(command)) runMenuCommand(commands, command as CommandId);
  });
  // The Edit menu's text items act on a focused text field (m5b-ui-keymap): the shell hears when one has the focus.
  let textFocused = false;
  const reportFocus = () => {
    const focused = isTextField(document.activeElement);
    if (focused === textFocused) return;
    textFocused = focused;
    menuBridge.textFocus?.(focused);
  };
  document.addEventListener('focusin', reportFocus);
  document.addEventListener('focusout', () => queueMicrotask(reportFocus));
}

// The window title: the session's name, the saved mark, the app's name.
const updateTitle = () => {
  const t = translator(locales.getSnapshot());
  const view = project.getSnapshot();
  const name = view.shell && view.startView ? '' : (client.model.getSnapshot()?.root?.name ?? '');
  const mark = saved.getSnapshot() ? ` ${t('session.unsavedMark')}` : '';
  const title = name ? `${name}${mark} - ${t('app.title')}` : t('app.title');
  if (document.title !== title) document.title = title;
};
for (const source of [locales, project, saved, client.model]) source.subscribe(updateTitle);
updateTitle();

// The disconnect banner (m5c-ui-feedback-window; UI redesign 11.1): the
// shell's restart state, what was in flight when the connection was lost,
// Retry, and About, which its Details opens.
const engineBridge = bridge?.engine;
const engineState = new EngineStateStore(engineBridge ?? null);
const loss = new LossWatch(() =>
  liveWitness({
    unanswered: client.unansweredAtLoss(),
    gestureActive: gestures.active,
    gestureOpenAtLoss: gestures.openAtLoss,
    recording: recordStore.getSnapshot()?.recording === true,
    committing: recordStore.getSnapshot()?.committing === true,
    exportState: exporting ? exporting.getSnapshot().job.state : null,
    importing: importer.getSnapshot().length,
    recovering: recordController.recovering,
  }),
);
connection.subscribe(() => {
  if (connection.getSnapshot().phase === 'offline') loss.lost();
  else if (connection.getSnapshot().phase === 'online') loss.back();
});
const aboutFlag = new PanelFlag();
// About's Copy diagnostics: the shell's clipboard (the renderer's own is
// refused by the shell's permission handlers); a plain browser tab uses the
// page's, where the browser allows it.
const copyDiagnostics: ((text: string) => Promise<boolean>) | undefined = bridge?.copyDiagnostics
  ? (text) => bridge.copyDiagnostics!(text)
  : !bridge && typeof navigator.clipboard?.writeText === 'function'
    ? (text) =>
        navigator.clipboard.writeText(text).then(
          () => true,
          () => false,
        )
    : undefined;
const feedback: ShellFeedback = {
  engine: engineState,
  loss,
  retry: retryAction(engineBridge?.retry ? { retry: () => engineBridge.retry?.() } : null, client),
  about: aboutFlag,
  // The app's version: scripts/bundle-renderer.js defines it from package.json.
  appVersion: typeof __SIANN_APP_VERSION__ === 'string' ? __SIANN_APP_VERSION__ : null,
  ...(copyDiagnostics ? { copyDiagnostics } : {}),
};
const onTimelineHooks = testHooks?.timelineHooks
  ? (hooks: TimelineTestHooks | null) => {
      if (hooks) window.__siannTimeline = hooks;
      else delete window.__siannTimeline;
    }
  : undefined;

const onMeterHooks = testHooks
  ? (hooks: MeterTestHooks | null) => {
      if (hooks) window.__siannMeters = hooks;
      else delete window.__siannMeters;
    }
  : undefined;

const onChannelMeterHooks = testHooks
  ? (hooks: MeterTestHooks | null) => {
      if (hooks) window.__siannChannelMeters = hooks;
      else delete window.__siannChannelMeters;
    }
  : undefined;

const onEditorHooks = testHooks
  ? (hooks: EditorTestHooks | null) => {
      if (hooks) window.__siannEditor = hooks;
      else delete window.__siannEditor;
    }
  : undefined;

// The perf scenario's frame marks (m5b-nightly-quality; UI redesign 5.6): only
// under the test hook; otherwise the draw paths' marks stay a no-op.
// The cold start runs from the engine's ready line, which the main process
// read (window.siannTest.engineReadyAt), not from the client's first
// authenticated connection: that comes after the endpoint's IPC, the
// WebSocket connect and the token handshake, all inside the budget. The
// connection only says that a painted session is this engine's.
const frames = createFrameRecorder(testHooks, {
  perf: performance,
  frameTime: () => {
    const time = document.timeline?.currentTime;
    return typeof time === 'number' ? time : null;
  },
});
if (frames) {
  installFrameMarks(frames);
  window.__siannFrames = { samples: () => frames.samples(), clear: () => frames.clear(), coldStartMs: () => frames.coldStartMs() };
  let asked = false;
  const ready = () => {
    if (client.getState().status !== 'connected') return;
    frames.connected();
    // The ready line precedes the first connection, so its time is known now.
    if (asked || !testHooks?.engineReadyAt) return;
    asked = true;
    void testHooks.engineReadyAt().then((at) => {
      const start = readyLineAt(at, performance.timeOrigin);
      if (start !== null) frames.engineReadyAt(start);
    });
  };
  client.subscribe(ready);
  ready();
}

const countCommit = () => {
  window.__siannCommits = (window.__siannCommits ?? 0) + 1;
};
if (testHooks) {
  setCommitSink((id) => {
    const counts = (window.__siannCommitsBy ??= {});
    counts[id] = (counts[id] ?? 0) + 1;
  });
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
const app = (
  <App
    client={client}
    gestures={gestures}
    realtime={realtime}
    peaks={peaks}
    plans={plans}
    agents={agents}
    requests={requests}
    review={review}
    engineStatus={engineStatus}
    layout={layout}
    commands={commands}
    platform={platformOf(navigator.platform)}
    connection={connection}
    toasts={toasts}
    undoOffer={undoOffer}
    feedback={feedback}
    leaveQuestion={leaveQuestion}
    leaveRecorded={leaveRecorded}
    transport={transport}
    loopClick={loopClick}
    history={history}
    onTimelineHooks={onTimelineHooks}
    onMeterHooks={onMeterHooks}
    onChannelMeterHooks={onChannelMeterHooks}
    onEditorHooks={onEditorHooks}
    project={project}
    saved={saved}
    exporting={exporting}
    renaming={renaming}
    studioSetup={studioSetup}
    deviceList={deviceList}
    deviceChoice={deviceChoice}
    io={io}
    {...(openMicrophoneSettings ? { onMicrophoneSettings: openMicrophoneSettings } : {})}
    {...(copyAgentConnection ? { copyAgentConnection } : {})}
    {...(openAudioMidiSetup ? { onAudioMidiSetup: openAudioMidiSetup } : {})}
    inserts={inserts}
    media={media}
    storage={windowStorage()}
    record={record}
    automation={automation}
    buses={busSelection}
  />
);
createRoot(container).render(
  testHooks ? (
    <Profiler id="root" onRender={countCommit}>
      {app}
    </Profiler>
  ) : (
    app
  ),
);

function LanPairing() {
  const t = useT();
  const shown = useSyncExternalStore(
    (listener) => {
      pairingListeners.add(listener);
      return () => pairingListeners.delete(listener);
    },
    () => pairing,
  );
  if (!shown) return null;
  return (
    <PairingScreen
      t={t}
      initialError={shown.error}
      pair={(code, name) => pairWithEngine((url, init) => fetch(url, { ...init, cache: 'no-store' }), window.location, code, name)}
      onPaired={(token) => {
        storeLanToken(tokenStore, token);
        lanCurrent = lanEndpoint(window.location, token);
        setPairing(null);
        connect(lanCurrent);
      }}
    />
  );
}

if (!bridge && lan.kind !== 'disconnected') {
  createRoot(document.body.appendChild(document.createElement('div'))).render(<LanPairing />);
  if (lanCurrent) connect(lanCurrent);
}

if (bridge) {
  // The shell announces no endpoint only after an engine went away (a failed
  // launch, a crash, giving up): that ends a start without the banner.
  bridge.engine.onChange((next) => {
    connect(next);
    if (next === null) connection.engineDown();
  });
  void bridge.engine.current().then(connect);
}

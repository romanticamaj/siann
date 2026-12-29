// The renderer's root component. React renders chrome only; timeline,
// waveform and meter surfaces are imperative canvas classes (ADR-0019
// point 3): the timeline's drawing is a canvas class it mounts, and the
// mixer's meters are one MixerMeters canvas over its strips. Plan review
// (m5-plan-review, m5-ui-plan-panel) is chrome over the PlanStore and
// plan.preview.
//
// The window is the zone shell of m5-ui-shell (UI redesign spec 2): the
// timeline in the project zone, the mixer on the lower zone's MixConsole tab,
// the Plans tab in the right zone, and the selected track in the left zone;
// the audition banner sits under the top bar and the toasts over the zones,
// so both are visible whichever zones are open. A new plan from an agent
// raises a toast (never the focus, never a zone). engine.capabilities, as the
// session client last heard it, decides which controls exist (spec 3.0,
// through Capable). The connection phase (m5-ui-connection) decides the
// shell's disconnected state, and each reconnect clears the clip and plan
// selections. The selected track (m5-ui-arrange) is the track list's: a
// header clicked, or the selected clip's track; the Inspector shows it, and a
// reconnect clears it too. Since m5-ui-edit-basics it is a primary track (the
// Inspector's) and a set: Ctrl-click toggles a header, Shift-click selects a
// range, and M, S and Shift+Delete act on the set; removed tracks leave it.
// The transport bar (m5-ui-transport) sits in the top bar over the
// TransportController; the position display's primary format, a layout
// setting, also words positions in the Plans tab. The locators, cycle and
// metronome (m5-ui-loop-click) are the LoopClickController's: its buttons in
// the transport, its band in the event display's ruler, its keys in the shell.
// Projects (m5b-ui-project): New, Open, the recent list and Save are the
// ProjectController's commands (New, Open and the recent list only with the
// shell's port), the start view covers the zones until a bundle is opened, and
// Studio Setup is a dialog opened by studio.setup or by a transport button
// without a device. Every session epoch (session.opened) drops what the
// window keeps of the old session: the track selection, and the timeline and
// the Plans tab are mounted again, so their clip selection, zoom and plan
// selection start afresh; a reconnect still clears the selections only.
//
// The Meter tab (m5b-ui-meter) is the right zone's second tab: its panel draws
// the master from the MeterStore the mixer draws from, made here once.
//
// The Channel zone and the Editor tab (m5b-ui-editor-channel): the Channel
// zone shows the primary selected track's strip over the same MeterStore; e
// on a strip or in the Inspector selects the track and shows the zone, or
// hides it while it shows that track (mixer/channel-edit.ts). The lower zone's
// Editor tab shows the selected (primary) clip, the one the info line reads;
// a double-click on a clip's body or Return on the project zone opens it.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { EditorTab } from './editor/EditorTab';
import type { EditorTestHooks } from './editor/SampleEditorCanvas';
import { channelSubject as subjectWhen, editChannel, editMaster, masterLit, type ChannelSubject } from './mixer/channel-edit';
import { ChannelZone } from './mixer/ChannelZone';
import { effectiveLayout, type InspectorSection } from './shell/layout';

import { localeStore, translator } from './i18n/t';
import { runMenuCommand } from './shell/app-menu';
import { projectMenuEntries, type ProjectMenuEntry } from './shell/ProjectMenu';
import type { CommandRegistry } from './keys/commands';
import type { ConnectionPhaseStore } from './model/connection-phase';
import type { EngineStatusSource } from './model/engine-status';
import type { GestureController } from './model/gesture-controller';
import type { PeaksCache } from './model/peaks-cache';
import type { AgentStore } from './model/agents';
import type { RequestStore } from './model/request-store';
import { capabilitySelector } from './model/capabilities';
import { GUARD_REASON, structuralBlocked } from './model/edit-guard';
import { savedLine } from './model/saved-words';
import type { PlanStore } from './model/plan-store';
import type { ReviewStore } from './model/review-store';
import type { RealtimeClient } from './model/realtime-client';
import type { SessionClient } from './model/session-client';
import type { LoopClickController } from './model/loop-click';
import type { ProjectController, SavedMark } from './model/project';
import { chooseInSetup, studioSetupAvailable, type StudioSetupController } from './model/studio-setup';
import type { DeviceChoice } from './model/device-choice';
import { deviceName, type DeviceSelection } from './model/device-groups';
import type { DeviceListStore } from './model/device-list';
import { MeterStore } from './model/meter-store';
import type { UndoHistory } from './model/undo-history';
import type { TransportController } from './model/transport';
import { pluginsListed } from './mixer/inserts';
import { InsertsContext, type InsertsHost } from './mixer/inserts-context';
import { Mixer } from './mixer/Mixer';
import { PluginPicker } from './mixer/PluginPicker';
import { announceArrivals } from './plans/arrivals';
import { pushRefusal } from './i18n/errors';
import { runAction } from './plans/actions';
import { AppliedAnnouncer } from './plans/applied';
import { AuditionBanner } from './plans/AuditionBanner';
import { GhostContext, ReviewContext, useReviewGhosts } from './plans/ghost-context';
import { HeardContext, HeardTakeContext } from './plans/heard-context';
import { stopRequest } from './timeline/take-audition';
import { PlanPanel } from './plans/PlanPanel';
import { CapabilitiesContext } from './shell/Capable';
import { Counted } from './shell/Counted';
import { Inspector } from './shell/Inspector';
import { createNotepadStore } from './shell/notepad';
import { refusalOf } from './plans/RefusalLine';
import { MeterPanel } from './shell/MeterPanel';
import type { LayoutStore } from './shell/layout-store';
import { Shell, useViewport, type ShellFeedback } from './shell/Shell';
import { StartView } from './shell/StartView';
import { KeyCommands } from './shell/KeyCommands';
import { ExportDialog } from './shell/ExportDialog';
import { RenameDialog } from './shell/RenameDialog';
import type { ExportController } from './model/export-controller';
import type { RenameController } from './model/rename';
import { StudioSetup } from './shell/StudioSetup';
import { TimeFormatContext } from './shell/time-format';
import type { ToastStore } from './shell/toast-store';
import { NO_TRACKS, pruneTracks, selectTrack, type TrackSelectMode, type TrackSelection } from './timeline/selection';
import { Timeline } from './timeline/Timeline';
import { MediaTab, type MediaHost } from './media/MediaTab';
import { ImportOptionsDialog } from './media/ImportOptionsDialog';
import { ImportOptions, type ImportContext, type ImportStorage } from './model/import-options';
import { acceptedFormats } from './model/media-bridge';
import { MeterSettingsStore, type MeterStorage } from './model/meter-settings';
import { watchResetOnPlay } from './model/reset-on-play';
import { HOLD_SECONDS } from './mixer/peak-hold';
import type { TrackEntity } from './model/document';
import { bindRecordCommands, monitoredTracks, recordGates, type CardAnchor, type CardCase } from './model/record';
import { AutomationContext } from './shell/automation-context';
import type { AutomationController } from './model/automation-control';
import { IoContext, type IoHost } from './shell/io-context';
import { levelBars, LevelBarsContext } from './shell/level-bars';
import { RecordContext, type RecordHost } from './shell/record-context';
import { RecordCardLayer } from './shell/RecordCard';
import { PendingTakes } from './shell/Recording';
import type { TimelineTestHooks } from './timeline/TimelineCanvas';
import type { MeterTestHooks } from './mixer/MixerMeters';
import { BusSelection } from './mixer/bus-selection';
import { addBusCommand, busRemoval, newBusId, nextBusName, removeBusCommand } from './mixer/bus-commands';
import { busRemovedWords } from './model/removal-words';
import { removeWithUndo, type UndoOffer } from './model/undo-offer';
import type { LeaveQuestion } from './model/close-question';
import { LeaveDialog, type RecordedSource } from './shell/LeaveDialog';
import { busReveal } from './mixer/bus-reveal';
import { busesListed } from './mixer/routing';
import { useT } from './i18n/t';

export interface AppProps {
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly realtime: RealtimeClient;
  readonly peaks: PeaksCache;
  readonly plans: PlanStore;
  // The agents the engine lists (m5b-ui-plan-metadata: the Plans tab's agent row).
  readonly agents?: AgentStore;
  // The requests to the agent (m5b-ui-composer: the Plans tab's "ask the agent" box).
  readonly requests?: RequestStore;
  // The plan review and its ghosts (m5b-ui-ghosts).
  readonly review: ReviewStore;
  readonly engineStatus: EngineStatusSource;
  readonly layout: LayoutStore;
  readonly commands: CommandRegistry;
  readonly platform: 'mac' | 'other';
  readonly connection: ConnectionPhaseStore;
  readonly toasts: ToastStore;
  readonly transport: TransportController;
  // Locators, cycle and metronome (m5-ui-loop-click).
  readonly loopClick: LoopClickController;
  // What undo and redo can do now (the top bar's undo and redo).
  readonly history: UndoHistory;
  readonly onTimelineHooks?: (hooks: TimelineTestHooks | null) => void;
  readonly onMeterHooks?: (hooks: MeterTestHooks | null) => void;
  // The Channel zone's meter canvas and the sample editor (m5b-ui-editor-channel), test-only.
  readonly onChannelMeterHooks?: (hooks: MeterTestHooks | null) => void;
  readonly onEditorHooks?: (hooks: EditorTestHooks | null) => void;
  // Projects and Studio Setup (m5b-ui-project).
  readonly project: ProjectController;
  readonly saved: SavedMark;
  // Export Audio Mixdown, with the shell's port only, and Rename Project (m5c-ui-export).
  readonly exporting?: ExportController | null;
  readonly renaming?: RenameController;
  readonly studioSetup: StudioSetupController;
  // The device list, the device at connect and macOS's microphone settings (m5c-ui-status-first-run).
  readonly deviceList?: DeviceListStore;
  readonly deviceChoice?: DeviceChoice | null;
  // Names, pairs and levels of the device's channels (m5c-ui-io-names).
  readonly io?: IoHost | null;
  readonly onMicrophoneSettings?: () => void;
  // The Plans tab's Copy connection settings (m5c-ui-plans; the main process).
  readonly copyAgentConnection?: () => Promise<boolean>;
  // macOS: opens Audio MIDI Setup (m5c-ui-setup-complete).
  readonly onAudioMidiSetup?: () => void;
  // The insert racks' plugin actions, picker and slot states (m5b-ui-inserts-master).
  readonly inserts?: InsertsHost;
  // Importing audio and the Media tab (m5b-ui-media).
  readonly media?: MediaHost | null;
  // Where the import options and the Meter tab's settings are kept on this
  // computer (localStorage; m5c-ui-media-meter); null keeps them for the window only.
  readonly storage?: (ImportStorage & MeterStorage) | null;
  // Recording (m5b-ui-recording): the record state and its actions.
  readonly record?: RecordHost | null;
  // R, W and the write mode (m6a-ui-automation).
  readonly automation?: AutomationController | null;
  // The selected bus (m5b-ui-sends-buses), shared with the application menu.
  readonly buses?: BusSelection;
  // A removal's done message offers Undo (m5c-ui-feedback-window; UI redesign 11.1).
  readonly undoOffer?: UndoOffer | null;
  // The disconnect banner's sources and About (m5c-ui-feedback-window).
  readonly feedback?: ShellFeedback;
  // The close question while recording (m5c-ui-feedback-window).
  readonly leaveQuestion?: LeaveQuestion;
  // What records now, which the question names (the track and the time).
  readonly leaveRecorded?: RecordedSource;
}

export function App({
  client,
  gestures,
  realtime,
  peaks,
  plans,
  agents,
  requests,
  review,
  engineStatus,
  layout,
  commands,
  platform,
  connection,
  toasts,
  undoOffer = null,
  feedback,
  leaveQuestion,
  leaveRecorded,
  transport,
  loopClick,
  history,
  onTimelineHooks,
  onMeterHooks,
  onChannelMeterHooks,
  onEditorHooks,
  project,
  saved,
  exporting = null,
  renaming,
  studioSetup,
  deviceList,
  io = null,
  deviceChoice = null,
  onMicrophoneSettings,
  copyAgentConnection,
  onAudioMidiSetup,
  inserts,
  media = null,
  storage = null,
  record = null,
  automation = null,
  buses: givenBuses,
}: AppProps) {
  const t = useT();
  const [ownBuses] = useState(() => new BusSelection());
  const buses = givenBuses ?? ownBuses;
  const capabilities = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState().capabilities,
  );
  const phase = useSyncExternalStore(connection.subscribe, () => connection.getSnapshot().phase);
  const reconnects = useSyncExternalStore(connection.subscribe, () => connection.getSnapshot().reconnect?.count ?? 0);
  useEffect(
    () => announceArrivals(plans, toasts, () => localeStore().getSnapshot(), () => capabilitySelector(client.getState().capabilities), (hash) => review.show(hash)),
    [plans, toasts, client, review],
  );
  // An applied plan's done message, whose Undo is the plan card's (plan.rollback).
  const applied = useMemo(
    () =>
      new AppliedAnnouncer({
        plans,
        offer: undoOffer,
        toasts,
        rollback: (plan) => {
          void runAction(client, { kind: 'undo', plan }).then((outcome) => {
            if (!outcome.ok) pushRefusal(toasts, outcome.code, outcome.engineMessage, localeStore().getSnapshot());
          });
        },
        locale: () => localeStore().getSnapshot(),
        can: () => capabilitySelector(client.getState().capabilities),
      }),
    [plans, undoOffer, toasts, client],
  );
  // The monitoring tracks' track meters stay live while stopped (m5b-ui-recording).
  const recordRef = useRef(record);
  recordRef.current = record;
  const [meterStore] = useState(
    () =>
      new MeterStore(realtime, {
        monitored: () => monitoredTracks(client.model.getSnapshot()?.tracks ?? [], recordRef.current?.controller.store.getSnapshot()?.armed ?? []),
      }),
  );
  // The level bars of ports and inputs (m5c-ui-io-names): one frame loop, no React commit per frame.
  const [bars] = useState(() => levelBars(meterStore));
  const [tracks, setTracks] = useState<TrackSelection>(NO_TRACKS);
  // The selected clips, sent with a request from the "ask the agent" box (m5b-ui-composer).
  const [clips, setClips] = useState<readonly string[]>([]);
  const selection = useMemo(() => ({ tracks: tracks.ids, clips }), [tracks.ids, clips]);
  const order = () => client.model.getSnapshot()?.trackOrder ?? [];
  // The selected (primary) clip, the one the info line reads: the Editor tab's (m5b-ui-editor-channel).
  const [clipId, setClipId] = useState<string | null>(null);
  const clipRef = useRef<string | null>(null);
  // A clip selected selects its track.
  const selectClip = useCallback(
    (clipId: string | null) => {
      clipRef.current = clipId;
      setClipId(clipId);
      if (!clipId) return;
      const clip = client.model.getSnapshot()?.clips.find((c) => c.id === clipId);
      if (clip) setTracks((current) => (current.primary === clip.trackId && current.ids.length === 1 ? current : selectTrack(current, clip.trackId, 'replace', [])));
    },
    [client],
  );
  // Selecting a track clears the bus selection (m5b-ui-sends-buses).
  const onSelectTrack = useCallback(
    (trackId: string, mode: TrackSelectMode) => {
      buses.set(null);
      setTracks((current) => selectTrack(current, trackId, mode, client.model.getSnapshot()?.trackOrder ?? []));
    },
    [client, buses],
  );
  // Removed tracks leave the selection, and a removed bus the bus selection.
  useEffect(
    () =>
      client.model.subscribe(() => {
        setTracks((current) => pruneTracks(current, order()));
        buses.prune(client.model.getSnapshot()?.busOrder ?? []);
      }),
    [client, buses],
  );
  // Add Bus and Remove Bus (m5b-ui-sends-buses; UI redesign 3.6; 10.11, 25):
  // one bus.add named "Bus N"; one bus.remove of the selected bus, not asked
  // (m5c-ui-feedback-window; 11.1 "What is not asked"): its done message
  // names the sends removed and the outputs moved, and offers Undo.
  const busRemoveAllowed = useCallback(() => {
    const can = capabilitySelector(client.getState().capabilities);
    return busesListed(can) && can.command('bus.remove') && !structuralBlocked(plans.getSnapshot().heard);
  }, [client, plans]);
  useEffect(() => {
    const can = () => capabilitySelector(client.getState().capabilities);
    const offAdd = commands.register('window', 'mixer.bus.add', () => {
      const snapshot = client.model.getSnapshot();
      if (!snapshot || !busesListed(can()) || !can().command('bus.add') || structuralBlocked(plans.getSnapshot().heard)) return false;
      // The new bus is selected and scrolled to once the engine has it (m5c-ui-sends; 3.4).
      const busId = newBusId();
      const command = addBusCommand(snapshot, nextBusName(snapshot, (n) => t('bus.default', { n })), () => busId);
      void client.execute(command.commands, command.expectedRevision).then(
        () => {
          buses.set(busId);
          busReveal.request(busId, false);
        },
        () => undefined,
      );
      return true;
    });
    const offRemove = commands.register('window', 'mixer.bus.remove', () => {
      const snapshot = client.model.getSnapshot();
      const busId = buses.getSnapshot();
      if (!snapshot || busId === null || !busRemoveAllowed()) return false;
      const removal = busRemoval(snapshot, busId);
      if (!removal) return false;
      return removeWithUndo(client, undoOffer, removeBusCommand(snapshot, busId), (l) => busRemovedWords(removal.name, removal.summary, translator(l)));
    });
    // Escape with the lower zone focused clears the bus selection.
    const offCancel = commands.register('lower', 'edit.cancel', () => {
      // A take heard without being chosen stops first (UI redesign 3.5 (f)).
      const stop = stopRequest(plans.getSnapshot().heardTake);
      if (stop) {
        void client.request(stop.method, stop.params).catch(() => undefined);
        return true;
      }
      if (buses.getSnapshot() === null) return false;
      buses.set(null);
      return true;
    });
    return () => {
      offAdd();
      offRemove();
      offCancel();
    };
  }, [commands, client, buses, plans, t, busRemoveAllowed, undoOffer]);
  const epoch = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState().epoch,
  );
  const insertsRef = useRef(inserts);
  insertsRef.current = inserts;
  // A reconnect or a session epoch clears the selections and closes the
  // plugin picker: what they showed was read from the session before.
  useEffect(() => {
    setTracks(NO_TRACKS);
    buses.set(null);
    insertsRef.current?.picker.cancel();
  }, [reconnects, epoch, buses]);
  // Projects: the key commands and menu items, and the start view.
  useEffect(() => project.bind(commands, () => capabilitySelector(client.getState().capabilities)), [project, commands, client]);
  const startView = useSyncExternalStore(project.subscribe, () => project.getSnapshot().shell && project.getSnapshot().startView);
  // The project menu under the session's name (m5c-ui-start-projects): read
  // when the top bar renders, so its first line says the saved state now.
  const projectMenu = useCallback((): readonly ProjectMenuEntry[] => {
    const view = project.getSnapshot();
    const locale = localeStore().getSnapshot();
    const name = client.model.getSnapshot()?.root?.name ?? '';
    return projectMenuEntries({
      t,
      can: capabilitySelector(client.getState().capabilities),
      shell: view.shell,
      current: view.current,
      recent: view.recent,
      head: savedLine({ name, marked: saved.getSnapshot(), savedAt: saved.savedAt(), changes: saved.changes() }, locale, new Date()),
      guard: structuralBlocked(plans.getSnapshot().heard) ? t(GUARD_REASON) : null,
      closeBlocked: project.closeBlocked(),
      platform,
    });
  }, [project, client, saved, plans, t, platform]);
  const pickProjectMenu = useCallback(
    (entry: ProjectMenuEntry) => {
      if (entry.kind === 'command') runMenuCommand(commands, entry.command);
      else if (entry.kind === 'recent') void project.openPath(entry.path);
    },
    [commands, project],
  );
  // Studio Setup: studio.setup, and the transport's buttons without a device.
  const [setupOpen, setSetupOpen] = useState(false);
  const openSetup = useCallback(() => setSetupOpen(true), []);
  const closeSetup = useCallback(() => setSetupOpen(false), []);
  const chooseThroughSetup = useMemo(() => chooseInSetup(openSetup, studioSetup), [openSetup, studioSetup]);
  const setupAvailable = studioSetupAvailable(capabilitySelector(capabilities));
  useEffect(
    () =>
      commands.register('window', 'studio.setup', () => {
        if (!studioSetupAvailable(capabilitySelector(client.getState().capabilities))) return false;
        setSetupOpen(true);
        return true;
      }),
    [commands, client],
  );
  // Export Audio Mixdown and Rename Project (m5c-ui-export): another session
  // closes their dialogs, whose names and range were the old one's.
  useEffect(() => exporting?.bind(commands, () => capabilitySelector(client.getState().capabilities)), [exporting, commands, client]);
  useEffect(() => renaming?.bind(commands, () => capabilitySelector(client.getState().capabilities)), [renaming, commands, client]);
  useEffect(
    () => () => {
      exporting?.sessionChanged();
      renaming?.cancel();
    },
    [exporting, renaming, epoch],
  );
  const bundle = useSyncExternalStore(project.subscribe, () => project.getSnapshot().current);
  // Help > Key Commands (m5b-ui-keymap; UI redesign 3.6): the read-only list, from the menu only.
  const [keysOpen, setKeysOpen] = useState(false);
  const closeKeys = useCallback(() => setKeysOpen(false), []);
  useEffect(
    () =>
      commands.register('window', 'help.keyCommands', () => {
        setKeysOpen(true);
        return true;
      }),
    [commands],
  );
  // The start view's audio row (m5c-ui-status-first-run): Use it opens Studio Setup and makes its choice there.
  const startAudio = useMemo(
    () =>
      deviceList
        ? { engineStatus, devices: deviceList, choice: deviceChoice, platform, onStudioSetup: openSetup, onUse: (choice: DeviceSelection) => void chooseThroughSetup(choice) }
        : null,
    [deviceList, engineStatus, deviceChoice, platform, openSetup, chooseThroughSetup],
  );
  // The empty state's check: Windows by its drivers, else macOS or another system.
  const setupPlatform = platform === 'mac' ? 'mac' : typeof navigator !== 'undefined' && /^Win/.test(navigator.platform) ? 'win' : 'other';
  const sessionRate = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot()?.root?.sampleRate ?? null,
  );
  // A reconnect clears the plan review's selection, its ticks and its pin (spec 4.5 C8),
  // and so does a session epoch: the plans are another session's.
  const seenSession = useRef({ reconnects, epoch });
  useEffect(() => {
    const seen = seenSession.current;
    if (reconnects === seen.reconnects && epoch === seen.epoch) return;
    seenSession.current = { reconnects, epoch };
    review.reset();
  }, [review, reconnects, epoch]);
  const ghosts = useReviewGhosts(review);
  // The side heard, for the edit guard of the zones (m5b-ui-audition).
  const heard = useSyncExternalStore((listener) => plans.subscribe(listener), () => plans.getSnapshot().heard);
  // The take heard without being chosen, for the take lanes (UI redesign 3.5 (f)).
  const heardTake = useSyncExternalStore((listener) => plans.subscribe(listener), () => plans.getSnapshot().heardTake);
  const locate = useCallback((frames: string) => void transport.locate(frames), [transport]);
  const timeFormat = useSyncExternalStore(layout.subscribe, () => layout.getSnapshot().layout.timeFormat);
  const racks = useSyncExternalStore(layout.subscribe, () => layout.getSnapshot().layout.racks);
  // The Notepad (m5b-ui-notepad): its drafts live as long as the window, its
  // commits go through the edit guard, and whether it is open is kept in
  // siann.layout.v1.
  // The Inspector's sections (m5c-ui-channel-inspector): what a user opened or
  // closed. A head's click stores the other state than the one shown (the
  // automatic rule's included); Ctrl-click (Cmd-click) opens it alone.
  const inspectorSections = useSyncExternalStore(layout.subscribe, () => layout.getSnapshot().layout.inspector);
  const onSection = useCallback(
    (section: InspectorSection, only: boolean, open: boolean) =>
      layout.dispatch(only ? { type: 'sectionOnly', section } : { type: 'section', section, open }),
    [layout],
  );
  const addTrack = useCallback(() => void commands.run('project', 'track.add'), [commands]);
  const notepad = useMemo(
    () =>
      createNotepadStore({
        model: client.model,
        execute: (commands, revision) => client.execute(commands, revision),
        blocked: () => structuralBlocked(plans.getSnapshot().heard),
        refusal: refusalOf,
      }),
    [client, plans],
  );
  useEffect(() => () => notepad.dispose(), [notepad]);
  const openMedia = useCallback(() => void commands.run('window', 'media.open'), [commands]);
  const trackName = useCallback((id: string) => (client.model.select(`track:${id}`) as { name?: string } | undefined)?.name ?? id, [client]);
  const busName = useCallback((id: string) => (client.model.select(`bus:${id}`) as { name?: string } | undefined)?.name ?? id, [client]);
  // R arms the selected track; Num * and Ctrl+Shift+R record (m5b-ui-recording).
  const selectedRef = useRef(tracks.primary);
  selectedRef.current = tracks.primary;
  // The Meter tab's settings (m5c-ui-media-meter): the hold applies to every
  // meter (the MixConsole shares the store); reset when playback starts
  // resets the integrated loudness and clears the peaks on the transport's
  // stopped-to-playing edge.
  const [meterSettings] = useState(() => new MeterSettingsStore(storage));
  useEffect(() => {
    const apply = () => meterStore.setHold(meterSettings.getSnapshot().hold === 'reset' ? Infinity : HOLD_SECONDS);
    apply();
    return meterSettings.subscribe(apply);
  }, [meterSettings, meterStore]);
  useEffect(
    () =>
      watchResetOnPlay({
        source: { subscribe: (listener) => realtime.subscribe(listener), playing: () => realtime.playhead()?.playing === true },
        enabled: () => meterSettings.getSnapshot().resetOnPlay,
        listed: () => capabilitySelector(client.getState().capabilities).has('meter.reset_loudness'),
        resetLoudness: () => void client.resetLoudness().catch(() => undefined),
        clearPeaks: () => meterStore.resetAll(),
      }),
    [realtime, meterSettings, client, meterStore],
  );
  // The import options (m5c-ui-media-meter): where the files chosen or
  // dropped on the Media tab go; the selected audio track and the transport's
  // position as they are when the files arrive.
  const importContext = useCallback((): ImportContext => {
    const id = selectedRef.current;
    const entity = id ? (client.model.select(`track:${id}`) as TrackEntity | undefined) : undefined;
    const can = capabilitySelector(client.getState().capabilities);
    const playhead = realtime.playhead()?.playheadSamples;
    return {
      track: entity && entity.kind !== 'instrument' ? { id: entity.id, name: entity.name } : null,
      position: playhead && /^\d+$/.test(playhead) ? BigInt(playhead) : 0n,
      canPlace: can.command('clip.place'),
      canAddTrack: can.command('track.add'),
    };
  }, [client, realtime]);
  const importOptions = useMemo(() => (media ? new ImportOptions({ storage, importer: media.importer, context: importContext }) : null), [media, storage, importContext]);
  const mediaHost = useMemo<MediaHost | null>(
    () =>
      media
        ? {
            ...media,
            peaks,
            ...(importOptions ? { options: importOptions } : {}),
            cursor: () => {
              const context = importContext();
              return { trackId: context.track?.id ?? null, position: context.position };
            },
          }
        : null,
    [media, peaks, importOptions, importContext],
  );
  // Project > Import Audio Files... (no key): the file dialog, then always the options.
  useEffect(
    () =>
      commands.register('window', 'media.import', () => {
        const bridge = media?.bridge;
        const can = capabilitySelector(client.getState().capabilities);
        if (!bridge || !importOptions || !can.has('media.import') || structuralBlocked(plans.getSnapshot().heard)) return false;
        const formats = acceptedFormats(client.getState().capabilities);
        void bridge.choose({ formats, label: translator(localeStore().getSnapshot())('media.formats') }).then((paths) => (paths.length > 0 ? importOptions.request(paths, { ask: true }) : undefined));
        return true;
      }),
    [commands, media, importOptions, client, plans],
  );
  // A card case blocking R or Num * opens its card at the button (m5c-ui-record-path), and so does one found after a press (macOS).
  useEffect(() => {
    const cards = record?.cards;
    if (!record) return undefined;
    const offs = [bindRecordCommands(commands, record.controller, { selectedTrack: () => selectedRef.current, ...(cards ? { onBlocked: (_card: CardCase, anchor: CardAnchor) => cards.open(anchor) } : {}) })];
    if (cards) offs.push(record.controller.onBlocked((_card, anchor) => cards.open(anchor)));
    return () => offs.forEach((off) => off());
  }, [record, commands]);
  // What the cards name and open: the selected track, the running device's name, Studio Setup, the add-track panel, "Don't remind again".
  const recordHost = useMemo<RecordHost | null>(
    () =>
      record
        ? {
            ...record,
            selectedTrack: () => selectedRef.current,
            deviceName: () => {
              const id = engineStatus.getSnapshot()?.device?.id;
              return id ? deviceName(id, deviceList?.getSnapshot().devices ?? []) : null;
            },
            ...(setupAvailable ? { onStudioSetup: openSetup } : {}),
            onAddTrack: () => void commands.run('project', 'track.add'),
            neverNotice: () => layout.dispatch({ type: 'monitorNotice', value: 'never' }),
          }
        : null,
    [record, engineStatus, deviceList, setupAvailable, openSetup, commands, layout],
  );
  // e (m5b-ui-editor-channel): the Channel zone on a track, or hidden while it shows it.
  const viewport = useViewport();
  const shellState = useSyncExternalStore(layout.subscribe, layout.getSnapshot);
  const channelVisible = effectiveLayout(shellState, viewport).zones.channel.visible;
  // The zone's subject (m6c-ui-master-channel; UI redesign 3.4): the primary
  // selected track, or the master by its e; a new track selection gives it back to the track.
  const [channelSubject, setChannelSubject] = useState<ChannelSubject>('track');
  const subjectRef = useRef(channelSubject);
  subjectRef.current = channelSubject;
  useEffect(() => setChannelSubject('track'), [tracks]);
  // Hidden any way (a key, the zone button, a small window): back to the track.
  useEffect(() => setChannelSubject((subject) => subjectWhen({ subject, channelVisible })), [channelVisible]);
  const onEditChannel = useCallback(
    (trackId: string) => {
      const size = { width: window.innerWidth, height: window.innerHeight };
      const visible = effectiveLayout(layout.getSnapshot(), size).zones.channel.visible;
      const action = editChannel({ trackId, selectedTrackId: selectedRef.current, channelVisible: visible, subject: subjectRef.current });
      if (!action) return;
      const select = action.select;
      if (select) setTracks((current) => (current.primary === select && current.ids.length === 1 ? current : selectTrack(current, select, 'replace', client.model.getSnapshot()?.trackOrder ?? [])));
      setChannelSubject(action.subject);
      layout.dispatch({ type: action.zone, zone: 'channel', viewport: size });
    },
    [client, layout],
  );
  const onEditMaster = useCallback(() => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    const visible = effectiveLayout(layout.getSnapshot(), size).zones.channel.visible;
    const action = editMaster({ subject: subjectRef.current, channelVisible: visible });
    setChannelSubject(action.subject);
    layout.dispatch({ type: action.zone, zone: 'channel', viewport: size });
  }, [layout]);
  const trackChannelVisible = channelVisible && channelSubject === 'track';
  // A double-click on a clip's body: the clip, now primary, in the Editor tab.
  const openEditor = useCallback(
    (id: string) => {
      clipRef.current = id;
      setClipId(id);
      commands.run('window', 'editor.open');
    },
    [commands],
  );
  const selectedClip = useCallback(() => clipRef.current, []);
  const can = capabilitySelector(capabilities);
  const recoverable = record !== null && recordGates(can).record && can.has('record.recover_take');
  return (
    <CapabilitiesContext.Provider value={capabilities}>
     <RecordContext.Provider value={recordHost}>
     <IoContext.Provider value={io}>
     <LevelBarsContext.Provider value={bars}>
     <AutomationContext.Provider value={automation}>
     <InsertsContext.Provider value={inserts ?? null}>
      <TimeFormatContext.Provider value={timeFormat}>
       <ReviewContext.Provider value={review}>
        <GhostContext.Provider value={ghosts}>
        <HeardContext.Provider value={heard}>
        <HeardTakeContext.Provider value={heardTake}>
        <Shell
          client={client}
          plans={plans}
          review={review}
          engineStatus={engineStatus}
          store={layout}
          commands={commands}
          platform={platform}
          banner={<AuditionBanner client={client} plans={plans} applied={applied} />}
          phase={phase}
          toasts={toasts}
          realtime={realtime}
          transport={transport}
          loopClick={loopClick}
          history={history}
          left={<Inspector client={client} gestures={gestures} trackId={tracks.primary} plans={plans} notepad={notepad} sections={inspectorSections} onSection={onSection} onAddTrack={addTrack} channelVisible={trackChannelVisible} onEditChannel={onEditChannel} />}
          channel={<ChannelZone client={client} gestures={gestures} realtime={realtime} store={meterStore} trackId={tracks.primary} subject={channelSubject} onMeterHooks={onChannelMeterHooks} />}
          lowerEditor={<EditorTab key={epoch} client={client} peaks={peaks} clipId={clipId} layout={layout} commands={commands} platform={platform} realtime={realtime} onHooks={onEditorHooks} />}
          selectedClip={selectedClip}
          project={
            <Counted id="timeline">
              <Timeline
                key={epoch}
                client={client}
                peaks={peaks}
                commands={commands}
                layout={layout}
                realtime={realtime}
                selectedTrackId={tracks.primary}
                selectedTrackIds={tracks.ids}
                onSelectTrack={onSelectTrack}
                platform={platform}
                onSelect={selectClip}
                onSelectClips={setClips}
                onHooks={onTimelineHooks}
                onLocate={locate}
                loopClick={loopClick}
                reconnects={reconnects}
                review={review}
                toasts={toasts}
                media={media}
                onOpenMedia={openMedia}
                onOpenEditor={openEditor}
                engineStatus={engineStatus}
                undoOffer={undoOffer}
              />
            </Counted>
          }
          lower={
            <Counted id="mixer">
              <Mixer onAddBus={() => void commands.run('window', 'mixer.bus.add')} client={client} gestures={gestures} realtime={realtime} selectedTrackId={tracks.primary} selectedTrackIds={tracks.ids} onSelectTrack={onSelectTrack} onMeterHooks={onMeterHooks} racks={racks} meterStore={meterStore} busSelection={buses} channelTrackId={trackChannelVisible ? tracks.primary : null} onEditChannel={onEditChannel} masterEditLit={masterLit({ subject: channelSubject, channelVisible })} onEditMaster={onEditMaster} />
            </Counted>
          }
          right={<PlanPanel key={epoch} client={client} plans={plans} agents={agents} requests={requests} selection={selection} review={review} reconnects={reconnects} commands={commands} applied={applied} {...(copyAgentConnection ? { copyConnection: copyAgentConnection } : {})} />}
          rightMedia={<MediaTab key={epoch} client={client} media={mediaHost} commands={commands} />}
          rightMeter={<MeterPanel client={client} realtime={realtime} store={meterStore} settings={meterSettings} />}
          startView={startView ? <StartView project={project} audio={startAudio} /> : null}
          studioSetup={
            <StudioSetup
              open={setupOpen}
              controller={studioSetup}
              engineStatus={engineStatus}
              sessionRate={sessionRate}
              onClose={closeSetup}
              platform={setupPlatform}
              {...(onMicrophoneSettings ? { onMicrophoneSettings } : {})}
              {...(onAudioMidiSetup ? { onAudioMidiSetup } : {})}
            />
          }
          saved={saved}
          {...(feedback ? { feedback } : {})}
          projectMenu={projectMenu}
          onProjectMenuPick={pickProjectMenu}
          onStudioSetup={setupAvailable ? openSetup : undefined}
          {...(deviceList ? { devices: deviceList } : {})}
          {...(deviceChoice ? { pendingInput: deviceChoice } : {})}
        />
        <KeyCommands open={keysOpen} onClose={closeKeys} />
        {importOptions ? <ImportOptionsDialog options={importOptions} sessionRate={() => client.model.getSnapshot()?.root?.sampleRate ?? 48000} /> : null}
        {exporting ? <ExportDialog controller={exporting} client={client} bundle={bundle} platform={platform} /> : null}
        {renaming ? <RenameDialog controller={renaming} /> : null}
        {inserts && pluginsListed(capabilitySelector(capabilities)) ? <PluginPicker picker={inserts.picker} trackName={trackName} busName={busName} /> : null}
        {leaveQuestion ? <LeaveDialog question={leaveQuestion} {...(leaveRecorded ? { recorded: leaveRecorded } : {})} /> : null}
        {recoverable ? <PendingTakes controller={record.controller} client={client} /> : null}
        <RecordCardLayer />
        </HeardTakeContext.Provider>
        </HeardContext.Provider>
        </GhostContext.Provider>
       </ReviewContext.Provider>
      </TimeFormatContext.Provider>
     </InsertsContext.Provider>
     </AutomationContext.Provider>
     </LevelBarsContext.Provider>
     </IoContext.Provider>
     </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
}

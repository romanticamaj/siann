// The project zone's content (ADR-0019 point 3; UI redesign spec 2.1, 3.2,
// 3.3, 5.2, 10.8): the toolbar (Toolbar.tsx, the mockup's: the Object
// Selection and Split tools, snap and the grid type, auto-scroll, and the
// last refusal), the info line (InfoLine.tsx, editable since m5b-ui-edit-more), and below them the
// track list, its boundary and the event display, whose two canvases the
// imperative TimelineCanvas owns through refs. The event display's context
// menu opens the right zone's Media tab (m5b-ui-media), which replaced the
// Pool. No drawing state passes through React:
// the track list follows the canvas's view through a listener, the meters
// and the cursor read the RealtimeClient on their own frames.
//
// The project zone's key commands (keys/preset-cubase.ts) are registered
// here: Delete and Backspace, Escape, H and G, Shift+H and Shift+G, Shift+F,
// T, and the editing keys of m5-ui-edit-basics (1, 3, Alt+X, Ctrl+D, J,
// Ctrl+A, L, N, B, Alt+S, Shift+E, M, S, Shift+Delete), and F (auto-scroll,
// m5-ui-transport). The capability rule (spec 3.0) is editGates: a key,
// button or control exists only when engine.capabilities lists the commands
// (or the method) it ends in, and the canvas sends no gesture whose commands
// are not listed (it reads the latest capabilities through a ref). Lane
// heights, the snap state and auto-scroll are the layout store's
// (siann.layout.v1). The track selection is the app's: M, S, N, B and
// Shift+Delete act on its tracks; Shift+Delete asks first.
// m5-ui-transport: a click in the ruler's lower half or a Shift+Alt-click in
// the event display locates through onLocate (only when engine.capabilities
// lists transport.locate), and the canvas follows the layout store's
// auto-scroll setting. m5-ui-loop-click: the canvas's upper ruler half edits
// the locators through the LoopClickController (only when the engine lists
// session.set_locators and the locators feature), and P and Alt+P take the
// canvas's selection from here.
// m5b-ui-edit-more: 4 and 5 (Glue, Erase), edit.glue (no key), Ctrl+X, Ctrl+C,
// Ctrl+V, Alt+V, Ctrl+K (RepeatDialog asks for the count), the nudges, and
// Ctrl+Shift+A; the toolbar's snap type menu; the info line's typed values
// (infoLineEditCommand, one command list through the canvas); a refused glue
// is a toast (the `toasts` store) worded in the locale.
// m6a-ui-tools: 2, 6, 7 and 9 (Range Selection, Zoom, Mute, Play), F9 and
// F10 (the previous and the next usable tool, wrapping; F10 is always taken,
// so the menu bar does not open), Shift+M, Shift+U and Alt+M (the selected
// clips' mute), the range operations (Shift+X, Ctrl+Shift+X, Shift+Backspace,
// Ctrl+Shift+E, and Crop from the Edit menu), Escape dropping the range; the
// Play tool through a PlayToolController (model/play-tool.ts) on the session
// client's transport methods, disabled with the transport's reason without a
// device, and released when the window loses focus.
// m5b-ui-markers: the marker track while the engine lists features.markers
// and the marker commands (markers.ts markersEnabled), and its keys Insert,
// Shift+3..9, Num 3..9, Shift+N and Shift+B as window commands; Delete
// removes the selected marker.
// m5b-ui-audition (UI redesign 4.5 C5): while a proposal is heard the edit
// guard (model/edit-guard.ts) holds every structural edit: the canvas's
// `allows` refuses the structural ops, so no drag, split, place or volume
// gesture begins, and the structural keys (Delete, Alt+X, Ctrl+D, M, S,
// Shift+Delete, T) decline. Selecting, zooming and locating stay.
// m5b-ui-media (UR-5, 3.2): with the preload bridge and an engine that lists
// media.import, the event display is a drop target (data-drop-target): audio
// files dropped from the OS import (model/media-import.ts) and land at the
// drop position, snapped as a drag (media-drop.ts), a file of another type is
// refused with a toast before any request, and a Media tab row dropped there
// places one clip in one command.execute. While a file imports, a placeholder
// over the canvas shows its name and progress where its clip will land.
// While a proposal is heard the edit guard holds the drop: the event display
// is marked data-drop-target="guarded", a drop there sends nothing (neither
// media.import nor clip.place) and a toast gives the guard's reason.

import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';

import { localeStore, translator, useLocale, type MessageKey } from '../i18n/t';
import { currentPlatform } from '../keys/chord-label';
import type { CommandId, CommandRegistry } from '../keys/commands';
import type { CapabilitySelector } from '../model/capabilities';
import { automationGates } from '../model/automation';
import { loopClickGates, type LoopClickController } from '../model/loop-click';
import type { PeaksCache } from '../model/peaks-cache';
import type { Snapshot } from '../model/read-model';
import type { Viewport } from './geometry';
import type { RealtimeClient } from '../model/realtime-client';
import type { ReviewStore } from '../model/review-store';
import { ProtocolError, type SessionClient } from '../model/session-client';
import { GUARD_REASON, isStructural, structuralBlocked } from '../model/edit-guard';
import { useHeard, useHeardTake } from '../plans/heard-context';
import { pushRefusal } from '../i18n/errors';
import { stopRequest } from './take-audition';
import { useStepNames } from '../plans/hooks';
import { planNameParts } from '../plans/plan-name';
import { useCapabilities } from '../shell/Capable';
import { createLayoutStore, type LayoutStore } from '../shell/layout-store';
import type { ToastStore } from '../shell/toast-store';
import type { TimelineCommand } from './commands';
import { removeTracksCommand, trackMuteCommand, trackRemoval, trackSoloCommand, type GlueRefusal } from './edit-commands';
import { trackRemovalCounts, tracksRemovedWords } from '../model/removal-words';
import { offerClipsRemoved, removeWithUndo, type UndoOffer } from '../model/undo-offer';
import { infoLineEditCommand, type InfoField } from './info-line';
import { InfoLine } from './InfoLine';
import { RepeatDialog } from './RepeatDialog';
import { EventDisplayMenu } from './EventDisplayMenu';
import { clipMenuHead, clipMenuItems, CLIP_MENU_COMMANDS, menuClip, SPACE_MENU_COMMANDS, spaceMenuItems, type ClipMenuId, type SpaceMenuId } from './clip-menu';
import { clipTitle, mutedTitle } from './clip-title';
import { fadeCurveCommand } from './fades';
import { TOOL_ORDER } from './tools';
import { TOOL_COMMANDS } from './tool-hints';
import { revealMedia } from '../media/reveal';
import type { ClipEntity } from '../model/document';
import { frameToX, laneHeightOf, laneTops, lanesHeight, lanesTopOf } from './geometry';
import { placementCommand } from './media-drop';
import type { MediaEntity, TrackEntity } from '../model/document';
import { acceptedFormats, MEDIA_ROW_TYPE, splitDrop, type DroppedFile } from '../model/media-bridge';
import { refusedLine, type Placeholder } from '../model/media-import';
import type { MediaHost } from '../media/MediaTab';
import { CapabilitiesContext } from '../shell/Capable';
import { RecordingFeed } from '../model/record-clip';
import { useRecordHost } from '../shell/record-context';
import type { TrackSelectMode } from './selection';
import { IDLE_STATE, TimelineCanvas, type TimelineTestHooks } from './TimelineCanvas';
import { nextTool, previousTool, type Tool } from './tools';
import { PlayToolController } from '../model/play-tool';
import type { EngineStatusSource } from '../model/engine-status';
import { useTransportAvailability } from '../shell/Transport';
import { Toolbar } from './Toolbar';
import { addedTrackIds, addTracksCommand, copyName, duplicateLeavesOut, duplicateTrackCommand, NEW_IDS, nextChoice, rememberChoice, type AddTrackChoice } from './add-track';
import { AddTrackPanel, addTrackGates } from './AddTrackPanel';
import { TrackList } from './TrackList';
import { TrackListDivider } from './TrackListDivider';
import { TrackMenu } from './TrackMenu';
import { TakeMenu } from './TakeMenu';
import { chooseClipsCommand, loopTakesMessage, takeLaneGates, takeMenuItems, TakeLaneLatch } from './take-lanes';
import { canDuplicate, trackMenuItems, type TrackMenuId } from './track-menu';
import { locatorsOf, markersEnabled, newMarkerId } from './markers';
import { markerMenuHeader, markerMenuItems } from './marker-menu';
import { MarkerMenu } from './MarkerMenus';
import { RulerMenu } from './RulerMenu';
import { rulerMenuAction, rulerMenuHeader, rulerMenuItems, type RulerMenuId } from './ruler-menu';
import { ZoomerView } from './Zoomer';
import type { MarkerEntity } from '../model/document';

const EMPTY_HEIGHTS: Readonly<Record<string, number>> = Object.freeze({});
const NO_ROWS: Readonly<Record<string, readonly string[]>> = Object.freeze({});
const NO_IDS: readonly string[] = Object.freeze([]);

// The zoom slider's scale (m5c-ui-toolbar-ruler: the slider is the zoom control's, Zoomer.tsx).
export { zoomAt, zoomValue } from './Zoomer';

export type EditCommand = Extract<
  CommandId,
  | 'tool.select'
  | 'tool.split'
  | 'edit.splitAtCursor'
  | 'edit.duplicate'
  | 'edit.snapToggle'
  | 'edit.selectAll'
  | 'edit.delete'
  | 'transport.locateSelection'
  | 'transport.locateNextClip'
  | 'transport.locatePreviousClip'
  | 'view.zoomSelection'
  | 'view.zoomEvent'
  | 'track.muteSelected'
  | 'track.soloSelected'
  | 'track.removeSelected'
  | 'tool.glue'
  | 'tool.erase'
  | 'edit.glue'
  | 'edit.cut'
  | 'edit.copy'
  | 'edit.paste'
  | 'edit.pasteAtOrigin'
  | 'edit.repeat'
  | 'edit.nudgeLeft'
  | 'edit.nudgeRight'
  | 'edit.nudgeStartLeft'
  | 'edit.nudgeStartRight'
  | 'edit.nudgeEndLeft'
  | 'edit.nudgeEndRight'
  | 'edit.selectNone'
  | 'tool.range'
  | 'tool.zoom'
  | 'tool.mute'
  | 'tool.draw'
  | 'tool.play'
  | 'tool.previous'
  | 'tool.next'
  | 'edit.muteClips'
  | 'edit.unmuteClips'
  | 'edit.toggleMuteClips'
  | 'edit.splitRange'
  | 'edit.cutTime'
  | 'edit.deleteTime'
  | 'edit.insertSilence'
  | 'edit.crop'
>;

// A refused glue's toast, by reason (UI redesign 3.2, "Tools").
const GLUE_REFUSED: Readonly<Record<GlueRefusal | 'selection', MessageKey>> = {
  no_next: 'glue.refused.no_next',
  gap: 'glue.refused.gap',
  other_media: 'glue.refused.other_media',
  source_not_continuous: 'glue.refused.source_not_continuous',
  other_track: 'glue.refused.other_track',
  other_lane: 'glue.refused.other_lane',
  selection: 'glue.refused.selection',
};

// The info line's fields and the commands each edit sends.
const INFO_EDIT_OPS: Readonly<Record<InfoField, string>> = {
  start: 'clip.move',
  length: 'clip.trim',
  offset: 'clip.trim',
  volume: 'clip.set_gain',
  // m5b-ui-fades: the fade fields, while the engine lists features.clipFades too.
  fadeIn: 'clip.set_fade',
  fadeOut: 'clip.set_fade',
};

// Which editing commands (keys, buttons) exist with these capabilities (UI
// redesign spec 3.0): each needs the commands it ends in (or, for L, N and
// B, the transport.locate method); selecting and zooming send nothing.
export function editGates(can: CapabilitySelector): Record<EditCommand, boolean> {
  const split = can.command('clip.trim') && can.command('clip.place');
  const locate = can.has('transport.locate');
  const glue = can.command('clip.remove') && can.command('clip.trim');
  const place = can.command('clip.place');
  const start = can.command('clip.trim') && can.command('clip.move');
  // m6a-ui-tools: the range operations compose the four clip commands; clip
  // mute needs the feature and the command; the Play tool the transport.
  const range = can.command('clip.trim') && can.command('clip.place') && can.command('clip.move') && can.command('clip.remove');
  const mute = can.feature('clipMute') && can.command('clip.set_mute');
  const play = can.has('transport.play') && can.has('transport.stop') && can.has('transport.locate');
  return {
    'tool.select': can.command('clip.move') || can.command('clip.trim') || can.command('clip.place'),
    'tool.split': split,
    'edit.splitAtCursor': split,
    'edit.duplicate': can.command('clip.place'),
    'edit.snapToggle': can.command('clip.move') || can.command('clip.trim') || can.command('clip.place'),
    'edit.selectAll': true,
    'edit.delete': can.command('clip.remove'),
    'transport.locateSelection': locate,
    'transport.locateNextClip': locate,
    'transport.locatePreviousClip': locate,
    'view.zoomSelection': true,
    'view.zoomEvent': true,
    'track.muteSelected': can.command('track.set_mute'),
    'track.soloSelected': can.command('track.set_solo'),
    'track.removeSelected': can.command('track.remove'),
    // m5b-ui-edit-more: each on the commands it sends; copy and Select None send nothing.
    'tool.glue': glue,
    'tool.erase': can.command('clip.remove'),
    'edit.glue': glue,
    'edit.cut': can.command('clip.remove'),
    'edit.copy': true,
    'edit.paste': place,
    'edit.pasteAtOrigin': place,
    'edit.repeat': place,
    'edit.nudgeLeft': can.command('clip.move'),
    'edit.nudgeRight': can.command('clip.move'),
    'edit.nudgeStartLeft': start,
    'edit.nudgeStartRight': start,
    'edit.nudgeEndLeft': can.command('clip.trim'),
    'edit.nudgeEndRight': can.command('clip.trim'),
    'edit.selectNone': true,
    'tool.range': range,
    'tool.zoom': true,
    'tool.mute': mute,
    // m6a-ui-automation: the lanes and the two commands a drawn point ends in.
    'tool.draw': automationGates(can).draw,
    'tool.play': play,
    'tool.previous': true,
    'tool.next': true,
    'edit.muteClips': mute,
    'edit.unmuteClips': mute,
    'edit.toggleMuteClips': mute,
    'edit.splitRange': range,
    'edit.cutTime': range,
    'edit.deleteTime': range,
    'edit.insertSilence': range,
    'edit.crop': range,
  };
}

// The editing commands that send structural commands (the edit guard holds them).
const STRUCTURAL_EDITS: ReadonlySet<EditCommand> = new Set<EditCommand>([
  'edit.delete',
  'edit.splitAtCursor',
  'edit.duplicate',
  'track.muteSelected',
  'track.soloSelected',
  'track.removeSelected',
  // m6a-ui-tools (UI redesign 3.6): the range operations and clip mute.
  'edit.muteClips',
  'edit.unmuteClips',
  'edit.toggleMuteClips',
  'edit.splitRange',
  'edit.cutTime',
  'edit.deleteTime',
  'edit.insertSilence',
  'edit.crop',
]);

// The tools whose toolbar button the edit guard disables (Toolbar.tsx).
const GUARDED_TOOLS: ReadonlySet<Tool> = new Set<Tool>(['split', 'glue', 'erase', 'mute', 'draw']);
// Each tool's gate.
const TOOL_GATES: Readonly<Record<Tool, EditCommand>> = {
  select: 'tool.select',
  range: 'tool.range',
  split: 'tool.split',
  glue: 'tool.glue',
  erase: 'tool.erase',
  zoom: 'tool.zoom',
  mute: 'tool.mute',
  draw: 'tool.draw',
  play: 'tool.play',
};

export interface TimelineProps {
  readonly client: SessionClient;
  readonly peaks: PeaksCache;
  readonly commands: CommandRegistry;
  // The zone layout (the track list's width, the lane heights, snap); a private one when absent.
  readonly layout?: LayoutStore;
  readonly realtime?: RealtimeClient | null;
  // The primary selected track and every selected track (the app's).
  readonly selectedTrackId?: string | null;
  readonly selectedTrackIds?: readonly string[];
  readonly onSelectTrack?: (trackId: string, mode: TrackSelectMode) => void;
  // Which key is Mod for the tool modifiers.
  readonly platform?: 'mac' | 'other';
  // The reconnects so far (model/connection-phase.ts); each one clears the selection.
  readonly reconnects?: number;
  // The selected clip, for the left zone.
  readonly onSelect?: (clipId: string | null) => void;
  // Every selected clip, as the selection changes (m5b-ui-composer: sent with an agent request).
  readonly onSelectClips?: (clipIds: readonly string[]) => void;
  // A click in the ruler's lower half or a Shift+Alt-click in the event
  // display: locate the project cursor (frames).
  readonly onLocate?: (frames: string) => void;
  // Test-only (SIANN_SHELL_TEST=1): the canvas's hooks once it is mounted.
  readonly onHooks?: (hooks: TimelineTestHooks | null) => void;
  // Locators, cycle and metronome (m5-ui-loop-click); no band when absent.
  readonly loopClick?: LoopClickController;
  // The plan review (m5b-ui-ghosts): the canvas's ghosts and the toolbar's pill; none when absent.
  readonly review?: ReviewStore;
  // Where a refused glue's toast goes (m5b-ui-edit-more); none when absent.
  readonly toasts?: ToastStore;
  // Importing audio (m5b-ui-media): the bridge, the importer and the toasts; no drop target without the bridge.
  readonly media?: MediaHost | null;
  // The event display's context menu: show the right zone on the Media tab.
  readonly onOpenMedia?: () => void;
  // A double-click on a clip's body (m5b-ui-editor-channel): the clip in the lower zone's Editor tab.
  readonly onOpenEditor?: (clipId: string) => void;
  // engine.status (m6a-ui-tools): whether a device runs, for the Play tool; it may play when absent.
  readonly engineStatus?: EngineStatusSource;
  // A removal is not asked (m5c-ui-feedback-window; UI redesign 11.1): its done message offers Undo.
  readonly undoOffer?: UndoOffer | null;
}

const NO_STATUS: EngineStatusSource = { getSnapshot: () => null, subscribe: () => () => undefined };

const NO_PLACEHOLDERS: readonly Placeholder[] = Object.freeze([]);
const noPlaceholders = () => NO_PLACEHOLDERS;
const noSubscription = () => () => undefined;

// Where a placeholder sits over the canvas (canvas pixels), or null when its
// drop has no lane (the Media tab's Import).
export function placeholderBox(placeholder: Placeholder, trackOrder: readonly string[], view: Viewport): { left: number; top: number; height: number } | null {
  if (placeholder.lane === null || placeholder.position === null) return null;
  const left = frameToX(placeholder.position, view);
  const { trackId, newIndex } = placeholder.lane;
  const at = trackId !== null ? trackOrder.indexOf(trackId) : -1;
  if (at >= 0) return { left, top: laneTops(trackOrder, view)[at]!, height: laneHeightOf(trackId!, view) };
  const top = lanesTopOf(view) - (view.scrollY ?? 0) + lanesHeight(trackOrder, view) + (newIndex ?? 0) * view.laneHeight;
  return { left, top, height: view.laneHeight };
}

function useSessionId(client: SessionClient): string | null {
  return useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState().sessionId,
    () => client.getState().sessionId,
  );
}

// The scroll-zoom bar's thumb (`<i>`): left and width in percent of the
// session's extent (the last clip's end, or the view's end when that is
// further). Set from the canvas's view listener, never through React, so a
// page turn while playing commits nothing.
export function scrollThumb(view: Pick<Viewport, 'scrollFrames' | 'framesPerPixel' | 'width'>, snapshot: Snapshot | null): { left: string; width: string } | null {
  const scroll = Number(view.scrollFrames);
  if (!(view.framesPerPixel > 0) || !(view.width > 0)) return null;
  const visible = view.framesPerPixel * view.width;
  let end = scroll + visible;
  for (const clip of snapshot?.clips ?? []) {
    if (clip.position.domain === 'audio') end = Math.max(end, Number(clip.position.value) + Number(clip.length));
  }
  const percent = (frames: number) => `${Math.min(100, Math.max(0, (frames / end) * 100))}%`;
  return { left: percent(scroll), width: percent(visible) };
}

function send(client: SessionClient, command: TimelineCommand | null): boolean {
  if (!command) return false;
  void client.execute(command.commands, command.expectedRevision).catch(() => undefined);
  return true;
}

export function Timeline({
  client,
  peaks,
  commands,
  layout: given,
  realtime = null,
  selectedTrackId = null,
  selectedTrackIds,
  onSelectTrack,
  platform = 'other',
  onSelect,
  onSelectClips,
  onHooks,
  onLocate,
  loopClick,
  reconnects = 0,
  review,
  toasts,
  media = null,
  onOpenMedia,
  onOpenEditor,
  engineStatus,
  undoOffer = null,
}: TimelineProps) {
  const contentRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const displayRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const locale = useLocale();
  const t = translator(locale);
  const [own] = useState(() => (given ? null : createLayoutStore({ storage: null })));
  const layout = given ?? own!;
  const sessionId = useSessionId(client);
  const [timeline, setTimeline] = useState<TimelineCanvas | null>(null);
  // Ctrl+K's count dialog (m5b-ui-edit-more).
  const [repeating, setRepeating] = useState(false);
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;
  const undoOfferRef = useRef(undoOffer);
  undoOfferRef.current = undoOffer;
  // The event display's menus (m5c-ui-clips-automation): the clip's or the
  // empty space's, at client coordinates; "here" is the snapped frame.
  // A clip's menu keeps the clicked clip (null for the menu key): it is not
  // always the selection's primary clip.
  const [displayMenu, setDisplayMenu] = useState<{ x: number; y: number; kind: 'clip' | 'space'; frame: bigint; clipId?: string | null } | null>(null);
  // The ruler's and a marker's menus (m5c-ui-toolbar-ruler), at client coordinates.
  const [rulerMenu, setRulerMenu] = useState<{ x: number; y: number; frame: bigint } | null>(null);
  const [markerMenu, setMarkerMenu] = useState<{ x: number; y: number; markerId: string } | null>(null);
  // The add track panel, a header's menu and the name being edited
  // (m5c-ui-add-track); the tracks just added flash, the pending ones are
  // selected once the model has them.
  const [adding, setAdding] = useState<{ after: string | null; x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ trackId: string; x: number; y: number } | null>(null);
  // The take menu of a closed track's take clip (m6b-ui-take-lanes), at client coordinates.
  const [takeMenu, setTakeMenu] = useState<{ trackId: string; clipId: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string> | undefined>(undefined);
  const pendingTracks = useRef<readonly string[]>(NO_IDS);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const can = useCapabilities();
  const recordStore = useRecordHost()?.controller.store ?? null;
  const capabilities = useContext(CapabilitiesContext);
  const canRef = useRef(can);
  canRef.current = can;
  const heard = useHeard();
  const heardRef = useRef(heard);
  heardRef.current = heard;
  // The take heard without being chosen (take audition; UI redesign 3.5 (f)):
  // Escape stops it, and a refused audition.take is a toast.
  const heardTake = useHeardTake();
  const heardTakeRef = useRef(heardTake);
  heardTakeRef.current = heardTake;
  const listenRefused = useCallback((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const toasts = toastsRef.current;
    if (toasts) pushRefusal(toasts, error instanceof ProtocolError ? error.code : null, message, localeStore().getSnapshot());
  }, []);
  // Whether `op` may be sent now: listed by the engine, and not held by the edit guard.
  const allowed = useCallback((op: string) => canRef.current.command(op) && !(isStructural(op) && structuralBlocked(heardRef.current)), []);
  const locateRef = useRef(onLocate);
  locateRef.current = onLocate;
  const openEditorRef = useRef(onOpenEditor);
  openEditorRef.current = onOpenEditor;
  const gates = editGates(can);
  // The Play tool's device (m6a-ui-tools): the transport's availability, worded for the tool.
  const playAvailability = useTransportAvailability(client, engineStatus ?? NO_STATUS, 'tool.playNoDevice');
  const playReady = gates['tool.play'] && playAvailability.enabled;
  const playReadyRef = useRef(playReady);
  playReadyRef.current = playReady;
  const canAdd = can.command('track.add');
  const trackIds = selectedTrackIds ?? (selectedTrackId ? [selectedTrackId] : NO_IDS);
  const tracksRef = useRef(trackIds);
  tracksRef.current = trackIds;
  // M and S follow the primary's state, which need not be trackIds[0].
  const primaryRef = useRef(selectedTrackId);
  primaryRef.current = selectedTrackId;
  const trackListWidth = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => layout.getSnapshot().layout.trackList,
    () => layout.getSnapshot().layout.trackList,
  );
  // Auto-scroll (F; m5-ui-transport): a per-viewer setting of the layout store.
  const autoScroll = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => layout.getSnapshot().layout.autoScroll,
    () => layout.getSnapshot().layout.autoScroll,
  );
  const snap = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => layout.getSnapshot().layout.snap,
    () => layout.getSnapshot().layout.snap,
  );

  useEffect(() => {
    const content = contentRef.current;
    const overlay = overlayRef.current;
    const container = displayRef.current;
    if (!content || !overlay || !container) return undefined;
    const heights = () => (sessionId !== null ? layout.getSnapshot().layout.trackHeights[sessionId] : undefined) ?? EMPTY_HEIGHTS;
    // The red clips of a recording (m5b-ui-recording): the record state, the
    // input meters of the realtime frames, the document's committed clips.
    const feed = recordStore ? new RecordingFeed(recordStore, realtime ?? null, client.model) : null;
    // The Play tool (m6a-ui-tools): locate and play on a press, stop and locate back on release.
    const playTool = new PlayToolController({
      locate: (frames) => client.request('transport.locate', { frames }),
      play: () => client.request('transport.play', {}),
      stop: () => client.request('transport.stop', {}),
      cursor: () => realtime?.playhead()?.playheadSamples ?? null,
      playing: () => realtime?.playhead()?.playing ?? false,
      available: () => playReadyRef.current,
    });
    const surface = new TimelineCanvas({
      content,
      overlay,
      container,
      model: client.model,
      peaks,
      execute: (commands, expectedRevision) => client.execute(commands, expectedRevision),
      locale: {
        t: () => translator(localeStore().getSnapshot()),
        subscribe: (listener) => localeStore().subscribe(listener),
      },
      allows: allowed,
      // m5b-ui-fades: the handles while the engine lists the feature and the command.
      fadesEnabled: () => canRef.current.feature('clipFades') && canRef.current.command('clip.set_fade'),
      // m6b-ui-loop-record: the heard pass of a loop recording over the others.
      mutedUnder: () => canRef.current.feature('loopRecording'),
      // m5b-ui-markers: the marker track while the engine lists features.markers and the marker commands.
      markersEnabled: () => markersEnabled(canRef.current),
      playhead: realtime ?? undefined,
      laneHeights: {
        get: heights,
        subscribe: (listener) => {
          let last = heights();
          return layout.subscribe(() => {
            const next = heights();
            if (next !== last) {
              last = next;
              listener();
            }
          });
        },
      },
      // m6b-ui-take-lanes: the open take lanes of this session, while the engine lists them.
      takeLanes: {
        enabled: () => takeLaneGates(canRef.current).lanes,
        open: () => (sessionId !== null ? layout.getSnapshot().layout.takeLanes[sessionId] : undefined) ?? NO_IDS,
        subscribe: (listener) => {
          const lanes = () => layout.getSnapshot().layout.takeLanes;
          let last = lanes();
          return layout.subscribe(() => {
            if (lanes() === last) return;
            last = lanes();
            listener();
          });
        },
        onMenu: (trackId, clipId, x, y) => {
          setMenu(null);
          // After the press: the zone (tabIndex -1) takes the focus on it, which the menu then takes back.
          window.setTimeout(() => setTakeMenu({ trackId, clipId, x, y }), 0);
        },
      },
      // m6a-ui-automation: the open lanes of this session, while the engine lists them.
      automationLanes: {
        open: () => (sessionId !== null && automationGates(canRef.current).lanes ? layout.getSnapshot().layout.automationLanes[sessionId] : undefined) ?? NO_IDS,
        // m5c-ui-clips-automation: the stored rows of each track.
        rows: () => (sessionId !== null ? layout.getSnapshot().layout.automationRows[sessionId] : undefined) ?? NO_ROWS,
        subscribe: (listener) => {
          const lanes = () => layout.getSnapshot().layout;
          let last = lanes();
          return layout.subscribe(() => {
            const now = lanes();
            if (now.automationLanes === last.automationLanes && now.automationRows === last.automationRows) return;
            last = now;
            listener();
          });
        },
      },
      tooltip: tooltipRef.current,
      platform,
      locate: (frame) => (canRef.current.has('transport.locate') ? client.request('transport.locate', { frames: frame.toString() }) : undefined),
      onLocate: (frames) => {
        if (canRef.current.has('transport.locate')) locateRef.current?.(frames);
      },
      autoScroll: layout.getSnapshot().layout.autoScroll,
      locators: loopClick
        ? {
            enabled: () => loopClickGates(canRef.current).locators,
            cycle: () => loopClick.state.getSnapshot()?.cycle ?? false,
            subscribe: (listener) => loopClick.state.subscribe(listener),
            setLocators: (range) => void loopClick.setLocators(range),
            toggleCycle: () => loopClick.toggleCycle(),
          }
        : undefined,
      ghosts: review
        ? {
            ghosts: () => review.ghosts(),
            outlineStep: () => review.outlineStep(),
            subscribe: (listener) => review.subscribe(listener),
            pin: (step) => review.pinGhost(step),
            onReveal: (listener) => review.onReveal((request) => listener(request.step)),
          }
        : undefined,
      // Delete, Ctrl+X and the Erase tool: the one done message with Undo (11.1, "What is not asked").
      onClipsRemoved: (removed) => offerClipsRemoved(undoOfferRef.current, removed),
      onRefuse: (reason) => {
        const key = GLUE_REFUSED[reason];
        toastsRef.current?.push(translator(localeStore().getSnapshot())(key), (locale) => translator(locale)(key), { kind: 'notice' });
      },
      ...(feed ? { recording: feed } : {}),
      onOpenEditor: (clipId) => openEditorRef.current?.(clipId),
      playTool,
    });
    // The window losing focus ends a held Play press, as a release does.
    const blur = () => surface.releasePlay();
    window.addEventListener('blur', blur);
    surface.setSnap(layout.getSnapshot().layout.snap);
    const offAutoScroll = layout.subscribe(() => surface.setAutoScroll(layout.getSnapshot().layout.autoScroll));
    const offHeights = surface.onLaneHeights((trackIds, height) => {
      if (sessionId !== null) layout.dispatch({ type: 'allTrackHeights', sessionId, trackIds, height });
    });
    setTimeline(surface);
    onHooks?.(surface.testHooks());
    return () => {
      window.removeEventListener('blur', blur);
      onHooks?.(null);
      offHeights();
      offAutoScroll();
      surface.destroy();
      feed?.destroy();
      setTimeline(null);
    };
  }, [client, peaks, realtime, layout, sessionId, onHooks, platform, loopClick, review, recordStore]);

  useEffect(() => {
    timeline?.setSnap(snap);
  }, [timeline, snap]);

  // The band, the marker track and the automation lanes follow the capabilities; P and Alt+P take this canvas's selection.
  const bandGate = loopClickGates(can).locators;
  const markerGate = markersEnabled(can);
  const lanesGate = automationGates(can).lanes;
  const takesGate = takeLaneGates(can).lanes;
  useEffect(() => {
    timeline?.invalidate();
  }, [timeline, bandGate, markerGate, lanesGate, takesGate]);
  // The take lanes open once by themselves after a loop recording (m6b-ui-take-lanes; 3.5):
  // the latch notes the takes of a recording with a loop and gives back each
  // track whose take clips have arrived; a later close stays closed. Each
  // track that opens so says how many takes the loop recorded and which one is
  // heard (takes-a's status line), in a toast until the message area of
  // m5c-ui-feedback-window takes the window's messages; with the track's name
  // when several open at once.
  useEffect(() => {
    if (!recordStore || !takesGate || sessionId === null) return undefined;
    const latch = new TakeLaneLatch();
    const opened = () => {
      const current = client.model.getSnapshot();
      if (!current) return;
      const tracks = latch.snapshot(current);
      for (const trackId of tracks) {
        layout.dispatch({ type: 'takeLanes', sessionId, trackId, open: true });
        const said = loopTakesMessage(current, trackId);
        if (!said) continue;
        const name = (current.entities[`track:${trackId}`] as TrackEntity | undefined)?.name ?? trackId;
        const text = (locale: Parameters<typeof translator>[0]) => {
          const t = translator(locale);
          if (tracks.length > 1) return said.take === null ? t('takes.openedOnNone', { track: name, n: said.n }) : t('takes.openedOn', { track: name, n: said.n, take: said.take });
          return said.take === null ? t('takes.openedNone', { n: said.n }) : t('takes.opened', { n: said.n, take: said.take });
        };
        toastsRef.current?.push(text(localeStore().getSnapshot()), text, { kind: 'done' });
      }
    };
    const noted = () => {
      latch.record(recordStore.getSnapshot());
      opened();
    };
    noted();
    const offRecord = recordStore.subscribe(noted);
    const offModel = client.model.subscribe(opened);
    return () => {
      offRecord();
      offModel();
    };
  }, [recordStore, takesGate, sessionId, client, layout]);
  // The marker keys (m5b-ui-markers; window commands, as the locator keys):
  // Insert adds a position marker at the cursor (held while a proposal is
  // heard, the edit guard), Shift+3..9 and Num 3..9 go to position markers 3
  // to 9, Shift+N and Shift+B to the next and the previous marker. None
  // exists without the marker track.
  useEffect(() => {
    if (!timeline || !markerGate) return undefined;
    const goTo = [3, 4, 5, 6, 7, 8, 9] as const;
    const offs = [
      commands.register('window', 'marker.insert', () => (structuralBlocked(heardRef.current) ? false : timeline.insertMarker())),
      // Add Cycle Marker (m5c-ui-toolbar-ruler): over the locators; nothing without them.
      commands.register('window', 'marker.addCycle', () => (structuralBlocked(heardRef.current) ? false : timeline.addCycleFromLocators())),
      ...goTo.map((n) => commands.register('window', `marker.goTo${n}`, () => timeline.goToMarker(n))),
      commands.register('window', 'marker.next', () => timeline.nextMarker()),
      commands.register('window', 'marker.previous', () => timeline.previousMarker()),
    ];
    return () => offs.forEach((off) => off());
  }, [timeline, commands, markerGate]);
  // Rewind, forward and nudge cursor (m5b-ui-keymap; UI redesign 3.1, 3.6):
  // window commands through transport.locate, which the canvas sends where
  // the engine lists it. The key is taken whenever it does, so Ctrl+- and
  // Ctrl+= never zoom a browser tab (5.8); without a device the engine
  // refuses the locate and nothing moves.
  useEffect(() => {
    if (!timeline) return undefined;
    const take = (move: () => boolean) => (): boolean => {
      if (!canRef.current.has('transport.locate')) return false;
      move();
      return true;
    };
    const offs = [
      commands.register('window', 'transport.rewind', take(() => timeline.wind(-1))),
      commands.register('window', 'transport.forward', take(() => timeline.wind(1))),
      commands.register('window', 'transport.nudgeCursorLeft', take(() => timeline.nudgeCursor(-1))),
      commands.register('window', 'transport.nudgeCursorRight', take(() => timeline.nudgeCursor(1))),
    ];
    return () => offs.forEach((off) => off());
  }, [timeline, commands]);
  useEffect(() => (timeline && loopClick ? loopClick.useSelection(() => timeline.selectionSpan()) : undefined), [timeline, loopClick]);

  const state = useSyncExternalStore(
    (listener) => (timeline ? timeline.subscribe(listener) : () => {}),
    () => (timeline ? timeline.getState() : IDLE_STATE),
    () => (timeline ? timeline.getState() : IDLE_STATE),
  );
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
  const framesPerPixel = useSyncExternalStore(
    (listener) => (timeline ? timeline.subscribeView(listener) : () => {}),
    () => (timeline ? timeline.getView().framesPerPixel : 0),
    () => 0,
  );

  // The scroll thumb follows the canvas's view in the canvas's frame, as the track list does.
  const thumbRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!timeline) return undefined;
    const follow = () => {
      const el = thumbRef.current;
      const thumb = scrollThumb(timeline.getView(), client.model.getSnapshot());
      if (!el || !thumb) return;
      if (el.style.left !== thumb.left) el.style.left = thumb.left;
      if (el.style.width !== thumb.width) el.style.width = thumb.width;
    };
    follow();
    return timeline.subscribeView(follow);
  }, [timeline, client]);

  const onSelectTrackRef = useRef(onSelectTrack);
  onSelectTrackRef.current = onSelectTrack;
  // Opens the add panel: under the + button, or under the header of the track
  // the new ones go below. Nothing while a proposal is heard (the edit guard).
  const openAdd = useCallback(
    (below?: string): boolean => {
      const current = client.model.getSnapshot();
      if (!current || !allowed('track.add')) return false;
      const anchor = bodyRef.current?.querySelector(below === undefined ? '.corner .add' : `[data-testid="track-header-${CSS.escape(below)}"]`)?.getBoundingClientRect();
      setMenu(null);
      setAdding({ after: below ?? primaryRef.current ?? null, x: anchor?.left ?? 0, y: anchor?.bottom ?? 0 });
      return true;
    },
    [client, allowed],
  );
  const openInput = engineStatus ?? NO_STATUS;
  const inputChannels = useSyncExternalStore(
    (listener) => openInput.subscribe(listener),
    () => openInput.getSnapshot()?.device?.input?.channels ?? null,
    () => null,
  );
  const addTracks = (choice: AddTrackChoice) => {
    setAdding(null);
    const current = client.model.getSnapshot();
    if (!current || !allowed(choice.kind === 'bus' ? 'bus.add' : 'track.add')) return;
    const command = addTracksCommand(current, choice, can.command('track.set_input') ? inputChannels : null, NEW_IDS, t, can.command(choice.kind === 'bus' ? 'bus.set_output' : 'track.set_output'));
    pendingTracks.current = addedTrackIds(command);
    layout.dispatch({ type: 'rememberAddTrack', choice: rememberChoice(choice) });
    send(client, command);
  };
  useEffect(() => {
    const last = pendingTracks.current.at(-1);
    if (last === undefined || !snapshot?.entities[`track:${last}`]) return;
    setFresh(new Set(pendingTracks.current));
    pendingTracks.current = NO_IDS;
    onSelectTrackRef.current?.(last, 'replace');
    timeline?.revealTrack(last);
  }, [snapshot, timeline]);
  const startRename = useCallback(
    (trackId: string | null | undefined): boolean => {
      if (!trackId || !client.model.getSnapshot()?.entities[`track:${trackId}`] || !allowed('track.rename')) return false;
      timeline?.revealTrack(trackId);
      setRenaming(trackId);
      return true;
    },
    [client, allowed, timeline],
  );
  const duplicateTrack = useCallback(
    (trackId: string | null | undefined): boolean => {
      const current = client.model.getSnapshot();
      const source = trackId ? (current?.entities[`track:${trackId}`] as TrackEntity | undefined) : undefined;
      if (!current || !source || !canDuplicate(canRef.current) || !allowed('track.add')) return false;
      const command = duplicateTrackCommand(current, source.id, NEW_IDS, copyName(current, source.name, translator(localeStore().getSnapshot())));
      if (!command) return false;
      pendingTracks.current = addedTrackIds(command);
      if (duplicateLeavesOut(current, source.id)) {
        const text = (locale: Parameters<typeof translator>[0]) => translator(locale)('track.duplicateLeftOut', { name: source.name });
        toastsRef.current?.push(text(localeStore().getSnapshot()), text, { kind: 'notice' });
      }
      send(client, command);
      return true;
    },
    [client, allowed],
  );
  const openMenu = useCallback((trackId: string, x: number, y: number) => {
    setAdding(null);
    onSelectTrackRef.current?.(trackId, 'replace');
    setMenu({ trackId, x, y });
  }, []);
  const chooseMenu = (trackId: string, item: TrackMenuId) => {
    setMenu(null);
    const current = client.model.getSnapshot();
    if (item === 'rename') startRename(trackId);
    else if (item === 'addBelow') openAdd(trackId);
    else if (item === 'duplicate') duplicateTrack(trackId);
    else if (item === 'remove' && current && allowed('track.remove')) removeTracks(current, [trackId]);
    else if (sessionId !== null) layout.dispatch({ type: 'automationLanes', sessionId, trackId });
  };
  // A proposal becoming audible closes what would edit (the edit guard).
  const guarded = structuralBlocked(heard);
  useEffect(() => {
    if (!guarded) return;
    setAdding(null);
    setRenaming(null);
  }, [guarded]);

  const gateKey = JSON.stringify(gates);
  useEffect(() => {
    if (!timeline) return undefined;
    const gated = editGates(canRef.current);
    const offs = [
      // Escape stops a take heard without being chosen (3.5 (f)); otherwise it
      // ends placing mode and drops the range (m6a-ui-tools).
      commands.register('project', 'edit.cancel', () => {
        const stop = stopRequest(heardTakeRef.current);
        if (!stop) return void timeline.cancel();
        void client.request(stop.method, stop.params).catch(() => undefined);
        return true;
      }),
      commands.register('project', 'view.zoomIn', () => timeline.zoomIn()),
      commands.register('project', 'view.zoomOut', () => timeline.zoomOut()),
      commands.register('project', 'view.tracksTaller', () => timeline.tracksTaller()),
      commands.register('project', 'view.tracksShorter', () => timeline.tracksShorter()),
      commands.register('project', 'view.zoomFull', () => timeline.zoomFull()),
    ];
    const edit = (id: EditCommand, handler: () => boolean | void) => {
      if (!gated[id]) return;
      // A structural edit declines while a proposal is heard (the edit guard).
      const guarded = STRUCTURAL_EDITS.has(id) ? () => (structuralBlocked(heardRef.current) ? false : handler()) : handler;
      offs.push(commands.register('project', id, guarded));
    };
    const tracks = () => tracksRef.current;
    const selection = () => ({ primary: primaryRef.current, ids: tracksRef.current });
    // Deleting clips is not asked: its done message offers Undo (the canvas's onClipsRemoved; m5c-ui-feedback-window; 11.1).
    edit('edit.delete', () => void timeline.deleteSelected());
    edit('tool.select', () => timeline.setTool('select'));
    edit('tool.split', () => timeline.setTool('split'));
    edit('tool.glue', () => timeline.setTool('glue'));
    edit('tool.erase', () => timeline.setTool('erase'));
    edit('edit.glue', () => void timeline.glueSelection());
    edit('edit.cut', () => void timeline.cut());
    edit('edit.copy', () => timeline.copy());
    edit('edit.paste', () => void timeline.paste(false));
    edit('edit.pasteAtOrigin', () => void timeline.paste(true));
    edit('edit.repeat', () => {
      if (timeline.getState().selectedClipIds.length === 0) return false;
      setRepeating(true);
      return true;
    });
    edit('edit.nudgeLeft', () => void timeline.nudge('position', -1));
    edit('edit.nudgeRight', () => void timeline.nudge('position', 1));
    edit('edit.nudgeStartLeft', () => void timeline.nudge('startLeft'));
    edit('edit.nudgeStartRight', () => void timeline.nudge('startRight'));
    edit('edit.nudgeEndLeft', () => void timeline.nudge('endLeft'));
    edit('edit.nudgeEndRight', () => void timeline.nudge('endRight'));
    edit('edit.selectNone', () => timeline.selectNone());
    // m6a-ui-tools: the tools, F9 and F10, clip mute and the range operations.
    const usable = (tool: Tool): boolean => {
      if (!gated[TOOL_GATES[tool]]) return false;
      if (GUARDED_TOOLS.has(tool) && structuralBlocked(heardRef.current)) return false;
      return tool !== 'play' || playReadyRef.current;
    };
    edit('tool.range', () => timeline.setTool('range'));
    edit('tool.zoom', () => timeline.setTool('zoom'));
    edit('tool.mute', () => timeline.setTool('mute'));
    edit('tool.draw', () => timeline.setTool('draw'));
    edit('tool.play', () => (playReadyRef.current ? timeline.setTool('play') : false));
    // F10 is always taken, so the platform's menu bar does not open on it.
    edit('tool.previous', () => timeline.setTool(previousTool(timeline.getState().tool, usable)));
    edit('tool.next', () => timeline.setTool(nextTool(timeline.getState().tool, usable)));
    const selected = () => timeline.getState().selectedClipIds.length > 0;
    edit('edit.muteClips', () => (selected() ? void timeline.muteSelection('mute') : false));
    edit('edit.unmuteClips', () => (selected() ? void timeline.muteSelection('unmute') : false));
    edit('edit.toggleMuteClips', () => (selected() ? void timeline.muteSelection('toggle') : false));
    edit('edit.splitRange', () => (timeline.range() ? void timeline.splitRange() : false));
    edit('edit.cutTime', () => (timeline.range() ? void timeline.cutTime() : false));
    edit('edit.deleteTime', () => (timeline.range() ? void timeline.deleteTime() : false));
    edit('edit.insertSilence', () => (timeline.range() ? void timeline.insertSilence() : false));
    edit('edit.crop', () => (timeline.range() ? void timeline.cropRange() : false));
    edit('edit.splitAtCursor', () => void timeline.splitAtCursor());
    edit('edit.duplicate', () => void timeline.duplicate());
    edit('edit.snapToggle', () => layout.dispatch({ type: 'snapToggle' }));
    edit('edit.selectAll', () => timeline.selectAll());
    edit('transport.locateSelection', () => void timeline.locateSelection());
    edit('transport.locateNextClip', () => void timeline.locateNextClip(tracks()));
    edit('transport.locatePreviousClip', () => void timeline.locatePreviousClip(tracks()));
    edit('view.zoomSelection', () => timeline.zoomToSelection());
    edit('view.zoomEvent', () => timeline.zoomToEvent());
    edit('track.muteSelected', () => {
      const current = client.model.getSnapshot();
      return current ? send(client, trackMuteCommand(current, selection())) : false;
    });
    edit('track.soloSelected', () => {
      const current = client.model.getSnapshot();
      return current ? send(client, trackSoloCommand(current, selection())) : false;
    });
    edit('track.removeSelected', () => {
      const current = client.model.getSnapshot();
      const removal = current ? trackRemoval(current, tracks()) : null;
      return removal !== null && current !== null && removeTracks(current, removal.trackIds);
    });
    // m5c-ui-add-track: T opens the add panel; rename and duplicate take the
    // primary track. Each declines while a proposal is heard.
    if (canAdd) offs.push(commands.register('project', 'track.add', () => openAdd()));
    if (canRef.current.command('track.rename')) offs.push(commands.register('project', 'track.rename', () => startRename(primaryRef.current)));
    if (canDuplicate(canRef.current)) offs.push(commands.register('project', 'track.duplicate', () => duplicateTrack(primaryRef.current)));
    // m6b-ui-take-lanes (3.5 (c)): Up and Down choose the previous and the next
    // take where one is chosen, and leave the key alone elsewhere.
    if (takeLaneGates(canRef.current).lanes) {
      offs.push(commands.register('project', 'take.previous', () => timeline.stepTake(-1, primaryRef.current)));
      offs.push(commands.register('project', 'take.next', () => timeline.stepTake(1, primaryRef.current)));
    }
    return () => offs.forEach((off) => off());
  }, [timeline, commands, gateKey, canAdd, client, layout, openAdd, startRename, duplicateTrack, takesGate]);

  // Remove Track is not asked (UI redesign 11.1, "What is not asked"): one
  // track.remove per track, then a done message naming the tracks and what
  // went with them, with Undo.
  function removeTracks(current: Snapshot, trackIds: readonly string[]): boolean {
    const names = trackIds.map((id) => (current.entities[`track:${id}`] as TrackEntity | undefined)?.name ?? id);
    const counts = trackRemovalCounts(current, trackIds);
    return removeWithUndo(client, undoOffer, removeTracksCommand(current, trackIds), (l) => tracksRemovedWords(names, counts, translator(l)));
  }

  useEffect(() => {
    onSelect?.(state.selectedClipId);
  }, [onSelect, state.selectedClipId]);
  useEffect(() => {
    onSelectClips?.(state.selectedClipIds);
  }, [onSelectClips, state.selectedClipIds]);

  // The menu key and Shift+F10 (m5c-ui-clips-automation; UI redesign 11.1):
  // with the focus in the project zone and clips selected, the clip's menu of
  // the selection at its primary clip. An element's own menu key comes first.
  useEffect(() => {
    if (!timeline) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
      const focus = document.activeElement;
      if (!(focus instanceof HTMLElement) || !focus.closest('.zone-project') || focus.closest('[role="menu"], input, textarea, select')) return;
      const { selectedClipIds, selectedClipId } = timeline.getState();
      const clipId = selectedClipId ?? selectedClipIds[0];
      if (!clipId) return;
      const at = timeline.clipClientBox(clipId);
      if (!at) return;
      event.preventDefault();
      setDisplayMenu({ x: at.x, y: at.y, kind: 'clip', frame: 0n, clipId: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [timeline]);

  // A reconnect clears the selection (UI redesign spec 4.5 C8).
  const seenReconnects = useRef(reconnects);
  useEffect(() => {
    if (!timeline || reconnects === seenReconnects.current) return;
    seenReconnects.current = reconnects;
    timeline.clearSelection();
    setAdding(null);
    setMenu(null);
    setTakeMenu(null);
    setRenaming(null);
    setDisplayMenu(null);
  }, [timeline, reconnects]);

  const selectTrack = useCallback((trackId: string, mode: TrackSelectMode) => onSelectTrack?.(trackId, mode), [onSelectTrack]);

  // The proposal pill (m5b-ui-ghosts): the reviewable plan's name and the ghosts toggle.
  const names = useStepNames(client);
  const reviewSubscribe = (listener: () => void) => (review ? review.subscribe(listener) : () => undefined);
  const reviewed = useSyncExternalStore(reviewSubscribe, () => (review?.reviewable() ? review.plan() : undefined), () => undefined);
  const ghostsOn = useSyncExternalStore(reviewSubscribe, () => review?.getSnapshot().ghostsOn ?? true, () => true);
  const name = planNameParts(reviewed, t, names, can);
  const pill = review && name ? { lead: name.lead, steps: name.steps, on: ghostsOn, onToggle: () => review.toggleGhosts() } : null;

  // m5b-ui-media: the drop target, and the placeholders of the files importing.
  const mediaTab = can.has('media.import');
  const bridge = media?.bridge ?? null;
  const dropTarget = mediaTab && bridge !== null && media !== null;
  const dropGuarded = structuralBlocked(heard);
  const importer = media?.importer;
  const placeholders = useSyncExternalStore(importer ? importer.subscribe : noSubscription, importer ? importer.getSnapshot : noPlaceholders, noPlaceholders);
  // The placeholders follow the canvas's zoom and scroll.
  const [, setViewTick] = useState(0);
  useEffect(() => {
    if (!timeline || placeholders.every((p) => p.lane === null)) return undefined;
    return timeline.subscribeView(() => setViewTick((tick) => tick + 1));
  }, [timeline, placeholders]);
  const carriesMedia = (event: DragEvent<HTMLElement>) => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    return types.includes('Files') || types.includes(MEDIA_ROW_TYPE);
  };
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!carriesMedia(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!carriesMedia(event) || !media || !bridge) return;
    event.preventDefault();
    if (structuralBlocked(heardRef.current)) {
      // The edit guard (UI redesign 4.5 C5): nothing is imported or placed onto main while a proposal is heard.
      const text = (locale: Parameters<typeof translator>[0]) => translator(locale)(GUARD_REASON);
      media.toasts.push(text(localeStore().getSnapshot()), text, { kind: 'notice' });
      return;
    }
    const current = client.model.getSnapshot();
    const caps = canRef.current;
    const rowMedia = event.dataTransfer.getData(MEDIA_ROW_TYPE);
    if (rowMedia) {
      // A Media tab row: one clip.place (and track.add below the last track), one revision.
      const entity = current?.entities[`media:${rowMedia}`] as MediaEntity | undefined;
      const plan = timeline?.dropPlan(event.clientX, event.clientY, 1);
      const lane = plan?.lanes[0];
      if (!current || !entity || !plan || !lane || !caps.command('clip.place')) return;
      if (lane.trackId === null && !caps.command('track.add')) return;
      send(client, placementCommand(current, lane, { mediaId: entity.id, name: entity.name, frames: entity.frames }, plan.position));
      return;
    }
    const files: DroppedFile[] = Array.from(event.dataTransfer.files ?? []).map((file) => ({ name: file.name, path: bridge.pathForFile(file) }));
    const { accepted, refused } = splitDrop(files, acceptedFormats(capabilities));
    for (const file of refused) {
      const text = (locale: Parameters<typeof translator>[0]) => refusedLine(file.name, acceptedFormats(capabilities), translator(locale));
      media.toasts.push(text(localeStore().getSnapshot()), text, { kind: 'error' });
    }
    if (accepted.length === 0) return;
    const plan = caps.command('clip.place') && caps.command('track.add') ? timeline?.dropPlan(event.clientX, event.clientY, accepted.length) : null;
    if (plan) void media.importer.drop(accepted, plan);
    else void media.importer.importFiles(accepted.map((file) => file.path));
  };
  const view = timeline?.getView();
  const order = snapshot?.trackOrder ?? [];
  const menuTrack = menu ? (snapshot?.entities[`track:${menu.trackId}`] as TrackEntity | undefined) : undefined;
  const menuMarker = markerMenu && markerGate ? (snapshot?.entities[`marker:${markerMenu.markerId}`] as MarkerEntity | undefined) : undefined;
  // The ruler's menu's model at a frame (ruler-menu.ts).
  const rulerInput = (frame: bigint) => ({
    frame,
    locators: timeline?.locatorRange() ?? null,
    tempo: snapshot?.root?.tempo ?? [],
    sampleRate: snapshot?.root?.sampleRate ?? 48000,
    gates: { markers: markerGate, locators: bandGate, locate: can.has('transport.locate') },
    guard: guarded ? t(GUARD_REASON) : null,
  });
  // The clip's menu (m5c-ui-clips-automation): its model now, and what an item does.
  const primaryClip = state.selectedClipId ?? state.selectedClipIds[0] ?? null;
  // The clip the menu is about: the clicked one, also inside a selection whose primary clip is another (11.1).
  const menuClipId = menuClip(displayMenu?.kind === 'clip' ? (displayMenu.clipId ?? null) : null, state.selectedClipIds, primaryClip);
  const clipEntity = menuClipId && snapshot ? (snapshot.entities[`clip:${menuClipId}`] as ClipEntity | undefined) : undefined;
  const clipInput = () => {
    const now = timeline?.menuState() ?? { clipboard: false, cursorInside: false, glue: false };
    const loopGates = loopClick?.gates() ?? { locators: false, cycle: false, click: false };
    return {
      count: state.selectedClipIds.length,
      title: clipEntity && snapshot ? mutedTitle(clipTitle(snapshot, clipEntity), clipEntity.muted === true, t) : (menuClipId ?? ''),
      muted: clipEntity?.muted === true,
      gates,
      locators: loopClick !== undefined && loopGates.locators,
      loop: loopClick !== undefined && loopGates.locators && loopGates.cycle && can.has('transport.locate') && can.has('transport.play'),
      editor: onOpenEditor !== undefined,
      media: mediaTab && onOpenMedia !== undefined,
      cursorInside: now.cursorInside,
      glue: now.glue,
      device: loopClick?.deviceReady() ?? false,
      guard: guarded ? t(GUARD_REASON) : null,
    };
  };
  const chooseClip = (id: ClipMenuId) => {
    if (!timeline) return;
    if (id === 'editor') {
      if (primaryClip) onOpenEditor?.(primaryClip);
      return;
    }
    if (id === 'showMedia') {
      revealMedia(clipEntity?.mediaId ?? null);
      onOpenMedia?.();
      return;
    }
    const command = CLIP_MENU_COMMANDS[id];
    commands.run(command.startsWith('transport.') ? 'window' : 'project', command);
  };
  // The menu of empty space (m5c-ui-clips-automation).
  const toolReasons: Partial<Record<Tool, string>> = {};
  for (const tool of TOOL_ORDER) {
    if (guarded && GUARDED_TOOLS.has(tool)) toolReasons[tool] = t(GUARD_REASON);
    else if (tool === 'play' && playAvailability.reason) toolReasons[tool] = playAvailability.reason;
  }
  const spaceInput = () => ({
    clipboard: timeline?.menuState().clipboard ?? false,
    gates,
    locate: can.has('transport.locate'),
    markers: markerGate && can.command('marker.add'),
    importable: mediaTab && bridge !== null && media !== null && can.command('clip.place') && can.command('track.add'),
    media: mediaTab && onOpenMedia !== undefined,
    tool: state.tool,
    tools: TOOL_ORDER.filter((tool) => gates[TOOL_GATES[tool]]),
    disabledTools: toolReasons,
    guard: guarded ? t(GUARD_REASON) : null,
  });
  const chooseSpace = (id: SpaceMenuId, frame: bigint, at: { x: number; y: number }) => {
    const current = client.model.getSnapshot();
    if (!timeline || !current) return;
    if (id.startsWith('tool:')) {
      const tool = id.slice('tool:'.length) as Tool;
      commands.run('project', TOOL_COMMANDS[tool]);
    } else if (id === 'paste' || id === 'pasteAtOrigin') commands.run('project', SPACE_MENU_COMMANDS[id]);
    else if (id === 'locate') timeline.locateTo(frame);
    else if (id === 'marker') chooseRuler('marker', frame);
    else if (id === 'import') {
      if (!bridge || !media) return;
      void bridge.choose({ formats: acceptedFormats(capabilities), label: t('media.formats') }).then((paths) => {
        if (paths.length === 0) return;
        const plan = timeline.dropPlan(at.x, at.y, paths.length);
        const files = paths.map((path) => ({ name: path.split(/[\\/]/).pop() ?? path, path }));
        if (plan) void media.importer.drop(files, plan);
        else void media.importer.importFiles(paths);
      });
    } else if (id === 'selectAll') timeline.selectAll();
    else if (id === 'zoomFull') timeline.zoomFull();
    else if (id === 'media') onOpenMedia?.();
  };
  const chooseRuler = (id: RulerMenuId, frame: bigint) => {
    const current = client.model.getSnapshot();
    if (!timeline || !current) return;
    const action = rulerMenuAction(id, rulerInput(frame), current, newMarkerId());
    if (action?.kind === 'locate') timeline.locateTo(action.frame);
    else if (action?.kind === 'locators') timeline.setLocatorRange(action.range);
    else if (action?.kind === 'execute' && allowed('marker.add')) void timeline.sendCommand(action.command);
  };

  return (
    <section className="timeline">
      <Toolbar
        tool={state.tool}
        snap={snap}
        autoScroll={autoScroll}
        gates={{
          select: gates['tool.select'],
          range: gates['tool.range'],
          split: gates['tool.split'],
          glue: gates['tool.glue'],
          erase: gates['tool.erase'],
          zoom: gates['tool.zoom'],
          mute: gates['tool.mute'],
          draw: gates['tool.draw'],
          play: gates['tool.play'],
          snap: gates['edit.snapToggle'],
          autoScroll: can.has('transport.play'),
        }}
        playUnavailable={playAvailability.reason}
        error={state.error}
        onTool={(tool) => timeline?.setTool(tool)}
        onSnapToggle={() => layout.dispatch({ type: 'snapToggle' })}
        onGrid={(grid) => layout.dispatch({ type: 'setGrid', grid })}
        onTriplet={() => layout.dispatch({ type: 'snapTriplet' })}
        onSnapType={(snapType) => layout.dispatch({ type: 'setSnapType', snapType })}
        onAutoScroll={() => layout.dispatch({ type: 'autoScroll' })}
        pill={pill}
      />
      <InfoLine
        client={client}
        clipId={state.selectedClipId}
        tool={state.tool}
        selection={state.selectedClipIds}
        onEdit={
          timeline && (can.command('clip.move') || can.command('clip.trim') || can.command('clip.set_gain') || can.command('clip.set_fade'))
            ? (field, text, absolute) => {
                const current = client.model.getSnapshot();
                const primary = state.selectedClipId;
                if (!current || !primary || !can.command(INFO_EDIT_OPS[field])) return;
                if ((field === 'fadeIn' || field === 'fadeOut') && !can.feature('clipFades')) return;
                void timeline.sendCommand(infoLineEditCommand(current, state.selectedClipIds, primary, field, text, absolute));
              }
            : undefined
        }
        onFadeCurve={
          timeline && can.feature('clipFades') && can.command('clip.set_fade')
            ? (side, curve) => {
                const current = client.model.getSnapshot();
                if (!current || !allowed('clip.set_fade')) return;
                void timeline.sendCommand(fadeCurveCommand(current, state.selectedClipIds, side, curve));
              }
            : undefined
        }
      />
      <div className="arr-body" data-part="arrange" ref={bodyRef} style={{ gridTemplateColumns: `${trackListWidth}px var(--divider-w) minmax(0, 1fr)` }}>
        <TrackList
          client={client}
          realtime={realtime}
          timeline={timeline}
          layout={layout}
          sessionId={sessionId}
          selectedTrackId={selectedTrackId}
          selectedTrackIds={trackIds}
          onSelectTrack={selectTrack}
          engineStatus={engineStatus}
          adding={adding !== null}
          onAdd={() => (adding ? setAdding(null) : void openAdd())}
          renaming={renaming}
          onRenaming={setRenaming}
          onMenu={openMenu}
          fresh={fresh}
          onListenRefused={listenRefused}
        />
        <TrackListDivider layout={layout} />
        {/* The mockup's event display (mockup.html line 287): .lanes with the
            canvas #tl and the scroll-zoom bar. The overlay canvas, the drag
            tooltip and the zoom's range input are the app's own. */}
        <div
          className="lanes"
          data-testid="event-display"
          data-part="event-display"
          data-drop-target={dropTarget ? (dropGuarded ? 'guarded' : 'media') : undefined}
          ref={displayRef}
          onContextMenu={(event) => {
            event.preventDefault();
            // m5c-ui-toolbar-ruler: the ruler's menu, a marker's menu, nothing
            // on the rest of the marker row, else (the lanes) the event display's.
            const on = timeline?.contextAt(event.clientX, event.clientY) ?? null;
            if (on?.kind === 'none') return;
            if (on?.kind === 'ruler') return setRulerMenu({ x: event.clientX, y: event.clientY, frame: on.frame });
            if (on?.kind === 'marker') return setMarkerMenu({ x: event.clientX, y: event.clientY, markerId: on.markerId });
            // m5c-ui-clips-automation: a clip's menu, or the empty space's; none on a row.
            if (on?.kind === 'clip') return setDisplayMenu({ x: event.clientX, y: event.clientY, kind: 'clip', frame: on.frame, clipId: on.clipId });
            if (on?.kind === 'lane') setDisplayMenu({ x: event.clientX, y: event.clientY, kind: 'space', frame: on.frame });
          }}
          onDragOver={dropTarget ? onDragOver : undefined}
          onDrop={dropTarget ? onDrop : undefined}
        >
          <canvas ref={contentRef} id="tl" data-testid="timeline-content" />
          <canvas ref={overlayRef} className="timeline-layer timeline-overlay" data-testid="timeline-canvas" />
          <div ref={tooltipRef} className="tooltip drag-tooltip" data-testid="drag-tooltip" role="status" hidden />
          {view
            ? placeholders.map((placeholder) => {
                const box = placeholderBox(placeholder, order, view);
                if (!box) return null;
                const percent = placeholder.progress === null ? null : Math.round(placeholder.progress * 100);
                return (
                  <div
                    key={placeholder.key}
                    className="media-placeholder"
                    data-testid={`media-placeholder-${placeholder.key}`}
                    role="status"
                    style={{ left: box.left, top: box.top, height: box.height }}
                  >
                    <span className="media-placeholder-name" dir="auto">
                      {percent === null ? t('media.importingStart', { name: placeholder.name }) : t('media.importing', { name: placeholder.name, percent })}
                    </span>
                    <i className="media-placeholder-bar" style={{ width: `${percent ?? 0}%` }} />
                  </div>
                );
              })
            : null}
          <div className="hscroll" data-part="scroll-zoom">
            <i ref={thumbRef} />
          </div>
          {/* The zoom control (m5c-ui-toolbar-ruler; toolbar-a's .zoomer). */}
          <ZoomerView
            t={t}
            framesPerPixel={framesPerPixel}
            hasSelection={state.selectedClipIds.length > 0}
            onCommand={(id) => {
              if (!timeline) return;
              if (id === 'view.zoomIn') timeline.zoomIn();
              else if (id === 'view.zoomOut') timeline.zoomOut();
              else if (id === 'view.zoomFull') timeline.zoomFull();
              else if (id === 'view.zoomSelection') timeline.zoomToSelection();
              else if (id === 'view.tracksShorter') timeline.tracksShorter();
              else timeline.tracksTaller();
            }}
            onZoom={(fpp) => timeline?.setFramesPerPixel(fpp)}
          />
        </div>
      </div>
      {rulerMenu && snapshot ? (
        <RulerMenu
          key={`${rulerMenu.x},${rulerMenu.y}`}
          header={rulerMenuHeader(rulerInput(rulerMenu.frame), t)}
          items={rulerMenuItems(rulerInput(rulerMenu.frame), t, currentPlatform())}
          at={rulerMenu}
          onChoose={(id) => {
            const frame = rulerMenu.frame;
            setRulerMenu(null);
            chooseRuler(id, frame);
          }}
          onClose={() => setRulerMenu(null)}
        />
      ) : null}
      {markerMenu && menuMarker ? (
        <MarkerMenu
          key={markerMenu.markerId}
          header={markerMenuHeader(menuMarker, t)}
          items={markerMenuItems(menuMarker, { guard: guarded ? t(GUARD_REASON) : null, gates: { locate: can.has('transport.locate'), locators: bandGate } }, t, currentPlatform())}
          at={markerMenu}
          onChoose={(id) => {
            const markerId = markerMenu.markerId;
            setMarkerMenu(null);
            if (!timeline) return;
            if (id === 'rename') timeline.renameMarker(markerId);
            else if (id === 'locate') timeline.locateTo(BigInt(menuMarker.position));
            else if (id === 'locators') {
              const range = locatorsOf(menuMarker);
              if (range) timeline.setLocatorRange(range);
            } else if (id === 'zoom') timeline.zoomToMarker(markerId);
            else timeline.removeMarker(markerId);
          }}
          onClose={() => setMarkerMenu(null)}
        />
      ) : null}
      {displayMenu?.kind === 'clip' && state.selectedClipIds.length > 0 ? (
        <EventDisplayMenu
          key={`clip,${displayMenu.x},${displayMenu.y}`}
          label={t('clipMenu.label')}
          testid="clip-menu"
          header={clipMenuHead(clipInput(), t)}
          items={clipMenuItems(clipInput(), t, currentPlatform())}
          at={displayMenu}
          onChoose={chooseClip}
          onClose={() => setDisplayMenu(null)}
        />
      ) : null}
      {displayMenu?.kind === 'space' ? (
        <EventDisplayMenu
          key={`space,${displayMenu.x},${displayMenu.y}`}
          label={t('media.menu')}
          testid="event-display-menu"
          header={null}
          items={spaceMenuItems(spaceInput(), t, currentPlatform())}
          at={displayMenu}
          onChoose={(id) => chooseSpace(id, displayMenu.frame, displayMenu)}
          onClose={() => setDisplayMenu(null)}
        />
      ) : null}
      {adding && snapshot ? (
        <AddTrackPanel
          key={adding.after ?? ''}
          snapshot={snapshot}
          initial={nextChoice(snapshot, layout.getSnapshot().layout.addTrack, adding.after)}
          open={inputChannels}
          gates={addTrackGates(can)}
          at={adding}
          onAdd={addTracks}
          onClose={() => setAdding(null)}
        />
      ) : null}
      {takeMenu && snapshot && takesGate && takeMenuItems(snapshot, takeMenu.clipId).length > 0 ? (
        <TakeMenu
          key={takeMenu.clipId}
          items={takeMenuItems(snapshot, takeMenu.clipId)}
          guard={guarded ? t(GUARD_REASON) : null}
          at={takeMenu}
          onChoose={(item) => {
            setTakeMenu(null);
            const current = client.model.getSnapshot();
            if (!current || !allowed('clip.set_mute')) return;
            if (send(client, chooseClipsCommand(current, item.clipIds))) timeline?.selectClip(item.clipIds[0]!);
          }}
          onShowLanes={() => {
            setTakeMenu(null);
            if (sessionId !== null) layout.dispatch({ type: 'takeLanes', sessionId, trackId: takeMenu.trackId, open: true });
          }}
          onClose={() => setTakeMenu(null)}
        />
      ) : null}
      {menu && menuTrack ? (
        <TrackMenu
          key={menu.trackId}
          name={menuTrack.name}
          items={trackMenuItems(can, { lanesOpen: sessionId !== null && (layout.getSnapshot().layout.automationLanes[sessionId] ?? NO_IDS).includes(menu.trackId), guarded })}
          guard={guarded ? t(GUARD_REASON) : null}
          at={menu}
          onChoose={(item) => chooseMenu(menu.trackId, item)}
          onClose={() => setMenu(null)}
        />
      ) : null}
      <RepeatDialog
        open={repeating}
        snapshot={() => client.model.getSnapshot()}
        clipIds={() => timeline?.getState().selectedClipIds ?? []}
        onConfirm={(count) => {
          setRepeating(false);
          void timeline?.repeat(count);
        }}
        onCancel={() => setRepeating(false)}
      />
    </section>
  );
}

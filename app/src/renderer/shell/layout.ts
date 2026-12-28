// The zone layout (UI redesign spec 2.3 and 2.4) as pure functions: the
// stored layout under siann.layout.v1 (sizes, collapsed states, active tabs,
// strip width, the per-session track heights reserved for m5-ui-arrange, and
// the event display's snap state of m5-ui-edit-basics: on with grid Adapt to
// Zoom by default, per user like the rest, never sent to the engine),
// a reducer over it, and the effective layout a window of a given size shows.
//
// The track list / event display boundary (m5-ui-arrange) is not a zone: it
// drags within 140-420 px and never collapses. Track heights are kept per
// session id, clamped to 24-240 px.
//
// The stored layout is what the user chose and is per user, never per
// session. The effective layout applies the rules that depend on the window:
// the event display keeps 360x320 px (the lower zone gives way first, then
// the right zone, then the left: each shrinks to its minimum, then hides),
// the right zone becomes an overlay drawer under 1280 px wide, the left zone
// starts collapsed under 1100 px and the lower zone under 760 px high. Those
// rules never rewrite the stored layout; showing such a zone by its button or
// key is remembered for this window only (`opened`).
//
// The project zone is not a Zone: it has no size, no collapse and no action.
//
// The Channel zone (m5b-ui-editor-channel; UI redesign 2.1, 2.3, 2.4) is a
// zone of its own at the window's left edge, left of the Inspector: 148 px by
// default, 148 to 240 (m5c-ui-channel-inspector, the mix-ai review's
// channel-a; a size stored under 148 loads as the default), collapsed by
// default, shown and hidden independently of the left zone. It shares the left zone's grid column (ui/layout.css does not
// change), gives way after the left zone when the window shrinks and starts
// collapsed with it under 1100 px. It has one tab, Channel.
//
// Two view settings of the event display and the transport (m5-ui-transport;
// spec 3.1) are kept here too, per viewer and never sent to the engine:
// auto-scroll (F; on by default, as in Cubase) and the position display's
// primary format (Bars+Beats by default; the period key exchanges it with
// Seconds).

import { DEFAULT_SNAP, isGridType, isSnapType, type GridType, type SnapSettings, type SnapType } from '../timeline/snap';
import type { TimeFormat } from '../timeline/transport-time';

export type Zone = 'channel' | 'left' | 'lower' | 'right';
export const ZONES: readonly Zone[] = ['channel', 'left', 'lower', 'right'];

// The zones' tabs (3.0): the right zone's Media tab arrived with m5b-ui-media
// and its Meter tab with m5b-ui-meter, the lower zone's Editor tab with
// m5b-ui-editor-channel. The left zone's Editor tab (the Inspector's foot) is
// not in the usable release (docs/harness/follow-ups.md).
export interface ZoneTabs {
  readonly channel: 'channel';
  readonly left: 'track';
  readonly lower: 'mixconsole' | 'editor';
  readonly right: 'plans' | 'media' | 'meter';
}
const TABS: { readonly [Z in Zone]: readonly ZoneTabs[Z][] } = {
  channel: ['channel'],
  left: ['track'],
  lower: ['mixconsole', 'editor'],
  right: ['plans', 'media', 'meter'],
};

// The right zone's tab as the window shows it: the stored one when the engine
// has it (the Media tab needs media.import, the Meter tab features.loudness),
// Plans otherwise. The stored choice is left alone, so it comes back with an
// engine that has it.
export interface RightTabsAvailable {
  readonly media?: boolean;
  readonly meter?: boolean;
}

export function shownRightTab(tab: ZoneTabs['right'], available: RightTabsAvailable): ZoneTabs['right'] {
  if (tab === 'media' && !available.media) return 'plans';
  if (tab === 'meter' && !available.meter) return 'plans';
  return tab;
}

export function rightTab(layout: Pick<Layout, 'tabs'>, available: RightTabsAvailable): ZoneTabs['right'] {
  return shownRightTab(layout.tabs.right, available);
}

// Ctrl+Alt+Right / Left (zone.tab.next / prev; UI redesign 2.1): the tab
// `step` from `tab` in the zone's list as the window shows it (the right
// zone's tabs the engine has), wrapping; a zone with one tab stays on it.
export function nextTab<Z extends Zone>(zone: Z, tab: ZoneTabs[Z], step: 1 | -1, available: RightTabsAvailable = {}): ZoneTabs[Z] {
  const all = TABS[zone] as readonly ZoneTabs[Z][];
  const shown = (t: string) => zone !== 'right' || t === 'plans' || (t === 'media' && available.media === true) || (t === 'meter' && available.meter === true);
  const tabs = all.filter(shown);
  const at = tabs.indexOf(tab);
  if (at < 0 || tabs.length <= 1) return tab;
  return tabs[(at + step + tabs.length) % tabs.length]!;
}

export type StripWidth = 'normal' | 'narrow';

export interface Layout {
  readonly sizes: Readonly<Record<Zone, number>>;
  readonly collapsed: Readonly<Record<Zone, boolean>>;
  readonly tabs: ZoneTabs;
  readonly stripWidth: StripWidth;
  // The track list's width in px (m5-ui-arrange).
  readonly trackList: number;
  // Session id -> track id -> px (m5-ui-arrange); the zones are the same for every session.
  readonly trackHeights: Readonly<Record<string, Readonly<Record<string, number>>>>;
  // Session id -> the tracks whose automation lanes are open (m6a-ui-automation).
  readonly automationLanes: Readonly<Record<string, readonly string[]>>;
  // Session id -> the tracks whose take lanes are open (m6b-ui-take-lanes).
  readonly takeLanes: Readonly<Record<string, readonly string[]>>;
  // Session id -> track id -> the keys of the automation rows it shows, in
  // order (m5c-ui-clips-automation; UI redesign 11.1): absent until the first
  // close, change or add, then the list alone decides.
  readonly automationRows: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  // Auto-scroll in page mode while playing (m5-ui-transport).
  readonly autoScroll: boolean;
  // The position display's primary format; the other one is the secondary.
  readonly timeFormat: TimeFormat;
  // Snap on / off (J) and the grid type (m5-ui-edit-basics).
  readonly snap: SnapSettings;
  // The rack switches of the lower zone's tab row (mixer-racks; m5b-ui-inserts-master,
  // m5b-ui-sends-buses; UI redesign 3.4): the rack the strips' rack row shows,
  // one at a time, or none (the empty box).
  readonly racks: RackSwitches;
  // The Inspector's sections that open and close (m5b-ui-notepad, UI redesign
  // 3.4; m6a-ui-automation, 3.5; m5c-ui-channel-inspector, 11.1): what a user
  // opened or closed, per section, kept for every track. A section with
  // nothing stored follows its automatic rule (shell/inspector-sections.ts):
  // Inserts and Sends open when they hold something, the others shut.
  readonly inspector: InspectorSections;
  // What the add track panel was last used for (m5c-ui-add-track, 11.1).
  readonly addTrack: RememberedAddTrack;
  // The monitoring feedback notice (m5c-ui-record-path, 11.1): 'never' once
  // "Don't remind again" was pressed.
  readonly monitorNotice: MonitorNotice;
}

export type MonitorNotice = 'ask' | 'never';

// The add panel's choice as it is kept: no name, count or input port, which
// start again each time (timeline/add-track.ts).
export interface RememberedAddTrack {
  readonly kind: 'audio' | 'bus';
  readonly channels: 1 | 2;
  // A bus id, read as the master in a project without it; null for the master.
  readonly output: string | null;
  readonly noInput: boolean;
}
const DEFAULT_ADD_TRACK: RememberedAddTrack = Object.freeze({ kind: 'audio', channels: 1, output: null, noInput: false });

export interface InspectorSections {
  readonly routing?: boolean;
  readonly inserts?: boolean;
  readonly sends?: boolean;
  readonly agentChanges?: boolean;
  readonly automation?: boolean;
  readonly notepad?: boolean;
}
export type InspectorSection = keyof InspectorSections;
// In inspector-a's order.
export const INSPECTOR_SECTIONS: readonly InspectorSection[] = Object.freeze(['routing', 'inserts', 'sends', 'agentChanges', 'automation', 'notepad'] as const);
const DEFAULT_SECTIONS: InspectorSections = Object.freeze({});

export type Rack = 'routing' | 'inserts' | 'sends';
// The lit rack switches (m5c-ui-mixconsole; UI redesign 3.4): at most two, in
// the order they were lit; the strips show them in the fixed order Routing,
// Inserts, Sends (mixer/routing.ts, shownRacks).
export interface RackSwitches {
  readonly shown: readonly Rack[];
}
export const RACKS: readonly Rack[] = ['routing', 'inserts', 'sends'];
export const MAX_RACKS = 2;
const DEFAULT_RACKS: RackSwitches = Object.freeze({ shown: Object.freeze(['inserts'] as Rack[]) });

export interface ShellState {
  readonly layout: Layout;
  // Zones a small-window rule hides that the user showed in this window.
  readonly opened: readonly Zone[];
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export type ShellAction =
  // A drag ended at `size` px (0 or below the minimum: collapsed).
  | { readonly type: 'resize'; readonly zone: Zone; readonly size: number; readonly viewport: Viewport }
  // An arrow key on the focused boundary: +1 grows the zone by ARROW_STEP
  // (ARROW_STEP_LARGE with Shift).
  | { readonly type: 'step'; readonly zone: Zone; readonly direction: 1 | -1; readonly large?: boolean; readonly viewport: Viewport }
  // Home and End on the focused boundary: the zone's minimum or maximum, shown.
  | { readonly type: 'edge'; readonly zone: Zone; readonly edge: 'min' | 'max'; readonly viewport: Viewport }
  // Double-click on the boundary: the default size, shown.
  | { readonly type: 'reset'; readonly zone: Zone; readonly viewport: Viewport }
  | { readonly type: 'toggle'; readonly zone: Zone; readonly viewport: Viewport }
  | { readonly type: 'show'; readonly zone: Zone; readonly viewport: Viewport }
  | { readonly type: 'hide'; readonly zone: Zone; readonly viewport: Viewport }
  | { readonly type: 'tab'; readonly zone: Zone; readonly tab: string }
  // Show the zone on `tab`, or hide it when it already shows that tab (Alt+F3, F3).
  | { readonly type: 'showTab'; readonly zone: Zone; readonly tab: string; readonly viewport: Viewport }
  // Show the zone on `tab` and leave it shown (Ctrl+Alt+P, the Plans button).
  | { readonly type: 'openTab'; readonly zone: Zone; readonly tab: string; readonly viewport: Viewport }
  | TrackListAction
  | ViewAction;

// The transport's view settings (m5-ui-transport): no zone, no viewport.
export type ViewAction =
  // F or the auto-scroll button: toggle, or set `enabled`.
  | { readonly type: 'autoScroll'; readonly enabled?: boolean }
  // The period key: the primary and the secondary format change places.
  | { readonly type: 'exchangeFormats' }
  // A rack switch pressed: lit beside the one lit before (a third drops the
  // earliest), or off when it was lit; or set with `visible`.
  | { readonly type: 'rack'; readonly rack: Rack; readonly visible?: boolean }
  // An Inspector section's head (m5b-ui-notepad): set with `open`, or the
  // stored value flipped (nothing stored reads as shut).
  | { readonly type: 'section'; readonly section: InspectorSection; readonly open?: boolean }
  // Ctrl/Cmd-click on a head (m5c-ui-channel-inspector): that section open,
  // every other one shut, all six recorded.
  | { readonly type: 'sectionOnly'; readonly section: InspectorSection }
  // The add track panel added with this choice (m5c-ui-add-track).
  | { readonly type: 'rememberAddTrack'; readonly choice: RememberedAddTrack }
  // "Don't remind again" on the monitoring notice (m5c-ui-record-path).
  | { readonly type: 'monitorNotice'; readonly value: MonitorNotice };

// The track list boundary and the lane heights (m5-ui-arrange): no zone, no viewport.
export type TrackListAction =
  // A drag of the boundary to `size` px (clamped; it never collapses).
  | { readonly type: 'trackListResize'; readonly size: number }
  // An arrow key on the boundary: +1 widens the list by ARROW_STEP (ARROW_STEP_LARGE with Shift).
  | { readonly type: 'trackListStep'; readonly direction: 1 | -1; readonly large?: boolean }
  // Home and End: the minimum or the maximum.
  | { readonly type: 'trackListEdge'; readonly edge: 'min' | 'max' }
  // Enter or double-click: the default.
  | { readonly type: 'trackListReset' }
  // A header's lower border dragged: that lane's height in this session.
  | { readonly type: 'trackHeight'; readonly sessionId: string; readonly trackId: string; readonly height: number }
  // Ctrl-drag, Shift+H / Shift+G, Ctrl+Shift+wheel: every listed lane's height.
  | { readonly type: 'allTrackHeights'; readonly sessionId: string; readonly trackIds: readonly string[]; readonly height: number }
  // The arrow of a track header (m6a-ui-automation): its lanes flipped, or set with `open`.
  | { readonly type: 'automationLanes'; readonly sessionId: string; readonly trackId: string; readonly open?: boolean }
  | { readonly type: 'takeLanes'; readonly sessionId: string; readonly trackId: string; readonly open?: boolean }
  // A lane header's close button, its parameter menu, the add row (m5c-ui-clips-automation): the track's shown rows.
  | { readonly type: 'automationRows'; readonly sessionId: string; readonly trackId: string; readonly keys: readonly string[] }
  // J: snap on or off (m5-ui-edit-basics).
  | { readonly type: 'snapToggle' }
  // The grid type select: Bar, Beat or Adapt to Zoom.
  | { readonly type: 'setGrid'; readonly grid: GridType }
  // The snap type menu (m5b-ui-edit-more): Grid, Grid Relative, Events or Magnetic Cursor.
  | { readonly type: 'setSnapType'; readonly snapType: SnapType }
  // The grid menu's Triplets switch (m5c-ui-toolbar-ruler).
  | { readonly type: 'snapTriplet' };

export interface ZoneView {
  readonly visible: boolean;
  readonly size: number;
  // The right zone under 1280 px: an overlay over the project zone.
  readonly drawer: boolean;
}

export interface EffectiveLayout {
  readonly zones: Readonly<Record<Zone, ZoneView>>;
  // The track list's width in px.
  readonly trackList: number;
}

export const LAYOUT_KEY = 'siann.layout.v1';
export const DEFAULT_SIZES: Readonly<Record<Zone, number>> = Object.freeze({ channel: 148, left: 216, lower: 280, right: 348 });
export const ARROW_STEP = 8;
export const ARROW_STEP_LARGE = 32;
export const TOP_BAR = 48;
export const STATUS_BAR = 24;
// The project zone above its event display: the toolbar and the info line.
export const PROJECT_CHROME = 56;
export const DIVIDER = 1;
export const EVENT_MIN_WIDTH = 360;
export const EVENT_MIN_HEIGHT = 320;
export const DRAWER_BELOW_WIDTH = 1280;
export const LEFT_COLLAPSED_BELOW_WIDTH = 1100;
export const LOWER_COLLAPSED_BELOW_HEIGHT = 760;
export const TRACK_LIST_DEFAULT = 216;
export const TRACK_LIST_MIN = 140;
export const TRACK_LIST_MAX = 420;
export const TRACK_HEIGHT_MIN = 24;
export const TRACK_HEIGHT_MAX = 240;

const STATIC_LIMITS: Readonly<Record<Zone, { readonly min: number; readonly max: number }>> = {
  channel: { min: 148, max: 240 },
  left: { min: 180, max: 420 },
  lower: { min: 160, max: Number.POSITIVE_INFINITY },
  right: { min: 300, max: 560 },
};

export const DEFAULT_LAYOUT: Layout = Object.freeze({
  sizes: DEFAULT_SIZES,
  // The Channel zone is off by default (m5b-ui-editor-channel).
  collapsed: Object.freeze({ channel: true, left: false, lower: false, right: false }),
  tabs: Object.freeze({ channel: 'channel', left: 'track', lower: 'mixconsole', right: 'plans' } as const),
  stripWidth: 'normal',
  trackList: TRACK_LIST_DEFAULT,
  trackHeights: Object.freeze({}),
  automationLanes: Object.freeze({}),
  takeLanes: Object.freeze({}),
  automationRows: Object.freeze({}),
  autoScroll: true,
  timeFormat: 'bars',
  snap: DEFAULT_SNAP,
  racks: DEFAULT_RACKS,
  inspector: DEFAULT_SECTIONS,
  addTrack: DEFAULT_ADD_TRACK,
  monitorNotice: 'ask',
});

function isZone(zone: unknown): zone is Zone {
  return zone === 'channel' || zone === 'left' || zone === 'lower' || zone === 'right';
}

// The lower zone's top: what leaves the event display EVENT_MIN_HEIGHT high.
function lowerMax(viewport: Viewport): number {
  const room = viewport.height - TOP_BAR - STATUS_BAR - PROJECT_CHROME - EVENT_MIN_HEIGHT - DIVIDER;
  return Math.max(STATIC_LIMITS.lower.min, Math.floor(room));
}

export function limits(zone: Zone, viewport: Viewport): { min: number; max: number } {
  const { min, max } = STATIC_LIMITS[zone];
  return { min, max: zone === 'lower' ? lowerMax(viewport) : max };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function initialShellState(layout: Layout): ShellState {
  return { layout, opened: [] };
}

// The small-window rule that hides `zone` at this size, if any.
function smallRule(zone: Zone, viewport: Viewport): boolean {
  switch (zone) {
    // The Channel zone starts collapsed with the left zone (UI redesign 2.4).
    case 'channel':
    case 'left':
      return viewport.width < LEFT_COLLAPSED_BELOW_WIDTH;
    case 'lower':
      return viewport.height < LOWER_COLLAPSED_BELOW_HEIGHT;
    case 'right':
      return viewport.width < DRAWER_BELOW_WIDTH;
  }
}

function withLayout(state: ShellState, patch: Partial<Layout>): ShellState {
  return { ...state, layout: { ...state.layout, ...patch } };
}

function setSize(state: ShellState, zone: Zone, size: number): ShellState {
  if (state.layout.sizes[zone] === size) return state;
  return withLayout(state, { sizes: { ...state.layout.sizes, [zone]: size } });
}

function setCollapsed(state: ShellState, zone: Zone, collapsed: boolean): ShellState {
  if (state.layout.collapsed[zone] === collapsed) return state;
  return withLayout(state, { collapsed: { ...state.layout.collapsed, [zone]: collapsed } });
}

function setOpened(state: ShellState, zone: Zone, opened: boolean): ShellState {
  if (state.opened.includes(zone) === opened) return state;
  return { ...state, opened: opened ? [...state.opened, zone] : state.opened.filter((z) => z !== zone) };
}

function show(state: ShellState, zone: Zone, viewport: Viewport): ShellState {
  const next = setCollapsed(state, zone, false);
  return smallRule(zone, viewport) ? setOpened(next, zone, true) : next;
}

function hide(state: ShellState, zone: Zone, viewport: Viewport): ShellState {
  // Hidden by the window's size and shown by the user: closing it forgets
  // that, and leaves the stored choice alone.
  if (smallRule(zone, viewport) && state.opened.includes(zone)) return setOpened(state, zone, false);
  return setCollapsed(state, zone, true);
}

function setTab(state: ShellState, zone: Zone, tab: string): ShellState {
  if (!(TABS[zone] as readonly string[]).includes(tab) || state.layout.tabs[zone] === tab) return state;
  return withLayout(state, { tabs: { ...state.layout.tabs, [zone]: tab } as ZoneTabs });
}

function setTrackList(state: ShellState, size: number): ShellState {
  if (!Number.isFinite(size)) return state;
  const next = Math.round(clamp(size, TRACK_LIST_MIN, TRACK_LIST_MAX));
  return next === state.layout.trackList ? state : withLayout(state, { trackList: next });
}

function trackHeight(height: number): number {
  return Math.round(clamp(height, TRACK_HEIGHT_MIN, TRACK_HEIGHT_MAX));
}

function setTrackHeights(state: ShellState, sessionId: string, trackIds: readonly string[], height: number): ShellState {
  if (sessionId === '' || !Number.isFinite(height) || trackIds.length === 0) return state;
  const value = trackHeight(height);
  const current = state.layout.trackHeights[sessionId] ?? {};
  if (trackIds.every((id) => current[id] === value)) return state;
  const next: Record<string, number> = { ...current };
  for (const id of trackIds) next[id] = value;
  return withLayout(state, { trackHeights: { ...state.layout.trackHeights, [sessionId]: next } });
}

// Opens, closes or toggles (open absent) a track's automation lanes or take lanes.
function setOpenLanes(state: ShellState, field: 'automationLanes' | 'takeLanes', sessionId: string, trackId: string, open: boolean | undefined): ShellState {
  if (sessionId === '') return state;
  const current = state.layout[field][sessionId] ?? [];
  const shown = current.includes(trackId);
  if ((open ?? !shown) === shown) return state;
  const next = shown ? current.filter((id) => id !== trackId) : [...current, trackId];
  return withLayout(state, { [field]: { ...state.layout[field], [sessionId]: next } });
}

function setAutomationRows(state: ShellState, sessionId: string, trackId: string, keys: readonly string[]): ShellState {
  if (sessionId === '') return state;
  const session = state.layout.automationRows[sessionId] ?? {};
  const current = session[trackId];
  const next = [...new Set(keys)];
  if (current && current.length === next.length && current.every((k, i) => k === next[i])) return state;
  return withLayout(state, { automationRows: { ...state.layout.automationRows, [sessionId]: { ...session, [trackId]: next } } });
}

function reduceTrackList(state: ShellState, action: TrackListAction): ShellState {
  switch (action.type) {
    case 'trackListResize':
      return setTrackList(state, action.size);
    case 'trackListStep':
      return setTrackList(state, state.layout.trackList + action.direction * (action.large ? ARROW_STEP_LARGE : ARROW_STEP));
    case 'trackListEdge':
      return setTrackList(state, action.edge === 'min' ? TRACK_LIST_MIN : TRACK_LIST_MAX);
    case 'trackListReset':
      return setTrackList(state, TRACK_LIST_DEFAULT);
    case 'trackHeight':
      return setTrackHeights(state, action.sessionId, [action.trackId], action.height);
    case 'allTrackHeights':
      return setTrackHeights(state, action.sessionId, action.trackIds, action.height);
    case 'automationLanes':
    case 'takeLanes':
      return setOpenLanes(state, action.type, action.sessionId, action.trackId, action.open);
    case 'automationRows':
      return setAutomationRows(state, action.sessionId, action.trackId, action.keys);
    case 'snapToggle':
      return withLayout(state, { snap: { ...state.layout.snap, on: !state.layout.snap.on } });
    case 'setGrid':
      if (!isGridType(action.grid) || action.grid === state.layout.snap.grid) return state;
      return withLayout(state, { snap: { ...state.layout.snap, grid: action.grid } });
    case 'setSnapType':
      if (!isSnapType(action.snapType) || action.snapType === (state.layout.snap.type ?? 'grid')) return state;
      return withLayout(state, { snap: { ...state.layout.snap, type: action.snapType } });
    case 'snapTriplet':
      return withLayout(state, { snap: { ...state.layout.snap, triplet: state.layout.snap.triplet !== true } });
  }
}

function isViewAction(action: ShellAction): action is ViewAction {
  return action.type === 'autoScroll' || action.type === 'exchangeFormats' || action.type === 'rack' || action.type === 'section' || action.type === 'sectionOnly' || action.type === 'rememberAddTrack' || action.type === 'monitorNotice';
}

function reduceView(state: ShellState, action: ViewAction): ShellState {
  switch (action.type) {
    case 'autoScroll': {
      const enabled = action.enabled ?? !state.layout.autoScroll;
      return enabled === state.layout.autoScroll ? state : withLayout(state, { autoScroll: enabled });
    }
    case 'exchangeFormats':
      return withLayout(state, { timeFormat: state.layout.timeFormat === 'bars' ? 'seconds' : 'bars' });
    case 'rack': {
      if (!RACKS.includes(action.rack)) return state;
      const shown = state.layout.racks.shown;
      const lit = shown.includes(action.rack);
      const visible = action.visible ?? !lit;
      if (visible === lit) return state;
      const next = visible ? [...shown, action.rack].slice(-MAX_RACKS) : shown.filter((r) => r !== action.rack);
      return withLayout(state, { racks: { shown: next } });
    }
    case 'section': {
      if (!INSPECTOR_SECTIONS.includes(action.section)) return state;
      const stored = state.layout.inspector[action.section];
      const open = action.open ?? !(stored ?? false);
      return open === stored ? state : withLayout(state, { inspector: { ...state.layout.inspector, [action.section]: open } });
    }
    case 'sectionOnly': {
      if (!INSPECTOR_SECTIONS.includes(action.section)) return state;
      const next: Record<string, boolean> = {};
      for (const section of INSPECTOR_SECTIONS) next[section] = section === action.section;
      const same = INSPECTOR_SECTIONS.every((section) => state.layout.inspector[section] === next[section]);
      return same ? state : withLayout(state, { inspector: next as InspectorSections });
    }
    case 'rememberAddTrack': {
      const { kind, channels, output, noInput } = action.choice;
      const last = state.layout.addTrack;
      if (last.kind === kind && last.channels === channels && last.output === output && last.noInput === noInput) return state;
      return withLayout(state, { addTrack: { kind, channels, output, noInput } });
    }
    case 'monitorNotice':
      return state.layout.monitorNotice === action.value ? state : withLayout(state, { monitorNotice: action.value });
  }
}

function isTrackListAction(action: ShellAction): action is TrackListAction {
  return !('zone' in action) && !isViewAction(action);
}

export function reduce(state: ShellState, action: ShellAction): ShellState {
  // Before the zone guard, which would swallow these.
  if (isViewAction(action)) return reduceView(state, action);
  if (isTrackListAction(action)) return reduceTrackList(state, action);
  if (!isZone(action.zone)) return state;
  const zone = action.zone;
  switch (action.type) {
    case 'resize': {
      const { min, max } = limits(zone, action.viewport);
      if (!Number.isFinite(action.size)) return state;
      if (action.size < min) return hide(state, zone, action.viewport);
      return show(setSize(state, zone, Math.round(clamp(action.size, min, max))), zone, action.viewport);
    }
    case 'step': {
      if (state.layout.collapsed[zone]) return state;
      const { min, max } = limits(zone, action.viewport);
      const step = action.large ? ARROW_STEP_LARGE : ARROW_STEP;
      const size = clamp(state.layout.sizes[zone] + action.direction * step, min, max);
      return setSize(state, zone, size);
    }
    case 'edge': {
      const { min, max } = limits(zone, action.viewport);
      return show(setSize(state, zone, action.edge === 'min' ? min : max), zone, action.viewport);
    }
    case 'reset':
      return show(setSize(state, zone, DEFAULT_SIZES[zone]), zone, action.viewport);
    case 'toggle':
      return effectiveLayout(state, action.viewport).zones[zone].visible
        ? hide(state, zone, action.viewport)
        : show(state, zone, action.viewport);
    case 'show':
      return show(state, zone, action.viewport);
    case 'hide':
      return hide(state, zone, action.viewport);
    case 'tab':
      return setTab(state, zone, action.tab);
    case 'showTab': {
      const visible = effectiveLayout(state, action.viewport).zones[zone].visible;
      if (visible && state.layout.tabs[zone] === action.tab) return hide(state, zone, action.viewport);
      return setTab(show(state, zone, action.viewport), zone, action.tab);
    }
    case 'openTab':
      return setTab(show(state, zone, action.viewport), zone, action.tab);
  }
}

// The narrowest the project zone may be: the track list, its divider and the event display's 360 px.
export function projectMinWidth(trackList: number): number {
  return trackList + DIVIDER + EVENT_MIN_WIDTH;
}

export function effectiveLayout(state: ShellState, viewport: Viewport): EffectiveLayout {
  const { layout } = state;
  const view = {} as Record<Zone, { visible: boolean; size: number; drawer: boolean }>;
  for (const zone of ZONES) {
    const hiddenBySize = smallRule(zone, viewport) && !state.opened.includes(zone);
    view[zone] = {
      visible: !layout.collapsed[zone] && !hiddenBySize,
      size: layout.sizes[zone],
      drawer: zone === 'right' && viewport.width < DRAWER_BELOW_WIDTH,
    };
  }
  // The lower zone gives way to keep the event display EVENT_MIN_HEIGHT high.
  const giveWay = (zone: Zone, room: () => number, floor: number) => {
    const z = view[zone];
    if (!z.visible || z.drawer) return;
    const deficit = floor - room();
    if (deficit <= 0) return;
    const { min } = STATIC_LIMITS[zone];
    z.size = Math.max(min, z.size - deficit);
    if (room() < floor) z.visible = false;
  };
  const height = () =>
    viewport.height - TOP_BAR - STATUS_BAR - PROJECT_CHROME - (view.lower.visible ? view.lower.size + DIVIDER : 0);
  giveWay('lower', height, EVENT_MIN_HEIGHT);
  // Then the right zone, the left zone and the Channel zone, to keep it
  // EVENT_MIN_WIDTH wide right of the track list: the project zone keeps the
  // list, its divider and EVENT_MIN_WIDTH.
  const width = () =>
    viewport.width -
    (view.channel.visible ? view.channel.size + DIVIDER : 0) -
    (view.left.visible ? view.left.size + DIVIDER : 0) -
    (view.right.visible && !view.right.drawer ? view.right.size + DIVIDER : 0);
  const floor = projectMinWidth(layout.trackList);
  giveWay('right', width, floor);
  giveWay('left', width, floor);
  giveWay('channel', width, floor);
  return { zones: view, trackList: layout.trackList };
}

export function serializeLayout(layout: Layout): string {
  return JSON.stringify({
    sizes: layout.sizes,
    collapsed: layout.collapsed,
    tabs: layout.tabs,
    stripWidth: layout.stripWidth,
    trackList: layout.trackList,
    trackHeights: layout.trackHeights,
    automationLanes: layout.automationLanes,
    takeLanes: layout.takeLanes,
    automationRows: layout.automationRows,
    autoScroll: layout.autoScroll,
    timeFormat: layout.timeFormat,
    snap: layout.snap,
    racks: layout.racks,
    inspector: layout.inspector,
    addTrack: layout.addTrack,
    monitorNotice: layout.monitorNotice,
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// The rack switches: racks.shown, a list of at most two different racks in
// the order lit (m5c-ui-mixconsole); m5b-ui-sends-buses' one rack or null
// (a list of it, or empty); m5b-ui-inserts-master's racks.inserts (true reads
// as Inserts lit, false as none); anything else the default.
function parseRacks(value: unknown): RackSwitches {
  const racks = record(value);
  if (!racks) return DEFAULT_RACKS;
  const shown = racks.shown;
  if (Array.isArray(shown)) {
    const valid = shown.length <= MAX_RACKS && shown.every((r) => RACKS.includes(r as Rack)) && new Set(shown).size === shown.length;
    return valid ? { shown: shown as Rack[] } : DEFAULT_RACKS;
  }
  if (shown === null) return { shown: [] };
  if (RACKS.includes(shown as Rack)) return { shown: [shown as Rack] };
  if (typeof racks.inserts === 'boolean') return { shown: racks.inserts ? ['inserts'] : [] };
  return DEFAULT_RACKS;
}

// The Inspector's sections: a stored boolean is kept, anything else is left
// out (the section follows its automatic rule).
function parseSections(value: unknown): InspectorSections {
  const sections = record(value);
  if (!sections) return DEFAULT_SECTIONS;
  const kept: Record<string, boolean> = {};
  for (const name of INSPECTOR_SECTIONS) if (typeof sections[name] === 'boolean') kept[name] = sections[name] as boolean;
  return kept;
}

// The add panel's last choice, then the snap state: each field falls back to its default on its own.
function parseAddTrack(value: unknown): RememberedAddTrack {
  const choice = record(value);
  if (!choice) return DEFAULT_ADD_TRACK;
  return {
    kind: choice.kind === 'bus' ? 'bus' : 'audio',
    channels: choice.channels === 2 ? 2 : 1,
    output: typeof choice.output === 'string' ? choice.output : null,
    noInput: choice.noInput === true,
  };
}

function parseSnap(value: unknown): SnapSettings {
  const snap = record(value);
  if (!snap) return DEFAULT_SNAP;
  return {
    on: typeof snap.on === 'boolean' ? snap.on : DEFAULT_SNAP.on,
    grid: isGridType(snap.grid) ? snap.grid : DEFAULT_SNAP.grid,
    // An unknown snap type (a later version's Shuffle) reads as Grid.
    type: isSnapType(snap.type) ? snap.type : 'grid',
    // Triplets are off unless stored as true (m5c-ui-toolbar-ruler).
    triplet: snap.triplet === true,
  };
}

// Field by field: whatever is missing, of the wrong type or unknown falls
// back to the default, and the rest is kept.
export function parseLayout(text: string | null): Layout {
  if (text === null) return DEFAULT_LAYOUT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return DEFAULT_LAYOUT;
  }
  const object = record(parsed);
  if (!object) return DEFAULT_LAYOUT;
  const sizes = record(object.sizes) ?? {};
  const collapsed = record(object.collapsed) ?? {};
  const tabs = record(object.tabs) ?? {};
  const size = (zone: Zone): number => {
    const value = sizes[zone];
    return typeof value === 'number' && Number.isFinite(value) && value >= STATIC_LIMITS[zone].min
      ? Math.min(value, STATIC_LIMITS[zone].max)
      : DEFAULT_SIZES[zone];
  };
  // A layout stored before the Channel zone existed loads it off.
  const flag = (zone: Zone): boolean => (typeof collapsed[zone] === 'boolean' ? (collapsed[zone] as boolean) : DEFAULT_LAYOUT.collapsed[zone]);
  const tab = <Z extends Zone>(zone: Z): ZoneTabs[Z] =>
    (TABS[zone] as readonly unknown[]).includes(tabs[zone]) ? (tabs[zone] as ZoneTabs[Z]) : DEFAULT_LAYOUT.tabs[zone];
  const trackHeights: Record<string, Record<string, number>> = {};
  for (const [sessionId, heights] of Object.entries(record(object.trackHeights) ?? {})) {
    const kept: Record<string, number> = {};
    for (const [trackId, height] of Object.entries(record(heights) ?? {})) {
      if (typeof height === 'number' && Number.isFinite(height) && height > 0) kept[trackId] = trackHeight(height);
    }
    trackHeights[sessionId] = kept;
  }
  const openLanes = (value: unknown): Record<string, readonly string[]> => {
    const lanes: Record<string, readonly string[]> = {};
    for (const [sessionId, open] of Object.entries(record(value) ?? {})) {
      if (Array.isArray(open)) lanes[sessionId] = [...new Set(open.filter((id): id is string => typeof id === 'string'))];
    }
    return lanes;
  };
  const automationLanes = openLanes(object.automationLanes);
  const takeLanes = openLanes(object.takeLanes);
  const automationRows: Record<string, Record<string, readonly string[]>> = {};
  for (const [sessionId, tracks] of Object.entries(record(object.automationRows) ?? {})) {
    const byTrack = record(tracks);
    if (!byTrack) continue;
    const kept: Record<string, readonly string[]> = {};
    for (const [trackId, keys] of Object.entries(byTrack)) {
      if (Array.isArray(keys)) kept[trackId] = [...new Set(keys.filter((key): key is string => typeof key === 'string'))];
    }
    automationRows[sessionId] = kept;
  }
  return {
    sizes: { channel: size('channel'), left: size('left'), lower: size('lower'), right: size('right') },
    collapsed: { channel: flag('channel'), left: flag('left'), lower: flag('lower'), right: flag('right') },
    tabs: { channel: tab('channel'), left: tab('left'), lower: tab('lower'), right: tab('right') },
    stripWidth: object.stripWidth === 'narrow' ? 'narrow' : 'normal',
    trackList:
      typeof object.trackList === 'number' && Number.isFinite(object.trackList) && object.trackList >= TRACK_LIST_MIN
        ? Math.round(Math.min(object.trackList, TRACK_LIST_MAX))
        : TRACK_LIST_DEFAULT,
    trackHeights,
    automationLanes,
    takeLanes,
    automationRows,
    autoScroll: typeof object.autoScroll === 'boolean' ? object.autoScroll : DEFAULT_LAYOUT.autoScroll,
    timeFormat: object.timeFormat === 'seconds' || object.timeFormat === 'bars' ? object.timeFormat : DEFAULT_LAYOUT.timeFormat,
    snap: parseSnap(object.snap),
    racks: parseRacks(object.racks),
    inspector: parseSections(object.inspector),
    addTrack: parseAddTrack(object.addTrack),
    monitorNotice: object.monitorNotice === 'never' ? 'never' : 'ask',
  };
}

const NO_TRACKS: readonly string[] = Object.freeze([]);

// What a session sees: the same zones for every session, and its own track heights and open lanes.
export function viewFor(
  layout: Layout,
  sessionId: string | null,
): Omit<Layout, 'trackHeights' | 'automationLanes' | 'takeLanes' | 'automationRows'> & {
  readonly trackHeights: Readonly<Record<string, number>>;
  readonly automationLanes: readonly string[];
  readonly takeLanes: readonly string[];
  readonly automationRows: Readonly<Record<string, readonly string[]>>;
} {
  return {
    sizes: layout.sizes,
    collapsed: layout.collapsed,
    tabs: layout.tabs,
    stripWidth: layout.stripWidth,
    trackList: layout.trackList,
    autoScroll: layout.autoScroll,
    timeFormat: layout.timeFormat,
    snap: layout.snap,
    racks: layout.racks,
    inspector: layout.inspector,
    addTrack: layout.addTrack,
    monitorNotice: layout.monitorNotice,
    trackHeights: (sessionId !== null ? layout.trackHeights[sessionId] : undefined) ?? {},
    automationLanes: (sessionId !== null ? layout.automationLanes[sessionId] : undefined) ?? NO_TRACKS,
    takeLanes: (sessionId !== null ? layout.takeLanes[sessionId] : undefined) ?? NO_TRACKS,
    automationRows: (sessionId !== null ? layout.automationRows[sessionId] : undefined) ?? NO_ROWS,
  };
}

const NO_ROWS: Readonly<Record<string, readonly string[]>> = Object.freeze({});

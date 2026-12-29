// The window's zones (UI redesign spec 2.1-2.4; Cubase's project window): a
// top bar, the left zone, the project zone with the lower zone under it, the
// right zone, and the status bar, on the mockup's .app grid (ui/layout.css;
// m5-ui-alignment-chrome): the regions are the grid's children, and the zone
// sizes reach it as custom properties from the layout store (--left-zone-w,
// --right-zone-w, --lower-zone-h; 0 for a hidden zone or the drawer). The
// reducer of layout.ts owns the layout. A boundary is an absolutely placed
// line over its zone's edge (it adds no grid item): a pointer drag reports
// the zone's size to the reducer as it moves (past the minimum by
// COLLAPSE_THRESHOLD: collapsed), and its keys (arrows 8 px, Shift+arrows
// 32 px, Home and End the minimum and maximum, Enter the default) and
// double-click go to the reducer too, so the layout lives under one key
// (siann.layout.v1) and nowhere else. A boundary is a role="separator" whose
// aria values are its zone's size, minimum and maximum in px.
//
// Keyboard focus is per zone (zone-focus.ts): a click focuses its zone; Tab
// and Shift+Tab cycle the visible zones from a zone or the page and walk the
// controls of a zone, its boundary among them, from inside it; F6 and
// Shift+F6 cycle the zones from anywhere; Enter enters a zone, Escape returns
// to it. The focus keys run in a capture listener on the window, before any
// element's own handler; every other key goes through the dispatcher in one
// bubbling listener on the window, to the focused zone's commands first, then
// to the window's. Under 1280 px the right zone is an overlay drawer.
//
// The Channel zone and the Editor tab (m5b-ui-editor-channel; UI redesign
// 2.1, 2.3): the Channel zone is a fifth frame, an aside at the window's left
// edge in the left zone's grid column (--left-zone-w is the two zones' widths
// together, --channel-zone-w its own, so ui/layout.css's three columns stay),
// with its divider, its focus frame, first in the Tab and F6 order, and no
// data-region (the mockup's six regions stay six). Ctrl+Alt+C and the first
// zone button show and hide it. The lower zone's tab row has the Editor tab
// after MixConsole; on it the zone shows the sample editor (`lowerEditor`)
// and the MixConsole stays mounted, hidden. editor.open (a double-click on a
// clip's body, or Return on the project zone with a clip selected) shows the
// lower zone on the Editor tab; Ctrl+Alt+Right and Left step the focused
// zone's tabs (nothing in a zone with one tab).
//
// While the engine is disconnected (m5-ui-connection; UI redesign spec 7
// P1-6; since m5c-ui-feedback-window the banner of 11.1, ConnectionBanner.tsx,
// with its countdown, Retry and Details): a full-width banner under the top
// bar says so, the four zones are
// inert and dimmed (no pointer, focus or key reaches their controls), and
// the key dispatcher runs only the window's layout and focus commands, since
// its window-level listener is not stopped by inert. The top bar's zone
// buttons and the status bar send nothing and stay live. The messages sit
// outside the zones, at the lower edge of the project area in the centre
// column (11.1), above the start view; Recent messages opens over the
// status bar's Messages button.
//
// The audition (m5b-ui-audition; spec 4.3, 3.6): while a branch is heard
// (audition.changed) .app carries data-hearing="proposal", on which shell.css
// draws the 2 px violet frame, and Shift+A (audition.flip) hears the other
// side: main from a branch, the open proposal from main (plans/hearing.ts);
// it declines, sending nothing, while the side is unknown, no proposal is
// open or the engine does not list audition.hear. Since m5c-ui-plans (11.1)
// it is the card's A/B: from main it previews the card's ticked steps
// (audition.preview), from a preview it goes back to main; a preview has the
// frame too.
//
// The transport (m5-ui-transport; spec 3.1, 3.6): the window's transport
// keys, undo and redo are registered here over the TransportController
// (model/transport.ts), and run only while the engine lists them and, for
// the transport, while a device runs; the period key exchanges the position
// display's formats and F (project zone) toggles auto-scroll, both view
// settings of the layout store. Shift+P belongs to the transport bar, which
// owns the position field. The locator, cycle and metronome keys
// (m5-ui-loop-click: Num / and /, C, P, Alt+P, Num 1 / 2, Shift+1 / 2,
// Ctrl+Num 1 / 2) are registered here over the LoopClickController, which
// declines what would send nothing (no device, no locators, no capability).
//
// Projects (m5b-ui-project): the start view, when given, covers the zones,
// which are inert under it as when offline, and only the window's project,
// Studio Setup and focus keys run (dispatcher.ts, runsOnStartView). Studio
// Setup, when given, is a dialog beside the toasts. The top bar shows the
// saved mark after the session's name.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

import { useT } from '../i18n/t';
import type { CommandId, CommandRegistry, ZoneScope } from '../keys/commands';
import { composingKey, isTextField, resolveKey } from '../keys/dispatcher';
import { clearEscape, markEscape } from '../keys/escape-intent';
import { chordsOf, formatChord } from '../keys/chord-label';
import { CUBASE_PRESET } from '../keys/preset-cubase';
import { capabilitySelector } from '../model/capabilities';
import { FOCUS_COMMANDS, focusMove, ringStep, type FocusPlace } from '../keys/zone-focus';
import type { Phase } from '../model/connection-phase';
import type { EngineStatusSource } from '../model/engine-status';
import type { PlanStore } from '../model/plan-store';
import type { ReviewStore } from '../model/review-store';
import type { SessionClient } from '../model/session-client';
import { bindLoopClickCommands, type LoopClickController } from '../model/loop-click';
import { bindTransportCommands, type TransportController } from '../model/transport';
import { runAction } from '../plans/actions';
import { flipAction } from '../plans/hearing';
import { cardPlan } from '../plans/selection';
import type { UndoHistory } from '../model/undo-history';
import {
  effectiveLayout,
  limits,
  nextTab,
  rightTab,
  type EffectiveLayout,
  type ShellAction,
  type Viewport,
  type Zone,
} from './layout';
import { useShellState, type LayoutStore } from './layout-store';
import { Hold } from './Hold';
import { useCapabilities } from './Capable';
import { availableRacks } from '../mixer/routing';
import { RackSwitches } from './RackSwitches';
import { Icon } from './icons';
import { RecordLine } from './Recording';
import { StatusBar, type PanelFlag, type PendingInputSource, type SavedSource } from './StatusBar';
import { ConnectionBanner } from './ConnectionBanner';
import { MessageList } from './MessageList';
import { EngineStateStore } from '../model/engine-state';
import { LossWatch, NOTHING_IN_FLIGHT } from '../model/loss-report';
import type { DeviceListSource } from '../model/device-list';
import type { ToastStore } from './toast-store';
import { Toasts } from './Toasts';
import type { ProjectMenuEntry } from './ProjectMenu';
import { TopBar } from './TopBar';
import { transportEnabled, type TransportPlayhead } from './Transport';

// The order Tab walks the zones in.
const FOCUS_ORDER: readonly ZoneScope[] = ['channel', 'left', 'project', 'lower', 'right'];
// The frame's classes per zone: the mockup's element class (aside.leftzone,
// section.arrange, section.lower, aside.plans), .zone and .zone-<zone>. The
// dividers' likewise. Literal tables, so every class the renderer emits is
// spelled out (m5-ui-port-cleanup).
const ZONE_CLASSES: Readonly<Record<ZoneScope, string>> = {
  // The Channel zone has no element of the mockup's: .zone and .zone-channel only.
  channel: 'zone zone-channel',
  left: 'leftzone zone zone-left',
  project: 'arrange zone zone-project',
  lower: 'lower zone zone-lower',
  right: 'plans zone zone-right',
};
const DIVIDER_CLASSES: Readonly<Record<Zone, string>> = {
  channel: 'divider divider-channel',
  left: 'divider divider-left',
  lower: 'divider divider-lower',
  right: 'divider divider-right',
};
// A drag this far below a zone's minimum collapses it.
const COLLAPSE_THRESHOLD = 4;
// The focus keys run before any element's handler; the rest after.
const FOCUS_PRESET = CUBASE_PRESET.filter((b) => FOCUS_COMMANDS.has(b.commandId));
const COMMAND_PRESET = CUBASE_PRESET.filter((b) => !FOCUS_COMMANDS.has(b.commandId));
// The MixConsole tab's key, as the mockup writes it (the preset's first chord
// for it), written for the platform (m5b-ui-keymap: keys/chord-label.ts).
const MIXCONSOLE_CHORD = chordsOf('zone.lower.mixconsole')[0];
const TRANSPORT_METHODS = ['transport.play', 'transport.stop', 'transport.locate'];
const TABBABLE ='a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

function isZoneScope(value: string | undefined): value is ZoneScope {
  return value === 'channel' || value === 'left' || value === 'project' || value === 'lower' || value === 'right';
}

// Where the focus is: a zone itself, a control inside one (its boundary
// included), the page, a modal dialog, or elsewhere (top bar, status bar).
// A panel or menu that keeps its own keys (timeline/popup.ts) counts as a dialog.
function placeOf(target: EventTarget | null): FocusPlace {
  // A control can be an svg (the MixConsole's pan knob).
  if (!(target instanceof HTMLElement || target instanceof SVGElement) || target === document.body || target === document.documentElement) return { kind: 'page' };
  if (target.closest('dialog[open], [data-popup]')) return { kind: 'dialog' };
  const divider = target.dataset.dividerZone;
  if (isZoneScope(divider)) return { kind: 'control', zone: divider };
  const section = target.closest<HTMLElement>('[data-zone]');
  const zone = section?.dataset.zone;
  if (!section || !isZoneScope(zone)) return { kind: 'outside' };
  return section === target ? { kind: 'zone', zone } : { kind: 'control', zone };
}

function tabbable(el: HTMLElement): boolean {
  if (el.tabIndex < 0 || el.closest('[hidden], [inert]')) return false;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return false;
  return el.getClientRects().length > 0;
}

// The Tab order inside a zone: its controls and its boundary, in document order.
function zoneRing(section: HTMLElement | null | undefined, zone: ZoneScope): HTMLElement[] {
  if (!section) return [];
  const items = Array.from(section.querySelectorAll<HTMLElement>(TABBABLE)).filter((el) => tabbable(el));
  const divider = document.querySelector<HTMLElement>(`[data-divider-zone="${zone}"]`);
  if (divider && tabbable(divider)) items.push(divider);
  return items.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

// Where there is no window (a static render): the mockup's window.
const SERVER_VIEWPORT: Viewport = { width: 1440, height: 900 };
let viewportCache: Viewport = { width: 0, height: 0 };
function readViewport(): Viewport {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width !== viewportCache.width || height !== viewportCache.height) viewportCache = { width, height };
  return viewportCache;
}
function subscribeViewport(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

export function useViewport(): Viewport {
  return useSyncExternalStore(subscribeViewport, readViewport, () => SERVER_VIEWPORT);
}

export interface ShellProps {
  readonly client: SessionClient;
  readonly plans: PlanStore;
  // The plan review (m5b-ui-ghosts): Ctrl+Alt+G toggles its ghosts, and a
  // located step or a clicked ghost shows the MixConsole or the Plans tab.
  readonly review?: ReviewStore;
  // engine.status as last polled, for the status bar.
  readonly engineStatus: EngineStatusSource;
  readonly store: LayoutStore;
  readonly commands: CommandRegistry;
  readonly platform: 'mac' | 'other';
  // A row under the top bar, outside the zones (the audition banner): visible
  // whichever zones are open.
  readonly banner?: ReactNode;
  // The connection phase (model/connection-phase.ts): 'offline' shows the
  // banner and makes the zones inert.
  readonly phase: Phase;
  readonly toasts: ToastStore;
  // The realtime playhead and the transport (m5-ui-transport).
  readonly realtime: TransportPlayhead | null;
  readonly transport: TransportController;
  // Locators, cycle and metronome (m5-ui-loop-click).
  readonly loopClick: LoopClickController;
  // What undo and redo can do now (the top bar).
  readonly history: Pick<UndoHistory, 'getSnapshot' | 'subscribe'>;
  readonly left: ReactNode;
  readonly project: ReactNode;
  readonly lower: ReactNode;
  readonly right: ReactNode;
  // The Channel zone's content (m5b-ui-editor-channel).
  readonly channel?: ReactNode;
  // The lower zone's Editor tab, shown in the zone while that tab is chosen (m5b-ui-editor-channel).
  readonly lowerEditor?: ReactNode;
  // The app's selected (primary) clip, for editor.open (Return on the project zone).
  readonly selectedClip?: () => string | null;
  // The right zone's Media tab (m5b-ui-media), shown in place of `right` while its tab is chosen.
  readonly rightMedia?: ReactNode;
  // The Meter tab's panel (m5b-ui-meter), shown in the right zone on that tab.
  readonly rightMeter?: ReactNode;
  // The start view (m5b-ui-project), over the zones; null when it is not up.
  readonly startView?: ReactNode;
  // The Studio Setup dialog (m5b-ui-project).
  readonly studioSetup?: ReactNode;
  // The saved mark, for the top bar's session name and the status bar's saved words.
  readonly saved?: SavedSource & { stamp?(): string };
  // The disconnect banner's sources and About (m5c-ui-feedback-window).
  readonly feedback?: ShellFeedback;
  // The project menu under the session's name (m5c-ui-start-projects): its entries and what a pick does.
  readonly projectMenu?: () => readonly ProjectMenuEntry[];
  readonly onProjectMenuPick?: (entry: ProjectMenuEntry) => void;
  // Opens Studio Setup (a transport button without a device, the status bar's device segment).
  readonly onStudioSetup?: () => void;
  // The device list and the macOS input that waits, for the status bar's device segment (m5c-ui-status-first-run).
  readonly devices?: DeviceListSource;
  readonly pendingInput?: PendingInputSource;
}

// The disconnect banner's sources (m5c-ui-feedback-window; UI redesign 11.1):
// the shell's restart state, what was in flight at the loss, Retry, and the
// About flag its Details raises.
export interface ShellFeedback {
  readonly engine: EngineStateStore;
  readonly loss: LossWatch;
  readonly retry: () => void;
  readonly about: PanelFlag;
  // About's Version row and Copy diagnostics (the app's version; the shell's clipboard).
  readonly appVersion?: string | null;
  readonly copyDiagnostics?: (text: string) => Promise<boolean>;
}

const NO_ENGINE = new EngineStateStore(null);
const NO_LOSS = new LossWatch(() => NOTHING_IN_FLIGHT);

function ShellConnectionBanner({ feedback }: { readonly feedback: ShellFeedback | undefined }) {
  const engineStore = feedback?.engine ?? NO_ENGINE;
  const lossWatch = feedback?.loss ?? NO_LOSS;
  const engine = useSyncExternalStore(engineStore.subscribe, engineStore.getSnapshot, engineStore.getSnapshot);
  const loss = useSyncExternalStore(lossWatch.subscribe, lossWatch.atLoss, lossWatch.atLoss);
  return (
    <ConnectionBanner
      engine={engine}
      loss={loss ?? NOTHING_IN_FLIGHT}
      onRetry={() => feedback?.retry()}
      onDetails={() => feedback?.about.set(true)}
    />
  );
}

interface ZoneFrameProps {
  readonly zone: ZoneScope;
  // The mockup's element (aside.leftzone, aside.plans), or a section; its class is ZONE_CLASSES'.
  readonly as?: 'aside' | 'section';
  readonly visible: boolean;
  readonly focused: boolean;
  readonly offline: boolean;
  readonly drawer?: { readonly width: number } | null;
  readonly tabs?: ReactNode;
  // The content is the frame's direct children, as in the mockup's
  // section.arrange, with no zone body (the app's scroll wrapper) between them.
  readonly bare?: boolean;
  // The tab the zone shows (data-tab), where it has several.
  readonly tab?: string;
  readonly onFocus: (zone: ZoneScope) => void;
  readonly frameRef: (el: HTMLElement | null) => void;
  readonly children: ReactNode;
}

function ZoneFrame({ zone, as = 'section', visible, focused, offline, drawer, tabs, bare = false, tab, onFocus, frameRef, children }: ZoneFrameProps) {
  const t = useT();
  const Tag = as;
  return (
    <Tag
      ref={frameRef}
      className={ZONE_CLASSES[zone]}
      data-testid={`zone-${zone}`}
      data-region={zone === 'channel' ? undefined : `${zone}-zone`}
      data-zone={zone}
      data-tab={tab}
      data-visible={String(visible)}
      data-focused={String(focused && visible)}
      data-drawer={drawer ? 'true' : undefined}
      data-offline={offline ? 'true' : undefined}
      inert={offline}
      style={drawer ? ({ '--drawer-width': `${drawer.width}px` } as CSSProperties) : undefined}
      hidden={!visible}
      tabIndex={-1}
      aria-label={t(`zone.${zone}`)}
      onPointerDownCapture={() => onFocus(zone)}
    >
      {tabs}
      {bare ? (
        children
      ) : (
        <div className="zone-body" data-testid={`zone-${zone}-body`}>
          {children}
        </div>
      )}
    </Tag>
  );
}

interface SeparatorValues {
  // The zone's size as shown (0 while hidden), its minimum and maximum, in px.
  readonly now: number;
  readonly min: number;
  readonly max: number;
}

// A boundary: a 1 px line with a 7 px hit area, positioned over the edge of
// its zone's grid cell (shell.css), so it adds no grid item. A pointer drag
// sizes the zone live: past the minimum by COLLAPSE_THRESHOLD it collapses,
// and dragged back out it shows again at its minimum or more. The arrows
// step 8 px (Shift: 32 px), Home and End go to the minimum and the maximum,
// Enter and double-click restore the default. Its aria values are the zone's
// size and range in px.
function ZoneSeparator({
  zone,
  disabled,
  values,
  dispatch,
}: {
  zone: Zone;
  disabled?: boolean;
  values: SeparatorValues;
  dispatch: (action: (viewport: Viewport) => ShellAction) => void;
}) {
  const t = useT();
  const drag = useRef<{ readonly pointer: number; readonly at: number; readonly size: number } | null>(null);
  const [active, setActive] = useState(false);
  const axis = (event: { clientX: number; clientY: number }) => (zone === 'lower' ? event.clientY : event.clientX);
  // The Channel and the left zone grow to the right, the right zone to the left, the lower zone upwards.
  const rightward = zone === 'left' || zone === 'channel';
  const sign = rightward ? 1 : -1;
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const grow = rightward ? 'ArrowRight' : zone === 'right' ? 'ArrowLeft' : 'ArrowUp';
    const shrink = rightward ? 'ArrowLeft' : zone === 'right' ? 'ArrowRight' : 'ArrowDown';
    let make: ((viewport: Viewport) => ShellAction) | null = null;
    if (event.key === grow || event.key === shrink) {
      const direction = event.key === grow ? 1 : -1;
      const large = event.shiftKey;
      make = (viewport) => ({ type: 'step', zone, direction, large, viewport });
    } else if (event.shiftKey) {
      return;
    } else if (event.key === 'Home' || event.key === 'End') {
      const edge = event.key === 'Home' ? 'min' : 'max';
      make = (viewport) => ({ type: 'edge', zone, edge, viewport });
    } else if (event.key === 'Enter') {
      make = (viewport) => ({ type: 'reset', zone, viewport });
    }
    if (!make || disabled) return;
    event.preventDefault();
    event.stopPropagation();
    dispatch(make);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    drag.current = { pointer: event.pointerId, at: axis(event), size: values.now };
    setActive(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from || from.pointer !== event.pointerId) return;
    const wanted = from.size + sign * (axis(event) - from.at);
    const size = wanted < values.min - COLLAPSE_THRESHOLD ? 0 : Math.max(wanted, values.min);
    dispatch((viewport) => ({ type: 'resize', zone, size: Math.round(size), viewport }));
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.pointer !== event.pointerId) return;
    drag.current = null;
    setActive(false);
  };
  return (
    <div
      id={`separator-${zone}`}
      data-testid={`separator-${zone}`}
      data-divider-zone={zone}
      data-active={active ? 'true' : undefined}
      className={DIVIDER_CLASSES[zone]}
      role="separator"
      aria-orientation={zone === 'lower' ? 'horizontal' : 'vertical'}
      aria-label={t('zone.resize', { zone: t(`zone.${zone}`) })}
      aria-valuenow={Math.round(values.now)}
      aria-valuemin={Math.round(values.min)}
      aria-valuemax={Math.round(values.max)}
      aria-disabled={disabled ? 'true' : undefined}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={onKey}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onDoubleClick={() => {
        if (!disabled) dispatch((viewport) => ({ type: 'reset', zone, viewport }));
      }}
    />
  );
}

export function Shell({
  client,
  plans,
  review,
  engineStatus,
  store,
  commands,
  platform,
  banner,
  phase,
  toasts,
  realtime,
  transport,
  loopClick,
  history,
  left,
  project,
  lower,
  right,
  channel = null,
  lowerEditor = null,
  selectedClip,
  rightMedia = null,
  rightMeter,
  startView = null,
  studioSetup = null,
  saved,
  feedback,
  projectMenu,
  onProjectMenuPick,
  onStudioSetup,
  devices,
  pendingInput,
}: ShellProps) {
  const t = useT();
  const can = useCapabilities();
  const viewport = useViewport();
  const state = useShellState(store);
  const effective: EffectiveLayout = useMemo(() => effectiveLayout(state, viewport), [state, viewport]);
  const [focused, setFocused] = useState<ZoneScope>('project');

  const frames = useRef<Partial<Record<ZoneScope, HTMLElement | null>>>({});
  const offline = phase === 'offline';
  const hearing = useSyncExternalStore(
    (listener) => plans.subscribe(listener),
    () => plans.getSnapshot().heard,
    () => plans.getSnapshot().heard,
  );
  const covered = startView !== null && startView !== undefined && startView !== false;
  // The zones take no pointer, focus or key under the banner or the start view.
  const inert = offline || covered;
  // The Media tab exists while the engine lists media.import (m5b-ui-media; 3.0).
  const media = can.has('media.import');
  const meter = can.feature('loudness');
  const latest = useRef({ effective, focused, offline, covered, media, meter, selectedClip, tabs: state.layout.tabs });
  latest.current = { effective, focused, offline, covered, media, meter, selectedClip, tabs: state.layout.tabs };

  // Zones that open or close by a button or key animate (spec 1.6); drags,
  // arrow steps and the first layout do not.
  const [animate, setAnimate] = useState(false);
  const dispatch = useCallback(
    (make: (viewport: Viewport) => ShellAction) => {
      const action = make(readViewport());
      setAnimate(action.type !== 'step' && action.type !== 'resize');
      store.dispatch(action);
    },
    [store],
  );

  const isVisible = useCallback((zone: ZoneScope) => zone === 'project' || latest.current.effective.zones[zone].visible, []);
  const focusZone = useCallback((zone: ZoneScope, moveDom: boolean) => {
    setFocused(zone);
    if (moveDom) frames.current[zone]?.focus({ preventScroll: true });
  }, []);

  // A hidden zone hands the focus frame to the project zone.
  useEffect(() => {
    if (focused !== 'project' && !effective.zones[focused].visible) setFocused('project');
  }, [effective, focused]);

  // The DOM focus entering a zone (by Tab, a click or a script) moves the focus frame there.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const place = placeOf(event.target);
      if (place.kind === 'zone' || place.kind === 'control') setFocused(place.zone);
    };
    window.addEventListener('focusin', onFocusIn);
    return () => window.removeEventListener('focusin', onFocusIn);
  }, []);

  // The window's commands.
  useEffect(() => {
    const cycle = (step: 1 | -1) => {
      const order = FOCUS_ORDER.filter(isVisible);
      const at = order.indexOf(latest.current.focused);
      const next = order[(at + step + order.length) % order.length] ?? 'project';
      focusZone(next, true);
    };
    // A focus command; false (the key keeps its default) where it does not apply.
    const move = (commandId: CommandId) => (): boolean => {
      const active = document.activeElement;
      const step = focusMove(commandId, placeOf(active), { clipSelected: (latest.current.selectedClip?.() ?? null) !== null });
      if (!step) return false;
      switch (step.type) {
        case 'editor':
          // Return on the project zone with a clip selected (m5b-ui-editor-channel): the focus stays.
          return commands.run('window', 'editor.open');
        case 'zone':
          cycle(step.step);
          return true;
        case 'control': {
          const ring = zoneRing(frames.current[step.zone], step.zone);
          ringStep(ring, active instanceof HTMLElement || active instanceof SVGElement ? (active as HTMLElement) : null, step.step)?.focus();
          return true;
        }
        case 'enter':
          zoneRing(frames.current[step.zone], step.zone)[0]?.focus();
          return true;
        case 'root':
          // The control's blur arrives inside focusZone: it is marked as left
          // by Escape for that call (keys/escape-intent.ts; the Notepad
          // discards its draft instead of committing it).
          markEscape(active);
          try {
            focusZone(step.zone, true);
          } finally {
            clearEscape();
          }
          // The key goes on: the zone's own Escape (edit.cancel) still runs.
          return false;
      }
    };
    const offs = [
      commands.register('window', 'zone.left.toggle', () => dispatch((viewport) => ({ type: 'toggle', zone: 'left', viewport }))),
      commands.register('window', 'zone.lower.toggle', () => dispatch((viewport) => ({ type: 'toggle', zone: 'lower', viewport }))),
      commands.register('window', 'zone.right.toggle', () => dispatch((viewport) => ({ type: 'toggle', zone: 'right', viewport }))),
      commands.register('window', 'zone.channel.toggle', () => dispatch((viewport) => ({ type: 'toggle', zone: 'channel', viewport }))),
      // Ctrl+Alt+Right / Left: the focused zone's next or previous tab; nothing where it has one.
      ...([['zone.tab.next', 1], ['zone.tab.prev', -1]] as const).map(([id, step]) =>
        commands.register('window', id, () => {
          const { focused: zone, tabs, media: hasMedia, meter: hasMeter } = latest.current;
          if (zone === 'lower') {
            const next = nextTab('lower', tabs.lower, step);
            if (next === tabs.lower) return false;
            store.dispatch({ type: 'tab', zone: 'lower', tab: next });
            return true;
          }
          if (zone === 'right') {
            const available = { media: hasMedia, meter: hasMeter };
            const current = rightTab({ tabs }, available);
            const next = nextTab('right', current, step, available);
            if (next === current) return false;
            store.dispatch({ type: 'tab', zone: 'right', tab: next });
            return true;
          }
          return false;
        }),
      ),
      // editor.open (m5b-ui-editor-channel): the lower zone on the Editor tab; nothing without a selected clip.
      commands.register('window', 'editor.open', () => {
        if ((latest.current.selectedClip?.() ?? null) === null) return false;
        dispatch((viewport) => ({ type: 'openTab', zone: 'lower', tab: 'editor', viewport }));
        return true;
      }),
      commands.register('window', 'zone.lower.mixconsole', () =>
        dispatch((viewport) => ({ type: 'showTab', zone: 'lower', tab: 'mixconsole', viewport })),
      ),
      commands.register('window', 'zone.right.plans', () =>
        dispatch((viewport) => ({ type: 'openTab', zone: 'right', tab: 'plans', viewport })),
      ),
      // Ctrl+P (m5b-ui-media): the right zone on the Media tab, shown if it was
      // collapsed; nothing on an engine without media.import (no Media tab).
      commands.register('window', 'media.open', () => {
        if (!latest.current.media) return false;
        dispatch((viewport) => ({ type: 'openTab', zone: 'right', tab: 'media', viewport }));
        return true;
      }),
      ...[...FOCUS_COMMANDS].map((id) => commands.register('window', id, move(id))),
    ];
    return () => offs.forEach((off) => off());
  }, [commands, dispatch, focusZone, isVisible, store]);

  // Shift+A (m5b-ui-audition): the other side, from the PlanStore only.
  useEffect(
    () =>
      commands.register('window', 'audition.flip', () => {
        const can = capabilitySelector(client.getState().capabilities);
        const snapshot = plans.getSnapshot();
        const state = review?.getSnapshot();
        const card = state ? { plan: cardPlan(snapshot.plans, state.selected), ticked: state.ticked } : null;
        const action = flipAction(snapshot, card);
        if (action === null) return false;
        const allowed = action.kind === 'listen' ? can.has('audition.preview') && can.feature('auditionPreview') : can.has('audition.hear');
        if (!allowed) return false;
        void runAction(client, action);
        return true;
      }),
    [commands, client, plans, review],
  );

  // The plan review (m5b-ui-ghosts; UI redesign 4.2): Ctrl+Alt+G, and the zones a reveal asks for.
  useEffect(() => {
    if (!review) return undefined;
    const offToggle = commands.register('window', 'plans.toggleGhosts', () => review.toggleGhosts());
    const offReveal = review.onReveal(({ mixer, plans: toPlans }) => {
      if (mixer) dispatch((viewport) => ({ type: 'openTab', zone: 'lower', tab: 'mixconsole', viewport }));
      if (toPlans) dispatch((viewport) => ({ type: 'openTab', zone: 'right', tab: 'plans', viewport }));
    });
    const offShow = review.onShow(() => dispatch((viewport) => ({ type: 'openTab', zone: 'right', tab: 'plans', viewport })));
    return () => {
      offToggle();
      offReveal();
      offShow();
    };
  }, [commands, dispatch, review]);

  // The transport, undo and redo; the position display's formats and auto-scroll.
  useEffect(() => {
    const can = () => capabilitySelector(client.getState().capabilities);
    const capable = () => TRANSPORT_METHODS.every((method) => can().has(method));
    const offs = [
      bindTransportCommands(commands, transport, {
        transportReady: () => capable() && transportEnabled(engineStatus.getSnapshot(), client.getState().status === 'connected'),
        canUndo: () => can().has('session.undo') && can().has('session.redo'),
      }),
      commands.register('window', 'transport.exchangeFormats', () => {
        if (!capable()) return false;
        store.dispatch({ type: 'exchangeFormats' });
        return true;
      }),
      commands.register('project', 'view.autoScroll', () => store.dispatch({ type: 'autoScroll' })),
      bindLoopClickCommands(commands, loopClick, { cursor: () => realtime?.playhead()?.playheadSamples ?? null }),
    ];
    return () => offs.forEach((off) => off());
  }, [client, commands, engineStatus, store, transport, loopClick, realtime]);

  // The keydown listeners: preset table -> dispatcher -> the focused zone
  // first, then the window. The focus keys in the capture phase, before any
  // element's handler (a boundary's, the library's); the rest bubbling, so an
  // element (the About dialog) can keep its keys.
  useEffect(() => {
    // Diagnostic, under the test hooks only (PR #120's macOS e2e): the raw
    // keydown each listener saw, what it resolved and whether it ran.
    const note = (preset: typeof CUBASE_PRESET, event: KeyboardEvent, binding: { scope: string; commandId: string } | null, ran: boolean, prevented: boolean) => {
      const probe = window as unknown as { siannTest?: unknown; __siannKeys?: Record<string, unknown> };
      if (!probe.siannTest || ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return;
      probe.__siannKeys = {
        ...(probe.__siannKeys ?? {}),
        [preset === FOCUS_PRESET ? 'focus' : 'command']: {
          key: event.key,
          code: event.code,
          altKey: event.altKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          zone: latest.current.focused,
          platform,
          binding: binding ? `${binding.scope}:${binding.commandId}` : null,
          ran,
          prevented,
        },
      };
    };
    const listener = (preset: typeof CUBASE_PRESET) => (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        note(preset, event, null, false, true);
        return;
      }
      // An input method's key (Escape or Tab during a composition) moves no focus.
      if (composingKey(event)) {
        note(preset, event, null, false, false);
        return;
      }
      const binding = resolveKey(
        {
          code: event.code,
          key: event.key,
          modifiers: { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey },
          targetIsTextField: isTextField(event.target),
          focusedZone: latest.current.focused,
          platform,
          offline: latest.current.offline,
          startView: latest.current.covered,
        },
        preset,
      );
      const ran = binding ? commands.run(binding.scope, binding.commandId, { repeat: event.repeat }) : false;
      if (ran) event.preventDefault();
      note(preset, event, binding, ran, false);
    };
    const onFocusKey = listener(FOCUS_PRESET);
    const onKey = listener(COMMAND_PRESET);
    window.addEventListener('keydown', onFocusKey, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onFocusKey, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [commands, platform]);

  const frameRef = (zone: ZoneScope) => (el: HTMLElement | null) => {
    frames.current[zone] = el;
  };
  const zones = effective.zones;
  const separatorValues = (zone: Zone): SeparatorValues => {
    const { min, max } = limits(zone, viewport);
    return { now: zones[zone].visible ? zones[zone].size : 0, min, max };
  };
  // The zone sizes the grid of ui/layout.css takes (0 for a hidden zone or the drawer).
  const cell = (zone: Zone) => (zones[zone].visible && !zones[zone].drawer ? zones[zone].size : 0);
  // The first column holds the Channel zone and the left zone side by side.
  const grid = {
    '--left-zone-w': `${cell('channel') + cell('left')}px`,
    '--right-zone-w': `${cell('right')}px`,
    '--lower-zone-h': `${cell('lower')}px`,
  } as CSSProperties;
  // The Channel zone's own width, as shell.css places it in the first column (0 while hidden).
  const channelWidth = { '--channel-zone-w': `${cell('channel')}px` } as CSSProperties;
  // The lower zone's tab row is the mockup's .tabs (m5-ui-port-mixer-strip):
  // the MixConsole tab with its icon and key, the spacer, and the rack
  // switches (mixer-racks; RackSwitches.tsx) at the row's end: the label and
  // Routing, Inserts and Sends, up to two lit (m5c-ui-mixconsole; racks.shown
  // in siann.layout.v1). A switch is rendered only where its rack can be
  // (mixer/routing.ts). Narrow and the menu the mockup draws there have no
  // behaviour and are not rendered. On an engine that can show none of the
  // racks the switches are not in the DOM and nothing replaces them: the row
  // ends at its spacer (3.0). The Editor tab (m5b-ui-editor-channel; the
  // mockup's span.tab[tab-editor] with ic('wave','s')) follows the MixConsole
  // tab; the rack switches belong to the MixConsole and are not shown on it.
  const lowerTab = state.layout.tabs.lower;
  const available = availableRacks(can);
  const lowerTabs = (
    <div className="tabs" role="tablist" data-part="lower-tabs">
      <button
        type="button"
        role="tab"
        className={`tab${state.layout.tabs.lower === 'mixconsole' ? ' on' : ''}`}
        data-testid="tab-lower-mixconsole"
        data-part="tab-mixconsole"
        aria-selected={state.layout.tabs.lower === 'mixconsole'}
        onClick={() => store.dispatch({ type: 'tab', zone: 'lower', tab: 'mixconsole' })}
      >
        <Icon name="sliders" small />
        {t('tab.mixconsole')} <kbd>{MIXCONSOLE_CHORD === undefined ? '' : formatChord(MIXCONSOLE_CHORD, platform)}</kbd>
      </button>
      <button
        type="button"
        role="tab"
        className={`tab${lowerTab === 'editor' ? ' on' : ''}`}
        data-testid="tab-lower-editor"
        data-part="tab-editor"
        aria-selected={lowerTab === 'editor'}
        onClick={() => store.dispatch({ type: 'tab', zone: 'lower', tab: 'editor' })}
      >
        <Icon name="wave" small />
        {t('tab.editor')}
      </button>
      <span className="spacer" />
      {lowerTab === 'mixconsole' ? <RackSwitches shown={state.layout.racks.shown} available={available} onPress={(rack) => store.dispatch({ type: 'rack', rack })} /> : null}
    </div>
  );
  // The right zone's tab row, the mockup's .p-head (m5-ui-port-plans;
  // ui/right-zone.css): the Plans tab, the Media tab (m5b-ui-media; the
  // mockup's span.tab with ic('folder','s')) or, on an engine without
  // media.import, its empty box (--tab-media-empty-w, shell.css), the Meter
  // tab (m5b-ui-meter: with the bars icon, on an engine that lists
  // features.loudness, its empty box .tab-meter-empty otherwise) and the
  // hearing switch. A stored tab the engine lacks shows Plans.
  const meterTab = can.feature('loudness');
  const shownRight = rightTab(state.layout, { media, meter: meterTab });
  const rightTabs = (
    <div className="p-head" role="tablist" data-part="right-tabs">
      <button
        type="button"
        role="tab"
        className={shownRight === 'plans' ? 'tab on' : 'tab'}
        data-testid="tab-right-plans"
        data-part="tab-plans"
        aria-selected={shownRight === 'plans'}
        onClick={() => store.dispatch({ type: 'tab', zone: 'right', tab: 'plans' })}
      >
        <Icon name="spark" small />
        {t('tab.plans')}
      </button>
      {media ? (
        <button
          type="button"
          role="tab"
          className={shownRight === 'media' ? 'tab on' : 'tab'}
          data-testid="tab-right-media"
          data-part="tab-media"
          aria-selected={shownRight === 'media'}
          onClick={() => store.dispatch({ type: 'tab', zone: 'right', tab: 'media' })}
        >
          <Icon name="folder" small />
          {t('media.tab')}
        </button>
      ) : (
        <Hold className="tab-media-empty" />
      )}
      {meterTab ? (
        <button
          type="button"
          role="tab"
          className={`tab${shownRight === 'meter' ? ' on' : ''}`}
          data-testid="tab-right-meter"
          data-part="tab-meter"
          aria-selected={shownRight === 'meter'}
          onClick={() => store.dispatch({ type: 'tab', zone: 'right', tab: 'meter' })}
        >
          <Icon name="bars" small />
          {t('tab.meter')}
        </button>
      ) : (
        <Hold className="tab-meter-empty" />
      )}
    </div>
  );

  return (
    <div
      className="app"
      data-testid="shell"
      data-viewport={`${viewport.width}x${viewport.height}`}
      data-offline={offline ? 'true' : undefined}
      data-hearing={hearing !== null && hearing !== 'main' ? 'proposal' : undefined}
      data-animate={String(animate)}
      style={{ ...grid, ...channelWidth }}
    >
      <TopBar
        client={client}
        plans={plans}
        zones={zones}
        onToggle={(zone) => dispatch((size) => ({ type: 'toggle', zone, viewport: size }))}
        onPlans={() => dispatch((size) => ({ type: 'openTab', zone: 'right', tab: 'plans', viewport: size }))}
        realtime={realtime}
        engineStatus={engineStatus}
        layout={store}
        commands={commands}
        transport={transport}
        loopClick={loopClick}
        history={history}
        saved={saved}
        nameHidden={covered}
        covered={covered}
        {...(projectMenu ? { menuEntries: projectMenu } : {})}
        {...(onProjectMenuPick ? { onMenuPick: onProjectMenuPick } : {})}
        onStudioSetup={onStudioSetup}
        {...(devices ? { devices } : {})}
      />
      <div className="shell-banner">
        {/* What Record will do, while a record option is on (m5c-ui-transport). */}
        <RecordLine client={client} loopClick={loopClick} />
        {offline ? <ShellConnectionBanner feedback={feedback} /> : null}
        {banner}
      </div>
      <ZoneFrame
        as="aside"
        offline={inert}
        zone="channel"
        visible={zones.channel.visible}
        focused={focused === 'channel'}
        onFocus={(z) => focusZone(z, false)}
        frameRef={frameRef('channel')}
      >
        {channel}
      </ZoneFrame>
      <ZoneSeparator zone="channel" values={separatorValues('channel')} dispatch={dispatch} />
      <ZoneFrame
        as="aside"
        offline={inert}
        zone="left"
        visible={zones.left.visible}
        focused={focused === 'left'}
        onFocus={(z) => focusZone(z, false)}
        frameRef={frameRef('left')}
      >
        {left}
      </ZoneFrame>
      <ZoneSeparator zone="left" values={separatorValues('left')} dispatch={dispatch} />
      <main className="center">
        <ZoneFrame offline={inert} zone="project" bare visible focused={focused === 'project'} onFocus={(z) => focusZone(z, false)} frameRef={frameRef('project')}>
          {project}
        </ZoneFrame>
        <ZoneSeparator zone="lower" values={separatorValues('lower')} dispatch={dispatch} />
        <ZoneFrame
          offline={inert}
          zone="lower"
          visible={zones.lower.visible}
          focused={focused === 'lower'}
          tabs={lowerTabs}
          tab={lowerTab}
          onFocus={(z) => focusZone(z, false)}
          frameRef={frameRef('lower')}
        >
          {lower}
          {lowerTab === 'editor' ? lowerEditor : null}
        </ZoneFrame>
        <Toasts store={toasts} />
      </main>
      <ZoneSeparator zone="right" disabled={zones.right.drawer} values={separatorValues('right')} dispatch={dispatch} />
      <ZoneFrame
        as="aside"
        offline={inert}
        zone="right"
        visible={zones.right.visible}
        focused={focused === 'right'}
        drawer={zones.right.drawer ? { width: zones.right.size } : null}
        tabs={rightTabs}
        onFocus={(z) => focusZone(z, false)}
        frameRef={frameRef('right')}
      >
        {shownRight === 'media' ? rightMedia : shownRight === 'meter' ? rightMeter : right}
      </ZoneFrame>
      <StatusBar
        client={client}
        plans={plans}
        engineStatus={engineStatus}
        toasts={toasts}
        {...(saved ? { saved } : {})}
        {...(feedback ? { about: feedback.about, engineExit: feedback.engine, appVersion: feedback.appVersion ?? null, ...(feedback.copyDiagnostics ? { copyText: feedback.copyDiagnostics } : {}) } : {})}
        {...(devices ? { devices } : {})}
        {...(pendingInput ? { pendingInput } : {})}
        {...(onStudioSetup ? { onStudioSetup } : {})}
      />
      {startView}
      {studioSetup}
      <MessageList store={toasts} />
    </div>
  );
}

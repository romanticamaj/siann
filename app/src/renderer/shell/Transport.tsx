// The transport bar in the top bar (m5-ui-transport; UI redesign spec 3.1,
// 5.3): go to the project start, stop, start/stop, the position display and
// the tempo, then undo and redo; each carries the mockup's data-part id
// (agent-rules "UI fidelity"). Auto-scroll is the project zone toolbar's
// (Timeline.tsx), as in the mockup.
//
// - The position display shows the project cursor in the primary format
//   (Bars+Beats or Seconds; the period key changes it; so does its
//   right-click menu). Since m5c-ui-transport there is no secondary time cell
//   at any width (UI redesign 2.4, 11.1). Its digits are written with
//   textContent from one animation-frame loop, never through React state
//   (ADR-0019 point 3), so a playing transport causes no React commit. The
//   loop runs on every animation frame while playing, from the extrapolating
//   clock (transport/playhead-clock.ts: the realtime channel ticks slower
//   than the display), and once after a frame changed while stopped. React
//   hears of the transport only when the playing flag flips (the start
//   button's pressed state), the format changes or a field opens.
//   Beside it, the tempo in force at the cursor (root.tempo), written the
//   same way, and last the Sig cell (m5b-ui-signature;
//   spec UR-15, 3.1): the metre bars are counted in, read from
//   timeline/musical-time as the ruler, the grid and snap read it, so it cannot
//   disagree with them. It is a readout, not a control (no role, no focus, no
//   key: Shift+C stays unbound until E-10), and its tooltip says this version
//   counts every project in 4/4 (spec 3.0).
// - The position and the tempo are button.cell, as in transport-a
//   (m5c-ui-transport; spec 3.1): a click opens the same field as Shift+P or
//   Shift+T, Enter or Escape gives the focus back to the cell. While a field
//   is open its cell is a div.cell (an input cannot sit in a button). The
//   locator values are the .loc's two buttons: each reads bar.beat (9.1; the
//   bar has no room for transport-a's 9.1.1.0 at 1361 px, UI redesign 11.1)
//   and names the whole position, bar.beat.sixteenth.tick, in its tooltip and
//   accessible name (timeline/locators.ts locatorPosition). A click opens a
//   field over the cell with the whole position, which takes bar, bar.beat
//   and so on to bar.beat.sixteenth.tick (parseLocator); Enter sends one
//   session.set_locators (one revision), Enter on the text as it opened sends
//   nothing (editLocator), a bad value or a left locator at or after the right
//   one marks the field and sends nothing, Escape cancels. The Sig cell is
//   .static: shown, not edited.
// - Shift+P opens a real text field over the display, so the dispatcher's
//   text-field rule keeps every key in it; Enter locates to the typed
//   position (read in the primary format), Escape or leaving it cancels, and
//   text that is no position sends nothing.
// - Shift+T (m5b-ui-keymap; spec 3.1) opens the same kind of field over the
//   tempo cell, starting with the tempo shown: Enter sends one
//   command.execute with one session.set_tempo of the whole map, the point in
//   force at the cursor set to the typed BPM (timeline/tempo-edit.ts; one
//   revision, undoable), Escape or leaving it cancels, text that is no tempo
//   marks the field invalid and sends nothing. The key exists only where the
//   engine lists session.set_tempo, and stays while a proposal is heard (4.5 C5).
// - Every button's tooltip names its key from the preset (tipWithKey;
//   m5b-ui-keymap), while it is enabled; a disabled one gives its reason.
// - With no audio device (engine.status device null) or no engine the buttons
//   work in this build but not now: they are disabled and their tooltip says
//   why (spec 3.0), the device error's code in front. An engine whose
//   capabilities lack transport.play, transport.stop or transport.locate gets
//   no transport at all (Capable). Without a device, and where Studio Setup
//   exists (m5b-ui-project; spec 3.0), the buttons are the way into it: they
//   are aria-disabled instead of disabled (Chromium sends no click to a
//   disabled button), their tooltip gives the reason and then, on a line of
//   its own, that a click opens Studio Setup, and a click opens it
//   (transportButton). Disconnected, they stay disabled.
// - Undo and redo (spec 3.2) sit beside it, need no device, and are absent
//   without session.undo and session.redo.
// - Locators, cycle and metronome (m5-ui-loop-click; spec 3.1, 3.2): the
//   cycle button between go to start and stop, the locator display between
//   the position display and the tempo, and the click group with the
//   metronome button after them, in the mockup's places and with its ids.
//   Both buttons show the engine's state (model/loop-click.ts: engine.status,
//   transport.changed, method results), are disabled with the reason without
//   a device, as the transport buttons are, and the metronome's caret (the
//   mockup's data-m=click), its right-click and the menu key open its level.
//   The locator display reads the range (above); in a session without
//   locators it is drawn all the same, each value reading –.– and typed from
//   there (m5c-ui-transport; transport-a). Whatever the engine's capabilities
//   do not list is absent and its box stays empty
//   (spec 3.0): an element of the part's size with no role, no focus, no
//   data-part, hidden from assistive technology; the locator display's empty
//   box is --display-locators-empty-w wide.
// - Their markup is the mockup's (agent-rules "UI fidelity"), styled by the
//   shared ui/top-bar.css: cycle and the metronome are `.tbtn` buttons (`.lit`
//   while on), the click group is a `.tgroup`, and the locator display is an
//   `.lcd .cell` with a `.lbl` over a `.val.sm` whose separators are `<em>`.
//   Until m5-ui-alignment-chrome ports the position display into one `.lcd`,
//   the locator cell has an `.lcd` of its own.
// - Record (m5b-ui-recording; spec 3.1; 10.11, 17 to 19) is the mockup's
//   `.tbtn.rec` after start, pressed while recording, with the record options
//   panel on its right-click (shell/Recording.tsx). On an engine without
//   features.recording its box is a `.tbtn`'s (.transport-hold-tbtn).

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';

import type { MessageKey } from '../i18n/en';
import { useT, type T } from '../i18n/t';
import { tipWithKey } from '../keys/chord-label';
import type { CommandId, CommandRegistry } from '../keys/commands';
import type { EngineStatus, EngineStatusSource } from '../model/engine-status';
import { MAX_CLICK_GAIN, MIN_CLICK_GAIN, type LoopClickController } from '../model/loop-click';
import type { MeterFrame } from '../model/meter-frames';
import type { SessionClient } from '../model/session-client';
import type { TransportController } from '../model/transport';
import type { UndoHistory } from '../model/undo-history';
import { frameMarks } from '../perf/frame-marks';
import { barBeat, editLocator, locatorPosition, rangeOf, sameRange } from '../timeline/locators';
import { formatSignature } from '../timeline/musical-time';
import { formatPosition, formatTempo, parsePosition, tempoAt, type TimeFormat } from '../timeline/transport-time';
import { parseTempo, tempoCommand, tempoEntryAllowed } from '../timeline/tempo-edit';
import { PlayheadClock } from '../transport/playhead-clock';
import { useCapabilities } from './Capable';
import { Counted } from './Counted';
import { Icon } from './icons';
import type { LayoutStore } from './layout-store';
import { Hold } from './Hold';
import { recordGates } from '../model/record';
import { useRecordHost } from './record-context';
import { isMenuKey, RecordButton, RecordToggles } from './Recording';
import { Overlay } from './Overlay';

const DEFAULT_RATE = 48000;
const TRANSPORT_METHODS = ['transport.play', 'transport.stop', 'transport.locate'];

// Animation frames in which the position display's text changed (the
// display-rate e2e reads it through window.__siannTransport).
let writes = 0;
export function displayWrites(): number {
  return writes;
}

export interface TransportAvailability {
  readonly enabled: boolean;
  // Why not, for the tooltip; null when enabled.
  readonly reason: string | null;
  // Not enabled because no audio device runs (the engine is connected).
  readonly noDevice?: boolean;
}

// What a transport button renders for its availability (m5b-ui-project):
// enabled, its label and its action; without a device and with Studio Setup,
// aria-disabled, the reason and the Studio Setup hint, and a click that opens
// it; otherwise disabled with the reason.
export interface TransportButtonProps {
  readonly disabled: boolean;
  readonly 'aria-disabled'?: 'true';
  readonly title: string;
  readonly onClick: () => void;
}

export function transportButton(
  availability: TransportAvailability,
  label: string,
  action: () => void,
  onStudioSetup: (() => void) | undefined,
  t: T,
  // The enabled button's tooltip (the label and its key), when it has a key.
  tip: string = label,
): TransportButtonProps {
  if (availability.enabled) return { disabled: false, title: tip, onClick: action };
  const reason = availability.reason ?? label;
  if (availability.noDevice && onStudioSetup) {
    return { disabled: false, 'aria-disabled': 'true', title: `${reason}\n${t('transport.studioSetupHint')}`, onClick: onStudioSetup };
  }
  return { disabled: true, title: reason, onClick: action };
}

// Whether the transport can run now: not without an audio device (the device
// error's code in front of the catalog's reason), not without an engine.
// Connected before the first engine.status answer, the engine decides.
export function transportAvailability(status: EngineStatus | null, t: T, connected = true, noDevice: NoDeviceKey = 'transport.noDevice'): TransportAvailability {
  return availabilityOf(deviceKey(status), t, connected, noDevice);
}

// What of engine.status the transport depends on, as a primitive for
// useSyncExternalStore: null before an answer, 'device' while one runs, else
// 'none:' and the device error's code. An answer that differs only in what
// the status bar shows (the xrun count) commits nothing in the transport.
type DeviceKey = null | 'device' | `none:${string}`;

function deviceKey(status: EngineStatus | null): DeviceKey {
  if (!status) return null;
  return status.device ? 'device' : `none:${status.deviceError?.code ?? ''}`;
}

// The reason without a device names what is unavailable: the transport, or
// (m5-ui-loop-click) cycle or the metronome.
export type NoDeviceKey = Extract<MessageKey, 'transport.noDevice' | 'transport.noDeviceCycle' | 'transport.noDeviceClick' | 'tool.playNoDevice'>;

function availabilityOf(key: DeviceKey, t: T, connected: boolean, noDevice: NoDeviceKey = 'transport.noDevice'): TransportAvailability {
  if (key !== null && key !== 'device') {
    const code = key.slice('none:'.length);
    return { enabled: false, reason: code ? `${code}: ${t(noDevice)}` : t(noDevice), noDevice: true };
  }
  if (connected) return { enabled: true, reason: null };
  return { enabled: false, reason: t('error.disconnected') };
}

// The same decision without the words (the key commands' guard).
export function transportEnabled(status: EngineStatus | null, connected: boolean): boolean {
  return connected && !(status && status.device === null);
}

// The realtime playhead (RealtimeClient fits).
export interface TransportPlayhead {
  playhead(): MeterFrame | null;
  subscribe(listener: () => void): () => void;
}

export interface TransportProps {
  readonly client: SessionClient;
  readonly realtime: TransportPlayhead | null;
  readonly engineStatus: EngineStatusSource;
  readonly layout: LayoutStore;
  readonly commands: CommandRegistry;
  readonly transport: TransportController;
  readonly loopClick: LoopClickController;
  // Studio Setup's opener (m5b-ui-project): a transport button disabled for
  // want of a device opens it. Absent where Studio Setup is.
  readonly onStudioSetup?: () => void;
}

const noSubscription = () => () => undefined;

export function useTransportAvailability(client: SessionClient, engineStatus: EngineStatusSource, noDevice: NoDeviceKey = 'transport.noDevice'): TransportAvailability {
  const t = useT();
  const key = useSyncExternalStore(
    (listener) => engineStatus.subscribe(listener),
    () => deviceKey(engineStatus.getSnapshot()),
    () => deviceKey(engineStatus.getSnapshot()),
  );
  const connected = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState().status === 'connected',
    () => client.getState().status === 'connected',
  );
  return availabilityOf(key, t, connected, noDevice);
}

// The cycle flag and the click as the engine last said.
function useTransportState(loopClick: LoopClickController) {
  const cycle = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot()?.cycle ?? false,
    () => loopClick.state.getSnapshot()?.cycle ?? false,
  );
  const click = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot()?.click.enabled ?? false,
    () => loopClick.state.getSnapshot()?.click.enabled ?? false,
  );
  const gain = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot()?.click.gainMilliDb ?? null,
    () => loopClick.state.getSnapshot()?.click.gainMilliDb ?? null,
  );
  return { cycle, click, gain };
}

// The locators as the cell reads them, in bars and beats ("9.1" and "13.1"),
// and whole, in bar.beat.sixteenth.tick ("9.1.1.0" and "13.1.1.0"; the
// tooltip, the accessible name and the field), or null without them.
interface LocatorText {
  readonly left: string;
  readonly right: string;
  readonly leftFull: string;
  readonly rightFull: string;
}

function useLocatorText(client: SessionClient): LocatorText | null {
  const read = () => {
    const snapshot = client.model.getSnapshot();
    const range = rangeOf(snapshot?.locators);
    if (!range) return '';
    const tempo = snapshot?.root?.tempo ?? [];
    const rate = snapshot?.root?.sampleRate ?? DEFAULT_RATE;
    return [barBeat(range.left, tempo, rate), barBeat(range.right, tempo, rate), locatorPosition(range.left, tempo, rate), locatorPosition(range.right, tempo, rate)].join(' ');
  };
  const text = useSyncExternalStore((listener) => client.model.subscribe(listener), read, read);
  if (text === '') return null;
  const [left = '', right = '', leftFull = '', rightFull = ''] = text.split(' ');
  return { left, right, leftFull, rightFull };
}

// A display value as the mockup writes it: the digits, and each separator
// ("." and "–", and the "/" of a signature) in an <em> that `.lcd .val em`
// dims; the time's colons are digits' company, as in the mockup
// (00:00:19<em>.</em>000).
export function lcdPieces(text: string): string[] {
  return text.split(/([.–/])/).filter((piece) => piece !== '');
}

function isSeparator(piece: string): boolean {
  return piece === '.' || piece === '–' || piece === '/';
}

// A locator value without locators: bar.beat with nothing in it, dimmed
// (every piece a separator).
const UNSET_LOCATOR = '\u2013.\u2013';

function lcdDigits(text: string) {
  return lcdPieces(text).map((piece, index) => (isSeparator(piece) ? <em key={index}>{piece}</em> : piece));
}

// The same, written outside React (the position, time and tempo values):
// only when the text changed; returns whether it did.
function writeLcd(el: HTMLElement, text: string): boolean {
  if (el.dataset.text === text) return false;
  el.dataset.text = text;
  el.replaceChildren(
    ...lcdPieces(text).map((piece) => {
      if (!isSeparator(piece)) return document.createTextNode(piece);
      const em = document.createElement('em');
      em.textContent = piece;
      return em;
    }),
  );
  return true;
}

function TransportBar({ client, realtime, engineStatus, layout, commands, transport, loopClick, onStudioSetup }: TransportProps) {
  const t = useT();
  const { enabled, reason, noDevice: noDeviceNow } = useTransportAvailability(client, engineStatus);
  const cycleAvailability = useTransportAvailability(client, engineStatus, 'transport.noDeviceCycle');
  const clickAvailability = useTransportAvailability(client, engineStatus, 'transport.noDeviceClick');
  const gates = loopClick.gates();
  const record = useRecordHost();
  const recordHost = record && recordGates(useCapabilities()).record ? record : null;
  const { cycle, click, gain } = useTransportState(loopClick);
  const locatorText = useLocatorText(client);
  // Without locators the cell is drawn all the same (transport-a; UI redesign
  // 3.2, 11.1): each value reads –.–, is named "not set" and opens an empty field.
  const unset = t('transport.locatorUnset');
  const locatorShown = locatorText ?? { left: UNSET_LOCATOR, right: UNSET_LOCATOR, leftFull: '', rightFull: '' };
  const leftName = locatorText ? locatorText.leftFull : unset;
  const rightName = locatorText ? locatorText.rightFull : unset;
  // The click level control (right-click on the metronome), where it opened.
  const [level, setLevel] = useState<{ x: number; y: number } | null>(null);
  const closeLevel = useCallback(() => setLevel(null), []);
  // The playing flag: a commit only when it flips.
  const playing = useSyncExternalStore(
    realtime ? (listener) => realtime.subscribe(listener) : noSubscription,
    () => realtime?.playhead()?.playing ?? false,
    () => false,
  );
  const primary = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => layout.getSnapshot().layout.timeFormat,
    () => layout.getSnapshot().layout.timeFormat,
  );
  const primaryRef = useRef<HTMLSpanElement | null>(null);
  const tempoRef = useRef<HTMLSpanElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [editingTempo, setEditingTempo] = useState(false);
  const [tempoInvalid, setTempoInvalid] = useState(false);
  // The locator being typed (a click on its value), and whether its text was refused.
  const [editingLocator, setEditingLocator] = useState<'left' | 'right' | null>(null);
  // 'noRight': the left one typed without locators (there is no right end).
  const [locatorInvalid, setLocatorInvalid] = useState<boolean | 'noRight'>(false);
  // The cell a field gives the focus back to on Enter or Escape (not when it is left).
  const positionCellRef = useRef<HTMLButtonElement | null>(null);
  const tempoCellRef = useRef<HTMLButtonElement | null>(null);
  const leftRef = useRef<HTMLButtonElement | null>(null);
  const rightRef = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef<{ current: HTMLButtonElement | null } | null>(null);
  useEffect(() => {
    if (editing || editingTempo || editingLocator || !refocus.current) return;
    refocus.current.current?.focus();
    refocus.current = null;
  }, [editing, editingTempo, editingLocator]);
  // The time format menu (right-click on the display), where it opened.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  // The display's digits, outside React: on every animation frame while
  // playing (the clock extrapolates between realtime frames), once after a
  // change while stopped.
  useEffect(() => {
    const primaryEl = primaryRef.current;
    const tempoEl = tempoRef.current;
    if (!primaryEl || !tempoEl) return undefined;
    // A format change, or a cell rendered anew (a field opened or closed), rewrites the cells.
    delete primaryEl.dataset.text;
    delete tempoEl.dataset.text;
    const clock = new PlayheadClock({ now: () => performance.now() });
    let frame: number | null = null;
    const write = () => {
      frame = null;
      // The perf scenario's frame marks (perf/frame-marks.ts; a no-op outside the test hook).
      frameMarks().begin();
      clock.observe(realtime?.playhead() ?? null);
      const root = client.model.getSnapshot()?.root;
      const rate = root?.sampleRate ?? DEFAULT_RATE;
      const tempo = root?.tempo ?? [];
      const position = clock.position(rate) ?? '0';
      if (writeLcd(primaryEl, formatPosition(position, tempo, rate, primary))) writes += 1;
      writeLcd(tempoEl, formatTempo(tempoAt(position, tempo, rate)));
      frameMarks().end();
      if (clock.playing()) schedule();
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(write);
    };
    write();
    const offs = [realtime?.subscribe(schedule), client.model.subscribe(schedule)];
    return () => {
      for (const off of offs) off?.();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [client, realtime, primary, editing, editingTempo]);

  // Shift+T (m5b-ui-keymap): the tempo field, where the engine lists session.set_tempo.
  const tempoAllowed = tempoEntryAllowed(useCapabilities());
  const tempoAllowedRef = useRef(tempoAllowed);
  tempoAllowedRef.current = tempoAllowed;
  useEffect(
    () =>
      commands.register('window', 'transport.enterTempo', () => {
        if (!tempoAllowedRef.current || !client.model.getSnapshot()?.root) return false;
        setTempoInvalid(false);
        setEditingTempo(true);
        return true;
      }),
    [commands, client],
  );
  const closeTempo = () => {
    setEditingTempo(false);
    setTempoInvalid(false);
  };
  const openTempo = () => {
    if (!tempoAllowed || !client.model.getSnapshot()?.root) return;
    setTempoInvalid(false);
    setEditingTempo(true);
  };
  const onTempoKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      refocus.current = tempoCellRef;
      closeTempo();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    const milliBpm = parseTempo(event.currentTarget.value);
    const snapshot = client.model.getSnapshot();
    if (milliBpm === null || !snapshot) {
      setTempoInvalid(true);
      return;
    }
    const at = realtime?.playhead()?.playheadSamples ?? '0';
    const command = tempoCommand(snapshot, /^\d+$/.test(at) ? BigInt(at) : 0n, milliBpm);
    refocus.current = tempoCellRef;
    closeTempo();
    if (command) void transport.execute(command);
  };

  // Shift+P: the position field.
  useEffect(
    () =>
      commands.register('window', 'transport.enterPosition', () => {
        if (!enabledRef.current) return false;
        setInvalid(false);
        setEditing(true);
        return true;
      }),
    [commands],
  );

  const close = () => {
    setEditing(false);
    setInvalid(false);
  };
  const openPosition = () => {
    if (!enabledRef.current) return;
    setInvalid(false);
    setEditing(true);
  };
  const closeMenu = useCallback(() => setMenu(null), []);
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      refocus.current = positionCellRef;
      close();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    const root = client.model.getSnapshot()?.root;
    const frames = parsePosition(event.currentTarget.value, root?.tempo ?? [], root?.sampleRate ?? DEFAULT_RATE, primary);
    if (frames === null) {
      setInvalid(true);
      return;
    }
    refocus.current = positionCellRef;
    close();
    void transport.locate(frames);
  };

  // A locator typed (m5c-ui-transport): one session.set_locators, or the field marked.
  const closeLocator = () => {
    setEditingLocator(null);
    setLocatorInvalid(false);
  };
  const onLocatorKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Escape' && event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    const which = editingLocator;
    if (!which) return;
    const back = which === 'left' ? leftRef : rightRef;
    if (event.key === 'Escape') {
      refocus.current = back;
      closeLocator();
      return;
    }
    const snapshot = client.model.getSnapshot();
    const now = rangeOf(snapshot?.locators);
    const shown = locatorText ? (which === 'left' ? locatorText.leftFull : locatorText.rightFull) : '';
    const next = editLocator(event.currentTarget.value, shown, which, now, snapshot?.root?.tempo ?? [], snapshot?.root?.sampleRate ?? DEFAULT_RATE);
    if (!next) {
      setLocatorInvalid(now === null && which === 'left' ? 'noRight' : true);
      return;
    }
    refocus.current = back;
    closeLocator();
    if (next !== 'unchanged' && !sameRange(next, now)) void loopClick.setLocators(next);
  };

  const availability: TransportAvailability = { enabled, reason, noDevice: noDeviceNow };
  const button = (label: string, action: () => void, which: TransportAvailability = availability, command?: CommandId) =>
    transportButton(which, label, action, onStudioSetup, t, command ? tipWithKey(t, label, command) : label);
  const metronome = button(t('transport.metronome'), () => void loopClick.toggleClick(), { ...clickAvailability, enabled }, 'transport.metronomeToggle');
  const openLevelBelow = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    setLevel({ x: box.left, y: box.bottom });
  };
  const label = (format: TimeFormat) => t(format === 'bars' ? 'transport.labelBars' : 'transport.labelTime');
  // The record toggles' availability: a running device (as the panel's), or the reason.
  const optionsAvailability: TransportAvailability = loopClick.deviceReady()
    ? { enabled: true, reason: null }
    : clickAvailability.enabled
      ? { enabled: false, reason: t('transport.noDevice'), noDevice: true }
      : clickAvailability;
  const optionButton = (text: string, action: () => void, tip: string) => transportButton(optionsAvailability, text, action, onStudioSetup, t, tip);
  return (
    <div className="transport" data-testid="transport" data-part="transport" role="group" aria-label={t('transport.label')}>
      {/* The mockup's order: go to start, cycle, stop, start, record. */}
      <div className="tgroup" data-part="transport-buttons">
        <button
          type="button"
          className="tbtn"
          data-testid="transport-to-start"
          data-part="transport-start"
          {...button(t('transport.toStart'), () => void transport.toStart(), availability, 'transport.toStart')}
          aria-label={t('transport.toStart')}
        >
          <Icon name="rtz" />
        </button>
        {gates.cycle ? (
          <button
            type="button"
            className={`tbtn${cycle ? ' lit' : ''}`}
            data-testid="transport-cycle"
            data-part="transport-cycle"
            aria-pressed={cycle}
            {...button(t('transport.cycle'), () => void loopClick.toggleCycle(), { ...cycleAvailability, enabled }, 'transport.cycleToggle')}
            aria-label={t('transport.cycle')}
          >
            <Icon name="loop" />
          </button>
        ) : (
          <Hold className="transport-hold transport-hold-tbtn" />
        )}
        <button
          type="button"
          className="tbtn"
          data-testid="transport-stop"
          data-part="transport-stop"
          {...button(t('transport.stop'), () => void transport.stop(), availability, 'transport.stop')}
          aria-label={t('transport.stop')}
        >
          <Icon name="stop" />
        </button>
        <button
          type="button"
          className="tbtn play"
          data-testid="transport-play"
          data-part="transport-play"
          aria-pressed={playing}
          {...button(t('transport.startStop'), () => void transport.toggle(), availability, 'transport.toggle')}
          aria-label={t('transport.startStop')}
        >
          <Icon name="play" />
        </button>
        {recordHost ? <RecordButton host={recordHost} client={client} loopClick={loopClick} onStudioSetup={onStudioSetup} /> : <Hold className="transport-hold transport-hold-tbtn" />}
      </div>
      <div
        className="lcd"
        data-testid="position-display"
        data-part="display"
        data-primary={primary}
        data-editing={editing ? 'true' : undefined}
        role="group"
        aria-label={t('transport.position')}
        onContextMenu={(event: MouseEvent<HTMLDivElement>) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {editing ? (
          <div className="cell" data-part="display-position" data-editing="true">
            <span className="lbl" aria-hidden="true">
              {label(primary)}
            </span>
            <span className="val" data-testid="position-primary" ref={primaryRef} />
            <input
              className="position-field"
              data-testid="position-field"
              aria-label={t('transport.positionField')}
              aria-invalid={invalid ? 'true' : undefined}
              defaultValue={primaryRef.current?.textContent ?? ''}
              autoFocus
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
              onChange={() => setInvalid(false)}
              onKeyDown={onFieldKey}
              onBlur={close}
            />
          </div>
        ) : (
          <button
            type="button"
            className="cell"
            data-part="display-position"
            ref={positionCellRef}
            title={enabled ? tipWithKey(t, t('transport.positionClick'), 'transport.enterPosition') : (reason ?? t('transport.positionClick'))}
            aria-label={t('transport.positionField')}
            aria-disabled={enabled ? undefined : 'true'}
            onClick={openPosition}
          >
            <span className="lbl" aria-hidden="true">
              {label(primary)}
            </span>
            <span className="val" data-testid="position-primary" ref={primaryRef} />
          </button>
        )}
        {gates.locators ? (
          <div
            className="cell"
            data-part="display-locators"
            data-testid="display-locators"
            data-editing={editingLocator ? 'true' : undefined}
            role="group"
            aria-label={t('transport.locators')}
          >
            <span className="lbl" aria-hidden="true">
              {t('transport.locators')}
            </span>
            <span className="loc" data-testid="display-locators-value">
              <button
                type="button"
                data-testid="locator-left"
                ref={leftRef}
                title={`${t('transport.leftLocator')}\n${leftName}`}
                aria-label={`${t('transport.leftLocator')} ${leftName}`}
                onClick={() => {
                  setLocatorInvalid(false);
                  setEditingLocator('left');
                }}
              >
                {lcdDigits(locatorShown.left)}
              </button>
              <em>–</em>
              <button
                type="button"
                data-testid="locator-right"
                ref={rightRef}
                title={`${t('transport.rightLocator')}\n${rightName}`}
                aria-label={`${t('transport.rightLocator')} ${rightName}`}
                onClick={() => {
                  setLocatorInvalid(false);
                  setEditingLocator('right');
                }}
              >
                {lcdDigits(locatorShown.right)}
              </button>
            </span>
            {editingLocator ? (
              <input
                className="position-field locator-field"
                data-testid={`locator-field-${editingLocator}`}
                aria-label={t(editingLocator === 'left' ? 'transport.leftLocatorField' : 'transport.rightLocatorField')}
                aria-invalid={locatorInvalid ? 'true' : undefined}
                title={locatorInvalid ? t(locatorInvalid === 'noRight' ? 'transport.locatorNoRight' : 'transport.locatorInvalid') : undefined}
                defaultValue={editingLocator === 'left' ? locatorShown.leftFull : locatorShown.rightFull}
                autoFocus
                spellCheck={false}
                onFocus={(event) => event.currentTarget.select()}
                onChange={() => setLocatorInvalid(false)}
                onKeyDown={onLocatorKey}
                onBlur={closeLocator}
              />
            ) : null}
          </div>
        ) : (
          <Hold className="cell display-locators-empty" />
        )}
        {editingTempo ? (
          <div className="cell" data-part="display-tempo" data-editing="true">
            <span className="lbl" aria-hidden="true">
              {t('transport.labelTempo')}
            </span>
            <span className="val sm" data-testid="transport-tempo" ref={tempoRef} />
            <input
              className="position-field tempo-field"
              data-testid="tempo-field"
              aria-label={t('transport.tempoField')}
              aria-invalid={tempoInvalid ? 'true' : undefined}
              title={tempoInvalid ? t('transport.tempoInvalid') : undefined}
              inputMode="decimal"
              defaultValue={tempoRef.current?.textContent ?? ''}
              autoFocus
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
              onChange={() => setTempoInvalid(false)}
              onKeyDown={onTempoKey}
              onBlur={closeTempo}
            />
          </div>
        ) : (
          <button
            type="button"
            className="cell"
            data-part="display-tempo"
            ref={tempoCellRef}
            title={tempoAllowed ? tipWithKey(t, t('transport.tempoClick'), 'transport.enterTempo') : t('transport.tempo')}
            aria-label={t('transport.tempo')}
            aria-disabled={tempoAllowed ? undefined : 'true'}
            onClick={openTempo}
          >
            <span className="lbl" aria-hidden="true">
              {t('transport.labelTempo')}
            </span>
            <span className="val sm" data-testid="transport-tempo" ref={tempoRef} />
          </button>
        )}
        <div
          className="cell static"
          data-part="display-signature"
          data-testid="display-signature"
          title={t('transport.fourFour')}
          aria-label={`${t('transport.signature')} ${formatSignature()}`}
        >
          <span className="lbl" aria-hidden="true">
            {t('transport.labelSignature')}
          </span>
          <span className="val sm" data-testid="display-signature-value">
            {lcdDigits(formatSignature())}
          </span>
        </div>
      </div>
      {menu ? (
        <Overlay>
          <TimeFormatMenu
            primary={primary}
            x={menu.x}
            y={menu.y}
            onChoose={(format) => {
              setMenu(null);
              if (format !== primary) layout.dispatch({ type: 'exchangeFormats' });
            }}
            onClose={closeMenu}
          />
        </Overlay>
      ) : null}
      {gates.click ? (
        <div className="tgroup" data-testid="transport-click" data-part="transport-click" role="group" aria-label={t('transport.click')}>
          <button
            type="button"
            className={`tbtn${click ? ' lit' : ''}`}
            data-testid="transport-metronome"
            data-part="transport-metronome"
            aria-pressed={click}
            {...metronome}
            aria-label={t('transport.metronome')}
            onClick={(event: MouseEvent<HTMLButtonElement>) => {
              // The caret opens the level, under the button (transport-a-state1).
              if ((event.target as Element).closest('.caret') && enabled) openLevelBelow(event.currentTarget);
              else metronome.onClick();
            }}
            onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
              event.preventDefault();
              if (enabled) setLevel({ x: event.clientX, y: event.clientY });
            }}
            onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
              if (!isMenuKey(event) || !enabled) return;
              event.preventDefault();
              openLevelBelow(event.currentTarget);
            }}
          >
            <Icon name="metro" />
            <i className="caret" aria-hidden="true" />
          </button>
          <RecordToggles loopClick={loopClick} button={optionButton} />
        </div>
      ) : (
        <Hold className="transport-hold transport-hold-tgroup" />
      )}
      {level && gates.click ? (
        <Overlay>
          <ClickLevel gainMilliDb={gain} x={level.x} y={level.y} onChoose={(value) => void loopClick.setClickLevel(value)} onClose={closeLevel} />
        </Overlay>
      ) : null}
    </div>
  );
}

export interface TimeFormatMenuProps {
  readonly primary: TimeFormat;
  // Where it opened (client coordinates).
  readonly x: number;
  readonly y: number;
  readonly onChoose: (format: TimeFormat) => void;
  readonly onClose: () => void;
}

const FORMATS: readonly TimeFormat[] = ['bars', 'seconds'];

// The two-item time format menu (spec 3.2, P1-2): Bars+Beats and Seconds,
// the primary one checked. Escape or a press outside closes it.
export function TimeFormatMenu({ primary, x, y, onChoose, onClose }: TimeFormatMenuProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);
  return (
    <div
      className="time-format-menu"
      data-testid="time-format-menu"
      role="menu"
      aria-label={t('transport.formatMenu')}
      style={{ left: x, top: y }}
      ref={ref}
    >
      {FORMATS.map((format) => (
        <button
          key={format}
          type="button"
          role="menuitemradio"
          className="time-format-item"
          data-testid={`time-format-${format}`}
          aria-checked={primary === format}
          onClick={() => onChoose(format)}
        >
          {t(format === 'bars' ? 'transport.formatBars' : 'transport.formatSeconds')}
        </button>
      ))}
    </div>
  );
}

export interface ClickLevelProps {
  // The click's level as the engine last said (mdB), null when unknown.
  readonly gainMilliDb: number | null;
  // Where it opened (client coordinates).
  readonly x: number;
  readonly y: number;
  // A new level in mdB, on release (one transport.set_click).
  readonly onChoose: (gainMilliDb: number) => void;
  readonly onClose: () => void;
}

const DEFAULT_CLICK_GAIN = -12000;

// The metronome's level (right-click on its button; spec 3.1, P1-7): a fader
// from -60 dB to 0 dB in whole dB with its value, sent when released.
// Escape or a press outside closes it.
export function ClickLevel({ gainMilliDb, x, y, onChoose, onClose }: ClickLevelProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const current = gainMilliDb ?? DEFAULT_CLICK_GAIN;
  const [value, setValue] = useState(Math.round(current / 1000));
  useEffect(() => setValue(Math.round(current / 1000)), [current]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input')?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);
  const commit = (db: number) => {
    const milli = db * 1000;
    if (milli !== current) onChoose(milli);
  };
  return (
    <div className="click-level" data-testid="click-level" role="group" aria-label={t('transport.clickLevel')} style={{ left: x, top: y }} ref={ref}>
      <input
        type="range"
        data-testid="click-level-input"
        aria-label={t('transport.clickLevel')}
        min={MIN_CLICK_GAIN / 1000}
        max={MAX_CLICK_GAIN / 1000}
        step={1}
        value={value}
        onChange={(event) => setValue(Number(event.currentTarget.value))}
        onPointerUp={(event) => commit(Number(event.currentTarget.value))}
        onKeyUp={(event) => {
          if (event.key !== 'Escape') commit(Number(event.currentTarget.value));
        }}
      />
      <span className="click-level-value" data-testid="click-level-value">
        {t('transport.clickLevelValue', { db: String(value) })}
      </span>
    </div>
  );
}

// Undo and redo (spec 3.2), the mockup's two .iconbtn in the top bar's left
// group: they need no device; redo (or undo) is .dim when the undo history
// says nothing is left on its side (model/undo-history.ts). While the engine
// is away the request is refused like any other, as a toast. An engine that
// does not list session.undo and session.redo gets neither; their boxes stay
// empty, an icon button's size each.
export function UndoRedo({ transport, history }: { transport: TransportController; history: Pick<UndoHistory, 'getSnapshot' | 'subscribe'> }) {
  const t = useT();
  const can = useCapabilities();
  const undo = useSyncExternalStore(
    (listener) => history.subscribe(listener),
    () => history.getSnapshot().undo,
    () => history.getSnapshot().undo,
  );
  const redo = useSyncExternalStore(
    (listener) => history.subscribe(listener),
    () => history.getSnapshot().redo,
    () => history.getSnapshot().redo,
  );
  if (!can.has('session.undo') || !can.has('session.redo')) {
    return (
      <>
        <Hold className="undo-empty" />
        <Hold className="undo-empty" />
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        className={undo === 'no' ? 'iconbtn dim' : 'iconbtn'}
        data-testid="undo"
        data-part="undo"
        title={tipWithKey(t, t('transport.undo'), 'edit.undo')}
        aria-label={t('transport.undo')}
        onClick={() => void transport.undo()}
      >
        <Icon name="undo" />
      </button>
      <button
        type="button"
        className={redo === 'no' ? 'iconbtn dim' : 'iconbtn'}
        data-testid="redo"
        data-part="redo"
        title={tipWithKey(t, t('transport.redo'), 'edit.redo')}
        aria-label={t('transport.redo')}
        onClick={() => void transport.redo()}
      >
        <Icon name="redo" />
      </button>
    </>
  );
}

// The transport bar, or, on an engine that does not list transport.play,
// transport.stop and transport.locate, its empty place in the top bar's grid.
export function Transport(props: TransportProps) {
  const can = useCapabilities();
  if (!TRANSPORT_METHODS.every((method) => can.has(method))) return <div className="transport" aria-hidden="true" />;
  return (
    <Counted id="transport">
      <TransportBar {...props} />
    </Counted>
  );
}

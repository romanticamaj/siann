// The recording controls (m5b-ui-recording; UI redesign 3.1, 3.3, 3.5; 10.11,
// 16 to 21), ported from the mockup's markup where it draws them:
//
// - RecordEnable: th()'s, strip()'s and the Inspector's `.msr.r` holding the
//   dot (<i>), lit (.on, aria-pressed) while the engine says the track is
//   armed; a click sends one record.arm. Blocked (no device, no input open,
//   a track without an input or with one beyond the open input, recording)
//   it is aria-disabled with the reason in its tooltip and sends nothing;
//   for the card cases (m5c-ui-record-path; UI redesign 11.1) a press opens
//   the card (aria-haspopup=dialog, aria-expanded), RecordCard.tsx.
// - MonitorButton: the Inspector's `.msr` holding ic('mon','s'); a click sends
//   one track.set_monitor (off to input, input or auto to off); lit (.on,
//   aria-pressed) while the document's mode is not off, the mode in its
//   tooltip. Its classes are the mockup's; the app-only lit rule (shell.css)
//   selects [data-part="inspector-monitor"].on. Since m5c-ui-record-path a
//   right-click, the menu key, Shift+F10 or a 500 ms press opens its menu
//   (off, auto, always input), and the first turn-on in a run shows the
//   feedback notice once monitoring is on.
// - MonitorLatencyRow: the Routing section's last row while the track
//   monitors, the mockup's .mini: the engine's monitorRoundTripFrames in ms
//   and Adjust buffer (Studio Setup); its box kept, hidden, while it does not.
// - InputRow: the first .irow of sec('Routing'): the label In and the
//   shared input picker (m5c-ui-io-names, track-io's button.pick with the
//   port's number and name and ic('chev','s'), its listbox of the open input's
//   ports with names and levels) that sends one track.set_input; under it the
//   level row (.irow.meter). With no input open, .pick.unset opens Studio
//   Setup and .mini names the track's setting. Disabled while the track records (track_recording);
//   while its take commits (m6b-ui-loop-record) aria-disabled with the reason:
//   it keeps the focus, does not open and sends nothing.
// - RecordButton: the transport's `.tbtn.rec` holding ic('rec'), pressed
//   while recording; a click sends transport.record. Without a device, an
//   input or an armed track it is aria-disabled with the reason, and a press
//   opens the card of that case (m5c-ui-record-path), whose action leads on;
//   while the last recording commits, aria-disabled with that reason. Its tooltip says what it will do: the line under the top
//   bar (RecordLine), or that it starts at once when no option is on
//   (m5c-ui-transport). A right-click (or the menu key) opens RecordOptions.
// - RecordToggles (m5c-ui-transport; UI redesign 11.1, 2A and 2B): count-in,
//   pre-roll, punch in and punch out as the mockup's toggles in the click
//   group (transport-a: .tbtn.wide with the bar count and a caret, .tbtn with
//   the punch icons; .lit or .reclit while on), each sending its transport
//   method; a caret, a right-click or the menu key opens the bar count
//   (RecordBarsPopover). After them the collapsed button naming how many are
//   on, which opens RecordOptions; shell.css shows it instead of the four at
//   1360 px and less. A toggle whose method the engine does not list is
//   absent and keeps no box (11.2).
// - RecordLine: the line under the top bar, in the banner row, saying what
//   Record will do (model/record-line.ts); nothing while no option is on.
// - RecordOptions: an app-only panel (the mockup draws none; shell.css on
//   existing tokens, the pattern of the metronome's level): punch in, punch
//   out, pre-roll and count-in with their bar counts (1 to 8), each showing
//   the engine's state and sending its transport method.
// - PendingTakes: a native dialog listing the pending takes with Keep and
//   Discard per take (record.recover_take). Discard asks first
//   (m5c-ui-feedback-window; UI redesign 11.1, "What is asked"): the shared
//   question, DiscardTakeView, says the take's audio goes to the project's
//   trash out of Undo's reach; Cancel is the default and Escape's answer, and
//   Discard take is data-unsafe, so Enter never presses it.
//
// The edit guard (UI redesign 4.5 C5; 10.11, 22): while a proposal is heard
// Record (a start; a stop stays), the In selector, the monitor and Keep are
// disabled with the guard's reason (useEditGuard); record enable and Discard
// commit nothing onto main and stay.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

import type { MessageKey } from '../i18n/en';
import { useT, type T } from '../i18n/t';
import { tipWithKey } from '../keys/chord-label';
import type { TrackEntity } from '../model/document';
import { GUARD_REASON } from '../model/edit-guard';
import { portKey, portOfKey } from '../model/input-ports';
import { portName } from '../model/io-names';
import { studioSetupAvailable } from '../model/studio-setup';
import { clampBars, MAX_BARS, MIN_BARS, type BarsOption, type LoopClickController } from '../model/loop-click';
import type { PendingTake } from '../model/pending-takes';
import { monitorLatency } from '../model/monitor-latency';
import { armCase, isMonitoring, monitorOf, nextMonitor, recordCase, type ArmBlock, type InputBlock, type MonitorMode, type RecordBlock, type RecordController } from '../model/record';
import { optionsCount, recordIdle, recordLineParts, type RecordLineParts } from '../model/record-line';
import type { SessionClient } from '../model/session-client';
import { useEditGuard } from '../plans/heard-context';
import { rangeOf } from '../timeline/locators';
import { formatPosition } from '../timeline/transport-time';
import { AskDialog, AskDialogView, type AskButton } from './AskDialog';
import { useCapabilities } from './Capable';
import { Icon } from './icons';
import { InputPicker } from './InputMenu';
import { useNaming } from './io-context';
import { Level } from './Level';
import { Overlay } from './Overlay';
import { LongPress } from './long-press';
import { MonitorMenuView, usePopupAt } from './RecordCard';
import { NoticeRequest, useRecordValue, type CardAt, type RecordHost } from './record-context';
import type { TransportButtonProps } from './Transport';

const ARM_REASONS: Readonly<Record<ArmBlock, MessageKey>> = {
  disconnected: 'error.disconnected',
  noDevice: 'record.reason.noDevice',
  noInput: 'record.reason.noInput',
  noTrackInput: 'record.reason.noTrackInput',
  inputUnavailable: 'record.reason.inputUnavailable',
  recording: 'record.reason.recording',
};

const RECORD_REASONS: Readonly<Record<RecordBlock, MessageKey>> = {
  disconnected: 'error.disconnected',
  guard: GUARD_REASON,
  committing: 'record.reason.committing',
  noDevice: 'record.reason.noDevice',
  noInput: 'record.reason.noInput',
  nothingArmed: 'record.reason.nothingArmed',
};

export function armReason(block: ArmBlock, track: string, t: T): string {
  return t(ARM_REASONS[block], { track });
}

export interface RecordEnableProps {
  readonly host: RecordHost;
  readonly track: Pick<TrackEntity, 'id' | 'name'>;
  readonly testId: string;
  // data-part-of (a header's or a strip's) or data-part (the Inspector's).
  readonly partOf?: string;
  readonly part?: string;
}

// The card RecordCards holds is open at `matches`.
function useCardOpenAt(host: RecordHost, matches: (at: CardAt) => boolean): boolean {
  const cards = host.cards;
  return useSyncExternalStore(
    cards ? cards.subscribe : noSubscribe,
    () => {
      const open = cards?.getSnapshot();
      return open !== null && open !== undefined && open.kind === 'card' && matches(open.at);
    },
    () => false,
  );
}

const noSubscribe = () => () => undefined;

// A blocked button's press: its card, or closes it when it is open there.
function toggleCard(host: RecordHost, at: CardAt, open: boolean, element: HTMLElement): void {
  if (open) host.cards?.close();
  else host.cards?.open(at, 'card', element);
}

export function RecordEnable({ host, track, testId, partOf, part }: RecordEnableProps) {
  const t = useT();
  const armed = useRecordValue(host, (c) => c.isArmed(track.id), false);
  const block = useRecordValue<ArmBlock | null>(host, (c) => c.armBlock(track.id), null);
  const card = armCase(block) !== null;
  const expanded = useCardOpenAt(host, (at) => at.button === 'arm' && at.trackId === track.id);
  const label = t('record.enable', { track: track.name });
  return (
    <button
      type="button"
      className={`msr r${armed ? ' on' : ''}`}
      data-testid={testId}
      data-record-of={track.id}
      {...(partOf ? { 'data-part-of': partOf } : {})}
      {...(part ? { 'data-part': part } : {})}
      aria-pressed={armed}
      aria-label={label}
      {...(block ? { 'aria-disabled': 'true' as const } : {})}
      {...(card ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': expanded } : {})}
      title={block ? armReason(block, track.name, t) : label}
      onClick={(event) => {
        if (card) toggleCard(host, { button: 'arm', trackId: track.id }, expanded, event.currentTarget);
        else host.controller.toggleArm(track.id);
      }}
    >
      <i />
    </button>
  );
}

const MODE_KEYS: Readonly<Record<MonitorMode, MessageKey>> = { input: 'monitor.mode.input', auto: 'monitor.mode.auto', off: 'monitor.mode.off' };

const timer = (fn: () => void, ms: number) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

export function MonitorButton({ host, track }: { host: RecordHost; track: TrackEntity }) {
  const t = useT();
  const guard = useEditGuard();
  const mode = monitorOf(track);
  const on = mode !== 'off';
  const ref = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState(false);
  // A long press opened the menu: its release is no click.
  const held = useRef(false);
  const press = useMemo(
    () =>
      new LongPress(host.schedule ?? timer, () => {
        held.current = true;
        setMenu(true);
      }),
    [host],
  );
  useEffect(() => () => press.cancel(), [press]);
  // A press here turned monitoring on: the notice once the document says the
  // mode that press requested. A refused press, or a mode set by a plan or
  // another connection, opens none (NoticeRequest).
  const notice = useMemo(() => new NoticeRequest(), []);
  useEffect(() => {
    if (notice.report(track.id, mode) && host.cards?.wantsNotice()) host.cards.open({ button: 'monitor', trackId: track.id }, 'notice', ref.current);
  }, [mode, host, track.id, notice]);
  const choose = (next: MonitorMode) => {
    const turnsOn = mode === 'off' && next !== 'off';
    let asked: number | null = null;
    const sent = host.controller.setMonitor(track.id, next, (accepted) => {
      if (!accepted && asked !== null) notice.refused(asked);
    });
    if (sent && turnsOn && host.cards?.wantsNotice()) asked = notice.request(track.id, mode, next);
  };
  const closeMenu = useCallback(() => {
    setMenu(false);
    ref.current?.focus();
  }, []);
  return (
    <>
      <button
        type="button"
        className={`msr${on ? ' on' : ''}`}
        data-testid="inspector-monitor"
        data-part="inspector-monitor"
        aria-pressed={on}
        aria-label={t('monitor.label', { track: track.name })}
        aria-haspopup="menu"
        aria-expanded={menu}
        disabled={guard !== null}
        title={guard ?? t('monitor.tooltip', { mode: t(MODE_KEYS[mode]) })}
        ref={ref}
        onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
          if (event.button !== 0) return;
          held.current = false;
          press.down();
        }}
        onPointerUp={() => press.up()}
        onPointerLeave={() => press.cancel()}
        onPointerCancel={() => press.cancel()}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          choose(nextMonitor(mode));
        }}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          press.cancel();
          setMenu(true);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (!isMenuKey(event)) return;
          event.preventDefault();
          setMenu(true);
        }}
      >
        <Icon name="mon" small />
      </button>
      {menu ? (
        <Overlay>
          <MonitorMenu
            anchor={ref.current}
            track={track.name}
            mode={mode}
            onClose={closeMenu}
            onChoose={(next) => {
              closeMenu();
              if (next !== mode) choose(next);
            }}
          />
        </Overlay>
      ) : null}
    </>
  );
}

function MonitorMenu({ anchor, track, mode, onClose, onChoose }: { anchor: HTMLElement | null; track: string; mode: MonitorMode; onClose: () => void; onChoose: (mode: MonitorMode) => void }) {
  const popup = usePopupAt(anchor, onClose, '[aria-checked="true"]');
  return <MonitorMenuView track={track} mode={mode} onChoose={onChoose} popup={popup} />;
}

// The monitoring latency row (m5c-ui-record-path): the mockup's .mini, the
// figure while the track monitors, else its box kept (the same words, so the
// same line) with nothing to see or press. The mockup's <a> is a <button>
// here, so the keyboard reaches it; on an engine without Studio Setup
// (`onAdjust` absent) the row is the figure alone.
export function MonitorLatencyView({ text, onAdjust }: { readonly text: string | null; readonly onAdjust?: () => void }) {
  const t = useT();
  if (text === null) {
    return (
      <div className="mini monitor-latency" data-testid="monitor-latency" aria-hidden="true" style={{ visibility: 'hidden' }}>
        <span>
          {t('monitor.latency')} <b className="num">{t('status.latencyValue', { ms: '0.0' })}</b>
        </span>
        {onAdjust ? <span>{t('monitor.adjustBuffer')}</span> : null}
      </div>
    );
  }
  return (
    <div className="mini monitor-latency" data-testid="monitor-latency">
      <span title={t('monitor.latency.hint')}>
        {t('monitor.latency')} <b className="num">{text}</b>
      </span>
      {onAdjust ? (
        <button type="button" onClick={onAdjust}>
          {t('monitor.adjustBuffer')}
        </button>
      ) : null}
    </div>
  );
}

export function MonitorLatencyRow({ host, track }: { host: RecordHost; track: TrackEntity }) {
  const t = useT();
  const armed = useRecordValue(host, (c) => c.isArmed(track.id), false);
  const frames = useRecordValue<number | null>(host, (c) => c.status.getSnapshot()?.monitorRoundTripFrames ?? null, null);
  const rate = useRecordValue<number>(host, (c) => c.snapshot()?.root?.sampleRate ?? c.status.getSnapshot()?.device?.sampleRate ?? 0, 0);
  return <MonitorLatencyView text={monitorLatency(frames, rate, isMonitoring(monitorOf(track), armed), t)} onAdjust={host.onStudioSetup} />;
}

// What the In row names (the Inspector's Routing summary, m5c-ui-channel-
// inspector): the track's input as the picker writes it, "Not set" while no
// input is open, "No input" for none.
export function useInputName(host: RecordHost, track: TrackEntity): string {
  const t = useT();
  const open = useRecordValue<number | null>(host, (c) => c.openChannels(), null);
  const naming = useNaming(open);
  if (open === null) return t('io.unset');
  const current = portOfKey(portKey(track.input));
  return current ? portName(current, naming, t) : t('input.none');
}

export function InputRow({ host, track }: { host: RecordHost; track: TrackEntity }) {
  const t = useT();
  const can = useCapabilities();
  const open = useRecordValue<number | null>(host, (c) => c.openChannels(), null);
  const armed = useRecordValue(host, (c) => c.isArmed(track.id), false);
  const guard = useEditGuard();
  const block = useRecordValue<InputBlock | null>(host, (c) => c.inputBlock(track.id), null);
  const recording = block === 'recording';
  const committing = block === 'committing';
  const current = portOfKey(portKey(track.input));
  const studio = studioSetupAvailable(can);
  if (open === null) {
    // No input open (m5c-ui-io-names): Studio Setup, and the track's setting kept and named.
    return (
      <>
        <div className="irow" data-testid="inspector-in-row">
          <span>{t('input.label')}</span>
          {studio ? (
            <button type="button" className="pick unset" data-testid="inspector-input" aria-label={t('input.select', { track: track.name })} onClick={() => host.onStudioSetup?.()}>
              <span className="nm">{t('io.unset')}</span>
              <Icon name="chevRight" small />
            </button>
          ) : (
            <span className="pick unset" data-testid="inspector-input">
              <span className="nm">{t('io.unset')}</span>
            </span>
          )}
        </div>
        {current ? (
          <div className="mini io-set-to">
            <span>{t('io.setTo', { input: portName(current, { open: null, driver: null }, t) })}</span>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <>
      <div className="irow" data-testid="inspector-in-row">
        <span>{t('input.label')}</span>
        <InputPicker
          id={`inspector-input-${track.id}`}
          kind="pick"
          testId="inspector-input"
          label={t('input.select', { track: track.name })}
          width={track.channels === 2 ? 2 : 1}
          current={current}
          open={open}
          disabled={recording || guard !== null}
          ariaDisabled={committing && guard === null}
          title={recording ? t('input.reason.recording') : (guard ?? (committing ? t('input.reason.committing') : undefined))}
          onStudioSetup={studio ? () => host.onStudioSetup?.() : null}
          onChoose={(port) => host.controller.setInput(track.id, port)}
        />
      </div>
      <InputLevelRow trackId={track.id} armed={armed && current !== null} />
    </>
  );
}

// The figure is the level row's <small>, the bar's sibling before it.
const figureOf = (root: HTMLElement): HTMLElement | null => (root.previousElementSibling as HTMLElement | null) ?? null;

// The level under In (record-path's .irow.meter): the armed track's own
// input:<trackId> meter with its dB figure; idle while the track is not armed.
// It reads the meter the armed track already has, and asks for nothing.
function InputLevelRow({ trackId, armed }: { trackId: string; armed: boolean }) {
  return (
    <div className="irow meter" data-testid="inspector-input-level">
      <small />
      <Level meter={armed ? `input:${trackId}` : null} figure={figureOf} />
    </div>
  );
}

// What Record will do (model/record-line.ts) as one primitive for
// useSyncExternalStore: the lead and the options with a NUL between them, or
// '' while no option is on. Re-read when the engine's state or the document
// (the locators, the tempo map) changes.
const PARTS_SEPARATOR = '\u0000';

function recordLineKey(client: SessionClient, loopClick: LoopClickController, t: T): string {
  const snapshot = client.model.getSnapshot();
  const parts = recordLineParts(loopClick.state.getSnapshot(), rangeOf(snapshot?.locators), snapshot?.root?.tempo ?? [], snapshot?.root?.sampleRate ?? DEFAULT_RATE, t);
  return parts ? `${parts.lead}${PARTS_SEPARATOR}${parts.options}` : '';
}

export function useRecordLine(client: SessionClient, loopClick: LoopClickController): RecordLineParts | null {
  const t = useT();
  const read = () => recordLineKey(client, loopClick, t);
  const key = useSyncExternalStore(
    (listener) => {
      const offs = [loopClick.state.subscribe(listener), client.model.subscribe(listener)];
      return () => {
        for (const off of offs) off();
      };
    },
    read,
    read,
  );
  if (key === '') return null;
  const at = key.indexOf(PARTS_SEPARATOR);
  return { lead: key.slice(0, at), options: key.slice(at + 1) };
}

// The line under the top bar (m5c-ui-transport): text with role=status, the
// lead in the secondary text colour and the options in a <b>; nothing while
// no option is on, so .shell-banner stays empty and takes no row.
export function RecordLine({ client, loopClick }: { client: SessionClient; loopClick: LoopClickController }) {
  const parts = useRecordLine(client, loopClick);
  if (!parts) return null;
  return (
    <div className="record-line" data-testid="record-line" role="status">
      {parts.lead}
      <b>{parts.options}</b>
    </div>
  );
}

export interface RecordButtonProps {
  readonly host: RecordHost;
  readonly client: SessionClient;
  readonly loopClick: LoopClickController;
}

export function RecordButton({ host, client, loopClick }: RecordButtonProps) {
  const t = useT();
  const recording = useRecordValue(host, (c) => c.recording(), false);
  const read = useRecordValue<RecordBlock | null>(host, (c) => c.recordBlock(), null);
  // The edit guard holds a start, never a stop (10.11, 22).
  const guard = useEditGuard();
  const block: RecordBlock | null = guard !== null && !recording && read !== 'disconnected' ? 'guard' : read;
  const line = useRecordLine(client, loopClick);
  const [panel, setPanel] = useState<{ x: number; y: number } | null>(null);
  const label = t('transport.record');
  const gates = loopClick.recordOptionGates();
  const hasOptions = gates.punch || gates.preroll || gates.countIn;
  // Its key from the preset (m5b-ui-keymap: tipWithKey), then what it will do.
  const tip = tipWithKey(t, label, 'transport.record');
  const card = recordCase(block) !== null;
  const expanded = useCardOpenAt(host, (at) => at.button === 'record');
  let title = `${tip}\n${line ? `${line.lead}${line.options}` : recordIdle(t)}`;
  let onClick: (element: HTMLElement) => void = () => void host.controller.toggleRecord();
  let disabled: Record<string, unknown> = {};
  if (block === 'disconnected') {
    title = t('error.disconnected');
    disabled = { disabled: true };
  } else if (block) {
    // The card of its case says what to do (no Studio Setup hint: its action opens it).
    title = t(RECORD_REASONS[block]);
    onClick = card ? (element) => toggleCard(host, { button: 'record' }, expanded, element) : () => undefined;
    disabled = { 'aria-disabled': 'true', ...(card ? { 'aria-expanded': expanded } : {}) };
  }
  const openAt = (x: number, y: number) => {
    if (hasOptions) setPanel({ x, y });
  };
  return (
    <>
      <button
        type="button"
        className="tbtn rec"
        data-testid="transport-record"
        data-part="transport-record"
        aria-pressed={recording}
        aria-label={label}
        aria-haspopup={hasOptions || card ? 'dialog' : undefined}
        title={title}
        {...disabled}
        onClick={(event) => onClick(event.currentTarget)}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          openAt(event.clientX, event.clientY);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          openAt(box.left, box.bottom);
        }}
      >
        <Icon name="rec" />
      </button>
      {panel ? (
        <Overlay>
          <RecordOptions loopClick={loopClick} x={panel.x} y={panel.y} onClose={() => setPanel(null)} />
        </Overlay>
      ) : null}
    </>
  );
}

export interface RecordOptionsProps {
  readonly loopClick: LoopClickController;
  readonly x: number;
  readonly y: number;
  readonly onClose: () => void;
}

function BarsField({ testId, label, bars, disabled, onChoose, className }: { testId: string; label: string; bars: number; disabled: boolean; onChoose: (bars: number) => void; className: string }) {
  const [text, setText] = useState(String(bars));
  useEffect(() => setText(String(bars)), [bars]);
  const commit = (value: string) => {
    const n = Number(value);
    if (value.trim() === '' || !Number.isFinite(n)) {
      setText(String(bars));
      return;
    }
    const next = clampBars(n);
    setText(String(next));
    if (next !== bars) onChoose(next);
  };
  return (
    <input
      type="number"
      className={className}
      data-testid={testId}
      aria-label={label}
      min={MIN_BARS}
      max={MAX_BARS}
      step={1}
      value={text}
      disabled={disabled}
      onChange={(event) => setText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(event.currentTarget.value);
        }
      }}
      onBlur={(event) => commit(event.currentTarget.value)}
      onPointerUp={(event) => commit(event.currentTarget.value)}
    />
  );
}

export function RecordOptions({ loopClick, x, y, onClose }: RecordOptionsProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const state = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot(),
    () => loopClick.state.getSnapshot(),
  );
  const gates = loopClick.recordOptionGates();
  const ready = loopClick.deviceReady();
  const [at, setAt] = useState({ x, y });
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input')?.focus();
    // Inside the window.
    const box = ref.current?.getBoundingClientRect();
    if (box) setAt({ x: Math.max(0, Math.min(x, window.innerWidth - box.width)), y: Math.max(0, Math.min(y, window.innerHeight - box.height)) });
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
  }, [onClose, x, y]);
  const punch = state?.punch ?? null;
  const preroll = state?.preroll ?? null;
  const countIn = state?.countIn ?? null;
  return (
    <div className="record-options" data-testid="record-options" role="dialog" aria-label={t('record.options')} style={{ left: at.x, top: at.y }} ref={ref}>
      {gates.punch && punch ? (
        <>
          <label className="record-option">
            <input type="checkbox" data-testid="record-option-punch-in" checked={punch.in} disabled={!ready} onChange={(event) => void loopClick.setPunch(event.currentTarget.checked, punch.out)} />
            {t('record.option.punchIn')}
          </label>
          <label className="record-option">
            <input type="checkbox" data-testid="record-option-punch-out" checked={punch.out} disabled={!ready} onChange={(event) => void loopClick.setPunch(punch.in, event.currentTarget.checked)} />
            {t('record.option.punchOut')}
          </label>
        </>
      ) : null}
      {gates.preroll && preroll ? (
        <div className="record-option">
          <label className="record-option">
            <input type="checkbox" data-testid="record-option-preroll" checked={preroll.enabled} disabled={!ready} onChange={(event) => void loopClick.setPreroll(event.currentTarget.checked)} />
            {t('record.option.preroll')}
          </label>
          <BarsField className="record-bars" testId="record-option-preroll-bars" label={t('record.option.prerollBars')} bars={preroll.bars} disabled={!ready} onChoose={(bars) => void loopClick.setPrerollBars(bars)} />
          <span className="record-bars-unit">{t('record.option.barsUnit')}</span>
        </div>
      ) : null}
      {gates.countIn && countIn ? (
        <div className="record-option">
          <label className="record-option">
            <input type="checkbox" data-testid="record-option-count-in" checked={countIn.enabled} disabled={!ready} onChange={(event) => void loopClick.setCountIn(event.currentTarget.checked)} />
            {t('record.option.countIn')}
          </label>
          <BarsField className="record-bars" testId="record-option-count-in-bars" label={t('record.option.countInBars')} bars={countIn.bars} disabled={!ready} onChoose={(bars) => void loopClick.setCountInBars(bars)} />
          <span className="record-bars-unit">{t('record.option.barsUnit')}</span>
        </div>
      ) : null}
    </div>
  );
}

// The question a pending take's Discard asks: Cancel (the default, Escape's
// answer) and Discard take, which cannot be undone.
function discardTakeButtons(t: T, on: { onDiscard: () => void; onCancel: () => void }): AskButton[] {
  return [
    { label: t('pending.ask.cancel'), kind: 'primary', safe: true, escape: true, run: on.onCancel },
    { label: t('pending.ask.discard'), kind: 'danger', unsafe: true, run: on.onDiscard },
  ];
}

export interface DiscardTakeViewProps {
  readonly track: string;
  readonly onDiscard: () => void;
  readonly onCancel: () => void;
  // Absent: the markup alone (tests); else the modal question, open or not.
  readonly open?: boolean;
}

export function DiscardTakeView({ track, onDiscard, onCancel, open }: DiscardTakeViewProps) {
  const t = useT();
  const props = { testId: 'discard-take', title: t('pending.ask.title', { track }), body: t('pending.ask.body'), buttons: discardTakeButtons(t, { onDiscard, onCancel }) };
  return open === undefined ? <AskDialogView {...props} /> : <AskDialog open={open} {...props} />;
}

export interface PendingTakesProps {
  readonly controller: RecordController;
  readonly client: SessionClient;
}

const DEFAULT_RATE = 48000;

// The pending takes (a crash left them): Keep and Discard per take. Closed
// with Decide later (or Escape) until the next connection lists them again.
export function PendingTakes({ controller, client }: PendingTakesProps) {
  const t = useT();
  // Keep commits onto main: the edit guard holds it; Discard moves the files to the trash and stays.
  const guard = useEditGuard();
  const ref = useRef<HTMLDialogElement | null>(null);
  const read = () => controller.pendingTakes().map((take) => take.takeId).join(' ');
  const ids = useSyncExternalStore((listener) => controller.subscribePending(listener), read, read);
  const connections = useSyncExternalStore((listener) => client.subscribe(listener), () => client.getState().connections, () => client.getState().connections);
  const [later, setLater] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The take whose Discard is being asked about.
  const [asking, setAsking] = useState<string | null>(null);
  const takes: readonly PendingTake[] = ids ? controller.pendingTakes() : [];
  const open = takes.length > 0 && later !== connections;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  if (takes.length === 0) return null;
  const snapshot = client.model.getSnapshot();
  const name = (trackId: string | null) => {
    const track = trackId ? (snapshot?.entities[`track:${trackId}`] as TrackEntity | undefined) : undefined;
    return track?.name ?? t('pending.unknownTrack');
  };
  const position = (frame: string | null) =>
    frame === null ? t('pending.noAudio') : formatPosition(frame, snapshot?.root?.tempo ?? [], snapshot?.root?.sampleRate ?? DEFAULT_RATE, 'bars');
  const decide = async (takeId: string, accept: boolean) => {
    setBusy(takeId);
    await controller.recoverTake(takeId, accept);
    setBusy(null);
  };
  const asked = asking === null ? undefined : takes.find((take) => take.takeId === asking);
  return (
    <>
      <dialog
        ref={ref}
        className="pending-takes"
        data-testid="pending-takes"
        aria-labelledby="pending-takes-title"
        onCancel={(event) => {
          event.preventDefault();
          setLater(connections);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <h2 id="pending-takes-title" className="pending-takes-title">
          {t('pending.title')}
        </h2>
        <p className="pending-takes-intro">{t('pending.intro')}</p>
        <ul className="pending-takes-list">
          {takes.map((take) => (
            <li key={take.takeId} className="pending-take" data-testid={`pending-take-${take.takeId}`}>
              <span className="pending-take-name">{t('pending.take', { track: name(take.trackId), position: position(take.startFrame) })}</span>
              <button type="button" data-testid={`pending-take-keep-${take.takeId}`} aria-label={t('pending.keepLabel', { track: name(take.trackId) })} disabled={busy !== null || take.startFrame === null || guard !== null} title={guard ?? undefined} onClick={() => void decide(take.takeId, true)}>
                {t('pending.keep')}
              </button>
              <button type="button" className="danger" data-testid={`pending-take-discard-${take.takeId}`} aria-label={t('pending.discardLabel', { track: name(take.trackId) })} disabled={busy !== null} onClick={() => setAsking(take.takeId)}>
                {t('pending.discard')}
              </button>
            </li>
          ))}
        </ul>
        <div className="pending-takes-buttons">
          <button type="button" data-testid="pending-takes-later" onClick={() => setLater(connections)}>
            {t('pending.later')}
          </button>
        </div>
      </dialog>
      <DiscardTakeView
        open={open && asked !== undefined}
        track={asked ? name(asked.trackId) : ''}
        onCancel={() => setAsking(null)}
        onDiscard={() => {
          setAsking(null);
          if (asked) void decide(asked.takeId, false);
        }}
      />
    </>
  );
}

// The bar count of count-in or pre-roll (a toggle's caret, right-click or menu
// key; transport-a-state2): its switch, the panel's bar field (1 to 8) and a
// line on what it does, in the mockup's .pop. Escape or a press outside
// closes it.
export interface RecordBarsPopoverProps {
  readonly loopClick: LoopClickController;
  readonly which: 'countIn' | 'preroll';
  readonly x: number;
  readonly y: number;
  readonly onClose: () => void;
}

export function RecordBarsPopover({ loopClick, which, x, y, onClose }: RecordBarsPopoverProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const option = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot()?.[which] ?? null,
    () => loopClick.state.getSnapshot()?.[which] ?? null,
  );
  const ready = loopClick.deviceReady();
  const [at, setAt] = useState({ x, y });
  usePopupDismiss(ref, x, y, setAt, onClose, 'input.input');
  const countIn = which === 'countIn';
  const name = t(countIn ? 'record.option.countIn' : 'record.option.preroll');
  // bars() of transport-a: .frow with the switch and its name, then the
  // field and "bars"; the hint under them.
  return (
    <div className="pop record-bars-pop" data-testid="record-bars-pop" role="dialog" aria-label={name} style={{ left: at.x, top: at.y }} ref={ref}>
      {option ? (
        <div className="frow">
          <label>
            <input
              type="checkbox"
              data-testid="record-bars-enabled"
              checked={option.enabled}
              disabled={!ready}
              onChange={(event) => void (countIn ? loopClick.setCountIn(event.currentTarget.checked) : loopClick.setPreroll(event.currentTarget.checked))}
            />
            {name}
          </label>
          <span>
            <BarsField className="input mono" testId="record-bars-input" label={t(countIn ? 'record.option.countInBars' : 'record.option.prerollBars')} bars={option.bars} disabled={!ready} onChoose={(bars) => void (countIn ? loopClick.setCountInBars(bars) : loopClick.setPrerollBars(bars))} />
            <span className="hint">{t('record.option.barsUnit')}</span>
          </span>
        </div>
      ) : null}
      <div className="hint">{t(countIn ? 'record.toggle.countInHint' : 'record.toggle.prerollHint')}</div>
    </div>
  );
}

// Escape and a press outside close a popup; it opens with the focus in its
// first field (`focus`, else its first input) and inside the window.
function usePopupDismiss(
  ref: { readonly current: HTMLDivElement | null },
  x: number,
  y: number,
  setAt: (at: { x: number; y: number }) => void,
  onClose: () => void,
  focus = 'input',
): void {
  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>(focus) ?? ref.current?.querySelector<HTMLElement>('input'))?.focus();
    const box = ref.current?.getBoundingClientRect();
    if (box) setAt({ x: Math.max(0, Math.min(x, window.innerWidth - box.width)), y: Math.max(0, Math.min(y, window.innerHeight - box.height)) });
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
  }, [ref, x, y, setAt, onClose, focus]);
}

export interface RecordTogglesProps {
  readonly loopClick: LoopClickController;
  // The transport's button for a label and an action (transportButton): its
  // title and click while a device runs, the reason (and Studio Setup) without.
  readonly button: (label: string, action: () => void, tip: string) => TransportButtonProps;
}

type BarsWhich = 'countIn' | 'preroll';

export const isMenuKey = (event: KeyboardEvent<HTMLElement>) => event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);

export function RecordToggles({ loopClick, button }: RecordTogglesProps) {
  const t = useT();
  const state = useSyncExternalStore(
    (listener) => loopClick.state.subscribe(listener),
    () => loopClick.state.getSnapshot(),
    () => loopClick.state.getSnapshot(),
  );
  const [bars, setBars] = useState<{ which: BarsWhich; x: number; y: number } | null>(null);
  const [panel, setPanel] = useState<{ x: number; y: number } | null>(null);
  const closeBars = useCallback(() => setBars(null), []);
  const closePanel = useCallback(() => setPanel(null), []);
  const gates = loopClick.recordOptionGates();
  if (!gates.punch && !gates.preroll && !gates.countIn) return null;
  const below = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    return { x: box.left, y: box.bottom };
  };
  const wide = (which: BarsWhich, testId: string, option: BarsOption | null | undefined, toggle: () => void) => {
    const count = option?.bars ?? MIN_BARS;
    const on = option?.enabled ?? false;
    const countIn = which === 'countIn';
    const name = t(countIn ? 'record.toggle.countInName' : 'record.toggle.prerollName', { bars: count });
    const props = button(name, toggle, name);
    const open = (el: HTMLElement) => setBars({ which, ...below(el) });
    return (
      <button
        type="button"
        className={`tbtn wide record-toggle${on ? ' lit' : ''}`}
        data-testid={testId}
        aria-pressed={on}
        {...props}
        disabled={props.disabled || !option}
        aria-label={name}
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          if ((event.target as Element).closest('.caret') && option && !props['aria-disabled']) open(event.currentTarget);
          else props.onClick();
        }}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          if (option && !props['aria-disabled']) open(event.currentTarget);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (!isMenuKey(event) || !option) return;
          event.preventDefault();
          open(event.currentTarget);
        }}
      >
        {t(countIn ? 'record.toggle.countIn' : 'record.toggle.preroll', { bars: String(count) })}
        <i className="caret" aria-hidden="true" />
      </button>
    );
  };
  const punch = state?.punch ?? null;
  const punchToggle = (end: 'in' | 'out') => {
    const on = punch?.[end] ?? false;
    const label = t(end === 'in' ? 'record.toggle.punchIn' : 'record.toggle.punchOut');
    const props = button(label, () => void (end === 'in' ? loopClick.togglePunchIn() : loopClick.togglePunchOut()), tipWithKey(t, label, end === 'in' ? 'transport.punchIn' : 'transport.punchOut'));
    const testId = end === 'in' ? 'record-toggle-punch-in' : 'record-toggle-punch-out';
    return (
      <button
        type="button"
        className={`tbtn record-toggle${on ? ' reclit' : ''}`}
        data-testid={testId}
        aria-pressed={on}
        {...props}
        disabled={props.disabled || !punch}
        aria-label={t(end === 'in' ? 'record.option.punchIn' : 'record.option.punchOut')}
      >
        <Icon name={end === 'in' ? 'punchin' : 'punchout'} />
      </button>
    );
  };
  const count = optionsCount(state);
  const all = count === 0 ? t('record.options') : t('record.optionsCount', { count });
  return (
    <>
      {gates.countIn ? wide('countIn', 'record-toggle-count-in', state?.countIn, () => void loopClick.setCountIn(!(state?.countIn?.enabled ?? false))) : null}
      {gates.preroll ? wide('preroll', 'record-toggle-preroll', state?.preroll, () => void loopClick.setPreroll(!(state?.preroll?.enabled ?? false))) : null}
      {gates.punch ? punchToggle('in') : null}
      {gates.punch ? punchToggle('out') : null}
      <button
        type="button"
        className="tbtn wide record-options-all"
        data-testid="record-options-button"
        aria-haspopup="dialog"
        title={all}
        aria-label={all}
        onClick={(event: MouseEvent<HTMLButtonElement>) => setPanel(below(event.currentTarget))}
      >
        {t('record.options')}
        {count > 0 ? <span className="rec-count">{count}</span> : null}
        <Icon name="chev" small />
      </button>
      {bars ? (
        <Overlay>
          <RecordBarsPopover loopClick={loopClick} which={bars.which} x={bars.x} y={bars.y} onClose={closeBars} />
        </Overlay>
      ) : null}
      {panel ? (
        <Overlay>
          <RecordOptions loopClick={loopClick} x={panel.x} y={panel.y} onClose={closePanel} />
        </Overlay>
      ) : null}
    </>
  );
}

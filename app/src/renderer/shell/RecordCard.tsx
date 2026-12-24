// The record path's popups (m5c-ui-record-path; UI redesign 11.1, "From
// plugged in to recording"; the UX review's audio-setup mockup, record-path):
//
// - RecordCardView: a blocked Record's or record enable's card, the shared
//   .pop with role=dialog holding the title (b.t), one sentence (p) and one
//   action (div.acts > button.btn0.strong), labelled by its title and
//   described by its sentence. The input card holds instead the open
//   input's ports as a listbox of [role=option] rows (span.pn, then the
//   name), one tab stop that the arrows move (listKey); under the edit guard
//   the rows are aria-disabled with the guard's reason (UI redesign 3.0) and
//   choose nothing. A card without an action (no Studio Setup on this
//   engine) is its title and sentence, and takes the focus itself.
// - NoticeCardView: the feedback notice at the monitor button, Got it
//   (strong) and Don't remind again (quiet).
// - MonitorMenuView: the monitor button's menu, the shared .pop.menu with the
//   shared .mh "Monitor <track>" (the mockup's .gh) and three .mi
//   menuitemradio items, Off, Auto with its sentence and Always input.
// - RecordCardLayer: the one card RecordCards holds, in an Overlay under its
//   button (cardPlace), kept inside the window; it opens with the focus on
//   its action and Escape or a press outside closes it with the focus back
//   on the button. Keys pressed in it stay in it (the window's key commands
//   do not see them). A card whose case no longer holds closes.
//
// Their rules are shell.css's under .record-card and .monitor-menu.

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { useT } from '../i18n/t';
import { useEditGuard } from '../plans/heard-context';
import type { TrackEntity } from '../model/document';
import { armCase, recordCase, type MonitorMode } from '../model/record';
import { armCard, recordCard, type CardContext, type CardOption, type RecordCardModel } from '../model/record-card';
import { inputLevelsAvailable } from '../model/input-levels';
import type { PortNaming } from '../model/io-names';
import { CapabilitiesContext } from './Capable';
import { useIoView, useLevelsWhile } from './io-context';
import { Level } from './Level';
import { Overlay } from './Overlay';
import { useRecordHost, type CardAt, type OpenCard, type RecordHost } from './record-context';

// Where a popup stands in the window (usePopupAt), when it is open in the app.
export interface PopupPlace {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly style: CSSProperties;
}

// Keys pressed in a popup stay in it: the window's key commands (Space, R ...) do not see them.
const keepKeys = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

const placed = (popup: PopupPlace | undefined) => (popup ? { ref: popup.ref, style: popup.style, onKeyDown: keepKeys } : {});

// A key in a list of `count` rows at `index`: the row to move to, 'choose', 'close', or null for a key it does not take.
export function listKey(key: string, index: number, count: number): number | 'choose' | 'close' | null {
  switch (key) {
    case 'ArrowDown':
      return Math.min(index + 1, count - 1);
    case 'ArrowUp':
      return Math.max(index - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    case 'Enter':
    case ' ':
      return 'choose';
    case 'Escape':
      return 'close';
    default:
      return null;
  }
}

function OptionList({ label, options, blocked, levels, onChoose }: { label: string; options: readonly CardOption[]; blocked: string | null; levels: boolean; onChoose: (option: CardOption) => void }) {
  const [at, setAt] = useState(0);
  // m5c-ui-io-names: the levels are asked for while the card shows them.
  useLevelsWhile(levels);
  const choose = (option: CardOption) => {
    if (blocked === null) onChoose(option);
  };
  const rows = useRef<Array<HTMLDivElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = listKey(event.key, at, options.length);
    if (next === null || next === 'close') return;
    event.preventDefault();
    if (next === 'choose') {
      const option = options[at];
      if (option) choose(option);
      return;
    }
    setAt(next);
    rows.current[next]?.focus();
  };
  return (
    <div className="menu" role="listbox" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((option, i) => (
        <div
          key={`${option.port.channels}-${option.port.port}`}
          role="option"
          aria-selected={i === at}
          tabIndex={i === at ? 0 : -1}
          data-testid={`record-card-option-${option.port.channels === 2 ? 's' : 'm'}${option.port.port}`}
          ref={(el) => {
            rows.current[i] = el;
          }}
          {...(blocked !== null ? { 'aria-disabled': true, title: blocked } : {})}
          onFocus={() => setAt(i)}
          onClick={() => choose(option)}
        >
          <span className="pn">{option.number}</span>
          <span>{option.label}</span>
          {levels ? <Level meter={option.ref} pair={option.pair} two={option.port.channels === 2} /> : null}
        </div>
      ))}
    </div>
  );
}

export interface RecordCardViewProps {
  readonly card: RecordCardModel;
  readonly onAction: () => void;
  readonly onChoose: (option: CardOption) => void;
  // The edit guard's reason while it holds the input card's choice, or null.
  readonly blocked?: string | null;
  readonly popup?: PopupPlace;
  // features.inputMeters: each option's level (m5c-ui-io-names).
  readonly levels?: boolean;
}

export function RecordCardView({ card, onAction, onChoose, blocked = null, popup, levels = true }: RecordCardViewProps) {
  const id = useId();
  const { action } = card;
  return (
    <div className="pop record-card" data-testid="record-card" role="dialog" aria-labelledby={`${id}t`} aria-describedby={`${id}p`} {...(action === null ? { tabIndex: -1 } : {})} {...placed(popup)}>
      <b className="t" id={`${id}t`}>
        {card.title}
      </b>
      <p id={`${id}p`}>{card.text}</p>
      {action === null ? null : action.kind === 'input' ? (
        <OptionList label={action.label} options={action.options} blocked={blocked} levels={levels} onChoose={onChoose} />
      ) : (
        <div className="acts">
          <button type="button" className="btn0 strong" data-testid="record-card-action" onClick={onAction}>
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
}

export interface NoticeCardViewProps {
  readonly track: string;
  readonly onOk: () => void;
  readonly onNever: () => void;
  readonly popup?: PopupPlace;
}

export function NoticeCardView({ track, onOk, onNever, popup }: NoticeCardViewProps) {
  const t = useT();
  const id = useId();
  return (
    <div className="pop record-card" data-testid="monitor-notice" role="dialog" aria-labelledby={`${id}t`} aria-describedby={`${id}p`} {...placed(popup)}>
      <b className="t" id={`${id}t`}>
        {t('monitor.notice.title', { track })}
      </b>
      <p id={`${id}p`}>{t('monitor.notice.text')}</p>
      <div className="acts">
        <button type="button" className="btn0 strong" data-testid="monitor-notice-ok" onClick={onOk}>
          {t('monitor.notice.ok')}
        </button>
        <button type="button" className="btn0 quiet" data-testid="monitor-notice-never" onClick={onNever}>
          {t('monitor.notice.never')}
        </button>
      </div>
    </div>
  );
}

export interface MonitorMenuViewProps {
  readonly track: string;
  readonly mode: MonitorMode;
  readonly onChoose: (mode: MonitorMode) => void;
  readonly popup?: PopupPlace;
}

const MODES: ReadonlyArray<{ readonly mode: MonitorMode; readonly key: 'monitor.menu.off' | 'monitor.menu.auto' | 'monitor.menu.always' }> = [
  { mode: 'off', key: 'monitor.menu.off' },
  { mode: 'auto', key: 'monitor.menu.auto' },
  { mode: 'input', key: 'monitor.menu.always' },
];

export function MonitorMenuView({ track, mode, onChoose, popup }: MonitorMenuViewProps) {
  const t = useT();
  const head = t('monitor.label', { track });
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (popup) event.stopPropagation();
    const index = items.current.findIndex((el) => el !== null && el === document.activeElement);
    const next = listKey(event.key, Math.max(index, 0), MODES.length);
    if (typeof next !== 'number') return;
    event.preventDefault();
    items.current[next]?.focus();
  };
  return (
    <div className="pop menu monitor-menu" data-testid="monitor-menu" role="menu" aria-label={head} {...placed(popup)} onKeyDown={onKeyDown}>
      <div className="mh">{head}</div>
      {MODES.map((item, i) => (
        <button
          key={item.mode}
          type="button"
          className={`mi${item.mode === mode ? ' chk' : ''}`}
          role="menuitemradio"
          aria-checked={item.mode === mode}
          data-testid={`monitor-menu-${item.mode}`}
          tabIndex={item.mode === mode ? 0 : -1}
          ref={(el) => {
            items.current[i] = el;
          }}
          onClick={() => onChoose(item.mode)}
        >
          <span>{t(item.key)}</span>
          {item.mode === 'auto' ? <span className="sub">{t('monitor.menu.autoHint')}</span> : null}
        </button>
      ))}
    </div>
  );
}

// Where a card goes: under its button, inside the window (above the button
// when there is no room under it; from the top left corner when it is larger
// than the window).
export function cardPlace(button: { left: number; top: number; bottom: number }, card: { width: number; height: number }, view: { width: number; height: number }, gap: number): { left: number; top: number } {
  const left = Math.max(0, Math.min(button.left, view.width - card.width));
  let top = button.bottom + gap;
  if (top + card.height > view.height) top = button.top - gap - card.height;
  return { left, top: Math.max(0, Math.min(top, view.height - card.height)) };
}

// The gap between a button and its card: --space (4 px at 100 %), read from the page.
function gapOf(el: HTMLElement): number {
  const value = parseFloat(getComputedStyle(el).getPropertyValue('--space'));
  return Number.isFinite(value) ? value : 4;
}

const shown = (el: HTMLElement | null): el is HTMLElement => el !== null && el.isConnected && el.getClientRects().length > 0;

// The button a card opened at: the one pressed, else found by its part.
export function anchorOf(at: CardAt, element: HTMLElement | null): HTMLElement | null {
  if (shown(element)) return element;
  const query = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).find(shown) ?? null;
  if (at.button === 'record') return query('[data-testid="transport-record"]');
  if (at.button === 'monitor') return query('[data-part="inspector-monitor"]');
  const id = CSS.escape(at.trackId);
  return query(`[data-part="inspector-record"][data-record-of="${id}"]`) ?? query(`[data-testid="track-record-${id}"]`) ?? query(`[data-testid="strip-record-${id}"]`);
}

// A popup at a button: placed under it, `focus` focused, closed by Escape or
// a press outside it (not on the button, whose own click toggles it).
export function usePopupAt(anchor: HTMLElement | null, onClose: () => void, focus: string): PopupPlace {
  const ref = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const box = anchor.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    setPlace(cardPlace({ left: box.left, top: box.top, bottom: box.bottom }, { width: own.width, height: own.height }, { width: window.innerWidth, height: window.innerHeight }, gapOf(el)));
  }, [anchor]);
  // Focused once placed: a control under visibility: hidden takes no focus.
  const ready = place !== null || !anchor;
  useEffect(() => {
    if (!ready) return;
    (ref.current?.querySelector<HTMLElement>(focus) ?? ref.current?.querySelector<HTMLElement>('button, [tabindex="0"]') ?? ref.current)?.focus();
  }, [ready, focus]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ref.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [anchor, onClose]);
  return { ref, style: place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: 'hidden' } };
}

function contextOf(host: RecordHost, t: CardContext['t'], naming?: PortNaming): CardContext {
  return {
    ...(naming ? { naming } : {}),
    t,
    snapshot: host.controller.snapshot(),
    selectedTrack: host.selectedTrack?.() ?? null,
    device: host.deviceName?.() ?? null,
    open: host.controller.openChannels(),
    studioSetup: host.onStudioSetup !== undefined,
  };
}

// The card's model where it is open, or null once its case no longer holds.
function modelOf(host: RecordHost, at: CardAt, t: CardContext['t'], naming?: PortNaming): RecordCardModel | null {
  const controller = host.controller;
  if (at.button === 'record') {
    const block = controller.recordBlock();
    return recordCase(block) ? recordCard(block, contextOf(host, t)) : null;
  }
  if (at.button === 'arm') {
    const block = controller.armBlock(at.trackId);
    return armCase(block) ? armCard(block, at.trackId, contextOf(host, t, naming)) : null;
  }
  return null;
}

function trackOf(host: RecordHost, trackId: string): TrackEntity | null {
  return (host.controller.snapshot()?.entities[`track:${trackId}`] as TrackEntity | undefined) ?? null;
}

const noSubscribe = () => () => undefined;
const noCard = () => null;

export function RecordCardLayer() {
  const host = useRecordHost();
  const cards = host?.cards;
  const open = useSyncExternalStore(cards ? cards.subscribe : noSubscribe, cards ? cards.getSnapshot : noCard, cards ? cards.getSnapshot : noCard);
  if (!host || !open) return null;
  return <OpenCardView key={`${open.kind}:${JSON.stringify(open.at)}`} host={host} open={open} />;
}

function OpenCardView({ host, open }: { host: RecordHost; open: OpenCard }) {
  const t = useT();
  const cards = host.cards!;
  const guard = useEditGuard();
  const levels = inputLevelsAvailable(useContext(CapabilitiesContext));
  const view = useIoView();
  const naming: PortNaming | undefined = view.inputCount === null ? undefined : { open: view.inputCount, driver: view.inputNames, side: view.inputs };
  const anchor = anchorOf(open.at, open.element);
  // The model as a primitive: re-read whenever the record state, engine.status, the connection or the document changes.
  const key = useSyncExternalStore(
    (listener) => {
      const offs = [host.controller.subscribe(listener), host.controller.subscribeModel(listener)];
      return () => offs.forEach((off) => off());
    },
    () => {
      if (open.kind === 'notice') {
        const track = open.at.button === 'monitor' ? trackOf(host, open.at.trackId) : null;
        return track ? JSON.stringify({ notice: track.name }) : '';
      }
      const model = modelOf(host, open.at, t, naming);
      return model ? JSON.stringify(model) : '';
    },
  );
  const close = useCallback(() => {
    cards.close();
    anchor?.focus();
  }, [cards, anchor]);
  const gone = key === '';
  useEffect(() => {
    if (gone) cards.close();
  }, [gone, cards]);
  const focus = open.kind === 'notice' ? '[data-testid="monitor-notice-ok"]' : '[data-testid="record-card-action"], [role="option"][tabindex="0"]';
  const popup = usePopupAt(anchor, close, focus);
  if (gone) return null;
  const parsed = JSON.parse(key) as RecordCardModel | { notice: string };
  let body: ReactNode;
  if ('notice' in parsed) {
    body = (
      <NoticeCardView
        track={parsed.notice}
        popup={popup}
        onOk={close}
        onNever={() => {
          host.neverNotice?.();
          close();
        }}
      />
    );
  } else {
    const card = parsed;
    const onAction = () => {
      const { action } = card;
      close();
      if (action === null) return;
      if (action.kind === 'studioSetup') host.onStudioSetup?.();
      else if (action.kind === 'addTrack') host.onAddTrack?.();
      else if (action.kind === 'arm') {
        // A target track that cannot arm opens its own card (a track without an input: the input card).
        if (armCase(host.controller.armBlock(action.trackId)) !== null) cards.open({ button: 'arm', trackId: action.trackId });
        else host.controller.toggleArm(action.trackId);
      }
    };
    const onChoose = (option: CardOption) => {
      if (card.action?.kind !== 'input') return;
      host.controller.chooseInputAndArm(card.action.trackId, option.port);
      close();
    };
    body = <RecordCardView card={card} popup={popup} blocked={guard} levels={levels} onAction={onAction} onChoose={onChoose} />;
  }
  return <Overlay>{body}</Overlay>;
}

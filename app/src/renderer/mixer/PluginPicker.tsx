// The plugin picker at the slot (m5b-ui-inserts-master; m5c-ui-inserts, UI
// redesign 3.4, 11.1 "Inserts and the plugin picker" D1 to D8), ported from
// the mix-ai mockup's inserts-a (#pk) and inserts-states on the shared .menu:
//
// - Frame (D1): div.menu.plugin-picker, no <dialog>, drawn in <body>
//   (shell/Overlay) at the slot that opened it (its right edge and top, kept
//   inside the window by timeline/popup.ts), closed by a press outside, Esc or
//   Tab, the focus going back to the slot (or, when that slot is gone after
//   an insert, to the new slot of the rack). .ph "Insert on <b>owner</b> ·
//   slot n" (or "Replace plugin on <b>owner</b> · slot n"), the search input,
//   .list[role=listbox] and .pf with the three key hints.
// - Keys (D2): the focus stays in the search field, a combobox owning the
//   listbox (aria-activedescendant); Up and Down move the active row and stop
//   at the ends, typing filters, Enter chooses the active row, Esc closes;
//   the pointer makes a row active and a click chooses. Every key is kept
//   from the shell's dispatcher.
// - Rows (D3, D5): Recently used then All plugins (heads as the mockup's
//   .mh), or the matches of a search; an allowed install shows its format
//   (.fmt), one not yet allowed "First use: needs your permission" (.need)
//   and, chosen, asks in the shared ConfirmDialog naming the file (Allow and
//   insert, an ordinary primary button). Without plugin.approve such a row is
//   aria-disabled with the reason; while a proposal is heard every row is
//   held by the edit guard with its reason (4.5 C5).
// - States (D8): reading and checking (role=status, the spinner), none
//   found, failed (role=alert, the words, Try again and Back to list, the
//   code small), in place of the list.
//
// State: mixer/picker.ts. The question approves only while the engine lists
// plugin.approve; a reconnect or a session epoch closes it (App.tsx).

import { useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { errorKey } from '../i18n/errors';
import type { MessageKey } from '../i18n/en';
import { useLocale, useT, type T } from '../i18n/t';
import { currentPlatform, formatChord, type Platform } from '../keys/chord-label';
import type { RegistryEntry } from '../model/plugin-actions';
import { useEditGuard } from '../plans/heard-context';
import { CapabilitiesContext, useCapabilities } from '../shell/Capable';
import { ConfirmDialog } from '../shell/ConfirmDialog';
import { Overlay } from '../shell/Overlay';
import { usePopup } from '../timeline/popup';
import { buttonsListed } from './inserts';
import { fileName, type PickerController, type PickerFailure, type PickerState } from './picker';

export interface PluginPickerProps {
  readonly picker: PickerController;
  // The name of the track the picker inserts on.
  readonly trackName?: (trackId: string) => string;
  // The name of the bus it inserts on (m5b-ui-sends-buses: a bus strip's rack).
  readonly busName?: (busId: string) => string;
  readonly platform?: Platform;
}

// The install's file name, whatever the separators of its path.
export const fileOf = (entry: RegistryEntry) => fileName(entry.path);

const LIST_ID = 'plugin-picker-list';
const optionId = (index: number) => `plugin-picker-opt-${index}`;
const MARK = '\u0000';
const ARROW_UP = '↑';
const ARROW_DOWN = '↓';

// A message with one of its parameters in bold (the owner of the head, the plugin being checked).
function withBold(t: T, key: MessageKey, params: Readonly<Record<string, string | number>>, bold: string): ReactNode {
  const [before = '', after = ''] = t(key, { ...params, [bold]: MARK }).split(MARK);
  return (
    <>
      {before}
      <b>{String(params[bold] ?? '')}</b>
      {after}
    </>
  );
}

// The failed state's sentence: plugin_load_failed's own, another known code's catalog text, else the engine's.
function failedSentence(t: T, failure: PickerFailure): string {
  if (failure.code === 'plugin_load_failed') return t('picker.failedLoad');
  const key = errorKey(failure.code);
  return key ? t(key) : failure.message;
}

interface Frame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly panelRef?: Ref<HTMLDivElement>;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly retryRef?: Ref<HTMLButtonElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  // A choice that will close the picker: the focus goes back to the rack.
  readonly onChoosing?: () => void;
}

// The panel, positioned by its caller (react-dom/server renders it alone).
export function PickerPanel({ picker, trackName, busName, platform = currentPlatform(), ...frame }: PluginPickerProps & Frame) {
  const t = useT();
  const locale = useLocale();
  const can = useCapabilities();
  const capabilities = useContext(CapabilitiesContext);
  const guard = useEditGuard();
  const state = useSyncExternalStore(picker.subscribe, picker.getSnapshot, picker.getSnapshot);
  if (!state.open) return null;
  const buttons = buttonsListed(can);
  const owner = state.owner;
  const ownerName = owner === null ? '' : 'trackId' in owner ? (trackName?.(owner.trackId) ?? owner.trackId) : (busName?.(owner.busId) ?? owner.busId);
  const head = state.replace
    ? withBold(t, 'picker.replaceHead', { plugin: state.replace.name, owner: ownerName, n: state.slot }, 'owner')
    : withBold(t, 'picker.head', { owner: ownerName, n: state.slot }, 'owner');
  const rows = state.phase === 'list' ? picker.rows() : [];
  const active = rows.find((r) => r.kind === 'option' && r.index === state.active);
  const reasonOf = (entry: RegistryEntry): string | null => guard ?? (!entry.approved && !buttons.approve ? t('picker.noApprove') : null);
  const choose = (entry: RegistryEntry) => {
    if (reasonOf(entry) !== null) return;
    frame.onChoosing?.();
    void picker.choose(entry);
  };
  const formats = (() => {
    const plugins = capabilities?.features?.plugins as { formats?: unknown } | undefined;
    const list = Array.isArray(plugins?.formats) ? plugins.formats.filter((f): f is string => typeof f === 'string').map((f) => f.toUpperCase()) : [];
    return new Intl.ListFormat(locale === 'en' ? 'en' : locale, { type: 'conjunction' }).format(list);
  })();
  const confirm = state.confirm;
  return (
    <div
      className="menu plugin-picker"
      data-testid="plugin-picker"
      data-popup=""
      data-phase={state.phase}
      role="dialog"
      aria-label={t(state.replace ? 'picker.replaceHead' : 'picker.head', { plugin: state.replace?.name ?? '', owner: ownerName, n: state.slot })}
      tabIndex={-1}
      style={frame.position}
      ref={frame.panelRef}
      onKeyDown={frame.onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      // Drawn in <body> but its React parent is the opener: its presses stay its own.
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="ph">{head}</div>
      <input
        ref={frame.inputRef}
        type="text"
        data-testid="picker-search"
        role="combobox"
        aria-expanded={state.phase === 'list'}
        aria-controls={LIST_ID}
        aria-autocomplete="list"
        {...(active ? { 'aria-activedescendant': optionId(active.kind === 'option' ? active.index : 0) } : {})}
        placeholder={t('picker.search')}
        aria-label={t('picker.search')}
        autoComplete="off"
        spellCheck={false}
        value={state.query}
        disabled={state.phase === 'checking'}
        onChange={(event) => picker.search(event.target.value)}
      />
      {state.phase === 'list' ? (
        <div className="list" id={LIST_ID} role="listbox" aria-label={t('picker.listLabel')} onMouseDown={(event) => event.preventDefault()}>
          {rows.length === 0 ? (
            <div className="mh" data-testid="picker-no-match" role="presentation">
              {t('picker.none')}
            </div>
          ) : (
            rows.map((row) => {
              if (row.kind === 'head') {
                return (
                  <div key={`h-${row.group}`} className="mh" role="presentation">
                    {t(row.group === 'recent' ? 'picker.recent' : 'picker.all')}
                  </div>
                );
              }
              const { entry, index } = row;
              const cur = index === state.active;
              const reason = reasonOf(entry);
              return (
                <button
                  key={`${row.group}:${entry.format}:${entry.path}`}
                  type="button"
                  role="option"
                  id={optionId(index)}
                  className={cur ? 'cur' : undefined}
                  aria-selected={cur}
                  tabIndex={-1}
                  data-testid="picker-install"
                  data-name={entry.name}
                  data-file={fileOf(entry)}
                  data-path={entry.path}
                  data-approved={entry.approved ? 'true' : 'false'}
                  {...(reason !== null ? { 'aria-disabled': true, title: reason } : { title: entry.path })}
                  onPointerMove={() => picker.setActive(index)}
                  onClick={() => choose(entry)}
                >
                  <span className="nm">{entry.name}</span>
                  {entry.approved ? <span className="fmt">{entry.format.toUpperCase()}</span> : <span className="need">{t('picker.need')}</span>}
                </button>
              );
            })
          )}
        </div>
      ) : (
        <StatePanel t={t} state={state} formats={formats} picker={picker} retryRef={frame.retryRef} />
      )}
      <div className="pf">
        <span>
          <kbd>{ARROW_UP}</kbd> <kbd>{ARROW_DOWN}</kbd> {t('picker.keySelect')}
        </span>
        <span>
          <kbd>{formatChord('Enter', platform)}</kbd> {t('picker.keyInsert')}
        </span>
        <span>
          <kbd>{formatChord('Escape', platform)}</kbd> {t('picker.keyClose')}
        </span>
      </div>
      {confirm ? (
        <ConfirmDialog
          open
          message={t('picker.allowQuestion', { name: confirm.name })}
          note={t('picker.allowBody')}
          detail={confirm.path}
          confirmLabel={t('picker.allowInsert')}
          cancelLabel={t('confirm.cancel')}
          tone="primary"
          onConfirm={() => {
            if (!buttons.approve) return picker.cancel();
            frame.onChoosing?.();
            void picker.confirm();
          }}
          onCancel={() => picker.cancel()}
        />
      ) : null}
    </div>
  );
}

function StatePanel({ t, state, formats, picker, retryRef }: { t: T; state: PickerState; formats: string; picker: PickerController; retryRef?: Ref<HTMLButtonElement> }) {
  switch (state.phase) {
    case 'reading':
      return (
        <div className="pk-state" role="status" data-testid="picker-state" data-phase="reading">
          <span className="spin" aria-hidden="true" />
          {t('picker.reading')}
        </div>
      );
    case 'none':
      return (
        <div className="pk-state" data-testid="picker-state" data-phase="none">
          <span>
            <b>{t('picker.noneTitle')}</b>
            <br />
            {t('picker.noneBody', { formats })}
          </span>
        </div>
      );
    case 'checking':
      return (
        <div className="pk-state" role="status" data-testid="picker-state" data-phase="checking">
          <span className="spin" aria-hidden="true" />
          <span>
            {withBold(t, 'picker.checking', { name: state.checking?.name ?? '' }, 'name')}
            <br />
            <small>{t('picker.checkingNote')}</small>
          </span>
        </div>
      );
    case 'failed': {
      const failure = state.failure!;
      const registry = failure.step === 'registry';
      return (
        <div className="pk-state failed" role="alert" data-testid="picker-state" data-phase="failed">
          <span>
            <b>{registry ? t('picker.unreadable') : t('picker.failedTitle', { name: failure.entry?.name ?? '' })}</b>
            {registry ? null : (
              <>
                <br />
                {failedSentence(t, failure)}
              </>
            )}
          </span>
          <div className="pk-btns">
            <button type="button" className="btn small" data-testid="picker-retry" ref={retryRef} onClick={() => void picker.retry()}>
              {t('picker.retry')}
            </button>
            {registry ? null : (
              <button type="button" className="btn small" data-testid="picker-back" onClick={() => picker.back()}>
                {t('picker.back')}
              </button>
            )}
          </div>
          <small>{t('picker.code', { code: failure.code })}</small>
        </div>
      );
    }
    default:
      return null;
  }
}

// The picker at its slot: the panel in <body>, kept inside the window.
function Positioned(props: PluginPickerProps & { readonly at: { readonly x: number; readonly y: number }; readonly onMount: (opener: Element | null) => void; readonly onChoosing: () => void }) {
  const { picker, at, onMount, onChoosing } = props;
  const panel = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const retry = useRef<HTMLButtonElement | null>(null);
  const position = usePopup(panel, at, () => picker.close());
  const state = useSyncExternalStore(picker.subscribe, picker.getSnapshot, picker.getSnapshot);
  // After usePopup's effects, which note where the focus was.
  useLayoutEffect(() => {
    onMount(document.activeElement);
    input.current?.focus({ preventScroll: true });
  }, []);
  // The focus follows the phase: the search field, or Try again after a failure.
  useEffect(() => {
    if (state.confirm !== null) return;
    if (state.phase === 'failed') retry.current?.focus({ preventScroll: true });
    else if (state.phase === 'list' || state.phase === 'none') input.current?.focus({ preventScroll: true });
  }, [state.phase, state.confirm]);
  useEffect(() => {
    panel.current?.querySelector(`#${optionId(state.active)}`)?.scrollIntoView({ block: 'nearest' });
  }, [state.active, state.query]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (picker.getSnapshot().confirm !== null) return;
    switch (event.key) {
      case 'Escape':
      case 'Tab':
        event.preventDefault();
        onChoosing();
        return picker.close();
      case 'ArrowDown':
        event.preventDefault();
        return picker.next();
      case 'ArrowUp':
        event.preventDefault();
        return picker.prev();
      case 'Enter': {
        if (event.target !== input.current) return undefined;
        event.preventDefault();
        const entry = picker.options()[picker.getSnapshot().active];
        if (!entry) return undefined;
        const option = panel.current?.querySelector(`#${optionId(picker.getSnapshot().active)}`);
        if (option?.getAttribute('aria-disabled') === 'true') return undefined;
        onChoosing();
        void picker.choose(entry);
        return undefined;
      }
      default:
        return undefined;
    }
  };
  return <PickerPanel {...props} position={position} panelRef={panel} inputRef={input} retryRef={retry} onKeyDown={onKeyDown} onChoosing={onChoosing} />;
}

export function PluginPicker(props: PluginPickerProps) {
  const { picker } = props;
  const state = useSyncExternalStore(picker.subscribe, picker.getSnapshot, picker.getSnapshot);
  // Where the focus goes back to after a choice or a key closed the picker:
  // the opener, or, when an insert replaced it, the rack it stood in.
  const opener = useRef<Element | null>(null);
  // Its rack, noted while the opener is in the page (an insert can unmount it).
  const openerRack = useRef<Element | null>(null);
  const back = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (state.open) {
      wasOpen.current = true;
      if (state.phase === 'failed') back.current = false;
      return undefined;
    }
    if (!wasOpen.current) return undefined;
    wasOpen.current = false;
    if (!back.current) return undefined;
    back.current = false;
    const from = opener.current;
    const rack = openerRack.current;
    const inserted = state.inserted;
    let frames = 0;
    let raf = 0;
    const settle = () => {
      const focused = document.activeElement;
      const lost = !focused || focused === document.body || !focused.isConnected;
      const made = inserted ? rack?.querySelector<HTMLElement>(`[data-slot-id="${inserted}"] .slot-open`) : null;
      if (made && (lost || rack?.contains(focused))) return made.focus({ preventScroll: true });
      if (inserted === null) {
        if (lost && from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
        return undefined;
      }
      frames += 1;
      if (frames < 30) raf = requestAnimationFrame(settle);
      else if (lost) rack?.querySelector<HTMLElement>('.slot-open, [role="button"]')?.focus({ preventScroll: true });
      return undefined;
    };
    raf = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(raf);
  }, [state.open, state.phase, state.inserted]);
  if (!state.open) return null;
  return (
    <Overlay>
      <Positioned
        {...props}
        at={state.at ?? { x: 0, y: 0 }}
        onMount={(el) => {
          opener.current = el;
          openerRack.current = el?.closest('[data-rack], .sec-b') ?? null;
        }}
        onChoosing={() => {
          back.current = true;
        }}
      />
    </Overlay>
  );
}

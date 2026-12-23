// The send menus (m5c-ui-sends; UI redesign 3.4, 11.1), ported from the UX
// review's mix-ai/mockup.html on the shared .menu, .mi, .mh and hr
// (app/renderer/ui/base.css), each at the control that opens it:
//
// - AddSendMenu: sends-a's #sd-menu, opened by an empty send slot: .mh "Send
//   {track} to", a .mi per bus with its colour dot (.tdot), then an hr and
//   "Add bus and send…" with the plus icon (send-menu.ts).
// - SendOptionsMenu: the dialogs section's send menu, opened by a right-click,
//   Shift+F10 or the menu key on a send slot: .mh "{track} → {bus}", then
//   on | post, pre | 0 dB, type | remove, each with its hint, the checked
//   ones .chk (where the mockup writes span.chk).
// - OutputMenu: the dialogs section's output menu (sends-a's #rt-menu),
//   opened by an output selector: .mh "Output of {owner}", the master, then
//   the buses (routing.ts), the current one .chk; a bus whose choice would
//   loop is disabled with its reason in small, which describes the item.
//
// Each is position: fixed at the opener's rect (its left edge, below it),
// kept inside the window and closed on a press outside (timeline/popup.ts),
// drawn in <body> (shell/Overlay.tsx), so no strip, the sticky master or a
// zone frame covers it. role menu with menuitem, menuitemcheckbox and
// menuitemradio; the arrows, Home and End move between the items that can
// be chosen, Enter chooses, Escape and Tab close it and the focus goes back
// to the opener, as the track header's menu (timeline/TrackMenu.tsx).

import { Fragment, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { ISOLATE } from '../plans/isolate';
import { Icon } from '../shell/icons';
import { Overlay } from '../shell/Overlay';
import { stepFocus, usePopup, type PopupPosition } from '../timeline/popup';
import { trackColourVar } from '../timeline/track-colour';
import type { OutputChoice } from './routing';
import type { AddSendItem, SendMenuId, SendMenuItem } from './send-menu';

interface Frame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  // The id the opener's aria-controls names.
  readonly id?: string;
}

// The menus' root classes, as a literal table.
const ROOT_CLASS = { send: 'menu send-menu', output: 'menu output-menu' } as const;

function MenuRoot({ kind, testId, label, frame, children }: { kind: keyof typeof ROOT_CLASS; testId: string; label: string; frame: Frame; children: ReactNode }) {
  return (
    <div
      className={ROOT_CLASS[kind]}
      id={frame.id}
      data-testid={testId}
      data-popup=""
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={frame.position}
      ref={frame.menuRef}
      onKeyDown={frame.onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      // The menu is drawn in <body> but its React parent is the opener: its presses stay its own.
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

export interface AddSendMenuViewProps extends Frame {
  readonly t: T;
  readonly track: string;
  readonly items: readonly AddSendItem[];
  // The edit guard's reason, on the items it disables.
  readonly guard: string | null;
  readonly onChoose: (item: AddSendItem) => void;
}

export function AddSendMenuView({ t, track, items, guard, onChoose, ...frame }: AddSendMenuViewProps) {
  return (
    <MenuRoot kind="send" testId="send-menu" label={t('sends.addFrom', { track })} frame={frame}>
      <div className="mh" {...ISOLATE}>
        {t('send.menu.to', { track })}
      </div>
      {items.map((item, i) =>
        item.kind === 'bus' ? (
          <button
            key={item.busId}
            type="button"
            className="mi"
            data-testid={`send-menu-bus-${item.busId}`}
            role="menuitem"
            tabIndex={-1}
            disabled={guard !== null}
            title={guard ?? undefined}
            onClick={() => onChoose(item)}
          >
            <span className="tdot" style={{ '--c': `var(${trackColourVar(item.busId)})` } as CSSProperties} />
            <span {...ISOLATE}>{item.name}</span>
          </button>
        ) : (
          <Fragment key="add">
            {i > 0 ? <hr /> : null}
            <button type="button" className="mi" data-testid="send-menu-add-bus" role="menuitem" tabIndex={-1} disabled={guard !== null} title={guard ?? undefined} onClick={() => onChoose(item)}>
              <Icon name="plus" small />
              {t('sends.addBusAndSend')}
            </button>
          </Fragment>
        ),
      )}
    </MenuRoot>
  );
}

export interface SendOptionsMenuViewProps extends Frame {
  readonly t: T;
  readonly track: string;
  readonly bus: string;
  readonly items: readonly SendMenuItem[];
  readonly guard: string | null;
  readonly onChoose: (id: SendMenuId) => void;
}

export function SendOptionsMenuView({ t, track, bus, items, guard, onChoose, ...frame }: SendOptionsMenuViewProps) {
  return (
    <MenuRoot kind="send" testId="send-options-menu" label={t('send.menu.label', { track, bus })} frame={frame}>
      <div className="mh" {...ISOLATE}>
        {t('send.menu.title', { track, bus })}
      </div>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {i > 0 && items[i - 1]!.group !== item.group ? <hr /> : null}
          <button
            type="button"
            className={['mi', item.checked ? 'chk' : '', item.id === 'remove' ? 'danger' : ''].filter(Boolean).join(' ')}
            data-testid={`send-options-${item.id}`}
            role={item.role}
            aria-checked={item.checked}
            tabIndex={-1}
            disabled={item.disabled}
            title={item.disabled ? (guard ?? undefined) : undefined}
            onClick={() => onChoose(item.id)}
          >
            {t(item.label)}
            {item.hint === null ? null : item.hint.kind === 'key' ? <kbd>{item.hint.text}</kbd> : <small>{t(item.hint.label, item.hint.params)}</small>}
          </button>
        </Fragment>
      ))}
    </MenuRoot>
  );
}

export interface OutputMenuViewProps extends Frame {
  readonly t: T;
  readonly owner: string;
  readonly ownerId: string;
  readonly choices: readonly OutputChoice[];
  // The bus the owner outputs to, or null for the master.
  readonly current: string | null;
  readonly guard: string | null;
  readonly onChoose: (busId: string | null) => void;
}

export function OutputMenuView({ t, owner, ownerId, choices, current, guard, onChoose, ...frame }: OutputMenuViewProps) {
  return (
    <MenuRoot kind="output" testId="output-menu" label={t('routing.menu', { owner })} frame={frame}>
      <div className="mh" {...ISOLATE}>
        {t('routing.select', { owner })}
      </div>
      {choices.map((choice) => {
        const key = choice.busId ?? 'master';
        const checked = choice.busId === current;
        const reason = choice.loop !== null ? t('routing.loop', { bus: choice.name ?? '', target: choice.loop }) : null;
        const reasonId = `output-loop-${ownerId}-${key}`;
        return (
          <button
            key={key}
            type="button"
            className={`mi${checked ? ' chk' : ''}`}
            data-testid={`output-menu-${key}`}
            role="menuitemradio"
            aria-checked={checked}
            tabIndex={-1}
            disabled={guard !== null || reason !== null}
            title={guard ?? undefined}
            {...(reason !== null ? { 'aria-describedby': reasonId } : {})}
            onClick={() => onChoose(choice.busId)}
          >
            <span {...ISOLATE}>{choice.name ?? t('routing.master')}</span>
            {reason !== null ? <small id={reasonId}>{reason}</small> : null}
          </button>
        );
      })}
    </MenuRoot>
  );
}

// A menu's position, focus and keys: the first item that can be chosen takes
// the focus; the arrows, Home and End move; Escape and Tab close.
function useMenu(at: PopupPosition, onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  const position = usePopup(ref, at, onClose);
  const enabled = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('.mi:not(:disabled)') ?? []);
  // After usePopup's effects, which note where the focus was.
  useLayoutEffect(() => {
    (enabled()[0] ?? ref.current)?.focus({ preventScroll: true });
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    switch (event.key) {
      case 'Escape':
      case 'Tab':
        event.preventDefault();
        return onClose();
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        return stepFocus(enabled(), event.key === 'ArrowDown' ? 1 : -1);
      case 'Home':
      case 'End':
        event.preventDefault();
        return enabled().at(event.key === 'Home' ? 0 : -1)?.focus();
      default:
        return undefined;
    }
  };
  return { menuRef: ref, position, onKeyDown };
}

interface Opened {
  readonly id: string;
  readonly at: PopupPosition;
  readonly onClose: () => void;
}

export function AddSendMenu({ id, at, onClose, ...props }: Opened & Omit<AddSendMenuViewProps, 't' | keyof Frame>) {
  const t = useT();
  const menu = useMenu(at, onClose);
  return (
    <Overlay>
      <AddSendMenuView t={t} id={id} {...props} {...menu} />
    </Overlay>
  );
}

export function SendOptionsMenu({ id, at, onClose, ...props }: Opened & Omit<SendOptionsMenuViewProps, 't' | keyof Frame>) {
  const t = useT();
  const menu = useMenu(at, onClose);
  return (
    <Overlay>
      <SendOptionsMenuView t={t} id={id} {...props} {...menu} />
    </Overlay>
  );
}

export function OutputMenu({ id, at, onClose, ...props }: Opened & Omit<OutputMenuViewProps, 't' | keyof Frame>) {
  const t = useT();
  const menu = useMenu(at, onClose);
  return (
    <Overlay>
      <OutputMenuView t={t} id={id} {...props} {...menu} />
    </Overlay>
  );
}

// Where a menu opens: the opener's left edge, below it.
export function below(el: Element): PopupPosition {
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
}

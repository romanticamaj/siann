// The insert slot's menus (m5c-ui-inserts; UI redesign 11.1, "Inserts and
// the plugin picker", D6, D9, D10), ported from the mix-ai mockup on the
// shared .menu, .mi, .mh and hr (app/renderer/ui/base.css):
//
// - InsertMenu: inserts-a's loaded-slot menu, opened by a right-click,
//   Shift+F10 or the menu key on a strip's slot: .mh "{plugin} · {owner}",
//   Open editor (Close editor while it is open) "Double-click", Bypass
//   "Click the dot" (checked while bypassed), a line, Replace plugin…,
//   Remove "Delete" on the error colour (inserts.ts insertMenuItems).
// - InsertStateMenu: states 5 and 6 of inserts-states, opened by any
//   activation of a slot whose plugin did not load: .mh "{plugin} · {owner}
//   slot {n}", the bold line and the sentence (.about), a line, then Use
//   another plugin…, Allow… (a slot not allowed yet), Remove this slot
//   (stateMenuItems). Once the install is allowed, from this slot or another,
//   the line "Allowed. It loads after SIANN restarts." in place of the
//   sentence (the engine loads an already missing slot only at a relaunch).
//
// Each is position: fixed at the slot (its left edge, below it), kept inside
// the window and closed on a press outside (timeline/popup.ts), drawn in
// <body> (shell/Overlay.tsx). role menu; the arrows, Home and End move between
// the items that can be chosen, Enter chooses, Escape and Tab close it and the
// focus goes back to the slot, as the send menus (SendMenu.tsx).

import { Fragment, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { ISOLATE } from '../plans/isolate';
import { Overlay } from '../shell/Overlay';
import { stepFocus, usePopup, type PopupPosition } from '../timeline/popup';
import type { InsertMenuId, InsertMenuItem, SlotWords, StateMenuId, StateMenuItem } from './inserts';

interface Frame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly id?: string;
}

const INSERT_MENU_CLASS = { slot: 'menu insert-menu', state: 'menu insert-menu insert-state-menu' } as const;

function MenuRoot({ kind, testId, label, frame, children }: { kind: keyof typeof INSERT_MENU_CLASS; testId: string; label: string; frame: Frame; children: ReactNode }) {
  return (
    <div
      className={INSERT_MENU_CLASS[kind]}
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
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

export interface InsertMenuViewProps extends Frame {
  readonly t: T;
  readonly plugin: string;
  readonly owner: string;
  readonly items: readonly InsertMenuItem[];
  readonly guard: string | null;
  readonly onChoose: (id: InsertMenuId) => void;
}

export function InsertMenuView({ t, plugin, owner, items, guard, onChoose, ...frame }: InsertMenuViewProps) {
  return (
    <MenuRoot kind="slot" testId="insert-menu" label={t('inserts.menu.label', { plugin })} frame={frame}>
      <div className="mh" {...ISOLATE}>
        {`${plugin} · ${owner}`}
      </div>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {i > 0 && items[i - 1]!.group !== item.group ? <hr /> : null}
          <button
            type="button"
            className={['mi', item.checked ? 'chk' : '', item.id === 'remove' ? 'danger' : ''].filter(Boolean).join(' ')}
            data-testid={`insert-menu-${item.id}`}
            role={item.role}
            aria-checked={item.checked}
            tabIndex={-1}
            disabled={item.disabled}
            title={item.disabled ? (guard ?? undefined) : undefined}
            onClick={() => onChoose(item.id)}
          >
            {t(item.label)}
            {item.hint === null ? null : <small>{item.hint.kind === 'key' ? item.hint.text : t(item.hint.label)}</small>}
          </button>
        </Fragment>
      ))}
    </MenuRoot>
  );
}

export interface InsertStateMenuViewProps extends Frame {
  readonly t: T;
  readonly plugin: string;
  readonly owner: string;
  readonly n: number;
  readonly words: SlotWords;
  readonly items: readonly StateMenuItem[];
  // The install is allowed (allowState): the slot loads after a relaunch.
  readonly allowed: boolean;
  readonly guard: string | null;
  readonly onChoose: (id: StateMenuId) => void;
  // The id of the sentence, which the slot's opener names in aria-describedby.
  readonly aboutId?: string;
}

export function InsertStateMenuView({ t, plugin, owner, n, words, items, allowed, guard, onChoose, aboutId, ...frame }: InsertStateMenuViewProps) {
  return (
    <MenuRoot kind="state" testId="insert-state-menu" label={t('inserts.menu.label', { plugin })} frame={frame}>
      <div className="mh" {...ISOLATE}>
        {t('inserts.state.title', { plugin, owner, n })}
      </div>
      {/* Allowed: the not-allowed sentence is no longer true; the line says what comes next. */}
      {allowed ? null : (
        <div className="about" id={aboutId}>
          {words.line ? <b>{t(words.line)}</b> : null}
          {words.line && words.body ? <br /> : null}
          {words.body ? t(words.body) : null}
        </div>
      )}
      {allowed ? (
        <p className="done" role="status" data-testid="insert-state-allowed">
          {t('inserts.allowed')}
        </p>
      ) : null}
      {items.length > 0 ? <hr /> : null}
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`mi${item.id === 'removeSlot' ? ' danger' : ''}`}
          data-testid={`insert-state-${item.id}`}
          role="menuitem"
          tabIndex={-1}
          disabled={item.disabled}
          title={item.disabled ? (guard ?? undefined) : undefined}
          onClick={() => onChoose(item.id)}
        >
          {t(item.label)}
        </button>
      ))}
    </MenuRoot>
  );
}

// A menu's position, focus and keys (as the send menus').
function useMenu(at: PopupPosition, onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  const position = usePopup(ref, at, onClose);
  const enabled = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('.mi:not(:disabled)') ?? []);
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

export function InsertMenu({ id, at, onClose, ...props }: Opened & Omit<InsertMenuViewProps, 't' | keyof Frame>) {
  const t = useT();
  const menu = useMenu(at, onClose);
  return (
    <Overlay>
      <InsertMenuView t={t} id={id} {...props} {...menu} />
    </Overlay>
  );
}

export function InsertStateMenu({ id, at, onClose, ...props }: Opened & Omit<InsertStateMenuViewProps, 't' | keyof Frame>) {
  const t = useT();
  const menu = useMenu(at, onClose);
  return (
    <Overlay>
      <InsertStateMenuView t={t} id={id} {...props} {...menu} />
    </Overlay>
  );
}

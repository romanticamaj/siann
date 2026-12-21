// A track header's menu (m5c-ui-add-track; UI redesign 11.1), ported from the
// arrange mockup's .menu: the track's name, then the items of track-menu.ts
// with their keys. Opened by a right-click, or by Shift+F10 or the menu key
// on a focused header. The arrows, Home and End move between the items that
// can be chosen, Escape and Tab close it and the focus goes back.

import { Fragment, useLayoutEffect, useRef, type KeyboardEvent, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { ISOLATE } from '../plans/isolate';
import { stepFocus, usePopup, type PopupPosition } from './popup';
import type { TrackMenuId, TrackMenuItem } from './track-menu';

interface ViewProps {
  readonly t: T;
  readonly name: string;
  readonly items: readonly TrackMenuItem[];
  // The edit guard's reason, on the items it disables.
  readonly guard: string | null;
  readonly onChoose: (id: TrackMenuId) => void;
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export function TrackMenuView({ t, name, items, guard, onChoose, position, menuRef, onKeyDown }: ViewProps) {
  return (
    <div
      className="menu track-menu"
      id="track-menu"
      data-testid="track-menu"
      data-popup=""
      role="menu"
      aria-label={t('trackMenu.label', { track: name })}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="mh" {...ISOLATE}>
        {name}
      </div>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {i > 0 && items[i - 1]!.group !== item.group ? <hr /> : null}
          <button
            type="button"
            className={`mi${item.checked ? ' chk' : ''}`}
            data-testid={`track-menu-${item.id}`}
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            tabIndex={-1}
            disabled={item.disabled}
            title={item.disabled ? (guard ?? undefined) : undefined}
            onClick={() => onChoose(item.id)}
          >
            {t(item.label)}
            {item.key === '' ? null : <kbd>{item.key}</kbd>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

export interface TrackMenuProps {
  readonly name: string;
  readonly items: readonly TrackMenuItem[];
  readonly guard: string | null;
  readonly at: PopupPosition;
  readonly onChoose: (id: TrackMenuId) => void;
  readonly onClose: () => void;
}

export function TrackMenu({ name, items, guard, at, onChoose, onClose }: TrackMenuProps) {
  const t = useT();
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
  return <TrackMenuView t={t} name={name} items={items} guard={guard} onChoose={onChoose} position={position} menuRef={ref} onKeyDown={onKeyDown} />;
}

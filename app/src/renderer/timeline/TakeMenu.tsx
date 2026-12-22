// The take menu (m6b-ui-take-lanes; UI redesign 3.5 (b)), ported from the
// arrange mockup's takes-a-state1: with a track's take lanes closed, a press
// on a take clip's title (its "Take N ▾") opens the shared .menu under the
// pointer: the heading "Which take to use", one .mi per take over the clip's
// time with .chk on the heard one, then "Show take lanes". A take is chosen in
// one command.execute; the items that change the document are disabled with
// the edit guard's reason while a proposal is heard. The arrows, Home and End
// move between the items, Escape and Tab close it.

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';

import { useT } from '../i18n/t';
import { stepFocus, usePopup, type PopupPosition } from './popup';
import type { TakeMenuItem } from './take-lanes';

export interface TakeMenuProps {
  readonly items: readonly TakeMenuItem[];
  readonly guard: string | null;
  readonly at: PopupPosition;
  readonly onChoose: (item: TakeMenuItem) => void;
  readonly onShowLanes: () => void;
  readonly onClose: () => void;
}

export function TakeMenu({ items, guard, at, onChoose, onShowLanes, onClose }: TakeMenuProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const position = usePopup(ref, at, onClose);
  const enabled = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('.mi:not(:disabled)') ?? []);
  useLayoutEffect(() => {
    (ref.current?.querySelector<HTMLElement>('.mi.chk:not(:disabled)') ?? enabled()[0] ?? ref.current)?.focus({ preventScroll: true });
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
  return (
    <div
      className="menu take-menu"
      data-testid="take-menu"
      data-popup=""
      role="menu"
      aria-label={t('takes.menuTitle')}
      tabIndex={-1}
      style={position}
      ref={ref}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="mh">{t('takes.menuTitle')}</div>
      {items.map((item) => (
        <button
          key={item.lane}
          type="button"
          className={`mi${item.heard ? ' chk' : ''}`}
          data-lane={item.lane}
          role="menuitemradio"
          aria-checked={item.heard}
          tabIndex={-1}
          disabled={guard !== null}
          title={guard ?? undefined}
          onClick={() => onChoose(item)}
        >
          {t('takes.take', { n: item.lane + 1 })}
        </button>
      ))}
      <hr />
      <button type="button" className="mi" data-testid="take-menu-show" role="menuitem" tabIndex={-1} onClick={onShowLanes}>
        {t('takes.showLanes')}
      </button>
    </div>
  );
}

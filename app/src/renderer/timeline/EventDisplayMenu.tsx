// The event display's menus (m5c-ui-clips-automation; UI redesign 11.1, "The
// clip's menu", "The menu of empty space"; event-display-a) on the shared
// .menu: an optional .mh head, then clip-menu.ts's items with their keys in
// kbd, a separator between groups, a disabled item aria-disabled with its
// reason in a <small>; the tools as radios under their own .mh. The keyboard
// and the focus are menu-popup.ts's (the checked item, else the first
// enabled one; arrows, Home, End; Escape and Tab close). The same view draws
// the lane menus and W's menu (MenuPopupView).

import type { KeyboardEvent, Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { useMenuPopup } from './menu-popup';
import type { PopupPosition } from './popup';
import { MenuItems } from './RulerMenu';
import type { MenuItem } from './ruler-menu';

export interface EventDisplayMenuViewProps<Id extends string> {
  readonly t: T;
  // The menu's accessible name.
  readonly label: string;
  readonly testid: string;
  // The .mh before the items, or null.
  readonly header: string | null;
  readonly items: readonly MenuItem<Id>[];
  readonly onChoose: (id: Id) => void;
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export function EventDisplayMenuView<Id extends string>({ t, label, testid, header, items, onChoose, position, menuRef, onKeyDown }: EventDisplayMenuViewProps<Id>) {
  return (
    <div
      className="menu event-display-menu"
      data-testid={testid}
      data-popup=""
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {header === null ? null : <div className="mh">{header}</div>}
      <MenuItems t={t} items={items} testid={testid} onChoose={onChoose} />
    </div>
  );
}

export interface EventDisplayMenuProps<Id extends string> {
  readonly label: string;
  readonly testid: string;
  readonly header: string | null;
  readonly items: readonly MenuItem<Id>[];
  readonly at: PopupPosition;
  readonly onChoose: (id: Id) => void;
  readonly onClose: () => void;
}

export function EventDisplayMenu<Id extends string>({ label, testid, header, items, at, onChoose, onClose }: EventDisplayMenuProps<Id>) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return (
    <EventDisplayMenuView
      t={t}
      label={label}
      testid={testid}
      header={header}
      items={items}
      position={position}
      menuRef={ref}
      onKeyDown={onKeyDown}
      onChoose={(id) => {
        onClose();
        onChoose(id);
      }}
    />
  );
}

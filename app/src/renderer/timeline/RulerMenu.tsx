// The ruler's menu (m5c-ui-toolbar-ruler; UI redesign 11.1, "The ruler's
// menu"; ruler-markers' contextmenu) on the shared .menu: .mh with the
// position, then the items of ruler-menu.ts with their gestures in kbd, a
// separator before Add marker here. A disabled item is aria-disabled with its
// reason at its right in place of its key (the report's .mi rule, as
// m5c-ui-sends' menus; 11.1, "Styles"). The keyboard is menu-popup.ts's.

import { Fragment, type KeyboardEvent, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { useMenuPopup } from './menu-popup';
import type { PopupPosition } from './popup';
import type { MenuItem, RulerMenuId } from './ruler-menu';

interface Frame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

// The items of a menu model: a separator between groups; its key in kbd; a
// disabled item aria-disabled with its reason in a <small> instead.
export function MenuItems<Id extends string>({ t, items, testid, onChoose }: { t: T; items: readonly MenuItem<Id>[]; testid: string; onChoose: (id: Id) => void }) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {i > 0 && items[i - 1]!.group !== item.group ? <hr /> : null}
          {item.head === undefined ? null : <div className="mh">{item.head}</div>}
          <button
            type="button"
            className={item.checked ? 'mi chk' : 'mi'}
            role={item.role ?? 'menuitem'}
            data-testid={item.testid ?? `${testid}-${item.id}`}
            tabIndex={-1}
            aria-checked={item.role === 'menuitemradio' || item.role === 'menuitemcheckbox' ? item.checked === true : undefined}
            aria-disabled={item.disabled ? true : undefined}
            onClick={() => {
              if (!item.disabled) onChoose(item.id);
            }}
          >
            {item.text ?? t(item.label)}
            {item.disabled && item.reason ? <small>{item.reason}</small> : item.hint ? <small>{item.hint}</small> : item.key === '' ? null : <kbd>{item.key}</kbd>}
          </button>
        </Fragment>
      ))}
    </>
  );
}

export function RulerMenuView({ t, header, items, onChoose, position, menuRef, onKeyDown }: { t: T; header: string; items: readonly MenuItem<RulerMenuId>[]; onChoose: (id: RulerMenuId) => void } & Frame) {
  return (
    <div
      className="menu ruler-menu"
      id="ruler-menu"
      data-testid="ruler-menu"
      data-popup=""
      role="menu"
      aria-label={t('rulerMenu.label')}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="mh">{header}</div>
      <MenuItems t={t} items={items} testid="ruler-menu" onChoose={onChoose} />
    </div>
  );
}

export function RulerMenu({ header, items, at, onChoose, onClose }: { header: string; items: readonly MenuItem<RulerMenuId>[]; at: PopupPosition; onChoose: (id: RulerMenuId) => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return <RulerMenuView t={t} header={header} items={items} onChoose={onChoose} position={position} menuRef={ref} onKeyDown={onKeyDown} />;
}

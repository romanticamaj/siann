// The keyboard and the focus of the toolbar's, the ruler's and the marker
// head's menus (m5c-ui-toolbar-ruler; the track menu's pattern, TrackMenu.tsx):
// usePopup keeps the menu in the window and closes it on a press outside; the
// focus goes to the checked item, else the first enabled one; the arrows,
// Home and End move it among the enabled items; Escape and Tab close it. An
// item disabled with its reason is aria-disabled (it keeps its tooltip), so
// it is skipped here and its click does nothing.

import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

import { stepFocus, usePopup, type PopupPosition } from './popup';

export interface MenuPopup {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly position: { readonly left: number; readonly top: number };
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export function useMenuPopup(at: PopupPosition, onClose: () => void): MenuPopup {
  const ref = useRef<HTMLDivElement | null>(null);
  const position = usePopup(ref, at, onClose);
  const enabled = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('.mi:not([aria-disabled="true"])') ?? []);
  useLayoutEffect(() => {
    const checked = ref.current?.querySelector<HTMLElement>('.mi[aria-checked="true"]:not([aria-disabled="true"])');
    (checked ?? enabled()[0] ?? ref.current)?.focus({ preventScroll: true });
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
  return { ref, position, onKeyDown };
}

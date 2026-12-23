// A small panel or menu opened from a control (m5c-ui-add-track): it is kept
// inside the window, closes on a press outside it, and gives the focus back
// to where it was when it closes with the focus inside. Its root carries
// data-popup, so the shell's focus keys leave it alone (Shell.tsx placeOf),
// and tabIndex -1, so a press on its own background keeps the focus in it.
// A press on the control that opened it (aria-controls names the popup's id)
// is that control's to answer, and so is a press in a menu one of its
// controls opened at the page's level (data-child-popup, the input picker's).

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface PopupPosition {
  readonly x: number;
  readonly y: number;
}

export function usePopup(ref: RefObject<HTMLElement | null>, { x, y }: PopupPosition, onClose: () => void): { readonly left: number; readonly top: number } {
  const [at, setAt] = useState({ left: x, top: y });
  const close = useRef(onClose);
  close.current = onClose;
  // Every size change keeps it inside the window (a bus has two rows fewer).
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const left = Math.max(0, Math.min(x, window.innerWidth - box.width));
    const top = Math.max(0, Math.min(y, window.innerHeight - box.height));
    setAt((current) => (current.left === left && current.top === top ? current : { left, top }));
  });
  useLayoutEffect(() => {
    const popup = ref.current;
    const opener = document.activeElement;
    const zone = popup?.closest<HTMLElement>('[data-zone]') ?? null;
    return () => {
      if (!popup?.contains(document.activeElement)) return;
      const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : zone;
      back?.focus({ preventScroll: true });
    };
  }, [ref]);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element;
      const popup = ref.current;
      if (!popup || popup.contains(target) || target.closest?.(`[aria-controls="${popup.id}"]`) || target.closest?.('[data-child-popup]')) return;
      close.current();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [ref]);
  return at;
}

// Steps the focus through a popup's controls, wrapping at both ends.
export function stepFocus(items: readonly HTMLElement[], step: 1 | -1): void {
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? (step === 1 ? 0 : items.length - 1) : (at + step + items.length) % items.length;
  items[next]!.focus();
}

// The keys of the accepted design's dialogs (m5c-ui-export; UI redesign
// 11.2): every key stays in the dialog, away from the window's dispatcher,
// Escape is Cancel and Enter the primary button, unless a button has the
// focus. A key of an input-method composition is the input method's: it
// neither confirms nor cancels.

import { composingKey } from '../keys/dispatcher';

export interface DialogKey {
  readonly key: string;
  readonly target: unknown;
  readonly nativeEvent: { readonly isComposing?: boolean; readonly keyCode?: number };
  stopPropagation(): void;
  preventDefault(): void;
}

export function dialogKeyDown(event: DialogKey, cancel: () => void, confirm?: () => void): void {
  event.stopPropagation();
  if (composingKey(event.nativeEvent)) {
    // Or the browser's own Escape would close the <dialog>.
    if (event.key === 'Escape') event.preventDefault();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    cancel();
  } else if (event.key === 'Enter' && confirm && (event.target as Element).tagName !== 'BUTTON') {
    event.preventDefault();
    confirm();
  }
}

// A question's keys (m5c-ui-feedback-window; UI redesign 11.1, "What is
// asked"): the safe answer is the default. Enter anywhere in the dialog but
// on another button presses it; Enter on the button that cannot be undone
// (`data-unsafe`) does nothing, so only Space or a click presses that one;
// Escape is the safe answer, or the dialog's Cancel where Enter's default
// is not one (the missing project's Locate folder…).
export function askKeyDown(event: DialogKey, safe: () => void, escape: () => void = safe): void {
  event.stopPropagation();
  if (composingKey(event.nativeEvent)) {
    if (event.key === 'Escape') event.preventDefault();
    return;
  }
  const target = event.target as { readonly tagName?: string; hasAttribute?(name: string): boolean };
  if (event.key === 'Escape') {
    event.preventDefault();
    escape();
  } else if (event.key === 'Enter') {
    if (target.tagName !== 'BUTTON') {
      event.preventDefault();
      safe();
    } else if (target.hasAttribute?.('data-unsafe')) {
      event.preventDefault();
    }
  }
}

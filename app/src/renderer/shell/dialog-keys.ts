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

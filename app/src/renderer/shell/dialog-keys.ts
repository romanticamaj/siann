// The keys of the accepted design's dialogs (m5c-ui-export; UI redesign
// 11.2): every key stays in the dialog, away from the window's dispatcher,
// Escape is Cancel and Enter the primary button, unless a button has the
// focus.

export interface DialogKey {
  readonly key: string;
  readonly target: unknown;
  readonly nativeEvent: { readonly isComposing?: boolean; readonly keyCode?: number };
  stopPropagation(): void;
  preventDefault(): void;
}

export function dialogKeyDown(event: DialogKey, cancel: () => void, confirm?: () => void): void {
  event.stopPropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    cancel();
  } else if (event.key === 'Enter' && confirm && (event.target as Element).tagName !== 'BUTTON') {
    event.preventDefault();
    confirm();
  }
}

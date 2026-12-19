// The keys of the accepted design's dialogs (m5c-ui-export; UI redesign
// 11.2): every key stays in the dialog, away from the window's dispatcher,
// and Escape is Cancel.

export interface DialogKey {
  readonly key: string;
  stopPropagation(): void;
  preventDefault(): void;
}

export function dialogKeyDown(event: DialogKey, cancel: () => void): void {
  event.stopPropagation();
  if (event.key !== 'Escape') return;
  event.preventDefault();
  cancel();
}

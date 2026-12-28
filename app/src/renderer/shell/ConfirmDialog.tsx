// A confirmation before a destructive action (UI redesign spec 3.3: Shift+
// Delete removes the selected tracks "with confirmation"; m5-ui-edit-basics).
// A modal <dialog> with role alertdialog: the message, then Cancel (focused
// first, so Enter alone never removes anything) and the action. Its own
// keydown handler keeps every key from the shell's dispatcher, as the About
// panel's does, and Escape cancels. All text comes from the catalogs. A
// message changed while open focuses Cancel again. A detail (a file's whole
// path: the plugin picker's question, m5c-ui-inserts) is shown under the
// message as code; the action is the danger button unless the tone is primary
// (an ordinary primary button, never violet: UI redesign 11.2).

import { useEffect, useRef, type KeyboardEvent } from 'react';

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  // A sentence under the message, before the detail.
  readonly note?: string;
  readonly detail?: string;
  readonly tone?: 'danger' | 'primary';
}

// The action's class by its tone, as a literal table (the class check).
const TONE_CLASS = { danger: 'danger', primary: 'primary' } as const;

export function ConfirmDialog({ open, message, confirmLabel, cancelLabel, onConfirm, onCancel, note, detail, tone = 'danger' }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      cancel.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  // A message changed while open (the summary was rebuilt and is asked
  // again): Cancel takes the focus back, so Enter alone never confirms it.
  const shown = useRef(message);
  useEffect(() => {
    if (shown.current === message) return;
    shown.current = message;
    if (open) cancel.current?.focus();
  }, [open, message]);
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    }
  };
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      data-testid="confirm-dialog"
      role="alertdialog"
      aria-describedby="confirm-dialog-message"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={onKeyDown}
    >
      <p id="confirm-dialog-message" className="confirm-dialog-message">
        {note === undefined ? message : <b>{message}</b>}
        {note === undefined ? null : <span className="confirm-dialog-note">{note}</span>}
        {detail === undefined ? null : (
          <code className="confirm-dialog-detail" data-testid="confirm-detail">
            {detail}
          </code>
        )}
      </p>
      <div className="confirm-dialog-buttons">
        <button type="button" ref={cancel} data-testid="confirm-cancel" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" className={TONE_CLASS[tone]} data-testid="confirm-ok" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

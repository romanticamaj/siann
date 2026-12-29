// The first-use question (m5c-ui-inserts; UI redesign 11.1 D5, D10): before
// SIANN loads a plugin it has not run on this computer, it asks, naming the
// file. The shared dialog rules draw it (layout.css's .dlg.ask, accepted by
// the maintainer 2026-12-21 as the look of every dialog), as the export's
// question: the title, .bd with the sentence and the file's whole path (the
// mockup's .code), .ft with Cancel (.btn.quiet, focused first, so Enter alone
// allows nothing) and the action (.btn.primary, the dialogs' lit primary,
// never the agent violet: 11.2). A modal <dialog> with role alertdialog,
// opened while mounted; its keydown handler keeps every key from the shell's
// dispatcher, and Escape cancels. The mockup asks inside the picker (inserts-a
// pkChoose), with its violet .btn.primary; a lit one there would be a second
// rule for what .dlg .btn.primary draws, so the question is this dialog.

import { useEffect, useId, useRef, type KeyboardEvent } from 'react';

import { useT } from '../i18n/t';
import { askKeyDown, type DialogKey } from '../shell/dialog-keys';

export interface AllowDialogProps {
  // The install's name and its file's whole path.
  readonly name: string;
  readonly path: string;
  // The action's words: "Allow and insert" in the picker, "Allow" on a slot.
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

// Allowing a plugin cannot be taken back by session.undo (UI redesign 11.1,
// "What is asked"): Cancel is the safe answer, for Enter on the dialog and for
// Escape; Enter on Allow (data-unsafe) does nothing, Space or a click presses
// it.
export function allowKeyDown(event: DialogKey, cancel: () => void): void {
  askKeyDown(event, cancel);
}

export function AllowDialog({ name, path, confirmLabel, onConfirm, onCancel }: AllowDialogProps) {
  const t = useT();
  const ref = useRef<HTMLDialogElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    cancel.current?.focus();
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => allowKeyDown(event, onCancel);
  return (
    <dialog
      ref={ref}
      className="dlg ask"
      data-testid="allow-dialog"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={onKeyDown}
    >
      <h3 id={`${id}-title`}>{t('picker.allowQuestion', { name })}</h3>
      <div className="bd" id={`${id}-body`}>
        <p>{t('picker.allowBody')}</p>
        <code className="code" data-testid="allow-path">
          {path}
        </code>
      </div>
      <div className="ft">
        <button type="button" ref={cancel} className="btn quiet" data-testid="allow-cancel" onClick={onCancel}>
          {t('confirm.cancel')}
        </button>
        <button type="button" className="btn primary" data-testid="allow-ok" data-unsafe="true" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

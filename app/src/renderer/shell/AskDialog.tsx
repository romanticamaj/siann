// A question (m5c-ui-feedback-window; UI redesign 11.1, "What is asked"): the
// shared dialog's markup, `dialog.dlg.ask` with the question as its title,
// the consequence (and whether it can be undone) as its body and verbs on its
// buttons, as the arrange mockup's dialogs draw it. It is asked only before
// what session.undo cannot take back. The safe button is the default and has
// the focus; Enter anywhere but on another button presses it, Enter on the
// button that cannot be undone does nothing, Escape is the safe answer
// (askKeyDown). Every key stays in the dialog, away from the dispatcher.

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

import { askKeyDown } from './dialog-keys';

export interface AskButton {
  // Names the button in its test id (`<dialog>-<id>`), so a test does not depend on its place; else its index.
  readonly id?: string;
  readonly label: string;
  readonly kind: 'quiet' | 'primary' | 'danger' | 'plain';
  // The default answer (else the primary button, else the first).
  readonly safe?: boolean;
  // Cannot be undone: Enter never presses it.
  readonly unsafe?: boolean;
  // Sits at the start of the row (the mockup's left-hand button, its own
  // style="margin-right:auto"; never a class "start", which the start view's
  // `.start-view .start` would draw as its card).
  readonly start?: boolean;
  // Escape's answer when it is not the default (else the default's).
  readonly escape?: boolean;
  readonly run: () => void;
}

export function safeIndex(buttons: readonly AskButton[]): number {
  const marked = buttons.findIndex((b) => b.safe);
  if (marked >= 0) return marked;
  const primary = buttons.findIndex((b) => b.kind === 'primary');
  return primary >= 0 ? primary : 0;
}

export interface AskDialogViewProps {
  readonly testId: string;
  // The question's own root class beside dlg ask (ASK_CLASS), for a shell.css rule of its own.
  readonly variant?: keyof typeof ASK_CLASS;
  readonly title: ReactNode;
  readonly body?: ReactNode;
  readonly hint?: ReactNode;
  readonly buttons: readonly AskButton[];
}

// The root classes: the shared dlg ask, and a question's own class.
const ASK_CLASS = { plain: 'dlg ask', missingProject: 'dlg ask missing-project' } as const;

function buttonClass(button: AskButton): string {
  return ['btn', button.kind === 'plain' ? '' : button.kind].filter(Boolean).join(' ');
}

export function AskDialogView({ testId, variant = 'plain', title, body, hint, buttons, dialogRef, safeRef, onKeyDown, onCancel }: AskDialogViewProps & {
  readonly dialogRef?: (el: HTMLDialogElement | null) => void;
  readonly safeRef?: (el: HTMLButtonElement | null) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
  readonly onCancel?: (event: { preventDefault(): void }) => void;
}) {
  const safe = safeIndex(buttons);
  return (
    <dialog
      ref={dialogRef}
      className={ASK_CLASS[variant]}
      data-testid={testId}
      role="alertdialog"
      aria-labelledby={`${testId}-title`}
      aria-describedby={body === undefined ? undefined : `${testId}-body`}
      onKeyDown={onKeyDown}
      onCancel={onCancel}
    >
      <h3 id={`${testId}-title`}>{title}</h3>
      {body !== undefined || hint !== undefined ? (
        <div className="bd">
          {body !== undefined ? <p id={`${testId}-body`}>{body}</p> : null}
          {hint !== undefined ? <p className="hint">{hint}</p> : null}
        </div>
      ) : null}
      <div className="ft">
        {buttons.map((button, i) => (
          <button
            key={i}
            type="button"
            className={buttonClass(button)}
            style={button.start ? { marginRight: 'auto' } : undefined}
            data-testid={`${testId}-${button.id ?? i}`}
            data-default={i === safe ? 'true' : undefined}
            data-unsafe={button.unsafe ? 'true' : undefined}
            ref={i === safe ? safeRef : undefined}
            onClick={button.run}
          >
            {button.label}
          </button>
        ))}
      </div>
    </dialog>
  );
}

export interface AskDialogProps extends AskDialogViewProps {
  readonly open: boolean;
}

// The question, modal while open; the safe button takes the focus each time
// it opens and whenever its words change while open.
export function AskDialog({ open, ...view }: AskDialogProps) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const safe = useRef<HTMLButtonElement | null>(null);
  const runSafe = () => view.buttons[safeIndex(view.buttons)]?.run();
  const runEscape = () => (view.buttons.find((b) => b.escape) ?? view.buttons[safeIndex(view.buttons)])?.run();
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      safe.current?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);
  const words = typeof view.title === 'string' ? view.title : '';
  const shown = useRef(words);
  useEffect(() => {
    if (shown.current === words) return;
    shown.current = words;
    if (open) safe.current?.focus();
  }, [open, words]);
  return (
    <AskDialogView
      {...view}
      dialogRef={(el) => {
        dialog.current = el;
      }}
      safeRef={(el) => {
        safe.current = el;
      }}
      onKeyDown={(event) => askKeyDown(event, runSafe, runEscape)}
      onCancel={(event) => {
        event.preventDefault();
        runEscape();
      }}
    />
  );
}

// Rename Project (m5c-ui-export; UI redesign 11.1) in the accepted design's
// dialog chrome: the session's name in a field, what the rename does not
// touch, and the engine's refusal or the edit guard's reason under it.
// RenameController holds the state and sends the command.

import { useEffect, useRef, useSyncExternalStore, type Ref } from 'react';

import { refusalLine } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import { useLocale, useT, type T } from '../i18n/t';
import type { RenameController, RenameView } from '../model/rename';
import { useEditGuard } from '../plans/heard-context';
import { dialogKeyDown } from './dialog-keys';

export interface RenameDialogViewProps {
  readonly view: RenameView;
  // The edit guard's reason while a proposal is heard, else null.
  readonly guard: string | null;
  readonly locale: Locale;
  readonly t: T;
  readonly onName: (name: string) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly dialogRef?: Ref<HTMLDialogElement>;
  readonly nameRef?: Ref<HTMLInputElement>;
}

export function RenameDialogView({ view, guard, locale, t, onName, onConfirm, onCancel, dialogRef, nameRef }: RenameDialogViewProps) {
  const error = guard ?? (view.error ? refusalLine(view.error.code, view.error.message, locale) : null);
  const ready = guard === null && !view.busy && view.name.trim() !== '';
  return (
    <dialog
      ref={dialogRef}
      className="dlg"
      data-testid="rename-dialog"
      aria-labelledby="rename-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => {
        dialogKeyDown(event, onCancel);
        if (event.key !== 'Enter' || (event.target as Element).tagName === 'BUTTON') return;
        event.preventDefault();
        if (ready) onConfirm();
      }}
    >
      <h3 id="rename-title">{t('rename.title')}</h3>
      <div className="bd">
        <div className="frow">
          <span id="rename-name-label">{t('rename.name')}</span>
          <div>
            <input
              ref={nameRef}
              type="text"
              className={`input${view.error !== null ? ' bad' : ''}`}
              data-testid="rename-name"
              aria-labelledby="rename-name-label"
              aria-invalid={view.error !== null}
              aria-describedby="rename-hint"
              autoComplete="off"
              value={view.name}
              onChange={(event) => onName(event.target.value)}
            />
          </div>
        </div>
        <div id="rename-hint" className="hint">
          {t('rename.folder')}
        </div>
        {error !== null ? (
          <div className="hint" role="alert" data-testid="rename-error">
            {error}
          </div>
        ) : null}
      </div>
      <div className="ft">
        <button type="button" className="btn quiet" data-testid="rename-cancel" onClick={onCancel}>
          {t('confirm.cancel')}
        </button>
        <button type="button" className="btn primary" data-testid="rename-ok" disabled={!ready} onClick={onConfirm}>
          {t('rename.confirm')}
        </button>
      </div>
    </dialog>
  );
}

export function RenameDialog({ controller }: { readonly controller: RenameController }) {
  const open = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().open);
  return open ? <OpenRename controller={controller} /> : null;
}

function OpenRename({ controller }: { readonly controller: RenameController }) {
  const t = useT();
  const locale = useLocale();
  const guard = useEditGuard();
  const ref = useRef<HTMLDialogElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => {
    ref.current?.showModal();
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <RenameDialogView
      dialogRef={ref}
      nameRef={field}
      view={view}
      guard={guard}
      locale={locale}
      t={t}
      onName={(name) => controller.setName(name)}
      onConfirm={() => void controller.confirm()}
      onCancel={() => controller.cancel()}
    />
  );
}

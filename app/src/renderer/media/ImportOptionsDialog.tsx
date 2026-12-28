// The import options dialog (m5c-ui-media-meter; UI redesign 11.1, "Import
// options"; the mix-ai mockup's dialogs, 匯入選項) in the accepted design's
// .dlg chrome: the title counts the files, a line names them, three options
// (.radio: the media list only; on the selected audio track one after
// another from the cursor, disabled with its reason without one; each file
// on a new track, all from the cursor), the formats hint, "Remember my
// choice" (.chkrow), Cancel and Import. Enter imports, Escape cancels
// (dialog-keys.ts). ImportOptions (model/import-options.ts) holds the state.

import { useContext, useEffect, useRef, useSyncExternalStore, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { modeAvailable, type ImportOptions, type ImportOptionsView } from '../model/import-options';
import { acceptedFormats } from '../model/media-bridge';
import type { ImportMode } from '../model/media-import';
import { CapabilitiesContext } from '../shell/Capable';
import { dialogKeyDown } from '../shell/dialog-keys';

export interface ImportOptionsDialogViewProps {
  readonly view: ImportOptionsView;
  readonly formats: readonly string[];
  readonly sessionRate: number;
  readonly t: T;
  readonly onMode: (mode: ImportMode) => void;
  readonly onRemember: (remember: boolean) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly dialogRef?: Ref<HTMLDialogElement>;
}

const khz = (rate: number) => String(Number((rate / 1000).toFixed(1)));

export function ImportOptionsDialogView({ view, formats, sessionRate, t, onMode, onRemember, onConfirm, onCancel, dialogRef }: ImportOptionsDialogViewProps) {
  const track = view.context.track;
  const option = (mode: ImportMode, label: string, reason: string | null) => {
    const available = modeAvailable(mode, view.context);
    return (
      <label key={mode}>
        <input type="radio" name="import-mode" data-testid={`import-mode-${mode}`} checked={view.mode === mode} disabled={!available} onChange={() => onMode(mode)} />
        {label}
        {!available && reason !== null ? <small data-testid={`import-mode-${mode}-reason`}>{reason}</small> : null}
      </label>
    );
  };
  return (
    <dialog
      ref={dialogRef}
      className="dlg import-options"
      data-testid="import-dialog"
      aria-labelledby="import-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => dialogKeyDown(event, onCancel, onConfirm)}
    >
      <h3 id="import-title">{t('import.title', { count: view.paths.length })}</h3>
      <div className="bd">
        <p className="hint" data-testid="import-names" dir="auto">
          {view.names.join(t('import.separator'))}
        </p>
        <div className="radio" role="radiogroup" aria-labelledby="import-title">
          {option('list', t('import.list'), null)}
          {/* An option whose command the engine does not list is left out (11.2). */}
          {view.context.canPlace ? option('track', track ? t('import.track', { track: track.name }) : t('import.trackPlain'), track ? null : t('import.trackReason')) : null}
          {view.context.canPlace && view.context.canAddTrack ? option('tracks', t('import.tracks'), null) : null}
        </div>
        <p className="hint" data-testid="import-hint">
          {t('import.hint', { khz: khz(sessionRate), formats: formats.map((format) => format.toUpperCase()).join(t('import.separator')) })}
        </p>
        <label className="chkrow">
          <input type="checkbox" data-testid="import-remember" checked={view.remember} onChange={(event) => onRemember(event.target.checked)} />
          {t('import.remember')}
        </label>
      </div>
      <div className="ft">
        <button type="button" className="btn quiet" data-testid="import-cancel" onClick={onCancel}>
          {t('import.cancel')}
        </button>
        <button type="button" className="btn primary" data-testid="import-confirm" onClick={onConfirm}>
          {t('import.confirm')}
        </button>
      </div>
    </dialog>
  );
}

// The dialog while the options are open; nothing otherwise.
export function ImportOptionsDialog({ options, sessionRate }: { readonly options: ImportOptions; readonly sessionRate: () => number }) {
  const open = useSyncExternalStore(options.subscribe, () => options.getSnapshot().open);
  return open ? <OpenImportOptions options={options} sessionRate={sessionRate} /> : null;
}

function OpenImportOptions({ options, sessionRate }: { readonly options: ImportOptions; readonly sessionRate: () => number }) {
  const t = useT();
  const capabilities = useContext(CapabilitiesContext);
  const ref = useRef<HTMLDialogElement | null>(null);
  const view = useSyncExternalStore(options.subscribe, options.getSnapshot);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('input[type=radio]:checked')?.focus();
  }, []);
  return (
    <ImportOptionsDialogView
      dialogRef={ref}
      view={view}
      formats={acceptedFormats(capabilities)}
      sessionRate={sessionRate()}
      t={t}
      onMode={(mode) => options.setMode(mode)}
      onRemember={(remember) => options.setRemember(remember)}
      onConfirm={() => options.confirm()}
      onCancel={() => options.cancel()}
    />
  );
}

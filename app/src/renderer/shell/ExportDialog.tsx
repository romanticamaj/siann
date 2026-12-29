// Export Audio Mixdown (m5c-ui-export; UI redesign 11.1), from the accepted
// mockup's markup (UX review, arrange/mockup.html, #exDlg and the "already
// exists" dialog): the name with .wav, the whole project or between the
// locators with from, to and length, the fixed format and where the file
// goes; the bar and the state while the render runs; then Show in File
// Manager. The bar has no percentage unless the job reports one, and while
// the render runs every control waits, since the engine cannot cancel it.
// ExportController holds the state; the views draw it, so the tests render
// them without a DOM.

import { useEffect, useRef, useSyncExternalStore, type Ref } from 'react';

import { refusalLine } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import { useLocale, useT, type T } from '../i18n/t';
import type { TempoPoint } from '../model/document';
import { exportRanges, formatLength, renderBytes, renderFolder, RENDER_SUFFIX, type ExportChoice, type ExportRange, type ExportRanges } from '../model/export';
import type { ExportController, ExportView } from '../model/export-controller';
import type { SessionClient } from '../model/session-client';
import { formatPosition } from '../timeline/transport-time';
import { askKeyDown, dialogKeyDown } from './dialog-keys';

export interface ExportDialogViewProps {
  readonly view: ExportView;
  readonly bundle: string | null;
  readonly sampleRate: number;
  readonly tempo: readonly TempoPoint[];
  readonly ranges: ExportRanges;
  readonly locale: Locale;
  readonly t: T;
  readonly platform: 'mac' | 'other';
  readonly onName: (name: string) => void;
  readonly onChoice: (choice: ExportChoice) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly onShow: () => void;
  readonly dialogRef?: Ref<HTMLDialogElement>;
  readonly nameRef?: Ref<HTMLInputElement>;
  readonly goRef?: Ref<HTMLButtonElement>;
}

// The state beside the bar: what the job is doing, or what it made.
function stateText({ job }: ExportView, t: T): string {
  if (job.state === 'queued') return t('export.queued');
  if (job.state === 'running') return job.progress === null ? t('export.rendering') : t('export.renderingPercent', { percent: Math.round(job.progress * 100) });
  if (job.state !== 'done' || !job.result) return '';
  const { frames, sampleRate } = job.result;
  return t('export.done', { length: formatLength(BigInt(frames), sampleRate, false), size: (renderBytes(job.result) / 1e6).toFixed(1) });
}

export function ExportDialogView({ view, bundle, sampleRate, tempo, ranges, locale, t, platform, onName, onChoice, onConfirm, onCancel, onShow, dialogRef, nameRef, goRef }: ExportDialogViewProps) {
  const { job, busy } = view;
  const done = job.state === 'done';
  const span = ({ start, frames }: ExportRange) => `${formatPosition(start, tempo, sampleRate, 'bars')} – ${formatPosition(start + frames, tempo, sampleRate, 'bars')} · ${formatLength(frames, sampleRate, true)}`;
  const error = view.nameError !== null ? t(view.nameError) : view.gone ? t('export.gone') : job.error ? refusalLine(job.error.code, job.error.message, locale) : null;
  const ready = view.nameError === null && ranges.whole !== null && ranges[view.choice] !== null;
  const act = () => {
    if (done) onShow();
    else if (ready && !busy) onConfirm();
  };
  const range = (choice: ExportChoice, label: string, missing: string) => (
    <label>
      <input type="radio" name="export-range" data-testid={`export-range-${choice}`} checked={view.choice === choice} disabled={busy || ranges[choice] === null} onChange={() => onChoice(choice)} />
      {label}
      <small>{ranges[choice] === null ? missing : span(ranges[choice])}</small>
    </label>
  );
  return (
    <dialog
      ref={dialogRef}
      className="dlg"
      tabIndex={-1}
      data-testid="export-dialog"
      data-state={job.state}
      aria-labelledby="export-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => {
        dialogKeyDown(event, onCancel, () => {
          if (!done) act();
        });
      }}
    >
      <h3 id="export-title">{t('export.title')}</h3>
      <div className="bd">
        <div className="frow">
          <span id="export-name-label">{t('export.name')}</span>
          <div>
            <input
              ref={nameRef}
              type="text"
              className={`input${view.nameError !== null ? ' bad' : ''}`}
              data-testid="export-name"
              aria-labelledby="export-name-label"
              aria-invalid={view.nameError !== null}
              aria-describedby={error !== null ? 'export-error' : undefined}
              spellCheck={false}
              autoComplete="off"
              value={view.name}
              disabled={busy}
              onChange={(event) => onName(event.target.value)}
            />
            <span className="hint">{RENDER_SUFFIX}</span>
          </div>
        </div>
        <div className="frow">
          <span id="export-range-label">{t('export.range')}</span>
          <div className="radio" role="radiogroup" aria-labelledby="export-range-label">
            {range('whole', t('export.whole'), t('export.noClips'))}
            {range('locators', t('export.locators'), t('export.noLocators'))}
          </div>
        </div>
        <div className="frow">
          <span>{t('export.format')}</span>
          <div className="ro">
            <span className="mono">{t('export.formatValue', { khz: sampleRate / 1000 })}</span>
            <span className="hint">{t('export.formatFixed')}</span>
          </div>
        </div>
        <div className="frow">
          <span>{t('export.saveTo')}</span>
          <div className="hint">
            {bundle === null ? '' : renderFolder(bundle)}
            <b data-testid="export-file">{`${view.name}${RENDER_SUFFIX}`}</b>
          </div>
        </div>
        {error !== null ? (
          <div id="export-error" className="hint" role="alert" data-testid="export-error">
            {error}
          </div>
        ) : null}
      </div>
      <div className="ft">
        <span
          className={`prog${job.state === 'idle' || job.state === 'failed' ? '' : ' on'}${busy && job.progress === null ? ' wait' : ''}`}
          role="progressbar"
          aria-labelledby="export-title"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={job.progress === null ? undefined : Math.round(job.progress * 100)}
        >
          <i style={job.progress === null ? undefined : { width: `${job.progress * 100}%` }} />
        </span>
        <span className="hint" role="status" data-testid="export-state">
          {stateText(view, t)}
        </span>
        <button type="button" className="btn quiet" data-testid="export-cancel" disabled={busy} onClick={onCancel}>
          {done ? t('export.close') : t('confirm.cancel')}
        </button>
        <button type="button" ref={goRef} className="btn primary" data-testid="export-go" disabled={busy || (!done && !ready)} onClick={act}>
          {done ? t(platform === 'mac' ? 'export.showFinder' : 'export.show') : t('export.go')}
        </button>
      </div>
    </dialog>
  );
}

export interface ExistsDialogViewProps {
  readonly asking: NonNullable<ExportView['asking']>;
  readonly t: T;
  readonly onCancel: () => void;
  readonly onNext: () => void;
  readonly onReplace: () => void;
  readonly dialogRef?: Ref<HTMLDialogElement>;
  readonly nextRef?: Ref<HTMLButtonElement>;
}

// The file exists: the title says so, the body what Replace would do, and the
// safe answer is the default; Enter on Replace, which cannot be undone, does
// nothing (askKeyDown, m5c-ui-feedback-window).
export function ExistsDialogView({ asking, t, onCancel, onNext, onReplace, dialogRef, nextRef }: ExistsDialogViewProps) {
  return (
    <dialog
      ref={dialogRef}
      className="dlg ask"
      data-testid="export-exists"
      role="alertdialog"
      aria-labelledby="export-exists-title"
      aria-describedby="export-exists-body"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => askKeyDown(event, onNext, onCancel)}
    >
      <h3 id="export-exists-title">{t('export.existsTitle', { name: asking.name })}</h3>
      <div className="bd">
        <p id="export-exists-body">{t('export.existsBody')}</p>
      </div>
      <div className="ft">
        <button type="button" className="btn quiet" data-testid="export-exists-cancel" onClick={onCancel}>
          {t('confirm.cancel')}
        </button>
        <button type="button" ref={nextRef} className="btn primary" data-testid="export-next" onClick={onNext}>
          {t('export.saveAs', { name: asking.next })}
        </button>
        <button type="button" className="btn danger" data-testid="export-replace" data-unsafe="true" onClick={onReplace}>
          {t('export.replace')}
        </button>
      </div>
    </dialog>
  );
}

// Opened when mounted: the question is mounted only while it is asked.
function ExistsDialog(props: ExistsDialogViewProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const next = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    ref.current?.showModal();
    next.current?.focus();
  }, []);
  return <ExistsDialogView {...props} dialogRef={ref} nextRef={next} />;
}

export interface ExportDialogProps {
  readonly controller: ExportController;
  readonly client: SessionClient;
  readonly bundle: string | null;
  readonly platform: 'mac' | 'other';
}

export function ExportDialog(props: ExportDialogProps) {
  const open = useSyncExternalStore(props.controller.subscribe, () => props.controller.getSnapshot().open);
  return open ? <OpenExport {...props} /> : null;
}

function OpenExport({ controller, client, bundle, platform }: ExportDialogProps) {
  const t = useT();
  const locale = useLocale();
  const ref = useRef<HTMLDialogElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const go = useRef<HTMLButtonElement | null>(null);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
  );
  useEffect(() => {
    ref.current?.showModal();
    field.current?.focus();
    field.current?.select();
  }, []);
  // The focus stays in the dialog, or its keys would reach the window's commands:
  // on the dialog itself while every control waits, then on what comes next.
  const waiting = view.busy;
  const asking = view.asking !== null;
  const state = view.job.state;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current && !asking) {
      if (waiting) ref.current?.focus();
      else if (state === 'done') go.current?.focus();
      else if (!ref.current?.contains(document.activeElement) || document.activeElement === ref.current) field.current?.focus();
    }
    opened.current = true;
  }, [waiting, asking, state]);
  return (
    <>
      <ExportDialogView
        dialogRef={ref}
        nameRef={field}
        goRef={go}
        view={view}
        bundle={bundle}
        sampleRate={snapshot?.root?.sampleRate ?? 0}
        tempo={snapshot?.root?.tempo ?? []}
        ranges={exportRanges(snapshot)}
        locale={locale}
        t={t}
        platform={platform}
        onName={(name) => controller.setName(name)}
        onChoice={(choice) => controller.setChoice(choice)}
        onConfirm={() => void controller.confirm()}
        onCancel={() => controller.cancel()}
        onShow={() => void controller.show()}
      />
      {view.asking ? <ExistsDialog asking={view.asking} t={t} onCancel={() => controller.cancelReplace()} onNext={() => controller.saveAsNext()} onReplace={() => controller.replace()} /> : null}
    </>
  );
}

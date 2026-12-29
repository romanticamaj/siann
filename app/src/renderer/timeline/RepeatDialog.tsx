// Ctrl+K's dialog (m5c-ui-feedback-window; UI redesign 3.2 and 11.1; the
// arrange mockup's dialogs, section 12): the shared dialog (`dialog.dlg`,
// h3, `.bd`, `.ft`), its title naming the clip by its title strip's words
// ("Repeat “Chorus A”", or the count of several clips), its `.frow` the label
// "Number of copies" and a span holding a stepper 1 to MAX_REPEAT (Up and
// Down change it) and its hint,
// a strip that draws the selection and its copies, one sentence saying where
// the copies go in the ruler's bar.beat.sixteenth, a warning in the warn
// colour when a copy overlaps another clip of the same track, and the button
// "Repeat N times". Enter repeats (it is undoable), Escape cancels; every key
// stays in the dialog. `.stepper` and `.strip` are shell.css rules under
// `.repeat-dialog`.

import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';

import { useT } from '../i18n/t';
import { CANCEL_CHORD, COMMIT_CHORD, currentPlatform, formatChord } from '../keys/chord-label';
import type { ClipEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { dialogKeyDown } from '../shell/dialog-keys';
import { clipTitle } from './clip-title';
import { MAX_REPEAT } from './edit-commands';
import { parseRepeatCount, repeatPreview, stepRepeatCount, type RepeatPreview } from './repeat-preview';

// The strip draws at most a row of copies, then "+N".
export const STRIP_MAX = 16;

const A = '\u0001';
const B = '\u0002';

export interface RepeatDialogViewProps {
  readonly text: string;
  readonly preview: RepeatPreview | null;
  // The selected clips' titles (clip-title.ts): one names the dialog, several are counted.
  readonly names: readonly string[];
  readonly trackName: (trackId: string) => string;
  readonly onText: (text: string) => void;
  readonly onStep: (delta: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly dialogRef?: Ref<HTMLDialogElement>;
  readonly fieldRef?: Ref<HTMLInputElement>;
}

export function RepeatDialogView({ text, preview, names, trackName, onText, onStep, onConfirm, onCancel, dialogRef, fieldRef }: RepeatDialogViewProps) {
  const t = useT();
  const count = parseRepeatCount(text);
  const valid = count !== null && preview !== null;
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.stopPropagation();
      event.preventDefault();
      onStep(event.key === 'ArrowUp' ? 1 : -1);
      return;
    }
    dialogKeyDown(event, onCancel, valid ? onConfirm : () => undefined);
  };
  let range = null;
  if (valid) {
    const words = t('repeat.range', { count: preview.count, first: A, last: B });
    const [lead = '', rest = ''] = words.split(A);
    const [middle = '', tail = ''] = rest.split(B);
    const at = lead.indexOf(String(preview.count));
    range = (
      <p data-testid="repeat-range">
        {at < 0 ? lead : lead.slice(0, at)}
        {at < 0 ? null : <b>{preview.count}</b>}
        {at < 0 ? null : lead.slice(at + String(preview.count).length)}
        <b className="mono">{preview.first}</b>
        {middle}
        <b className="mono">{preview.last}</b>
        {tail}
      </p>
    );
  }
  const copies = valid ? preview.count : 0;
  return (
    <dialog
      ref={dialogRef}
      className="dlg repeat-dialog"
      data-testid="repeat-dialog"
      aria-labelledby="repeat-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={onKeyDown}
    >
      <h3 id="repeat-dialog-title">{names.length === 1 ? t('repeat.titleClip', { name: names[0]! }) : names.length > 1 ? t('repeat.titleClips', { count: names.length }) : t('repeat.title')}</h3>
      <div className="bd">
        <div className="frow">
          <span>{t('repeat.count')}</span>
          <span>
            <span className="stepper">
              <button type="button" aria-label={t('repeat.less')} data-testid="repeat-less" onClick={() => onStep(-1)}>
                −
              </button>
              <input
                ref={fieldRef}
                type="text"
                inputMode="numeric"
                className="input num"
                aria-label={t('repeat.count')}
                data-testid="repeat-count"
                value={text}
                aria-invalid={count === null}
                onChange={(event) => onText(event.target.value)}
              />
              <button type="button" aria-label={t('repeat.more')} data-testid="repeat-more" onClick={() => onStep(1)}>
                +
              </button>
            </span>
            <span className="hint">{t('repeat.hint')}</span>
          </span>
        </div>
        <div className="strip" aria-hidden="true">
          <i />
          {Array.from({ length: Math.min(copies, STRIP_MAX) }, (_, k) => (
            <i key={k} className="new" />
          ))}
          {copies > STRIP_MAX ? <i className="more">+{copies - STRIP_MAX}</i> : null}
        </div>
        {range}
        {valid && preview.overlap ? (
          <p className="hint warn" data-testid="repeat-warning" role="status">
            {t('repeat.overlap', { track: trackName(preview.overlap.trackId), at: preview.overlap.at })}
          </p>
        ) : null}
      </div>
      <div className="ft">
        <span className="hint start">{t('repeat.foot', { commit: formatChord(COMMIT_CHORD, currentPlatform()), cancel: formatChord(CANCEL_CHORD, currentPlatform()) })}</span>
        <button type="button" className="btn quiet" data-testid="repeat-cancel" onClick={onCancel}>
          {t('repeat.cancel')}
        </button>
        <button type="button" className="btn primary" data-testid="repeat-ok" disabled={!valid} onClick={onConfirm}>
          {valid ? t('repeat.ok', { count: preview.count }) : t('repeat.confirm')}
        </button>
      </div>
    </dialog>
  );
}

export interface RepeatDialogProps {
  readonly open: boolean;
  readonly snapshot: () => Snapshot | null;
  readonly clipIds: () => readonly string[];
  readonly onConfirm: (count: number) => void;
  readonly onCancel: () => void;
}

export function RepeatDialog({ open, snapshot, clipIds, onConfirm, onCancel }: RepeatDialogProps) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState('1');
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      setText('1');
      el.showModal();
      field.current?.focus();
      field.current?.select();
    }
    if (!open && el.open) el.close();
  }, [open]);
  const count = parseRepeatCount(text);
  const shot = open ? snapshot() : null;
  const preview = shot && count !== null ? repeatPreview(shot, clipIds(), count) : null;
  const trackName = (id: string) => ((shot?.entities[`track:${id}`] as { name?: string } | undefined)?.name ?? id);
  const names = shot
    ? clipIds().flatMap((id) => {
        const clip = shot.entities[`clip:${id}`] as ClipEntity | undefined;
        return clip ? [clipTitle(shot, clip)] : [];
      })
    : [];
  return (
    <RepeatDialogView
      text={text}
      preview={preview}
      names={names}
      trackName={trackName}
      onText={setText}
      onStep={(delta) => setText(String(stepRepeatCount(parseRepeatCount(text) ?? (delta > 0 ? 0 : MAX_REPEAT + 1), delta)))}
      onConfirm={() => {
        if (count !== null) onConfirm(count);
      }}
      onCancel={onCancel}
      dialogRef={dialog}
      fieldRef={field}
    />
  );
}

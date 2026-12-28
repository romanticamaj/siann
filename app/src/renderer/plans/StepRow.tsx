// One step of the plan card (m5c-ui-plans; the mix-ai mockup's plans-a step
// row; UI redesign 11.1), styled by ui/right-zone.css (.step, .cb, .stepn,
// .tdot, .go) and shell.css under the Plans tab (.nm, .val, the five columns):
//
//   .step(.off)(.hot)  button.cb[role=checkbox] (or an empty span for a plan
//                      that cannot be ticked), span.stepn (1-based),
//                      span.nm > span.tdot + span.t (the change, in user
//                      words), span.val (<s>before</s>→<b>after</b>),
//                      button.go (locate)
//
// A click on the change's text locates it (UI redesign 11.1), as the target
// button does: it brings the step's ghosts into view and pins the row (.hot
// with aria-current). The raw step is under the card's Technical details.
// While the plan is heard the tick is disabled with the reason (11.1).
// Space on the focused tick ticks the step (11.1, "Keys"; plans/step-focus.ts):
// the tick handles the key and prevents its default, so the window's Space
// (transport.toggle) does not run and the button does not click again.
// A title that names a clip (by its media's name, m5b-ui-media) is wrapped
// in the old mockup's span[data-part=plan-step-N-title].

import type { CSSProperties, ReactNode } from 'react';

import { useT } from '../i18n/t';
import { Icon } from '../shell/icons';
import { rowChanges, rowLabel, type DiffRow } from './diff';
import type { StepNames } from './describe';
import { ISOLATE } from './isolate';
import { ticksOnKey } from './step-focus';
import type { Segment, StepRow as StepRowData } from './step-rows';

export function segmentNodes(segments: readonly Segment[]): ReactNode[] {
  return segments.map((segment, index) => {
    switch (segment.kind) {
      case 'name':
        return <b key={index}>{segment.text}</b>;
      case 'struck':
        return <s key={index}>{segment.text}</s>;
      case 'em':
        return <em key={index}>{segment.text}</em>;
      default:
        return segment.text;
    }
  });
}

// The value cell of plans-a: the old value struck (<s>), the new one bold (<b>).
function valueNodes(segments: readonly Segment[]): ReactNode[] {
  return segments.map((segment, index) => {
    switch (segment.kind) {
      case 'struck':
        return <s key={index}>{segment.text}</s>;
      case 'em':
        return <b key={index}>{segment.text}</b>;
      default:
        return segment.text;
    }
  });
}

// The title in plain words (names without the <b> of the old mockup).
function titleNodes(segments: readonly Segment[]): ReactNode[] {
  return segments.map((segment) => segment.text);
}

const entityText = (entity: Record<string, unknown> | null) => (entity === null ? '—' : JSON.stringify(entity));

// The preview rows of a step under Technical details: each row's label and
// changes in user units, the stale mark, and the raw ref with its entities
// before and after.
export function EntityRows({ entities, names }: { readonly entities: ReadonlyArray<{ readonly index: number; readonly row: DiffRow }>; readonly names: StepNames }) {
  const t = useT();
  return (
    <>
      {entities.map(({ index: at, row: entity }) => (
        <div key={entity.ref} className="step-entity" data-testid={`diff-${at}`} data-kind={entity.kind} data-stale={entity.stale ? 'true' : 'false'}>
          <span className="step-entity-label">{rowLabel(entity, names, t)}</span>
          <span>{rowChanges(entity, names, t).join('; ')}</span>
          {entity.stale ? <span className="step-entity-stale">{t('diff.staleMark', { change: t(`diff.kind.${entity.staleChange ?? 'modified'}`) })}</span> : null}
          <code data-testid={`diff-raw-${at}`}>
            {entity.ref} {t('diff.before')} {entityText(entity.before)} {t('diff.after')} {entityText(entity.after)}
          </code>
        </div>
      ))}
    </>
  );
}

export interface StepRowProps {
  readonly index: number;
  readonly row: StepRowData;
  // null: no checkbox (the plan cannot be ticked); else ticked or not.
  readonly ticked: boolean | null;
  // The tick cannot change now; the reason is its tooltip (listening), or
  // none while a request runs.
  readonly disabled: boolean;
  readonly lockedReason?: string | null;
  readonly hot: boolean;
  // Pinned by locating it or a click on one of its ghosts: aria-current.
  readonly pinned?: boolean;
  readonly onTick: () => void;
  readonly onHot: (hot: boolean) => void;
  readonly onLocate?: () => void;
}

export function StepRow({ index, row, ticked, disabled, lockedReason = null, hot, pinned = false, onTick, onHot, onLocate }: StepRowProps) {
  const t = useT();
  const off = ticked === false;
  const classes = ['step', ...(off ? ['off'] : []), ...(hot ? ['hot'] : [])].join(' ');
  return (
    <div
      className={classes}
      data-part-item="plan-step"
      data-testid={`step-${index}`}
      aria-current={pinned ? 'step' : undefined}
      onPointerEnter={() => onHot(true)}
      onPointerLeave={() => onHot(false)}
    >
      {ticked === null ? (
        <span className="cb" aria-hidden="true" />
      ) : (
        <button
          type="button"
          className="cb"
          role="checkbox"
          aria-checked={ticked}
          aria-label={t('plans.tickStep', { n: index + 1 })}
          data-testid={`step-tick-${index}`}
          disabled={disabled}
          title={lockedReason ?? undefined}
          onClick={() => {
            if (!disabled) onTick();
          }}
          onKeyDown={(event) => {
            if (!ticksOnKey(event)) return;
            event.preventDefault();
            if (!disabled && !event.repeat) onTick();
          }}
        >
          {ticked ? <Icon name="check" /> : null}
        </button>
      )}
      <span className="stepn" data-testid={`step-number-${index}`}>
        {String(index + 1)}
      </span>
      <span className="nm" data-testid={`step-text-${index}`} onClick={onLocate} {...ISOLATE}>
        <span className="tdot" style={{ '--c': `var(${row.colour})` } as CSSProperties} />
        <span className="t">{row.namesClip ? <span data-part={`plan-step-${index + 1}-title`}>{titleNodes(row.title)}</span> : titleNodes(row.title)}</span>
      </span>
      <span className="val" {...ISOLATE}>
        {valueNodes(row.detail)}
      </span>
      <button type="button" className="go" data-testid={`step-go-${index}`} aria-label={t('plans.locate', { n: index + 1 })} title={t('plans.locate', { n: index + 1 })} onClick={onLocate}>
        <Icon name="target" small />
      </button>
    </div>
  );
}

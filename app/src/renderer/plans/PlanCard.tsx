// The plan card of the Plans tab (m5c-ui-plans; the mix-ai mockup's plans-a
// .card; UI redesign 11.1, "AI plans"), the selected waiting plan, styled by
// ui/right-zone.css (.card, .card-h, .badge, .steps-h, .step, .acts, .btn)
// and shell.css under the Plans tab for what right-zone.css does not draw:
//
//   .card[plan-card]
//     .card-h        .meta (the status badge, "<author> · <time>"), h3 (the
//                    title), p (the intent, when the plan has one)
//     .steps-h       "Changes · N / M selected" and Select all / none, or
//                    "Ticks locked" while the plan is heard (the whole reason
//                    in its tooltip and on each tick)
//     .step × M      plans/StepRow
//     .notice        needs update: what changed since the plan was sent
//     .listen        .lh (Listen, Shift+A), .ab (A Original | B Changed,
//                    aria-pressed from audition.changed), p.note (what B
//                    plays, or "You are hearing the changed version" with
//                    Stop listening)
//     p.rest         before a partial apply: what becomes of the rest
//     the app's rows the refusal lines
//     .reason        "Why not?" (opened by Reject...)
//     .acts          Reject... (danger) and the primary: Apply N / M (Ctrl+⏎),
//                    or Ask <agent> to redo it; Cancel and Send rejection
//                    while the reason is open
//     .tech          Technical details, closed: the hash, the base revision,
//                    each step's raw JSON and the plan.preview entities
//
// The old mockup's ids name their successors (11.2: reported as differing):
// hearing-switch the .ab block, plan-audition B, plan-summary the meta line,
// plan-approve the primary, plan-reject Reject... and Send rejection.
//
// The card shows no hash and no revision outside Technical details, and
// nothing here runs a request: PlanPanel does.

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { keyOf } from '../keys/chord-label';
import { translator, useLocale } from '../i18n/t';
import type { PlanEntry } from '../model/plan-store';
import { Icon } from '../shell/icons';
import { actionLabel, type ActionEntry, type ActionId, type ActionSet } from './actions';
import { badgeClass, hash8, restSentence, type PlanCardData } from './card';
import type { StepNames } from './describe';
import { diffRows, selection, type DiffRow, type PlanPreview } from './diff';
import { entityHomes } from './entity-homes';
import { ISOLATE } from './isolate';
import { RefusalLine, type Refusal } from './RefusalLine';
import { emphasize, segmentsOf, stepRows } from './step-rows';
import { EntityRows, StepRow } from './StepRow';

// The key the primary button shows (m5b-ui-audition; UI redesign 3.6): the
// mockup's kbd, the Return glyph of Ctrl+Return (Cmd+Return on macOS), which
// runs the primary while the right zone has the focus (plans.primary).
export const PRIMARY_KEY = '⏎';

export const ACTION_TEST_IDS: Record<ActionId, string> = {
  apply: 'plan-approve-apply',
  reject: 'plan-reject',
  listen: 'plan-listen-b',
  stop: 'plan-listen-a',
  undo: 'plan-undo',
  redo: 'plan-redo',
};

export interface PlanCardProps {
  readonly plan: PlanEntry;
  readonly card: PlanCardData;
  readonly names: StepNames;
  // The actions valid now (actionSet).
  readonly set: ActionSet;
  // engine.capabilities lists what the action sends.
  readonly allowed: (entry: ActionEntry) => boolean;
  readonly selectable: boolean;
  // null: every step ticked.
  readonly ticked: ReadonlySet<number> | null;
  // The ticks are locked: the plan is heard.
  readonly locked: boolean;
  // How many steps its preview plays while it is heard (audition.changed), else null.
  readonly heardSteps?: number | null;
  readonly busy: boolean;
  readonly note: string;
  readonly rejecting: boolean;
  readonly hotStep: number | null;
  readonly pinnedStep?: number | null;
  readonly error: Refusal | null;
  readonly preview: PlanPreview | null;
  readonly previewError: Refusal | null;
  readonly staleReasons: readonly string[];
  // The agent's name, for Ask <agent> to redo it.
  readonly agentName?: string;
  // Technical details open from the start (tests).
  readonly openTechnical?: boolean;
  readonly openError?: boolean;
  readonly onTicked: (ticked: ReadonlySet<number>) => void;
  readonly onNote: (note: string) => void;
  readonly onRun: (entry: ActionEntry) => void;
  readonly onRejecting: (open: boolean) => void;
  readonly onHotStep: (index: number | null) => void;
  readonly onLocate?: (index: number) => void;
}

export function PlanCard(props: PlanCardProps) {
  const { plan, card, names, set, busy, ticked } = props;
  const locale = useLocale();
  const t = translator(locale);
  const [technical, setTechnical] = useState(props.openTechnical ?? false);
  const noteRef = useRef<HTMLInputElement | null>(null);
  const total = plan.steps.length;
  const chosen = selection(ticked, total);
  const tickedSet = new Set(chosen.steps);
  const rows = stepRows(plan.steps, props.preview, names, t);
  const reject = set.secondary.find((entry) => entry.id === 'reject' && props.allowed(entry)) ?? null;
  const primary = set.primary && props.allowed(set.primary) ? set.primary : null;
  const listen = set.listen && props.allowed(set.listen.a) && props.allowed(set.listen.b) ? set.listen : null;
  const noting = props.rejecting && reject !== null;
  useEffect(() => {
    if (noting) noteRef.current?.focus();
  }, [noting]);

  const tick = (index: number) => {
    const next = new Set(tickedSet);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    props.onTicked(next);
  };
  const all = chosen.steps.length === total;
  const toggleAll = () => {
    if (!busy) props.onTicked(all ? new Set() : new Set(plan.steps.map((_, i) => i)));
  };
  const lockedReason = props.locked ? t('plans.ticksLocked') : null;

  const head = props.selectable
    ? props.locked
      ? t('plans.changesListening', { count: props.heardSteps ?? chosen.steps.length })
      : t('plans.changesSelected', { count: chosen.steps.length, total })
    : t('plans.changes', { count: total });

  const disabledTip = (id: ActionId) => {
    const reason = set.disabled.get(id);
    return reason !== undefined ? t(`actionReason.${reason}`) : undefined;
  };

  // A disabled button's reason is its tooltip and, for a screen reader, its
  // description: a hidden element the button is described by.
  const reasonId = useId();
  const actionButton = (entry: ActionEntry, kind: 'primary' | 'danger'): ReactNode => {
    const reason = disabledTip(entry.id);
    const describedBy = reason !== undefined ? `${reasonId}-${entry.id}` : undefined;
    const icon = entry.id === 'redo' ? 'spark' : entry.id === 'undo' ? 'undo' : 'check';
    return (
      <Fragment key={entry.id}>
      {/* Before its button: the button stays the row's last child, which takes the row's free width (shell.css). */}
      {reason !== undefined ? (
        <span id={describedBy} hidden>
          {reason}
        </span>
      ) : null}
      <button
        type="button"
        className={kind === 'primary' ? 'btn primary' : 'btn danger'}
        data-testid={ACTION_TEST_IDS[entry.id]}
        data-part={entry.id === 'reject' ? 'plan-reject' : kind === 'primary' ? 'plan-approve' : undefined}
        disabled={busy || reason !== undefined}
        title={reason}
        aria-describedby={describedBy}
        onClick={() => {
          if (entry.id === 'reject') props.onRejecting(true);
          else props.onRun(entry);
        }}
      >
        {kind === 'primary' ? <Icon name={icon} small /> : null}
        {actionLabel(entry, plan, t, props.agentName ?? '')}
        {kind === 'primary' && entry.id === 'apply' ? <kbd>{PRIMARY_KEY}</kbd> : null}
      </button>
      </Fragment>
    );
  };

  const note = (): ReactNode => {
    if (!listen) return null;
    if (listen.heard === 'b') {
      return (
        <>
          {segmentsOf(t('plans.noteHearing', { side: emphasize(t('plans.noteChanged')) })).map((segment, index) =>
            segment.kind === 'em' ? <b key={index}>{segment.text}</b> : segment.text,
          )}{' '}
          <a role="button" tabIndex={0} data-testid="plan-stop-listening" onClick={() => props.onRun(listen.a)} onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              props.onRun(listen.a);
            }
          }}>
            {t('plans.stopListening')}
          </a>
        </>
      );
    }
    if (chosen.steps.length === 0) return t('plans.noteNone');
    return plan.state === 'validated' && chosen.steps.length < total ? t('plans.noteSome', { count: chosen.steps.length }) : t('plans.noteAll');
  };

  const rest = plan.state === 'validated' && !noting ? restSentence(chosen.steps.length, total, card.author, t) : null;
  const diff: DiffRow[] = props.preview ? diffRows(props.preview, plan.stale) : [];
  const homes = entityHomes(plan.steps, diff);
  const rowsAt = (indexes: readonly number[]) => indexes.map((at) => ({ index: at, row: diff[at]! }));
  const base = typeof plan.raw.baseRevision === 'string' ? plan.raw.baseRevision : null;

  return (
    <div className="card" data-part="plan-card" data-plan={hash8(plan.hash)} data-testid="plan-card" data-status={card.status}>
      <div className="card-h" data-part="plan-head">
        <div className="meta" data-part="plan-meta">
          <span className={badgeClass(card.status)} data-part="plan-badge" data-testid={`plan-state-${hash8(plan.hash)}`} data-state={plan.state} data-status={card.status}>
            {card.statusText}
          </span>
          <span data-part="plan-summary" {...ISOLATE}>{card.meta}</span>
        </div>
        <h3 data-part="plan-title" data-testid="plan-title" {...ISOLATE}>
          {card.title}
        </h3>
        {card.intent !== null ? (
          <p data-part="plan-intent" data-testid="plan-intent" {...ISOLATE}>
            {card.intent}
          </p>
        ) : null}
      </div>
      <div className="steps-h" data-part="plan-steps-head" data-testid="plan-steps-head">
        <span>{head}</span>
        {props.selectable && !props.locked ? (
          <a
            role="button"
            tabIndex={0}
            aria-disabled={busy || undefined}
            data-testid={all ? 'steps-none' : 'steps-all'}
            onClick={toggleAll}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleAll();
              }
            }}
          >
            {t(all ? 'plans.selectNone' : 'plans.selectAll')}
          </a>
        ) : props.locked ? (
          <span data-testid="plan-ticks-locked" title={lockedReason ?? undefined}>{t('plans.ticksLockedShort')}</span>
        ) : null}
      </div>
      <div className="steps-list" data-part="plan-steps" data-testid="plan-steps" aria-label={t('plans.stepsLabel')} role="group">
        {plan.steps.map((_, index) => (
          <StepRow
            key={index}
            index={index}
            row={rows[index]!}
            ticked={props.selectable ? tickedSet.has(index) : null}
            disabled={busy || props.locked}
            lockedReason={lockedReason}
            hot={props.hotStep === index || props.pinnedStep === index}
            pinned={props.pinnedStep === index}
            onLocate={() => props.onLocate?.(index)}
            onTick={() => tick(index)}
            onHot={(hot) => props.onHotStep(hot ? index : null)}
          />
        ))}
      </div>
      {props.staleReasons.length > 0 ? (
        <div className="notice" data-testid="plan-stale-reasons">
          <b>{t('plans.noticeTitle')}</b>
          <ul>
            {props.staleReasons.map((reason, index) => (
              <li key={index} {...ISOLATE}>
                {reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {listen ? (
        <div className="listen" data-testid="plan-listen">
          <div className="lh">
            <Icon name="phones" small />
            {t('plans.listen')}
            <kbd>{keyOf('audition.flip')}</kbd>
          </div>
          <div className="ab" role="group" aria-label={t('plans.listenLabel')} data-part="hearing-switch" data-heard={listen.heard}>
            <button type="button" data-testid={ACTION_TEST_IDS.stop} aria-pressed={listen.heard === 'a'} disabled={busy} onClick={() => listen.heard === 'b' && props.onRun(listen.a)}>
              <i>{t('plans.keyA')}</i>
              {t('plans.sideA')}
            </button>
            <button
              type="button"
              className="b"
              data-part="plan-audition"
              data-testid={ACTION_TEST_IDS.listen}
              aria-pressed={listen.heard === 'b'}
              disabled={busy || set.disabled.has('listen')}
              title={disabledTip('listen')}
              onClick={() => listen.heard === 'a' && props.onRun(listen.b)}
            >
              <i>{t('plans.keyB')}</i>
              {t('plans.sideB')}
            </button>
          </div>
          <p className="note" data-testid="plan-listen-note">
            {note()}
          </p>
        </div>
      ) : null}
      {rest !== null ? (
        <p className="rest" data-testid="plan-rest" {...ISOLATE}>
          {rest}
        </p>
      ) : null}
      {props.error ? (
        <RefusalLine
          key={`${props.error.code ?? ''}:${props.error.message}`}
          refusal={props.error}
          locale={locale}
          names={names}
          testId="plan-error"
          className="card-row plan-error"
          role="status"
          open={props.openError}
        />
      ) : null}
      {props.previewError ? <RefusalLine refusal={props.previewError} locale={locale} names={names} testId="plan-preview-error" className="card-row" /> : null}
      {noting ? (
        <div className="reason">
          <label htmlFor="plan-note">{t('plans.reasonAsk', { author: card.author })}</label>
          <input
            id="plan-note"
            ref={noteRef}
            data-testid="plan-note"
            value={props.note}
            placeholder={t('plans.reasonExample')}
            disabled={busy}
            onChange={(event) => props.onNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (reject) props.onRun(reject);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                props.onRejecting(false);
              }
            }}
          />
        </div>
      ) : null}
      {noting && reject ? (
        <div className="acts" data-part="plan-actions" data-testid="plan-actions">
          <button type="button" className="btn" data-testid="plan-reject-cancel" disabled={busy} onClick={() => props.onRejecting(false)}>
            {t('plans.cancel')}
          </button>
          <button type="button" className="btn danger" data-part="plan-reject" data-testid="plan-reject" disabled={busy} onClick={() => props.onRun(reject)}>
            {t('plans.sendReject')}
          </button>
        </div>
      ) : reject || primary ? (
        <div className="acts" data-part="plan-actions" data-testid="plan-actions">
          {reject ? actionButton(reject, 'danger') : <span className="acts-empty" aria-hidden="true" />}
          {primary ? actionButton(primary, 'primary') : null}
        </div>
      ) : null}
      <div className="tech">
        <button type="button" className="tech-toggle" data-testid="plan-technical" aria-expanded={technical} onClick={() => setTechnical(!technical)}>
          {t('plans.technical')}
        </button>
        {technical ? (
          <div className="tech-body" data-testid="plan-technical-body">
            <code>{t('plans.technicalPlan', { hash: plan.hash })}</code>
            {base !== null ? <code>{t('plans.technicalBase', { revision: base })}</code> : null}
            {plan.steps.map((step, index) => (
              <div key={index} className="step-more" data-testid={`step-more-${index}`}>
                <pre className="step-raw" data-testid={`step-raw-${index}`}>
                  {`${index + 1}. ${JSON.stringify(step)}`}
                </pre>
                <EntityRows entities={rowsAt(homes.steps[index] ?? [])} names={names} />
              </div>
            ))}
            {homes.rest.length > 0 ? (
              <div className="step-more" data-testid="plan-other">
                {t('plans.otherChanges', { count: homes.rest.length })}
                <EntityRows entities={rowsAt(homes.rest)} names={names} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

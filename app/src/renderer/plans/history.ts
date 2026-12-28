// The Plans tab's groups (m5-ui-port-plans; m5c-ui-plans, UI redesign 11.1,
// plans-a): "Waiting for you" (validated or approved plans) above "History"
// (the rest), each newest first. The card is the selected waiting plan; the
// other waiting plans are rows that select it. A partial apply's parent
// (rejected, named by a sub-plan's parentPlan) and its sub-plan are one row,
// the sub-plan's: "Applied 4 / 6", with "the 2 not applied went back to
// <author>", never "Rejected" or "Split". Each row has a title line
// (plans/plan-name.ts), one badge and one detail line:
//
//   waiting       "N changes · <author> · <time>"
//   applied       "Version N · N changes · <time>", or for a partial apply
//                 "Version N · the M not applied went back to <author>"; Undo
//                 this plan (plan.rollback {plan})
//   rejected      "Your reason: “...” sent to <author>", or "No reason given"
//   undone        "Was applied in version N"
//
// "Version N" is the applied revision as plans-a draws it (a history row
// only; the card shows no revision).

import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import { capabilitySelector, type CapabilitySelector } from '../model/capabilities';
import type { PlanEntry, PlanState } from '../model/plan-store';
import type { Audition } from './actions';
import { authorOf, badgeClass, cardOf, childOf, hash8, parentOf, statusOf, statusText, timeOf, type PlanStatus } from './card';
import type { StepNames } from './describe';
import { isolateName } from './isolate';
import { cardPlan, waiting } from './selection';

export interface HistoryRow {
  readonly hash: string;
  // The short hash, for the test ids only (never shown).
  readonly key: string;
  readonly state: PlanState;
  readonly title: string;
  readonly status: PlanStatus;
  readonly statusText: string;
  readonly badgeClass: string;
  readonly detail: string;
  // A waiting plan's row selects it onto the card.
  readonly selects: boolean;
  // An applied plan's row offers Undo this plan.
  readonly undo: boolean;
}

export interface PlanGroups {
  readonly card: PlanEntry | undefined;
  // The waiting plans but the card's, newest first.
  readonly waiting: readonly HistoryRow[];
  // Every waiting plan, the card's included.
  readonly waitingCount: number;
  // The card's place among the waiting plans by arrival, the oldest 1
  // (plans-a's "第 1 份" at the right of the group's head: the first plan
  // that arrived keeps its number while newer ones queue behind it); null
  // without a card.
  readonly cardPosition: number | null;
  readonly history: readonly HistoryRow[];
}

// "Version 75" from the revision id "r75"; the id itself for another form.
export function versionOf(revision: string): string {
  const match = /^r(\d+)$/.exec(revision);
  return match ? match[1]! : revision;
}

// The rejection note as the history row reads it back; the note is the
// user's text, so it is its own isolate inside the sentence.
export function rejectionLine(note: string | undefined, author: string, locale: Locale): string {
  const t = translator(locale);
  return note !== undefined && note !== '' ? t('history.rejected', { note: isolateName(note), author }) : t('history.noReason');
}

export function rowOf(
  plan: PlanEntry,
  plans: readonly PlanEntry[],
  audition: Audition,
  nowMs: number,
  firstSeen: ReadonlyMap<string, number>,
  locale: Locale,
  names: StepNames,
  can: CapabilitySelector,
): HistoryRow {
  const t = translator(locale);
  const card = cardOf(plan, plans, audition, nowMs, firstSeen.get(plan.hash), locale, names, can);
  const status = statusOf(plan, audition);
  const author = authorOf(plan, t, can).sentence;
  const time = timeOf(plan, firstSeen.get(plan.hash), nowMs, locale);
  const steps = t('plans.steps', { count: plan.steps.length });
  const version = plan.appliedRevision !== undefined ? versionOf(plan.appliedRevision) : null;
  const parent = parentOf(plan, plans);
  const join = (...parts: Array<string | null>) => parts.filter((p): p is string => p !== null).join(' · ');
  let detail: string;
  switch (plan.state) {
    case 'applied':
      detail = parent
        ? join(version !== null ? t('history.version', { version }) : null, t('history.returned', { count: parent.steps.length - plan.steps.length, author }))
        : join(version !== null ? t('history.version', { version }) : null, steps, time);
      break;
    case 'rejected':
      detail = rejectionLine(plan.rejectionNote, author, locale);
      break;
    case 'rolled_back':
      detail = version !== null ? t('history.undone', { version }) : t('history.undoneNoVersion');
      break;
    default:
      detail = join(steps, authorOf(plan, t, can).meta, time);
  }
  return {
    hash: plan.hash,
    key: hash8(plan.hash),
    state: plan.state,
    title: card.title,
    status,
    statusText: statusText(plan, status, plans, t),
    badgeClass: badgeClass(status),
    detail,
    selects: waiting(plan),
    undo: plan.state === 'applied',
  };
}

export function groupsOf(
  plans: readonly PlanEntry[],
  selected: string | null,
  audition: Audition,
  nowMs: number,
  firstSeen: ReadonlyMap<string, number>,
  locale: Locale,
  names: StepNames,
  // engine.capabilities (unknown: M5's rows).
  can: CapabilitySelector = capabilitySelector(null),
): PlanGroups {
  const card = cardPlan(plans, selected);
  const newestFirst = [...plans].reverse();
  const row = (plan: PlanEntry) => rowOf(plan, plans, audition, nowMs, firstSeen, locale, names, can);
  const waitingPlans = newestFirst.filter(waiting);
  return {
    card,
    waiting: waitingPlans.filter((p) => p !== card).map(row),
    waitingCount: waitingPlans.length,
    cardPosition: card !== undefined && waitingPlans.includes(card) ? waitingPlans.length - waitingPlans.indexOf(card) : null,
    // A partial apply's parent is its sub-plan's row.
    history: newestFirst.filter((p) => !waiting(p) && childOf(p, plans) === undefined).map(row),
  };
}

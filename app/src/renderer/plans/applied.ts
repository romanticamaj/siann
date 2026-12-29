// Applying a plan is not asked about (m5c-ui-feedback-window; UI redesign
// 11.1, "What is not asked"; the mix-ai mockup feedback-a's second message):
// an applied plan (Apply on the card, a partial apply, Apply on the branch
// banner) raises one done message that names the plan and the changes it
// applied, and offers Undo, which for a plan is the plan card's undo
// (plan.rollback {plan}). The Undo offer keeps it only while the plan's
// revision is main's head and the edit guard allows undo.

import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import type { CapabilitySelector } from '../model/capabilities';
import type { PlanEntry, PlanStore } from '../model/plan-store';
import { revisionOf, type UndoOffer } from '../model/undo-offer';
import type { ToastStore } from '../shell/toast-store';
import type { ActionOutcome, PlanAction } from './actions';
import { NO_NAMES } from './describe';
import { isolateName } from './isolate';
import { planName } from './plan-name';

// "Applied 4 changes of “Lift the chorus”", or the count alone for a plan
// without a title.
export function appliedPlanLine(plan: PlanEntry | undefined, count: number, locale: Locale, can: CapabilitySelector): string {
  const t = translator(locale);
  const name = planName(plan, t, NO_NAMES, can);
  if (name.kind === 'title') return t('toast.planApplied', { count, title: isolateName(name.title) });
  return t('toast.planAppliedSteps', { count });
}

export interface AppliedHost {
  // What a plan action led to: a message when it applied a plan.
  report(action: PlanAction, outcome: ActionOutcome): void;
}

export interface AppliedAnnouncerOptions {
  readonly plans: PlanStore;
  readonly offer: UndoOffer | null;
  readonly toasts: ToastStore;
  // The plan card's undo: plan.rollback {plan}.
  readonly rollback: (plan: string) => void;
  readonly locale: () => Locale;
  readonly can: () => CapabilitySelector;
}

export class AppliedAnnouncer implements AppliedHost {
  readonly #options: AppliedAnnouncerOptions;

  constructor(options: AppliedAnnouncerOptions) {
    this.#options = options;
  }

  report(action: PlanAction, outcome: ActionOutcome): void {
    if (!outcome.ok || outcome.reached !== 'applied') return;
    const snapshot = this.#options.plans.getSnapshot();
    const named =
      action.kind === 'merge'
        ? snapshot.plans.find((p) => p.raw.proposalBranch === action.branch)
        : action.kind === 'apply' || action.kind === 'approveApply'
          ? snapshot.byHash.get(action.plan)
          : undefined;
    // A partial apply applied its sub-plan, which the chain ended on.
    const applied = outcome.plan ?? named?.hash;
    const count = action.kind === 'approveApply' && action.steps ? action.steps.length : (named?.steps.length ?? 0);
    const can = this.#options.can();
    const line = (locale: Locale) => appliedPlanLine(named, count, locale, can);
    const revision = revisionOf(outcome.result);
    if (this.#options.offer && revision !== null && applied !== undefined) {
      this.#options.offer.offer(revision, line, undefined, () => this.#options.rollback(applied));
      return;
    }
    this.#options.toasts.push(line(this.#options.locale()), line, { kind: 'done' });
  }
}

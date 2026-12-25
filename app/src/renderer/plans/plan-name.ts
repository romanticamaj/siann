// How a plan is named (m5b-ui-plan-metadata; UI redesign 4.3: one shared
// helper for the card's title line, the history rows, the audition banner and
// the toast, the ghosts' pill and the branch chip (heardPlanName, m5b-ui-audition)).
// With features.planMetadata and a title: the title. Otherwise the M5
// wording: the first step in user wording and the step count; with no steps,
// the generic word ("a proposal"). Without the feature a title the plan
// carries is not shown, as on an engine before E-7.

import type { T } from '../i18n/t';
import type { CapabilitySelector } from '../model/capabilities';
import type { PlanEntry, PlanSnapshot } from '../model/plan-store';
import { describeStep, type StepNames } from './describe';

export type PlanName =
  | { readonly kind: 'title'; readonly title: string }
  | { readonly kind: 'steps'; readonly lead: string; readonly steps: string }
  | { readonly kind: 'generic' };

export function planName(plan: PlanEntry | undefined, t: T, names: StepNames, can: CapabilitySelector): PlanName {
  if (!plan) return { kind: 'generic' };
  if (can.feature('planMetadata') && plan.title !== undefined) return { kind: 'title', title: plan.title };
  const first = plan.steps[0];
  if (!first) return { kind: 'generic' };
  return { kind: 'steps', lead: describeStep(first, t, names), steps: t('plans.steps', { count: plan.steps.length }) };
}

// The name as the toolbar's proposal pill and the Inspector's Agent changes
// section show it (m5b-ui-ghosts): a lead (the title, else the first step in
// user wording) and the step count, as the mockup's pill reads "<b>Lift the
// chorus</b> · 6 changes". A plan without steps has none.
export function planNameParts(plan: PlanEntry | undefined, t: T, names: StepNames, can: CapabilitySelector): { readonly lead: string; readonly steps: string } | null {
  if (!plan || plan.steps.length === 0) return null;
  const name = planName(plan, t, names, can);
  if (name.kind === 'generic') return null;
  return { lead: name.kind === 'title' ? name.title : name.lead, steps: t('plans.steps', { count: plan.steps.length }) };
}

export interface HeardName {
  // The branch heard (never shown), or "preview" for a plan preview.
  readonly branch: string;
  // The name of the plan that owns it, or the generic word when no held plan does.
  readonly name: PlanName;
  // A plan preview (m5c-ui-plans): the steps heard and the plan's step count.
  readonly preview?: { readonly count: number; readonly total: number };
}

// The heard plan's name (m5b-ui-audition; UI redesign 4.3), for the banner
// and the branch chip alike; null while main is heard or the side is unknown.
// A plan preview (m5c-ui-plans, 11.1) is named from audition.changed's plan
// and steps: the plan's name and "N of M"; without them (after a reconnect)
// the generic word.
export function heardPlanName(snapshot: Pick<PlanSnapshot, 'heard' | 'plans'> & { readonly preview?: PlanSnapshot['preview'] }, t: T, names: StepNames, can: CapabilitySelector): HeardName | null {
  const branch = snapshot.heard;
  if (branch === null || branch === 'main') return null;
  if (branch === 'preview') {
    const preview = snapshot.preview ?? null;
    const plan = preview ? snapshot.plans.find((p) => p.hash === preview.plan) : undefined;
    if (!preview || !plan) return { branch, name: { kind: 'generic' } };
    return { branch, name: planName(plan, t, names, can), preview: { count: preview.steps.length, total: plan.steps.length } };
  }
  const plan = snapshot.plans.find((p) => p.proposalBranch === branch);
  return { branch, name: planName(plan, t, names, can) };
}

// Which plan the Plans tab's card shows (m5-ui-port-plans; UI redesign 10.10,
// P1-13 notes; m5c-ui-plans, 11.1): the card is for a plan that waits for the
// user (validated or approved). The selected plan while it waits; otherwise,
// on first load, after a reconnect, or once the selected plan is decided, the
// newest waiting plan, a non-stale one first; none when no plan waits (the
// decided plans are history rows). `plans` is in submission order, so the
// newest is the last.

import type { PlanEntry } from '../model/plan-store';

export const waiting = (plan: PlanEntry) => plan.state === 'validated' || plan.state === 'approved';

export function defaultSelection(plans: readonly PlanEntry[]): string | null {
  const newestFirst = [...plans].reverse();
  const pick = newestFirst.find((p) => waiting(p) && p.stale.length === 0) ?? newestFirst.find(waiting);
  return pick?.hash ?? null;
}

// The plan on the card: the selected one while it waits, else the default.
export function cardPlan(plans: readonly PlanEntry[], selected: string | null): PlanEntry | undefined {
  const chosen = selected !== null ? plans.find((p) => p.hash === selected) : undefined;
  if (chosen && waiting(chosen)) return chosen;
  const hash = defaultSelection(plans);
  return hash !== null ? plans.find((p) => p.hash === hash) : undefined;
}

// The two sides of an audition (m5b-ui-audition; UI redesign 4.3): which
// side is heard, the proposal branch the B side hears for a plan proposed on
// a branch (the heard branch, else the newest proposed plan's), and what
// Shift+A does. From the PlanStore only, which follows audition.changed,
// never a guess.
//
// m5c-ui-plans (UI redesign 11.1): the A/B block is in the selected plan's
// card. Shift+A flips it: from a preview or a branch to main; from main to
// the preview of the card's plan with its ticked steps (audition.preview,
// the same steps it was heard with, since the ticks are locked while it is
// heard), or to the card's plan's branch, or to the newest open branch;
// nothing while the side heard is unknown or there is nothing to hear.

import type { PlanEntry, PlanSnapshot } from '../model/plan-store';
import type { PlanAction } from './actions';
import { selection } from './diff';

export type HeardSide = 'unknown' | 'main' | 'proposal' | 'preview';

export function heardSide(heard: string | null): HeardSide {
  return heard === null ? 'unknown' : heard === 'main' ? 'main' : heard === 'preview' ? 'preview' : 'proposal';
}

// The branch the B side hears: the heard one, else the newest open proposal.
export function proposalBranch(snapshot: Pick<PlanSnapshot, 'heard' | 'plans'>): string | undefined {
  const heard = snapshot.heard;
  if (heard !== null && heard !== 'main' && heard !== 'preview') return heard;
  const proposals = snapshot.plans.filter((p) => p.proposalBranch !== undefined).map((p) => p.proposalBranch!);
  return proposals[proposals.length - 1];
}

// The card's plan and its ticks (model/review-store.ts), for Shift+A.
export interface FlipCard {
  readonly plan: PlanEntry | undefined;
  readonly ticked: ReadonlySet<number> | null;
}

// What Shift+A sends, or null when it does nothing.
export function flipAction(snapshot: Pick<PlanSnapshot, 'heard' | 'plans'>, card: FlipCard | null = null): PlanAction | null {
  const heard = snapshot.heard;
  if (heard === null) return null;
  if (heard !== 'main') return { kind: 'hear', side: 'main' };
  const plan = card?.plan;
  if (plan && plan.stale.length === 0) {
    if (plan.state === 'validated') {
      const chosen = selection(card!.ticked, plan.steps.length);
      if (chosen.steps.length === 0) return null;
      return { kind: 'listen', plan: plan.hash, ...(chosen.canApproveSelected ? { steps: chosen.steps } : {}) };
    }
    if (plan.state === 'approved' && plan.proposalBranch !== undefined) return { kind: 'hear', side: plan.proposalBranch };
  }
  const branch = proposalBranch(snapshot);
  return branch !== undefined ? { kind: 'hear', side: branch } : null;
}

// The side Shift+A hears next (the A/B of a branch), or null. Kept for the
// callers that only flip branches.
export function flipTarget(snapshot: Pick<PlanSnapshot, 'heard' | 'plans'>): string | null {
  const action = flipAction(snapshot);
  return action?.kind === 'hear' ? action.side : null;
}

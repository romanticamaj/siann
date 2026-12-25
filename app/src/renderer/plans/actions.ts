// The Plans tab's actions (m5-ui-plan-panel; spec "Frontend", plan review;
// UI redesign 4.5 C4), in the words of plans-a since m5c-ui-plans (UI
// redesign 11.1, "AI plans"). actionSet() gives the actions valid in a plan's
// state and nothing else:
//
//   validated            the A/B block (A: audition.hear {side: "main"}; B:
//                        audition.preview {plan, steps?} with the ticked steps,
//                        never plan.approve), Apply N / M (primary:
//                        plan.approve, with {steps} for a proper subset, then
//                        plan.apply of the plan or of its sub-plan), Reject...
//                        (plan.reject with the note)
//   approved             Apply (plan.apply) and Reject (plan.reject): a plan
//                        another client left approved
//   approved on a branch the A/B block (audition.hear of main or of the
//                        branch), Apply (proposal.merge), Reject
//                        (proposal.discard; plan.reject is invalid_state there)
//   needs update         (stale, validated or approved) Ask <agent> to redo it
//                        (agent.request) while that agent is connected, and
//                        Reject; nothing to hear and nothing to apply
//   applied              Undo this plan (plan.rollback {plan})
//
// A valid action that cannot run now is in the set but disabled with its
// reason (nothing ticked). The A/B block needs an auditioner: while the side
// heard is unknown (null) it is not offered.
//
// While a validated plan's preview is heard (B), Apply lands exactly what is
// playing: its steps are the preview's (audition.changed {plan, steps}),
// never the ticks. When the store does not know the preview's plan and steps,
// or they are not the ticked steps, Apply is disabled with the reason until
// listening stops (the review at landing, 2026-12-25). While the card
// settles (plans/selection.ts, SettleGate: its plan has just changed) Apply
// is disabled too, for the button and the key alike.
//
// runAction() sends them. Apply N / M is a chain of today's methods
// (plan.approve, then plan.apply of the plan or of the sub-plan the approval
// names): it stops at the first refusal and reports which request failed
// (failedAt) and the state the engine reached before it (reached). Nothing is
// retried and no plan state is assumed: the store follows plan.changed.

import { translator, type T } from '../i18n/t';
import type { CapabilitySelector } from '../model/capabilities';
import type { PlanEntry, PlanPreviewHeard } from '../model/plan-store';
import { ProtocolError } from '../model/session-client';
import type { Selection } from './diff';

export interface ActionClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
}

export type PlanAction =
  | { readonly kind: 'approveApply'; readonly plan: string; readonly steps?: readonly number[] }
  | { readonly kind: 'listen'; readonly plan: string; readonly steps?: readonly number[] }
  | { readonly kind: 'reject'; readonly plan: string; readonly note: string }
  | { readonly kind: 'apply'; readonly plan: string }
  | { readonly kind: 'undo'; readonly plan: string }
  | { readonly kind: 'merge'; readonly branch: string }
  | { readonly kind: 'discard'; readonly branch: string }
  | { readonly kind: 'hear'; readonly side: string };

// What the engine holds after the requests that succeeded.
export type Reached = 'approved' | 'applied' | 'rejected' | 'discarded' | 'heard' | 'previewed' | 'rolledBack';

export type ActionOutcome =
  | {
      readonly ok: true;
      readonly result: unknown;
      readonly failedAt: null;
      readonly reached: Reached;
      // The plan the chain ended on: the sub-plan of a partial approval.
      readonly plan?: string;
    }
  | {
      readonly ok: false;
      // The method that was refused.
      readonly failedAt: string;
      // What the requests before it reached, null when nothing changed.
      readonly reached: Reached | null;
      readonly plan?: string;
      // null for an error without a protocol code.
      readonly code: string | null;
      // "<code>: <engine message> (<changed refs>)", in the engine's English,
      // for logs and tests. It names entity ids: the UI shows a refusal through
      // plans/RefusalLine (user wording, the raw text behind a disclosure).
      readonly message: string;
      // The engine's message alone, and plan_stale's changed refs.
      readonly engineMessage: string;
      readonly changedEntities: readonly string[];
    };

// listen: B of the A/B block; stop: A (main heard); redo: ask the agent.
export type ActionId = 'apply' | 'reject' | 'listen' | 'stop' | 'undo' | 'redo';

export interface ActionEntry {
  readonly id: ActionId;
  // The ticked steps when they are a proper subset.
  readonly steps?: readonly number[];
}

// heardDiffers: the steps playing are not the ticked ones; heardUnknown: a
// preview plays and the store does not know which.
// settling: the plan has just taken the card.
export type DisabledReason = 'needsUpdate' | 'noneTicked' | 'heardDiffers' | 'heardUnknown' | 'settling';

// The A/B block: A hears the project as it is, B the plan's changes.
export interface ListenBlock {
  readonly a: ActionEntry;
  readonly b: ActionEntry;
  // The side heard now, from the store (audition.changed), never a guess.
  readonly heard: 'a' | 'b';
}

export interface ActionSet {
  readonly primary: ActionEntry | null;
  // Reject (the danger button), when the state has it.
  readonly secondary: readonly ActionEntry[];
  readonly listen: ListenBlock | null;
  readonly disabled: ReadonlyMap<ActionId, DisabledReason>;
}

// What is heard: the side (null: unknown, no auditioner) and, while a plan
// preview is heard, its plan and steps (audition.changed {heard: "preview"}).
export interface Audition {
  readonly heard: string | null;
  readonly preview: PlanPreviewHeard | null;
}

const EMPTY: ActionSet = Object.freeze({ primary: null, secondary: Object.freeze([]), listen: null, disabled: new Map() });

export function isStale(plan: PlanEntry): boolean {
  return plan.stale.length > 0 && (plan.state === 'validated' || plan.state === 'approved');
}

// The plan is what is heard: its preview, or its proposal branch.
export function listening(plan: PlanEntry, audition: Audition): boolean {
  if (audition.heard === 'preview') return audition.preview?.plan === plan.hash;
  return plan.proposalBranch !== undefined && audition.heard === plan.proposalBranch;
}

// The ticks cannot change while the plan is heard (UI redesign 11.1): the
// preview plays the ticked steps, and the engine has no way to change them
// under it.
export function ticksLocked(plan: PlanEntry, audition: Audition): boolean {
  return listening(plan, audition);
}

// A plan that has landed (applied or rolled back) is not previewed: its
// effects are in the head already.
export function landed(plan: PlanEntry): boolean {
  return plan.state === 'applied' || plan.state === 'rolled_back';
}

export function actionSet(plan: PlanEntry, audition: Audition, chosen: Selection, agentConnected = false, settling = false): ActionSet {
  const set = actionsOf(plan, audition, chosen, agentConnected);
  // Another reason keeps its own words.
  if (settling && set.primary?.id === 'apply' && !set.disabled.has('apply')) (set.disabled as Map<ActionId, DisabledReason>).set('apply', 'settling');
  return set;
}

function actionsOf(plan: PlanEntry, audition: Audition, chosen: Selection, agentConnected: boolean): ActionSet {
  const disabled = new Map<ActionId, DisabledReason>();
  const auditioner = audition.heard !== null;
  if (plan.state === 'applied') return { primary: { id: 'undo' }, secondary: [], listen: null, disabled };
  if (plan.state !== 'validated' && plan.state !== 'approved') return EMPTY;
  const reject: ActionEntry[] = [{ id: 'reject' }];
  if (isStale(plan)) {
    // Needs update: nothing to hear or apply; the agent may redo it.
    return { primary: agentConnected ? { id: 'redo' } : null, secondary: reject, listen: null, disabled };
  }
  const heard = listening(plan, audition) ? 'b' : 'a';
  if (plan.state === 'validated') {
    const steps = chosen.canApproveSelected ? { steps: chosen.steps } : {};
    if (chosen.steps.length === 0) {
      disabled.set('apply', 'noneTicked');
      disabled.set('listen', 'noneTicked');
    }
    const listen: ListenBlock | null = auditioner ? { a: { id: 'stop' }, b: { id: 'listen', ...steps }, heard } : null;
    let apply: { steps?: readonly number[] } = steps;
    if (audition.heard === 'preview') {
      if (audition.preview === null) disabled.set('apply', 'heardUnknown');
      else if (audition.preview.plan === plan.hash) {
        const playing = [...audition.preview.steps].sort((a, b) => a - b);
        apply = playing.length === plan.steps.length ? {} : { steps: playing };
        const same = playing.length === chosen.steps.length && playing.every((step, i) => step === chosen.steps[i]);
        if (!same) disabled.set('apply', 'heardDiffers');
      }
    }
    return { primary: { id: 'apply', ...apply }, secondary: reject, listen, disabled };
  }
  // Approved: by another client, or proposed on a branch.
  const listen: ListenBlock | null = plan.proposalBranch !== undefined && auditioner ? { a: { id: 'stop' }, b: { id: 'listen' }, heard } : null;
  return { primary: { id: 'apply' }, secondary: reject, listen, disabled };
}

// What Ctrl+Return runs (m5b-ui-audition; UI redesign 3.6, 4.5 C4): the
// primary when it is Apply and can run now (not disabled with a reason, and
// allowed by engine.capabilities), else nothing.
export function primaryAction(set: ActionSet, allowed: (entry: ActionEntry) => boolean): ActionEntry | null {
  const primary = set.primary;
  if (!primary || primary.id !== 'apply' || set.disabled.has(primary.id) || !allowed(primary)) return null;
  return primary;
}

// The button's words: "Apply N / M" for a plan under review (N the steps it
// applies), "Apply" for one approved already; "Reject..."; "Undo this plan";
// "Ask <agent> to redo it"; A and B are worded by the card.
export function actionLabel(entry: ActionEntry, plan: PlanEntry, t: T = translator('en'), agent = ''): string {
  const total = plan.steps.length;
  switch (entry.id) {
    case 'apply':
      return plan.state === 'validated' ? t('plans.applySome', { count: entry.steps?.length ?? total, total }) : t('plans.apply');
    case 'reject':
      return t('plans.rejectAsk');
    case 'undo':
      return t('plans.undo');
    case 'redo':
      return t('plans.redo', { agent });
    case 'listen':
      return t('plans.sideB');
    case 'stop':
      return t('plans.sideA');
  }
}

// The methods an action sends, for the capability rule (UI redesign 3.0).
export function actionMethods(id: ActionId, plan: PlanEntry): readonly string[] {
  const branch = plan.proposalBranch !== undefined;
  switch (id) {
    case 'apply':
      return plan.state === 'validated' ? ['plan.approve', 'plan.apply'] : branch ? ['proposal.merge'] : ['plan.apply'];
    case 'reject':
      return branch ? ['proposal.discard'] : ['plan.reject'];
    case 'listen':
      return plan.state === 'validated' ? ['audition.preview'] : ['audition.hear'];
    case 'stop':
      return ['audition.hear'];
    case 'undo':
      return ['plan.rollback'];
    case 'redo':
      return ['agent.request'];
  }
}

// The features an action needs beside its methods.
export function actionFeatures(id: ActionId, plan: PlanEntry): readonly string[] {
  if (id === 'listen' && plan.state === 'validated') return ['auditionPreview'];
  if (id === 'redo') return ['agentRequests'];
  return [];
}

export function actionAllowed(id: ActionId, plan: PlanEntry, can: CapabilitySelector): boolean {
  return actionMethods(id, plan).every((m) => can.has(m)) && actionFeatures(id, plan).every((f) => can.feature(f));
}

// The request an action sends, or null when it has none to send (redo goes
// through agent.request, model/agents.ts; an approved plan without a branch
// has nothing to hear).
export function planAction(entry: ActionEntry, plan: PlanEntry, note: string): PlanAction | null {
  const branch = plan.proposalBranch;
  switch (entry.id) {
    case 'apply':
      if (plan.state === 'validated') return { kind: 'approveApply', plan: plan.hash, ...(entry.steps ? { steps: entry.steps } : {}) };
      return branch !== undefined ? { kind: 'merge', branch } : { kind: 'apply', plan: plan.hash };
    case 'reject':
      return branch !== undefined ? { kind: 'discard', branch } : { kind: 'reject', plan: plan.hash, note };
    case 'listen':
      if (plan.state === 'validated') return { kind: 'listen', plan: plan.hash, ...(entry.steps ? { steps: entry.steps } : {}) };
      return branch !== undefined ? { kind: 'hear', side: branch } : null;
    case 'stop':
      return { kind: 'hear', side: 'main' };
    case 'undo':
      return { kind: 'undo', plan: plan.hash };
    case 'redo':
      return null;
  }
}

function changedEntitiesOf(data: unknown): string[] {
  const changed = (data as { changedEntities?: unknown } | null | undefined)?.changedEntities;
  if (!Array.isArray(changed)) return [];
  return changed
    .map((entry) => (typeof entry === 'string' ? entry : (entry as { ref?: unknown } | null)?.ref))
    .filter((ref): ref is string => typeof ref === 'string');
}

export function refused(error: unknown, failedAt: string, reached: Reached | null, plan?: string): Extract<ActionOutcome, { ok: false }> {
  const at = { failedAt, reached, ...(plan !== undefined ? { plan } : {}) };
  if (error instanceof ProtocolError) {
    const changedEntities = error.code === 'plan_stale' ? changedEntitiesOf(error.data) : [];
    const detail = changedEntities.length > 0 ? ` (${changedEntities.join(', ')})` : '';
    return {
      ok: false,
      ...at,
      code: error.code,
      message: `${error.code}: ${error.message}${detail}`,
      engineMessage: error.message,
      changedEntities,
    };
  }
  return { ok: false, ...at, code: null, message: String(error), engineMessage: String(error), changedEntities: [] };
}

// One step of a chain: the request, or the refusal that stops it.
class Chain {
  reached: Reached | null = null;
  plan: string | undefined;
  constructor(private readonly client: ActionClient) {}
  async send(method: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.client.request(method, params);
    } catch (error) {
      throw new Stop(refused(error, method, this.reached, this.plan));
    }
  }
  // An answer that lacks what the next request needs.
  malformed(method: string, message: string): never {
    throw new Stop(refused(new ProtocolError('internal_error', message), method, this.reached, this.plan));
  }
  // plan.approve, with the steps of a partial approval: the plan to go on with.
  async approve(plan: string, steps: readonly number[] | undefined): Promise<string> {
    const params: Record<string, unknown> = steps ? { plan, steps: [...steps] } : { plan };
    const answer = (await this.send('plan.approve', params)) as { hash?: unknown } | null;
    this.reached = 'approved';
    if (!steps) return plan;
    if (typeof answer?.hash !== 'string') this.malformed('plan.approve', 'plan.approve named no sub-plan');
    this.plan = answer.hash;
    return answer.hash;
  }
}

class Stop {
  constructor(readonly outcome: ActionOutcome) {}
}

const done = (result: unknown, reached: Reached, plan?: string): ActionOutcome => ({
  ok: true,
  result,
  failedAt: null,
  reached,
  ...(plan !== undefined ? { plan } : {}),
});

export async function runAction(client: ActionClient, action: PlanAction): Promise<ActionOutcome> {
  const chain = new Chain(client);
  try {
    switch (action.kind) {
      case 'approveApply': {
        const plan = await chain.approve(action.plan, action.steps);
        const result = await chain.send('plan.apply', { plan });
        return done(result, 'applied', chain.plan);
      }
      case 'listen': {
        const params: Record<string, unknown> = action.steps ? { plan: action.plan, steps: [...action.steps] } : { plan: action.plan };
        return done(await chain.send('audition.preview', params), 'previewed');
      }
      case 'reject':
        return done(await chain.send('plan.reject', { plan: action.plan, note: action.note }), 'rejected');
      case 'apply':
        return done(await chain.send('plan.apply', { plan: action.plan }), 'applied');
      case 'undo':
        return done(await chain.send('plan.rollback', { plan: action.plan }), 'rolledBack');
      case 'merge':
        return done(await chain.send('proposal.merge', { branch: action.branch }), 'applied');
      case 'discard':
        return done(await chain.send('proposal.discard', { branch: action.branch }), 'discarded');
      case 'hear':
        return done(await chain.send('audition.hear', { side: action.side }), 'heard');
    }
  } catch (error) {
    if (error instanceof Stop) return error.outcome;
    return refused(error, action.kind, chain.reached, chain.plan);
  }
}

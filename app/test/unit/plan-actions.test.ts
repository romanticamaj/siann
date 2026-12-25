// The Plans tab's actions (m5-ui-plan-panel; spec "Frontend", plan review;
// UI redesign 4.5 C4), in the words and states of plans-a since m5c-ui-plans
// (UI redesign 11.1): a waiting plan has Apply N / M (or Apply) and Reject...,
// and the A/B pair while the engine reports the side heard; B previews the
// ticked steps (audition.preview: nothing approved, no branch, the plan stays
// waiting and whole); an applied plan has Undo this plan (plan.rollback); a
// plan that needs an update has Ask <agent> to redo it when an agent is
// connected, and Reject.... "Approve and apply" is a chain of today's
// methods: it stops at the first refusal, reports where (failedAt) and what
// the engine reached (reached), and retries nothing. The plan's state is left
// to plan.changed.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ProtocolError } from '../../src/renderer/model/session-client';
import type { PlanEntry } from '../../src/renderer/model/plan-store';
import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import {
  actionAllowed,
  actionLabel,
  actionSet,
  landed,
  listening,
  planAction,
  primaryAction,
  runAction,
  ticksLocked,
  type ActionClient,
  type ActionId,
  type ActionSet,
  type Audition,
  type PlanAction,
} from '../../src/renderer/plans/actions';
import { selection } from '../../src/renderer/plans/diff';

const PLAN = 'sha256:' + '1'.repeat(64);
const SUB = 'sha256:' + '5'.repeat(64);

type Sent = { method: string; params: Record<string, unknown> };

class FakeActionClient implements ActionClient {
  readonly sent: Sent[] = [];
  constructor(private readonly answer: (method: string, params: Record<string, unknown>, index: number) => unknown = () => ({})) {}
  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const index = this.sent.length;
    this.sent.push({ method, params });
    try {
      return Promise.resolve(this.answer(method, params, index));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

const entry = (
  state: PlanEntry['state'],
  extra: { proposalBranch?: string; appliedRevision?: string; stale?: boolean; steps?: number } = {},
): PlanEntry => ({
  hash: PLAN,
  state,
  steps: Array.from({ length: extra.steps ?? 5 }, (_, i) => ({ op: 'track.set_mute', trackId: 'trk_a', mute: i % 2 === 0 })),
  stale: extra.stale ? [{ ref: 'track:trk_a', change: 'modified' }] : [],
  ...(extra.proposalBranch ? { proposalBranch: extra.proposalBranch } : {}),
  ...(extra.appliedRevision ? { appliedRevision: extra.appliedRevision } : {}),
  raw: {},
});

const ALL = selection(new Set([0, 1, 2, 3, 4]), 5);
const SUBSET = selection(new Set([0, 1, 3]), 5);
const NONE = selection(new Set(), 5);

// The ids in display order: primary first, then Reject..., then the A/B pair.
function ids(set: ActionSet): ActionId[] {
  return [...(set.primary ? [set.primary.id] : []), ...set.secondary.map((a) => a.id), ...(set.listen ? [set.listen.a.id, set.listen.b.id] : [])];
}

const MAIN: Audition = { heard: 'main', preview: null };
const UNKNOWN: Audition = { heard: null, preview: null };
const heardBranch = (branch: string): Audition => ({ heard: branch, preview: null });
const heardPreview = (steps: number[], plan = PLAN): Audition => ({ heard: 'preview', preview: { plan, steps } });

function disabled(set: ActionSet): Record<string, string> {
  return Object.fromEntries(set.disabled);
}

test('the action set per state: one primary, Reject..., the A/B pair, nothing else (plans-a)', () => {
  const cases: Array<[string, ActionSet, ActionId[], Record<string, string>]> = [
    ['validated, all ticked', actionSet(entry('validated'), MAIN, ALL), ['apply', 'reject', 'stop', 'listen'], {}],
    ['validated, side unknown: no A/B', actionSet(entry('validated'), UNKNOWN, ALL), ['apply', 'reject'], {}],
    ['validated, subset', actionSet(entry('validated'), MAIN, SUBSET), ['apply', 'reject', 'stop', 'listen'], {}],
    ['validated, none ticked', actionSet(entry('validated'), MAIN, NONE), ['apply', 'reject', 'stop', 'listen'], { apply: 'noneTicked', listen: 'noneTicked' }],
    ['validated, needs update, no agent', actionSet(entry('validated', { stale: true }), MAIN, ALL), ['reject'], {}],
    ['validated, needs update, an agent', actionSet(entry('validated', { stale: true }), MAIN, ALL, true), ['redo', 'reject'], {}],
    ['approved by another client', actionSet(entry('approved'), MAIN, ALL), ['apply', 'reject'], {}],
    ['approved on a branch, main heard', actionSet(entry('approved', { proposalBranch: 'p1' }), MAIN, ALL), ['apply', 'reject', 'stop', 'listen'], {}],
    ['approved on a branch, branch heard', actionSet(entry('approved', { proposalBranch: 'p1' }), heardBranch('p1'), ALL), ['apply', 'reject', 'stop', 'listen'], {}],
    ['applied', actionSet(entry('applied'), MAIN, ALL), ['undo'], {}],
  ];
  for (const [name, set, expected, reasons] of cases) {
    assert.deepEqual(ids(set), expected, name);
    assert.deepEqual(disabled(set), reasons, name);
  }
  for (const state of ['rejected', 'rolled_back', 'draft'] as const) {
    const set = actionSet(entry(state), MAIN, ALL);
    assert.equal(set.primary, null, state);
    assert.deepEqual(set.secondary, [], state);
    assert.equal(set.listen, null, state);
  }
});

test('A/B: B is pressed while this plan\'s preview or its branch is heard; the ticks lock then (m5c-ui-plans)', () => {
  const plan = entry('validated');
  assert.equal(actionSet(plan, MAIN, ALL).listen?.heard, 'a');
  assert.equal(actionSet(plan, heardPreview([0, 1, 3]), SUBSET).listen?.heard, 'b');
  // Another plan's preview: this card is not heard.
  assert.equal(actionSet(plan, heardPreview([0], SUB), ALL).listen?.heard, 'a');
  assert.equal(listening(plan, heardPreview([0, 1, 3])), true);
  assert.equal(ticksLocked(plan, heardPreview([0, 1, 3])), true);
  assert.equal(ticksLocked(plan, MAIN), false);
  const branch = entry('approved', { proposalBranch: 'p1' });
  assert.equal(listening(branch, heardBranch('p1')), true);
  assert.equal(listening(branch, heardBranch('p2')), false);
  // B carries the ticked subset; all ticked is the whole plan.
  assert.deepEqual(actionSet(plan, MAIN, SUBSET).listen?.b, { id: 'listen', steps: [0, 1, 3] });
  assert.deepEqual(actionSet(plan, MAIN, ALL).listen?.b, { id: 'listen' });
});

// The review at landing (2026-12-25): what Apply lands while B is heard is
// what B plays. Its steps come from the preview the engine reports
// (audition.changed), not from the ticks; when the engine's steps are unknown,
// or are not the ticked ones (another client started the preview, or the
// ticks were reset under it), Apply is disabled until listening stops.
test('while the plan\'s preview is heard, Apply applies exactly the steps heard; unknown or different steps disable it', () => {
  const plan = entry('validated');
  const t = translator('en');
  const allowed = () => true;
  // Heard and ticked agree: the heard steps.
  const same = actionSet(plan, heardPreview([0, 1, 3]), SUBSET);
  assert.deepEqual(same.primary, { id: 'apply', steps: [0, 1, 3] });
  assert.deepEqual(disabled(same), {});
  assert.deepEqual(planAction(same.primary!, plan, ''), { kind: 'approveApply', plan: PLAN, steps: [0, 1, 3] });
  const whole = actionSet(plan, heardPreview([0, 1, 2, 3, 4]), ALL);
  assert.deepEqual(whole.primary, { id: 'apply' }, 'every step heard: the whole plan');
  assert.deepEqual(disabled(whole), {});
  // Three steps play, the ticks say five: never "Apply 5 / 5" over a preview of three.
  const fewer = actionSet(plan, heardPreview([0, 1, 3]), ALL);
  assert.deepEqual(fewer.primary, { id: 'apply', steps: [0, 1, 3] }, 'the entry is the heard steps, never the ticks');
  assert.equal(actionLabel(fewer.primary!, plan, t), 'Apply 3 / 5');
  assert.deepEqual(disabled(fewer), { apply: 'heardDiffers' });
  assert.equal(primaryAction(fewer, allowed), null, 'Ctrl+Return runs nothing');
  // Five steps play, three are ticked.
  const more = actionSet(plan, heardPreview([0, 1, 2, 3, 4]), SUBSET);
  assert.deepEqual(more.primary, { id: 'apply' });
  assert.deepEqual(disabled(more), { apply: 'heardDiffers' });
  // Other steps of the same count.
  assert.deepEqual(disabled(actionSet(plan, heardPreview([0, 2, 3]), SUBSET)), { apply: 'heardDiffers' });
  // A preview is heard and the store does not know which: nothing is applied on a guess.
  const unknown = actionSet(plan, { heard: 'preview', preview: null }, SUBSET);
  assert.deepEqual(disabled(unknown), { apply: 'heardUnknown' });
  assert.equal(primaryAction(unknown, allowed), null);
  // A (stop) and Reject stay: listening can always stop.
  for (const set of [fewer, more, unknown]) {
    assert.equal(set.disabled.has('stop'), false);
    assert.equal(set.disabled.has('reject'), false);
  }
  // Once listening stops, Apply follows the ticks again.
  const stopped = actionSet(plan, MAIN, SUBSET);
  assert.deepEqual(stopped.primary, { id: 'apply', steps: [0, 1, 3] });
  assert.deepEqual(disabled(stopped), {});
  // Another plan's preview does not change this card's Apply.
  assert.deepEqual(disabled(actionSet(plan, heardPreview([0], SUB), SUBSET)), {});
  // Both reasons have their words in every catalog.
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const tl = translator(locale);
    for (const reason of ['heardDiffers', 'heardUnknown'] as const) assert.ok(tl(`actionReason.${reason}`).length > 0, `${locale} ${reason}`);
  }
});

// A plan that has just taken the card (plans/selection.ts, SettleGate): Apply
// is disabled with its reason, for the button and for Ctrl+Return alike.
test('while the card settles Apply is disabled with a reason; listening, Reject, redo and undo are not', () => {
  const allowed = () => true;
  for (const plan of [entry('validated'), entry('approved'), entry('approved', { proposalBranch: 'p1' })]) {
    const set = actionSet(plan, MAIN, ALL, false, true);
    assert.deepEqual(disabled(set), { apply: 'settling' }, plan.state);
    assert.equal(primaryAction(set, allowed), null, 'Ctrl+Return runs nothing');
    assert.equal(set.primary?.id, 'apply', 'the button stays where it is');
  }
  assert.deepEqual(disabled(actionSet(entry('validated'), MAIN, ALL, false, false)), {});
  assert.deepEqual(disabled(actionSet(entry('validated', { stale: true }), MAIN, ALL, true, true)), {}, 'redo asks, it applies nothing');
  assert.deepEqual(disabled(actionSet(entry('applied'), MAIN, ALL, false, true)), {}, 'undo is a history row\'s');
  // Another reason keeps its own words.
  assert.equal(actionSet(entry('validated'), MAIN, NONE, false, true).disabled.get('apply'), 'noneTicked');
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) assert.ok(translator(locale)('actionReason.settling').length > 0, locale);
});

test('the words: Apply N / M, Apply, Reject..., Undo this plan, Ask <agent> to redo it, Original and Changed; never Approve, Merge, Proposal or Main', () => {
  const t = translator('en');
  const plan = entry('validated');
  const whole = actionSet(plan, MAIN, ALL);
  assert.equal(actionLabel(whole.primary!, plan, t), 'Apply 5 / 5');
  assert.deepEqual(whole.primary!.steps, undefined, 'all ticked: the whole plan');
  const some = actionSet(plan, MAIN, SUBSET);
  assert.deepEqual(some.primary!.steps, [0, 1, 3]);
  assert.equal(actionLabel(some.primary!, plan, t), 'Apply 3 / 5');
  assert.equal(actionLabel({ id: 'apply' }, entry('approved'), t), 'Apply');
  assert.equal(actionLabel({ id: 'reject' }, plan, t), 'Reject…');
  assert.equal(actionLabel({ id: 'undo' }, entry('applied'), t), 'Undo this plan');
  assert.equal(actionLabel({ id: 'redo' }, plan, t, 'mix-assistant'), 'Ask mix-assistant to redo it');
  assert.equal(actionLabel({ id: 'stop' }, plan, t), 'Original');
  assert.equal(actionLabel({ id: 'listen' }, plan, t), 'Changed');
  for (const id of ['apply', 'reject', 'undo', 'redo', 'stop', 'listen'] as const) {
    for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
      const label = actionLabel({ id }, plan, translator(locale), 'x');
      assert.doesNotMatch(label, /approve|merge|proposal|\bmain\b|核准|合併|合并|提案|主線|主线/i, `${locale} ${id}`);
    }
  }
});

test('what each action sends: B previews, Apply approves and applies (or merges a branch), Reject rejects (or discards a branch), Undo rolls back', () => {
  const plan = entry('validated');
  assert.deepEqual(planAction({ id: 'listen', steps: [0, 1] }, plan, ''), { kind: 'listen', plan: PLAN, steps: [0, 1] });
  assert.deepEqual(planAction({ id: 'listen' }, plan, ''), { kind: 'listen', plan: PLAN });
  assert.deepEqual(planAction({ id: 'stop' }, plan, ''), { kind: 'hear', side: 'main' });
  assert.deepEqual(planAction({ id: 'apply', steps: [0, 1] }, plan, ''), { kind: 'approveApply', plan: PLAN, steps: [0, 1] });
  assert.deepEqual(planAction({ id: 'reject' }, plan, 'too loud'), { kind: 'reject', plan: PLAN, note: 'too loud' });
  assert.deepEqual(planAction({ id: 'undo' }, entry('applied'), ''), { kind: 'undo', plan: PLAN });
  assert.deepEqual(planAction({ id: 'apply' }, entry('approved'), ''), { kind: 'apply', plan: PLAN });
  const branch = entry('approved', { proposalBranch: 'p1' });
  assert.deepEqual(planAction({ id: 'apply' }, branch, ''), { kind: 'merge', branch: 'p1' });
  assert.deepEqual(planAction({ id: 'reject' }, branch, 'no'), { kind: 'discard', branch: 'p1' });
  assert.deepEqual(planAction({ id: 'listen' }, branch, ''), { kind: 'hear', side: 'p1' });
  // Redo is an agent request, sent by the panel.
  assert.equal(planAction({ id: 'redo' }, plan, ''), null);
});

test('an action is offered only when engine.capabilities lists what it sends', () => {
  const caps = (methods: string[], features: Record<string, boolean> = {}): Capabilities =>
    ({ schema: 'siann.capabilities.v0', methods, events: [], features, limits: {} }) as unknown as Capabilities;
  const plan = entry('validated');
  const full = capabilitySelector(caps(['plan.approve', 'plan.apply', 'plan.reject', 'audition.preview', 'audition.hear', 'plan.rollback', 'agent.request'], { auditionPreview: true, agentRequests: true }));
  for (const id of ['apply', 'reject', 'listen', 'stop'] as const) assert.equal(actionAllowed(id, plan, full), true, id);
  assert.equal(actionAllowed('undo', entry('applied'), full), true);
  assert.equal(actionAllowed('redo', plan, full), true);
  const old = capabilitySelector(caps(['plan.approve', 'plan.apply', 'plan.reject', 'audition.hear']));
  assert.equal(actionAllowed('listen', plan, old), false, 'no audition.preview: no B');
  assert.equal(actionAllowed('undo', entry('applied'), old), false, 'no plan.rollback: no Undo');
  assert.equal(actionAllowed('redo', plan, old), false, 'no agent.request: no redo');
});

const refusal = (code = 'invalid_state') => new ProtocolError(code, `refused: ${code}`);

// Plays the engine: answers by method, refusing the request at `refuseAt` (0-based).
function engine(refuseAt: number | null, answers: Record<string, unknown> = {}) {
  return new FakeActionClient((method, _params, index) => {
    if (index === refuseAt) throw refusal(method === 'audition.hear' ? 'audition_budget_exceeded' : 'invalid_state');
    if (method in answers) return answers[method];
    if (method === 'plan.propose') return { branch: 'p4', revision: { id: 'r5' } };
    return {};
  });
}

test('Approve and apply: plan.approve then plan.apply; a refusal stops the chain where it happened', async () => {
  const expected: Sent[] = [
    { method: 'plan.approve', params: { plan: PLAN } },
    { method: 'plan.apply', params: { plan: PLAN } },
  ];
  const ok = engine(null);
  const done = await runAction(ok, { kind: 'approveApply', plan: PLAN });
  assert.equal(done.ok, true);
  assert.equal(done.failedAt, null);
  assert.equal(done.reached, 'applied');
  assert.deepEqual(ok.sent, expected);

  const first = engine(0);
  const atApprove = await runAction(first, { kind: 'approveApply', plan: PLAN });
  assert.equal(atApprove.ok, false);
  assert.equal(atApprove.failedAt, 'plan.approve');
  assert.equal(atApprove.reached, null);
  assert.deepEqual(first.sent, expected.slice(0, 1), 'nothing else sent');

  const second = engine(1);
  const atApply = await runAction(second, { kind: 'approveApply', plan: PLAN });
  assert.equal(atApply.ok, false);
  if (atApply.ok) return;
  assert.equal(atApply.failedAt, 'plan.apply');
  assert.equal(atApply.reached, 'approved', 'the plan stays approved');
  assert.equal(atApply.code, 'invalid_state');
  assert.deepEqual(second.sent, expected, 'no retry');
});

test('Approve N of M: plan.approve {steps}, then plan.apply of the sub-plan the answer names', async () => {
  const answers = { 'plan.approve': { schema: 'siann.plan.v1', hash: SUB, state: 'approved', parentPlan: PLAN } };
  const expected: Sent[] = [
    { method: 'plan.approve', params: { plan: PLAN, steps: [0, 1, 3] } },
    { method: 'plan.apply', params: { plan: SUB } },
  ];
  const ok = engine(null, answers);
  const done = await runAction(ok, { kind: 'approveApply', plan: PLAN, steps: [0, 1, 3] });
  assert.equal(done.ok, true);
  assert.equal(done.plan, SUB, 'the outcome names the plan the chain ended on');
  assert.deepEqual(ok.sent, expected);

  for (const [at, failedAt, reached] of [
    [0, 'plan.approve', null],
    [1, 'plan.apply', 'approved'],
  ] as const) {
    const client = engine(at, answers);
    const outcome = await runAction(client, { kind: 'approveApply', plan: PLAN, steps: [0, 1, 3] });
    assert.equal(outcome.ok, false, `refused at ${at}`);
    assert.equal(outcome.failedAt, failedAt);
    assert.equal(outcome.reached, reached);
    assert.deepEqual(client.sent, expected.slice(0, at + 1));
  }

  // An approve answer without a hash: nothing to apply.
  const nameless = engine(null, { 'plan.approve': { state: 'approved' } });
  const broken = await runAction(nameless, { kind: 'approveApply', plan: PLAN, steps: [0] });
  assert.equal(broken.ok, false);
  if (broken.ok) return;
  assert.equal(broken.code, 'internal_error');
  assert.equal(broken.failedAt, 'plan.approve');
  assert.deepEqual(nameless.sent.map((s) => s.method), ['plan.approve'], 'plan.apply is not sent');
});

test('single-request actions map to their protocol request', async () => {
  const cases: Array<[PlanAction, Sent]> = [
    [{ kind: 'reject', plan: PLAN, note: 'too loud' }, { method: 'plan.reject', params: { plan: PLAN, note: 'too loud' } }],
    [{ kind: 'apply', plan: PLAN }, { method: 'plan.apply', params: { plan: PLAN } }],
    [{ kind: 'merge', branch: 'p4' }, { method: 'proposal.merge', params: { branch: 'p4' } }],
    [{ kind: 'discard', branch: 'p4' }, { method: 'proposal.discard', params: { branch: 'p4' } }],
    [{ kind: 'hear', side: 'main' }, { method: 'audition.hear', params: { side: 'main' } }],
    [{ kind: 'hear', side: 'p4' }, { method: 'audition.hear', params: { side: 'p4' } }],
    [{ kind: 'listen', plan: PLAN }, { method: 'audition.preview', params: { plan: PLAN } }],
    [{ kind: 'listen', plan: PLAN, steps: [0, 2] }, { method: 'audition.preview', params: { plan: PLAN, steps: [0, 2] } }],
    [{ kind: 'undo', plan: PLAN }, { method: 'plan.rollback', params: { plan: PLAN } }],
  ];
  for (const [action, expected] of cases) {
    const client = engine(null);
    const outcome = await runAction(client, action);
    assert.equal(outcome.ok, true, action.kind);
    assert.deepEqual(client.sent, [expected], action.kind);
    const refused = engine(0);
    const failed = await runAction(refused, action);
    assert.equal(failed.ok, false, action.kind);
    assert.equal(failed.failedAt, expected.method, action.kind);
    assert.equal(refused.sent.length, 1, `${action.kind}: no retry`);
  }
});

test('plan_stale is reported with its changed entities and nothing is retried', async () => {
  const client = new FakeActionClient(() => {
    throw new ProtocolError('plan_stale', 'stale', undefined, {
      plan: PLAN,
      changedEntities: [{ ref: 'track:trk_a', change: 'modified' }],
    });
  });
  const outcome = await runAction(client, { kind: 'approveApply', plan: PLAN });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 'plan_stale');
  assert.deepEqual(outcome.changedEntities, ['track:trk_a']);
  assert.match(outcome.message, /plan_stale/);
  assert.equal(client.sent.length, 1, 'one request, no retry');
});

test('plan_stale is reported with its changed entities and nothing is retried', async () => {
  const client = new FakeActionClient(() => {
    throw new ProtocolError('plan_stale', 'stale', undefined, {
      plan: PLAN,
      changedEntities: [{ ref: 'track:trk_a', change: 'modified' }],
    });
  });
  const outcome = await runAction(client, { kind: 'approveApply', plan: PLAN });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.code, 'plan_stale');
  assert.deepEqual(outcome.changedEntities, ['track:trk_a']);
  assert.match(outcome.message, /plan_stale/);
  assert.equal(client.sent.length, 1, 'one request, no retry');
});

test('an applied or rolled-back plan has landed: no preview of it is asked', () => {
  assert.equal(landed(entry('applied', { appliedRevision: 'r7' })), true);
  assert.equal(landed(entry('rolled_back', { appliedRevision: 'r7' })), true);
  for (const state of ['draft', 'validated', 'approved', 'rejected'] as const) assert.equal(landed(entry(state)), false, state);
});

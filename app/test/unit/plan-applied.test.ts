// Applying a plan is not asked about (m5c-ui-feedback-window; UI redesign
// 11.1, "What is not asked"; the mix-ai mockup feedback-a's second message,
// "已套用「提升副歌」的 4 項變更" with 復原): it raises one done message that
// names the plan and the changes it applied, and offers Undo, which for an
// applied plan is the plan card's undo (plan.rollback {plan}), offered only
// while the plan's revision is main's head and the edit guard allows undo.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Locale } from '../../src/renderer/i18n/locale';
import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import { PlanStore } from '../../src/renderer/model/plan-store';
import { UndoOffer } from '../../src/renderer/model/undo-offer';
import type { ActionOutcome, PlanAction } from '../../src/renderer/plans/actions';
import { AppliedAnnouncer, appliedPlanLine } from '../../src/renderer/plans/applied';
import { isolateName } from '../../src/renderer/plans/isolate';
import { ToastStore } from '../../src/renderer/shell/toast-store';

const HASH = 'sha256:' + 'a'.repeat(64);
const SUB = 'sha256:' + 'b'.repeat(64);

function planObject(hash: string, extra: Record<string, unknown> = {}) {
  return { schema: 'siann.plan.v1', hash, state: 'approved', baseRevision: 'r1', steps: [{}, {}, {}, {}], readSet: [], writeSet: [], stale: [], ...extra };
}

function rig(extra: Record<string, unknown> = { title: 'Lift the chorus' }) {
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const plans = new PlanStore({ now: () => 0 });
  plans.setStatus(planObject(HASH, extra));
  plans.setStatus(planObject('sha256:' + 'c'.repeat(64), { proposalBranch: 'prop_1', title: 'Wider drums' }));
  let revision = 'r10';
  const headListeners = new Set<() => void>();
  const head = { getSnapshot: () => ({ revision }), subscribe: (l: () => void) => (headListeners.add(l), () => void headListeners.delete(l)) };
  const guard = { canUndo: () => true, subscribe: () => () => undefined };
  let edits = 0;
  const offer = new UndoOffer({ toasts, head, guard, undo: () => void (edits += 1), locale: (): Locale => 'en' });
  const rollbacks: string[] = [];
  const can = capabilitySelector({ methods: ['plan.list'], features: { planMetadata: true } });
  const applied = new AppliedAnnouncer({ plans, offer, toasts, rollback: (hash) => rollbacks.push(hash), locale: () => 'en', can: () => can });
  const setHead = (next: string) => {
    revision = next;
    for (const l of [...headListeners]) l();
  };
  return { toasts, plans, applied, rollbacks, setHead, edits: () => edits, can };
}

const ok = (result: unknown, plan?: string): ActionOutcome => ({ ok: true, result, failedAt: null, reached: 'applied', ...(plan !== undefined ? { plan } : {}) });

test('an applied plan raises one done message naming it and its changes, with Undo that rolls the plan back', () => {
  const r = rig();
  r.applied.report({ kind: 'apply', plan: HASH }, ok({ revision: { id: 'r11' } }));
  const shown = r.toasts.getSnapshot();
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.kind, 'done');
  assert.equal(shown[0]!.text, translator('en')('toast.planApplied', { count: 4, title: isolateName('Lift the chorus') }));
  assert.equal(shown[0]!.reword?.('zh-Hant'), translator('zh-Hant')('toast.planApplied', { count: 4, title: isolateName('Lift the chorus') }));
  assert.equal(shown[0]!.action?.label('en'), 'Undo');
  r.setHead('r11');
  r.toasts.act(shown[0]!.id);
  assert.deepEqual(r.rollbacks, [HASH], 'the plan card\'s undo, not session.undo');
  assert.equal(r.edits(), 0);
});

test('the words: the mockup\'s sentence in Chinese, the step count for an untitled plan', () => {
  assert.equal(translator('zh-Hant')('toast.planApplied', { count: 4, title: '提升副歌' }), '已套用「提升副歌」的 4 項變更');
  const r = rig({});
  const plan = r.plans.getSnapshot().byHash.get(HASH)!;
  assert.equal(appliedPlanLine(plan, 2, 'en', r.can), translator('en')('toast.planAppliedSteps', { count: 2 }));
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) assert.ok(appliedPlanLine(plan, 2, locale, r.can).includes('2'), locale);
});

test('a later revision drops Undo and keeps the sentence', () => {
  const r = rig();
  r.applied.report({ kind: 'apply', plan: HASH }, ok({ revision: 'r11' }));
  r.setHead('r11');
  r.setHead('r12');
  const shown = r.toasts.getSnapshot();
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.action, undefined);
});

test('a partial apply names the sub-plan and counts the ticked steps; a merge names the branch\'s plan', () => {
  const r = rig();
  r.applied.report({ kind: 'approveApply', plan: HASH, steps: [0, 2] }, ok({ revision: 'r11' }, SUB));
  assert.equal(r.toasts.getSnapshot()[0]!.text, translator('en')('toast.planApplied', { count: 2, title: isolateName('Lift the chorus') }));
  r.setHead('r11');
  r.toasts.act(r.toasts.getSnapshot()[0]!.id);
  assert.deepEqual(r.rollbacks, [SUB]);
  r.applied.report({ kind: 'merge', branch: 'prop_1' } as PlanAction, ok({ revision: 'r12' }));
  assert.equal(r.toasts.getSnapshot().at(-1)!.text, translator('en')('toast.planApplied', { count: 4, title: isolateName('Wider drums') }));
});

test('nothing is raised for a refusal or for what did not apply', () => {
  const r = rig();
  r.applied.report({ kind: 'apply', plan: HASH }, { ok: false, failedAt: 'plan.apply', reached: null, code: 'plan_stale', message: 'x', engineMessage: 'x', changedEntities: [] } as ActionOutcome);
  r.applied.report({ kind: 'reject', plan: HASH, note: '' } as PlanAction, { ok: true, result: {}, failedAt: null, reached: 'rejected' });
  assert.equal(r.toasts.getSnapshot().length, 0);
});

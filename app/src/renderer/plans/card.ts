// A plan as a card (m5-ui-plan-panel; UI redesign 4.5 C1 and C6, P1-5), in
// the words of plans-a since m5c-ui-plans (UI redesign 11.1, "AI plans"), and
// a stale plan's reasons in user units. Pure functions over the store's plans.
//
// A plan's status is one of waiting for you, listening, applied (or applied
// N / M for the sub-plan of a partial apply, N its steps and M its parent's),
// rejected, needs update (stale, validated or approved: the engine never
// changes a plan's state on staleness) and undone (rolled back). The card's
// data is the badge, the meta line (the author and a relative time), the
// title (plans/plan-name.ts) and the intent: no hash and no revision, which
// are behind the card's closed Technical details. No protocol field carries
// a plan's submission time: the time is when this renderer first learnt of
// the plan through plan.changed (the store's firstSeen), else the plan's
// rejectedAt or approvedAt, else none.
//
// Stale reasons compare an entity at the head (plan.preview's `before`) with
// the same entity at the plan's baseRevision (session.fetch {refs, revision});
// without the base (the fetch was refused) they give the current value. Each
// name in a reason is its own bidi isolate (isolate.ts, isolateName).

import { formatMilliDb, formatPan } from '../format';
import type { Locale } from '../i18n/locale';
import { relativeTime, translator, type T } from '../i18n/t';
import { capabilitySelector, type CapabilitySelector } from '../model/capabilities';
import type { PlanEntry } from '../model/plan-store';
import { isStale, listening, type Audition } from './actions';
import type { StepNames } from './describe';
import { isolateName } from './isolate';
import { planName } from './plan-name';

export type PlanStatus = 'waiting' | 'listening' | 'applied' | 'rejected' | 'needsUpdate' | 'undone';

export interface PlanCardData {
  readonly status: PlanStatus;
  // "Applied 4 / 6" for a partial apply's sub-plan; the status's word otherwise.
  readonly statusText: string;
  readonly badgeClass: string;
  // "<author> · <time>", the time left out when unknown.
  readonly meta: string;
  readonly title: string;
  readonly intent: string | null;
  // The plan's author as sentences name it: the agent's name, or "the AI assistant".
  readonly author: string;
}

export function hash8(hash: string): string {
  return hash.replace(/^sha256:/, '').slice(0, 8);
}

const NO_AUDITION: Audition = Object.freeze({ heard: null, preview: null });

// The parent of a partial apply's sub-plan, when the store holds it.
export function parentOf(plan: PlanEntry, plans: readonly PlanEntry[]): PlanEntry | undefined {
  return plan.parentPlan !== undefined ? plans.find((p) => p.hash === plan.parentPlan) : undefined;
}

// The sub-plan a partial apply split off a rejected plan.
export function childOf(plan: PlanEntry, plans: readonly PlanEntry[]): PlanEntry | undefined {
  return plan.state === 'rejected' ? plans.find((p) => p.parentPlan === plan.hash) : undefined;
}

export function statusOf(plan: PlanEntry, audition: Audition = NO_AUDITION): PlanStatus {
  if (isStale(plan)) return 'needsUpdate';
  switch (plan.state) {
    case 'validated':
    case 'approved':
    case 'draft':
      return listening(plan, audition) ? 'listening' : 'waiting';
    case 'applied':
      return 'applied';
    case 'rejected':
      return 'rejected';
    case 'rolled_back':
      return 'undone';
  }
}

export function statusText(plan: PlanEntry, status: PlanStatus, plans: readonly PlanEntry[], t: T): string {
  const parent = status === 'applied' ? parentOf(plan, plans) : undefined;
  if (parent) return t('planStatus.appliedSome', { count: plan.steps.length, total: parent.steps.length });
  return t(`planStatus.${status}`);
}

// The badge's classes: the shared .badge of ui/right-zone.css with the
// mockup's state class where right-zone.css draws one (pending, applied,
// rejected, stale), and the plans-a states it does not (waiting, undone) as
// shell.css rules under the Plans tab.
const BADGE_CLASSES: Record<PlanStatus, string> = {
  waiting: 'waiting',
  listening: 'pending',
  applied: 'applied',
  rejected: 'rejected',
  needsUpdate: 'stale',
  undone: 'undone',
};

export function badgeClass(status: PlanStatus): string {
  return `badge ${BADGE_CLASSES[status]}`;
}

// The plan's author: the MCP agent that submitted it (with
// features.planMetadata, which carries the actor), else the generic word.
export function authorOf(plan: PlanEntry, t: T, can: CapabilitySelector): { readonly meta: string; readonly sentence: string } {
  if (can.feature('planMetadata') && plan.actor?.kind === 'mcp') {
    const name = isolateName(plan.actor.name);
    return { meta: name, sentence: name };
  }
  return { meta: t('plans.author'), sentence: t('plans.authorInSentence') };
}

export function timeOf(plan: PlanEntry, firstSeen: number | undefined, nowMs: number, locale: Locale): string | null {
  // Never the future: a clock read before the plan arrived reads "now".
  if (firstSeen !== undefined) return relativeTime(Math.min(firstSeen, nowMs), nowMs, locale);
  for (const field of ['rejectedAt', 'approvedAt'] as const) {
    const value = plan.raw[field];
    const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(ms)) return relativeTime(Math.min(ms, nowMs), nowMs, locale);
  }
  return null;
}

export function cardOf(
  plan: PlanEntry,
  allPlans: readonly PlanEntry[],
  audition: Audition,
  nowMs: number,
  firstSeen: number | undefined,
  locale: Locale,
  names: StepNames,
  can: CapabilitySelector = capabilitySelector(null),
): PlanCardData {
  const t = translator(locale);
  const status = statusOf(plan, audition);
  const author = authorOf(plan, t, can);
  const time = timeOf(plan, firstSeen, nowMs, locale);
  const name = planName(plan, t, names, can);
  return {
    status,
    statusText: statusText(plan, status, allPlans, t),
    badgeClass: badgeClass(status),
    meta: time !== null ? t('plans.meta', { author: author.meta, time }) : author.meta,
    title: name.kind === 'title' ? name.title : name.kind === 'steps' ? name.lead : t('plans.untitled'),
    intent: can.feature('planMetadata') && plan.intent !== undefined ? plan.intent : null,
    author: author.sentence,
  };
}

// The line above the buttons before a partial apply (UI redesign 11.1): what
// becomes of the unticked steps. Null unless a proper subset is ticked.
export function restSentence(ticked: number, total: number, author: string, t: T): string | null {
  if (ticked === 0 || ticked >= total) return null;
  return t('plans.rest', { count: total - ticked, author });
}

type Entity = Readonly<Record<string, unknown>>;

const nameOf = (entity: Entity | null | undefined): string | undefined =>
  typeof entity?.name === 'string' && entity.name !== '' ? entity.name : undefined;

// The changes of one track between the base and the head, one line each.
function trackChanges(name: string, base: Entity, head: Entity, t: T): string[] {
  const out: string[] = [];
  const onOff = (v: unknown) => t(v ? 'value.on' : 'value.off');
  if (base.gainMilliDb !== head.gainMilliDb && typeof base.gainMilliDb === 'number' && typeof head.gainMilliDb === 'number') {
    out.push(t('stale.volume', { name, before: formatMilliDb(base.gainMilliDb), after: formatMilliDb(head.gainMilliDb) }));
  }
  if (base.pan !== head.pan && typeof base.pan === 'number' && typeof head.pan === 'number') {
    out.push(t('stale.pan', { name, before: formatPan(base.pan), after: formatPan(head.pan) }));
  }
  if (base.mute !== head.mute) out.push(t('stale.mute', { name, before: onOff(base.mute), after: onOff(head.mute) }));
  if (base.solo !== head.solo) out.push(t('stale.solo', { name, before: onOff(base.solo), after: onOff(head.solo) }));
  if (base.name !== head.name && typeof base.name === 'string' && typeof head.name === 'string') {
    out.push(t('stale.name', { name, before: isolateName(base.name), after: isolateName(head.name) }));
  }
  return out.length > 0 ? out : [t('stale.trackChanged', { name })];
}

// `head`: the entities at the head by ref (plan.preview's before, null where
// absent); `base`: the same at the plan's baseRevision, or null when it could
// not be read.
export function staleReasons(
  plan: PlanEntry,
  head: ReadonlyMap<string, Entity | null>,
  base: ReadonlyMap<string, Entity | null> | null,
  locale: Locale,
  names: StepNames,
): string[] {
  const t = translator(locale);
  const out: string[] = [];
  for (const { ref, change } of plan.stale) {
    const type = ref.slice(0, ref.indexOf(':'));
    const id = ref.slice(ref.indexOf(':') + 1);
    const now = head.get(ref) ?? null;
    const then = base?.get(ref) ?? null;
    if (type === 'track') {
      const known = nameOf(now) ?? nameOf(then) ?? names.track(id);
      const name = known !== undefined ? isolateName(known) : t('step.aTrack');
      if (change === 'removed') out.push(t('stale.removed', { name }));
      else if (change === 'added') out.push(t('stale.added', { name }));
      else if (now && then) out.push(...trackChanges(name, then, now, t));
      else if (now && typeof now.gainMilliDb === 'number' && typeof now.pan === 'number') {
        out.push(t('stale.trackNow', { name, volume: formatMilliDb(now.gainMilliDb), pan: formatPan(now.pan) }));
      } else out.push(t('stale.trackChanged', { name }));
      continue;
    }
    if (type === 'clip') {
      const clip = now ?? then;
      const trackId = typeof clip?.trackId === 'string' ? clip.trackId : names.clip(id)?.trackId;
      const track = trackId !== undefined ? names.track(trackId) : undefined;
      out.push(track ? t('stale.clip', { track: isolateName(track) }) : t('stale.clipAny'));
      continue;
    }
    out.push(t('stale.generic'));
  }
  return out;
}

// What "Ask <agent> to redo it" tells the agent about a stale plan (the
// review at landing, 2026-12-25): each stale entity by its engine ref and
// the engine's word for the change, and for a track read at both revisions
// the fields that differ, numbers and booleans in the engine's units. A name
// is free text that a plan may have written, so it is never a value here:
// a rename is the field alone ("name changed"). The agent reads names with
// inspect_session. PlanPanel's redoRequestText writes these as the request,
// naming each by its place in the request's selection, never by its id.
export type RedoField = 'gainMilliDb' | 'pan' | 'mute' | 'solo' | 'name';

export interface RedoFieldChange {
  readonly field: RedoField;
  readonly before?: number | boolean;
  readonly after?: number | boolean;
}

export interface RedoChange {
  readonly ref: string;
  readonly change: string;
  readonly fields: readonly RedoFieldChange[];
}

export function redoChanges(plan: PlanEntry, head: ReadonlyMap<string, Entity | null>, base: ReadonlyMap<string, Entity | null> | null): RedoChange[] {
  return plan.stale.map(({ ref, change }) => {
    const fields: RedoFieldChange[] = [];
    const now = head.get(ref) ?? null;
    const then = base?.get(ref) ?? null;
    if (ref.startsWith('track:') && change === 'modified' && now && then) {
      for (const field of ['gainMilliDb', 'pan'] as const) {
        const before = then[field];
        const after = now[field];
        if (before !== after && typeof before === 'number' && typeof after === 'number') fields.push({ field, before, after });
      }
      for (const field of ['mute', 'solo'] as const) {
        const before = then[field];
        const after = now[field];
        if (before !== after && typeof before === 'boolean' && typeof after === 'boolean') fields.push({ field, before, after });
      }
      if (then.name !== now.name) fields.push({ field: 'name' });
    }
    return { ref, change, fields };
  });
}

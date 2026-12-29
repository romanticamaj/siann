// The renderer's view of the engine's plans (m5-plan-review; spec "Frontend",
// plan review; Protocol v0 item 25). Framework-free: React reads it through
// useSyncExternalStore. The engine owns every plan; this store only mirrors
// what plan.list, plan.status and plan.changed report, never an optimistic
// state. attach() wires it to a session client: plan.list once connected and
// after every sync (events a gap swallowed are re-read), again after each
// session.changed (a commit can make a plan stale), plan.status for a
// plan.changed that names a plan the store does not hold, and the heard side
// from session.inspect and audition.changed.
//
// m5-ui-plan-panel: plan.changed carries no time, note or approval time (E-7),
// so the store records when it first learnt of a plan through plan.changed
// (firstSeen, by an injected clock; a plan of a plan.list has none), raises
// an arrival for a new validated plan that is not a sub-plan (the toast), and
// re-reads plan.status when a held plan becomes rejected or approved.
//
// m5b-ui-plan-metadata (E-7): a plan carries its title, intent and actor, and
// plan.changed carries them with the rejection note, so the store merges the
// event's state, proposal branch, metadata and note into a held plan. The
// re-read on rejected ends there: only an event without a note (an engine
// before E-7) still reads plan.status. The re-read on approved stays, for
// approvedAt, which plan.changed does not carry.
//
// m5c-ui-plans: while a plan preview is heard (audition.changed {heard:
// "preview", plan, steps}, m5c-engine-audition-ticked) the store keeps the
// preview's plan and steps beside `heard`; session.inspect reports only
// "preview", so after a reconnect the preview is unknown (null) until the next
// audition.changed.

import type { ClientState, EventMessage } from './session-client';

export type PlanState = 'draft' | 'validated' | 'approved' | 'rejected' | 'applied' | 'rolled_back';

export interface StaleRef {
  readonly ref: string;
  readonly change: 'added' | 'removed' | 'modified';
}

// Who submitted a plan, as the server recorded it (docs/schemas/plan-v1.md, "Metadata").
export interface PlanActor {
  readonly kind: 'mcp' | 'ui';
  readonly name: string;
}

export interface PlanEntry {
  readonly hash: string;
  readonly state: PlanState;
  readonly steps: readonly Record<string, unknown>[];
  readonly stale: readonly StaleRef[];
  readonly proposalBranch?: string;
  readonly parentPlan?: string;
  readonly rejectionNote?: string;
  // The revision an applied (or since rolled-back) plan landed at.
  readonly appliedRevision?: string;
  // The plan's metadata (E-7, outside its hash): an optional title and intent, and the actor.
  readonly title?: string;
  readonly intent?: string;
  readonly actor?: PlanActor;
  // The plan object as the engine answered it (plan.status / plan.list).
  readonly raw: Readonly<Record<string, unknown>>;
}

// The plan preview heard: its plan and its ticked steps, sorted.
export interface PlanPreviewHeard {
  readonly plan: string;
  readonly steps: readonly number[];
}

// A take heard: the track and its lane (take N is lane N - 1).
export interface HeardTake {
  readonly trackId: string;
  readonly lane: number;
}

// The take of an audition.changed event or of session.inspect's `take`: a
// track id and an integer lane from 0 to 255, else null (never a guess).
export function parseHeardTake(value: unknown): HeardTake | null {
  if (typeof value !== 'object' || value === null) return null;
  const { trackId, lane } = value as { trackId?: unknown; lane?: unknown };
  if (typeof trackId !== 'string' || trackId === '') return null;
  if (typeof lane !== 'number' || !Number.isInteger(lane) || lane < 0 || lane > 255) return null;
  return Object.freeze({ trackId, lane });
}

export interface PlanSnapshot {
  // Submission order (plan.list), then plans learnt later in arrival order.
  readonly plans: readonly PlanEntry[];
  readonly byHash: ReadonlyMap<string, PlanEntry>;
  // Hashes a plan.changed named that the store does not hold yet.
  readonly needsStatus: readonly string[];
  // The side heard ("main" or a branch id), or null when unknown (no engine,
  // no auditioner).
  readonly heard: string | null;
  // While heard is "preview": the preview's plan and steps when the store
  // knows them (from audition.changed), else null.
  readonly preview: PlanPreviewHeard | null;
  // The take heard in place of a track's chosen one (take audition; UI redesign
  // 3.5 (f)), or null. The engine's side is then "take"; here `heard` stays
  // "main": the take heard is main's document with one track's take swapped,
  // so the hearing switch, the branch chip and the edit guard treat it as main.
  readonly heardTake: HeardTake | null;
  // When plan.changed first named each plan (the store's clock, ms).
  readonly firstSeen: ReadonlyMap<string, number>;
}

export interface PlanStoreOptions {
  // The clock firstSeen reads (Date.now by default).
  readonly now?: () => number;
}

export type PlanEvent = EventMessage;

// What attach() needs of the session client.
export interface PlanClient {
  getState(): ClientState;
  subscribe(listener: () => void): () => void;
  onEvent(type: string, listener: (event: PlanEvent) => void): () => void;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
}

const STATES: readonly PlanState[] = ['draft', 'validated', 'approved', 'rejected', 'applied', 'rolled_back'];

function isState(value: unknown): value is PlanState {
  return typeof value === 'string' && (STATES as readonly string[]).includes(value);
}

function staleOf(value: unknown): StaleRef[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (s): s is StaleRef => !!s && typeof s === 'object' && typeof (s as StaleRef).ref === 'string' && typeof (s as StaleRef).change === 'string',
  );
}

function actorOf(value: unknown): PlanActor | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const actor = value as Record<string, unknown>;
  if ((actor.kind !== 'mcp' && actor.kind !== 'ui') || typeof actor.name !== 'string') return undefined;
  return Object.freeze({ kind: actor.kind, name: actor.name });
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

// A plan object of plan.status or plan.list, or null when it is not one.
export function planEntry(raw: unknown): PlanEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const plan = raw as Record<string, unknown>;
  if (typeof plan.hash !== 'string' || !isState(plan.state)) return null;
  const steps = Array.isArray(plan.steps) ? (plan.steps as Record<string, unknown>[]) : [];
  const entry: PlanEntry = {
    hash: plan.hash,
    state: plan.state,
    steps: Object.freeze([...steps]),
    stale: Object.freeze(staleOf(plan.stale)),
    ...(typeof plan.proposalBranch === 'string' ? { proposalBranch: plan.proposalBranch } : {}),
    ...(typeof plan.parentPlan === 'string' ? { parentPlan: plan.parentPlan } : {}),
    ...(typeof plan.rejectionNote === 'string' ? { rejectionNote: plan.rejectionNote } : {}),
    ...(typeof plan.appliedRevision === 'string' ? { appliedRevision: plan.appliedRevision } : {}),
    ...(text(plan.title) !== undefined ? { title: text(plan.title)! } : {}),
    ...(text(plan.intent) !== undefined ? { intent: text(plan.intent)! } : {}),
    ...(actorOf(plan.actor) !== undefined ? { actor: actorOf(plan.actor)! } : {}),
    raw: Object.freeze({ ...plan }),
  };
  return Object.freeze(entry);
}

function freezeSnapshot(
  plans: PlanEntry[],
  needsStatus: string[],
  heard: string | null,
  firstSeen: ReadonlyMap<string, number> = new Map(),
  preview: PlanPreviewHeard | null = null,
  heardTake: HeardTake | null = null,
): PlanSnapshot {
  const byHash = new Map(plans.map((p) => [p.hash, p] as const));
  return Object.freeze({
    plans: Object.freeze(plans),
    byHash,
    needsStatus: Object.freeze(needsStatus),
    heard,
    preview: heard === 'preview' ? preview : null,
    // A take is heard on main only (the engine's side is then "take").
    heardTake: heard === 'main' ? heardTake : null,
    firstSeen,
  });
}

// The preview an audition.changed event carries, or null.
export function previewOf(event: Readonly<Record<string, unknown>>): PlanPreviewHeard | null {
  if (typeof event.plan !== 'string' || !Array.isArray(event.steps)) return null;
  const steps = event.steps.filter((s): s is number => Number.isInteger(s) && (s as number) >= 0);
  return Object.freeze({ plan: event.plan, steps: Object.freeze([...steps].sort((a, b) => a - b)) });
}

// What comes with the side heard: the preview of "preview", the take of "take".
export type HeardExtra = PlanPreviewHeard | HeardTake;

function isPreviewHeard(extra: HeardExtra | null): extra is PlanPreviewHeard {
  return extra !== null && 'plan' in extra;
}

function isHeardTake(extra: HeardExtra | null): extra is HeardTake {
  return extra !== null && 'trackId' in extra;
}

export class PlanStore {
  #snapshot: PlanSnapshot = freezeSnapshot([], [], null);
  readonly #listeners = new Set<() => void>();
  readonly #arrivalListeners = new Set<(plan: PlanEntry) => void>();
  // Plans plan.changed named before the store held them: each raises an
  // arrival once it is held, when it is a validated plan of its own.
  readonly #announce = new Set<string>();
  readonly #now: () => number;

  constructor(options: PlanStoreOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
  }

  getSnapshot(): PlanSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // A new plan from an agent: validated, not a sub-plan, first named by
  // plan.changed (not a plan the first plan.list after a connect found).
  onArrival(listener: (plan: PlanEntry) => void): () => void {
    this.#arrivalListeners.add(listener);
    return () => {
      this.#arrivalListeners.delete(listener);
    };
  }

  // Replaces every plan with a plan.list answer. With `later` (a list after
  // the first of a connection: the one session.changed asks for), a plan the
  // store did not hold is learnt now, as plan.changed would have taught it:
  // its firstSeen is recorded and it raises an arrival. That list can answer
  // with a plan before its plan.changed is read.
  fromList(result: unknown, later = false): void {
    const list = (result as { plans?: unknown } | null)?.plans;
    if (!Array.isArray(list)) return;
    const plans = list.map(planEntry).filter((p): p is PlanEntry => p !== null);
    const held = new Set(plans.map((p) => p.hash));
    const current = this.#snapshot;
    let firstSeen = current.firstSeen;
    if (later) {
      const learnt = plans.filter((p) => !current.byHash.has(p.hash) && !current.needsStatus.includes(p.hash));
      if (learnt.length > 0) {
        const seen = new Map(firstSeen);
        for (const plan of learnt) {
          if (!seen.has(plan.hash)) seen.set(plan.hash, this.#now());
          this.#announce.add(plan.hash);
        }
        firstSeen = seen;
      }
    }
    this.#set(freezeSnapshot(plans, current.needsStatus.filter((h) => !held.has(h)), current.heard, firstSeen, current.preview, current.heardTake));
    for (const plan of plans) this.#arrived(plan);
  }

  // One plan as plan.status answered it: replaced in place, or added at the end.
  setStatus(raw: unknown): void {
    const entry = planEntry(raw);
    if (!entry) return;
    const plans = [...this.#snapshot.plans];
    const index = plans.findIndex((p) => p.hash === entry.hash);
    if (index >= 0) plans[index] = entry;
    else plans.push(entry);
    const current = this.#snapshot;
    this.#set(freezeSnapshot(plans, current.needsStatus.filter((h) => h !== entry.hash), current.heard, current.firstSeen, current.preview, current.heardTake));
    this.#arrived(entry);
  }

  // A plan.changed event: the plan's state, proposal link, metadata and
  // rejection note. Returns true when the plan needs plan.status: one the
  // store does not hold (marked as needing it, its firstSeen recorded), a
  // held one that became approved (the event has no approvedAt), or one that
  // became rejected by an event without its note (an engine before E-7).
  applyChanged(event: PlanEvent): boolean {
    const hash = event.plan;
    if (typeof hash !== 'string' || !isState(event.state)) return false;
    const snapshot = this.#snapshot;
    const current = snapshot.byHash.get(hash);
    if (!current) {
      if (!snapshot.needsStatus.includes(hash)) {
        const firstSeen = new Map(snapshot.firstSeen);
        if (!firstSeen.has(hash)) firstSeen.set(hash, this.#now());
        this.#announce.add(hash);
        this.#set(freezeSnapshot([...snapshot.plans], [...snapshot.needsStatus, hash], snapshot.heard, firstSeen, snapshot.preview, snapshot.heardTake));
      }
      return true;
    }
    const branch = typeof event.proposalBranch === 'string' ? event.proposalBranch : undefined;
    const raw: Record<string, unknown> = { ...current.raw, state: event.state };
    if (branch === undefined) delete raw.proposalBranch;
    else raw.proposalBranch = branch;
    // The metadata and the note, each only when the event carries it.
    for (const field of ['title', 'intent', 'actor', 'rejectionNote'] as const) {
      if (event[field] !== undefined) raw[field] = event[field];
    }
    const next = planEntry(raw)!;
    const noted = typeof event.rejectionNote === 'string';
    const became = current.state !== event.state;
    const reread = became && (event.state === 'approved' || (event.state === 'rejected' && !noted));
    if (JSON.stringify(next.raw) === JSON.stringify(current.raw)) return reread;
    const plans = snapshot.plans.map((p) => (p.hash === hash ? next : p));
    this.#set(freezeSnapshot(plans, [...snapshot.needsStatus], snapshot.heard, snapshot.firstSeen, snapshot.preview, snapshot.heardTake));
    return reread;
  }

  // The side the engine says is heard, and what comes with it. "preview" comes
  // with the preview's plan and steps when known. "take" (with the take it
  // names) is main with that take heard; a "take" that names none is main.
  setHeard(heard: string | null, extra: HeardExtra | null = null): void {
    const snapshot = this.#snapshot;
    const side = heard === 'take' ? 'main' : heard;
    const preview = heard === 'preview' && isPreviewHeard(extra) ? extra : null;
    const heardTake = heard === 'take' && isHeardTake(extra) ? extra : null;
    const same = (a: HeardTake | null, b: HeardTake | null) => a === b || (a !== null && b !== null && a.trackId === b.trackId && a.lane === b.lane);
    if (side === snapshot.heard && JSON.stringify(preview) === JSON.stringify(snapshot.preview) && same(heardTake, snapshot.heardTake)) return;
    this.#set(freezeSnapshot([...snapshot.plans], [...snapshot.needsStatus], side, snapshot.firstSeen, preview, heardTake));
  }

  #arrived(plan: PlanEntry): void {
    if (!this.#announce.delete(plan.hash)) return;
    if (plan.state !== 'validated' || plan.parentPlan !== undefined) return;
    for (const listener of [...this.#arrivalListeners]) listener(plan);
  }

  // Follows a session client until the returned function is called.
  attach(client: PlanClient): () => void {
    let detached = false;
    let lastSync = -1;
    let lastStatus: ClientState['status'] | null = null;
    // Answers that arrive after a newer request started are dropped.
    let listGeneration = 0;
    let inspectGeneration = 0;
    // Whether a list of this connection was applied: until one is, an answer
    // is the connection's first, whose plans were not seen arriving.
    let listed = false;

    const list = () => {
      const generation = ++listGeneration;
      client.request('plan.list', {}).then(
        (result) => {
          if (detached || generation !== listGeneration) return;
          this.fromList(result, listed);
          listed = true;
        },
        () => undefined,
      );
    };
    const inspect = () => {
      const generation = ++inspectGeneration;
      client.request('session.inspect', {}).then(
        (result) => {
          if (detached || generation !== inspectGeneration) return;
          const heard = (result as { heard?: unknown } | null)?.heard;
          if (typeof heard !== 'string') this.setHeard(null);
          // session.inspect names no preview: keep the one an event gave.
          else if (heard === 'preview') this.setHeard(heard, this.#snapshot.preview);
          else if (heard === 'take') this.setHeard(heard, parseHeardTake((result as { take?: unknown } | null)?.take));
          else this.setHeard(heard);
        },
        () => undefined,
      );
    };
    const status = (hash: string) => {
      client.request('plan.status', { plan: hash }).then(
        (result) => {
          if (!detached) this.setStatus(result);
        },
        () => undefined,
      );
    };
    const onState = () => {
      if (detached) return;
      const state = client.getState();
      const becameConnected = state.status === 'connected' && lastStatus !== 'connected';
      const synced = state.status === 'connected' && state.syncCount !== lastSync;
      lastStatus = state.status;
      if (state.status !== 'connected') {
        this.setHeard(null);
        return;
      }
      if (becameConnected || synced) {
        lastSync = state.syncCount;
        listed = false;
        list();
        inspect();
      }
    };
    const offs = [
      client.subscribe(onState),
      client.onEvent('plan.changed', (event) => {
        if (detached) return;
        if (this.applyChanged(event) && typeof event.plan === 'string') status(event.plan);
      }),
      client.onEvent('audition.changed', (event) => {
        if (!detached && typeof event.heard === 'string') {
          this.setHeard(event.heard, event.heard === 'preview' ? previewOf(event) : event.heard === 'take' ? parseHeardTake(event) : null);
        }
      }),
      client.onEvent('session.changed', () => {
        if (!detached) list();
      }),
    ];
    onState();
    return () => {
      detached = true;
      for (const off of offs) off();
    };
  }

  #set(next: PlanSnapshot): void {
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

// The Plans tab of the right zone (m5-ui-plan-panel; spec "Frontend", plan
// review; UI redesign section 4), the mix-ai mockup's plans-a since
// m5c-ui-plans (UI redesign 11.1, "AI plans"): the agent row
// (m5b-ui-plan-metadata, when engine.capabilities lists features.agents),
// or, while no agent is connected, how to connect one (plans/ConnectBlock);
// then .p-scroll with the groups:
//
//   .grp "Waiting for you · N"   (with two or more, "No. K" at the right: the
//                                card's place among them, plans-a's "第 1 份")
//                                the card of the selected waiting plan
//                                (plans/PlanCard), then a row for each other
//                                waiting plan (a click selects it)
//   .grp "History"  "N plans"    a row for every plan that is no longer
//                                waiting, newest first (plans/HistoryRow;
//                                Undo this plan on an applied one)
//
// then the "ask the agent" box (m5b-ui-composer, plans/Composer). With no
// plan selected the card is the newest waiting plan (plans/selection.ts). A/B
// is in the card, not in the tab row (11.1). The list follows plan.changed,
// never an optimistic state. Raw steps, refs and entity JSON are under the
// card's Technical details.
//
// PlanPanelView is the pure view (static-markup tests); PlanPanel reads the
// stores and runs the actions. The selected plan, its ticked steps, its
// plan.preview (and session.fetch at its base revision, for the stale
// reasons), the hovered and the pinned step live in the review store
// (model/review-store.ts), so the ghosts exist with the zone closed; a click
// on a step's text or its target locates its ghosts, and a click on a ghost
// brings its row into view here. Alt+Down / Alt+Up step through the card
// (plans.stepNext / plans.stepPrev) and put the focus on the step, whose
// tick Space then toggles (plans/step-focus.ts), Escape stops a preview
// (plans.stopListening), Ctrl+Return runs the primary (plans.primary): a
// fresh press only, never a key repeat (plans/selection.ts, ApplyArm). A
// plan that was selected and is decided leaves the card empty until the user
// picks another.

import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { translator, useLocale, type T } from '../i18n/t';
import { shownAgent, type Agent, type AgentStore } from '../model/agents';
import type { PlanEntry, PlanPreviewHeard, PlanStore } from '../model/plan-store';
import type { RequestStore } from '../model/request-store';
import type { ReviewStore } from '../model/review-store';
import type { AgentRequest, AgentRequestSelection, SessionClient } from '../model/session-client';
import { Hold } from '../shell/Hold';
import { CapabilitiesContext, useCapabilities } from '../shell/Capable';
import type { CommandContext, CommandRegistry } from '../keys/commands';
import { actionAllowed, actionSet, landed, planAction, primaryAction, runAction, ticksLocked, type ActionEntry, type Audition } from './actions';
import type { AppliedHost } from './applied';
import { AgentRow } from './AgentRow';
import { cardOf, redoChanges, staleReasons as reasonsOf, type RedoChange } from './card';
import { ConnectBlock } from './ConnectBlock';
import { aboutOf, ComposerView, DEFAULT_TEXT_CHARS, RequestRows, useComposer, type About } from './Composer';
import type { StepNames } from './describe';
import { selection, type PlanPreview } from './diff';
import { groupsOf } from './history';
import { HistoryRow } from './HistoryRow';
import { usePlanSnapshot, useModelSnapshot, useStepNames } from './hooks';
import { PlanCard } from './PlanCard';
import { refusalOf, type Refusal } from './RefusalLine';
import { ApplyArm, cardPlan, SettleGate } from './selection';
import { focusStep } from './step-focus';

export type PanelRefusal = Refusal;

export interface PlanPanelViewProps {
  readonly plans: readonly PlanEntry[];
  readonly heard: string | null;
  // The steps a preview plays (audition.changed heard "preview").
  readonly heardPreview?: PlanPreviewHeard | null;
  readonly firstSeen: ReadonlyMap<string, number>;
  readonly nowMs: number;
  readonly names: StepNames;
  // The plan the user selected; null (or a plan the store no longer holds):
  // the default selection.
  readonly selected: string | null;
  // null: every step ticked (the default).
  readonly ticked: ReadonlySet<number> | null;
  readonly note: string;
  readonly busy: boolean;
  readonly error: PanelRefusal | null;
  readonly preview: PlanPreview | null;
  readonly previewError: PanelRefusal | null;
  readonly staleReasons: readonly string[];
  // The reason field is open (the first press of Reject).
  readonly rejecting: boolean;
  // The step under the pointer.
  readonly hotStep: number | null;
  // The agent the row shows (model/agents.ts, shownAgent); none: "No AI assistant connected".
  readonly agent?: Agent | null;
  // The step pinned by its target button or a click on a ghost (m5b-ui-ghosts).
  readonly pinnedStep?: number | null;
  // The "ask the agent" box (m5b-ui-composer): the requests shown above it,
  // its text and its refusal.
  readonly requests?: { readonly open: readonly AgentRequest[]; readonly closed: AgentRequest | null };
  readonly composerText?: string;
  readonly composerRefusal?: PanelRefusal | null;
  readonly onComposerText?: (text: string) => void;
  // The composer's context tag (m5c-ui-plans): the name, null for none.
  readonly composerAbout?: About | null;
  readonly onRemoveAbout?: () => void;
  readonly onSend?: () => void;
  readonly onCancelRequest?: (request: string) => void;
  readonly onDismissRequest?: () => void;
  readonly onSelect: (hash: string) => void;
  readonly onTicked: (ticked: ReadonlySet<number>) => void;
  readonly onNote: (note: string) => void;
  readonly onRun: (entry: ActionEntry) => void;
  readonly onRejecting: (open: boolean) => void;
  readonly onHotStep: (index: number | null) => void;
  readonly onLocate?: (index: number) => void;
  // Undo this plan on a history row (plan.rollback).
  readonly onUndo?: (hash: string) => void;
  // The engine's port, for the connect block's address.
  readonly port?: number | null;
  // Copy connection settings (the main process); none outside the shell.
  readonly copyConnection?: (() => Promise<boolean>) | null;
  // Disclosures that start open (tests).
  readonly openTechnical?: boolean;
  readonly openError?: boolean;
  // The card's plan has just changed: Apply is off for APPLY_SETTLE_MS
  // (plans/selection.ts, SettleGate).
  readonly settling?: boolean;
}

export { cardPlan };

// "Ask <agent> to redo it" (UI redesign 11.1): the request's text and its
// structured selection. agent.request carries the user's words to the agent,
// so nothing that the agent or an earlier plan chose goes into the text as
// if the user had said it: never the plan's title or intent, never a track's
// or a clip's name, and never an entity id (a plan picks ids too, and an id
// can be shaped like words). The plan is named by its hash, which the engine
// computes. Each changed track or clip is named by its place in the
// request's selection, "selected track 1", with the fields that differ as
// numbers or booleans in the engine's units, or the engine's word for the
// change; a rename is "name changed". The ids are in `selection` alone
// (redoSelection, the same order), where the agent resolves them, and it
// reads names with inspect_session. What the selection cannot hold (another
// kind of entity, an id the protocol's selection refuses, more than its 256
// ids) is counted: "other entities changed: N". Only a listed change, a
// listed field and a finite number or a boolean are written, whatever the
// caller hands over. The text stays within `limit` code points
// (limits.agentRequestTextChars): the changes that do not fit are counted.
const REDO_HASH = /^sha256:[0-9a-f]{64}$/;
// An id the selection takes (protocol-engine-v0.md, agent.request), and its bound.
const REDO_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REDO_SELECTION_IDS = 256;
const REDO_CHANGES: ReadonlySet<string> = new Set(['modified', 'removed', 'added']);
const REDO_FIELDS: ReadonlySet<string> = new Set(['gainMilliDb', 'pan', 'mute', 'solo', 'name']);

function redoValue(value: unknown): string | null {
  if (typeof value === 'boolean') return String(value);
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

function redoDetail(change: RedoChange): string {
  const fields: string[] = [];
  for (const entry of Array.isArray(change.fields) ? change.fields : []) {
    if (typeof entry?.field !== 'string' || !REDO_FIELDS.has(entry.field)) continue;
    if (entry.field === 'name') {
      fields.push('name changed');
      continue;
    }
    const before = redoValue(entry.before);
    const after = redoValue(entry.after);
    if (before !== null && after !== null) fields.push(`${entry.field} ${before} -> ${after}`);
  }
  if (fields.length > 0) return fields.join(', ');
  return REDO_CHANGES.has(change.change) ? change.change : 'changed';
}

// The selection's ids, the line of each change that has a place in it, and
// how many have none.
function redoPlaces(changes: readonly RedoChange[]): { tracks: string[]; clips: string[]; lines: string[]; others: number } {
  const ids = { track: [] as string[], clip: [] as string[] };
  const lines: string[] = [];
  let others = 0;
  for (const change of changes) {
    const ref = typeof change?.ref === 'string' ? change.ref : '';
    const at = ref.indexOf(':');
    const type = ref.slice(0, at);
    const id = ref.slice(at + 1);
    if ((type !== 'track' && type !== 'clip') || !REDO_ID.test(id)) {
      others += 1;
      continue;
    }
    const list = ids[type];
    let place = list.indexOf(id);
    if (place < 0) {
      if (list.length >= REDO_SELECTION_IDS) {
        others += 1;
        continue;
      }
      place = list.push(id) - 1;
    }
    lines.push(`selected ${type} ${place + 1}: ${redoDetail(change)}`);
  }
  return { tracks: ids.track, clips: ids.clip, lines, others };
}

export function redoSelection(changes: readonly RedoChange[]): AgentRequestSelection {
  const { tracks, clips } = redoPlaces(changes);
  return { tracks, clips };
}

export function redoRequestText(plan: string, changes: readonly RedoChange[], t: T, limit = DEFAULT_TEXT_CHARS): string {
  const hash = REDO_HASH.test(plan) ? plan : '';
  const { lines, others } = redoPlaces(changes);
  const build = (kept: number) => {
    const parts = lines.slice(0, kept);
    const uncounted = others + (lines.length - kept);
    if (uncounted > 0) parts.push(`other entities changed: ${uncounted}`);
    return t('plans.redoRequest', { plan: hash, changes: parts.length > 0 ? parts.join('; ') : t('actionReason.needsUpdate') });
  };
  let kept = lines.length;
  while (kept > 0 && [...build(kept)].length > limit) kept -= 1;
  return build(kept);
}

export function PlanPanelView(props: PlanPanelViewProps) {
  const { plans, heard, firstSeen, nowMs, names, ticked } = props;
  const locale = useLocale();
  const t = translator(locale);
  const can = useCapabilities();
  const audition: Audition = { heard, preview: props.heardPreview ?? null };
  const groups = groupsOf(plans, props.selected, audition, nowMs, firstSeen, locale, names, can);
  const plan = groups.card;
  const chosen = selection(ticked, plan?.steps.length ?? 0);
  const agent = props.agent ?? null;
  const connected = agent !== null && agent.connected;
  const set = plan ? actionSet(plan, audition, chosen, connected && can.has('agent.request'), props.settling === true) : null;
  const heardSteps = plan && audition.heard === 'preview' && audition.preview?.plan === plan.hash ? audition.preview.steps.length : null;
  const undoable = (hash: string) => {
    const row = plans.find((p) => p.hash === hash);
    return row !== undefined && actionAllowed('undo', row, can) ? () => props.onUndo?.(hash) : null;
  };
  return (
    <>
      {!can.feature('agents') ? (
        <Hold className="agent-row-empty" />
      ) : connected ? (
        <AgentRow agent={agent} />
      ) : null}
      <div className="p-scroll" data-testid="plan-review" aria-label={t('plans.label')}>
        {can.feature('agents') && !connected ? <ConnectBlock port={props.port ?? null} copy={props.copyConnection ?? null} /> : null}
        {plans.length === 0 && (connected || !can.feature('agents')) ? <p className="plan-none">{t('plans.none')}</p> : null}
        {groups.waitingCount > 0 ? (
          <div className="grp" data-testid="plan-group-waiting">
            <span>{t('plans.waiting', { count: groups.waitingCount })}</span>
            {groups.waitingCount > 1 && groups.cardPosition !== null ? <span data-testid="plan-group-position">{t('plans.waitingPosition', { position: groups.cardPosition })}</span> : null}
          </div>
        ) : null}
        {plan && set ? (
          <PlanCard
            key={plan.hash}
            plan={plan}
            card={cardOf(plan, plans, audition, nowMs, firstSeen.get(plan.hash), locale, names, can)}
            names={names}
            set={set}
            allowed={(entry) => actionAllowed(entry.id, plan, can)}
            selectable={plan.state === 'validated' && plan.stale.length === 0 && can.has('plan.approve')}
            ticked={ticked}
            locked={ticksLocked(plan, audition)}
            heardSteps={heardSteps}
            busy={props.busy}
            note={props.note}
            rejecting={props.rejecting}
            hotStep={props.hotStep}
            pinnedStep={props.pinnedStep ?? null}
            onLocate={props.onLocate}
            error={props.error}
            preview={landed(plan) ? null : props.preview}
            previewError={landed(plan) ? null : props.previewError}
            staleReasons={props.staleReasons}
            agentName={connected ? agent.name : ''}
            openTechnical={props.openTechnical}
            openError={props.openError}
            onTicked={props.onTicked}
            onNote={props.onNote}
            onRun={props.onRun}
            onRejecting={props.onRejecting}
            onHotStep={props.onHotStep}
          />
        ) : null}
        {groups.waiting.map((row) => (
          <HistoryRow key={row.hash} row={row} onSelect={() => props.onSelect(row.hash)} />
        ))}
        {groups.history.length > 0 ? (
          <>
            <div className="grp" data-part="plan-history-head" data-testid="plan-group-history">
              <span>{t('plans.history')}</span>
              <span data-testid="plan-group-count">{t('plans.historyCount', { count: groups.history.length })}</span>
            </div>
            {groups.history.map((row) => (
              <HistoryRow key={row.hash} row={row} busy={props.busy} onSelect={() => props.onSelect(row.hash)} onUndo={row.undo ? undoable(row.hash) : null} />
            ))}
          </>
        ) : null}
      </div>
      {can.feature('agentRequests') && can.has('agent.request') ? (
        <>
          <RequestRows
            open={props.requests?.open ?? NONE}
            closed={props.requests?.closed ?? null}
            refusal={props.composerRefusal ?? null}
            onCancel={props.onCancelRequest ?? IGNORE}
            onDismiss={props.onDismissRequest ?? IGNORE}
          />
          <ComposerView
            agent={props.agent ?? null}
            text={props.composerText ?? ''}
            refusal={props.composerRefusal ?? null}
            onText={props.onComposerText ?? IGNORE}
            onSend={props.onSend ?? IGNORE}
            about={props.composerAbout ?? null}
            onRemoveAbout={props.onRemoveAbout ?? IGNORE}
          />
        </>
      ) : (
        <Hold className="composer-empty" />
      )}
    </>
  );
}

const NONE: readonly AgentRequest[] = Object.freeze([]);
const IGNORE = () => undefined;

type Entity = Readonly<Record<string, unknown>>;

// The clock at this render; the relative times are re-rendered every 30 s.
function useNow(): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  return Date.now();
}

export interface PlanPanelProps {
  readonly client: SessionClient;
  readonly plans: PlanStore;
  // The plan review's state (model/review-store.ts): a reconnect clears its
  // selection there (UI redesign spec 4.5 C8).
  readonly review: ReviewStore;
  // The reconnects so far (model/connection-phase.ts); each one clears the
  // refusal and the reason field.
  readonly reconnects?: number;
  // The key commands: Ctrl+Return in the right zone runs the card's primary
  // (plans.primary, m5b-ui-audition); none when absent.
  readonly commands?: CommandRegistry;
  // An applied plan's done message with Undo (plans/applied.ts).
  readonly applied?: AppliedHost | null;
  // The agents the engine lists (m5b-ui-plan-metadata).
  readonly agents?: AgentStore;
  // The requests to the agent (m5b-ui-composer).
  readonly requests?: RequestStore;
  // The selected tracks and clips, sent with a request.
  readonly selection?: AgentRequestSelection;
  // Copy connection settings (the main process, through index.tsx's bridge).
  readonly copyConnection?: () => Promise<boolean>;
}

const NO_AGENTS = { subscribe: () => () => undefined, getSnapshot: () => null };
const NO_REQUESTS = { subscribe: () => () => undefined, getSnapshot: () => null };

export function PlanPanel({ client, plans, review, reconnects = 0, agents, commands, requests, selection: requestSelection, copyConnection = undefined, applied = null }: PlanPanelProps) {
  const snapshot = usePlanSnapshot(plans);
  const source = agents ?? NO_AGENTS;
  const subscribe = useMemo(() => (listener: () => void) => source.subscribe(listener), [source]);
  const listed = useSyncExternalStore(subscribe, () => source.getSnapshot());
  const agent = listed ? shownAgent(listed.agents) : null;
  const requestSource = requests ?? NO_REQUESTS;
  const subscribeRequests = useMemo(() => (listener: () => void) => requestSource.subscribe(listener), [requestSource]);
  const shownRequests = useSyncExternalStore(subscribeRequests, () => requestSource.getSnapshot());
  const composer = useComposer(client, requests, agent, requestSelection);
  const model = useModelSnapshot(client);
  const names = useStepNames(client);
  const locale = useLocale();
  const now = useNow();
  const can = useCapabilities();
  const limits = useContext(CapabilitiesContext)?.limits;
  const reviewState = useSyncExternalStore((listener) => review.subscribe(listener), () => review.getSnapshot(), () => review.getSnapshot());
  const { selected, ticked, hotStep, pinnedStep } = reviewState;
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PanelRefusal | null>(null);
  const plan = cardPlan(snapshot.plans, selected);
  // Another plan on the card (a selection, or the default moving on): its
  // own ticks, reason and refusal.
  const shown = plan?.hash ?? null;
  const lastShown = useRef(shown);
  useEffect(() => {
    if (lastShown.current === shown) return;
    lastShown.current = shown;
    setRejecting(false);
    setError(null);
  }, [shown]);
  // A plan that has just taken the card (it arrived, or the card's plan
  // changed in any way) cannot be applied for APPLY_SETTLE_MS, by the button or
  // by the key: a press aimed at what was there before lands on nothing.
  const [, settled] = useState(0);
  const gate = useRef<SettleGate | null>(null);
  gate.current ??= new SettleGate({ set: (run, ms) => window.setTimeout(run, ms), clear: (handle) => window.clearTimeout(handle as number) }, () => settled((n) => n + 1));
  const settling = gate.current.settling(shown);
  useEffect(() => gate.current?.show(shown), [shown]);
  useEffect(() => () => gate.current?.dispose(), []);
  // A reconnect clears the refusal and the reason field (the store clears the selection).
  const seenReconnects = useRef(reconnects);
  useEffect(() => {
    if (reconnects === seenReconnects.current) return;
    seenReconnects.current = reconnects;
    setRejecting(false);
    setError(null);
  }, [reconnects]);
  const preview = reviewState.preview !== null && reviewState.preview.plan === plan?.hash ? reviewState.preview : null;
  const audition: Audition = { heard: snapshot.heard, preview: snapshot.preview };
  // The engine's port for the connect block (read again with each render the model causes).
  void model;
  const port = typeof client.port === 'function' ? client.port() : null;
  // A click on a ghost brings its row into view.
  useEffect(
    () =>
      review.onReveal(({ step, plans: toPlans }) => {
        if (!toPlans) return;
        requestAnimationFrame(() => document.querySelector(`[data-testid="step-${step - 1}"]`)?.scrollIntoView({ block: 'nearest' }));
      }),
    [review],
  );

  // What changed under a stale plan: the card's lines in user wording, and
  // the same by ref and value for the redo request.
  const { reasons, redoLines } = useMemo((): { reasons: readonly string[]; redoLines: readonly RedoChange[] } => {
    if (!plan || plan.stale.length === 0) return { reasons: [], redoLines: [] };
    const head = new Map<string, Entity | null>();
    for (const entity of preview?.preview?.entities ?? []) head.set(entity.ref, entity.before);
    for (const { ref } of plan.stale) {
      if (!head.has(ref)) head.set(ref, (client.model.select(ref) as Entity | undefined) ?? null);
    }
    const base = preview?.base ?? null;
    return { reasons: preview?.preview ? reasonsOf(plan, head, base, locale, names) : [], redoLines: redoChanges(plan, head, base) };
  }, [plan, preview, client, locale, names]);

  const select = (hash: string) => {
    review.select(hash);
    setRejecting(false);
    setError(null);
  };
  // An answered request selects the plan it led to. agent.request_changed
  // follows the plan's plan.changed, so the store holds it; a plan it does not
  // hold yet is still the selection, and the card shows it once it arrives.
  const latestSelect = useRef(select);
  latestSelect.current = select;
  useEffect(() => requests?.onSelectPlan((hash) => latestSelect.current(hash)), [requests]);

  // Ask the agent to redo a plan that needs an update (UI redesign 11.1): the
  // request names the plan and what changed, with the tracks and clips it
  // touches as the selection.
  const redo = (current: PlanEntry) => {
    if (!agent || !agent.connected) return Promise.resolve(true);
    const t = translator(locale);
    // The card's plan with what was read of it; another plan by its stale refs alone.
    const changes = current.hash === plan?.hash ? redoLines : current.stale.map((s): RedoChange => ({ ref: s.ref, change: s.change, fields: [] }));
    const text = redoRequestText(current.hash, changes, t, typeof limits?.agentRequestTextChars === 'number' ? limits.agentRequestTextChars : undefined);
    return client.agentRequest(agent.id, text, redoSelection(changes)).then(
      () => {
        setError(null);
        return true;
      },
      (failure: unknown) => {
        setError(refusalOf(failure));
        return false;
      },
    );
  };

  const runOn = (entry: ActionEntry, current: PlanEntry) => {
    if (busy) return;
    if (entry.id === 'redo') {
      setBusy(true);
      void redo(current).then(() => setBusy(false));
      return;
    }
    const action = planAction(entry, current, note);
    if (!action) return;
    // The card stays on the plan it acted on.
    if (current.hash === plan?.hash) review.select(current.hash);
    setBusy(true);
    void runAction(client, action).then((outcome) => {
      setBusy(false);
      applied?.report(action, outcome);
      // A partial apply goes on with its sub-plan: follow it.
      if (outcome.plan !== undefined) {
        // Followed, not chosen: the refusal of the chain stays shown.
        lastShown.current = outcome.plan;
        review.select(outcome.plan);
      }
      setError(outcome.ok ? null : { code: outcome.code, message: outcome.engineMessage, changedEntities: outcome.changedEntities });
      if (outcome.ok && entry.id === 'reject') {
        setNote('');
        setRejecting(false);
      }
    });
  };
  const run = (entry: ActionEntry) => {
    if (plan) runOn(entry, plan);
  };
  const undo = (hash: string) => {
    const target = snapshot.plans.find((p) => p.hash === hash);
    if (target) runOn({ id: 'undo' }, target);
  };

  const connected = agent !== null && agent.connected && can.has('agent.request');
  const currentSet = () => (plan ? actionSet(plan, audition, selection(ticked, plan.steps.length), connected, settling) : null);

  // Ctrl+Return (Cmd+Return) with the right zone focused: the card's primary,
  // Apply N / M or Apply, when it can run now; otherwise the key keeps its
  // default (UI redesign 3.6, 4.5 C4). A key runs it on a fresh press only:
  // a repeat of the held key, or a press with no release since the last one
  // (the card's plan may have changed under it), is swallowed and runs nothing.
  const arm = useRef<ApplyArm | null>(null);
  arm.current ??= new ApplyArm();
  arm.current.show(shown);
  useEffect(() => {
    const release = () => arm.current?.release();
    window.addEventListener('keyup', release, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keyup', release, true);
      window.removeEventListener('blur', release);
    };
  }, []);
  const primary = useRef<(context?: CommandContext) => boolean>(() => false);
  primary.current = (context) => {
    const fresh = context === undefined || arm.current!.press(shown, context.repeat);
    const set = currentSet();
    if (!plan || busy || !set) return false;
    const entry = primaryAction(set, (e) => actionAllowed(e.id, plan, can));
    if (!entry) return false;
    if (fresh) run(entry);
    return true;
  };
  // Escape in the right zone while the card's plan is heard: back to the
  // original (UI redesign 11.1); otherwise the key keeps its command.
  const stop = useRef<() => boolean>(() => false);
  stop.current = () => {
    const set = currentSet();
    if (!plan || busy || !set?.listen || set.listen.heard !== 'b') return false;
    run(set.listen.a);
    return true;
  };
  useEffect(() => {
    if (!commands) return undefined;
    // The step moved to takes the focus, so Space ticks it (UI redesign 11.1, "Keys").
    const move = (delta: 1 | -1) => {
      if (!review.step(delta)) return false;
      const at = review.getSnapshot().pinnedStep;
      if (at !== null) focusStep(document, at);
      return true;
    };
    const off = [
      commands.register('right', 'plans.primary', (context) => primary.current(context)),
      commands.register('right', 'plans.stepNext', () => move(1)),
      commands.register('right', 'plans.stepPrev', () => move(-1)),
      commands.register('right', 'plans.stopListening', () => stop.current()),
    ];
    return () => off.forEach((dispose) => dispose());
  }, [commands, review]);

  return (
    <PlanPanelView
      plans={snapshot.plans}
      heard={snapshot.heard}
      heardPreview={snapshot.preview}
      firstSeen={snapshot.firstSeen}
      nowMs={now}
      names={names}
      selected={selected}
      ticked={ticked}
      note={note}
      busy={busy}
      error={error}
      preview={preview?.preview ?? null}
      previewError={preview?.error !== undefined ? refusalOf(preview.error) : null}
      staleReasons={reasons}
      rejecting={rejecting}
      hotStep={hotStep}
      agent={agent}
      pinnedStep={pinnedStep}
      requests={shownRequests ?? undefined}
      composerText={composer.text}
      composerRefusal={composer.refusal}
      onComposerText={composer.setText}
      composerAbout={composer.withSelection ? aboutOf(requestSelection, names) : null}
      onRemoveAbout={composer.removeSelection}
      onSend={composer.send}
      onCancelRequest={composer.cancel}
      onDismissRequest={composer.dismiss}
      onLocate={(index) => review.locate(index)}
      onSelect={select}
      onTicked={(next) => review.setTicked(next)}
      onNote={setNote}
      onRun={run}
      onUndo={undo}
      port={port}
      copyConnection={copyConnection ?? null}
      onRejecting={setRejecting}
      onHotStep={(index) => review.setHot(index)}
      settling={settling}
    />
  );
}

// The left zone: the Inspector (UI redesign spec 3.4, 2.1), ported from the
// mockup's markup (m5-ui-port-inspector, 10.10 P1-14): the block of the
// app.innerHTML template inside aside.leftzone, with the same elements and
// classes in the same order, styled by ui/left-zone.css (and .msr by
// ui/project-zone.css), on the selected track of the read model. Top to bottom:
//
//   .z-head      the title and the key hint of the zone (.k)
//   .i-track     the track block, its left stripe in the track's colour:
//     .i-name    the colour swatch, the name, mono or stereo (<small>)
//     .i-btns    M and S (.msr.m, .msr.s; .on from the track), record enable
//                (.msr.r, lit while armed) and monitor (.msr with the mon
//                icon, lit while not off; m5b-ui-recording), read (.msr.rd)
//                and write (.msr; m6a-ui-automation), then e (.msr.e at the row's end; m5b-ui-editor-
//                channel): the Channel zone on the selected track, lit while
//                it shows it
//     .i-row     Volume: the label, the slider (.hs: its fill <i> and thumb <u>
//                at the taper's position), the value (b.num, dB)
//     .i-row     Pan: the label, the slider (its thumb only), the value (C, L35)
//   sections     inspector-a's sec() (UX review arrange, report.md section 6;
//                m5c-ui-channel-inspector, UI redesign 11.1 (e)-(g); Section.tsx)
//                for Routing, Inserts, Sends, Agent changes, Automation and
//                Notepad: each head one button with its summary at the right,
//                shut to that one line; Inserts and Sends open by themselves
//                when they hold something, Agent changes while the track has
//                a pending change, the others shut; what a user opened or
//                closed is kept in siann.layout.v1 and wins
//                (inspector-sections.ts). Ctrl-click (Cmd-click) on a head
//                opens that section alone.
//
// With no track selected (or the selected one gone) the zone is its head and
// inspector-a's empty state (.i-empty): the title and the sentence, the
// project's facts (its name, tracks and buses, its length, the first tempo,
// the rate), Add Track with its key, and the first keys from the preset.
// There is no foot (6A): the Track tab and the Editor box are gone.
//
// The track is the app's selected track (trackId: a header clicked, or the
// selected clip's track), read with the strip's own select() (useTrack), so a
// gesture overlay, a rename or a change made elsewhere shows here and in the
// strip alike. Volume, pan, M and S issue the strip's commands: the sliders
// are value controls (value-gesture.ts: a drag is one gesture and one
// revision, Shift is fine, Ctrl-click sets the default, an arrow key steps;
// the fill and the thumb follow in the pointer handler), a double-click on a
// value types one, and M and S commit through command.execute.
//
// A missing part is left out and takes no space (UI redesign 11.2): an
// unlisted button, slider or section is not drawn, and keeps no box.
//
// Routing and Sends (m5b-ui-sends-buses; UI redesign 3.0, 3.4; 10.11, 25):
// sec('Routing', ...) holds the In row (m5b-ui-recording's input selector)
// and the Out row (mixer/OutputSelector.tsx: the master or a bus), each a
// label and a .pick, and its summary is "Input → Output"; it is rendered when
// either row can be (In: features.recording and track.set_input; Out:
// features.buses and track.set_output), a row that cannot be is left out, and
// with neither so is the section. sec('Sends', body, count)
// (mixer/SendSlot.tsx) lists the track's sends, the "+" beside its head;
// without features.sends or send.add it is left out.
//
// Inserts (m5b-ui-inserts-master) is the mockup's sec('Inserts', ...)
// (mixer/InsertSlot.tsx): the head with the count and the "+", every slot of
// the track in signal order with its bypass dot and the mockup's <em>e</em>.
// On an engine without plugins the section is left out.
//
// Notepad (m5b-ui-notepad; UI redesign 3.4, 10.11 item 24) is the mockup's
// sec('Notepad','') (NotepadSection.tsx): shut by default, its head opens it (the
// Shell keeps whether it is open in siann.layout.v1), and open it holds the
// track's notes in a text area whose drafts are notepad.ts's store. On an
// engine without the command track.set_notes it is left out.
//
// Agent changes (m5b-ui-ghosts; UI redesign 4.2, 4.4) is the mockup's
// sec('Agent changes'), rendered only while the track has a pending change
// (11.1 (f)), its summary "N pending": a .hist row for each applied plan that
// touched the track ("r31 · <its step on the track> by <b>plan</b> · N
// steps", the plan named by plans/plan-name.ts until E-7), then a row for
// each ticked step of the plan under review on the track; a step is on the
// track when it names it or one of its clips
// (plans/track-steps.ts), and the rows come from the plan, so they stay while
// the ghosts are toggled off. The Volume and Pan values show the pending value
// after them (.ghost-to; the current one then without its unit, and shell.css
// lets the value column grow), the name both names of a rename
// (plans/RenameGhost.tsx): elements the mockup has no markup for. The sliders
// carry them too, as the strip's fader and knob do: the Volume slider a ghost
// thumb (.ghost-thumb, the look of the strip's .cap.ghost) at each ticked
// step's new position, joined to the one before it, the real thumb for the
// first, by a violet line (.ghost-line, the strip's .gline); the Pan slider a
// violet tick (.ghost-tick, the knob's ghost needle and its dot). They are
// aria-hidden (the value text says both values) and leave with the ghosts. A
// pending mute or solo rings M or S (.msr.ghost), as the header and the strip do.

import { useEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

import { formatDb, formatPan } from '../format';
import { useT } from '../i18n/t';
import { chordsOf, currentPlatform, formatChord } from '../keys/chord-label';
import { percent, toggleTrack, useTrack } from '../mixer/Strip';
import { isAboveCap, MINUS_INFINITY_MILLI_DB } from '../mixer/taper';
import { ValueReadout } from '../mixer/ValueControl';
import type { ValueKind } from '../mixer/value-control';
import { formatValue, showTooltip, toPosition, useValueGesture } from '../mixer/value-gesture';
import type { TrackEntity } from '../model/document';
import type { GestureController } from '../model/gesture-controller';
import type { PlanStore } from '../model/plan-store';
import type { SessionClient } from '../model/session-client';
import { describeStep } from '../plans/describe';
import { ghostAttrs, useGhostView, type GhostView } from '../plans/ghost-context';
import { sendGhosts, slotGhosts, trackGhosts, type Ghost } from '../plans/ghosts';
import { useEditGuard } from '../plans/heard-context';
import { useStepNames } from '../plans/hooks';
import { ISOLATE } from '../plans/isolate';
import { planNameParts } from '../plans/plan-name';
import { RenameGhost } from '../plans/RenameGhost';
import { stepsOnTrack } from '../plans/track-steps';
import { Icon } from './icons';
import { trackColourVar } from '../timeline/track-colour';
import { useCapabilities } from './Capable';
import { InspectorInserts } from '../mixer/InsertSlot';
import { pluginsListed } from '../mixer/inserts';
import { recordGates } from '../model/record';
import { useRecordHost } from './record-context';
import { InputRow, MonitorButton, MonitorLatencyRow, RecordEnable, useInputName } from './Recording';
import { Notepad } from './NotepadSection';
import { createNotepadStore, type NotepadStore } from './notepad';
import { automationGates } from '../model/automation';
import { ReadWrite } from './Automation';
import { useAutomationHost } from './automation-context';
import { AutomationSection } from './AutomationSection';
import { refusalOf } from '../plans/RefusalLine';
import { OutputRow, useOutputName } from '../mixer/OutputSelector';
import { routingListed, sendsListed } from '../mixer/routing';
import { InspectorSends } from '../mixer/SendSlot';
import type { RecordHost } from './record-context';
import type { InspectorSection, InspectorSections } from './layout';
import { projectSummary, sectionOpen, summaryOf } from './inspector-sections';
import { Section } from './Section';
import type { CommandId } from '../keys/commands';

export interface InspectorProps {
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly trackId: string | null;
  // The plans, for the Agent changes section (m5b-ui-ghosts).
  readonly plans?: PlanStore;
  // The Notepad's drafts (m5b-ui-notepad), kept by App while the window
  // lives; without one the Inspector keeps its own.
  readonly notepad?: NotepadStore;
  // What a user opened or closed (siann.layout.v1), and a head's toggle:
  // only, a Ctrl-click (Cmd-click on macOS), opens that section alone; open,
  // the state to store (the other than the one shown).
  readonly sections?: InspectorSections;
  readonly onSection?: (section: InspectorSection, only: boolean, open: boolean) => void;
  // Add Track of the empty state (track.add, the T key's command).
  readonly onAddTrack?: () => void;
  // e (m5b-ui-editor-channel): the Channel zone is shown (on the selected track), and e's press.
  readonly channelVisible?: boolean;
  readonly onEditChannel?: (trackId: string) => void;
}

// The zone's key hint: the preset's last chord that shows it (Alt+I, as the
// mockup writes it), written for the platform (m5b-ui-keymap: keys/chord-label.ts).
const KEY_CHORD = chordsOf('zone.left.toggle').at(-1);
const KEY_HINT = KEY_CHORD === undefined ? '' : formatChord(KEY_CHORD, currentPlatform());

// A chord of the preset, written for the platform.
const keyOf = (id: CommandId): string => {
  const chord = chordsOf(id)[0];
  return chord === undefined ? '' : formatChord(chord, currentPlatform());
};

const NO_SECTIONS: InspectorSections = Object.freeze({});

const NO_PLANS = { subscribe: () => () => undefined, getSnapshot: () => null };

interface SectionToggle {
  readonly open: boolean;
  readonly onToggle: (only: boolean) => void;
}

// The names the Routing summary reads, each only where its row is drawn.
function InputName({ host, track, children }: { host: RecordHost; track: TrackEntity; children: (name: string) => ReactNode }) {
  return <>{children(useInputName(host, track))}</>;
}

function OutputName({ client, track, children }: { client: SessionClient; track: TrackEntity; children: (name: string) => ReactNode }) {
  return <>{children(useOutputName(client, { kind: 'track', id: track.id }))}</>;
}

// sec('Routing', ...): its head with "Input → Output", and the In and Out
// rows, each only where it can be; then, with features.monitoring, the
// monitoring latency (m5c-ui-record-path).
function RoutingSection({ client, track, record, input, output, monitor, open, onToggle }: { client: SessionClient; track: TrackEntity; record: RecordHost | null; input: boolean; output: boolean; monitor: boolean } & SectionToggle) {
  const t = useT();
  const draw = (inName: string | null, outName: string | null) => (
    <Section part="inspector-routing" testId="inspector-routing-toggle" title={t('inspector.routing')} summary={summaryOf({ section: 'routing', input: inName, output: outName }, t)} open={open} onToggle={onToggle}>
      {input && record ? <InputRow host={record} track={track} /> : null}
      {output ? <OutputRow client={client} trackId={track.id} name={track.name} /> : null}
      {monitor && record ? <MonitorLatencyRow host={record} track={track} /> : null}
    </Section>
  );
  const withOut = (inName: string | null) => (output ? <OutputName client={client} track={track}>{(outName) => draw(inName, outName)}</OutputName> : draw(inName, null));
  return input && record ? <InputName host={record} track={track}>{(inName) => withOut(inName)}</InputName> : withOut(null);
}

// sec('Agent changes') for the track: the applied plans that touched it, then what is pending on it.
function AgentChanges({ client, track, plans, stored, onSection }: { client: SessionClient; track: TrackEntity; plans?: PlanStore; stored: InspectorSections; onSection?: InspectorProps['onSection'] }) {
  const t = useT();
  const can = useCapabilities();
  const names = useStepNames(client);
  const view = useGhostView();
  const store = plans ?? NO_PLANS;
  const snapshot = useSyncExternalStore((l) => store.subscribe(l), () => store.getSnapshot(), () => store.getSnapshot());
  const session = useSyncExternalStore((l) => client.model.subscribe(l), () => client.model.getSnapshot(), () => client.model.getSnapshot());
  const clipTrack = (clipId: string) => {
    const clip = session?.entities[`clip:${clipId}` as keyof NonNullable<typeof session>['entities']] as { trackId?: unknown } | undefined;
    return typeof clip?.trackId === 'string' ? clip.trackId : undefined;
  };
  // The steps on the track: its own and its clips' (plans/track-steps.ts).
  const onTrack = (steps: readonly Record<string, unknown>[]) => stepsOnTrack(steps, track.id, clipTrack);
  const applied = (snapshot?.plans ?? [])
    .filter((p) => p.state === 'applied' && p.appliedRevision !== undefined)
    .map((p) => ({ plan: p, first: onTrack(p.steps)[0] }))
    .filter((row): row is { plan: typeof row.plan; first: number } => row.first !== undefined)
    .map(({ plan: p, first }) => ({ plan: p, step: p.steps[first]!, name: planNameParts(p, t, names, can)! }));
  // What approving the plan under review would do on the track: its ticked
  // steps on it, whether the ghosts are shown or toggled off.
  const ticked = view.ticked ?? null;
  const pending = view.plan ? onTrack(view.plan.steps).filter((i) => ticked === null || ticked.has(i)).map((i) => i + 1) : [];
  const reviewed = planNameParts(view.plan, t, names, can);
  // Rendered only while something is pending on the track (11.1 (f)).
  if (pending.length === 0 || !view.plan) return null;
  const open = sectionOpen('agentChanges', stored, { inserts: 0, sends: 0, pending: pending.length });
  return (
    <Section part="inspector-agent-changes" testId="inspector-agentChanges-toggle" title={t('inspector.agentChanges')} summary={summaryOf({ section: 'agentChanges', pending: pending.length }, t)} open={open} onToggle={(only) => onSection?.('agentChanges', only, !open)}>
      {applied.map(({ plan, step, name }) => (
        <div key={plan.hash} className="hist" data-testid={`agent-change-${plan.hash.slice(7, 15)}`} {...ISOLATE}>
          <span className="mono">{plan.appliedRevision}</span>
          {` · ${t('agent.appliedBy', { change: describeStep(step, t, names) })} `}
          <b>{name.lead}</b>
          {` · ${name.steps}`}
        </div>
      ))}
      {pending.map((n) => (
        <div key={`pending-${n}`} className="hist" data-testid={`agent-pending-${n}`} {...ghostAttrs(view, [n])} {...ISOLATE}>
          <span className="mono">{t('agent.step', { n })}</span>
          {` · ${describeStep(view.plan!.steps[n - 1] ?? {}, t, names)} ${t('agent.pendingIn')} `}
          <b>{reviewed?.lead ?? ''}</b>
          {` · ${reviewed?.steps ?? ''}`}
        </div>
      ))}
    </Section>
  );
}

interface SliderProps {
  readonly kind: ValueKind;
  readonly track: TrackEntity;
  readonly gestures: GestureController;
  readonly testId: string;
  readonly label: string;
  // The ticked steps' pending values of this slider (m5b-ui-ghosts), in step order.
  readonly ghosts: ReadonlyArray<Extract<Ghost, { kind: 'gain' | 'pan' }>>;
  readonly view: GhostView;
}

// The mockup's .hs: the volume slider has its fill (<i>) and thumb (<u>), the
// pan slider its thumb only; both at the value's position of the travel. A
// pending value adds its ghost marks before the thumb (aria-hidden; a press
// on one pins its step, as on the strip's ghost cap).
function Slider({ kind, track, gestures, testId, label, ghosts, view }: SliderProps) {
  const slider = useRef<HTMLSpanElement | null>(null);
  const fill = useRef<HTMLElement | null>(null);
  const thumb = useRef<HTMLElement | null>(null);
  const tooltip = useRef<HTMLSpanElement | null>(null);
  const gain = kind === 'gain';
  const value = gain ? track.gainMilliDb : track.pan;
  const position = toPosition(kind, value);
  const handlers = useValueGesture<HTMLSpanElement>({
    kind,
    orientation: 'horizontal',
    entityRef: `track:${track.id}`,
    value,
    gestures,
    // The thumb is centred on its position, so the travel is the whole slider.
    travel: () => slider.current?.clientWidth ?? 1,
    preview: (_next, at) => {
      if (fill.current) fill.current.style.width = percent(at);
      if (thumb.current) thumb.current.style.left = percent(at);
    },
    tooltip: (text) => showTooltip(tooltip.current, text),
  });
  return (
    <span
      ref={slider}
      className={`hs${gain && isAboveCap(value) ? ' warn' : ''}`}
      data-testid={testId}
      data-position={String(position)}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={gain ? MINUS_INFINITY_MILLI_DB : -10_000}
      aria-valuemax={gain ? 6000 : 10_000}
      aria-valuenow={value}
      aria-valuetext={formatValue(kind, value)}
      {...handlers}
    >
      {gain ? <i ref={fill} style={{ width: percent(position) }} /> : null}
      {ghosts.map((g) => {
        const to = toPosition(kind, g.after);
        const pin = (event: PointerEvent) => {
          event.stopPropagation();
          view.pin(g.step);
        };
        if (!gain) return <span key={`t${g.step}`} className="ghost-tick" aria-hidden="true" data-testid={`${testId}-ghost-${g.step}`} {...ghostAttrs(view, [g.step], g.mode)} style={{ left: percent(to) }} onPointerDown={pin} />;
        const from = toPosition(kind, g.mode === 'solid' ? value : (g.before ?? value));
        return [
          <span key={`l${g.step}`} className="ghost-line" aria-hidden="true" data-testid={`${testId}-ghost-line-${g.step}`} {...ghostAttrs(view, [g.step], g.mode)} style={{ left: percent(Math.min(from, to)), width: percent(Math.abs(to - from)) }} />,
          <span key={`c${g.step}`} className="ghost-thumb" aria-hidden="true" data-testid={`${testId}-ghost-${g.step}`} {...ghostAttrs(view, [g.step], g.mode)} style={{ left: percent(to) }} onPointerDown={pin} />,
        ];
      })}
      <u ref={thumb} {...(gain && ghosts.some((g) => g.mode === 'solid') ? { 'data-replaced': 'true' } : {})} style={{ left: percent(position) }} />
      <span ref={tooltip} className="value-tooltip" data-testid={`${testId}-tooltip`} role="status" hidden />
    </span>
  );
}

function Head() {
  const t = useT();
  return (
    <div className="z-head" data-part="inspector-head">
      {t('inspector.label')}
      <span className="k">{KEY_HINT}</span>
    </div>
  );
}

// inspector-a's empty state (#inspEmpty): the title, the sentence, the
// project's facts (none before a session is read), Add Track with its key (only where the engine lists
// track.add and the Shell can run it), and the first keys from the preset
// (Record enable only with features.recording).
function Empty({ client, onAddTrack }: { client: SessionClient; onAddTrack?: () => void }) {
  const t = useT();
  const can = useCapabilities();
  const snapshot = useSyncExternalStore((l) => client.model.subscribe(l), () => client.model.getSnapshot(), () => client.model.getSnapshot());
  const facts = projectSummary(snapshot);
  return (
    <div className="i-empty" data-testid="inspector-empty">
      <h3>{t('inspector.empty.title')}</h3>
      {t('inspector.empty.sentence')}
      {facts ? (
      <dl>
        <dt>{t('inspector.empty.project')}</dt>
        <dd dir={ISOLATE.dir} title={facts.name}>{facts.name}</dd>
        <dt>{t('inspector.empty.tracks')}</dt>
        <dd>{t('inspector.empty.counts', { tracks: facts.tracks, buses: facts.buses })}</dd>
        <dt>{t('inspector.empty.length')}</dt>
        <dd className="mono">{t('inspector.empty.lengthValue', { bars: facts.bars, time: facts.time })}</dd>
        <dt>{t('inspector.empty.tempo')}</dt>
        <dd className="mono">{facts.tempo}</dd>
        <dt>{t('inspector.empty.rate')}</dt>
        <dd className="mono">{t('status.sampleRate', { khz: facts.khz })}</dd>
      </dl>
      ) : null}
      {onAddTrack && can.command('track.add') ? (
        <button type="button" className="btn" data-testid="inspector-add-track" onClick={onAddTrack}>
          <Icon name="plus" small />
          {t('inspector.empty.addTrack')}
          <kbd>{keyOf('track.add')}</kbd>
        </button>
      ) : null}
      <ul>
        <li>
          <span>{t('inspector.empty.muteSolo')}</span>
          <kbd>{`${keyOf('track.muteSelected')} / ${keyOf('track.soloSelected')}`}</kbd>
        </li>
        {can.feature('recording') ? (
          <li>
            <span>{t('inspector.empty.recordEnable')}</span>
            <kbd>{keyOf('track.recordEnable')}</kbd>
          </li>
        ) : null}
        <li>
          <span>{t('inspector.empty.keyCommands')}</span>
          <kbd>{t('inspector.empty.helpMenu')}</kbd>
        </li>
      </ul>
    </div>
  );
}

// The Inspector's own drafts when App passes none (a zone rendered alone).
function useOwnNotepad(client: SessionClient, given: NotepadStore | undefined): NotepadStore {
  const own = useMemo(
    () => (given ? null : createNotepadStore({ model: client.model, execute: (commands, revision) => client.execute(commands, revision), blocked: () => false, refusal: refusalOf })),
    [client, given],
  );
  useEffect(() => () => own?.dispose(), [own]);
  return given ?? own!;
}

export function Inspector({ client, gestures, trackId, plans, notepad, sections = NO_SECTIONS, onSection, onAddTrack, channelVisible = false, onEditChannel }: InspectorProps) {
  const t = useT();
  const can = useCapabilities();
  const notes = useOwnNotepad(client, notepad);
  const track = useTrack(client, trackId);
  const view = useGhostView();
  const guard = useEditGuard();
  const record = useRecordHost();
  const recordable = recordGates(can);
  const automation = useAutomationHost();
  const automatable = automationGates(can);
  if (!track) {
    return (
      <>
        <Head />
        <Empty client={client} onAddTrack={onAddTrack} />
      </>
    );
  }
  const ref = `track:${track.id}`;
  const colour = `var(${trackColourVar(track.id)})`;
  const ghosts = trackGhosts(view.ghosts, track.id);
  const gain = ghosts.gain.at(-1);
  const pan = ghosts.pan.at(-1);
  const rename = ghosts.rename.at(-1);
  const mute = ghosts.mute.at(-1);
  const solo = ghosts.solo.at(-1);
  const gesturable = can.has('gesture.begin') && can.feature('gestures');
  const gainListed = gesturable && can.command('track.set_gain');
  const panListed = gesturable && can.command('track.set_pan');
  const input = record !== null && recordable.input;
  const output = routingListed(can);
  const routingShown = input || output;
  // The counts the automatic rule reads: the track's inserts and sends, the proposed ones too.
  const counts = {
    inserts: (track.inserts?.length ?? 0) + slotGhosts(view.ghosts, track.id).add.length,
    sends: (track.sends?.length ?? 0) + sendGhosts(view.ghosts, track.id).add.length,
    pending: 0,
  };
  const toggle = (section: InspectorSection): SectionToggle => {
    const open = sectionOpen(section, sections, counts);
    return { open, onToggle: (only) => onSection?.(section, only, !open) };
  };
  // The swatch as the mockup styles it inline, in the track's colour.
  const swatch: CSSProperties = { width: 'var(--inspector-swatch)', height: 'var(--inspector-swatch)', borderRadius: 'var(--radius-s)', background: colour };
  // The shared rule draws the stripe in Vox Lead's colour (--track-6); here it is the selected track's.
  const stripe: CSSProperties = { boxShadow: `inset var(--space-3q) 0 0 ${colour}` };
  return (
    <>
      <Head />
      <div className="i-track" data-part="inspector-track" style={stripe}>
        <div className="i-name" data-part="inspector-name">
          <span data-testid="inspector-colour" style={swatch} />
          <span data-testid="inspector-track" dir={ISOLATE.dir} style={{ ...ISOLATE.style }}>
            {rename ? <RenameGhost before={track.name} after={rename.after} step={rename.step} view={view} /> : track.name}
          </span>
          <small>{t(track.channels === 1 ? 'inspector.mono' : 'inspector.stereo')}</small>
        </div>
        <div className="i-btns" data-part="inspector-buttons">
          {can.command('track.set_mute') ? (
            <button type="button" className={`msr m${track.mute ? ' on' : ''}${mute ? ' ghost' : ''}`} {...(mute ? ghostAttrs(view, [mute.step], mute.mode) : {})} disabled={guard !== null} title={guard ?? undefined} data-testid="inspector-mute" data-part="inspector-mute" aria-label={t('strip.muteLabel', { track: track.name })} aria-pressed={track.mute} onClick={() => toggleTrack(client, track, 'track.set_mute')}>
              M
            </button>
          ) : null}
          {can.command('track.set_solo') ? (
            <button type="button" className={`msr s${track.solo ? ' on' : ''}${solo ? ' ghost' : ''}`} {...(solo ? ghostAttrs(view, [solo.step], solo.mode) : {})} disabled={guard !== null} title={guard ?? undefined} data-testid="inspector-solo" data-part="inspector-solo" aria-label={t('strip.soloLabel', { track: track.name })} aria-pressed={track.solo} onClick={() => toggleTrack(client, track, 'track.set_solo')}>
              S
            </button>
          ) : null}
          {record && recordable.record ? <RecordEnable host={record} track={track} testId="inspector-record" part="inspector-record" /> : null}
          {record && recordable.monitor ? <MonitorButton host={record} track={track} /> : null}
          <ReadWrite channel={ref} name={track.name} readId="inspector-read" writeId="inspector-write" parts="inspector" leaveOut />
          {/* e (m5b-ui-editor-channel): the mockup's span.msr.e, at the row's end. */}
          <button
            type="button"
            className={`msr e${channelVisible ? ' on' : ''}`}
            data-testid="inspector-edit"
            data-part="inspector-edit"
            style={{ marginLeft: 'auto' }}
            aria-label={t('strip.editLabel', { track: track.name })}
            title={t('strip.editLabel', { track: track.name })}
            aria-pressed={channelVisible}
            onClick={() => onEditChannel?.(track.id)}
          >
            e
          </button>
        </div>
        <div className="i-row" data-part="inspector-volume">
          <span>{t('inspector.volume')}</span>
          {gainListed ? <Slider kind="gain" track={track} gestures={gestures} testId="inspector-volume" label={t('strip.gainLabel', { track: track.name })} ghosts={ghosts.gain} view={view} /> : null}
          <ValueReadout
            tag="b"
            className="num"
            kind="gain"
            entityRef={ref}
            value={track.gainMilliDb}
            gestures={gestures}
            testId="inspector-volume-value"
            label={t('strip.levelLabel', { track: track.name })}
            typing={gainListed ? { testId: 'inspector-volume-input', label: t('strip.gainInput', { track: track.name }) } : undefined}
            suffix={gain ? <span className="ghost-to" {...ghostAttrs(view, [gain.step])}>{`→ ${formatDb(gain.after)}`}</span> : undefined}
          />
        </div>
        <div className="i-row" data-part="inspector-pan">
          <span>{t('strip.pan')}</span>
          {panListed ? <Slider kind="pan" track={track} gestures={gestures} testId="inspector-pan" label={t('strip.panLabel', { track: track.name })} ghosts={ghosts.pan} view={view} /> : null}
          <ValueReadout
            tag="b"
            className="num"
            kind="pan"
            entityRef={ref}
            value={track.pan}
            gestures={gestures}
            testId="inspector-pan-value"
            label={t('strip.panLabel', { track: track.name })}
            typing={panListed ? { testId: 'inspector-pan-input', label: t('strip.panInput', { track: track.name }) } : undefined}
            suffix={pan ? <span className="ghost-to" {...ghostAttrs(view, [pan.step])}>{`→ ${formatPan(pan.after)}`}</span> : undefined}
          />
        </div>
      </div>
      {routingShown ? <RoutingSection client={client} track={track} record={record} input={input} output={output} monitor={record !== null && recordable.monitor} {...toggle('routing')} /> : null}
      {pluginsListed(can) ? <InspectorInserts client={client} track={track} view={view} {...toggle('inserts')} /> : null}
      {sendsListed(can) ? <InspectorSends client={client} gestures={gestures} track={track} view={view} {...toggle('sends')} /> : null}
      <AgentChanges client={client} track={track} plans={plans} stored={sections} onSection={onSection} />
      {automation && automatable.read ? <AutomationSection host={automation} channel={ref} writable={automatable.write} {...toggle('automation')} /> : null}
      {can.command('track.set_notes') ? <Notepad track={track} store={notes} {...toggle('notepad')} /> : null}
    </>
  );
}

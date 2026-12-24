// A bus strip (m5b-ui-sends-buses; UI redesign 3.4, 3.0, 4.2; 10.11, 25):
// strip() for a bus, with the track strip's controls from Strip.tsx. Top to
// bottom: the racks shown (up to two, m5c-ui-mixconsole; Routing: its output
// selector, the master or another bus; Inserts: the bus's insert rack; Sends:
// an empty box, since a send goes from a track), the pan row (a gesture on bus:<id> where the engine lists the
// write passes, m6a-ui-automation; from an older engine its drag shows at once
// and commits one bus.set_pan when it ends),
// M and S (bus.set_mute, bus.set_solo) and the empty box of e, the fader to
// +6 dB on bus:<id> (a gesture, one bus.set_gain per drag) with its meter on
// the meter key bus:<id>, the level and the peak value, R and W
// (shell/Automation.tsx) with the empty box of record, and the name tag on the colour of its id's palette entry
// (timeline/track-colour.ts), which a double-click renames (Enter commits
// one bus.rename, Escape cancels, an empty or unchanged name sends nothing).
//
// A press on the strip outside its controls selects the bus (mixer/
// bus-selection.ts), and so do Enter and Space on its name tag: .sel, and the
// tag's aria-pressed (strip-select.ts), the track selection unchanged.
// A plan's bus.remove dims the strip with its step badge (.ghost-removed, as
// a removed track's strip). The edit guard (4.5 C5): M, S, R, the selector and
// the rename are disabled with the reason while a proposal is heard; the fader
// and the pan are gestures and stay (on an engine whose bus pan is none, the
// knob is aria-disabled with the reason as its tooltip).

import { memo, useEffect, useRef, useSyncExternalStore, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

import { useT } from '../i18n/t';
import type { BusEntity } from '../model/document';
import type { GestureController } from '../model/gesture-controller';
import type { SessionClient } from '../model/session-client';
import { ghostAttrs, useGhostView } from '../plans/ghost-context';
import { busGhosts } from '../plans/ghosts';
import { useEditGuard } from '../plans/heard-context';
import { ISOLATE } from '../plans/isolate';
import { ReadWrite, useReadListed } from '../shell/Automation';
import { useCapabilities } from '../shell/Capable';
import { Hold } from '../shell/Hold';
import type { Rack } from '../shell/layout';
import type { TimelineCommand } from '../timeline/commands';
import { trackColourVar } from '../timeline/track-colour';
import { busPanCommand, busToggleCommand, renameBusCommand } from './bus-commands';
import { busReveal } from './bus-reveal';
import { InsertRack } from './InsertSlot';
import { pluginsListed } from './inserts';
import { RoutingRack } from './OutputSelector';
import { Fader, Meter, PanRow, PeakValue, Scale, STEP_BADGE } from './Strip';
import { STRIP_CONTROLS, stripKeyMode } from './strip-select';
import { ValueReadout } from './ValueControl';
import { releaseCommit } from './value-gesture';

const DEFAULT_RACKS: readonly Rack[] = Object.freeze(['inserts'] as Rack[]);

function send(client: SessionClient, command: TimelineCommand | null): void {
  if (command) void client.execute(command.commands, command.expectedRevision).catch(() => undefined);
}

// The bus as the UI shows it (committed, or with the gesture's overlay).
function useBus(client: SessionClient, busId: string): BusEntity | undefined {
  const ref = `bus:${busId}`;
  return useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.select(ref) as BusEntity | undefined,
    () => client.model.select(ref) as BusEntity | undefined,
  );
}


export interface BusStripProps {
  readonly busId: string;
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly selected?: boolean;
  // The racks the strip shows, in their fixed order (m5c-ui-mixconsole): none, no rack row.
  readonly racks?: readonly Rack[];
  readonly onSelect?: (busId: string) => void;
}

function BusRack({ client, bus, rack }: { client: SessionClient; bus: BusEntity; rack: Rack }) {
  const can = useCapabilities();
  const view = useGhostView();
  if (rack === 'inserts' && pluginsListed(can)) return <InsertRack client={client} owner={{ kind: 'bus', id: bus.id, name: bus.name, inserts: bus.inserts }} view={view} />;
  if (rack === 'routing' && can.command('bus.set_output')) return <RoutingRack client={client} owner={{ kind: 'bus', id: bus.id }} name={bus.name} />;
  return <div className="ins" data-rack={rack} aria-hidden="true" />;
}

function NameTag({ client, bus, selected, onSelect }: { client: SessionClient; bus: BusEntity; selected: boolean; onSelect?: (busId: string) => void }) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const [renaming, setRenaming] = useState(false);
  const renamable = can.command('bus.rename') && guard === null;
  const reveal = useSyncExternalStore(busReveal.subscribe, busReveal.getSnapshot, busReveal.getSnapshot);
  // "Add bus and send" made this bus: its name is being edited (m5c-ui-sends; 3.4).
  // A child's effect runs before the strip's, which clears the request.
  useEffect(() => {
    if (reveal?.busId === bus.id && reveal.rename && renamable) setRenaming(true);
  }, [reveal, bus.id, renamable]);
  const finish = (name: string | null) => {
    setRenaming(false);
    const snapshot = client.model.getSnapshot();
    if (name !== null && snapshot) send(client, renameBusCommand(snapshot, bus.id, name));
  };
  return (
    <div
      className="nametag"
      data-testid={`strip-name-${bus.id}`}
      data-part-of="name"
      dir={ISOLATE.dir}
      style={{ ...ISOLATE.style }}
      title={guard ?? bus.name}
      onDoubleClick={renamable ? () => setRenaming(true) : undefined}
      // The tag is the button that selects the bus and says it is selected; while its name is edited it is the field's box.
      {...(renaming || !onSelect
        ? {}
        : {
            role: 'button',
            tabIndex: 0,
            'aria-pressed': selected,
            onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
              if (!stripKeyMode(event)) return;
              event.preventDefault();
              onSelect(bus.id);
            },
          })}
    >
      {renaming ? (
        <input
          type="text"
          className="bus-rename"
          data-testid={`bus-rename-${bus.id}`}
          aria-label={t('bus.rename', { bus: bus.name })}
          defaultValue={bus.name}
          autoFocus
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') finish(event.currentTarget.value);
            else if (event.key === 'Escape') finish(null);
          }}
          onBlur={() => setRenaming(false)}
        />
      ) : (
        bus.name
      )}
    </div>
  );
}

export const BusStrip = memo(function BusStrip({ busId, client, gestures, selected = false, racks = DEFAULT_RACKS, onSelect }: BusStripProps) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const view = useGhostView();
  const bus = useBus(client, busId);
  const readListed = useReadListed();
  // One stand-in per strip, so a revision arriving mid-drag keeps the drag's last value.
  const [pan] = useState(() =>
    releaseCommit((value) => {
      const snapshot = client.model.getSnapshot();
      if (snapshot) send(client, busPanCommand(snapshot, busId, value));
    }),
  );
  const root = useRef<HTMLDivElement | null>(null);
  const reveal = useSyncExternalStore(busReveal.subscribe, busReveal.getSnapshot, busReveal.getSnapshot);
  const present = bus !== undefined;
  // A new bus scrolls into view once it is drawn (m5c-ui-sends; 3.4): Add Bus, the menu command, add-and-send.
  useEffect(() => {
    if (reveal?.busId !== busId || !present) return;
    root.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    busReveal.clear(busId);
  }, [reveal, busId, present]);
  if (!bus) return null;
  const removal = busGhosts(view.ghosts, busId).remove;
  const ref = `bus:${busId}`;
  const gesturable = can.has('gesture.begin') && can.feature('gestures');
  const faderListed = gesturable && can.command('bus.set_gain');
  const panGesture = gesturable && can.feature('automationWritePasses');
  const panListed = can.command('bus.set_pan');
  const style = { '--c': `var(${trackColourVar(busId)})` } as CSSProperties;
  const classes = ['strip', 'bus', bus.mute ? 'muted' : '', selected ? 'sel' : '', removal ? 'ghost-removed' : ''].filter(Boolean).join(' ');
  const toggle = (field: 'mute' | 'solo') => {
    const snapshot = client.model.getSnapshot();
    if (snapshot) send(client, busToggleCommand(snapshot, busId, field));
  };
  // A press on a control (a slot too) is the control's; anywhere else on the strip selects the bus.
  const select = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest?.(STRIP_CONTROLS)) return;
    onSelect?.(busId);
  };
  return (
    <div
      ref={root}
      className={classes}
      data-testid={`mixer-strip-bus-${busId}`}
      data-part-item="strip"
      data-part-key={`bus-${busId}`}
      role="group"
      aria-label={bus.name}
      data-racks={racks.length}
      style={style}
      {...(removal ? ghostAttrs(view, [removal.step], removal.mode) : {})}
      onPointerDown={select}
    >
      {racks.map((rack) => (
        <BusRack key={rack} client={client} bus={bus} rack={rack} />
      ))}
      <PanRow id={busId} name={bus.name} value={bus.pan} entityRef={ref} gestures={panGesture ? gestures : pan} listed={panListed} disabledReason={panGesture ? null : guard} view={view} />
      <div className="btns" data-part-of="buttons">
        {can.command('bus.set_mute') ? (
          <button type="button" className={`msr m${bus.mute ? ' on' : ''}`} data-testid={`mute-${busId}`} data-part-of="mute" disabled={guard !== null} title={guard ?? undefined} aria-label={t('strip.muteLabel', { track: bus.name })} aria-pressed={bus.mute} onClick={() => toggle('mute')}>
            M
          </button>
        ) : (
          <Hold className="msr-box" />
        )}
        {can.command('bus.set_solo') ? (
          <button type="button" className={`msr s${bus.solo ? ' on' : ''}`} data-testid={`solo-${busId}`} data-part-of="solo" disabled={guard !== null} title={guard ?? undefined} aria-label={t('strip.soloLabel', { track: bus.name })} aria-pressed={bus.solo} onClick={() => toggle('solo')}>
            S
          </button>
        ) : (
          <Hold className="msr-box" />
        )}
        <Hold className="msr-box" />
      </div>
      <div className="fad" data-part-of="fader-area">
        {removal ? (
          <span className="stepn" {...ghostAttrs(view, [removal.step])} style={STEP_BADGE} onClick={() => view.pin(removal.step)}>
            {String(removal.step)}
          </span>
        ) : null}
        <Scale />
        {faderListed ? <Fader entityRef={ref} value={bus.gainMilliDb} id={busId} label={t('strip.gainLabel', { track: bus.name })} gestures={gestures} ghosts={[]} view={view} /> : <div aria-hidden="true" />}
        <Meter meterRef={ref} testId={`meter-${busId}`} />
      </div>
      <div className="readout" data-part-of="readout">
        <ValueReadout
          kind="gain"
          entityRef={ref}
          value={bus.gainMilliDb}
          gestures={gestures}
          testId={`fader-value-${busId}`}
          label={t('strip.levelLabel', { track: bus.name })}
          typing={faderListed ? { testId: `gain-input-${busId}`, label: t('strip.gainInput', { track: bus.name }) } : undefined}
        />
        <PeakValue meterRef={ref} testId={`peak-value-${busId}`} label={t('strip.peakLabel', { track: bus.name })} />
      </div>
      {readListed ? (
        <div className="btns" data-part-of="automation">
          <ReadWrite channel={ref} name={bus.name} readId={`strip-read-bus-${busId}`} writeId={`strip-write-bus-${busId}`} parts="of" />
          <Hold className="msr-box" />
        </div>
      ) : (
        <div className="btns" aria-hidden="true" />
      )}
      <NameTag client={client} bus={bus} selected={selected} onSelect={onSelect} />
    </div>
  );
});

// The send slots (m5b-ui-sends-buses, m5c-ui-sends; UI redesign 3.4, 4.2,
// 11.1; 10.11, 25): a track strip's Sends rack (strip()'s .ins with the Sends
// switch lit) and the Inspector's sec('Sends', body, count).
//
// A strip's send slot is the UX review's sends-a slot (mix-ai/mockup.html):
// .slot.send-slot holding the level's fill (span.fill, its width inline at
// the fader's taper; none while the send is off, as sends-a's off slot), the
// on dot (.pw, a button: send.set_enabled,
// pressed while on), the bus's name (.n), which is the level control (a
// horizontal drag is one gesture on {ref: send:<id>, param: level} and one
// revision, Shift fine, Ctrl-click 0 dB, an arrow key steps; the value in
// aria-valuetext), and the level's value (.v), always shown, with the catalog's pre
// mark before it for a pre-fader send; a double-click on the value types
// one. A right-click, Shift+F10 or the menu key opens the send's menu
// (SendMenu.tsx: on, post, pre, 0 dB, type, remove); Delete on a focused
// slot removes the send. The strip's slot has no PRE/POST or Remove button.
// The Inspector's slot (.islot) keeps its on, PRE/POST and Remove buttons
// (until m5c-ui-channel-inspector) and gains the value and the menu.
//
// The rack follows the insert rack's two-slot rule (mixer/inserts.ts): with
// fewer than two sends the remaining positions are empty + slots, with two
// or more every send then one empty slot; the Inspector lists every send,
// then one .islot.empty "+ Add send". An empty slot opens the send menu at
// the slot: the buses in busOrder, then "Add bus and send" (one
// command.execute of bus.add and send.add, after which the new bus's name
// is being edited); a bus chosen sends one send.add post-fader at 0 dB. The
// slot is aria-disabled only while the edit guard holds, or on an engine
// that lists neither a bus nor bus.add.
//
// The plan under review (4.2): a proposed send is a dashed slot numbered by
// its step (at the end of the sends), a removed one dims (a bus.remove's
// cascade too). The edit guard (4.5 C5): while a proposal is heard on, pre,
// Remove and the empty slot are disabled with the reason; the level is a
// gesture and stays.

import { useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

import { useT } from '../i18n/t';
import type { BusEntity, Entity, SendEntity, TrackEntity } from '../model/document';
import type { GestureController } from '../model/gesture-controller';
import type { SessionClient } from '../model/session-client';
import { ghostAttrs, type GhostView } from '../plans/ghost-context';
import { sendGhosts, type Ghost, type SendGhosts } from '../plans/ghosts';
import { useEditGuard } from '../plans/heard-context';
import { useCapabilities } from '../shell/Capable';
import { Icon } from '../shell/icons';
import type { TimelineCommand } from '../timeline/commands';
import type { PopupPosition } from '../timeline/popup';
import { addBusAndSendCommand, addSendCommand, nextBusName, removeSendCommand, sendEnabledCommand, sendPreCommand } from './bus-commands';
import { busReveal } from './bus-reveal';
import { RACK_POSITIONS } from './inserts';
import { busesListed } from './routing';
import { addSendItems, runSendMenuItem, sendMenuItems, sendValueText, type AddSendItem } from './send-menu';
import { AddSendMenu, below, SendOptionsMenu } from './SendMenu';
import { MINUS_INFINITY_MILLI_DB, milliDbToPosition } from './taper';
import { TypedValue } from './ValueControl';
import { commitValue, formatValue, showTooltip, useValueGesture } from './value-gesture';

const percent = (position: number) => `${(position * 100).toFixed(1)}%`;

function send(client: SessionClient, command: TimelineCommand | null): void {
  if (command) void client.execute(command.commands, command.expectedRevision).catch(() => undefined);
}

// The send entities of a track's sends, in its order, stable while none changes.
function useSends(client: SessionClient, ids: readonly string[] | undefined): readonly (SendEntity | undefined)[] {
  const cache = useRef<readonly (Entity | undefined)[]>([]);
  const read = () => {
    const next = (ids ?? []).map((id) => client.model.select(`send:${id}`));
    const last = cache.current;
    if (next.length === last.length && next.every((e, i) => e === last[i])) return last;
    cache.current = next;
    return next;
  };
  return useSyncExternalStore((l) => client.model.subscribe(l), read, read) as readonly (SendEntity | undefined)[];
}

// The buses to send to, in busOrder, by id and name.
function useBuses(client: SessionClient): ReadonlyArray<{ readonly id: string; readonly name: string }> {
  const cache = useRef<ReadonlyArray<{ id: string; name: string }>>([]);
  const read = () => {
    const snapshot = client.model.getSnapshot();
    const next = (snapshot?.busOrder ?? []).map((id) => ({ id, name: (snapshot?.entities[`bus:${id}`] as BusEntity | undefined)?.name ?? id }));
    const last = cache.current;
    if (next.length === last.length && next.every((b, i) => b.id === last[i]!.id && b.name === last[i]!.name)) return last;
    cache.current = next;
    return next;
  };
  return useSyncExternalStore((l) => client.model.subscribe(l), read, read);
}

const activate = (fn: () => void) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fn();
  }
};

// The keys that ask for a control's menu (as a track header's, timeline/TrackList.tsx).
const asksForMenu = (event: KeyboardEvent<HTMLElement>) => event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
const removes = (event: KeyboardEvent<HTMLElement>) => (event.key === 'Delete' || event.key === 'Backspace') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
const inField = (target: EventTarget) => (target as Element).closest?.('input') != null;

// The classes of the strip's and the Inspector's slots, as literal tables.
const SLOT_CLASS = { strip: 'slot', inspector: 'islot' } as const;
const NAME_CLASS = { strip: 'n', inspector: 'islot-name' } as const;
const GHOST_NAME_CLASS = { strip: 'slot-name', inspector: 'islot-name' } as const;
const TEST_PREFIX = { strip: '', inspector: 'islot-' } as const;

type Variant = 'strip' | 'inspector';

interface SlotProps {
  readonly variant: Variant;
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly sendId: string;
  readonly entity: SendEntity | undefined;
  readonly busName: string;
  readonly trackName: string;
  readonly ghosts: SendGhosts;
  readonly view: GhostView;
  // Before every test id (the Channel zone's strip: 'channel-'; m5b-ui-editor-channel).
  readonly prefix?: string;
}

function FilledSlot({ variant, client, gestures, sendId, entity, busName, trackName, ghosts, view, prefix: before = '' }: SlotProps) {
  const t = useT();
  const guard = useEditGuard();
  const slot = useRef<HTMLDivElement | null>(null);
  const tooltip = useRef<HTMLSpanElement | null>(null);
  const fillBar = useRef<HTMLSpanElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [menuAt, setMenuAt] = useState<PopupPosition | null>(null);
  const level = entity?.levelMilliDb ?? 0;
  const enabled = entity?.enabled !== false;
  const pre = entity?.pre === true;
  const ref = `send:${sendId}`;
  const handlers = useValueGesture<HTMLSpanElement>({
    kind: 'gain',
    field: 'levelMilliDb',
    orientation: 'horizontal',
    entityRef: ref,
    value: level,
    gestures,
    travel: () => slot.current?.clientWidth ?? 1,
    preview: (_next, at) => {
      slot.current?.style.setProperty('--send-fill', percent(at));
      if (fillBar.current) fillBar.current.style.width = percent(at);
    },
    tooltip: (text) => showTooltip(tooltip.current, text),
  });
  const removal = ghosts.remove.find((g) => g.sendId === sendId);
  const prefix = `${before}${TEST_PREFIX[variant]}`;
  const strip = variant === 'strip';
  const classes = [SLOT_CLASS[variant], 'send-slot', enabled ? '' : 'off', removal ? 'ghost-removed' : ''].filter(Boolean).join(' ');
  const text = formatValue('gain', level);
  const mode = pre ? t('send.pre') : t('send.post');
  const snapshot = () => client.model.getSnapshot();
  const fill = { '--send-fill': percent(milliDbToPosition(level)) } as CSSProperties;
  const menuId = `send-options-${prefix}${sendId}`;
  const openMenu = () => {
    if (slot.current) setMenuAt(below(slot.current));
  };
  const remove = () => {
    const now = snapshot();
    if (now && guard === null) send(client, removeSendCommand(now, sendId));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (inField(event.target)) return;
    if (asksForMenu(event)) {
      event.preventDefault();
      event.stopPropagation();
      openMenu();
    } else if (removes(event)) {
      event.preventDefault();
      event.stopPropagation();
      remove();
    }
  };
  const on = (
    <button
      type="button"
      className={[strip ? 'pw' : 'islot-btn', enabled ? 'on' : ''].filter(Boolean).join(' ')}
      data-testid={`${prefix}send-on-${sendId}`}
      aria-pressed={enabled}
      aria-label={t('send.on', { bus: busName })}
      title={guard ?? t('send.on', { bus: busName })}
      disabled={guard !== null}
      onClick={() => {
        const now = snapshot();
        if (now) send(client, sendEnabledCommand(now, sendId, !enabled));
      }}
    >
      {strip ? null : <Icon name="power" small />}
    </button>
  );
  const typed = (
    <TypedValue
      kind="gain"
      initial={text}
      testId={`${prefix}send-level-input-${sendId}`}
      label={t('send.levelInput', { bus: busName })}
      onDone={(value) => {
        setEditing(false);
        if (value !== null) commitValue(gestures, ref, 'gain', value, 'levelMilliDb');
      }}
    />
  );
  const shown = (
    <>
      <span
        className={`${NAME_CLASS[variant]} send-level`}
        data-testid={`${prefix}send-level-${sendId}`}
        role="slider"
        tabIndex={0}
        aria-label={t('send.level', { bus: busName })}
        aria-orientation="horizontal"
        aria-valuemin={MINUS_INFINITY_MILLI_DB}
        aria-valuemax={6000}
        aria-valuenow={level}
        aria-valuetext={text}
        {...handlers}
      >
        {busName}
      </span>
      <span className="v" data-testid={`${prefix}send-value-${sendId}`} onDoubleClick={() => setEditing(true)}>
        {pre ? <span className="pre">{t('send.preMark')}</span> : null}
        {sendValueText(level)}
      </span>
    </>
  );
  return (
    <div
      ref={slot}
      className={classes}
      data-testid={`${prefix}send-${sendId}`}
      data-send-id={sendId}
      title={`${busName} · ${text} · ${mode}`}
      style={fill}
      onContextMenu={(event) => {
        if (inField(event.target)) return;
        event.preventDefault();
        openMenu();
      }}
      onKeyDown={onKeyDown}
      {...(removal ? ghostAttrs(view, [removal.step], removal.mode) : {})}
    >
      {strip && enabled ? <span ref={fillBar} className="fill" style={{ width: percent(milliDbToPosition(level)) }} /> : null}
      {on}
      {editing ? typed : shown}
      <span ref={tooltip} className="value-tooltip" data-testid={`${prefix}send-level-tooltip-${sendId}`} role="status" hidden />
      {strip ? null : (
        <>
          <button
            type="button"
            className={`islot-btn pre${pre ? ' on' : ''}`}
            data-testid={`${prefix}send-pre-${sendId}`}
            aria-pressed={pre}
            aria-label={t('send.preLabel', { bus: busName })}
            title={guard ?? t('send.preLabel', { bus: busName })}
            disabled={guard !== null}
            onClick={() => {
              const now = snapshot();
              if (now) send(client, sendPreCommand(now, sendId, !pre));
            }}
          >
            {mode}
          </button>
          <button
            type="button"
            className="islot-btn"
            data-testid={`${prefix}send-remove-${sendId}`}
            aria-label={t('send.remove', { bus: busName })}
            title={guard ?? t('send.remove', { bus: busName })}
            disabled={guard !== null}
            onClick={remove}
          >
            <Icon name="x" small />
          </button>
        </>
      )}
      {menuAt !== null ? (
        <SendOptionsMenu
          id={menuId}
          at={menuAt}
          track={trackName}
          bus={busName}
          items={sendMenuItems({ enabled, pre }, { guarded: guard !== null })}
          guard={guard}
          onClose={() => setMenuAt(null)}
          onChoose={(id) => {
            setMenuAt(null);
            runSendMenuItem(id, sendId, { snapshot, execute: (command) => send(client, command), gestures, type: () => setEditing(true) });
          }}
        />
      ) : null}
    </div>
  );
}

function GhostSlot({ variant, ghost, view, prefix = '' }: { variant: Variant; ghost: Extract<Ghost, { kind: 'send-add' }>; view: GhostView; prefix?: string }) {
  return (
    <div className={`${SLOT_CLASS[variant]} ghost`} data-testid={`${prefix}${TEST_PREFIX[variant]}send-ghost-${ghost.step}`} {...ghostAttrs(view, [ghost.step], ghost.mode)} title={ghost.busName} onClick={() => view.pin(ghost.step)}>
      <span className="stepn">{String(ghost.step)}</span>
      <span className={GHOST_NAME_CLASS[variant]}>{ghost.busName}</span>
    </div>
  );
}

// An empty slot: the send menu at the slot, or aria-disabled with the reason
// (the edit guard; no bus and no bus.add).
function EmptySlot({ variant, client, track, id, children, prefix = '' }: { variant: Variant; client: SessionClient; track: Pick<TrackEntity, 'id' | 'name'>; id: string; children: ReactNode; prefix?: string }) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const buses = useBuses(client);
  const box = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState<PopupPosition | null>(null);
  const canAdd = busesListed(can) && can.command('bus.add');
  const reason = guard ?? (buses.length === 0 && !canAdd ? t('sends.noBus') : null);
  const testId = `${prefix}${TEST_PREFIX[variant]}send-add-${id}`;
  const menuId = `send-menu-${testId}`;
  const press = () => {
    if (reason !== null) return;
    setAt((open) => (open !== null || !box.current ? null : below(box.current)));
  };
  const choose = (item: AddSendItem) => {
    setAt(null);
    const now = client.model.getSnapshot();
    if (!now) return;
    if (item.kind === 'bus') {
      send(client, addSendCommand(now, track.id, item.busId));
      return;
    }
    const command = addBusAndSendCommand(now, track.id, nextBusName(now, (n) => t('bus.default', { n })));
    if (!command) return;
    const busId = (command.commands[0] as { busId: string }).busId;
    void client.execute(command.commands, command.expectedRevision).then(
      () => busReveal.request(busId, true),
      () => undefined,
    );
  };
  return (
    <div
      ref={box}
      className={`${SLOT_CLASS[variant]} empty`}
      role="button"
      tabIndex={0}
      aria-label={t('sends.addFrom', { track: track.name })}
      aria-haspopup="menu"
      aria-expanded={at !== null}
      aria-controls={menuId}
      {...(reason !== null ? { 'aria-disabled': true, title: reason } : {})}
      data-testid={testId}
      onClick={press}
      onKeyDown={activate(press)}
    >
      {children}
      {at !== null ? (
        <AddSendMenu
          id={menuId}
          at={at}
          track={track.name}
          items={(() => {
            const now = client.model.getSnapshot();
            return now ? addSendItems(now, can) : [];
          })()}
          guard={guard}
          onClose={() => setAt(null)}
          onChoose={choose}
        />
      ) : null}
    </div>
  );
}

type Row =
  | { readonly kind: 'send'; readonly sendId: string; readonly entity: SendEntity | undefined }
  | { readonly kind: 'ghost'; readonly ghost: Extract<Ghost, { kind: 'send-add' }> }
  | { readonly kind: 'empty' };

// The sends in the track's order, the proposed ones after them, then the empty slots.
function rows(ids: readonly string[], entities: readonly (SendEntity | undefined)[], ghosts: SendGhosts, positions: number): Row[] {
  const out: Row[] = ids.map((sendId, i) => ({ kind: 'send', sendId, entity: entities[i] }));
  for (const ghost of ghosts.add) out.push({ kind: 'ghost', ghost });
  const empties = out.length >= positions ? 1 : positions - out.length;
  for (let i = 0; i < empties; i += 1) out.push({ kind: 'empty' });
  return out;
}

interface RackProps {
  readonly client: SessionClient;
  readonly gestures?: GestureController;
  readonly track: TrackEntity;
  readonly view: GhostView;
  // Before every test id (the Channel zone's strip: 'channel-').
  readonly prefix?: string;
}

const NO_GESTURES = { begin: () => undefined, move: () => undefined, end: () => undefined } as unknown as GestureController;

function useBusName(client: SessionClient) {
  const buses = useBuses(client);
  return (busId: string | undefined) => buses.find((b) => b.id === busId)?.name ?? '';
}

function Slots({ variant, client, gestures = NO_GESTURES, track, view, positions, plus, prefix = '' }: RackProps & { variant: Variant; positions: number; plus: string }) {
  const ids = track.sends ?? [];
  const entities = useSends(client, ids);
  const busName = useBusName(client);
  const ghosts = sendGhosts(view.ghosts, track.id);
  return (
    <>
      {rows(ids, entities, ghosts, positions).map((row, i) =>
        row.kind === 'send' ? (
          <FilledSlot key={row.sendId} variant={variant} client={client} gestures={gestures} sendId={row.sendId} entity={row.entity} busName={busName(row.entity?.busId)} trackName={track.name} ghosts={ghosts} view={view} prefix={prefix} />
        ) : row.kind === 'ghost' ? (
          <GhostSlot key={`g${row.ghost.step}`} variant={variant} ghost={row.ghost} view={view} prefix={prefix} />
        ) : (
          <EmptySlot key={`e${i}`} variant={variant} client={client} track={track} id={variant === 'strip' ? `${track.id}-${i}` : track.id} prefix={prefix}>
            {plus}
          </EmptySlot>
        ),
      )}
    </>
  );
}

// A track strip's Sends rack: strip()'s .ins with the send slots.
export function SendRack(props: RackProps) {
  const t = useT();
  return (
    <div className="ins" data-rack="sends" role="group" aria-label={t('sends.rack', { track: props.track.name })}>
      <Slots {...props} variant="strip" positions={RACK_POSITIONS} plus="+" />
    </div>
  );
}

// The Inspector's sec('Sends', body, count): every send, then one empty slot.
export function InspectorSends(props: RackProps) {
  const t = useT();
  return (
    <div className="sec" data-part="inspector-sends">
      <div className="sec-h">
        <Icon name="chev" small />
        {t('inspector.sends')}
        <span>{String(props.track.sends?.length ?? 0)}</span>
      </div>
      <div className="sec-b">
        <Slots {...props} variant="inspector" positions={1} plus={`+ ${t('sends.add')}`} />
      </div>
    </div>
  );
}

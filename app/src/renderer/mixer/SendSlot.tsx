// The send slots (m5b-ui-sends-buses, m5c-ui-sends; UI redesign 3.4, 4.2,
// 11.1; 10.11, 25): a track strip's Sends rack (strip()'s .ins with the Sends
// switch lit), the Channel zone's Sends (m5c-ui-channel-inspector, channel-a:
// every send, then "+ Send") and the Inspector's sec('Sends', body, count).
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
// The Inspector's slot (.islot) is the same slot (m5c-ui-channel-inspector
// (h)): the on dot (.pw), the name (the level control) and the value; PRE/POST
// and Remove are in its menu and on Delete.
//
// The rack follows the insert rack's two-slot rule (mixer/inserts.ts): with
// fewer than two sends the remaining positions are empty + slots, with two
// or more every send then one empty slot; the Channel zone lists every send,
// then "+ Send"; the Inspector lists every send, or its hint line, and its
// head's "+" adds. An empty slot or the "+" opens the send menu at itself:
// the buses in busOrder, then "Add bus and send" (one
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
import { summaryOf } from '../shell/inspector-sections';
import { Section } from '../shell/Section';
import { Icon } from '../shell/icons';
import type { TimelineCommand } from '../timeline/commands';
import type { PopupPosition } from '../timeline/popup';
import { addBusAndSendCommand, addSendCommand, nextBusName, removeSendCommand, sendEnabledCommand } from './bus-commands';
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

function FilledSlot({ variant, client, gestures, sendId, entity, busName, trackName, ghosts, view, prefix: before = '', whole = false }: SlotProps & { whole?: boolean }) {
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
      className={enabled ? 'pw on' : 'pw'}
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
        {pre && whole ? ' ' : null}
        {sendValueText(level, whole)}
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

// What adds a send from a track: the send menu at a control, or the reason it
// is aria-disabled (the edit guard; no bus and no bus.add).
function useAddSend(client: SessionClient, track: Pick<TrackEntity, 'id' | 'name'>, menuId: string) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const buses = useBuses(client);
  const [at, setAt] = useState<PopupPosition | null>(null);
  const canAdd = busesListed(can) && can.command('bus.add');
  const reason = guard ?? (buses.length === 0 && !canAdd ? t('sends.noBus') : null);
  const press = (el: HTMLElement | null) => {
    if (reason !== null) return;
    setAt((open) => (open !== null || !el ? null : below(el)));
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
  const menu =
    at !== null ? (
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
    ) : null;
  return { reason, open: at !== null, press, menu };
}

// An empty slot: the send menu at the slot, or aria-disabled with the reason.
function EmptySlot({ client, track, id, children, prefix = '' }: { client: SessionClient; track: Pick<TrackEntity, 'id' | 'name'>; id: string; children: ReactNode; prefix?: string }) {
  const t = useT();
  const box = useRef<HTMLDivElement | null>(null);
  const testId = `${prefix}send-add-${id}`;
  const menuId = `send-menu-${testId}`;
  const add = useAddSend(client, track, menuId);
  const press = () => add.press(box.current);
  return (
    <div
      ref={box}
      className="slot empty"
      role="button"
      tabIndex={0}
      aria-label={t('sends.addFrom', { track: track.name })}
      aria-haspopup="menu"
      aria-expanded={add.open}
      aria-controls={menuId}
      {...(add.reason !== null ? { 'aria-disabled': true, title: add.reason } : {})}
      data-testid={testId}
      onClick={press}
      onKeyDown={activate(press)}
    >
      {children}
      {add.menu}
    </div>
  );
}

// The Inspector's "+" beside the Sends head: the same menu, at the button.
function SendPlus({ client, track }: { client: SessionClient; track: Pick<TrackEntity, 'id' | 'name'> }) {
  const t = useT();
  const menuId = 'send-menu-inspector-sends-add';
  const add = useAddSend(client, track, menuId);
  const label = t('sends.addFrom', { track: track.name });
  return (
    <>
      <button
        type="button"
        className="plus"
        data-testid="inspector-sends-add"
        aria-label={label}
        title={add.reason ?? label}
        aria-haspopup="menu"
        aria-expanded={add.open}
        aria-controls={menuId}
        {...(add.reason !== null ? { 'aria-disabled': 'true' as const } : {})}
        onClick={(event) => add.press(event.currentTarget)}
      >
        <Icon name="plus" small />
      </button>
      {add.menu}
    </>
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
  const empties = positions === 0 ? 0 : out.length >= positions ? 1 : positions - out.length;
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

// The slots of a rack, a strip's or the Channel zone's (channel-a: every send,
// then one "+ Send"), or the Inspector's (every send, no empty slot), without
// the box around them.
export function SendSlots({ variant = 'strip', client, gestures = NO_GESTURES, track, view, positions = RACK_POSITIONS, plus = '+', prefix = '', whole = false }: RackProps & { variant?: Variant; positions?: number; plus?: string; whole?: boolean }) {
  const ids = track.sends ?? [];
  const entities = useSends(client, ids);
  const busName = useBusName(client);
  const ghosts = sendGhosts(view.ghosts, track.id);
  return (
    <>
      {rows(ids, entities, ghosts, variant === 'inspector' ? 0 : positions).map((row, i) =>
        row.kind === 'send' ? (
          <FilledSlot key={row.sendId} variant={variant} client={client} gestures={gestures} sendId={row.sendId} entity={row.entity} busName={busName(row.entity?.busId)} trackName={track.name} ghosts={ghosts} view={view} prefix={prefix} whole={whole} />
        ) : row.kind === 'ghost' ? (
          <GhostSlot key={`g${row.ghost.step}`} variant={variant} ghost={row.ghost} view={view} prefix={prefix} />
        ) : (
          <EmptySlot key={`e${i}`} client={client} track={track} id={`${track.id}-${i}`} prefix={prefix}>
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
      <SendSlots {...props} />
    </div>
  );
}

// The Inspector's sec('Sends', body, count): the count or "None" and the + at
// the head, every send, or the hint line while there is none.
export function InspectorSends(props: RackProps & { readonly open?: boolean; readonly onToggle?: (only: boolean) => void }) {
  const t = useT();
  const count = props.track.sends?.length ?? 0;
  const proposed = sendGhosts(props.view.ghosts, props.track.id).add.length;
  return (
    <Section part="inspector-sends" testId="inspector-sends-toggle" title={t('inspector.sends')} summary={summaryOf({ section: 'sends', count }, t)} open={props.open ?? count + proposed > 0} onToggle={props.onToggle ?? (() => undefined)} plus={<SendPlus client={props.client} track={props.track} />}>
      {count + proposed === 0 ? <div className="hint">{t('inspector.sends.hint')}</div> : <SendSlots {...props} variant="inspector" whole />}
    </Section>
  );
}

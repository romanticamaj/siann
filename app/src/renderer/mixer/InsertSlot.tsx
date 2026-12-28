// The insert slots (m5b-ui-inserts-master; m5c-ui-inserts; UI redesign 3.4,
// 4.2, 11.1 "Inserts and the plugin picker"), ported from the mockups'
// markup: a strip's rack is strip()'s .ins with one .slot per plugin_slot in
// the owner's inserts order and the .slot.empty "+" in the positions left
// (mixer/inserts.ts: two positions, or every slot then one empty slot,
// scrolled inside the row by shell.css); the Inspector's Inserts section is
// sec('Inserts', ...) with one .islot per slot and one .islot.empty "+ Add
// insert". An empty slot opens the picker at the slot (PluginPicker.tsx); it
// inserts at the end of the chain.
//
// A strip's loaded slot is the mix-ai mockup's inserts-a slot (D6), as the
// send slot: .slot.insert-slot > button.pw (the dot: bypass, plugin.set_bypass,
// pressed while bypassed, the mockup's .slot.off) + span.n (the name) +
// button.slot-open, an invisible button over the slot that takes the focus.
// A double-click or Enter on the slot opens or closes the plugin's editor
// (data-editor="open" while it is open); a right-click, Shift+F10 or the menu
// key opens its menu (InsertMenu.tsx: editor, bypass, Replace plugin…,
// Remove); Delete on the focused slot removes it.
//
// A slot whose plugin did not load explains itself (D9): engine.status
// plugins[] in words (inserts.ts slotWords), the warn icon, the name and the
// word (.v: Missing, Not allowed, Failed) on the --warn frame, the sentence in
// its tooltip and its description; any activation opens states 5 and 6
// (InsertStateMenu: Use another plugin…, Allow… for a slot not allowed yet,
// Remove this slot). Allow… asks first, naming the file, and runs
// plugin.approve; the slot loads after a relaunch (D10). A slot still loading
// shows "Loading…"; a running slot whose saved state was not found says so in
// its tooltip.
//
// The Inspector's .islot keeps its bypass, e and Remove buttons (until
// m5c-ui-channel-inspector) and shows the word in place of the engine's code.
//
// The plan under review adds what 4.2 asks for, app-only rules in shell.css on
// the --ai* tokens: a dashed slot numbered by its step for an insert (at its
// index), a dimmed slot for a removal, a dashed ring on the bypass dot. A
// click on a ghost pins its step. While the proposal is heard (m5b-ui-
// audition; 4.3, 4.5 C5) those ghosts are solid, and bypass, Replace, Remove
// and the empty slot are held by the edit guard with its reason: they commit
// onto main. The editor stays.
//
// A bus strip has the track strip's insert rack (m5b-ui-sends-buses): the
// rack takes its owner, a track or a bus, and the picker inserts on that
// owner. A plan's insert ghosts are a track's only.

import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import { useT } from '../i18n/t';
import type { Entity, PluginSlotEntity, TrackEntity } from '../model/document';
import type { InsertOwner, RegistryEntry } from '../model/plugin-actions';
import type { SessionClient } from '../model/session-client';
import { ghostAttrs, type GhostView } from '../plans/ghost-context';
import { slotGhosts, type Ghost, type SlotGhosts } from '../plans/ghosts';
import { useEditGuard } from '../plans/heard-context';
import { useCapabilities } from '../shell/Capable';
import { ConfirmDialog } from '../shell/ConfirmDialog';
import { Icon } from '../shell/icons';
import type { PopupPosition } from '../timeline/popup';
import { buttonsListed, insertMenuItems, RACK_POSITIONS, slotState, slotWords, stateMenuItems, type InsertMenuId, type SlotButtons, type SlotWords, type StateMenuId } from './inserts';
import { useEditorVersion, useEngineStatus, useInsertsHost, type InsertsHost } from './inserts-context';
import { InsertMenu, InsertStateMenu } from './InsertMenu';
import { below } from './SendMenu';

// The plugin_slot entities of a track's inserts, in its order, with a stable
// identity while none of them changes (entities keep theirs across revisions).
export function useSlots(client: SessionClient, inserts: readonly string[] | undefined): readonly (PluginSlotEntity | undefined)[] {
  const cache = useRef<readonly (Entity | undefined)[]>([]);
  const read = () => {
    const next = (inserts ?? []).map((id) => client.model.select(`plugin_slot:${id}`));
    const last = cache.current;
    if (next.length === last.length && next.every((e, i) => e === last[i])) return last;
    cache.current = next;
    return next;
  };
  return useSyncExternalStore((l) => client.model.subscribe(l), read, read) as readonly (PluginSlotEntity | undefined)[];
}

type Row =
  | { readonly kind: 'slot'; readonly slotId: string; readonly slot: PluginSlotEntity | undefined; readonly index: number }
  | { readonly kind: 'ghost'; readonly ghost: Extract<Ghost, { kind: 'insert-add' }> }
  | { readonly kind: 'empty' };

// The slots, with the proposed inserts at their index, then the empty slots:
// two positions in a strip's rack, one empty slot after every slot in the Inspector.
function rows(inserts: readonly string[], slots: readonly (PluginSlotEntity | undefined)[], ghosts: SlotGhosts, positions: number): Row[] {
  const out: Row[] = inserts.map((slotId, i) => ({ kind: 'slot', slotId, slot: slots[i], index: i }));
  for (const ghost of ghosts.add) out.splice(Math.min(ghost.index, out.length), 0, { kind: 'ghost', ghost });
  const empties = out.length >= positions ? 1 : positions - out.length;
  for (let i = 0; i < empties; i += 1) out.push({ kind: 'empty' });
  return out;
}

const activate = (fn: (el: HTMLElement) => void) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fn(event.currentTarget);
  }
};

// The keys that ask for a control's menu (as a send slot's).
const asksForMenu = (event: KeyboardEvent<HTMLElement>) => event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
const removes = (event: KeyboardEvent<HTMLElement>) => (event.key === 'Delete' || event.key === 'Backspace') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

// Where the picker opens: the slot's right edge and top (D1).
export const pickerAt = (el: Element): PopupPosition => {
  const box = el.getBoundingClientRect();
  return { x: box.right, y: box.top };
};

// The classes of a slot in a strip's rack (lower-zone.css's .slot) and in the
// Inspector (left-zone.css's .islot), as literal tables.
const SLOT_CLASS = { strip: 'slot', inspector: 'islot' } as const;
const NAME_CLASS = { strip: 'slot-name', inspector: 'islot-name' } as const;

// Two paths of one file: the same once their separators agree, without case for a Windows drive path.
export function samePath(a: string, b: string): boolean {
  const x = a.replace(/\\/g, '/');
  const y = b.replace(/\\/g, '/');
  return x === y || (/^[a-z]:\//i.test(x) && x.toLowerCase() === y.toLowerCase());
}

// The words of a slot that did not load: missing, not allowed or failed.
const unloaded = (words: SlotWords | null): boolean => words !== null && (words.kind === 'missing' || words.kind === 'notAllowed' || words.kind === 'failed');

interface SlotProps {
  readonly slotId: string;
  readonly slot: PluginSlotEntity | undefined;
  readonly index: number;
  readonly owner: InsertOwner;
  readonly ownerName: string;
  readonly ghosts: SlotGhosts;
  readonly view: GhostView;
  readonly host: InsertsHost | null;
  readonly buttons: SlotButtons;
  // Before every test id (the Channel zone's strip: 'channel-'; m5b-ui-editor-channel).
  readonly prefix?: string;
}

// The tooltip of a slot: its name, and what its words say.
function useSlotTitle(name: string, words: SlotWords | null): string {
  const t = useT();
  if (words === null) return name;
  if (words.line && words.body) return `${name} · ${t('inserts.about', { line: t(words.line), body: t(words.body) })}`;
  if (words.body) return `${name} · ${t(words.body)}`;
  if (words.word) return `${name} · ${t(words.word)}`;
  return name;
}

// A strip's loaded slot (D6), or one whose plugin did not load (D9).
function StripSlot({ slotId, slot, index, owner, ownerName, ghosts, view, host, buttons, prefix = '' }: SlotProps) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const status = useEngineStatus(host);
  useEditorVersion(host);
  const box = useRef<HTMLDivElement | null>(null);
  const [menuAt, setMenuAt] = useState<PopupPosition | null>(null);
  const [install, setInstall] = useState<RegistryEntry | null>(null);
  const [asking, setAsking] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const aboutId = useId();
  const name = slot?.name ?? slotId;
  const bypass = slot?.bypass === true;
  const open = host?.actions.editorOpen(slotId) ?? false;
  const words = slotWords(status, slotId);
  const failed = unloaded(words);
  const removal = ghosts.remove.find((g) => g.slotId === slotId);
  const ring = ghosts.bypass.find((g) => g.slotId === slotId);
  const base = `${prefix}slot`;
  const title = useSlotTitle(name, words);
  const stripClasses = ['slot', 'insert-slot', bypass ? 'off' : '', failed ? 'missing' : '', words?.kind === 'loading' ? 'loading' : '', removal ? 'ghost-removed' : ''].filter(Boolean).join(' ');
  const menuId = `insert-menu-${prefix}${slotId}`;
  const openMenu = () => {
    if (!box.current) return;
    setMenuAt(below(box.current));
    // Allow… needs the registered install the slot names.
    if (words?.kind === 'notAllowed' && can.has('plugin.approve') && host && slot) {
      void host.actions.registry().then(
        (installs) => setInstall(installs.find((e) => e.format === slot.format && (samePath(e.path, slot.path) || (e.uid !== null && e.uid === slot.uid))) ?? null),
        () => setInstall(null),
      );
    }
  };
  const toggleEditor = () => {
    if (buttons.edit && !failed) void host?.actions.toggleEditor(slotId);
  };
  const remove = () => {
    if (buttons.remove && guard === null) void host?.actions.remove(slotId);
  };
  const replace = () => {
    if (guard === null && box.current) void host?.picker.open(owner, { at: pickerAt(box.current), replace: { slotId } });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Only the slot's own controls: not a key of its question or its menus (drawn inside it in React's tree).
    const target = event.target as HTMLElement;
    if (target !== event.currentTarget && target.parentElement !== event.currentTarget) return;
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
  const onOpenerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    if (failed) openMenu();
    else toggleEditor();
  };
  const dot = buttons.bypass ? (
    <button
      type="button"
      className={`pw${ring ? ' ghost' : ''}`}
      data-testid={`${base}-bypass-${slotId}`}
      aria-pressed={bypass}
      aria-label={t('inserts.bypass', { plugin: name })}
      title={guard ?? t('inserts.bypass', { plugin: name })}
      disabled={guard !== null}
      {...(ring ? ghostAttrs(view, [ring.step], ring.mode) : {})}
      onClick={() => void host?.actions.setBypass(slotId, !bypass)}
    />
  ) : (
    <span className="pw" />
  );
  const chooseItem = (id: InsertMenuId) => {
    setMenuAt(null);
    if (id === 'editor') void host?.actions.toggleEditor(slotId);
    else if (id === 'bypass') void host?.actions.setBypass(slotId, !bypass);
    else if (id === 'replace') replace();
    else remove();
  };
  const chooseState = (id: StateMenuId) => {
    setMenuAt(null);
    if (id === 'another') replace();
    else if (id === 'allow') setAsking(true);
    else remove();
  };
  return (
    <div
      ref={box}
      className={stripClasses}
      data-testid={`${base}-${slotId}`}
      data-slot-id={slotId}
      data-state={slotState(status, slotId).state}
      {...(words ? { 'data-words': words.kind } : {})}
      {...(open && !failed ? { 'data-editor': 'open' } : {})}
      title={title}
      onKeyDown={onKeyDown}
      onContextMenu={(event: MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        openMenu();
      }}
      {...(removal ? ghostAttrs(view, [removal.step], removal.mode) : {})}
    >
      {failed ? <Icon name="warn" small /> : dot}
      <span className="n">{name}</span>
      {words?.word && (failed || words.kind === 'loading') ? <span className="v">{t(words.word)}</span> : null}
      <button
        type="button"
        className="slot-open"
        data-testid={`${base}-open-${slotId}`}
        aria-label={t('inserts.slot', { plugin: name })}
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        aria-controls={menuId}
        {...(failed ? { 'aria-describedby': aboutId } : {})}
        onClick={() => {
          if (failed) openMenu();
        }}
        onDoubleClick={toggleEditor}
        onKeyDown={onOpenerKey}
      />
      {failed ? (
        <span id={aboutId} hidden>
          {title}
        </span>
      ) : null}
      {menuAt !== null && !failed ? (
        <InsertMenu
          id={menuId}
          at={menuAt}
          plugin={name}
          owner={ownerName}
          items={insertMenuItems({ bypass, editorOpen: open }, can, { guarded: guard !== null })}
          guard={guard}
          onClose={() => setMenuAt(null)}
          onChoose={chooseItem}
        />
      ) : null}
      {menuAt !== null && failed && words ? (
        <InsertStateMenu
          id={menuId}
          at={menuAt}
          plugin={name}
          owner={ownerName}
          n={index + 1}
          words={words}
          items={stateMenuItems(words.kind, can, { guarded: guard !== null, allowable: install !== null && !install.approved && !allowed })}
          allowed={allowed}
          guard={guard}
          onClose={() => setMenuAt(null)}
          onChoose={chooseState}
        />
      ) : null}
      {asking && install ? (
        <ConfirmDialog
          open
          message={t('picker.allowQuestion', { name: install.name })}
          note={t('picker.allowBody')}
          detail={install.path}
          confirmLabel={t('inserts.allowButton')}
          cancelLabel={t('confirm.cancel')}
          tone="primary"
          onConfirm={() => {
            setAsking(false);
            if (!can.has('plugin.approve') || !host) return;
            void host.actions.approve(install).then(
              (entry) => {
                setInstall(entry);
                setAllowed(true);
                if (box.current) setMenuAt(below(box.current));
              },
              (error: unknown) => host.actions.notify(error),
            );
          }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}

// The Inspector's slot: the name, the word of a slot that did not load, and its buttons.
function InspectorSlot({ slotId, slot, ghosts, view, host, buttons }: SlotProps) {
  const t = useT();
  const guard = useEditGuard();
  const status = useEngineStatus(host);
  useEditorVersion(host);
  const name = slot?.name ?? slotId;
  const bypass = slot?.bypass === true;
  const open = host?.actions.editorOpen(slotId) ?? false;
  const words = slotWords(status, slotId);
  const failed = unloaded(words);
  const removal = ghosts.remove.find((g) => g.slotId === slotId);
  const ring = ghosts.bypass.find((g) => g.slotId === slotId);
  const title = useSlotTitle(name, words);
  const islotClasses = ['islot', bypass ? 'bypassed' : '', failed ? 'missing' : '', removal ? 'ghost-removed' : ''].filter(Boolean).join(' ');
  const bypassButton = buttons.bypass ? (
    <button
      type="button"
      className={`islot-btn${bypass ? ' on' : ''}${ring ? ' ghost' : ''}`}
      data-testid={`islot-bypass-${slotId}`}
      aria-pressed={bypass}
      aria-label={t('inserts.bypass', { plugin: name })}
      title={guard ?? t('inserts.bypass', { plugin: name })}
      disabled={guard !== null}
      {...(ring ? ghostAttrs(view, [ring.step], ring.mode) : {})}
      onClick={() => void host?.actions.setBypass(slotId, !bypass)}
    >
      <Icon name="power" small />
    </button>
  ) : null;
  const edit = buttons.edit ? (
    <button
      type="button"
      className={`islot-btn edit${open ? ' on' : ''}`}
      data-testid={`islot-edit-${slotId}`}
      aria-pressed={open}
      aria-label={t('inserts.edit', { plugin: name })}
      title={t('inserts.edit', { plugin: name })}
      onClick={() => void host?.actions.toggleEditor(slotId)}
    >
      e
    </button>
  ) : null;
  const remove = buttons.remove ? (
    <button
      type="button"
      className="islot-btn"
      data-testid={`islot-remove-${slotId}`}
      aria-label={t('inserts.remove', { plugin: name })}
      title={guard ?? t('inserts.remove', { plugin: name })}
      disabled={guard !== null}
      onClick={() => void host?.actions.remove(slotId)}
    >
      <Icon name="x" small />
    </button>
  ) : null;
  return (
    <div
      className={islotClasses}
      data-testid={`islot-${slotId}`}
      data-slot-id={slotId}
      data-state={slotState(status, slotId).state}
      {...(words ? { 'data-words': words.kind } : {})}
      {...(removal ? ghostAttrs(view, [removal.step], removal.mode) : {})}
      title={title}
    >
      <span className="islot-name">{name}</span>
      {words?.word && (failed || words.kind === 'loading') ? <span className="islot-state">{t(words.word)}</span> : null}
      <em>{edit}</em>
      {bypassButton}
      {remove}
    </div>
  );
}

function GhostSlot({ variant, ghost, view, prefix = '' }: { variant: 'strip' | 'inspector'; ghost: Extract<Ghost, { kind: 'insert-add' }>; view: GhostView; prefix?: string }) {
  const base = `${prefix}${SLOT_CLASS[variant]}`;
  return (
    <div className={`${SLOT_CLASS[variant]} ghost`} data-testid={`${base}-ghost-${ghost.step}`} {...ghostAttrs(view, [ghost.step], ghost.mode)} title={ghost.name} onClick={() => view.pin(ghost.step)}>
      <span className="stepn">{String(ghost.step)}</span>
      <span className={NAME_CLASS[variant]}>{ghost.name}</span>
    </div>
  );
}

// An empty slot; its test id names the track and the position (each is a stop of its own).
// Held by the edit guard it stays a stop, disabled with the reason, and opens nothing.
function EmptySlot({ variant, id, label, onOpen, children, prefix = '' }: { variant: 'strip' | 'inspector'; id: string; label: string; onOpen: (el: HTMLElement) => void; children: ReactNode; prefix?: string }) {
  const base = `${prefix}${SLOT_CLASS[variant]}`;
  const guard = useEditGuard();
  const open = guard === null ? onOpen : () => undefined;
  return (
    <div
      className={`${SLOT_CLASS[variant]} empty`}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-haspopup="dialog"
      {...(guard !== null ? { 'aria-disabled': true, title: guard } : {})}
      data-testid={`${base}-add-${id}`}
      onClick={(event) => open(event.currentTarget)}
      onKeyDown={activate(open)}
    >
      {children}
    </div>
  );
}

interface RackProps {
  readonly client: SessionClient;
  readonly track: TrackEntity;
  readonly view: GhostView;
}

// The owner of a strip's insert rack: a track, or a bus (m5b-ui-sends-buses).
export interface RackOwner {
  readonly kind: 'track' | 'bus';
  readonly id: string;
  readonly name: string;
  readonly inserts?: readonly string[];
}

const NO_SLOT_GHOSTS: SlotGhosts = Object.freeze({ add: [], remove: [], bypass: [] });

// A strip's insert rack: strip()'s .ins. prefix goes before every test id
// (the Channel zone's strip: 'channel-'; m5b-ui-editor-channel).
export function InsertRack({ client, owner, view, prefix = '' }: { client: SessionClient; owner: RackOwner; view: GhostView; prefix?: string }) {
  const t = useT();
  const can = useCapabilities();
  const host = useInsertsHost();
  const inserts = owner.inserts ?? [];
  const slots = useSlots(client, inserts);
  const ghosts = owner.kind === 'track' ? slotGhosts(view.ghosts, owner.id) : NO_SLOT_GHOSTS;
  const buttons = buttonsListed(can);
  const target: InsertOwner = owner.kind === 'track' ? { trackId: owner.id } : { busId: owner.id };
  const open = (el: HTMLElement) => void host?.picker.open(target, { at: pickerAt(el) });
  return (
    <div className="ins" data-rack="inserts" data-part-of="inserts" role="group" aria-label={t('inserts.rack', { track: owner.name })}>
      {rows(inserts, slots, ghosts, RACK_POSITIONS).map((row, i) =>
        row.kind === 'slot' ? (
          <StripSlot key={row.slotId} slotId={row.slotId} slot={row.slot} index={row.index} owner={target} ownerName={owner.name} ghosts={ghosts} view={view} host={host} buttons={buttons} prefix={prefix} />
        ) : row.kind === 'ghost' ? (
          <GhostSlot key={`g${row.ghost.step}`} variant="strip" ghost={row.ghost} view={view} prefix={prefix} />
        ) : (
          <EmptySlot key={`e${i}`} variant="strip" id={`${owner.id}-${i}`} label={t('inserts.addTo', { track: owner.name })} onOpen={open} prefix={prefix}>
            +
          </EmptySlot>
        ),
      )}
    </div>
  );
}

// The Inspector's sec('Inserts', ...): its head with the count, every slot, then one empty slot.
export function InspectorInserts({ client, track, view }: RackProps) {
  const t = useT();
  const can = useCapabilities();
  const host = useInsertsHost();
  const inserts = track.inserts ?? [];
  const slots = useSlots(client, inserts);
  const ghosts = slotGhosts(view.ghosts, track.id);
  const buttons = buttonsListed(can);
  const target: InsertOwner = { trackId: track.id };
  const open = (el: HTMLElement) => void host?.picker.open(target, { at: pickerAt(el) });
  return (
    <div className="sec" data-part="inspector-inserts">
      <div className="sec-h">
        <Icon name="chev" small />
        {t('inspector.inserts')}
        <span>{String(inserts.length)}</span>
      </div>
      <div className="sec-b">
        {rows(inserts, slots, ghosts, 1).map((row, i) =>
          row.kind === 'slot' ? (
            <InspectorSlot key={row.slotId} slotId={row.slotId} slot={row.slot} index={row.index} owner={target} ownerName={track.name} ghosts={ghosts} view={view} host={host} buttons={buttons} />
          ) : row.kind === 'ghost' ? (
            <GhostSlot key={`g${row.ghost.step}`} variant="inspector" ghost={row.ghost} view={view} />
          ) : (
            <EmptySlot key={`e${i}`} variant="inspector" id={`${track.id}-${i}`} label={t('inserts.addTo', { track: track.name })} onOpen={open}>
              {`+ ${t('inserts.add')}`}
            </EmptySlot>
          ),
        )}
      </div>
    </div>
  );
}

// The plugin picker's state (m5b-ui-inserts-master; m5c-ui-inserts, UI
// redesign 3.4, 11.1 "Inserts and the plugin picker" D1 to D8): opened at an
// empty slot of a track or a bus (or at a loaded slot, to replace its plugin),
// it lists the installs of plugin.registry.
//
// - Phases: reading (plugin.registry asked), none (an empty registry), list,
//   checking (from the confirmation until plugin.approve answers) and failed
//   (the registry, plugin.approve, the instantiate job or the replace command
//   refused, with its code; retry repeats that step, back returns to the list).
// - Rows: with an empty search, Recently used (the recent installs the
//   registry still lists, newest first) then All plugins (every install by
//   name, the recent ones included); with a search, one list of the installs
//   whose name or file name holds it. The active row is an index into the
//   options in that order: next and prev stop at the ends, a search makes the
//   first match active.
// - Choosing an allowed install inserts it: one plugin.instantiate at the end
//   of the chain (or, replacing, one command.execute of plugin.remove and
//   plugin.insert at the old index); the picker closes, the install is
//   recorded as recent, and the new slot's editor opens when the engine lists
//   the editor methods and the plugin does not say it has none. Choosing an
//   install not yet allowed asks first (confirm); only confirm() runs
//   plugin.approve, and only while the engine lists it (canApprove); then the
//   install is inserted.
// - Each open is a session of its own: a late answer of an earlier one is dropped.
//
// Framework-free; PluginPicker.tsx renders it.

import type { PopupPosition } from '../timeline/popup';
import { failureOf, type InsertOwner, type PluginActions, type RegistryEntry } from '../model/plugin-actions';
import type { RecentPlugins } from './plugin-recent';

export type { InsertOwner } from '../model/plugin-actions';

export type PickerPhase = 'closed' | 'reading' | 'none' | 'list' | 'checking' | 'failed';

// The step a failure repeats on retry.
export type PickerStep = 'registry' | 'approve' | 'insert';

export interface PickerFailure {
  readonly code: string;
  readonly message: string;
  readonly step: PickerStep;
  // The install it concerns (null for the registry).
  readonly entry: RegistryEntry | null;
}

// The slot whose plugin a choice replaces.
export interface PickerReplace {
  readonly slotId: string;
  readonly name: string;
}

export interface PickerState {
  readonly open: boolean;
  readonly phase: PickerPhase;
  // The track the picker inserts on, or null (no picker, or a bus's).
  readonly trackId: string | null;
  // The track or bus the picker inserts on (m5b-ui-sends-buses: a bus strip's rack).
  readonly owner: InsertOwner | null;
  // null while plugin.registry is asked.
  readonly installs: readonly RegistryEntry[] | null;
  readonly query: string;
  // The active option's index.
  readonly active: number;
  // The install whose approval waits for its confirmation.
  readonly confirm: RegistryEntry | null;
  // The install plugin.approve is checking.
  readonly checking: RegistryEntry | null;
  readonly failure: PickerFailure | null;
  readonly busy: boolean;
  readonly replace: PickerReplace | null;
  // Where it opens (the slot's right edge and top).
  readonly at: PopupPosition | null;
  // The number of the slot it fills, from 1.
  readonly slot: number;
  // The slot the last choice made (to give it the focus).
  readonly inserted: string | null;
}

export type PickerGroup = 'recent' | 'all' | 'match';

export type PickerRow =
  | { readonly kind: 'head'; readonly group: 'recent' | 'all' }
  | { readonly kind: 'option'; readonly group: PickerGroup; readonly entry: RegistryEntry; readonly index: number };

const CLOSED: PickerState = Object.freeze({
  open: false,
  phase: 'closed',
  trackId: null,
  owner: null,
  installs: null,
  query: '',
  active: 0,
  confirm: null,
  checking: null,
  failure: null,
  busy: false,
  replace: null,
  at: null,
  slot: 1,
  inserted: null,
});

// The last segment of an install's path, whatever its separators.
export const fileName = (file: string) => file.split(/[\\/]/).filter(Boolean).pop() ?? file;

const byName = (a: RegistryEntry, b: RegistryEntry) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.path.localeCompare(b.path);

const NO_RECENT: RecentPlugins = { list: () => [], record: () => undefined, recentOf: () => [] };

function phaseOf(state: Omit<PickerState, 'phase'>): PickerPhase {
  if (!state.open) return 'closed';
  if (state.failure) return 'failed';
  if (state.checking) return 'checking';
  if (state.installs === null) return 'reading';
  return state.installs.length === 0 ? 'none' : 'list';
}

export interface PickerOptions {
  readonly actions: PluginActions;
  readonly recent?: RecentPlugins;
  // The engine lists plugin.open_editor and plugin.close_editor.
  readonly canEditor?: () => boolean;
  // The engine lists plugin.approve.
  readonly canApprove?: () => boolean;
}

export class PickerController {
  readonly #actions: PluginActions;
  readonly #recent: RecentPlugins;
  readonly #canEditor: () => boolean;
  readonly #canApprove: () => boolean;
  readonly #listeners = new Set<() => void>();
  #state: PickerState = CLOSED;
  #opened = 0;

  constructor(options: PickerOptions) {
    this.#actions = options.actions;
    this.#recent = options.recent ?? NO_RECENT;
    this.#canEditor = options.canEditor ?? (() => true);
    this.#canApprove = options.canApprove ?? (() => true);
  }

  getSnapshot = (): PickerState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // The rows the list shows, heads included.
  rows(): PickerRow[] {
    const installs = [...(this.#state.installs ?? [])].sort(byName);
    const query = this.#state.query.trim().toLowerCase();
    const out: PickerRow[] = [];
    let index = 0;
    if (query !== '') {
      for (const entry of installs) {
        if (entry.name.toLowerCase().includes(query) || fileName(entry.path).toLowerCase().includes(query)) out.push({ kind: 'option', group: 'match', entry, index: index++ });
      }
      return out;
    }
    const recent = this.#recent.recentOf(installs);
    if (recent.length > 0) {
      out.push({ kind: 'head', group: 'recent' });
      for (const entry of recent) out.push({ kind: 'option', group: 'recent', entry, index: index++ });
    }
    if (installs.length > 0) {
      out.push({ kind: 'head', group: 'all' });
      for (const entry of installs) out.push({ kind: 'option', group: 'all', entry, index: index++ });
    }
    return out;
  }

  // The options in order (an install in both groups is two options).
  options(): RegistryEntry[] {
    return this.rows().flatMap((row) => (row.kind === 'option' ? [row.entry] : []));
  }

  // Opens at a track's or a bus's slot (a track id is a track's), or at a
  // loaded slot to replace its plugin.
  async open(target: string | InsertOwner, options: { readonly at?: PopupPosition; readonly replace?: { readonly slotId: string } } = {}): Promise<void> {
    const owner: InsertOwner = typeof target === 'string' ? { trackId: target } : target;
    const session = ++this.#opened;
    const chain = this.#actions.chain(owner);
    const replaced = options.replace ? { slotId: options.replace.slotId, name: this.#actions.slot(options.replace.slotId)?.name ?? options.replace.slotId } : null;
    const slot = replaced ? Math.max(0, chain.indexOf(replaced.slotId)) + 1 : chain.length + 1;
    this.#set({ ...CLOSED, open: true, owner, trackId: 'trackId' in owner ? owner.trackId : null, replace: replaced, at: options.at ?? null, slot });
    await this.#load(session);
  }

  close(): void {
    this.#opened += 1;
    const inserted = this.#state.inserted;
    this.#set({ ...CLOSED, inserted });
  }

  search(query: string): void {
    if (!this.#state.open) return;
    this.#set({ ...this.#state, query, active: 0 });
  }

  next(): void {
    this.#move(1);
  }

  prev(): void {
    this.#move(-1);
  }

  setActive(index: number): void {
    if (!this.#state.open) return;
    const last = this.options().length - 1;
    const active = Math.max(0, Math.min(index, last));
    if (active !== this.#state.active) this.#set({ ...this.#state, active });
  }

  chooseActive(): Promise<boolean> {
    const entry = this.options()[this.#state.active];
    return entry ? this.choose(entry) : Promise.resolve(false);
  }

  // An allowed install is inserted; one not yet allowed asks first.
  async choose(entry: RegistryEntry): Promise<boolean> {
    const state = this.#state;
    if (!state.open || state.owner === null || state.busy || state.checking !== null || state.failure !== null) return false;
    if (!entry.approved) {
      this.#set({ ...state, confirm: entry });
      return false;
    }
    return this.#insert(entry, this.#opened);
  }

  // The question answered No.
  cancel(): void {
    if (this.#state.confirm === null) return;
    this.#set({ ...this.#state, confirm: null });
  }

  // The question answered Yes: plugin.approve (while the engine lists it), then the insert.
  async confirm(): Promise<boolean> {
    const entry = this.#state.confirm;
    if (!entry || !this.#state.open) return false;
    if (!this.#canApprove()) {
      this.#set({ ...this.#state, confirm: null });
      return false;
    }
    return this.#approve(entry, this.#opened);
  }

  // Repeats the step that failed.
  async retry(): Promise<void> {
    const failure = this.#state.failure;
    if (!failure || !this.#state.open) return;
    const session = this.#opened;
    if (failure.step === 'registry') {
      this.#set({ ...this.#state, failure: null, installs: null });
      await this.#load(session);
    } else if (failure.step === 'approve' && failure.entry) {
      if (!this.#canApprove()) return;
      this.#set({ ...this.#state, failure: null });
      await this.#approve(failure.entry, session);
    } else if (failure.entry) {
      this.#set({ ...this.#state, failure: null });
      await this.#insert(failure.entry, session);
    }
  }

  // From a failure back to the list.
  back(): void {
    const failure = this.#state.failure;
    if (!failure || failure.step === 'registry') return;
    this.#set({ ...this.#state, failure: null, busy: false });
  }

  async #approve(entry: RegistryEntry, session: number): Promise<boolean> {
    this.#set({ ...this.#state, confirm: null, checking: entry, failure: null });
    let allowed: RegistryEntry;
    try {
      allowed = await this.#actions.approve(entry);
    } catch (error) {
      if (session === this.#opened) this.#set({ ...this.#state, checking: null, failure: { ...failureOf(error), step: 'approve', entry } });
      return false;
    }
    if (session !== this.#opened) return false;
    const approved: RegistryEntry = Object.freeze({ ...entry, ...allowed, approved: true });
    const installs = (this.#state.installs ?? []).map((e) => (e.format === entry.format && e.path === entry.path ? approved : e));
    this.#set({ ...this.#state, installs, checking: null });
    return this.#insert(approved, session);
  }

  async #insert(entry: RegistryEntry, session: number): Promise<boolean> {
    const { owner, replace } = this.#state;
    if (owner === null) return false;
    this.#set({ ...this.#state, busy: true, failure: null });
    let slotId: string;
    let editor = true;
    try {
      if (replace) {
        slotId = await this.#actions.replace(replace.slotId, entry);
      } else {
        const made = await this.#actions.instantiate(owner, entry);
        slotId = made.slotId;
        editor = made.capabilities?.editor !== false;
      }
    } catch (error) {
      if (session === this.#opened) this.#set({ ...this.#state, busy: false, failure: { ...failureOf(error), step: 'insert', entry } });
      return false;
    }
    this.#recent.record(entry);
    if (session === this.#opened) {
      this.#set({ ...this.#state, inserted: slotId });
      this.close();
    }
    if (editor && this.#canEditor()) await this.#actions.openEditorQuiet(slotId);
    return true;
  }

  #move(step: 1 | -1): void {
    if (!this.#state.open) return;
    this.setActive(this.#state.active + step);
  }

  async #load(session: number): Promise<void> {
    try {
      const installs = await this.#actions.registry();
      if (session === this.#opened) this.#set({ ...this.#state, installs, busy: false });
    } catch (error) {
      if (session === this.#opened) this.#set({ ...this.#state, busy: false, failure: { ...failureOf(error), step: 'registry', entry: null } });
    }
  }

  #set(state: Omit<PickerState, 'phase'> & { phase?: PickerPhase }): void {
    this.#state = Object.freeze({ ...state, phase: phaseOf(state) });
    for (const listener of [...this.#listeners]) listener();
  }
}

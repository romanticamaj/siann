// The insert rack's pure logic (m5b-ui-inserts-master; UI redesign 3.4, 3.0).
//
// The rack row of a strip holds two slots, as the mockup draws it
// (--strip-inserts-h, --insert-slot-h): with fewer than two inserts the
// remaining positions are empty slots (the mockup's .slot.empty); with two or
// more the rack lists every slot in signal order followed by one empty slot,
// and scrolls inside its row. The Inspector's Inserts section lists every slot
// without a limit, then one empty slot. Every empty slot inserts at the end of
// the chain.
//
// The capability rule (3.0): the racks, the rack switch, the picker and the
// Inspector's section exist only when engine.capabilities lists
// features.plugins and the methods plugin.instantiate and plugin.registry;
// each control of a slot needs its own command or methods.

import type { MessageKey } from '../i18n/en';
import { currentPlatform, keyOf, type Platform } from '../keys/chord-label';
import type { CapabilitySelector } from '../model/capabilities';
import { pluginOf, type EngineStatus } from '../model/engine-status';

export type RackRow = { readonly kind: 'slot'; readonly slotId: string } | { readonly kind: 'empty' };

// The positions of a strip's rack row.
export const RACK_POSITIONS = 2;

const EMPTY: RackRow = Object.freeze({ kind: 'empty' });
const slotRow = (slotId: string): RackRow => ({ kind: 'slot', slotId });

export function rackRows(inserts: readonly string[] | undefined): RackRow[] {
  const slots = (inserts ?? []).map(slotRow);
  if (slots.length >= RACK_POSITIONS) return [...slots, EMPTY];
  return [...slots, ...Array.from({ length: RACK_POSITIONS - slots.length }, () => EMPTY)];
}

export function inspectorRows(inserts: readonly string[] | undefined): RackRow[] {
  return [...(inserts ?? []).map(slotRow), EMPTY];
}

// Where an empty slot inserts: the end of the chain.
export function insertIndex(inserts: readonly string[] | undefined): number {
  return inserts?.length ?? 0;
}

export interface SlotState {
  // running or missing as engine.status reports it; unknown without a row.
  readonly state: string;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export function slotState(status: EngineStatus | null, slotId: string): SlotState {
  const row = pluginOf(status, slotId);
  if (!row) return { state: 'unknown', error: null };
  return { state: row.state || 'unknown', error: row.error };
}

// The one capability gate of the insert racks.
export function pluginsListed(can: CapabilitySelector): boolean {
  return can.feature('plugins') && can.has('plugin.instantiate') && can.has('plugin.registry');
}

export interface SlotButtons {
  readonly bypass: boolean;
  readonly edit: boolean;
  readonly remove: boolean;
  // The picker's Allow (plugin.approve).
  readonly approve: boolean;
}

export function buttonsListed(can: CapabilitySelector): SlotButtons {
  return {
    bypass: can.command('plugin.set_bypass'),
    edit: can.has('plugin.open_editor') && can.has('plugin.close_editor'),
    remove: can.command('plugin.remove'),
    approve: can.has('plugin.approve'),
  };
}

// ---- m5c-ui-inserts (UI redesign 11.1, "Inserts and the plugin picker", D6, D9).

// Replace plugin… and Use another plugin…: one command.execute of
// plugin.remove and plugin.insert, chosen in the picker.
export function replaceListed(can: CapabilitySelector): boolean {
  return pluginsListed(can) && can.command('plugin.remove') && can.command('plugin.insert');
}

export type SlotWordsKind = 'missing' | 'notAllowed' | 'failed' | 'loading' | 'defaults';

// What a slot says of engine.status plugins[]: the word on the slot (none for
// a running slot whose saved state was not found), the bold line and the
// sentence of its menu and description, and the engine's code.
export interface SlotWords {
  readonly kind: SlotWordsKind;
  readonly code: string;
  readonly word: MessageKey | null;
  readonly line: MessageKey | null;
  readonly body: MessageKey | null;
}

const WORDS: Readonly<Record<SlotWordsKind, Omit<SlotWords, 'kind' | 'code'>>> = {
  missing: { word: 'inserts.word.missing', line: 'inserts.line.missing', body: 'inserts.body.missing' },
  notAllowed: { word: 'inserts.word.notAllowed', line: 'inserts.line.notAllowed', body: 'inserts.body.notAllowed' },
  failed: { word: 'inserts.word.failed', line: 'inserts.line.failed', body: 'inserts.body.failed' },
  loading: { word: 'inserts.word.loading', line: null, body: null },
  defaults: { word: null, line: null, body: 'inserts.body.defaults' },
};

function wordsKind(state: string, code: string): SlotWordsKind | null {
  if (state === 'missing') {
    if (code === 'plugin_not_approved') return 'notAllowed';
    if (code === 'plugin_not_registered' || code === 'plugin_not_found') return 'missing';
    if (code === 'plugin_missing') return 'loading';
    return 'failed';
  }
  return code === 'state_missing' ? 'defaults' : null;
}

export function slotWords(status: EngineStatus | null, slotId: string): SlotWords | null {
  const row = pluginOf(status, slotId);
  if (!row) return null;
  const code = row.error?.code ?? '';
  const kind = wordsKind(row.state, code);
  if (kind === null) return null;
  const words = WORDS[kind];
  // A library that did not load says why in the picker's words (D8).
  const body = kind === 'failed' && code === 'plugin_load_failed' ? 'inserts.body.loadFailed' : words.body;
  return { kind, code, ...words, body };
}

export type InsertMenuHint = { readonly kind: 'text'; readonly label: MessageKey } | { readonly kind: 'key'; readonly text: string };

export type InsertMenuId = 'editor' | 'bypass' | 'replace' | 'remove';

export interface InsertMenuItem {
  readonly id: InsertMenuId;
  readonly label: MessageKey;
  // Items of one group stand together; a line separates the groups.
  readonly group: number;
  readonly role: 'menuitem' | 'menuitemcheckbox';
  readonly checked?: boolean;
  readonly disabled: boolean;
  readonly hint: InsertMenuHint | null;
}

// A loaded slot's menu (inserts-a): Open or Close editor, Bypass | Replace
// plugin…, Remove, each only with its command or methods (3.0). The edit
// guard holds bypass, Replace and Remove; the editor is no revision and stays.
export function insertMenuItems(slot: { readonly bypass: boolean; readonly editorOpen: boolean }, can: CapabilitySelector, state: { readonly guarded: boolean }, platform: Platform = currentPlatform()): InsertMenuItem[] {
  const buttons = buttonsListed(can);
  const held = state.guarded;
  const items: InsertMenuItem[] = [];
  if (buttons.edit) items.push({ id: 'editor', label: slot.editorOpen ? 'inserts.menu.closeEditor' : 'inserts.menu.openEditor', group: 0, role: 'menuitem', disabled: false, hint: { kind: 'text', label: 'inserts.menu.editorHint' } });
  if (buttons.bypass) items.push({ id: 'bypass', label: 'inserts.menu.bypass', group: 0, role: 'menuitemcheckbox', checked: slot.bypass, disabled: held, hint: { kind: 'text', label: 'inserts.menu.bypassHint' } });
  if (replaceListed(can)) items.push({ id: 'replace', label: 'inserts.menu.replace', group: 1, role: 'menuitem', disabled: held, hint: null });
  if (buttons.remove) items.push({ id: 'remove', label: 'inserts.menu.remove', group: 1, role: 'menuitem', disabled: held, hint: { kind: 'key', text: keyOf('edit.delete', platform) } });
  return items;
}

export type StateMenuId = 'another' | 'allow' | 'removeSlot';

export interface StateMenuItem {
  readonly id: StateMenuId;
  readonly label: MessageKey;
  readonly disabled: boolean;
}

// The menu of a slot that did not load (inserts-states 5 and 6): Use another
// plugin… (a replace), Allow… (a slot not allowed yet, when a registered
// install matches it and the engine lists plugin.approve: no revision, so the
// guard leaves it), Remove this slot.
export function stateMenuItems(kind: SlotWordsKind, can: CapabilitySelector, state: { readonly guarded: boolean; readonly allowable: boolean }): StateMenuItem[] {
  const items: StateMenuItem[] = [];
  if (replaceListed(can)) items.push({ id: 'another', label: 'inserts.menu.another', disabled: state.guarded });
  if (kind === 'notAllowed' && state.allowable && can.has('plugin.approve')) items.push({ id: 'allow', label: 'inserts.menu.allow', disabled: false });
  if (can.command('plugin.remove')) items.push({ id: 'removeSlot', label: 'inserts.menu.removeSlot', disabled: state.guarded });
  return items;
}

// Allow… and the allowed line of a slot not allowed yet (D10), from the
// registered install that matches it, read when its menu opens: Allow… while
// the install is not approved, the line once it is. Every slot of that
// install agrees (the strip's, the Channel zone's, after a remount or a
// reload), not only the one where Allow… was answered.
export function allowState(install: { readonly approved: boolean } | null): { readonly allowable: boolean; readonly allowed: boolean } {
  return { allowable: install !== null && !install.approved, allowed: install !== null && install.approved };
}

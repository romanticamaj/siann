// The send menus' models (m5c-ui-sends; UI redesign 3.4, 11.1; the UX
// review's mix-ai mockup, sends-a and dialogs). Framework-free.
//
// - addSendItems: the empty send slot's menu, the buses in busOrder, then,
//   last, "Add bus and send" (one bus.add and one send.add) when the engine
//   lists bus.add; with no bus that item is the only one. A send goes from a
//   track and can never loop, so every bus is offered. An empty list (no bus
//   and no bus.add) leaves the slot aria-disabled with sends.noBus.
// - sendMenuItems: a send's menu, on | post-fader, pre-fader | set to 0 dB,
//   type the level | remove, each with the hint the mockup writes (the dot,
//   the modifier of a Ctrl-click, a double-click, the Delete key), the keys
//   written by keys/chord-label.ts. The edit guard holds the commands (on,
//   post, pre, remove); 0 dB and typing are gestures on the send's level,
//   as the slot's Ctrl-click and double-click are, and stay.
// - runSendMenuItem: what an item does.
// - sendValueText: the value a send slot shows, sends-a's format.

import type { MessageKey } from '../i18n/en';
import { currentPlatform, formatModifier, keyOf, type Platform } from '../keys/chord-label';
import type { CapabilitySelector } from '../model/capabilities';
import type { BusEntity, SendEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import type { TimelineCommand } from '../timeline/commands';
import { removeSendCommand, sendEnabledCommand, sendPreCommand } from './bus-commands';
import { busesListed } from './routing';
import { MINUS_INFINITY_MILLI_DB } from './taper';
import { commitValue, type ValueGestures } from './value-gesture';

export type AddSendItem = { readonly kind: 'bus'; readonly busId: string; readonly name: string } | { readonly kind: 'addBus' };

export function addSendItems(snapshot: Snapshot, can: CapabilitySelector): AddSendItem[] {
  const buses: AddSendItem[] = snapshot.busOrder
    .map((id) => snapshot.entities[`bus:${id}`] as BusEntity | undefined)
    .filter((bus): bus is BusEntity => bus !== undefined)
    .map((bus) => ({ kind: 'bus', busId: bus.id, name: bus.name }));
  return busesListed(can) && can.command('bus.add') ? [...buses, { kind: 'addBus' }] : buses;
}

export type SendMenuId = 'on' | 'post' | 'pre' | 'zero' | 'type' | 'remove';

export type SendMenuHint =
  | { readonly kind: 'text'; readonly label: MessageKey; readonly params?: Readonly<Record<string, string>> }
  | { readonly kind: 'key'; readonly text: string };

export interface SendMenuItem {
  readonly id: SendMenuId;
  readonly label: MessageKey;
  // Items of one group stand together; a line separates the groups.
  readonly group: number;
  readonly role: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio';
  // A checkbox or radio item's state; absent for an action.
  readonly checked?: boolean;
  readonly disabled: boolean;
  readonly hint: SendMenuHint | null;
}

export function sendMenuItems(send: Pick<SendEntity, 'enabled' | 'pre'>, state: { readonly guarded: boolean }, platform: Platform = currentPlatform()): SendMenuItem[] {
  const held = state.guarded;
  const pre = send.pre === true;
  return [
    { id: 'on', label: 'send.menu.on', group: 0, role: 'menuitemcheckbox', checked: send.enabled !== false, disabled: held, hint: { kind: 'text', label: 'send.menu.onHint' } },
    { id: 'post', label: 'send.menu.post', group: 1, role: 'menuitemradio', checked: !pre, disabled: held, hint: null },
    { id: 'pre', label: 'send.menu.pre', group: 1, role: 'menuitemradio', checked: pre, disabled: held, hint: null },
    { id: 'zero', label: 'send.menu.zero', group: 2, role: 'menuitem', disabled: false, hint: { kind: 'text', label: 'send.menu.zeroHint', params: { key: formatModifier('Mod', platform) } } },
    { id: 'type', label: 'send.menu.type', group: 2, role: 'menuitem', disabled: false, hint: { kind: 'text', label: 'send.menu.typeHint' } },
    { id: 'remove', label: 'send.menu.remove', group: 3, role: 'menuitem', disabled: held, hint: { kind: 'key', text: keyOf('edit.delete', platform) } },
  ];
}

export interface SendMenuDeps {
  readonly snapshot: () => Snapshot | null;
  readonly execute: (command: TimelineCommand) => void;
  readonly gestures: ValueGestures;
  // Opens the slot's typed value.
  readonly type: () => void;
}

export function runSendMenuItem(id: SendMenuId, sendId: string, deps: SendMenuDeps): void {
  if (id === 'zero') {
    commitValue(deps.gestures, `send:${sendId}`, 'gain', 0, 'levelMilliDb');
    return;
  }
  if (id === 'type') {
    deps.type();
    return;
  }
  const snapshot = deps.snapshot();
  if (!snapshot) return;
  const send = snapshot.entities[`send:${sendId}`] as SendEntity | undefined;
  if (!send) return;
  const command =
    id === 'on' ? sendEnabledCommand(snapshot, sendId, send.enabled === false) : id === 'remove' ? removeSendCommand(snapshot, sendId) : sendPreCommand(snapshot, sendId, id === 'pre');
  if (command) deps.execute(command);
}

// A send's level as its slot shows it (sends-a's fmtS): one decimal below
// 10 dB, whole dB from there, -inf at the minimum: 0.0, -6.0, -12, +3.5.
// whole: the value written whole, as the Channel zone's and the Inspector's
// wider slots show it (UI redesign 11.1 (b), (h); channel-a and inspector-a:
// "−12.0 dB"): one decimal at every level and the unit
// (m5c-ui-channel-inspector).
export function sendValueText(milliDb: number, whole = false): string {
  const unit = whole ? ' dB' : '';
  if (milliDb === MINUS_INFINITY_MILLI_DB) return `-inf${unit}`;
  const tenths = Math.round(Math.abs(milliDb) / 100);
  if (tenths === 0) return `0.0${unit}`;
  const sign = milliDb > 0 ? '+' : '-';
  return tenths >= 100 && !whole ? `${sign}${Math.round(tenths / 10)}` : `${sign}${(tenths / 10).toFixed(1)}${unit}`;
}

// What a track header's menu offers (m5c-ui-add-track; UI redesign 11.1):
// what works today, each item with its command's key from the preset, absent
// when engine.capabilities lacks a command it sends. Moving a track and its
// colour need the engine, and splitting by channel is not planned: none of
// them is an item. While a proposal is heard the edit guard disables the
// items that edit; showing the automation lanes is a view. Framework-free.

import type { MessageKey } from '../i18n/en';
import { currentPlatform, keyOf, type Platform } from '../keys/chord-label';
import { automationGates } from '../model/automation';
import type { CapabilitySelector } from '../model/capabilities';

export type TrackMenuId = 'rename' | 'addBelow' | 'duplicate' | 'automation' | 'remove';

export interface TrackMenuItem {
  readonly id: TrackMenuId;
  readonly label: MessageKey;
  // The key, written for the platform; '' without one.
  readonly key: string;
  // Items of one group stand together; a line separates the groups.
  readonly group: number;
  readonly disabled: boolean;
  // A view that is on or off; absent for an action.
  readonly checked?: boolean;
}

// What a duplicate of any track can need (its other settings exist only where the engine has them).
const DUPLICATE_COMMANDS = ['track.add', 'clip.place', 'track.set_gain', 'track.set_pan', 'track.set_mute', 'track.set_solo'];

export const canDuplicate = (can: CapabilitySelector): boolean => DUPLICATE_COMMANDS.every((op) => can.command(op));

export function trackMenuItems(can: CapabilitySelector, state: { readonly lanesOpen: boolean; readonly guarded: boolean }, platform: Platform = currentPlatform()): TrackMenuItem[] {
  const edit = { disabled: state.guarded };
  const items: Array<TrackMenuItem | false> = [
    can.command('track.rename') && { id: 'rename', label: 'trackMenu.rename', key: keyOf('track.rename', platform), group: 0, ...edit },
    can.command('track.add') && { id: 'addBelow', label: 'trackMenu.addBelow', key: keyOf('track.add', platform), group: 0, ...edit },
    canDuplicate(can) && { id: 'duplicate', label: 'trackMenu.duplicate', key: keyOf('track.duplicate', platform), group: 0, ...edit },
    automationGates(can).lanes && { id: 'automation', label: 'trackMenu.automation', key: '', group: 1, disabled: false, checked: state.lanesOpen },
    can.command('track.remove') && { id: 'remove', label: 'trackMenu.remove', key: keyOf('track.removeSelected', platform), group: 2, ...edit },
  ];
  return items.filter((item): item is TrackMenuItem => item !== false);
}

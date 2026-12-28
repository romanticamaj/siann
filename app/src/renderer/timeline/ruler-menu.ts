// The ruler's menu (m5c-ui-toolbar-ruler; UI redesign 11.1, "The ruler's
// menu"; ruler-markers' contextmenu): a header with the position under the
// pointer in the ruler's form, then Move cursor here, Set left locator here
// (Ctrl-click, TOOL_MODIFIERS.constrain, as on the ruler) and Set right
// locator here (Alt-click), a separator, Add marker here. An item whose engine
// method is missing is absent; a locator item that would not leave left <
// right, or the left one without locators, is disabled with its reason; Add
// marker is held by the edit guard (the locators and the cursor are not).
// Each item builds one request or one command list at the snapshot's
// revision. Pure.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import { formatModifier, type Platform } from '../keys/chord-label';
import { TOOL_MODIFIERS, type ModifierKey } from '../keys/tool-modifiers';
import type { TempoPoint } from '../model/document';
import type { Snapshot } from '../model/read-model';
import type { TimelineCommand } from './commands';
import type { LocatorRange } from './locators';
import { TICKS_PER_BAR, TICKS_PER_QUARTER, TICKS_PER_SIXTEENTH, framesToTicks, ticksToFrames } from './musical-time';

// The ruler's gestures (locators.ts, the canvas): Ctrl-click the left
// locator, Alt-click the right one.
export const LEFT_LOCATOR_MODIFIER: ModifierKey = TOOL_MODIFIERS.constrain;
export const RIGHT_LOCATOR_MODIFIER: ModifierKey = 'Alt';

export type RulerMenuId = 'locate' | 'left' | 'right' | 'marker';

export interface RulerMenuInput {
  readonly frame: bigint;
  readonly locators: LocatorRange | null;
  readonly tempo: readonly TempoPoint[];
  readonly sampleRate: number;
  // What the engine lists: the marker track, the locators, transport.locate.
  readonly gates: { readonly markers: boolean; readonly locators: boolean; readonly locate: boolean };
  // The edit guard's reason, or null.
  readonly guard: string | null;
}

export interface MenuItem<Id extends string> {
  readonly id: Id;
  readonly label: MessageKey;
  readonly key: string;
  readonly disabled: boolean;
  readonly reason: string | null;
  // Items of one group stand together; a separator between groups.
  readonly group: number;
  // m5c-ui-clips-automation (the event display's menus, the lane menus, W's
  // menu): a radio or a checkbox item, checked or not (.mi.chk); a heading
  // (.mh) before the item; a text in place of the label's (a parameter's or a
  // title's own name); a sentence in a <small> after it; a test id in place
  // of the menu's own.
  readonly role?: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox';
  readonly checked?: boolean;
  readonly head?: string;
  readonly text?: string;
  readonly hint?: string;
  readonly testid?: string;
}

export type RulerMenuAction =
  | { readonly kind: 'locate'; readonly frame: bigint }
  | { readonly kind: 'locators'; readonly range: LocatorRange; readonly command: TimelineCommand }
  | { readonly kind: 'execute'; readonly command: TimelineCommand };

// A frame in the ruler's form, rounded down to the sixteenth: 9, 9.2, 9.2.3.
export function rulerPosition(frame: bigint, tempo: readonly TempoPoint[], sampleRate: number): string {
  // framesToTicks rounds to the nearest tick: step back one when that lies past the frame.
  const at = Number(frame < 0n ? 0n : frame);
  const nearest = framesToTicks(at, tempo, sampleRate);
  const ticks = Math.max(0, ticksToFrames(nearest, tempo, sampleRate) > at ? nearest - 1 : nearest);
  const bar = Math.floor(ticks / TICKS_PER_BAR) + 1;
  const inBar = ticks % TICKS_PER_BAR;
  const beat = Math.floor(inBar / TICKS_PER_QUARTER) + 1;
  const sixteenth = Math.floor((inBar % TICKS_PER_QUARTER) / TICKS_PER_SIXTEENTH) + 1;
  if (sixteenth > 1) return `${bar}.${beat}.${sixteenth}`;
  return beat > 1 ? `${bar}.${beat}` : String(bar);
}

export function rulerMenuHeader(input: RulerMenuInput, t: T): string {
  return t('rulerMenu.position', { position: rulerPosition(input.frame, input.tempo, input.sampleRate) });
}

function reasonOf(id: RulerMenuId, input: RulerMenuInput, t: T): string | null {
  const range = input.locators;
  if (id === 'left') {
    if (!range) return t('rulerMenu.noLocators');
    return input.frame >= range.right ? t('rulerMenu.leftAfterRight') : null;
  }
  if (id === 'right') return input.frame <= (range ? range.left : 0n) ? t('rulerMenu.rightBeforeLeft') : null;
  if (id === 'marker') return input.guard;
  return null;
}

export function rulerMenuItems(input: RulerMenuInput, t: T, platform: Platform): MenuItem<RulerMenuId>[] {
  const click = (modifier: ModifierKey) => t('rulerMenu.click', { key: formatModifier(modifier, platform) });
  const rows: Array<[RulerMenuId, MessageKey, string, boolean, number]> = [
    ['locate', 'rulerMenu.locate', '', input.gates.locate, 0],
    ['left', 'rulerMenu.left', click(LEFT_LOCATOR_MODIFIER), input.gates.locators, 0],
    ['right', 'rulerMenu.right', click(RIGHT_LOCATOR_MODIFIER), input.gates.locators, 0],
    ['marker', 'rulerMenu.marker', '', input.gates.markers, 1],
  ];
  return rows
    .filter(([, , , shown]) => shown)
    .map(([id, label, key, , group]) => {
      const reason = reasonOf(id, input, t);
      return { id, label, key, disabled: reason !== null, reason, group };
    });
}

// What an item does: null when it is absent or disabled.
export function rulerMenuAction(id: RulerMenuId, input: RulerMenuInput, snapshot: Snapshot, markerId: string): RulerMenuAction | null {
  const t: T = ((key: string) => key) as T;
  const item = rulerMenuItems(input, t, 'other').find((x) => x.id === id);
  if (!item || item.disabled) return null;
  const frame = input.frame < 0n ? 0n : input.frame;
  if (id === 'locate') return { kind: 'locate', frame };
  if (id === 'marker') return { kind: 'execute', command: { expectedRevision: snapshot.revision, commands: [{ op: 'marker.add', markerId, position: frame.toString() }] } };
  const range: LocatorRange = id === 'left' ? { left: frame, right: input.locators!.right } : { left: input.locators?.left ?? 0n, right: frame };
  return {
    kind: 'locators',
    range,
    command: { expectedRevision: snapshot.revision, commands: [{ op: 'session.set_locators', left: range.left.toString(), right: range.right.toString() }] },
  };
}

// A press on a MixConsole strip (m5c-ui-mixconsole; UI redesign 3.4, 11.1
// "MixConsole strips"): on the strip's name tag or its blank area it selects
// the strip's track as a press on its header does, with the track list's
// modifiers (Shift extends, Ctrl or Cmd toggles); on a control it is the
// control's: a button, a field, the fader, the knob, a slot of a rack. A bus
// strip selects its bus by the same rule (BusStrip.tsx). Only the primary
// button selects. The name tag is the mockup's button (button.nametag,
// data-act="sel"), kept a div with role=button because the bus's rename field
// stands inside it: it takes the focus, Enter or Space on it selects by the
// same modifiers, and aria-pressed says the strip is selected (a group has no
// aria-selected).

import type { TrackSelectMode } from '../timeline/selection';

export const STRIP_CONTROLS = 'button, select, input, [role="slider"], [role="button"]:not(.nametag), dialog, .ftrack, svg.knob, .slot';

export interface StripPress {
  readonly target: unknown;
  readonly button: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

// The selection mode of a press on a track strip, or null when the press is a control's.
export function stripPressMode(event: StripPress): TrackSelectMode | null {
  if (event.button !== 0) return null;
  const target = event.target as { closest?: (selectors: string) => unknown } | null;
  if (target && typeof target.closest === 'function' && target.closest(STRIP_CONTROLS)) return null;
  return event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace';
}

export interface StripKey {
  readonly key: string;
  readonly target: unknown;
  readonly currentTarget: unknown;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

// The selection mode of a key on the focused name tag, or null: Enter or
// Space on the tag itself, not in a field inside it.
export function stripKeyMode(event: StripKey): TrackSelectMode | null {
  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return null;
  return event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace';
}

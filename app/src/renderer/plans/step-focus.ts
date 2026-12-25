// The keyboard path of plans-a (m5c-ui-plans; UI redesign 11.1, "Keys"):
// Alt+Down / Alt+Up with the right zone focused move to a step, locate it and
// put the focus on it; Space ticks the focused step.
//
// The focus goes to the step's tick (button.cb), so Space reaches the step
// itself: StepRow's tick handles Space (ticksOnKey) and prevents the key's
// default, and the Shell's window listener skips an event whose default was
// prevented, so the window's Space (transport.toggle) does not also run and
// the button does not click a second time on keyup. Space is not a
// right-zone binding: anywhere else in the zone it still plays. When the
// tick cannot change now (the plan is heard: the tick is disabled; or the
// plan cannot be ticked: no tick) the focus goes to the step's target button,
// which the zone's other keys still reach.

export interface StepKey {
  readonly code: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

// Space alone ticks the focused step.
export function ticksOnKey(event: StepKey): boolean {
  return event.code === 'Space' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

interface Focusable {
  focus(): void;
}
interface StepRowElement {
  querySelector(selector: string): Focusable | null;
}
export interface StepList {
  querySelectorAll(selector: string): ArrayLike<StepRowElement>;
}

// The step rows of the card (PlanCard's [data-part=plan-steps] list).
const ROWS = '[data-part="plan-steps"] > [data-part-item="plan-step"]';

// Puts the focus on step `index` (0-based) of the card in `root`: its tick,
// or its target button when the tick cannot change now. False when there is
// no such step.
export function focusStep(root: StepList | null, index: number): boolean {
  const row = root?.querySelectorAll(ROWS)[index];
  const target = row ? (row.querySelector('button.cb:not(:disabled)') ?? row.querySelector('button.go')) : null;
  if (!target) return false;
  target.focus();
  return true;
}

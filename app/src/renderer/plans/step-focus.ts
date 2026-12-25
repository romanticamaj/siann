// The keyboard path of plans-a (m5c-ui-plans; UI redesign 11.1, "Keys"): not
// built yet (the tests come first).

export interface StepKey {
  readonly code: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

export function ticksOnKey(_event: StepKey): boolean {
  return false;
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

export function focusStep(_root: StepList | null, _index: number): boolean {
  return false;
}

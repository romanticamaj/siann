// The fader's dB scale (m5c-ui-mixconsole; UI redesign 11.1 "MixConsole
// strips", the mix-ai mockup's mixconsole-a): +6, 0, -6, -12, -24, -40, -60,
// signed as the app's dB values are, each at its position on the fader taper
// (4.5 C7, taper.ts). A label is left out when it would come nearer than its
// own height (SCALE_LABEL_PX, the scale's --fs-micro) to a neighbour that
// stays; -40, then -6, then -24 can leave, and +6, 0, -12 and -60 always stay.
// The strips draw every label and shell.css hides them with a container query
// on the scale's height, at the travels this function drops them at (the
// unit test holds the two together); scaleLabels(travel) is the rule.

import { milliDbToPosition } from './taper';

export const SCALE_LABEL_PX = 10;

export interface ScaleLabel {
  readonly db: number;
  readonly text: string;
  // On the travel: 0 at the bottom, 1 at the top.
  readonly position: number;
}

const STEPS: readonly number[] = [6, 0, -6, -12, -24, -40, -60];
// The labels that may leave, in the order they do.
const LEAVING: readonly number[] = [-40, -6, -24];

const label = (db: number): ScaleLabel => ({ db, text: db > 0 ? `+${db}` : String(db), position: milliDbToPosition(db * 1000) });

export const SCALE_LABELS: readonly ScaleLabel[] = Object.freeze(STEPS.map(label));

// The labels kept on a travel of `travel` px, top to bottom.
export function scaleLabels(travel: number): ScaleLabel[] {
  let kept = [...SCALE_LABELS];
  for (const db of LEAVING) {
    const at = kept.findIndex((l) => l.db === db);
    const self = kept[at]!;
    const gaps = [kept[at - 1], kept[at + 1]].filter((l): l is ScaleLabel => l !== undefined).map((l) => Math.abs(l.position - self.position) * travel);
    if (Math.min(...gaps) < SCALE_LABEL_PX) kept = kept.filter((l) => l.db !== db);
  }
  return kept;
}

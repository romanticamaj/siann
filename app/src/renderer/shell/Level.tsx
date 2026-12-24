// A level bar (m5c-ui-io-names; the UX review's audio-setup .lvl): the
// mockup's `span.lvl > i, u` (one channel, the bar and its hold tick) or
// `span.lvl.two > i, i` (a pair). Rendered once; level-bars.ts writes its
// widths from the meter store. A bar without a ref is idle (no bar).

import { useLevelRef } from './level-bars';

export interface LevelProps {
  // The meter it reads (device_input:<n>, input:<trackId>, master), or null.
  readonly meter: string | null;
  readonly two?: boolean;
  // A pair of mono entries (device_input:<n+1> of a stereo input): the
  // second bar's meter; `meter` is then the first channel's.
  readonly pair?: string | null;
  readonly className?: string;
  readonly testId?: string;
  // The figure beside it, written with it (the Inspector's level row).
  readonly figure?: (root: HTMLElement) => HTMLElement | null;
}

export function Level({ meter, two = false, pair = null, className, testId, figure }: LevelProps) {
  const ref = useLevelRef(meter, figure, meter === null ? null : pair);
  const names = ['lvl', ...(two ? ['two'] : []), ...(className ? [className] : []), ...(meter === null ? ['idle'] : [])].join(' ');
  return (
    <span ref={ref} className={names} {...(meter !== null ? { 'data-ref': meter } : {})} {...(meter !== null && pair !== null ? { 'data-pair': pair } : {})} {...(testId ? { 'data-testid': testId } : {})}>
      <i />
      {two ? <i /> : <u />}
    </span>
  );
}

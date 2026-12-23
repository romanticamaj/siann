// A level bar (m5c-ui-io-names; the UX review's audio-setup .lvl): the
// mockup's `span.lvl > i, u` (one channel, the bar and its hold tick) or
// `span.lvl.two > i, i` (a pair). Rendered once; level-bars.ts writes its
// widths from the meter store. A bar without a ref is idle (no bar).

import { useLevelRef } from './level-bars';

export interface LevelProps {
  // The meter it reads (device_input:<n>, input:<trackId>, master), or null.
  readonly meter: string | null;
  readonly two?: boolean;
  readonly className?: string;
  readonly testId?: string;
  // The figure beside it, written with it (the Inspector's level row).
  readonly figure?: (root: HTMLElement) => HTMLElement | null;
}

export function Level({ meter, two = false, className, testId, figure }: LevelProps) {
  const ref = useLevelRef(meter, figure);
  const names = ['lvl', ...(two ? ['two'] : []), ...(className ? [className] : []), ...(meter === null ? ['idle'] : [])].join(' ');
  return (
    <span ref={ref} className={names} {...(meter !== null ? { 'data-ref': meter } : {})} {...(testId ? { 'data-testid': testId } : {})}>
      <i />
      {two ? <i /> : <u />}
    </span>
  );
}

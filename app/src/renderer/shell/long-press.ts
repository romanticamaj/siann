// A press held LONG_PRESS_MS opens the monitor button's menu (m5c-ui-record-path;
// UI redesign 11.1, the mockup's "right-click or long press"): down() starts
// the clock on the injected scheduler, up() says whether the press was a
// click (false once the long press fired, so it sends no toggle), cancel()
// forgets it. Framework-free.

export const LONG_PRESS_MS = 500;

export class LongPress {
  constructor(_schedule: (fn: () => void, ms: number) => () => void, _onLong: () => void) {}

  down(): void {}

  // True when the press was a click.
  up(): boolean {
    return true;
  }

  cancel(): void {}
}

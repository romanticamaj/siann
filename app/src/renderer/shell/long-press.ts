// A press held LONG_PRESS_MS opens the monitor button's menu (m5c-ui-record-path;
// UI redesign 11.1, the mockup's "right-click or long press"): down() starts
// the clock on the injected scheduler, up() says whether the press was a
// click (false once the long press fired, so it sends no toggle), cancel()
// forgets it. Framework-free.

export const LONG_PRESS_MS = 500;

export class LongPress {
  readonly #schedule: (fn: () => void, ms: number) => () => void;
  readonly #onLong: () => void;
  #cancel: (() => void) | null = null;
  #fired = false;

  constructor(schedule: (fn: () => void, ms: number) => () => void, onLong: () => void) {
    this.#schedule = schedule;
    this.#onLong = onLong;
  }

  down(): void {
    this.cancel();
    this.#fired = false;
    this.#cancel = this.#schedule(() => {
      this.#cancel = null;
      this.#fired = true;
      this.#onLong();
    }, LONG_PRESS_MS);
  }

  // True when the press was a click.
  up(): boolean {
    const fired = this.#fired;
    this.cancel();
    return !fired;
  }

  cancel(): void {
    this.#cancel?.();
    this.#cancel = null;
    this.#fired = false;
  }
}

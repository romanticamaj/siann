// Closing the window while it records (m5c-ui-feedback-window; UI redesign
// 11.1, "What is asked"; architecture spec, "The close question"): the close
// is held and the renderer asked (`siann:window:close-asked`) only while the
// renderer says it records; its answer (`siann:window:close-answer`) closes
// or keeps the window. Until the renderer says it shows the question
// (`siann:window:close-shown`) the wait is bounded by CLOSE_ANSWER_MS, so a
// wedged renderer still closes; once shown, the user answers in their own
// time. The close that an answer starts goes through.

export const CLOSE_ANSWER_MS = 5000;

export interface CloseGuardOptions {
  readonly schedule: (fn: () => void, ms: number) => () => void;
  readonly recording: () => boolean;
  readonly ask: () => void;
  readonly close: () => void;
}

export class WindowCloseGuard {
  readonly #options: CloseGuardOptions;
  #waiting: (() => void) | null = null;
  #passing = false;

  constructor(options: CloseGuardOptions) {
    this.#options = options;
  }

  onClose(event: { preventDefault(): void }): void {
    if (this.#passing) return;
    if (this.#waiting !== null) {
      event.preventDefault();
      return;
    }
    if (!this.#options.recording()) return;
    event.preventDefault();
    this.#waiting = this.#options.schedule(() => {
      this.#waiting = null;
      this.#closeNow();
    }, CLOSE_ANSWER_MS);
    this.#options.ask();
  }

  // The renderer shows the question: it is alive, so the bound is lifted.
  shown(): void {
    const cancel = this.#waiting;
    if (cancel === null) return;
    cancel();
    this.#waiting = () => undefined;
  }

  // The renderer's answer: true closes (after it stopped the recording), false keeps the window.
  answer(close: boolean): void {
    const cancel = this.#waiting;
    if (cancel === null) return;
    this.#waiting = null;
    cancel();
    if (close) this.#closeNow();
  }

  #closeNow(): void {
    this.#passing = true;
    this.#options.close();
  }
}

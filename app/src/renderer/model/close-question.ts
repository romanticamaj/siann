// Closing or leaving a project while it records (m5c-ui-feedback-window; UI
// redesign 11.1, "What is asked"; the arrange mockup's dialogs): asked for
// Close Project, New, Open, a recent project and the window's close. Keep
// recording is the primary and default answer; the other stops the
// recording, waits until its take is committed, then goes on. Not recording,
// nothing is asked.

import type { T } from '../i18n/t';

export type LeaveAction = 'close' | 'new' | 'open' | 'recent' | 'window';

export interface CloseQuestionWords {
  readonly title: string;
  readonly body: string;
  readonly keep: string;
  readonly stop: string;
}

export function closeQuestionWords(action: LeaveAction, t: T): CloseQuestionWords {
  const kind = action === 'window' ? 'close' : action === 'recent' ? 'open' : action;
  return {
    title: t(kind === 'close' ? 'leave.title.close' : kind === 'new' ? 'leave.title.new' : 'leave.title.open'),
    body: t('leave.body'),
    keep: t('leave.keep'),
    stop: t(kind === 'close' ? 'leave.stop.close' : kind === 'new' ? 'leave.stop.new' : 'leave.stop.open'),
  };
}

export interface LeaveGuard {
  // A recording runs or a take is being committed.
  readonly busy: () => boolean;
  readonly ask: (action: LeaveAction) => Promise<'keep' | 'stop'>;
  // Stops the recording and resolves true once nothing is busy any more.
  readonly stopAndWait: () => Promise<boolean>;
}

// Whether the action may go on.
export async function guardLeave(guard: LeaveGuard, action: LeaveAction): Promise<boolean> {
  if (!guard.busy()) return true;
  if ((await guard.ask(action)) === 'keep') return false;
  return guard.stopAndWait();
}

// The question while it is up: the action asked about, and its answer once
// given. A second question answers the first one Keep recording.
export class LeaveQuestion {
  readonly #listeners = new Set<() => void>();
  #asked: { readonly action: LeaveAction; readonly resolve: (answer: 'keep' | 'stop') => void } | null = null;

  getSnapshot = (): LeaveAction | null => this.#asked?.action ?? null;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  ask(action: LeaveAction): Promise<'keep' | 'stop'> {
    this.#asked?.resolve('keep');
    return new Promise((resolve) => {
      this.#asked = { action, resolve };
      this.#notify();
    });
  }

  answer(answer: 'keep' | 'stop'): void {
    const asked = this.#asked;
    if (!asked) return;
    this.#asked = null;
    asked.resolve(answer);
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

// Resolves true once `busy` is false, or false after `ms`.
export function waitUntilIdle(busy: () => boolean, subscribe: (listener: () => void) => () => void, ms: number, schedule: (fn: () => void, ms: number) => () => void): Promise<boolean> {
  if (!busy()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let cancel = (): void => undefined;
    const off = subscribe(() => {
      if (busy()) return;
      off();
      cancel();
      resolve(true);
    });
    cancel = schedule(() => {
      off();
      resolve(!busy());
    }, ms);
  });
}

// Closing or leaving a project while it records (m5c-ui-feedback-window; UI
// redesign 11.1, "What is asked"; the arrange mockup's dialogs): asked for
// Close Project, New, Open, a recent project and the window's close. Keep
// recording is the primary and default answer; the other stops the
// recording, waits until its take is committed, then goes on. Not recording,
// nothing is asked. As the mockup's, the body names the track that records
// and how long it has recorded ("Vox Lead has recorded 0:42. Closing stops
// the recording first..."), from the record state's takes and the read
// model's names; with nothing to name (a take being committed) it says only
// what happens.

import type { Locale } from '../i18n/locale';
import type { T } from '../i18n/t';
import { formatLength } from './export';

export type LeaveAction = 'close' | 'new' | 'open' | 'recent' | 'window';

export interface CloseQuestionWords {
  readonly title: string;
  readonly body: string;
  // The recorded time inside the body (before + value + after is the body),
  // which the dialog draws as the mockup's b.mono; null when none is named.
  readonly time: { readonly before: string; readonly value: string; readonly after: string } | null;
  readonly keep: string;
  readonly stop: string;
}

// What records now: the tracks' names as one list in the locale's words, how
// many they are, and the recorded time as m:ss.
export interface Recorded {
  readonly names: string;
  readonly count: number;
  readonly time: string;
}

// Stands for the time while the sentence is built, so that a name that reads like a time is not taken for it.
const TIME_MARK = '\u0001';

export function closeQuestionWords(action: LeaveAction, t: T, recorded: Recorded | null = null): CloseQuestionWords {
  const kind = action === 'window' ? 'close' : action === 'recent' ? 'open' : action;
  const title = t(kind === 'close' ? 'leave.title.close' : kind === 'new' ? 'leave.title.new' : 'leave.title.open');
  const keep = t('leave.keep');
  const stop = t(kind === 'close' ? 'leave.stop.close' : kind === 'new' ? 'leave.stop.new' : 'leave.stop.open');
  if (!recorded) return { title, body: t('leave.body'), time: null, keep, stop };
  const said = t(recorded.count === 1 ? 'leave.recorded.one' : 'leave.recorded.many', { tracks: recorded.names, time: TIME_MARK });
  const after = t(kind === 'close' ? 'leave.after.close' : kind === 'new' ? 'leave.after.new' : 'leave.after.open');
  const whole = t('leave.join', { recorded: said, after });
  const at = whole.indexOf(TIME_MARK);
  const time = { before: whole.slice(0, at), value: recorded.time, after: whole.slice(at + TIME_MARK.length) };
  return { title, body: time.before + time.value + time.after, time, keep, stop };
}

// What the running recording has recorded: the tracks that have a take (the
// armed ones before the first checkpoint) by name, and the longest of their
// recorded lengths, a track's takes added up (the engine's durable frames,
// about a second behind). Null when nothing records, the project's rate is
// not known or no such track has a name.
export function recordedNow(
  state: { readonly recording: boolean; readonly armed: readonly string[]; readonly takes: ReadonlyArray<{ readonly trackId: string; readonly durableFrames: string }> } | null,
  nameOf: (trackId: string) => string | null,
  sampleRate: number | null,
  locale: Locale,
): Recorded | null {
  if (!state || !state.recording || sampleRate === null || !(sampleRate > 0)) return null;
  const frames = new Map<string, bigint>();
  for (const take of state.takes) {
    if (!/^\d+$/.test(take.durableFrames)) continue;
    frames.set(take.trackId, (frames.get(take.trackId) ?? 0n) + BigInt(take.durableFrames));
  }
  const ids = frames.size > 0 ? [...frames.keys()] : [...state.armed];
  const names = ids.map(nameOf).filter((name): name is string => name !== null && name !== '');
  if (names.length === 0) return null;
  let longest = 0n;
  for (const length of frames.values()) if (length > longest) longest = length;
  return { names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(names), count: names.length, time: formatLength(longest, sampleRate, false) };
}

// What records now, for the question while it is up: the same answer is the
// same object, so a reader renders when the words change (about once a
// second while recording).
export class RecordedWatch {
  readonly #read: () => Recorded | null;
  readonly #subscribe: (listener: () => void) => () => void;
  #last: Recorded | null = null;

  constructor(read: () => Recorded | null, subscribe: (listener: () => void) => () => void) {
    this.#read = read;
    this.#subscribe = subscribe;
  }

  getSnapshot = (): Recorded | null => {
    const now = this.#read();
    const last = this.#last;
    if (now === null || last === null || now.names !== last.names || now.count !== last.count || now.time !== last.time) this.#last = now;
    return this.#last;
  };

  subscribe = (listener: () => void): (() => void) => this.#subscribe(listener);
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

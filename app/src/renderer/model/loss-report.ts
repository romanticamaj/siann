// What the disconnect banner says was lost (m5c-ui-feedback-window; UI
// redesign 11.1, "The disconnect banner"): built from what the window had at
// the moment of the loss. A revision the window saw in session.changed or a
// command's result is durable (Protocol v0 item 11), so with nothing in
// flight every change is kept. An unanswered request that commits a revision
// (session-client.ts, COMMITTING) or an open gesture may be missing; a
// recording, and takes still being committed, are kept up to the engine's
// last checkpoint and offered when it is back; a running job (an export, a
// file still importing, a pending take's accepted Keep) did not finish. It
// never names a revision.

import type { T } from '../i18n/t';

export interface LossWitness {
  // Requests that commit a revision, sent and not answered.
  readonly commands: number;
  // A gesture (a fader drag, a clip drag) begun and not committed.
  readonly gesture: boolean;
  readonly recording: boolean;
  // Jobs running: an export, each file still importing, each accepted Keep of a pending take.
  readonly jobs: number;
}

export const NOTHING_IN_FLIGHT: LossWitness = Object.freeze({ commands: 0, gesture: false, recording: false, jobs: 0 });

// What the window has in flight, as the witness counts it: an export queued
// or running, every file still importing and every accepted Keep whose job
// has not ended are unfinished jobs; takes being committed are the recording's.
export interface LiveSources {
  readonly unanswered: number;
  readonly gestureActive: boolean;
  readonly gestureOpenAtLoss: boolean;
  readonly recording: boolean;
  // The recording ended and its takes are not committed yet (record.changed, `committing`).
  readonly committing: boolean;
  // The export job's state, or null without one.
  readonly exportState: string | null;
  // Files whose media.import has not ended.
  readonly importing: number;
  // Accepted record.recover_take jobs that have not ended.
  readonly recovering: number;
}

export function liveWitness(sources: LiveSources): LossWitness {
  const exporting = sources.exportState === 'queued' || sources.exportState === 'running' ? 1 : 0;
  return {
    commands: sources.unanswered,
    gesture: sources.gestureActive || sources.gestureOpenAtLoss,
    recording: sources.recording || sources.committing,
    jobs: exporting + sources.importing + sources.recovering,
  };
}

export function lossSentence(witness: LossWitness, t: T): string {
  const parts: string[] = [];
  if (witness.recording) parts.push(t('banner.lost.recording'));
  if (witness.commands > 0 || witness.gesture) parts.push(t('banner.lost.unconfirmed'));
  if (witness.jobs > 0) parts.push(t('banner.lost.job'));
  return parts.length === 0 ? t('banner.lost.kept') : parts.join(' ');
}

// Freezes the live witness when the connection is lost, until it is back.
export class LossWatch {
  readonly #live: () => LossWitness;
  readonly #listeners = new Set<() => void>();
  #atLoss: LossWitness | null = null;

  constructor(live: () => LossWitness) {
    this.#live = live;
  }

  lost(): void {
    if (this.#atLoss !== null) return;
    this.#atLoss = Object.freeze({ ...this.#live() });
    this.#notify();
  }

  back(): void {
    if (this.#atLoss === null) return;
    this.#atLoss = null;
    this.#notify();
  }

  atLoss = (): LossWitness | null => this.#atLoss;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

// What R, W and the Automation section do (m6a-ui-automation; UI redesign
// 3.5): the one controller behind the track header's, the strips' and the
// Inspector's buttons.
//
// - R sends one command.execute (model/automation.ts, readCommand) and is
//   under the edit guard; W sends one automation.arm for all the channel's
//   targets and is not (arming commits nothing). Nothing is optimistic: R
//   follows the document, W the arm state.
// - The write mode and Trim are one app-wide choice held in memory, Touch
//   without Trim at each launch. The section shows the selected channel's
//   armed mode while it is armed, else the choice; a change sets the choice
//   and re-arms the selected channel only if it is armed. Write has no Trim.
// - A refusal raises one toast with the error's catalog line.
// Framework-free.

import type { ToastOptions } from '../shell/toast-store';
import { refusalLine } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import type { ArmStateSource } from './arm-store';
import { armParams, armedOn, automationGates, readCommand, readState, sameTarget, type ArmedTarget, type AutomationGates, type AutomationTarget, type ReadState, type WriteMode } from './automation';
import type { CapabilitySelector } from './capabilities';
import type { ReadModel } from './read-model';
import { ProtocolError, type SessionClient } from './session-client';

export interface WriteChoice {
  readonly mode: WriteMode;
  readonly trim: boolean;
}

export interface AutomationControllerOptions {
  readonly client: Pick<SessionClient, 'request' | 'execute'>;
  readonly model: Pick<ReadModel, 'getSnapshot' | 'subscribe'>;
  readonly arm: ArmStateSource;
  readonly capabilities: () => CapabilitySelector;
  readonly toasts: { push(text: string, reword?: (locale: Locale) => string, options?: ToastOptions): unknown };
  readonly locale: () => Locale;
  // True while the edit guard holds (a proposal is heard; model/edit-guard.ts).
  readonly blocked: () => boolean;
}

export class AutomationController {
  readonly #options: AutomationControllerOptions;
  readonly #listeners = new Set<() => void>();
  #choice: WriteChoice = Object.freeze({ mode: 'touch', trim: false });

  constructor(options: AutomationControllerOptions) {
    this.#options = options;
  }

  gates(): AutomationGates {
    return automationGates(this.#options.capabilities());
  }

  // Anything R, W or the section shows changed.
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    const offs = [this.#options.model.subscribe(listener), this.#options.arm.subscribe(listener)];
    return () => {
      this.#listeners.delete(listener);
      offs.forEach((off) => off());
    };
  }

  readState(ref: string): ReadState {
    return readState(this.#options.model.getSnapshot(), ref);
  }

  isArmed(ref: string): boolean {
    return armedOn(this.#options.arm.getSnapshot(), ref) !== null;
  }

  getChoice(): WriteChoice {
    return this.#choice;
  }

  // The mode and Trim the section shows for the selected channel.
  shown(ref: string | null): WriteChoice {
    const armed = ref === null ? null : armedOn(this.#options.arm.getSnapshot(), ref);
    return armed ? { mode: armed.mode, trim: armed.trim } : this.#choice;
  }

  // False when nothing is sent: no lane, or the edit guard holds.
  toggleRead(ref: string): boolean {
    const snapshot = this.#options.model.getSnapshot();
    const command = snapshot && !this.#options.blocked() ? readCommand(snapshot, ref) : null;
    if (!command) return false;
    this.#refusals(this.#options.client.execute(command.commands, command.expectedRevision));
    return true;
  }

  // A lane header's R (m5c-ui-clips-automation): one automation.set_read of
  // that lane alone; false when nothing is sent (no lane, the edit guard).
  toggleLaneRead(laneId: string): boolean {
    const snapshot = this.#options.model.getSnapshot();
    const lane = snapshot && !this.#options.blocked() ? snapshot.automationLanes.find((l) => l.id === laneId) : undefined;
    if (!snapshot || !lane) return false;
    const command = { commands: [{ op: 'automation.set_read', laneId, read: lane.read === false }], expectedRevision: snapshot.revision };
    this.#refusals(this.#options.client.execute(command.commands, command.expectedRevision));
    return true;
  }

  // The arm entry of one target (a lane header's "<mode> write"), or null.
  armedTarget(target: AutomationTarget): ArmedTarget | null {
    return this.#options.arm.getSnapshot()?.find((entry) => sameTarget(entry.target, target)) ?? null;
  }

  toggleWrite(ref: string): void {
    if (this.isArmed(ref)) this.#arm(ref, 'off', false);
    else this.#arm(ref, this.#choice.mode, this.#choice.trim);
  }

  choose(change: Partial<WriteChoice>, selected: string | null): void {
    const base = this.shown(selected);
    const mode = change.mode ?? base.mode;
    // Trim alone does nothing on Write: the button is aria-disabled, yet clickable.
    if (change.mode === undefined && mode === 'write') return;
    const next: WriteChoice = Object.freeze({ mode, trim: mode !== 'write' && (change.trim ?? base.trim) });
    const same = (a: WriteChoice) => a.mode === next.mode && a.trim === next.trim;
    if (!same(this.#choice)) {
      this.#choice = next;
      for (const listener of [...this.#listeners]) listener();
    }
    if (selected !== null && this.isArmed(selected) && !same(base)) this.#arm(selected, next.mode, next.trim);
  }

  #arm(ref: string, mode: WriteMode | 'off', trim: boolean): void {
    this.#refusals(this.#options.client.request('automation.arm', armParams(ref, mode, trim)));
  }

  #refusals(answer: Promise<unknown>): void {
    answer.catch((error: unknown) => {
      const code = error instanceof ProtocolError ? error.code : null;
      const message = error instanceof Error ? error.message : String(error);
      const line = (locale: Locale) => refusalLine(code, message, locale);
      this.#options.toasts.push(line(this.#options.locale()), line, { kind: 'error' });
    });
  }
}

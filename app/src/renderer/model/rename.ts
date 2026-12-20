// Rename Project (m5c-ui-export; UI redesign 11.1): the dialog's state and
// its one command, session.rename on the head. It changes the document's
// name, so it waits for main while a proposal is heard (the edit guard, 4.5
// C5); the bundle's folder keeps its name. A refusal (invalid_name) stays in
// the dialog. Framework-free.

import type { CommandRegistry } from '../keys/commands';
import type { CapabilitySelector } from './capabilities';
import type { Snapshot } from './read-model';

export interface RenameView {
  readonly open: boolean;
  readonly name: string;
  readonly busy: boolean;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export interface RenameControllerOptions {
  readonly execute: (commands: readonly unknown[], expectedRevision?: string) => Promise<unknown>;
  readonly snapshot: () => Snapshot | null;
  readonly blocked: () => boolean;
  readonly projectOpen: () => boolean;
}

const CLOSED: RenameView = Object.freeze({ open: false, name: '', busy: false, error: null });

export class RenameController {
  readonly #options: RenameControllerOptions;
  readonly #listeners = new Set<() => void>();
  #view: RenameView = CLOSED;

  constructor(options: RenameControllerOptions) {
    this.#options = options;
  }

  getSnapshot = (): RenameView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  open(): void {
    this.#set({ ...CLOSED, open: true, name: this.#options.snapshot()?.root?.name ?? '' });
  }

  setName(name: string): void {
    if (!this.#view.busy) this.#set({ ...this.#view, name, error: null });
  }

  cancel(): void {
    this.#set(CLOSED);
  }

  async confirm(): Promise<void> {
    const name = this.#view.name.trim();
    const snapshot = this.#options.snapshot();
    if (!this.#view.open || this.#view.busy || name === '' || !snapshot || this.#options.blocked()) return;
    if (name === snapshot.root?.name) return this.cancel();
    this.#set({ ...this.#view, busy: true, error: null });
    try {
      await this.#options.execute([{ op: 'session.rename', name }], snapshot.revision);
      this.cancel();
    } catch (error) {
      const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
      // Closed meanwhile (another session): nothing to show it in.
      if (!this.#view.open) return;
      this.#set({ ...this.#view, busy: false, error: { code: typeof code === 'string' ? code : 'internal_error', message: typeof message === 'string' ? message : String(error) } });
    }
  }

  bind(commands: CommandRegistry, can: () => CapabilitySelector): () => void {
    return commands.register('window', 'project.rename', () => {
      if (!can().command('session.rename') || !this.#options.projectOpen() || this.#options.blocked() || this.#view.open) return false;
      this.open();
      return true;
    });
  }

  #set(view: RenameView): void {
    this.#view = Object.freeze(view);
    for (const listener of [...this.#listeners]) listener();
  }
}

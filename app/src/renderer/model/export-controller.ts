// What the export dialog holds and does (m5c-ui-export; UI redesign 11.1):
// the name checked on every edit, the range, the question about a file that
// exists, asked before render.start is sent, and the render itself
// (export-job.ts). While the render runs nothing is edited and the dialog
// stays, since the engine cannot cancel it. The shell is given a name, never
// a path. Framework-free: React reads it through useSyncExternalStore.

import type { MessageKey } from '../i18n/en';
import type { CommandRegistry } from '../keys/commands';
import type { CapabilitySelector } from './capabilities';
import { defaultExportName, exportNameError, exportRanges, nextFreeName, renderParams, type ExportChoice } from './export';
import type { Exporter, ExportJobView } from './export-job';
import type { Snapshot } from './read-model';

export interface ExportShell {
  // Whether renders/<name>.wav exists; null when the shell cannot tell.
  exists(name: string): Promise<boolean | null>;
  // Shows it in the file manager; false when it is not there.
  show(target: { readonly kind: 'render'; readonly name: string }): Promise<boolean>;
}

export interface ExportView {
  readonly open: boolean;
  readonly name: string;
  readonly nameError: MessageKey | null;
  readonly choice: ExportChoice;
  // The file exists: what to do with it.
  readonly asking: { readonly name: string; readonly next: string } | null;
  // The shell is asked, or the render runs.
  readonly busy: boolean;
  // The finished file was not there to show.
  readonly gone: boolean;
  readonly job: ExportJobView;
}

export interface ExportControllerOptions {
  readonly exporter: Exporter;
  readonly shell: ExportShell;
  readonly snapshot: () => Snapshot | null;
  readonly projectOpen: () => boolean;
}

// Where an export can run (UI redesign 3.0): the menu and the command ask the same.
export function exportAvailable(can: CapabilitySelector): boolean {
  return can.has('render.start') && can.has('job.status') && can.feature('render');
}

export class ExportController {
  readonly #options: ExportControllerOptions;
  readonly #listeners = new Set<() => void>();
  #view: ExportView;
  // The shell is being asked about a name.
  #checking = false;
  // An answer for an opening that has since closed is dropped.
  #opening = 0;

  constructor(options: ExportControllerOptions) {
    this.#options = options;
    this.#view = Object.freeze({ open: false, name: '', nameError: null, choice: 'whole', asking: null, busy: false, gone: false, job: options.exporter.getSnapshot() });
    options.exporter.subscribe(() => this.#set({}));
  }

  getSnapshot = (): ExportView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  async open(): Promise<void> {
    if (this.#view.open || this.#checking) return;
    const opening = (this.#opening += 1);
    this.#checking = true;
    this.#options.exporter.reset();
    let name = '';
    try {
      name = await defaultExportName(this.#options.snapshot()?.root?.name ?? '', async (n) => (await this.#options.shell.exists(n)) === true);
    } catch {
      // The shell did not answer: the field starts empty and Export asks again.
    }
    this.#checking = false;
    if (opening !== this.#opening) return;
    this.#set({ open: true, name, nameError: exportNameError(name), choice: 'whole', asking: null, gone: false });
  }

  setName(name: string): void {
    if (this.#view.busy) return;
    this.#afresh();
    this.#set({ name, nameError: exportNameError(name) });
  }

  setChoice(choice: ExportChoice): void {
    if (this.#view.busy) return;
    this.#afresh();
    this.#set({ choice });
  }

  // Export: the range and the name must do; then an existing file is asked about.
  async confirm(): Promise<void> {
    const { open, name, nameError, busy } = this.#view;
    if (!open || busy || nameError !== null || !this.#params(name)) return;
    const opening = this.#opening;
    this.#checking = true;
    this.#set({ gone: false });
    let exists: boolean | null = null;
    let next = '';
    try {
      exists = await this.#options.shell.exists(name);
      if (exists) next = await nextFreeName(name, async (n) => (await this.#options.shell.exists(n)) === true);
    } catch {
      exists = null;
    }
    this.#checking = false;
    if (opening !== this.#opening) return;
    if (exists === null) return this.#options.exporter.fail('invalid_state', 'the shell cannot read the project folder');
    if (exists) return this.#set({ asking: { name, next } });
    this.#render(name);
  }

  // The three answers to "already exists".
  cancelReplace(): void {
    this.#set({ asking: null });
  }

  saveAsNext(): void {
    const next = this.#view.asking?.next;
    if (next === undefined) return;
    this.#set({ asking: null, name: next, nameError: null });
    this.#render(next);
  }

  replace(): void {
    const name = this.#view.asking?.name;
    if (name === undefined) return;
    this.#set({ asking: null });
    this.#render(name);
  }

  // The finished file, in the file manager.
  async show(): Promise<void> {
    const { state, name } = this.#view.job;
    if (state !== 'done') return;
    const shown = await this.#options.shell.show({ kind: 'render', name }).catch(() => false);
    this.#set({ gone: !shown });
  }

  // Cancel, Close and Escape: not while the render runs, which nothing can stop.
  cancel(): void {
    if (!this.#view.busy) this.#close();
  }

  // Another project, or a new engine: the dialog's name and range were the old one's.
  sessionChanged(): void {
    this.#close();
  }

  bind(commands: CommandRegistry, can: () => CapabilitySelector): () => void {
    return commands.register('window', 'project.exportAudio', () => {
      if (!exportAvailable(can()) || !this.#options.projectOpen() || this.#view.open) return false;
      void this.open();
      return true;
    });
  }

  #params(name: string) {
    const ranges = exportRanges(this.#options.snapshot());
    const range = ranges[this.#view.choice];
    // Without a clip there is nothing to hear between the locators either.
    return ranges.whole && range ? renderParams(name, this.#view.choice, range) : null;
  }

  #render(name: string): void {
    const params = this.#params(name);
    if (params) this.#options.exporter.start(params);
  }

  // An edit after a render makes the next Export a new one.
  #afresh(): void {
    this.#options.exporter.reset();
    this.#set({ gone: false });
  }

  #close(): void {
    this.#opening += 1;
    this.#checking = false;
    this.#options.exporter.reset();
    this.#set({ open: false, asking: null, gone: false });
  }

  #set(patch: Partial<Omit<ExportView, 'busy' | 'job'>>): void {
    const job = this.#options.exporter.getSnapshot();
    const busy = this.#checking || job.state === 'queued' || job.state === 'running';
    this.#view = Object.freeze({ ...this.#view, ...patch, job, busy });
    for (const listener of [...this.#listeners]) listener();
  }
}

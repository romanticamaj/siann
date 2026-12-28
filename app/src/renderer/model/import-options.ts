// The import options (m5c-ui-media-meter; UI redesign 11.1, "Import
// options"; the mix-ai mockup's dialogs, 匯入選項). After files are chosen with
// the Media tab's Import, dropped on the tab, or chosen from the Project
// menu's Import Audio Files..., a dialog asks where they go:
//
//   list    the media list only (one undo per file: each media.import);
//   track   on the selected audio track from the transport's position, one
//           after another (only with a selected audio track and clip.place);
//   tracks  each file on a new track named after it, all at the transport's
//           position (only with track.add and clip.place).
//
// The clips and tracks one import places are one command.execute, one undo
// (model/media-import.ts). "Remember my choice" keeps the option in the
// injected storage (localStorage, siann.import.v1) and skips the dialog,
// except when the kept option cannot apply; a request with { ask: true }
// (the Project menu) always shows it, the kept option selected and the box
// ticked. Framework-free: the dialog (media/ImportOptionsDialog.tsx) renders
// the snapshot.

import { baseName } from './media-bridge';
import type { ImportMode, ImportTarget } from './media-import';

export const IMPORT_KEY = 'siann.import.v1';

const MODES: readonly ImportMode[] = ['list', 'track', 'tracks'];

export interface ImportChoice {
  readonly mode: ImportMode;
  readonly remember: boolean;
}

export function parseImportChoice(raw: string | null): ImportChoice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { mode, remember } = value as { mode?: unknown; remember?: unknown };
    if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode) || typeof remember !== 'boolean') return null;
    return { mode: mode as ImportMode, remember };
  } catch {
    return null;
  }
}

// What the options depend on when the files arrive.
export interface ImportContext {
  // The selected audio track, null without one.
  readonly track: { readonly id: string; readonly name: string } | null;
  // The transport's position (session frames).
  readonly position: bigint;
  readonly canPlace: boolean;
  readonly canAddTrack: boolean;
}

export function modeAvailable(mode: ImportMode, context: ImportContext): boolean {
  switch (mode) {
    case 'list':
      return true;
    case 'track':
      return context.track !== null && context.canPlace;
    case 'tracks':
      return context.canAddTrack && context.canPlace;
  }
}

export interface ImportStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ImportOptionsView {
  readonly open: boolean;
  readonly paths: readonly string[];
  readonly names: readonly string[];
  readonly mode: ImportMode;
  readonly remember: boolean;
  readonly context: ImportContext;
}

export interface ImportOptionsOptions {
  readonly storage: ImportStorage | null;
  readonly importer: { import(paths: readonly string[], mode: ImportMode, target?: ImportTarget): Promise<void> };
  readonly context: () => ImportContext;
}

const NO_CONTEXT: ImportContext = { track: null, position: 0n, canPlace: false, canAddTrack: false };
const CLOSED: ImportOptionsView = Object.freeze({ open: false, paths: [], names: [], mode: 'list', remember: false, context: NO_CONTEXT });

export class ImportOptions {
  readonly #options: ImportOptionsOptions;
  readonly #listeners = new Set<() => void>();
  #view: ImportOptionsView = CLOSED;

  constructor(options: ImportOptionsOptions) {
    this.#options = options;
  }

  getSnapshot = (): ImportOptionsView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #kept(): ImportChoice | null {
    try {
      return parseImportChoice(this.#options.storage?.getItem(IMPORT_KEY) ?? null);
    } catch {
      return null;
    }
  }

  // Files to import: straight through with a kept option that applies, else the dialog.
  request(paths: readonly string[], options: { ask?: boolean } = {}): void {
    if (paths.length === 0) return;
    const context = this.#options.context();
    const kept = this.#kept();
    const applies = kept !== null && kept.remember && modeAvailable(kept.mode, context);
    if (applies && options.ask !== true) {
      this.#run(paths, kept.mode, context);
      return;
    }
    this.#set({
      open: true,
      paths: [...paths],
      names: paths.map((file) => baseName(file)),
      mode: applies ? kept.mode : 'list',
      remember: kept?.remember === true,
      context,
    });
  }

  setMode(mode: ImportMode): void {
    if (!this.#view.open || mode === this.#view.mode || !modeAvailable(mode, this.#view.context)) return;
    this.#set({ ...this.#view, mode });
  }

  setRemember(remember: boolean): void {
    if (!this.#view.open || remember === this.#view.remember) return;
    this.#set({ ...this.#view, remember });
  }

  confirm(): void {
    const view = this.#view;
    if (!view.open) return;
    try {
      if (view.remember) this.#options.storage?.setItem(IMPORT_KEY, JSON.stringify({ mode: view.mode, remember: true }));
      else this.#options.storage?.removeItem(IMPORT_KEY);
    } catch {
      // Storage refused: the choice is not kept.
    }
    this.#set(CLOSED);
    // The context as it is now (the transport may have moved while the dialog was open).
    const now = this.#options.context();
    const context = modeAvailable(view.mode, now) ? now : view.context;
    this.#run(view.paths, view.mode, context);
  }

  cancel(): void {
    if (this.#view.open) this.#set(CLOSED);
  }

  #run(paths: readonly string[], mode: ImportMode, context: ImportContext): void {
    const target: ImportTarget = { trackId: context.track?.id ?? null, position: context.position };
    void this.#options.importer.import(paths, mode, target);
  }

  #set(view: ImportOptionsView): void {
    this.#view = view;
    for (const listener of [...this.#listeners]) listener();
  }
}

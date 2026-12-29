// Projects (m5b-ui-project, m5c-ui-start-projects; UI redesign UR-4, 3.0,
// 11.1; architecture spec, "Process model", "Frontend"): the start view's new
// project form, Open, the recent list, Close Project and Save, and the saved
// mark.
//
// The shell owns the folder dialogs and the record of bundles; the renderer
// reaches them only through a ShellPort, which index.tsx adapts from the
// preload bridge and which is null in a plain browser tab. The form's folder
// and name go to the shell, which makes the path and says whether something
// is there (newTarget): the renderer never builds a bundle path. Create sends
// session.create {path, name} on that path, then the tempo when it is not 120
// (model/new-project.ts), then session.save; a refusal is said under the name
// field. Open asks the shell's open dialog (or takes a recent entry) and
// sends session.open {path}. The protocol never names a bundle's path to a
// client, so once the engine has answered the renderer tells the shell
// (ShellPort.opened), which records it, keeps it for an engine restart and
// rebuilds the menu. Close Project opens the scratch bundle again (or
// creates it) and tells the shell (closed): the start view comes back. A
// refusal (the bundle another engine holds: session_locked; no folder:
// not_found) is shown with the bundle's path, and the old session stays.
// Remove from list asks the shell to forget an entry; nothing on disk
// changes. Save sends session.save and hands its revision to the saved mark.
// The start view follows the shell's state both ways.
//
// The saved mark is the renderer's: its baseline is the head revision at the
// window's first sync, at every epoch (the first sync after it) and the
// revision session.save answers; it shows while the head differs from it.
// The status bar's "Saved · rN" names that baseline (savedRevision), never
// the head; the project menu says it in words (model/saved-words.ts) from
// the time of the last Save in this run and the revisions since. That time
// belongs to the session the client named when session.save answered, and is
// dropped when an epoch names another one: a served project counts one epoch
// (the session.opened that names it), and the create's Save follows it,
// before or after that session's first sync. Whoever draws the words renders
// on stamp(), which changes with the time as with the mark and the count.
// Framework-free: React reads both through useSyncExternalStore.

import type { ToastOptions } from '../shell/toast-store';
import type { Locale } from '../i18n/locale';
import { refusalLine } from '../i18n/errors';
import { translator } from '../i18n/t';
import type { CommandId, CommandRegistry } from '../keys/commands';
import type { CapabilitySelector } from './capabilities';
import { createRefusal, createRequest, SAVE_REQUEST, tempoRequest, type NewTarget } from './new-project';
import type { LeaveAction } from './close-question';
import { ProtocolError } from './session-client';

export interface RecentProject {
  readonly path: string;
  // The bundle's folder name without .siann.
  readonly name: string;
  // The folder that holds the bundle.
  readonly folder: string;
  // When it was last opened (ISO 8601), null when unknown.
  readonly openedAt: string | null;
  // Its session.json is gone: listed, not openable, until Remove from list.
  readonly missing: boolean;
}

export interface ShellProjectState {
  // The bundle the engine serves as the shell knows it; null on the scratch bundle.
  readonly current: string | null;
  // The engine serves the scratch bundle: the start view shows.
  readonly startView: boolean;
  // The new project form's folder (the last New's, else Documents).
  readonly folder: string | null;
  // Newest first, at most ten, the missing ones included.
  readonly recent: readonly RecentProject[];
}

// The shell's half of projects: its dialogs, its record and the paths it makes.
export interface ShellPort {
  state(): Promise<ShellProjectState>;
  // A folder for new projects, or null when the dialog was cancelled.
  chooseFolder(): Promise<string | null>;
  // The path for `name` in `folder`, whether something is there and the first
  // free name (numbered: from "name 1", the default name).
  newTarget(request: { folder: string; name: string; numbered?: boolean }): Promise<NewTarget | null>;
  // An existing bundle's folder, or null.
  chooseOpen(): Promise<string | null>;
  // The engine created (a New: the shell keeps its folder) or opened `path`.
  opened(path: string, created?: boolean): void;
  // Remove from list: the record loses the entry, the disk is not touched.
  forget(path: string): Promise<void>;
  // Shows a recent project in the file manager; false when it is not there.
  show(path: string): Promise<boolean>;
  // The scratch bundle Close Project returns to, and whether it exists.
  scratch(): Promise<{ readonly path: string; readonly exists: boolean }>;
  // The engine serves the scratch bundle again (Close Project).
  closed(): void;
  // Shows the open bundle in the file manager (m5c-ui-export); false when it is not there.
  showProject?(): Promise<boolean>;
  onChange(listener: (state: ShellProjectState) => void): void;
}

// The form's folder and name and the shell's answer for them.
export interface ProjectForm {
  readonly folder: string;
  readonly name: string;
  // Null until the shell answered for this name.
  readonly target: NewTarget | null;
}

// Where the start view puts the focus: the name field or the first live row.
export interface StartFocus {
  readonly seq: number;
  readonly target: 'name' | 'recent';
}

export interface ProjectView {
  // A shell port exists (the commands that need it are rendered).
  readonly shell: boolean;
  readonly startView: boolean;
  readonly current: string | null;
  readonly recent: readonly RecentProject[];
  // The last refusal of Open or Close, worded; null after a success.
  readonly error: string | null;
  // The last refusal of a create, said under the name field.
  readonly createError: string | null;
  // A create, an Open or a Close is under way.
  readonly busy: boolean;
  readonly form: ProjectForm | null;
  readonly focus: StartFocus;
}

export interface ProjectControllerOptions {
  readonly client: { request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> };
  readonly shell: ShellPort | null;
  readonly locale: () => Locale;
  readonly toasts?: { push(text: string, reword?: (locale: Locale) => string, options?: ToastOptions): unknown };
  // The saved mark: a Save's revision.
  readonly saved?: { saved(revision: string): void };
  // A recording runs or a take is being committed: Close Project and New wait.
  readonly recordingBusy?: () => boolean;
  // While recording, asks before Close Project, New, Open and a recent
  // project (m5c-ui-feedback-window): true once the recording stopped and
  // the action may go on. Without it those wait, disabled with their reason.
  readonly askToLeave?: (action: LeaveAction) => Promise<boolean>;
  // Resolves once the window's client names the session `sessionId` (the
  // engine's session.opened event, which may come after session.create
  // answers): the tempo and the Save that follow a create name it, or the
  // engine refuses them (session_mismatch).
  readonly served?: (sessionId: string) => Promise<void>;
}

export const RECENT_COMMANDS: readonly CommandId[] = [
  'project.openRecent.1',
  'project.openRecent.2',
  'project.openRecent.3',
  'project.openRecent.4',
  'project.openRecent.5',
  'project.openRecent.6',
  'project.openRecent.7',
  'project.openRecent.8',
  'project.openRecent.9',
  'project.openRecent.10',
];

const PATH_KEYS = {
  session_locked: 'project.locked',
  already_exists: 'project.exists',
  not_found: 'project.notFound',
} as const;

// "<code>: <text>", the catalog's text with the bundle's path for the refusals
// of Open and Close, the engine's message (refusalLine) for any other code.
export function projectRefusal(error: unknown, path: string | null, locale: Locale): string {
  const code = error instanceof ProtocolError ? error.code : 'internal_error';
  const message = error instanceof Error ? error.message : String(error);
  if (path !== null && Object.prototype.hasOwnProperty.call(PATH_KEYS, code)) {
    return `${code}: ${translator(locale)(PATH_KEYS[code as keyof typeof PATH_KEYS], { path })}`;
  }
  return refusalLine(code, message, locale);
}

export class ProjectController {
  readonly #options: ProjectControllerOptions;
  readonly #listeners = new Set<() => void>();
  #view: ProjectView;
  // The shell's folder for new projects.
  #folder: string | null = null;

  constructor(options: ProjectControllerOptions) {
    this.#options = options;
    this.#view = Object.freeze({
      shell: options.shell !== null,
      startView: false,
      current: null,
      recent: [],
      error: null,
      createError: null,
      busy: false,
      form: null,
      focus: { seq: 0, target: 'name' as const },
    });
  }

  getSnapshot = (): ProjectView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // Reads the shell's record once and follows its changes.
  async start(): Promise<void> {
    const shell = this.#options.shell;
    if (!shell) return;
    shell.onChange((state) => this.#shellState(state));
    this.#shellState(await shell.state());
  }

  // The shell's state again (the window took the focus: a folder may have gone or come back).
  async refresh(): Promise<void> {
    const shell = this.#options.shell;
    if (!shell) return;
    this.#shellState(await shell.state());
  }

  // The recent entries that can be opened, in order: the recent commands count these.
  openable(): RecentProject[] {
    return this.#view.recent.filter((entry) => !entry.missing);
  }

  // The form's name changed: the shell checks it.
  setFormName(name: string): void {
    const form = this.#view.form;
    if (!form) return;
    this.#set({ form: { ...form, name, target: null }, createError: null });
    void this.#check(form.folder, name);
  }

  // Browse…: another folder for the form.
  async browse(): Promise<void> {
    const shell = this.#options.shell;
    const form = this.#view.form;
    if (!shell || !form) return;
    const folder = await shell.chooseFolder().catch(() => null);
    if (folder === null) return;
    this.#set({ form: { folder, name: this.#view.form?.name ?? form.name, target: null }, createError: null });
    await this.#check(folder, this.#view.form?.name ?? form.name);
  }

  async create(request: { folder: string; name: string; milliBpm: number }, can: CapabilitySelector): Promise<boolean> {
    const shell = this.#options.shell;
    if (!shell || this.#view.busy) return false;
    const target = await shell.newTarget({ folder: request.folder, name: request.name }).catch(() => null);
    if (!target || target.path === null || target.exists || target.reason !== null) {
      const form = this.#view.form;
      if (form && form.folder === request.folder && form.name === request.name) this.#set({ form: { ...form, target } });
      return false;
    }
    const path = target.path;
    this.#set({ busy: true, createError: null });
    const { method, params } = createRequest(path, request.name);
    let revision: string | null = null;
    let sessionId: string | null = null;
    try {
      const result = (await this.#options.client.request(method, params)) as { revision?: unknown; sessionId?: unknown } | null;
      revision = result && typeof result.revision === 'string' ? result.revision : null;
      sessionId = result && typeof result.sessionId === 'string' ? result.sessionId : null;
    } catch (error) {
      this.#set({ busy: false, createError: createRefusal(error, this.#options.locale()) });
      return false;
    }
    this.#set({ busy: false, error: null, createError: null, startView: false, current: path });
    shell.opened(path, true);
    if (sessionId !== null) await this.#options.served?.(sessionId);
    const tempo = revision === null ? null : tempoRequest(request.milliBpm, revision, can);
    if (tempo) {
      try {
        await this.#options.client.request(tempo.method, tempo.params, tempo.expectedRevision);
      } catch (error) {
        this.#options.toasts?.push(projectRefusal(error, null, this.#options.locale()), undefined, { kind: 'error' });
      }
    }
    await this.#request(SAVE_REQUEST.method);
    return true;
  }

  async open(): Promise<boolean> {
    const shell = this.#options.shell;
    if (!shell || this.#view.busy) return false;
    const path = await shell.chooseOpen();
    if (path === null) return false;
    return this.#serve(path);
  }

  async openPath(path: string): Promise<boolean> {
    if (!this.#options.shell || this.#view.busy) return false;
    return this.#serve(path);
  }

  // The n-th openable recent bundle, from 1.
  async openRecent(n: number): Promise<boolean> {
    const entry = this.openable()[n - 1];
    return entry ? this.openPath(entry.path) : false;
  }

  // Close Project: the engine serves the scratch bundle again and the start
  // view comes back, its focus on the first live row (or `focus`).
  async closeProject(focus?: StartFocus['target']): Promise<boolean> {
    const shell = this.#options.shell;
    if (!shell || this.#view.busy) return false;
    this.#set({ busy: true });
    let path = '';
    try {
      const scratch = await shell.scratch();
      path = scratch.path;
      await this.#options.client.request(scratch.exists ? 'session.open' : 'session.create', { path });
    } catch (error) {
      const line = projectRefusal(error, path || null, this.#options.locale());
      this.#set({ busy: false, error: line });
      this.#options.toasts?.push(line, undefined, { kind: 'error' });
      return false;
    }
    shell.closed();
    this.#set({ busy: false, error: null, createError: null, startView: true, current: null, focus: { seq: this.#view.focus.seq + 1, target: focus ?? this.#focusTarget() } });
    void this.#loadForm(this.#folder);
    return true;
  }

  // Remove from list: the shell forgets the entry and tells the view.
  async forget(path: string): Promise<void> {
    await this.#options.shell?.forget(path);
  }

  // Show in File Manager on a recent row; a folder that is gone is a toast with its path.
  async showRecent(path: string): Promise<void> {
    const shown = await this.#options.shell?.show(path).catch(() => false);
    if (!shown) this.#options.toasts?.push(translator(this.#options.locale())('project.notFound', { path }), undefined, { kind: 'error' });
  }

  // Why Close Project (and New with a project open) waits, or null; never
  // when the question is asked instead.
  closeBlocked(): string | null {
    if (this.#options.askToLeave) return null;
    return this.#options.recordingBusy?.() ? translator(this.#options.locale())('project.closeRecording') : null;
  }

  // Whether an action that leaves the project may go on now: not recording,
  // or asked and answered with the recording stopped.
  async #leave(action: LeaveAction): Promise<boolean> {
    if (!this.#options.recordingBusy?.()) return true;
    // Without the question, Close Project and New are disabled instead (closeBlocked).
    return this.#options.askToLeave ? this.#options.askToLeave(action) : true;
  }

  // Locate folder… on a missing recent project (m5c-ui-feedback-window): the
  // folder dialog, then the folder chosen opens and the entry not found is
  // forgotten.
  async locate(missing: string): Promise<boolean> {
    const shell = this.#options.shell;
    if (!shell || this.#view.busy) return false;
    const path = await shell.chooseOpen();
    if (path === null) return false;
    const opened = await this.#serve(path);
    if (opened && path !== missing) await this.forget(missing);
    return opened;
  }

  async save(): Promise<boolean> {
    return this.#request(SAVE_REQUEST.method);
  }

  // Show in File Manager (m5c-ui-export): a folder that is gone is a toast with its path.
  async showInFolder(): Promise<void> {
    const path = this.#view.current;
    const shown = await this.#options.shell?.showProject?.().catch(() => false);
    if (!shown) this.#options.toasts?.push(translator(this.#options.locale())('project.notFound', { path: path ?? '' }), undefined, { kind: 'error' });
  }

  // A project is open: not the start view over the scratch bundle.
  projectOpen(): boolean {
    return !this.#view.startView;
  }

  // The key commands and menu items: Save always (with session.save); New,
  // Open, Close Project and the recent entries only with a shell port, each
  // declining when the engine does not list its method. New over the start
  // view puts the focus in the name field; with a project open it closes the
  // project first. Close Project and New with a project open wait while a
  // recording runs or a take is being committed.
  bind(commands: CommandRegistry, can: () => CapabilitySelector): () => void {
    const offs = [
      commands.register('window', 'project.save', () => {
        if (!can().has('session.save')) return false;
        void this.save();
        return true;
      }),
    ];
    if (this.#options.shell) {
      const closable = () => can().has('session.open') || can().has('session.create');
      offs.push(
        commands.register('window', 'project.new', () => {
          if (!can().has('session.create') || this.#view.busy) return false;
          if (this.#view.startView) {
            this.#set({ focus: { seq: this.#view.focus.seq + 1, target: 'name' } });
            return true;
          }
          if (this.closeBlocked() !== null) return false;
          void this.#leave('new').then((go) => (go ? this.closeProject('name') : false));
          return true;
        }),
        commands.register('window', 'project.open', () => {
          if (!can().has('session.open') || this.#view.busy) return false;
          if (this.#view.startView) void this.open();
          else void this.#leave('open').then((go) => (go ? this.open() : false));
          return true;
        }),
        commands.register('window', 'project.close', () => {
          if (!closable() || this.#view.busy || this.#view.startView || this.closeBlocked() !== null) return false;
          void this.#leave('close').then((go) => (go ? this.closeProject() : false));
          return true;
        }),
        commands.register('window', 'project.showInFolder', () => {
          if (!this.#options.shell?.showProject || this.#view.startView || this.#view.current === null) return false;
          void this.showInFolder();
          return true;
        }),
        ...RECENT_COMMANDS.map((id, i) =>
          commands.register('window', id, () => {
            if (!can().has('session.open') || this.#view.busy || this.openable()[i] === undefined) return false;
            if (this.#view.startView) void this.openRecent(i + 1);
            else void this.#leave('recent').then((go) => (go ? this.openRecent(i + 1) : false));
            return true;
          }),
        ),
      );
    }
    return () => offs.forEach((off) => off());
  }

  async #request(method: string): Promise<boolean> {
    try {
      const result = (await this.#options.client.request(method, {})) as { revision?: unknown } | null;
      if (result && typeof result.revision === 'string') this.#options.saved?.saved(result.revision);
      return true;
    } catch (error) {
      this.#options.toasts?.push(projectRefusal(error, null, this.#options.locale()), undefined, { kind: 'error' });
      return false;
    }
  }

  async #serve(path: string): Promise<boolean> {
    this.#set({ busy: true });
    try {
      await this.#options.client.request('session.open', { path });
    } catch (error) {
      const line = projectRefusal(error, path, this.#options.locale());
      this.#set({ busy: false, error: line });
      this.#options.toasts?.push(line, undefined, { kind: 'error' });
      return false;
    }
    this.#set({ busy: false, error: null, startView: false, current: path });
    this.#options.shell?.opened(path, false);
    return true;
  }

  // The first live row when there is one, else the name field.
  #focusTarget(): StartFocus['target'] {
    return this.openable().length > 0 ? 'recent' : 'name';
  }

  // The shell's state: the record, and the start view as the shell says.
  #shellState(state: ShellProjectState): void {
    const appears = state.startView && (!this.#view.startView || this.#view.form === null);
    this.#folder = state.folder;
    this.#set({
      startView: state.startView,
      current: state.startView ? null : (state.current ?? this.#view.current),
      recent: state.recent,
    });
    if (appears) {
      this.#set({ focus: { seq: this.#view.focus.seq + 1, target: this.#focusTarget() } });
      void this.#loadForm(state.folder);
    }
  }

  // The form with the default name: the catalog's, numbered by the shell.
  async #loadForm(folder: string | null): Promise<void> {
    const shell = this.#options.shell;
    if (!shell || folder === null) return;
    const base = translator(this.#options.locale())('start.untitled');
    const numbered = await shell.newTarget({ folder, name: base, numbered: true }).catch(() => null);
    const name = numbered?.free ?? base;
    this.#set({ form: { folder, name, target: null } });
    await this.#check(folder, name);
  }

  async #check(folder: string, name: string): Promise<void> {
    const target = await this.#options.shell?.newTarget({ folder, name }).catch(() => null);
    const form = this.#view.form;
    // A later name or folder took over while the shell answered.
    if (!form || form.folder !== folder || form.name !== name) return;
    this.#set({ form: { ...form, target: target ?? null } });
  }

  #set(patch: Partial<ProjectView>): void {
    this.#view = Object.freeze({ ...this.#view, ...patch });
    for (const listener of [...this.#listeners]) listener();
  }
}

// What the saved mark reads of the session client.
export interface SavedMarkClient {
  getState(): { readonly epoch: number; readonly syncCount: number; readonly sessionId: string | null };
  subscribe(listener: () => void): () => void;
  readonly model: {
    getSnapshot(): { readonly revision: string } | null;
    subscribe(listener: () => void): () => void;
  };
}

// "r12" -> 12; null for a revision that is no rN.
function revisionNumber(revision: string | null): number | null {
  const match = revision === null ? null : /^r(\d+)$/.exec(revision);
  return match ? Number(match[1]) : null;
}

export class SavedMark {
  readonly #client: SavedMarkClient;
  readonly #now: () => Date;
  readonly #listeners = new Set<() => void>();
  readonly #offs: Array<() => void>;
  #epoch: number;
  // The sync count when the baseline was last dropped: the next sync sets it.
  #afterSync = 0;
  #baseline: string | null = null;
  // The last Save in this run (m5c-ui-start-projects) and the session the
  // client named when it answered: dropped at an epoch that names another.
  #savedAt: Date | null = null;
  #savedSession: string | null = null;
  // What the listeners last heard: the mark, the baseline, the time and the count.
  #stamp = '';
  #marked = false;

  constructor(client: SavedMarkClient, now: () => Date = () => new Date()) {
    this.#client = client;
    this.#now = now;
    this.#epoch = client.getState().epoch;
    this.#offs = [client.subscribe(() => this.#check()), client.model.subscribe(() => this.#check())];
    this.#check();
  }

  getSnapshot = (): boolean => this.#marked;

  // The baseline: the revision the status bar calls saved; null before the first sync of an epoch.
  savedRevision = (): string | null => this.#baseline;

  // When session.save last answered for this session in this run, null before.
  savedAt = (): Date | null => this.#savedAt;

  // Changes whenever the mark, the baseline, the time or the count does: the
  // top bar renders on it, so the project menu's first line is never stale.
  stamp = (): string => this.#stamp;

  // The changes since the baseline: the head's revision number minus the
  // baseline's (negative after an undo below it); null when either is unknown.
  changes = (): number | null => {
    const head = revisionNumber(this.#client.model.getSnapshot()?.revision ?? null);
    const base = revisionNumber(this.#baseline);
    return head === null || base === null ? null : head - base;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // session.save answered `revision`, for the session the client names now.
  saved(revision: string): void {
    this.#baseline = revision;
    this.#savedAt = this.#now();
    this.#savedSession = this.#client.getState().sessionId;
    this.#check();
  }

  destroy(): void {
    for (const off of this.#offs) off();
    this.#listeners.clear();
  }

  #check(): void {
    const state = this.#client.getState();
    if (state.epoch !== this.#epoch) {
      this.#epoch = state.epoch;
      this.#baseline = null;
      // Another session was opened: its Save is not this one's. An epoch
      // that names the session the Save was made in keeps the time.
      if (this.#savedSession !== state.sessionId) this.#savedAt = null;
      this.#afterSync = state.syncCount;
    }
    const head = this.#client.model.getSnapshot()?.revision ?? null;
    if (this.#baseline === null && head !== null && state.syncCount > this.#afterSync) this.#baseline = head;
    const marked = this.#baseline !== null && head !== null && head !== this.#baseline;
    const stamp = `${marked ? 1 : 0} ${this.#baseline ?? ''} ${this.#savedAt?.getTime() ?? ''} ${this.changes() ?? ''}`;
    if (stamp === this.#stamp) return;
    this.#marked = marked;
    this.#stamp = stamp;
    for (const listener of [...this.#listeners]) listener();
  }
}

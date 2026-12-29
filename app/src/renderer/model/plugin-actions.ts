// The plugin methods a slot and the picker call (m5b-ui-inserts-master;
// docs/schemas/protocol-plugins-v0.md; UI redesign 3.4): plugin.registry and
// plugin.approve for the picker, plugin.instantiate to insert at the end of a
// track's chain (one revision: the job commits plugin.insert), command.execute
// plugin.set_bypass and plugin.remove (one revision each), and
// plugin.open_editor / plugin.close_editor, which are no revision. The editor
// state of a slot is the editorOpen of the last result for it: the engine has
// no event for a window closed from its title bar (docs/harness/follow-ups.md),
// so e reads what the engine last answered. A refused bypass, Remove or editor
// request raises a toast with the engine's code (editor_failed on the
// headless engine, which has no window to embed a CLAP editor into).
//
// m5c-ui-inserts (UI redesign 11.1, "Inserts and the plugin picker", D4, D7):
// instantiate resolves the new slot and the plugin's capabilities (the job's
// result), so the picker opens the editor after an insert only for a plugin
// that has one; that automatic request (openEditorQuiet) is silent on
// editor_failed, which the headless engine and a plugin without an editor
// answer. replace is one command.execute of plugin.remove and plugin.insert
// at the old index (one revision, one undo), the new plugin with its default
// state; a refusal throws its code for the picker's failed state.
//
// Framework-free: the client, the toasts and the locale are injected.

import { refusalLine } from '../i18n/errors';
import type { Locale } from '../i18n/locale';
import type { ToastStore } from '../shell/toast-store';
import type { Entity } from './document';
import type { Snapshot } from './read-model';

export interface PluginClient {
  readonly model: { getSnapshot(): Snapshot | null; select(ref: string): Entity | undefined };
  request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown>;
}

// One install of plugin.registry.
export interface RegistryEntry {
  readonly format: string;
  readonly path: string;
  readonly uid: string | null;
  readonly name: string;
  readonly approved: boolean;
}

// Where an insert goes: a track's chain, a bus's (m5b-ui-sends-buses), or the
// master's (m6c-ui-master-channel; plugin.instantiate takes exactly one of
// trackId, busId or master: true).
export type InsertOwner = { readonly trackId: string } | { readonly busId: string } | { readonly master: true };

// The entity whose inserts hold the owner's chain.
export function ownerRef(owner: InsertOwner): string {
  if ('trackId' in owner) return `track:${owner.trackId}`;
  if ('busId' in owner) return `bus:${owner.busId}`;
  return 'master:master';
}

// What the engine refused: its code and message.
export interface PluginFailure {
  readonly code: string;
  readonly message: string;
}

export class PluginActionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginActionError';
  }
}

// The capabilities of an instantiated plugin, as the job's result reports them.
export interface PluginCapabilities {
  readonly editor?: boolean;
}

export interface Instantiated {
  readonly slotId: string;
  readonly capabilities: PluginCapabilities | null;
}

// A slot id the client chooses for plugin.insert: slt_ and 16 hex digits.
export function newSlotId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `slt_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export interface PluginActionsOptions {
  readonly client: PluginClient;
  readonly toasts?: ToastStore;
  readonly locale?: () => Locale;
}

function failureOf(error: unknown): PluginFailure {
  const code = (error as { code?: unknown }).code;
  return { code: typeof code === 'string' ? code : 'internal_error', message: error instanceof Error ? error.message : String(error) };
}

function entryOf(value: unknown): RegistryEntry | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.format !== 'string' || typeof v.path !== 'string') return null;
  return Object.freeze({
    format: v.format,
    path: v.path,
    uid: typeof v.uid === 'string' ? v.uid : null,
    name: typeof v.name === 'string' && v.name !== '' ? v.name : v.path,
    approved: v.approved === true,
  });
}

export class PluginActions {
  readonly #options: PluginActionsOptions;
  readonly #editors = new Map<string, boolean>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(options: PluginActionsOptions) {
    this.#options = options;
  }

  // Changes with every editor state, for useSyncExternalStore.
  getVersion = (): number => this.#version;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // The editorOpen of the last open or close result for the slot.
  editorOpen(slotId: string): boolean {
    return this.#editors.get(slotId) === true;
  }

  async registry(): Promise<RegistryEntry[]> {
    const result = (await this.#request('plugin.registry', {})) as { plugins?: unknown } | null;
    const rows = Array.isArray(result?.plugins) ? result.plugins : [];
    return rows.map(entryOf).filter((e): e is RegistryEntry => e !== null);
  }

  // Approves an install (the engine probes it first when its uid is not known).
  async approve(entry: RegistryEntry): Promise<RegistryEntry> {
    const result = await this.#request('plugin.approve', { format: entry.format, path: entry.path, approved: true });
    return entryOf(result) ?? { ...entry, approved: true };
  }

  // The slot ids of a track's, a bus's or the master's chain, in signal
  // order (none while master:master is absent).
  chain(owner: InsertOwner): readonly string[] {
    const entity = this.#options.client.model.select(ownerRef(owner)) as { inserts?: readonly string[] } | undefined;
    return entity?.inserts ?? [];
  }

  // The slot's entity, or undefined.
  slot(slotId: string): { readonly name?: string; readonly trackId?: string; readonly busId?: string; readonly master?: true } | undefined {
    return this.#options.client.model.select(`plugin_slot:${slotId}`) as { name?: string; trackId?: string; busId?: string; master?: true } | undefined;
  }

  // Inserts the install at the end of the track's (or the bus's) chain: one
  // revision. Resolves with the new slot id and the plugin's capabilities; a
  // refused request or a failed job throws its code.
  async instantiate(target: string | InsertOwner, entry: RegistryEntry): Promise<Instantiated> {
    const owner: InsertOwner = typeof target === 'string' ? { trackId: target } : target;
    const snapshot = this.#options.client.model.getSnapshot();
    const index = this.chain(owner).length;
    const job = (await this.#request('plugin.instantiate', { ...owner, index, descriptor: { format: entry.format, path: entry.path } }, snapshot?.revision)) as {
      state?: unknown;
      result?: { slotId?: unknown; capabilities?: unknown };
      error?: { code?: unknown; message?: unknown };
    } | null;
    if (job?.state === 'done' && typeof job.result?.slotId === 'string') {
      const caps = job.result.capabilities;
      const capabilities = caps !== null && typeof caps === 'object' ? Object.freeze({ ...(typeof (caps as { editor?: unknown }).editor === 'boolean' ? { editor: (caps as { editor: boolean }).editor } : {}) }) : null;
      return { slotId: job.result.slotId, capabilities };
    }
    const code = typeof job?.error?.code === 'string' ? job.error.code : 'internal_error';
    const message = typeof job?.error?.message === 'string' ? job.error.message : '';
    throw new PluginActionError(code, message);
  }

  // Replaces a slot's plugin with an allowed install, at the same index: one
  // command.execute of plugin.remove and plugin.insert (one revision, one
  // undo; the old slot's automation lanes go with it). Resolves with the new
  // slot's id; a refusal throws its code.
  async replace(slotId: string, entry: RegistryEntry): Promise<string> {
    const slot = this.slot(slotId);
    const owner: InsertOwner | null = slot?.trackId ? { trackId: slot.trackId } : slot?.busId ? { busId: slot.busId } : slot?.master === true ? { master: true } : null;
    if (owner === null) throw new PluginActionError('not_found', `no plugin slot ${slotId}`);
    if (entry.uid === null) throw new PluginActionError('invalid_params', `${entry.path} has no uid yet`);
    const index = Math.max(0, this.chain(owner).indexOf(slotId));
    const id = newSlotId();
    const revision = this.#options.client.model.getSnapshot()?.revision;
    try {
      await this.#request(
        'command.execute',
        {
          commands: [
            { op: 'plugin.remove', slotId },
            { op: 'plugin.insert', ...owner, index, slotId: id, descriptor: { format: entry.format, uid: entry.uid, name: entry.name, path: entry.path }, stateBlob: null },
          ],
        },
        revision,
      );
    } catch (error) {
      const { code, message } = failureOf(error);
      throw new PluginActionError(code, message);
    }
    return id;
  }

  setBypass(slotId: string, bypass: boolean): Promise<void> {
    return this.#command({ op: 'plugin.set_bypass', slotId, bypass });
  }

  remove(slotId: string): Promise<void> {
    return this.#command({ op: 'plugin.remove', slotId });
  }

  // Opens the slot's editor, or closes it when the last result said open.
  async toggleEditor(slotId: string): Promise<void> {
    const method = this.editorOpen(slotId) ? 'plugin.close_editor' : 'plugin.open_editor';
    try {
      const result = (await this.#request(method, { slotId })) as { editorOpen?: unknown } | null;
      this.#setEditor(slotId, result?.editorOpen === true);
    } catch (error) {
      this.#setEditor(slotId, false);
      this.#refused(error);
    }
  }

  // Opens the editor of a slot just inserted (D4): editor_failed, which a
  // plugin without an editor and the headless engine answer, is silent; any
  // other refusal raises the toast.
  async openEditorQuiet(slotId: string): Promise<void> {
    try {
      const result = (await this.#request('plugin.open_editor', { slotId })) as { editorOpen?: unknown } | null;
      this.#setEditor(slotId, result?.editorOpen === true);
    } catch (error) {
      this.#setEditor(slotId, false);
      if (failureOf(error).code !== 'editor_failed') this.#refused(error);
    }
  }

  async #command(command: Record<string, unknown>): Promise<void> {
    const revision = this.#options.client.model.getSnapshot()?.revision;
    try {
      await this.#request('command.execute', { commands: [command] }, revision);
    } catch (error) {
      this.#refused(error);
    }
  }

  #request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> {
    return expectedRevision === undefined ? this.#options.client.request(method, params) : this.#options.client.request(method, params, expectedRevision);
  }

  // A refusal of a request made elsewhere (a slot's Allow…): the toast.
  notify(error: unknown): void {
    this.#refused(error);
  }

  #refused(error: unknown): void {
    const { toasts, locale } = this.#options;
    if (!toasts) return;
    const { code, message } = failureOf(error);
    toasts.push(refusalLine(code, message, locale?.() ?? 'en'), (next) => refusalLine(code, message, next));
  }

  #setEditor(slotId: string, open: boolean): void {
    if (this.editorOpen(slotId) === open && this.#editors.has(slotId)) return;
    this.#editors.set(slotId, open);
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}

export { failureOf };

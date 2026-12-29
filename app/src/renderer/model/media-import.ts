// Importing audio files (m5b-ui-media; UI redesign UR-5; architecture spec,
// "Frontend", and Jobs v0, import): one media.import {path, clientImportId}
// per file, its job polled with job.status on the injected scheduler (one
// timer for every running job), and a placeholder per file with the file's
// name and the job's progress until the file is placed or fails.
//
// A drop on the event display (drop()) places its files once every import of
// the drop has ended, done or failed, in drop order, in one command.execute
// (m5c-ui-media-meter; UI redesign 11.1, "One undo for an import";
// media-drop.ts batchPlacementCommand: a track.add per new lane and a
// clip.place per file), sent once the read model reached the last job's
// revision, with the head as expectedRevision. So the clips of an import are
// one revision and one undo removes them all, while each file's media entry
// stays its own revision (Jobs v0). Content the session already holds ends
// done with existing: true and no revision, and its clip is placed with the
// mediaId the job returns. A failed import removes its placeholder and raises
// one sentence for its code naming the file (never the code alone); the other
// files keep the lanes the drop gave them. The import options
// (import(paths, mode, target)) place the same way: on one track one after
// another from the position, or each file on a new track at the position; the
// media list only (importFiles()) imports and places nothing. While `blocked`
// says a proposal is heard (the edit guard, UI redesign 4.5 C5), a drop and
// Import send nothing and a toast gives the guard's reason, and a drop whose
// imports end once heard places no clip and says so. Framework-free.

import type { ToastOptions } from '../shell/toast-store';
import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import { GUARD_REASON } from './edit-guard';
import type { MediaEntity } from './document';
import type { Snapshot } from './read-model';
import { baseName, type DroppedFile } from './media-bridge';
import { errorText } from '../i18n/errors';
import type { T } from '../i18n/t';
import { batchPlacementCommand, sequentialPositions, type BatchItem, type DropLane, type DropPlan } from '../timeline/media-drop';

// How often running jobs are polled.
export const POLL_MS = 100;

// Where the import options put the files (UI redesign 11.1, "Import options").
export type ImportMode = 'list' | 'track' | 'tracks';

// The selected track (for 'track') and the transport's position.
export interface ImportTarget {
  readonly trackId: string | null;
  readonly position: bigint;
}

// The engine codes of a failed import that have their own sentence.
const FAILURE_KEYS = {
  unsupported_media: 'media.failed.unsupported_media',
  decode_failed: 'media.failed.decode_failed',
  too_large: 'media.failed.too_large',
  not_found: 'media.failed.not_found',
  io_error: 'media.failed.io_error',
  cancelled: 'media.failed.cancelled',
} as const;

// One sentence for a failed file, naming it; never the code alone (report section 6).
export function importFailureLine(code: string, name: string, t: T): string {
  const key = Object.prototype.hasOwnProperty.call(FAILURE_KEYS, code) ? FAILURE_KEYS[code as keyof typeof FAILURE_KEYS] : 'media.failed.other';
  return t(key, { name });
}

// "WAV and FLAC", "WAV、FLAC 與 AIFF": the formats upper-cased, the last joined by the catalog's word.
export function formatList(formats: readonly string[], t: T): string {
  const names = formats.map((f) => f.toUpperCase());
  if (names.length <= 1) return names.join('');
  return t('media.listAnd', { list: names.slice(0, -1).join(', '), last: names[names.length - 1]! });
}

// A dropped file whose type the engine does not import: a sentence naming the formats it does.
export function refusedLine(name: string, formats: readonly string[], t: T): string {
  return t('media.refusedFormats', { name, formats: formatList(formats, t) });
}

// What media-import needs of the session client.
export interface ImportClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  execute(commands: readonly unknown[], expectedRevision?: string): Promise<unknown>;
  readonly model: { getSnapshot(): Snapshot | null; subscribe(listener: () => void): () => void };
}

export interface ImportToasts {
  push(text: string, reword?: (locale: Locale) => string, options?: ToastOptions): number;
}

// A file being imported: its name, the job's progress (0 to 1, null before
// the job reports any), and, for a drop, its lane (newIndex: which of the
// drop's new tracks) and position.
export interface Placeholder {
  readonly key: string;
  readonly name: string;
  readonly progress: number | null;
  readonly lane: (DropLane & { readonly newIndex: number | null }) | null;
  readonly position: bigint | null;
}

// How the files of one import are placed once every job ended.
type Placing = { readonly kind: 'lanes' } | { readonly kind: 'track'; readonly trackId: string | null; readonly position: bigint } | { readonly kind: 'tracks'; readonly position: bigint };

// job.status's result of a done import.
export interface ImportResult {
  readonly mediaId: string;
  readonly revision?: string;
  readonly name?: string;
  readonly frames?: string;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly converted?: boolean;
  readonly existing?: boolean;
  readonly [field: string]: unknown;
}

export interface MediaImporterOptions {
  readonly client: ImportClient;
  readonly schedule: (fn: () => void, ms: number) => () => void;
  readonly toasts: ImportToasts;
  readonly locale: () => Locale;
  // True while the edit guard holds structural edits (a proposal is heard).
  readonly blocked?: () => boolean;
  readonly ids?: { readonly importId?: () => string; readonly trackId?: () => string; readonly clipId?: () => string };
}

interface Entry {
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly lane: Placeholder['lane'];
  readonly position: bigint | null;
  progress: number | null;
  jobId: string | null;
  state: 'importing' | 'done' | 'failed';
  result: ImportResult | null;
  ended: Promise<void>;
  end: () => void;
}

const revisionNumber = (revision: string | undefined | null): number | null => {
  const match = /^r(\d+)$/.exec(revision ?? '');
  return match ? Number(match[1]) : null;
};

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code !== '' ? code : 'error';
};

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export class MediaImporter {
  readonly #options: MediaImporterOptions;
  readonly #listeners = new Set<() => void>();
  readonly #entries: Entry[] = [];
  readonly #seen = new Map<string, { name: string; progress: number | null }>();
  readonly #results: ImportResult[] = [];
  #snapshot: readonly Placeholder[] = Object.freeze([]);
  #cancelPoll: (() => void) | null = null;
  #polling = false;

  constructor(options: MediaImporterOptions) {
    this.#options = options;
  }

  getSnapshot = (): readonly Placeholder[] => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // Test hooks: every placeholder shown so far (its highest progress) and every done job's result.
  seen(): ReadonlyArray<{ readonly name: string; readonly progress: number | null }> {
    return [...this.#seen.values()].map((entry) => ({ ...entry }));
  }

  results(): readonly ImportResult[] {
    return [...this.#results];
  }

  // A drop of accepted files: import each, then place them as the plan says.
  async drop(files: readonly DroppedFile[], plan: DropPlan): Promise<void> {
    if (this.#guarded()) return;
    let fresh = 0;
    const entries = files.map((file, index) => {
      const lane = plan.lanes[index] ?? { trackId: null };
      const newIndex = lane.trackId === null ? fresh++ : null;
      return this.#start(file.name, file.path, { trackId: lane.trackId, newIndex }, plan.position);
    });
    await this.#placeAll(entries, { kind: 'lanes' });
  }

  // The import options' choice: the media list only, on one track one after
  // another from the position, or each file on a new track at the position.
  async import(paths: readonly string[], mode: ImportMode, target?: ImportTarget): Promise<void> {
    if (mode === 'list' || !target) return this.importFiles(paths);
    if (this.#guarded()) return;
    const lane = (index: number): Placeholder['lane'] => (mode === 'track' ? { trackId: target.trackId, newIndex: target.trackId === null ? 0 : null } : { trackId: null, newIndex: index });
    const entries = paths.map((file, index) => this.#start(baseName(file), file, lane(index), target.position));
    await this.#placeAll(entries, mode === 'track' ? { kind: 'track', trackId: target.trackId, position: target.position } : { kind: 'tracks', position: target.position });
  }

  // The media list only: each file imported, nothing placed.
  async importFiles(paths: readonly string[]): Promise<void> {
    if (this.#guarded()) return;
    const entries = paths.map((file) => this.#start(baseName(file), file, null, null));
    await Promise.all(entries.map((entry) => entry.ended));
    for (const entry of entries) this.#remove(entry);
  }

  // Once every import ended: one command.execute for the done files.
  async #placeAll(entries: readonly Entry[], placing: Placing): Promise<void> {
    await Promise.all(entries.map((entry) => entry.ended));
    // A proposal heard by now: the media stay imported, no clip is placed.
    if (!this.#guarded()) {
      const done = entries.filter((entry): entry is Entry & { result: ImportResult } => entry.state === 'done' && entry.result !== null);
      if (done.length > 0) await this.#place(done, placing);
    }
    for (const entry of entries) this.#remove(entry);
  }

  // True, with a toast giving the edit guard's reason, while a proposal is heard.
  #guarded(): boolean {
    if (!this.#options.blocked?.()) return false;
    const text = (locale: Locale) => translator(locale)(GUARD_REASON);
    this.#options.toasts.push(text(this.#options.locale()), text, { kind: 'notice' });
    return true;
  }

  #start(name: string, path: string, lane: Placeholder['lane'], position: bigint | null): Entry {
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const key = (this.#options.ids?.importId ?? (() => randomId('imp')))();
    const entry: Entry = { key, name, path, lane, position, progress: null, jobId: null, state: 'importing', result: null, ended, end };
    this.#entries.push(entry);
    this.#seen.set(key, { name, progress: null });
    this.#publish();
    this.#options.client.request('media.import', { path, clientImportId: key }).then(
      (answer) => {
        const jobId = (answer as { jobId?: unknown } | null)?.jobId;
        if (typeof jobId !== 'string') return this.#fail(entry, 'invalid_response');
        entry.jobId = jobId;
        this.#schedulePoll();
      },
      (error: unknown) => this.#fail(entry, codeOf(error)),
    );
    return entry;
  }

  #schedulePoll(): void {
    if (this.#cancelPoll || this.#polling) return;
    this.#cancelPoll = this.#options.schedule(() => {
      this.#cancelPoll = null;
      void this.#poll();
    }, POLL_MS);
  }

  async #poll(): Promise<void> {
    this.#polling = true;
    const running = this.#entries.filter((entry) => entry.state === 'importing' && entry.jobId !== null);
    await Promise.all(
      running.map((entry) =>
        this.#options.client.request('job.status', { jobId: entry.jobId }).then(
          (status) => this.#status(entry, status as Record<string, unknown> | null),
          (error: unknown) => this.#fail(entry, codeOf(error)),
        ),
      ),
    );
    this.#polling = false;
    if (this.#entries.some((entry) => entry.state === 'importing' && entry.jobId !== null)) this.#schedulePoll();
  }

  #status(entry: Entry, status: Record<string, unknown> | null): void {
    if (entry.state !== 'importing') return;
    const state = status?.state;
    if (state === 'done') {
      const result = status?.result as ImportResult | undefined;
      if (!result || typeof result.mediaId !== 'string') return this.#fail(entry, 'invalid_response');
      entry.state = 'done';
      entry.progress = 1;
      entry.result = result;
      this.#results.push({ ...result });
      this.#publish();
      // A dropped file counts as ended once its media.add revision reached the
      // read model (its placement reads the media there); an imported one at once.
      if (entry.lane === null) entry.end();
      else void this.#reach(result.revision).then(() => entry.end());
      return;
    }
    if (state === 'failed') {
      const error = status?.error as { code?: unknown } | undefined;
      return this.#fail(entry, typeof error?.code === 'string' ? error.code : 'error');
    }
    const progress = status?.progress as { framesDone?: unknown; framesTotal?: unknown } | undefined;
    if (progress && typeof progress.framesDone === 'string' && typeof progress.framesTotal === 'string') {
      const total = Number(progress.framesTotal);
      const done = Number(progress.framesDone);
      entry.progress = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
      this.#publish();
    }
  }

  #fail(entry: Entry, code: string): void {
    if (entry.state !== 'importing') return;
    entry.state = 'failed';
    const text = (locale: Locale) => importFailureLine(code, entry.name, translator(locale));
    this.#options.toasts.push(text(this.#options.locale()), text, { kind: 'error' });
    this.#remove(entry);
    entry.end();
  }

  async #place(entries: ReadonlyArray<Entry & { result: ImportResult }>, placing: Placing): Promise<void> {
    const { client } = this.#options;
    // The head once every done job's revision reached the read model.
    let last: number | null = null;
    let lastRevision: string | undefined;
    for (const entry of entries) {
      const n = revisionNumber(entry.result.revision);
      if (n !== null && (last === null || n > last)) {
        last = n;
        lastRevision = entry.result.revision;
      }
    }
    await this.#reach(lastRevision);
    const snapshot = client.model.getSnapshot();
    if (!snapshot) return;
    const placed: Array<{ entry: Entry; media: { mediaId: string; name?: string; frames: string } }> = [];
    for (const entry of entries) {
      const media = snapshot.entities[`media:${entry.result.mediaId}`] as MediaEntity | undefined;
      const frames = media?.frames ?? entry.result.frames;
      if (typeof frames !== 'string') continue;
      const name = media?.name ?? entry.result.name;
      placed.push({ entry, media: { mediaId: entry.result.mediaId, ...(name !== undefined ? { name } : {}), frames } });
    }
    if (placed.length === 0) return;
    let items: BatchItem[];
    if (placing.kind === 'track') {
      const positions = sequentialPositions(placing.position, placed.map((p) => p.media.frames));
      items = placed.map((p, i) => ({ lane: { trackId: placing.trackId }, group: 0, media: p.media, position: positions[i]! }));
    } else if (placing.kind === 'tracks') {
      items = placed.map((p, i) => ({ lane: { trackId: null }, group: i, media: p.media, position: placing.position }));
    } else {
      items = placed.flatMap((p) => (p.entry.lane && p.entry.position !== null ? [{ lane: { trackId: p.entry.lane.trackId }, group: p.entry.lane.newIndex ?? undefined, media: p.media, position: p.entry.position }] : []));
    }
    const command = batchPlacementCommand(snapshot, items, {
      ...(this.#options.ids?.trackId ? { trackId: this.#options.ids.trackId } : {}),
      ...(this.#options.ids?.clipId ? { clipId: this.#options.ids.clipId } : {}),
    });
    if (!command) return;
    try {
      await client.execute(command.commands, command.expectedRevision);
    } catch (error) {
      const names = placed.map((p) => p.entry.name);
      const code = codeOf(error);
      const message = error instanceof Error ? error.message : '';
      const text = (locale: Locale) => translator(locale)('media.placeFailedFiles', { names: names.join(', '), reason: errorText(code, message, locale) });
      this.#options.toasts.push(text(this.#options.locale()), text, { kind: 'error' });
    }
  }

  // Resolves once the read model's head is at `revision` or later.
  #reach(revision: string | undefined): Promise<void> {
    const want = revisionNumber(revision);
    const model = this.#options.client.model;
    const reached = () => {
      const have = revisionNumber(model.getSnapshot()?.revision);
      return want === null || (have !== null && have >= want);
    };
    if (reached()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const off = model.subscribe(() => {
        if (!reached()) return;
        off();
        resolve();
      });
    });
  }

  #remove(entry: Entry): void {
    const at = this.#entries.indexOf(entry);
    if (at < 0) return;
    this.#entries.splice(at, 1);
    this.#publish();
  }

  #publish(): void {
    for (const entry of this.#entries) {
      const seen = this.#seen.get(entry.key);
      if (seen && entry.progress !== null && (seen.progress === null || entry.progress > seen.progress)) seen.progress = entry.progress;
    }
    this.#snapshot = Object.freeze(
      this.#entries.map((entry) => Object.freeze({ key: entry.key, name: entry.name, progress: entry.progress, lane: entry.lane, position: entry.position })),
    );
    for (const listener of [...this.#listeners]) listener();
  }
}

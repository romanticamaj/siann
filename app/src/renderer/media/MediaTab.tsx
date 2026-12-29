// The right zone's Media tab (m5b-ui-media, m5c-ui-media-meter; UI redesign
// UR-5, 3.0, 10.8, 1, 11.1 "The Media tab"; the mix-ai mockup's media
// section, the reference of 11.2): Cubase's Pool as a tab. Ported from the
// mockup's markup:
//
//   div.media-tab
//     div.mtool     the search, the All N / Unused N filter (.seg) and
//                   "Import audio files…" (.btn)
//     div.mhead     Waveform, Name, Length, Ch., Use
//     div.mlist     a row per file being imported (.mprog: its name, a bar
//                   in --play and its percentage), then one .mrow per media:
//                   canvas.wf (drawn once from the peak pyramid), .nm, the
//                   length, the channel badge (.chn) and the use count or
//                   "Unused"; the empty project's drop zone (.mdrop)
//     div.mfoot     the selected file and why Remove cannot (.who), Insert
//                   at cursor (Enter), Rename (F2) and Remove
//
// One row is selected at a time, with the pointer or the keyboard (the rows
// are a listbox with one tab stop: the arrows, Home and End move the
// selection, Enter or Space selects the focused row). Insert at cursor is one command.execute:
// clip.place at the transport's position on the selected audio track, or
// track.add named after the media plus clip.place. Enter and F2 are
// right-zone key commands registered while the tab shows with a row
// selected. A row drags to the event display; a double-click on a name
// renames it. Files dropped on the tab, or chosen with Import, go through the
// import options (model/import-options.ts). A part whose capability is
// missing is left out and takes no space (11.2): the waveform column without
// features.peaks, Insert, Rename and Remove without clip.place, media.rename
// and media.remove. On an engine without media.import nothing of it is in the
// DOM (Shell keeps the tab's box empty). While a proposal is heard the edit
// guard holds Import, Insert, the drag, the rename and Remove, each disabled
// with the guard's reason; the search, the filter and the selection stay.

import { mediaRemovedWords } from '../model/removal-words';
import type { UndoOffer } from '../model/undo-offer';
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from 'react';

import type { Locale } from '../i18n/locale';
import { refusalLine } from '../i18n/errors';
import { localeStore, translator, useT, type T } from '../i18n/t';
import { keyOf } from '../keys/chord-label';
import type { CommandRegistry } from '../keys/commands';
import type { MediaEntity, TrackEntity } from '../model/document';
import type { ImportOptions } from '../model/import-options';
import { acceptedFormats, MEDIA_ROW_TYPE, splitDrop, type DroppedFile, type MediaBridge } from '../model/media-bridge';
import { formatList, refusedLine, type ImportClient, type ImportToasts, type MediaImporter, type Placeholder } from '../model/media-import';
import type { PeakPyramid } from '../model/peaks';
import type { Snapshot } from '../model/read-model';
import { useEditGuard } from '../plans/heard-context';
import { CapabilitiesContext, useCapabilities } from '../shell/Capable';
import type { TimelineCommand } from '../timeline/commands';
import { placementCommand, type PlacementIds } from '../timeline/media-drop';
import { waveformColumns } from '../timeline/waveform';
import { TOKENS } from '../tokens';

// The peak pyramids by content hash (model/peaks-cache.ts).
export interface MediaPeaks {
  get(contentHash: string): PeakPyramid | null;
  subscribe(listener: () => void): () => void;
}
import { pendingReveal, revealState, subscribeRevealed, takeReveal } from './reveal';

// What the window gives the Media tab and the event display: the preload
// bridge (null in a plain browser tab), the importer, the toasts, and the
// peaks, the import options and where an insert lands (absent in tests).
export interface MediaHost {
  readonly bridge: MediaBridge | null;
  readonly importer: MediaImporter;
  readonly toasts: ImportToasts;
  readonly peaks?: MediaPeaks;
  readonly options?: ImportOptions;
  // The selected track and the transport's position, for Insert at cursor.
  readonly cursor?: () => { readonly trackId: string | null; readonly position: bigint };
  // Remove is not asked: its done message offers Undo (m5c-ui-feedback-window).
  readonly undoOffer?: UndoOffer | null;
}

export interface MediaRow {
  readonly id: string;
  // The media's name, or its id when it has none.
  readonly name: string;
  readonly frames: string;
  readonly channels: number;
  readonly sampleRate: number;
  readonly contentHash: string;
  // The clips of the document that play it.
  readonly uses: number;
}

export type MediaFilter = 'all' | 'unused';

function allRows(snapshot: Snapshot): MediaRow[] {
  const uses = new Map<string, number>();
  for (const clip of snapshot.clips) uses.set(clip.mediaId, (uses.get(clip.mediaId) ?? 0) + 1);
  return snapshot.media.map((media) => ({
    id: media.id,
    name: media.name ? media.name : media.id,
    frames: media.frames,
    channels: media.channels,
    sampleRate: media.sampleRate,
    contentHash: media.contentHash,
    uses: uses.get(media.id) ?? 0,
  }));
}

// The rows, in the document's media order, whose name or id holds the query
// (any case), all or the unused only.
export function mediaRows(snapshot: Snapshot | null, query: string, filter: MediaFilter = 'all'): MediaRow[] {
  if (!snapshot) return [];
  const wanted = query.trim().toLowerCase();
  return allRows(snapshot).filter(
    (row) => (filter === 'all' || row.uses === 0) && (wanted === '' || row.name.toLowerCase().includes(wanted) || row.id.toLowerCase().includes(wanted)),
  );
}

// The filter's counts.
export function mediaCounts(snapshot: Snapshot | null): { readonly all: number; readonly unused: number } {
  if (!snapshot) return { all: 0, unused: 0 };
  const rows = allRows(snapshot);
  return { all: rows.length, unused: rows.filter((row) => row.uses === 0).length };
}

// What a pending Show in Media needs (UI redesign 11.1, "The clip's menu"):
// 'scroll' to its row when the list shows it, 'clear' the search or the
// Unused filter that hides it, 'drop' the request for a file no longer in the
// session, 'wait' before the first snapshot.
export function revealStep(snapshot: Snapshot | null, query: string, mediaId: string, filter: MediaFilter = 'all'): 'scroll' | 'clear' | 'drop' | 'wait' {
  if (!snapshot) return 'wait';
  if (!snapshot.media.some((media) => media.id === mediaId)) return 'drop';
  return mediaRows(snapshot, query, filter).some((row) => row.id === mediaId) ? 'scroll' : 'clear';
}

// media.rename with the trimmed name; nothing for an empty or unchanged one.
export function renameMediaCommand(snapshot: Snapshot | null, mediaId: string, name: string): TimelineCommand | null {
  const media = snapshot?.entities[`media:${mediaId}`] as MediaEntity | undefined;
  const next = name.trim();
  if (!snapshot || !media || next === '' || next === media.name) return null;
  return { expectedRevision: snapshot.revision, commands: [{ op: 'media.rename', mediaId, name: next }] };
}

// media.remove for media no clip plays; nothing otherwise.
export function removeMediaCommand(snapshot: Snapshot | null, mediaId: string): TimelineCommand | null {
  if (!snapshot || !snapshot.entities[`media:${mediaId}`]) return null;
  if (snapshot.clips.some((clip) => clip.mediaId === mediaId)) return null;
  return { expectedRevision: snapshot.revision, commands: [{ op: 'media.remove', mediaId }] };
}

// Insert at cursor: clip.place at `position` on the selected audio track, or
// a new track named after the media (no track selected, an instrument track,
// or one that went away).
export function insertAtCursorCommand(snapshot: Snapshot | null, mediaId: string, trackId: string | null, position: bigint, ids: PlacementIds = {}): TimelineCommand | null {
  const media = snapshot?.entities[`media:${mediaId}`] as MediaEntity | undefined;
  if (!snapshot || !media) return null;
  const track = trackId === null ? undefined : (snapshot.entities[`track:${trackId}`] as TrackEntity | undefined);
  const audio = track !== undefined && track.kind !== 'instrument';
  return placementCommand(snapshot, { trackId: audio ? trackId : null }, { mediaId, name: media.name ? media.name : media.id, frames: media.frames }, position, ids);
}

interface MediaActionsOptions {
  readonly client: Pick<ImportClient, 'execute' | 'model'>;
  readonly toasts: ImportToasts;
  readonly locale: () => Locale;
  readonly undoOffer?: UndoOffer | null;
}

// Rename, Remove and Insert through command.execute; a refusal is a toast.
// Remove raises a done message (the file stays on the computer) with Undo.
export class MediaActions {
  readonly #options: MediaActionsOptions;

  constructor(options: MediaActionsOptions) {
    this.#options = options;
  }

  async rename(mediaId: string, name: string): Promise<void> {
    await this.#send(renameMediaCommand(this.#options.client.model.getSnapshot(), mediaId, name));
  }

  async remove(mediaId: string): Promise<void> {
    const snapshot = this.#options.client.model.getSnapshot();
    const entity = snapshot?.media.find((m) => m.id === mediaId);
    const name = entity?.name ? entity.name : mediaId;
    const result = await this.#send(removeMediaCommand(snapshot, mediaId));
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (this.#options.undoOffer && typeof revision === 'string') {
      this.#options.undoOffer.offer(revision, (l) => mediaRemovedWords(name, translator(l)).text, (l) => mediaRemovedWords(name, translator(l)).detail);
    }
  }

  async insert(mediaId: string, trackId: string | null, position: bigint): Promise<void> {
    await this.#send(insertAtCursorCommand(this.#options.client.model.getSnapshot(), mediaId, trackId, position));
  }

  async #send(command: TimelineCommand | null): Promise<unknown> {
    if (!command) return null;
    try {
      return await this.#options.client.execute(command.commands, command.expectedRevision);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const message = error instanceof Error ? error.message : '';
      const text = (locale: Locale) => refusalLine(typeof code === 'string' ? code : null, message, locale);
      this.#options.toasts.push(text(this.#options.locale()), text, { kind: 'error' });
      return null;
    }
  }
}

// The length as the mockup writes it: m:ss.d.
export function formatMediaLength(frames: string, sampleRate: number): string {
  if (!(sampleRate > 0)) return '?';
  const tenths = Math.round((Number(frames) / sampleRate) * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = tenths - minutes * 600;
  const seconds = Math.floor(rest / 10);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${rest % 10}`;
}

// A row's waveform: drawn once from the media's peak pyramid when it is
// there (and again when its size changes), in the mockup's green.
function Waveform({ hash, frames, peaks }: { hash: string; frames: string; peaks: MediaPeaks | undefined }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !peaks) return undefined;
    let drawn = '';
    const draw = () => {
      const pyramid = peaks.get(hash);
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (!pyramid || width === 0 || height === 0) return;
      const ratio = window.devicePixelRatio || 1;
      const key = `${width}x${height}@${ratio}`;
      if (key === drawn) return;
      drawn = key;
      el.width = Math.round(width * ratio);
      el.height = Math.round(height * ratio);
      const context = el.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const length = Number(frames);
      const mid = height / 2;
      const { columns } = waveformColumns(pyramid, { sourceStart: 0, length, framesPerPixel: length / width, ratio, x: 0, clipLeft: 0, clipRight: width, mid, half: mid });
      context.fillStyle = TOKENS['track-4'];
      for (const column of columns) context.fillRect(column.x, mid - column.outerSpan.up, column.w, column.outerSpan.up + column.outerSpan.down);
    };
    draw();
    const off = peaks.subscribe(draw);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw);
    observer?.observe(el);
    return () => {
      off();
      observer?.disconnect();
    };
  }, [hash, frames, peaks]);
  return <canvas ref={canvas} className="wf" aria-hidden="true" />;
}

export interface MediaTabViewProps {
  readonly rows: readonly MediaRow[];
  readonly counts: { readonly all: number; readonly unused: number };
  readonly filter: MediaFilter;
  readonly query: string;
  readonly importing: readonly Placeholder[];
  readonly selected: string | null;
  readonly can: { readonly rename: boolean; readonly remove: boolean; readonly place: boolean; readonly insert: boolean; readonly waveform: boolean };
  readonly canImport: boolean;
  // The media whose name is being edited.
  readonly renaming: string | null;
  // The edit guard's reason while a proposal is heard (every edit held), null otherwise.
  readonly guard: string | null;
  // The formats the engine imports and the session's rate (the drop zone's text).
  readonly formats: readonly string[];
  readonly sessionRate: number;
  readonly peaks?: MediaPeaks;
  readonly t: T;
  readonly onQuery: (query: string) => void;
  readonly onFilter: (filter: MediaFilter) => void;
  readonly onSelect: (mediaId: string) => void;
  readonly onImport: () => void;
  readonly onInsert: (mediaId: string) => void;
  readonly onStartRename: (mediaId: string) => void;
  readonly onRename: (mediaId: string, name: string) => void;
  readonly onCancelRename: () => void;
  readonly onRemove: (mediaId: string) => void;
  readonly onDragStart: (mediaId: string, event: DragEvent<HTMLElement>) => void;
  readonly onDragOver?: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop?: (event: DragEvent<HTMLElement>) => void;
}

const khz = (rate: number) => String(Number((rate / 1000).toFixed(1)));

// A row's keys (the listbox's roving tabindex; 11.2, what works today keeps
// working: Insert, Rename and Remove need a selected row). Up, Down, Home and
// End select the neighbour and move the focus to it. Enter or Space on a row
// that is not selected selects it, and the window's commands do not see the
// key (Enter would insert the previous selection, Space would play). On the
// selected row both go on to the window: Enter is Insert at cursor. A chord
// with a modifier is a command's (Alt+Down: the next plan step), and a key in
// the rename field is the field's.
function rowKey(event: KeyboardEvent<HTMLElement>, id: string, selected: boolean, rows: readonly MediaRow[], select: (id: string) => void): void {
  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const at = rows.findIndex((row) => row.id === id);
  const to = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null;
  if (to !== null) {
    event.preventDefault();
    const next = rows[to];
    if (!next || to === at) return;
    select(next.id);
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-testid="media-row-${next.id}"]`)?.focus();
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && !selected) {
    event.preventDefault();
    event.stopPropagation();
    select(id);
  }
}

// The tab's content, without effects.
export function MediaTabView(props: MediaTabViewProps) {
  const { rows, counts, filter, query, importing, selected, can: allowed, canImport, renaming: editing, guard, formats, sessionRate, peaks, t } = props;
  const held = guard !== null;
  const can = allowed;
  const renaming = held ? null : editing;
  const chosen = selected === null ? undefined : rows.find((row) => row.id === selected);
  const empty = counts.all === 0 && importing.length === 0;
  const who = chosen ? (chosen.uses > 0 ? t('media.whoUsed', { name: chosen.name, count: chosen.uses }) : t('media.whoUnused', { name: chosen.name })) : t('media.selectFile');
  return (
    <div className={can.waveform ? 'media-tab' : 'media-tab nowf'} data-testid="media-tab" aria-label={t('media.label')} onDragOver={props.onDragOver} onDrop={props.onDrop}>
      <div className="mtool">
        <input
          type="search"
          data-testid="media-search"
          aria-label={t('media.search')}
          placeholder={t('media.search')}
          value={query}
          onChange={(event) => props.onQuery(event.target.value)}
        />
        <div className="seg" data-testid="media-filter" role="group" aria-label={t('media.label')}>
          <button type="button" data-testid="media-filter-all" aria-pressed={filter === 'all'} onClick={() => props.onFilter('all')}>
            {t('media.filterAll', { count: counts.all })}
          </button>
          <button type="button" data-testid="media-filter-unused" aria-pressed={filter === 'unused'} onClick={() => props.onFilter('unused')}>
            {t('media.filterUnused', { count: counts.unused })}
          </button>
        </div>
        {canImport ? (
          <button type="button" className="btn" data-testid="media-import" disabled={held} title={guard ?? undefined} onClick={() => (held ? undefined : props.onImport())}>
            {t('media.importFiles')}
          </button>
        ) : null}
      </div>
      {empty ? null : (
        <div className="mhead" aria-hidden="true">
          {can.waveform ? <span>{t('media.colWaveform')}</span> : null}
          <span>{t('media.colName')}</span>
          <span className="r">{t('media.colLength')}</span>
          <span>{t('media.colChannels')}</span>
          <span className="r">{t('media.colUses')}</span>
        </div>
      )}
      <div className="mlist" role="listbox" aria-label={t('media.label')} data-testid="media-list">
        {importing.map((file) => {
          const percent = file.progress === null ? 0 : Math.round(file.progress * 100);
          return (
            <div key={file.key} className="mrow" data-testid={`media-importing-${file.key}`}>
              <span className="wf" />
              <span className="mprog">
                <span className="nm" dir="auto">
                  {file.name}
                </span>
                <span className="bar">
                  <i style={{ width: `${percent}%` }} />
                </span>
                <span className="num">{t('media.importingPercent', { percent })}</span>
              </span>
            </div>
          );
        })}
        {rows.map((row) => {
          const on = row.id === selected;
          const draggable = can.place && !held;
          return (
            <div
              key={row.id}
              className={on ? 'mrow sel' : 'mrow'}
              role="option"
              aria-selected={on}
              tabIndex={on || (selected === null && row === rows[0]) ? 0 : -1}
              data-testid={`media-row-${row.id}`}
              draggable={draggable ? true : undefined}
              onDragStart={draggable ? (event: DragEvent<HTMLElement>) => props.onDragStart(row.id, event) : undefined}
              onClick={() => props.onSelect(row.id)}
              onKeyDown={(event: KeyboardEvent<HTMLElement>) => rowKey(event, row.id, on, rows, props.onSelect)}
            >
              {can.waveform ? <Waveform hash={row.contentHash} frames={row.frames} peaks={peaks} /> : null}
              <span className="nm" data-testid={`media-name-${row.id}`} dir="auto" title={row.name} onDoubleClick={can.rename && !held ? () => props.onStartRename(row.id) : undefined}>
                {renaming === row.id ? (
                  <input
                    type="text"
                    data-testid="media-rename-input"
                    aria-label={t('media.rename', { name: row.name })}
                    defaultValue={row.name}
                    autoFocus
                    onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        event.stopPropagation();
                        props.onRename(row.id, event.currentTarget.value);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        props.onCancelRename();
                      }
                    }}
                    onBlur={() => props.onCancelRename()}
                  />
                ) : (
                  row.name
                )}
              </span>
              <span className="r num">{formatMediaLength(row.frames, row.sampleRate)}</span>
              <span className="chn" title={row.channels === 1 ? t('media.mono') : t('media.stereo')}>
                {row.channels === 1 ? t('media.monoBadge') : t('media.stereoBadge')}
              </span>
              <span className={row.uses > 0 ? 'r num' : 'r unused'}>{row.uses > 0 ? String(row.uses) : t('media.unused')}</span>
            </div>
          );
        })}
        {rows.length === 0 && !empty ? <p className="mnone">{t('media.noMatch')}</p> : null}
        {empty ? (
          <div className="mdrop" data-testid="media-drop-zone">
            <b>{t('media.dropTitle')}</b>
            <span>{t('media.dropBody', { formats: formatList(formats, t) })}</span>
            <small>{t('media.dropRate', { khz: khz(sessionRate) })}</small>
          </div>
        ) : null}
      </div>
      {empty ? null : (
        <div className="mfoot">
          <span className="who" id="media-who" data-testid="media-who" dir="auto">
            {who}
          </span>
          {can.insert ? (
            <button type="button" className="btn small" data-testid="media-insert" disabled={held || !chosen} title={guard ?? undefined} onClick={() => (chosen && !held ? props.onInsert(chosen.id) : undefined)}>
              {t('media.insert')}
              <kbd>{keyOf('media.insert')}</kbd>
            </button>
          ) : null}
          {can.rename ? (
            <button type="button" className="btn small" data-testid="media-rename" disabled={held || !chosen} title={guard ?? undefined} onClick={() => (chosen && !held ? props.onStartRename(chosen.id) : undefined)}>
              {t('media.renameAction')}
              <kbd>{keyOf('media.rename')}</kbd>
            </button>
          ) : null}
          {can.remove ? (
            <button
              type="button"
              className="btn small danger"
              data-testid="media-remove"
              disabled={held || !chosen || chosen.uses > 0}
              title={guard ?? undefined}
              aria-describedby="media-who"
              onClick={() => (chosen && !held && chosen.uses === 0 ? props.onRemove(chosen.id) : undefined)}
            >
              {t('media.remove')}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export interface MediaTabProps {
  readonly client: Pick<ImportClient, 'execute' | 'model'>;
  // null in a plain browser tab before the importer exists.
  readonly media: MediaHost | null;
  // The window's key commands: Enter and F2 in the right zone while a row is selected.
  readonly commands?: CommandRegistry;
}

const NO_IMPORTS: readonly Placeholder[] = Object.freeze([]);
const noImports = () => NO_IMPORTS;
const noSubscribe = () => () => undefined;

// A button, a field or the rename input has the focus: Enter and F2 are theirs.
function focusTakesKeys(): boolean {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

export function MediaTab({ client, media, commands }: MediaTabProps) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const capabilities = useContext(CapabilitiesContext);
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
  const importer = media?.importer;
  const importing = useSyncExternalStore(importer ? importer.subscribe : noSubscribe, importer ? importer.getSnapshot : noImports, importer ? importer.getSnapshot : noImports);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const reveal = useSyncExternalStore(subscribeRevealed, revealState, revealState);
  // Show in Media selects its row and scrolls it into view (11.1), once per
  // reveal: a search or the Unused filter that hides the row is cleared
  // first, and the request is taken when the row is in the DOM (the tab may
  // mount after it). The row is the tab's one selection, so the footer names
  // it and Insert, Rename and Remove act on it.
  useEffect(() => {
    const pending = pendingReveal();
    if (!pending || pending.mediaId === null) return;
    const step = revealStep(snapshot, query, pending.mediaId, filter);
    if (step === 'wait') return;
    if (step === 'clear') {
      setQuery('');
      setFilter('all');
      return;
    }
    if (step === 'scroll') {
      const row = document.querySelector(`[data-testid="media-tab"] [data-testid="media-row-${CSS.escape(pending.mediaId)}"]`);
      if (!row) return;
      setSelected(pending.mediaId);
      row.scrollIntoView({ block: 'nearest' });
    }
    takeReveal(pending.seq);
  }, [reveal, snapshot, query, filter]);
  const actions = useMemo(
    () => new MediaActions({ client, toasts: media?.toasts ?? { push: () => 0 }, locale: () => localeStore().getSnapshot(), undoOffer: media?.undoOffer ?? null }),
    [client, media],
  );
  const bridge = media?.bridge ?? null;
  const rows = mediaRows(snapshot, query, filter);
  const chosen = selected !== null && snapshot?.entities[`media:${selected}`] ? selected : null;
  const allowed = {
    rename: can.command('media.rename'),
    remove: can.command('media.remove'),
    place: can.command('clip.place') && bridge !== null,
    insert: can.command('clip.place') && can.command('track.add'),
    waveform: can.feature('peaks'),
  };
  const insert = (mediaId: string) => {
    const cursor = media?.cursor?.() ?? { trackId: null, position: 0n };
    void actions.insert(mediaId, cursor.trackId, cursor.position);
  };
  // The key commands read the latest state.
  const latest = useRef({ chosen, guard, allowed, insert });
  latest.current = { chosen, guard, allowed, insert };
  useEffect(() => {
    if (!commands) return undefined;
    const off = [
      commands.register('right', 'media.insert', () => {
        const { chosen: id, guard: held, allowed: ok, insert: run } = latest.current;
        if (id === null || held !== null || !ok.insert || focusTakesKeys()) return false;
        run(id);
        return true;
      }),
      commands.register('right', 'media.rename', () => {
        const { chosen: id, guard: held, allowed: ok } = latest.current;
        if (id === null || held !== null || !ok.rename || focusTakesKeys()) return false;
        setRenaming(id);
        return true;
      }),
    ];
    return () => off.forEach((dispose) => dispose());
  }, [commands]);
  if (!can.has('media.import')) return null;
  const formats = acceptedFormats(capabilities);
  const options = media?.options;
  const importPaths = (paths: readonly string[]) => {
    if (paths.length === 0 || !importer) return;
    if (options) options.request(paths);
    else void importer.importFiles(paths);
  };
  const carriesFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  return (
    <MediaTabView
      rows={rows}
      counts={mediaCounts(snapshot)}
      filter={filter}
      query={query}
      importing={importing}
      selected={chosen}
      can={allowed}
      canImport={bridge !== null && importer !== undefined}
      renaming={renaming}
      guard={guard}
      formats={formats}
      sessionRate={snapshot?.root?.sampleRate ?? 48000}
      peaks={media?.peaks}
      t={t}
      onQuery={setQuery}
      onFilter={setFilter}
      onSelect={setSelected}
      onImport={() => {
        if (!bridge || !importer) return;
        void bridge.choose({ formats, label: t('media.formats') }).then(importPaths);
      }}
      onInsert={insert}
      onStartRename={setRenaming}
      onRename={(mediaId, name) => {
        setRenaming(null);
        void actions.rename(mediaId, name);
      }}
      onCancelRename={() => setRenaming(null)}
      onRemove={(mediaId) => void actions.remove(mediaId)}
      onDragStart={(mediaId, event) => {
        event.dataTransfer?.setData(MEDIA_ROW_TYPE, mediaId);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event) || !bridge) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(event) => {
        if (!carriesFiles(event) || !bridge || !media) return;
        event.preventDefault();
        if (guard !== null) {
          media.toasts.push(guard, undefined, { kind: 'notice' });
          return;
        }
        const files: DroppedFile[] = Array.from(event.dataTransfer.files ?? []).map((file) => ({ name: file.name, path: bridge.pathForFile(file) }));
        const { accepted, refused } = splitDrop(files, formats);
        for (const file of refused) {
          const text = (locale: Locale) => refusedLine(file.name, formats, translator(locale));
          media.toasts.push(text(localeStore().getSnapshot()), text, { kind: 'error' });
        }
        importPaths(accepted.map((file) => file.path));
      }}
    />
  );
}

// The track list's commands (UI redesign spec 3.3): a new track's id (a
// client-chosen trk_ id of 16 lowercase hex digits, as clip ids are chosen)
// and its default names, the catalog's with the next free numbers (the add is
// add-track.ts, from the panel); renaming is track.rename with the snapshot's
// revision as expectedRevision, and nothing when the new name is empty or
// unchanged. Framework-free.

import type { TrackEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import type { TimelineCommand } from './commands';

// A track a dropped file makes (media-drop.ts); the add panel asks.
export const NEW_TRACK_CHANNELS = 2;

export function newTrackId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `trk_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// The default names with the lowest numbers none of `taken` carries.
export function freeNames(taken: ReadonlySet<string>, name: (n: number) => string, count: number): string[] {
  const names: string[] = [];
  for (let n = 1; names.length < count; n += 1) {
    const candidate = name(n);
    if (!taken.has(candidate)) names.push(candidate);
  }
  return names;
}

export function nextTrackNames(snapshot: Snapshot, name: (n: number) => string, count: number): string[] {
  return freeNames(new Set(snapshot.tracks.map((track) => track.name)), name, count);
}

export function renameTrackCommand(snapshot: Snapshot, trackId: string, name: string): TimelineCommand | null {
  const track = snapshot.entities[`track:${trackId}`] as TrackEntity | undefined;
  const next = name.trim();
  if (!track || track.schema !== 'siann.entity.track.v1' || next === '' || next === track.name) return null;
  return { expectedRevision: snapshot.revision, commands: [{ op: 'track.rename', trackId, name: next }] };
}

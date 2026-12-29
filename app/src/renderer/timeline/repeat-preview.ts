// Where Repeat's copies go (m5c-ui-feedback-window; UI redesign 3.2 and 11.1;
// the arrange mockup's dialogs, section 12): the count, 1 to MAX_REPEAT, and
// the copies' range from the first copy's start to the last copy's end in the
// ruler's bar.beat.sixteenth, with the first clip of the same track a copy
// would overlap (a copy that only touches one does not). Framework-free.

import type { Snapshot } from '../model/read-model';
import { audioClips, MAX_REPEAT, span } from './edit-commands';
import { formatPosition, framesToTicks } from './musical-time';

export interface RepeatPreview {
  readonly count: number;
  readonly first: string;
  readonly last: string;
  // The track and where the clip a copy overlaps starts; null when none.
  readonly overlap: { readonly trackId: string; readonly at: string } | null;
}

// A whole count in range, or null.
export function parseRepeatCount(text: string): number | null {
  if (!/^\s*\d+\s*$/.test(text)) return null;
  const count = Number(text);
  return count >= 1 && count <= MAX_REPEAT ? count : null;
}

export function stepRepeatCount(count: number, delta: number): number {
  return Math.min(MAX_REPEAT, Math.max(1, count + delta));
}

function position(frames: bigint, snapshot: Snapshot): string {
  const ticks = framesToTicks(Number(frames), snapshot.root?.tempo ?? [], snapshot.root?.sampleRate ?? 48000);
  return formatPosition(ticks).split('.').slice(0, 3).join('.');
}

export function repeatPreview(snapshot: Snapshot, clipIds: readonly string[], count: number): RepeatPreview | null {
  const clips = audioClips(snapshot, clipIds);
  const range = span(clips);
  if (!range || count < 1) return null;
  const by = range.end - range.start;
  const selected = new Set(clips.map((c) => c.id));
  const others = snapshot.clips.filter((c) => !selected.has(c.id) && c.position.domain === 'audio');
  let overlap: { trackId: string; start: bigint } | null = null;
  for (let k = 1n; k <= BigInt(count) && overlap === null; k += 1n) {
    for (const clip of clips) {
      const start = BigInt(clip.position.value) + k * by;
      const end = start + BigInt(clip.length);
      for (const other of others) {
        if (other.trackId !== clip.trackId) continue;
        const os = BigInt(other.position.value);
        const oe = os + BigInt(other.length);
        if (start < oe && os < end && (overlap === null || os < overlap.start)) overlap = { trackId: other.trackId, start: os };
      }
    }
  }
  return {
    count,
    first: position(range.start + by, snapshot),
    last: position(range.end + BigInt(count) * by, snapshot),
    overlap: overlap ? { trackId: overlap.trackId, at: position(overlap.start, snapshot) } : null,
  };
}

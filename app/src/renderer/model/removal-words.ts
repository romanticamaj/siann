// The done message of a removal (m5c-ui-feedback-window; UI redesign 11.1,
// "What is not asked"): what was removed, and what went with it. Tracks:
// their clips and automation lanes. A bus: the sends removed and the outputs
// moved to the main output. A media file: it stays on the computer. Clips:
// how many.

import type { T } from '../i18n/t';
import type { RemovalSummary } from '../mixer/bus-commands';
import type { Snapshot } from './read-model';

export interface RemovalWords {
  readonly text: string;
  readonly detail: string;
}

export function trackRemovalCounts(snapshot: Snapshot, trackIds: readonly string[]): { clips: number; lanes: number } {
  const ids = new Set(trackIds);
  const refs = new Set(trackIds.map((id) => `track:${id}`));
  return {
    clips: snapshot.clips.filter((c) => ids.has(c.trackId)).length,
    lanes: (snapshot.automationLanes ?? []).filter((l) => refs.has((l as { target?: { ref?: string } }).target?.ref ?? '')).length,
  };
}

export function tracksRemovedWords(names: readonly string[], counts: { clips: number; lanes: number }, t: T): RemovalWords {
  const text = names.length === 1 ? t('removed.track', { name: names[0]! }) : t('removed.tracks', { count: names.length });
  const clips = counts.clips > 0 ? t('removed.clipCount', { count: counts.clips }) : null;
  const lanes = counts.lanes > 0 ? t('removed.laneCount', { count: counts.lanes }) : null;
  const things = clips && lanes ? t('removed.both', { clips, lanes }) : (clips ?? lanes);
  return { text, detail: things ? t('removed.wentWith', { things }) : '' };
}

export function busRemovedWords(name: string, summary: RemovalSummary, t: T): RemovalWords {
  const sep = t('removed.listSep');
  const sends = summary.sends.join(sep);
  const outputs = [...summary.tracks, ...summary.buses].join(sep);
  const detail = sends && outputs ? t('removed.busBoth', { sends, outputs }) : sends ? t('removed.busSends', { names: sends }) : outputs ? t('removed.busOutputs', { names: outputs }) : '';
  return { text: t('removed.bus', { name }), detail };
}

export function mediaRemovedWords(name: string, t: T): RemovalWords {
  return { text: t('removed.media', { name }), detail: t('removed.mediaKept') };
}

export function clipsRemovedWords(count: number, t: T): RemovalWords {
  return { text: t('removed.clips', { count }), detail: '' };
}

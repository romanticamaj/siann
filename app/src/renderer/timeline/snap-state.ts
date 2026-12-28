// What snapping does, in words (m5c-ui-toolbar-ruler; UI redesign 11.1, "What
// snapping does"): the sentence of the toolbar's hint and the value the grid
// field shows. The grid value is named for Grid and Grid Relative only,
// "triplet" only where Triplets apply, and with snap off the modifier that
// skips snapping once, from the tool modifiers table (TOOL_MODIFIERS.noSnap).
// Pure.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import { formatModifier, type Platform } from '../keys/chord-label';
import { TOOL_MODIFIERS } from '../keys/tool-modifiers';
import { tripletApplies, type GridType, type SnapSettings, type SnapType } from './snap';

export const SNAP_TYPE_LABELS: Readonly<Record<SnapType, MessageKey>> = {
  grid: 'snap.typeGrid',
  gridRelative: 'snap.typeGridRelative',
  events: 'snap.typeEvents',
  cursor: 'snap.typeCursor',
};

export const SNAP_TYPE_HINTS: Readonly<Record<SnapType, MessageKey>> = {
  grid: 'snap.typeGridHint',
  gridRelative: 'snap.typeGridRelativeHint',
  events: 'snap.typeEventsHint',
  cursor: 'snap.typeCursorHint',
};

// The words of Bar, Beat and Adapt to Zoom; a note value is its own text.
const GRID_WORDS: Readonly<Partial<Record<GridType, MessageKey>>> = {
  bar: 'grid.bar',
  beat: 'grid.beat',
  adapt: 'grid.adapt',
};

// A grid value as the grid menu names it.
export function gridLabel(t: T, grid: GridType): string {
  const word = GRID_WORDS[grid];
  return word ? t(word) : grid;
}

// The grid field's value: 1/16, 1/16T with triplets, Bar, Beat, Adapt to Zoom.
export function gridFieldText(t: T, snap: SnapSettings): string {
  const label = gridLabel(t, snap.grid);
  return snap.triplet === true && tripletApplies(snap.grid) ? t('grid.tripletValue', { value: label }) : label;
}

// The toolbar's hint: what snapping does now.
export function snapHint(t: T, snap: SnapSettings, platform: Platform): string {
  if (!snap.on) return t('snap.hintOff', { key: formatModifier(TOOL_MODIFIERS.noSnap, platform) });
  const kind = snap.type ?? 'grid';
  const type = t(SNAP_TYPE_LABELS[kind]);
  if (kind !== 'grid' && kind !== 'gridRelative') return t('snap.hintType', { type });
  if (snap.grid === 'adapt') return t('snap.hintAdapt', { type });
  const value = gridLabel(t, snap.grid);
  return snap.triplet === true && tripletApplies(snap.grid) ? t('snap.hintTriplet', { type, value }) : t('snap.hintGrid', { type, value });
}

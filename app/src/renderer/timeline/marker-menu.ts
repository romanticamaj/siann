// The marker head's Go to list and a marker's menu (m5c-ui-toolbar-ruler; UI
// redesign 11.1, "The marker head and its menus"; ruler-markers' go-to list
// and marker menu). Go to lists the position markers in position order, each
// with its position (bar.beat) and the preset's key for 3 to 9, then the
// cycle markers, each setting the locators to its range. A marker's menu has
// Rename (double-click), Move cursor to marker, for a cycle marker Set
// locators to this range and Zoom to this range, a separator and Delete
// marker; Rename and Delete are held by the edit guard, the view items never.
// Pure.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import { keyOf, type Platform } from '../keys/chord-label';
import type { CommandId } from '../keys/commands';
import type { MarkerEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { barBeat, type LocatorRange } from './locators';
import type { MenuItem } from './ruler-menu';

export interface GoToEntry {
  readonly markerId: string;
  readonly position: string;
  readonly label: string;
  readonly key: string;
  readonly frame: bigint;
}

export interface GoToCycleEntry extends GoToEntry {
  readonly range: LocatorRange;
}

export interface GoToList {
  readonly position: readonly GoToEntry[];
  readonly cycle: readonly GoToCycleEntry[];
}

const GO_TO_KEYS: Readonly<Record<number, CommandId>> = {
  3: 'marker.goTo3',
  4: 'marker.goTo4',
  5: 'marker.goTo5',
  6: 'marker.goTo6',
  7: 'marker.goTo7',
  8: 'marker.goTo8',
  9: 'marker.goTo9',
};

const isCycle = (marker: MarkerEntity): marker is MarkerEntity & { readonly length: string } => typeof marker.length === 'string';

// "N  name" (two spaces, as the marker row draws it), "(unnamed)" for no name.
export function markerEntryLabel(marker: MarkerEntity, t: T): string {
  return `${marker.number}  ${marker.name === '' ? t('markers.unnamed') : marker.name}`;
}

export function goToList(snapshot: Snapshot, t: T, platform: Platform): GoToList {
  const tempo = snapshot.root?.tempo ?? [];
  const rate = snapshot.root?.sampleRate ?? 48000;
  const sorted = [...(snapshot.markers ?? [])].sort((a, b) => {
    const d = BigInt(a.position) - BigInt(b.position);
    return d < 0n ? -1 : d > 0n ? 1 : a.number - b.number;
  });
  const entry = (m: MarkerEntity): GoToEntry => {
    const frame = BigInt(m.position);
    const command = isCycle(m) ? undefined : GO_TO_KEYS[m.number];
    return { markerId: m.id, position: barBeat(frame, tempo, rate), label: markerEntryLabel(m, t), key: command ? keyOf(command, platform) : '', frame };
  };
  return {
    position: sorted.filter((m) => !isCycle(m)).map(entry),
    cycle: sorted.filter(isCycle).map((m) => {
      const left = BigInt(m.position);
      return { ...entry(m), range: { left, right: left + BigInt(m.length) } };
    }),
  };
}

export type MarkerMenuId = 'rename' | 'locate' | 'locators' | 'zoom' | 'delete';

export interface MarkerMenuInput {
  readonly guard: string | null;
  readonly gates: { readonly locate: boolean; readonly locators: boolean };
}

export function markerMenuHeader(marker: MarkerEntity, t: T): string {
  const label = markerEntryLabel(marker, t);
  return isCycle(marker) ? t('markers.headCycle', { label }) : t('markers.headPosition', { label });
}

export function markerMenuItems(marker: MarkerEntity, input: MarkerMenuInput, t: T, platform: Platform): MenuItem<MarkerMenuId>[] {
  const cycle = isCycle(marker);
  const rows: Array<[MarkerMenuId, MessageKey, string, boolean, boolean, number]> = [
    ['rename', 'markers.menuRename', t('markers.doubleClick'), true, true, 0],
    ['locate', 'markers.menuLocate', '', input.gates.locate, false, 0],
    ['locators', 'markers.menuLocators', '', cycle && input.gates.locators, false, 0],
    ['zoom', 'markers.menuZoom', '', cycle, false, 0],
    ['delete', 'markers.menuDelete', keyOf('edit.delete', platform), true, true, 1],
  ];
  return rows
    .filter(([, , , shown]) => shown)
    .map(([id, label, key, , guarded, group]) => {
      const reason = guarded ? input.guard : null;
      return { id, label, key, disabled: reason !== null, reason, group };
    });
}

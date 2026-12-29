// The start view's recent list as a listbox (m5c-ui-start-projects; UI
// redesign 11.1, the recent list): the filter on the name, case ignored; the
// first row that is not missing selected when the view appears; Up and Down
// stopping at the ends; Enter opening a row, or the menu of a missing one;
// the row menu's items; the count line. Framework-free, pure.

import type { T } from '../i18n/t';
import type { RecentProject } from './project';

export type RowAction = 'open' | 'show' | 'remove';

export function filterRecent(rows: readonly RecentProject[], query: string): RecentProject[] {
  const q = query.trim().toLocaleLowerCase();
  return q === '' ? [...rows] : rows.filter((row) => row.name.toLocaleLowerCase().includes(q));
}

// The index of the first row that is not missing, -1 with none.
export function firstSelectable(rows: readonly RecentProject[]): number {
  return rows.findIndex((row) => !row.missing);
}

export function moveSelection(count: number, index: number, delta: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return delta > 0 ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, index + delta));
}

// Enter or a double click: a missing row opens the missing project's
// question (m5c-ui-feedback-window), any other opens.
export function enterAction(row: RecentProject): 'open' | 'missing' {
  return row.missing ? 'missing' : 'open';
}

// Open and Show in File Manager where they can run; Remove from list always.
export function rowMenu(row: RecentProject, can: { open: boolean; show: boolean }): RowAction[] {
  if (row.missing) return ['remove'];
  return [...(can.open ? (['open'] as const) : []), ...(can.show ? (['show'] as const) : []), 'remove'];
}

export function countLine(t: T, count: number): string {
  return t('start.count', { count });
}

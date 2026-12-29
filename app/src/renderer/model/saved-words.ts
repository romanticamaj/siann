// The saved state in words (m5c-ui-start-projects; UI redesign 11.1): the
// project menu's first line. After a Save in this run, "Saved 14:32" or
// "Last saved 14:32, 3 changes since"; before one, "No changes since it was
// opened" or "3 changes since it was opened". A count that is not positive
// (an undo below the save, a revision that is no number) says "changed"
// without a number. The time is the hour today and the recent list's form on
// another day. "now" and the time zone are given, so nothing reads the clock.

import { recentTime } from '../i18n/intl';
import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';

export interface SavedState {
  readonly name: string;
  // Changed since the baseline (the saved mark).
  readonly marked: boolean;
  // The last Save in this run.
  readonly savedAt: Date | null;
  // The head's revision number minus the baseline's; null when unknown.
  readonly changes: number | null;
}

export function savedLine(state: SavedState, locale: Locale, now: Date, timeZone?: string): string {
  const t = translator(locale);
  const { name, marked, savedAt, changes } = state;
  const count = changes !== null && changes > 0 ? changes : null;
  if (savedAt !== null) {
    const when = recentTime(savedAt.toISOString(), now, locale, timeZone);
    const time = when === null ? '' : when.today ? when.time : when.text;
    if (!marked) return t('saved.saved', { name, time });
    return count === null ? t('saved.lastSavedChanged', { name, time }) : t('saved.lastSaved', { name, time, count });
  }
  if (!marked) return t('saved.unchanged', { name });
  return count === null ? t('saved.changedSinceOpen', { name }) : t('saved.changesSinceOpen', { name, count });
}

// The status bar's words (m5c-ui-feedback-window; UI redesign 2.1, 11.1): the
// same line without the name, and never a revision.
export function savedBarLine(state: Omit<SavedState, 'name'>, locale: Locale, now: Date, timeZone?: string): string {
  const t = translator(locale);
  const { marked, savedAt, changes } = state;
  const count = changes !== null && changes > 0 ? changes : null;
  if (savedAt !== null) {
    const when = recentTime(savedAt.toISOString(), now, locale, timeZone);
    const time = when === null ? '' : when.today ? when.time : when.text;
    if (!marked) return t('savedBar.saved', { time });
    return count === null ? t('savedBar.lastSavedChanged', { time }) : t('savedBar.lastSaved', { time, count });
  }
  if (!marked) return t('savedBar.unchanged');
  return count === null ? t('savedBar.changedSinceOpen') : t('savedBar.changesSinceOpen', { count });
}

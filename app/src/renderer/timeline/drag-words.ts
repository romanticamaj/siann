// The drag tooltip's move in words (m5c-ui-clips-automation; UI redesign
// 11.1, "The drag tooltip and a muted clip"; event-display-a's tooltip, whose
// second line says how far the clip went): the bars, beats and sixteenths
// that are not zero and the direction, "about" when less than a sixteenth is
// left over, null for no move. Counted in ticks through the tempo map, so a
// move across a tempo change still reads in the music's own units. Pure.

import type { T } from '../i18n/t';
import type { TempoPoint } from '../model/document';
import { TICKS_PER_BAR, TICKS_PER_QUARTER, TICKS_PER_SIXTEENTH, formatBbt, framesToTicks } from './musical-time';

export function dragWords(from: bigint, to: bigint, tempo: readonly TempoPoint[], sampleRate: number, t: T): string | null {
  if (from === to) return null;
  const later = to > from;
  const ticks = Math.abs(framesToTicks(Number(to), tempo, sampleRate) - framesToTicks(Number(from), tempo, sampleRate));
  const bars = Math.floor(ticks / TICKS_PER_BAR);
  const beats = Math.floor((ticks % TICKS_PER_BAR) / TICKS_PER_QUARTER);
  const sixteenths = Math.floor((ticks % TICKS_PER_QUARTER) / TICKS_PER_SIXTEENTH);
  const rest = ticks % TICKS_PER_SIXTEENTH;
  const parts: string[] = [];
  if (bars > 0) parts.push(t('drag.bars', { count: bars }));
  if (beats > 0) parts.push(t('drag.beats', { count: beats }));
  if (sixteenths > 0) parts.push(t('drag.sixteenths', { count: sixteenths }));
  if (parts.length === 0) return t(later ? 'drag.later' : 'drag.earlier', { amount: t('drag.under') });
  const amount = parts.join(' ');
  if (rest > 0) return t(later ? 'drag.aboutLater' : 'drag.aboutEarlier', { amount });
  return t(later ? 'drag.later' : 'drag.earlier', { amount });
}

// A clip's drag tooltip, the shared two-line .tooltip: the new position (the
// start, or the resized edge) in bars.beats.ticks on the first line, 3.1's
// format in every locale, and the move in words for its <small> (null for no
// move) in place of the tick delta, which no line carries.
export function dragTip(from: bigint, to: bigint, tempo: readonly TempoPoint[], sampleRate: number, t: T): { line: string; words: string | null } {
  return { line: formatBbt(framesToTicks(Number(to), tempo, sampleRate)), words: dragWords(from, to, tempo, sampleRate, t) };
}

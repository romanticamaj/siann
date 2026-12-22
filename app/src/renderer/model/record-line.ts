// The line that says what pressing Record will do (m5c-ui-transport; UI
// redesign 11.1, the transport's decisions of 2026-12-22; arrange/mockup.html,
// transport-a's recline): the record options that are on, in the order a take
// goes through them (count-in, pre-roll, punch in, punch out), with the punch's
// positions from the locators in the info line's form (9.1.1.0). Null while
// none is on (and while the engine has said nothing): then there is no row,
// and Record's tooltip says recordIdle(). Framework-free.

import type { T } from '../i18n/t';
import type { TempoPoint } from './document';
import type { TransportState } from './loop-click';
import type { LocatorRange } from '../timeline/locators';
import { formatPosition, framesToTicks } from '../timeline/musical-time';

export interface RecordLineParts {
  // "Record: ", in the secondary text colour.
  readonly lead: string;
  // The options that are on, joined by the locale's separator.
  readonly options: string;
}

interface On {
  readonly countIn: number | null;
  readonly preroll: number | null;
  readonly punchIn: boolean;
  readonly punchOut: boolean;
}

function on(state: TransportState | null): On {
  return {
    countIn: state?.countIn?.enabled ? state.countIn.bars : null,
    preroll: state?.preroll?.enabled ? state.preroll.bars : null,
    punchIn: state?.punch?.in === true,
    punchOut: state?.punch?.out === true,
  };
}

// How many of the four are on: the collapsed button's count (2B).
export function optionsCount(state: TransportState | null): number {
  const o = on(state);
  return [o.countIn !== null, o.preroll !== null, o.punchIn, o.punchOut].filter(Boolean).length;
}

const at = (frame: bigint, tempo: readonly TempoPoint[], rate: number): string => formatPosition(framesToTicks(Number(frame), tempo, rate));

export function recordLineParts(state: TransportState | null, locators: LocatorRange | null, tempo: readonly TempoPoint[], rate: number, t: T): RecordLineParts | null {
  const o = on(state);
  const pieces: string[] = [];
  if (o.countIn !== null) pieces.push(t('record.line.countIn', { bars: o.countIn }));
  if (o.preroll !== null) pieces.push(t('record.line.preroll', { bars: o.preroll }));
  if (o.punchIn) pieces.push(locators ? t('record.line.punchInAt', { position: at(locators.left, tempo, rate) }) : t('record.line.punchIn'));
  if (o.punchOut) pieces.push(locators ? t('record.line.punchOutAt', { position: at(locators.right, tempo, rate) }) : t('record.line.punchOut'));
  if (pieces.length === 0) return null;
  return { lead: t('record.line.lead'), options: pieces.join(t('record.line.separator')) };
}

export function recordLine(state: TransportState | null, locators: LocatorRange | null, tempo: readonly TempoPoint[], rate: number, t: T): string | null {
  const parts = recordLineParts(state, locators, tempo, rate, t);
  return parts ? `${parts.lead}${parts.options}` : null;
}

// Record's tooltip while no option is on.
export function recordIdle(t: T): string {
  return t('record.line.idle');
}

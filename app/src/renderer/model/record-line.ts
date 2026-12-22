// Stub (m5c-ui-transport): the line that says what Record will do. Implemented in the next commit.

import type { T } from '../i18n/t';
import type { TempoPoint } from './document';
import type { TransportState } from './loop-click';
import type { LocatorRange } from '../timeline/locators';

export interface RecordLineParts {
  readonly lead: string;
  readonly options: string;
}

export function optionsCount(_state: TransportState | null): number {
  return -1;
}

export function recordLineParts(_state: TransportState | null, _locators: LocatorRange | null, _tempo: readonly TempoPoint[], _rate: number, _t: T): RecordLineParts | null {
  return null;
}

export function recordLine(_state: TransportState | null, _locators: LocatorRange | null, _tempo: readonly TempoPoint[], _rate: number, _t: T): string | null {
  return null;
}

export function recordIdle(_t: T): string {
  return '';
}

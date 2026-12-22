// The record path's popups (m5c-ui-record-path; UI redesign 11.1, "From
// plugged in to recording"), stub.

import type { CardOption, RecordCardModel } from '../model/record-card';
import type { MonitorMode } from '../model/record';

export interface RecordCardViewProps {
  readonly card: RecordCardModel;
  readonly onAction: () => void;
  readonly onChoose: (option: CardOption) => void;
}

export function RecordCardView(_props: RecordCardViewProps) {
  return null;
}

export interface NoticeCardViewProps {
  readonly track: string;
  readonly onOk: () => void;
  readonly onNever: () => void;
}

export function NoticeCardView(_props: NoticeCardViewProps) {
  return null;
}

export interface MonitorMenuViewProps {
  readonly track: string;
  readonly mode: MonitorMode;
  readonly onChoose: (mode: MonitorMode) => void;
}

export function MonitorMenuView(_props: MonitorMenuViewProps) {
  return null;
}

// Where a card goes: under its button, inside the window.
export function cardPlace(_button: { left: number; top: number; bottom: number }, _card: { width: number; height: number }, _view: { width: number; height: number }, _gap: number): { left: number; top: number } {
  return { left: 0, top: 0 };
}

// A key in a list of `count` rows at `index`: the row to move to, 'choose', 'close', or null for a key it does not take.
export function listKey(_key: string, _index: number, _count: number): number | 'choose' | 'close' | null {
  return null;
}

export function RecordCardLayer() {
  return null;
}

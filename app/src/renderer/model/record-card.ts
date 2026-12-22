// The card a blocked Record or record enable opens (m5c-ui-record-path; UI
// redesign 11.1, "From plugged in to recording"; the UX review's
// audio-setup/report.md, module 5, and its mockup's record-path): one
// reason and one action for each of the four cases, and null for every
// other block (recording, the edit guard, committing, a lost connection),
// which keeps its tooltip alone.
//
// - noDevice and noInput: Record's cards, also for record enable; the action
//   opens Studio Setup. The no-input sentence names the running device (its
//   listed name, never an id or a code).
// - nothingArmed: the action arms the target track: the selected track when
//   it is an audio track, else the first audio track in track order (a bus
//   or an instrument track is skipped); with no audio track it adds one.
// - trackInput: a track without an input, or with one beyond the open input
//   (its own sentence): the open input's ports, the track's own width first,
//   each named as the add-track panel names them (inputLabel). A choice sets
//   the input and arms the track.
// Framework-free.

import type { T } from '../i18n/t';
import type { TrackEntity } from './document';
import type { InputPort } from './input-ports';
import type { Snapshot } from './read-model';
import type { ArmBlock, RecordBlock } from './record';

export type CardKind = 'noDevice' | 'noInput' | 'nothingArmed' | 'trackInput';

export interface CardOption {
  readonly port: InputPort;
  // The port's number as the mockup's .pn shows it: "1", "1/2".
  readonly number: string;
  readonly label: string;
}

export type CardAction =
  | { readonly kind: 'studioSetup'; readonly label: string }
  | { readonly kind: 'arm'; readonly trackId: string; readonly label: string }
  | { readonly kind: 'addTrack'; readonly label: string }
  | { readonly kind: 'input'; readonly trackId: string; readonly label: string; readonly options: readonly CardOption[] };

export interface RecordCardModel {
  readonly kind: CardKind;
  readonly title: string;
  readonly text: string;
  readonly action: CardAction;
}

export interface CardContext {
  readonly t: T;
  readonly snapshot: Pick<Snapshot, 'entities' | 'trackOrder'> | null;
  // The primary selected track id, or null.
  readonly selectedTrack: string | null;
  // The running device's name, or null when it is not known.
  readonly device: string | null;
  // The open input's channels, or null without an input.
  readonly open: number | null;
}

// The track the nothing-armed card arms.
export function cardTarget(_snapshot: CardContext['snapshot'], _selected: string | null): TrackEntity | null {
  return null;
}

// The open input's ports as the card lists them, the given width first.
export function cardOptions(_open: number | null, _channels: number, _t: T): CardOption[] {
  return [];
}

export function recordCard(_block: RecordBlock | null, _ctx: CardContext): RecordCardModel | null {
  return null;
}

export function armCard(_block: ArmBlock | null, _trackId: string, _ctx: CardContext): RecordCardModel | null {
  return null;
}

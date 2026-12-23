// The card a blocked Record or record enable opens (m5c-ui-record-path; UI
// redesign 11.1, "From plugged in to recording"; the UX review's
// audio-setup/report.md, module 5, and its mockup's record-path): one
// reason and one action for each of the four cases, and null for every
// other block (recording, the edit guard, committing, a lost connection),
// which keeps its tooltip alone.
//
// - noDevice and noInput: Record's cards, also for record enable; the action
//   opens Studio Setup. The no-input sentence names the running device (its
//   listed name, never an id or a code). On an engine without Studio Setup
//   (no engine.devices or engine.select_device) they have no action: the
//   reason alone, never a button that does nothing.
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
import { inputLabel, inputPorts, type InputPort } from './input-ports';
import { inputLevelRefs } from './input-levels';
import { portName, type PortNaming } from './io-names';
import type { Snapshot } from './read-model';
import type { ArmBlock, RecordBlock } from './record';

export type CardKind = 'noDevice' | 'noInput' | 'nothingArmed' | 'trackInput';

export interface CardOption {
  readonly port: InputPort;
  // The port's number as the mockup's .pn shows it: "1", "1/2".
  readonly number: string;
  readonly label: string;
  // The meter of the port's first channel (m5c-ui-io-names): device_input:<n>.
  readonly ref: string;
  // A stereo port's second channel, device_input:<n+1> (one mono entry per channel); else null.
  readonly pair: string | null;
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
  // Null: the reason alone (no Studio Setup to open).
  readonly action: CardAction | null;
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
  // Studio Setup exists on this engine (studioSetupAvailable).
  readonly studioSetup: boolean;
  // The names of the open input's ports (m5c-ui-io-names), else the defaults.
  readonly naming?: PortNaming;
}

const isAudio = (track: TrackEntity | undefined): track is TrackEntity => track !== undefined && track.kind !== 'instrument';

function trackOf(snapshot: CardContext['snapshot'], id: string | null): TrackEntity | undefined {
  if (!snapshot || id === null) return undefined;
  const entity = snapshot.entities[`track:${id}`];
  return entity as TrackEntity | undefined;
}

// The track the nothing-armed card arms: the selected track when it is an
// audio track, else the first audio track in track order.
export function cardTarget(snapshot: CardContext['snapshot'], selected: string | null): TrackEntity | null {
  if (!snapshot) return null;
  const chosen = trackOf(snapshot, selected);
  if (isAudio(chosen)) return chosen;
  for (const id of snapshot.trackOrder) {
    const track = trackOf(snapshot, id);
    if (isAudio(track)) return track;
  }
  return null;
}

// The open input's ports as the card lists them, the given width first.
export function cardOptions(open: number | null, channels: number, t: T, naming: PortNaming = { open, driver: null }): CardOption[] {
  const ports = inputPorts(open ?? 0);
  const width = channels === 2 ? 2 : 1;
  const ordered = [...ports.filter((p) => p.channels === width), ...ports.filter((p) => p.channels !== width)];
  return ordered.map((port) => {
    const { meter, pair } = inputLevelRefs(port.port, port.channels);
    return {
      port,
      number: port.channels === 2 ? `${port.port + 1}/${port.port + 2}` : String(port.port + 1),
      label: portName(port, naming, t),
      ref: meter,
      pair,
    };
  });
}

const studioSetup = (ctx: CardContext): CardAction | null => (ctx.studioSetup ? { kind: 'studioSetup', label: ctx.t('record.card.studioSetup') } : null);

export function recordCard(block: RecordBlock | null, ctx: CardContext): RecordCardModel | null {
  const { t } = ctx;
  const title = t('record.card.title');
  switch (block) {
    case 'noDevice':
      return { kind: 'noDevice', title, text: t('record.card.noDevice'), action: studioSetup(ctx) };
    case 'noInput':
      return { kind: 'noInput', title, text: t('record.card.noInput', { device: ctx.device ?? t('status.theDevice') }), action: studioSetup(ctx) };
    case 'nothingArmed': {
      const target = cardTarget(ctx.snapshot, ctx.selectedTrack);
      const action: CardAction = target ? { kind: 'arm', trackId: target.id, label: t('record.card.arm', { track: target.name }) } : { kind: 'addTrack', label: t('record.card.addTrack') };
      return { kind: 'nothingArmed', title, text: t('record.card.nothingArmed'), action };
    }
    default:
      return null;
  }
}

export function armCard(block: ArmBlock | null, trackId: string, ctx: CardContext): RecordCardModel | null {
  const { t } = ctx;
  if (block === 'noDevice' || block === 'noInput') return recordCard(block, ctx);
  if (block !== 'noTrackInput' && block !== 'inputUnavailable') return null;
  const track = trackOf(ctx.snapshot, trackId);
  if (!track) return null;
  const options = cardOptions(ctx.open, track.channels, t, ctx.naming);
  const action: CardAction = { kind: 'input', trackId, label: t('record.card.inputs', { track: track.name }), options };
  if (block === 'inputUnavailable' && track.input) {
    return { kind: 'trackInput', title: t('record.card.unavailableTitle', { track: track.name }), text: t('record.card.unavailable', { input: portLabel(track.input, t) }), action };
  }
  return { kind: 'trackInput', title: t('record.card.trackInputTitle', { track: track.name }), text: t('record.card.trackInput'), action };
}

// A port's plain name, whether or not the open input covers it.
function portLabel(input: { readonly port: number; readonly channels: number }, t: T): string {
  return inputLabel(input, Number.MAX_SAFE_INTEGER, t);
}

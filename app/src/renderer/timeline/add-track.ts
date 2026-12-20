// Adding tracks and buses from the panel (m5c-ui-add-track; UI redesign 3.3,
// 11.1, 5A), and duplicating a track: what the panel offers and the one
// command list each answer sends, so an add of several tracks is one revision
// and one undo. A new track goes below the selected one (track.add's index),
// or at the end. The input offered first is the first port of the chosen
// width that shares no channel with any track's input; several tracks take
// the ports after it, and none past the open input. The last choice's type,
// channels, output and "No input" are remembered (shell/layout.ts); the name,
// the count and the input start again. Duplicating copies the mix settings,
// the routing, the notes, the clips and the sends; plugins and automation
// stay behind (duplicateLeavesOut says so). Framework-free.

import type { T } from '../i18n/t';
import type { BusEntity, TrackEntity } from '../model/document';
import { inputAvailable, inputCommand, inputPorts, type InputPort } from '../model/input-ports';
import type { Snapshot } from '../model/read-model';
import { newBusId, newSendId, nextBusNames } from '../mixer/bus-commands';
import type { RememberedAddTrack } from '../shell/layout';
import { newClipId, type TimelineCommand } from './commands';
import { placeCopy } from './edit-commands';
import { newTrackId, nextTrackNames } from './track-commands';

type Command = Record<string, unknown>;

export const MAX_NEW_TRACKS = 16;

export interface AddTrackChoice {
  readonly kind: 'audio' | 'bus';
  readonly channels: 1 | 2;
  // The port chosen, null for "No input"; absent while the first free one is offered.
  readonly input?: InputPort | null;
  // The bus they output to; null for the master.
  readonly output: string | null;
  readonly name: string;
  readonly count: number;
  // The track the new ones go below; null for the end.
  readonly after: string | null;
}

const trackOf = (snapshot: Snapshot, id: string) => snapshot.entities[`track:${id}`] as TrackEntity | undefined;

export function clampCount(count: number): number {
  return Number.isFinite(count) ? Math.min(MAX_NEW_TRACKS, Math.max(1, Math.trunc(count))) : 1;
}

// The open input's ports of one width, in order.
export function portsOf(open: number | null, channels: 1 | 2): InputPort[] {
  return inputPorts(open ?? 0).filter((port) => port.channels === channels);
}

export function firstFreeInput(snapshot: Snapshot, open: number | null, channels: 1 | 2): InputPort | null {
  const ports = portsOf(open, channels);
  const used = (port: InputPort) => snapshot.tracks.some((t) => t.input !== undefined && t.input.port < port.port + port.channels && port.port < t.input.port + t.input.channels);
  return ports.find((port) => !used(port)) ?? ports[0] ?? null;
}

// The input the first new track takes: the chosen one while it is one of the
// ports shown, else the first free one.
export function chosenInput(snapshot: Snapshot, choice: AddTrackChoice, open: number | null): InputPort | null {
  if (choice.kind === 'bus' || choice.input === null) return null;
  const { input, channels } = choice;
  if (input && input.channels === channels && inputAvailable(input, open)) return input;
  return firstFreeInput(snapshot, open, channels);
}

export function inputsForCount(first: InputPort | null, channels: 1 | 2, count: number, open: number | null): Array<InputPort | null> {
  return Array.from({ length: count }, (_, i) => {
    const port = first ? { port: first.port + i * channels, channels } : null;
    return port && inputAvailable(port, open) ? port : null;
  });
}

// The line beside the count: the inputs several tracks take, '' for one track or none.
export function inputsHint(inputs: ReadonlyArray<InputPort | null>, t: T): string {
  const taken = inputs.filter((input): input is InputPort => input !== null);
  if (inputs.length < 2 || taken.length === 0) return '';
  const name = (input: InputPort) => (input.channels === 2 ? `${input.port + 1}/${input.port + 2}` : String(input.port + 1));
  const first = name(taken[0]!);
  const last = name(taken.at(-1)!);
  if (taken.length === 1) return t('addTrack.inputs', { inputs: first });
  if (taken.length === 2 && taken[0]!.channels === 2) return t('addTrack.inputs', { inputs: t('addTrack.inputPair', { first, last }) });
  return t('addTrack.inputs', { inputs: t('addTrack.inputRange', { first, last }) });
}

// The names of `count` new tracks or buses: the default name's next free
// numbers for an empty name, the typed one for one, "Name 1" to "Name n" for several.
export function newNames(snapshot: Snapshot, choice: Pick<AddTrackChoice, 'kind' | 'name' | 'count'>, t: T): string[] {
  const count = clampCount(choice.count);
  const typed = choice.name.trim();
  if (typed !== '') return count === 1 ? [typed] : Array.from({ length: count }, (_, i) => `${typed} ${i + 1}`);
  return choice.kind === 'bus'
    ? nextBusNames(snapshot, (n) => t('bus.default', { n: String(n) }), count)
    : nextTrackNames(snapshot, (n) => t('track.defaultName', { n: String(n) }), count);
}

export interface NewIds {
  readonly trackId: () => string;
  readonly busId: () => string;
  readonly clipId: () => string;
  readonly sendId: () => string;
}
export const NEW_IDS: NewIds = { trackId: newTrackId, busId: newBusId, clipId: newClipId, sendId: newSendId };

// `canOutput`: the engine lists the kind's set_output; without it a remembered bus is left out, as the panel's row is.
export function addTracksCommand(snapshot: Snapshot, choice: AddTrackChoice, open: number | null, ids: Pick<NewIds, 'trackId' | 'busId'>, t: T, canOutput = true): TimelineCommand {
  const names = newNames(snapshot, choice, t);
  const output = choice.output === null || !canOutput ? null : { busId: choice.output };
  const commands: Command[] = [];
  if (choice.kind === 'bus') {
    for (const name of names) {
      const busId = ids.busId();
      commands.push({ op: 'bus.add', busId, name });
      if (output) commands.push({ op: 'bus.set_output', busId, output });
    }
    return { expectedRevision: snapshot.revision, commands };
  }
  const inputs = inputsForCount(chosenInput(snapshot, choice, open), choice.channels, names.length, open);
  const selected = choice.after === null ? -1 : snapshot.trackOrder.indexOf(choice.after);
  const index = selected < 0 ? snapshot.trackOrder.length : selected + 1;
  names.forEach((name, i) => {
    const trackId = ids.trackId();
    commands.push({ op: 'track.add', trackId, name, channels: choice.channels, index: index + i });
    const input = inputs[i];
    if (input) commands.push({ ...inputCommand(trackId, input) });
    if (output) commands.push({ op: 'track.set_output', trackId, output });
  });
  return { expectedRevision: snapshot.revision, commands };
}

// The tracks a command list adds, in order.
export function addedTrackIds(command: TimelineCommand): string[] {
  return command.commands.filter((c) => c.op === 'track.add').map((c) => String(c.trackId));
}

export function rememberChoice(choice: AddTrackChoice): RememberedAddTrack {
  return { kind: choice.kind, channels: choice.channels, output: choice.output, noInput: choice.input === null };
}

// What the panel opens with: the remembered choice, an output bus this
// project does not have read as the master.
export function nextChoice(snapshot: Snapshot, remembered: RememberedAddTrack, after: string | null): AddTrackChoice {
  const bus = remembered.output === null ? undefined : (snapshot.entities[`bus:${remembered.output}`] as BusEntity | undefined);
  return {
    kind: remembered.kind,
    channels: remembered.channels,
    output: bus ? bus.id : null,
    name: '',
    count: 1,
    after,
    ...(remembered.noInput ? { input: null } : {}),
  };
}

export function copyName(snapshot: Snapshot, name: string, t: T): string {
  const taken = new Set(snapshot.tracks.map((track) => track.name));
  const copy = t('track.copyName', { name });
  if (!taken.has(copy)) return copy;
  for (let n = 2; ; n += 1) if (!taken.has(`${copy} ${n}`)) return `${copy} ${n}`;
}

// The copy of a track below it, in one command list: what differs from a new
// track's defaults, then its clips and its sends. Null for an unknown track.
export function duplicateTrackCommand(snapshot: Snapshot, trackId: string, ids: NewIds, name: string): TimelineCommand | null {
  const track = trackOf(snapshot, trackId);
  if (!track) return null;
  const id = ids.trackId();
  const commands: Command[] = [{ op: 'track.add', trackId: id, name, channels: track.channels, index: snapshot.trackOrder.indexOf(trackId) + 1 }];
  if (track.gainMilliDb !== 0) commands.push({ op: 'track.set_gain', trackId: id, gainMilliDb: track.gainMilliDb });
  if (track.pan !== 0) commands.push({ op: 'track.set_pan', trackId: id, pan: track.pan });
  if (track.mute) commands.push({ op: 'track.set_mute', trackId: id, mute: true });
  if (track.solo) commands.push({ op: 'track.set_solo', trackId: id, solo: true });
  if (track.input) commands.push({ op: 'track.set_input', trackId: id, input: { ...track.input } });
  if (track.monitor) commands.push({ op: 'track.set_monitor', trackId: id, monitor: track.monitor });
  if (track.output) commands.push({ op: 'track.set_output', trackId: id, output: { ...track.output } });
  if (track.notes) commands.push({ op: 'track.set_notes', trackId: id, notes: track.notes });
  for (const clip of snapshot.clips) {
    if (clip.trackId !== trackId) continue;
    const [place, ...rest] = placeCopy(clip, ids.clipId(), id, BigInt(clip.position.value));
    // In the clip's own time domain.
    commands.push({ ...place!, position: { ...clip.position } }, ...rest);
  }
  for (const sendId of track.sends ?? []) {
    const send = snapshot.sends.find((s) => s.id === sendId);
    if (!send) continue;
    commands.push({ op: 'send.add', sendId: ids.sendId(), trackId: id, busId: send.busId, levelMilliDb: send.levelMilliDb, pre: send.pre, ...(send.enabled ? {} : { enabled: false }) });
  }
  return { expectedRevision: snapshot.revision, commands };
}

// The track has a plugin, or automation on itself or one of its sends: a duplicate lacks them.
export function duplicateLeavesOut(snapshot: Snapshot, trackId: string): boolean {
  const refs = new Set([`track:${trackId}`, ...(trackOf(snapshot, trackId)?.sends ?? []).map((id) => `send:${id}`)]);
  return snapshot.pluginSlots.some((slot) => slot.trackId === trackId) || snapshot.automationLanes.some((lane) => refs.has(lane.target.ref));
}

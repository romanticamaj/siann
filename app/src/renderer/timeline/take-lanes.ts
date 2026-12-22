// Takes in lanes (m6b-ui-take-lanes; UI redesign 3.5 (a) to (e)). A track's
// lanes are its clips' Clip.lane values (absent = 0): a loop recording puts
// pass n on lane n - 1, lane 0 is shared with ordinary clips, lanes may be
// sparse, and a pass an overflow cut in two is two clips on one lane. A take
// clip is a clip that overlaps in time (start < other end and other start <
// end) a clip of its track on another lane; the heard take is the unmuted one.
//
// Choosing a take is clip.set_mute; Keep the chosen one is clip.remove and
// clip.set_lane; Takes to tracks is track.add, clip.move, clip.set_lane and
// clip.set_mute. Every builder gives one command list (one command.execute,
// one revision, one undo) at the snapshot's revision, or null when nothing
// would change. TakeLaneLatch opens a track's lanes once after a loop
// recording. Framework-free.

import type { ClipEntity, TrackEntity } from '../model/document';
import type { CapabilitySelector } from '../model/capabilities';
import type { Snapshot } from '../model/read-model';
import type { RecordState } from '../model/record';
import type { T } from '../i18n/t';
import type { TimelineCommand } from './commands';
import { formatLength, framesToTicks } from './musical-time';

type Command = Record<string, unknown>;

export interface TakeLaneRow {
  readonly lane: number;
  // Every clip of the lane, by start then id.
  readonly clipIds: readonly string[];
  // The lane's take clips, in the same order.
  readonly takeClipIds: readonly string[];
  // A take clip of the lane is heard.
  readonly on: boolean;
  // Every take clip of the lane is heard (Use is lit, "Used").
  readonly used: boolean;
  // The span from the lane's first start to its last end, in the info line's
  // length format (bars.beats.sixteenths.ticks).
  readonly length: string;
}

export interface TakeLaneGates {
  readonly lanes: boolean;
  readonly keep: boolean;
  readonly split: boolean;
}

const laneOf = (clip: ClipEntity): number => clip.lane ?? 0;
const startOf = (clip: ClipEntity): bigint => BigInt(clip.position.value);
const endOf = (clip: ClipEntity): bigint => BigInt(clip.position.value) + BigInt(clip.length);
const overlaps = (a: ClipEntity, b: ClipEntity): boolean => startOf(a) < endOf(b) && startOf(b) < endOf(a);
const byStart = (a: ClipEntity, b: ClipEntity): number => {
  const d = startOf(a) - startOf(b);
  return d < 0n ? -1 : d > 0n ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

// The audio clips of a track, by start then id.
function trackClips(snapshot: Snapshot, trackId: string): ClipEntity[] {
  return snapshot.clips.filter((c) => c.trackId === trackId && c.position.domain === 'audio').sort(byStart);
}

function clipOf(snapshot: Snapshot, clipId: string): ClipEntity | null {
  const clip = snapshot.entities[`clip:${clipId}`] as ClipEntity | undefined;
  return clip && clip.schema === 'siann.entity.clip.v1' && clip.position.domain === 'audio' ? clip : null;
}

// The clips of the track on another lane that overlap `clip`.
function rivals(clips: readonly ClipEntity[], clip: ClipEntity): ClipEntity[] {
  return clips.filter((c) => c.id !== clip.id && laneOf(c) !== laneOf(clip) && overlaps(c, clip));
}

export function hasTakeLanes(snapshot: Snapshot, trackId: string): boolean {
  return snapshot.clips.some((c) => c.trackId === trackId && laneOf(c) > 0);
}

export function isTakeClip(snapshot: Snapshot, clipId: string): boolean {
  const clip = clipOf(snapshot, clipId);
  return clip !== null && rivals(trackClips(snapshot, clip.trackId), clip).length > 0;
}

export function takeLaneRows(snapshot: Snapshot, trackId: string): TakeLaneRow[] {
  if (!hasTakeLanes(snapshot, trackId)) return [];
  const clips = trackClips(snapshot, trackId);
  const tempo = snapshot.root?.tempo ?? [];
  const rate = snapshot.root?.sampleRate ?? 48000;
  const lanes = [...new Set(clips.map(laneOf))].sort((a, b) => a - b);
  return lanes.map((lane) => {
    const own = clips.filter((c) => laneOf(c) === lane);
    const takes = own.filter((c) => rivals(clips, c).length > 0);
    const heard = takes.filter((c) => c.muted !== true);
    const first = own.reduce((at, c) => (startOf(c) < at ? startOf(c) : at), startOf(own[0]!));
    const last = own.reduce((at, c) => (endOf(c) > at ? endOf(c) : at), endOf(own[0]!));
    const ticks = (frames: bigint) => framesToTicks(Number(frames), tempo, rate);
    return {
      lane,
      clipIds: own.map((c) => c.id),
      takeClipIds: takes.map((c) => c.id),
      on: heard.length > 0,
      used: takes.length > 0 && heard.length === takes.length,
      length: formatLength(ticks(last) - ticks(first)),
    };
  });
}

// (b) The mutes that make `chosen` (a set of take clips) the heard ones: the
// muted ones unmuted first, then every unmuted clip on another lane that
// overlaps one of them muted, each by start.
function chooseCommands(clips: readonly ClipEntity[], chosen: readonly ClipEntity[]): Command[] {
  const ids = new Set(chosen.map((c) => c.id));
  const unmute = chosen.filter((c) => c.muted === true);
  const mute = new Map<string, ClipEntity>();
  for (const clip of chosen) for (const rival of rivals(clips, clip)) if (!ids.has(rival.id) && rival.muted !== true) mute.set(rival.id, rival);
  return [
    ...[...unmute].sort(byStart).map((c) => ({ op: 'clip.set_mute', clipId: c.id, muted: false })),
    ...[...mute.values()].sort(byStart).map((c) => ({ op: 'clip.set_mute', clipId: c.id, muted: true })),
  ];
}

const issue = (snapshot: Snapshot, commands: Command[]): TimelineCommand | null => (commands.length === 0 ? null : { expectedRevision: snapshot.revision, commands });

export function chooseClipCommand(snapshot: Snapshot, clipId: string): TimelineCommand | null {
  const clip = clipOf(snapshot, clipId);
  if (!clip) return null;
  const clips = trackClips(snapshot, clip.trackId);
  if (rivals(clips, clip).length === 0) return null;
  return issue(snapshot, chooseCommands(clips, [clip]));
}

export function chooseLaneCommand(snapshot: Snapshot, trackId: string, lane: number): TimelineCommand | null {
  const clips = trackClips(snapshot, trackId);
  const takes = clips.filter((c) => laneOf(c) === lane && rivals(clips, c).length > 0);
  if (takes.length === 0) return null;
  return issue(snapshot, chooseCommands(clips, takes));
}

export interface TakeStep {
  readonly command: TimelineCommand | null;
  // The clip to select after the step (with a take clip selected), else null.
  readonly select: string | null;
}

// (c) Up (-1) and Down (+1). With one take clip selected: the clip of its
// track on the nearest lane above or below that overlaps it is chosen and
// selected. Otherwise, while the selected track's lanes are open: the lane
// before or after the first heard one is chosen. Clamped at the ends (the key
// is taken, nothing is sent); null when the rule does not apply (the key is
// left to whatever else it does).
export function stepTake(
  snapshot: Snapshot,
  options: { readonly trackId: string | null; readonly selectedClipIds: readonly string[]; readonly open: boolean; readonly direction: -1 | 1 },
): TakeStep | null {
  const { direction } = options;
  if (options.selectedClipIds.length === 1) {
    const clip = clipOf(snapshot, options.selectedClipIds[0]!);
    if (clip) {
      const clips = trackClips(snapshot, clip.trackId);
      const others = rivals(clips, clip).filter((c) => (direction < 0 ? laneOf(c) < laneOf(clip) : laneOf(c) > laneOf(clip)));
      if (rivals(clips, clip).length > 0) {
        if (others.length === 0) return { command: null, select: clip.id };
        const nearest = others.reduce((best, c) => {
          const d = Math.abs(laneOf(c) - laneOf(clip)) - Math.abs(laneOf(best) - laneOf(clip));
          return d < 0 || (d === 0 && byStart(c, best) < 0) ? c : best;
        });
        return { command: chooseClipCommand(snapshot, nearest.id), select: nearest.id };
      }
    }
  }
  if (options.trackId === null || !options.open) return null;
  const rows = takeLaneRows(snapshot, options.trackId);
  if (rows.length === 0) return null;
  const current = rows.findIndex((r) => r.on);
  const target = current === -1 ? (direction > 0 ? 0 : rows.length - 1) : current + direction;
  if (target < 0 || target >= rows.length) return { command: null, select: null };
  return { command: chooseLaneCommand(snapshot, options.trackId, rows[target]!.lane), select: null };
}

// The track's take clips in groups that overlap one another (one group per
// loop recording, its passes on their lanes).
function takeGroups(clips: readonly ClipEntity[]): ClipEntity[][] {
  const takes = clips.filter((c) => rivals(clips, c).length > 0);
  const groups: ClipEntity[][] = [];
  const seen = new Set<string>();
  for (const start of takes) {
    if (seen.has(start.id)) continue;
    const group: ClipEntity[] = [];
    const queue = [start];
    seen.add(start.id);
    while (queue.length > 0) {
      const clip = queue.shift()!;
      group.push(clip);
      for (const next of takes) {
        if (!seen.has(next.id) && overlaps(next, clip)) {
          seen.add(next.id);
          queue.push(next);
        }
      }
    }
    groups.push(group.sort(byStart));
  }
  return groups;
}

// (d) Keep the chosen one: in each group with a heard take the muted take
// clips are removed; every remaining clip of the track on a lane above 0 is
// put on lane 0. A group in which nothing is heard is left as it is. The media
// entities stay.
export function keepChosenCommand(snapshot: Snapshot, trackId: string): TimelineCommand | null {
  if (!hasTakeLanes(snapshot, trackId)) return null;
  const clips = trackClips(snapshot, trackId);
  const removed = new Set<string>();
  const untouched = new Set<string>();
  for (const group of takeGroups(clips)) {
    if (group.every((c) => c.muted === true)) {
      for (const c of group) untouched.add(c.id);
      continue;
    }
    for (const c of group) if (c.muted === true) removed.add(c.id);
  }
  const commands: Command[] = [
    ...clips.filter((c) => removed.has(c.id)).map((c) => ({ op: 'clip.remove', clipId: c.id })),
    ...clips.filter((c) => !removed.has(c.id) && !untouched.has(c.id) && laneOf(c) > 0).map((c) => ({ op: 'clip.set_lane', clipId: c.id, lane: 0 })),
  ];
  return issue(snapshot, commands);
}

// (e) Takes to tracks: a new track per lane above 0 in use, after the track in
// lane order, named name(lane + 1) with the track's channels; each lane's
// clips move onto it at the same position, on lane 0 and heard. Lane 0's
// muted take clips are then heard on the track itself. The media stays.
export function takesToTracksCommand(snapshot: Snapshot, trackId: string, newId: () => string, name: (take: number) => string): TimelineCommand | null {
  const track = snapshot.entities[`track:${trackId}`] as TrackEntity | undefined;
  if (!track || !hasTakeLanes(snapshot, trackId)) return null;
  const clips = trackClips(snapshot, trackId);
  const index = snapshot.trackOrder.indexOf(trackId);
  const lanes = [...new Set(clips.map(laneOf))].filter((lane) => lane > 0).sort((a, b) => a - b);
  const commands: Command[] = [];
  lanes.forEach((lane, i) => {
    const id = newId();
    commands.push({ op: 'track.add', trackId: id, name: name(lane + 1), channels: track.channels, index: index + 1 + i });
    for (const clip of clips.filter((c) => laneOf(c) === lane)) {
      commands.push({ op: 'clip.move', clipId: clip.id, position: { domain: 'audio', value: clip.position.value }, trackId: id });
      commands.push({ op: 'clip.set_lane', clipId: clip.id, lane: 0 });
      if (clip.muted === true) commands.push({ op: 'clip.set_mute', clipId: clip.id, muted: false });
    }
  });
  for (const clip of clips.filter((c) => laneOf(c) === 0 && c.muted === true && rivals(clips, c).length > 0)) {
    commands.push({ op: 'clip.set_mute', clipId: clip.id, muted: false });
  }
  return issue(snapshot, commands);
}

// A take clip's title: the clip's own title and its take, with the menu mark
// (▾) while the track's lanes are closed (the mark is the take menu's target).
export function takeTitle(base: string, lane: number, closed: boolean, t: T): string {
  return `${base} · ${t('takes.take', { n: lane + 1 })}${closed ? ' ▾' : ''}`;
}

export function takeLaneGates(can: CapabilitySelector): TakeLaneGates {
  const lanes = can.feature('clipLanes') && can.command('clip.set_mute');
  return {
    lanes,
    keep: lanes && can.command('clip.remove') && can.command('clip.set_lane'),
    split: lanes && can.command('track.add') && can.command('clip.move') && can.command('clip.set_lane'),
  };
}

// What the message says when the lanes open by themselves (3.5; takes-a's
// status line, "循環錄了 4 次，目前聽到第 4 次"): the rows the button counts
// and the heard take, the last row that is on, as the lane plus one; null when
// nothing is heard; no message without take lanes.
export function loopTakesMessage(snapshot: Snapshot, trackId: string): { n: number; take: number | null } | null {
  const rows = takeLaneRows(snapshot, trackId);
  if (rows.length === 0) return null;
  const heard = rows.filter((row) => row.on).at(-1);
  return { n: rows.length, take: heard ? heard.lane + 1 : null };
}

// The lanes open once by themselves after a loop recording (3.5): while the
// record state has a loop, its takes are noted; when a snapshot holds a noted
// take's first clip (clp_<takeId>) the take is spent, and its track is given
// back to be opened if it has take lanes. A take is noted once, so a later
// close stays closed.
export class TakeLaneLatch {
  readonly #pending = new Map<string, string>();
  readonly #seen = new Set<string>();

  record(state: RecordState | null): void {
    if (!state || state.loop === null) return;
    for (const take of state.takes) {
      if (this.#seen.has(take.takeId)) continue;
      this.#seen.add(take.takeId);
      this.#pending.set(take.takeId, take.trackId);
    }
  }

  // The tracks to open now.
  snapshot(snapshot: Snapshot): string[] {
    const open: string[] = [];
    for (const [takeId, trackId] of this.#pending) {
      if (!snapshot.entities[`clip:clp_${takeId}`]) continue;
      this.#pending.delete(takeId);
      if (hasTakeLanes(snapshot, trackId) && !open.includes(trackId)) open.push(trackId);
    }
    return open;
  }
}

export interface TakeMenuItem {
  readonly lane: number;
  // The clips of the lane that overlap the clicked take clip.
  readonly clipIds: readonly string[];
  // One of them is heard.
  readonly heard: boolean;
}

// The take menu of a closed track's take clip (3.5 (b); the arrange mockup's
// takes-a-state1: "Which take to use"): one item per lane with a clip over
// the clicked one's time, the clicked one's own lane among them, in lane order.
export function takeMenuItems(snapshot: Snapshot, clipId: string): TakeMenuItem[] {
  const clip = clipOf(snapshot, clipId);
  if (!clip) return [];
  const clips = trackClips(snapshot, clip.trackId);
  const over = [clip, ...rivals(clips, clip)];
  if (over.length === 1) return [];
  const lanes = [...new Set(over.map(laneOf))].sort((a, b) => a - b);
  return lanes.map((lane) => {
    const own = over.filter((c) => laneOf(c) === lane).sort(byStart);
    return { lane, clipIds: own.map((c) => c.id), heard: own.some((c) => c.muted !== true) };
  });
}

// Choosing several take clips at once (a take menu item whose lane holds two
// pieces there): as chooseClipCommand for each, in one list.
export function chooseClipsCommand(snapshot: Snapshot, clipIds: readonly string[]): TimelineCommand | null {
  const chosen = clipIds.map((id) => clipOf(snapshot, id)).filter((c): c is ClipEntity => c !== null);
  if (chosen.length === 0) return null;
  const clips = trackClips(snapshot, chosen[0]!.trackId);
  return issue(snapshot, chooseCommands(clips, chosen.filter((c) => c.trackId === chosen[0]!.trackId && rivals(clips, c).length > 0)));
}

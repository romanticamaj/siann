// The range operations of the Range Selection tool (m6a-ui-tools; UI redesign
// spec 3.2, "The Range Selection tool"): Split Range, Crop, Delete Time, Cut
// Time and Insert Silence. Each is a pure function of a Snapshot and a range
// and returns one TimelineCommand (one command.execute, one revision) at the
// snapshot's revision, or null when no clip of the range's tracks changes.
// The engine applies a command list atomically and has no overlap rule
// (edit-commands.ts), so each operation is a composition of the existing clip
// commands: every audio-domain clip of the range's tracks is cut into the
// pieces it keeps, each at its new position.
//
// - The first piece of a clip keeps the clip's id: clip.trim (its source and
//   length), clip.move where it moves, then clip.set_fade for a side the
//   trim's rule (architecture spec: the fade in shortened first, the fade out
//   to what is left) does not already leave right. The piece that keeps the
//   clip's start keeps its fade in, the one that keeps its end its fade out,
//   each shortened to fit; a piece that loses that end loses that fade.
// - Every other piece is a new clip: clip.place, then clip.set_fade, then
//   clip.set_mute {muted: true} when the clip is muted, as split does; it
//   stays on the clip's take lane (m6b-clip-lane).
// - A clip that keeps no piece is clip.remove'd.
//
// Music-domain clips and the clips of other tracks are left alone. Framework-free.

import type { ClipEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { newClipId, type TimelineCommand } from './commands';
import { carryLane, type ClipboardContent, type ClipboardItem } from './edit-commands';
import type { TimeRange } from './range';

type Command = Record<string, unknown>;

// A piece a clip keeps: its timeline span [from, to) in the clip as it is,
// and the position it lands at.
interface Piece {
  readonly from: bigint;
  readonly to: bigint;
  readonly at: bigint;
}

function audio(value: bigint): { domain: 'audio'; value: string } {
  return { domain: 'audio', value: value.toString() };
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

function issue(snapshot: Snapshot, commands: Command[]): TimelineCommand | null {
  return commands.length === 0 ? null : { expectedRevision: snapshot.revision, commands };
}

// The audio-domain clips of the range's tracks, in track order, then by position and id.
function clipsOf(snapshot: Snapshot, range: TimeRange): ClipEntity[] {
  const order = new Map(range.trackIds.filter((id) => snapshot.trackOrder.includes(id)).map((id, index) => [id, index]));
  return snapshot.clips
    .filter((c) => c.schema === 'siann.entity.clip.v1' && c.position.domain === 'audio' && order.has(c.trackId))
    .sort((a, b) => {
      const lane = order.get(a.trackId)! - order.get(b.trackId)!;
      if (lane !== 0) return lane;
      const d = BigInt(a.position.value) - BigInt(b.position.value);
      return d < 0n ? -1 : d > 0n ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

function bounds(clip: ClipEntity): { start: bigint; end: bigint } {
  const start = BigInt(clip.position.value);
  return { start, end: start + BigInt(clip.length) };
}

// The fades a piece of length `length` keeps: the fade in when it keeps the
// clip's start, the fade out when it keeps its end, each shortened to fit
// (the fade in first).
function pieceFades(clip: ClipEntity, keepsStart: boolean, keepsEnd: boolean, length: bigint): { fadeIn: bigint; fadeOut: bigint } {
  const fadeIn = keepsStart && clip.fadeIn ? min(BigInt(clip.fadeIn.length), length) : 0n;
  const fadeOut = keepsEnd && clip.fadeOut ? min(BigInt(clip.fadeOut.length), length - fadeIn) : 0n;
  return { fadeIn, fadeOut };
}

// The commands that leave `clip` as `pieces` (none: removed).
function reshape(clip: ClipEntity, pieces: readonly Piece[], clipId: () => string): Command[] {
  if (pieces.length === 0) return [{ op: 'clip.remove', clipId: clip.id }];
  const { start, end } = bounds(clip);
  const source = BigInt(clip.sourceStart);
  const commands: Command[] = [];
  pieces.forEach((piece, index) => {
    const length = piece.to - piece.from;
    const sourceStart = (source + (piece.from - start)).toString();
    const keepsStart = piece.from === start;
    const keepsEnd = piece.to === end;
    const wanted = pieceFades(clip, keepsStart, keepsEnd, length);
    if (index === 0) {
      const trimmed = !keepsStart || !keepsEnd;
      if (trimmed) commands.push({ op: 'clip.trim', clipId: clip.id, sourceStart, length: length.toString() });
      if (piece.at !== start) commands.push({ op: 'clip.move', clipId: clip.id, position: audio(piece.at) });
      if (!trimmed) return;
      // What the trim's rule leaves, and the sides that still differ.
      const leftIn = clip.fadeIn ? min(BigInt(clip.fadeIn.length), length) : 0n;
      const leftOut = clip.fadeOut ? min(BigInt(clip.fadeOut.length), length - leftIn) : 0n;
      const fade: Command = { op: 'clip.set_fade', clipId: clip.id };
      if (clip.fadeIn && leftIn !== wanted.fadeIn) fade.fadeIn = { length: wanted.fadeIn.toString(), curve: clip.fadeIn.curve };
      if (clip.fadeOut && leftOut !== wanted.fadeOut) fade.fadeOut = { length: wanted.fadeOut.toString(), curve: clip.fadeOut.curve };
      if ('fadeIn' in fade || 'fadeOut' in fade) commands.push(fade);
      return;
    }
    const id = clipId();
    commands.push({
      op: 'clip.place',
      clipId: id,
      trackId: clip.trackId,
      mediaId: clip.mediaId,
      position: audio(piece.at),
      sourceStart,
      length: length.toString(),
      gainMilliDb: clip.gainMilliDb,
      ...carryLane(clip),
    });
    if (wanted.fadeIn > 0n || wanted.fadeOut > 0n) {
      const fade: Command = { op: 'clip.set_fade', clipId: id };
      if (wanted.fadeIn > 0n) fade.fadeIn = { length: wanted.fadeIn.toString(), curve: clip.fadeIn!.curve };
      if (wanted.fadeOut > 0n) fade.fadeOut = { length: wanted.fadeOut.toString(), curve: clip.fadeOut!.curve };
      commands.push(fade);
    }
    if (clip.muted) commands.push({ op: 'clip.set_mute', clipId: id, muted: true });
  });
  return commands;
}

// Shift+X: every clip that strictly crosses an edge is split there.
export function splitRangeCommand(snapshot: Snapshot, range: TimeRange, clipId: () => string = newClipId): TimelineCommand | null {
  const commands: Command[] = [];
  for (const clip of clipsOf(snapshot, range)) {
    const { start, end } = bounds(clip);
    const cuts = [range.start, range.end].filter((frame) => frame > start && frame < end);
    if (cuts.length === 0) continue;
    const edges = [start, ...cuts, end];
    const pieces = edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1]!, at: from }));
    commands.push(...reshape(clip, pieces, clipId));
  }
  return issue(snapshot, commands);
}

// Crop: every clip that overlaps the range and reaches past it is trimmed to it.
export function cropCommand(snapshot: Snapshot, range: TimeRange, clipId: () => string = newClipId): TimelineCommand | null {
  const commands: Command[] = [];
  for (const clip of clipsOf(snapshot, range)) {
    const { start, end } = bounds(clip);
    if (start >= range.end || end <= range.start) continue;
    if (start >= range.start && end <= range.end) continue;
    const from = max(start, range.start);
    commands.push(...reshape(clip, [{ from, to: min(end, range.end), at: from }], clipId));
  }
  return issue(snapshot, commands);
}

// The pieces Delete Time leaves of a clip, or null when it is untouched.
function deletePieces(clip: ClipEntity, range: TimeRange): Piece[] | null {
  const { start, end } = bounds(clip);
  const length = range.end - range.start;
  if (end <= range.start) return null;
  if (start >= range.end) return [{ from: start, to: end, at: start - length }];
  const pieces: Piece[] = [];
  if (start < range.start) pieces.push({ from: start, to: range.start, at: start });
  if (end > range.end) pieces.push({ from: range.end, to: end, at: range.start });
  return pieces;
}

function deleteTime(snapshot: Snapshot, range: TimeRange, clipId: () => string): Command[] {
  const commands: Command[] = [];
  if (range.end <= range.start) return commands;
  for (const clip of clipsOf(snapshot, range)) {
    const pieces = deletePieces(clip, range);
    if (pieces) commands.push(...reshape(clip, pieces, clipId));
  }
  return commands;
}

// Shift+Backspace: the range is taken out and the gap closed.
export function deleteTimeCommand(snapshot: Snapshot, range: TimeRange, clipId: () => string = newClipId): TimelineCommand | null {
  return issue(snapshot, deleteTime(snapshot, range, clipId));
}

// Ctrl+Shift+X: Delete Time's list, and the parts inside the range as a
// clipboard whose origin is the range's start (null when none is inside).
export function cutTimeCommand(
  snapshot: Snapshot,
  range: TimeRange,
  clipId: () => string = newClipId,
): { readonly command: TimelineCommand; readonly clipboard: ClipboardContent | null } | null {
  const command = issue(snapshot, deleteTime(snapshot, range, clipId));
  if (!command) return null;
  const items: ClipboardItem[] = [];
  for (const clip of clipsOf(snapshot, range)) {
    const { start, end } = bounds(clip);
    if (start >= range.end || end <= range.start) continue;
    const from = max(start, range.start);
    const to = min(end, range.end);
    const length = to - from;
    const fades = pieceFades(clip, from === start, to === end, length);
    items.push({
      trackId: clip.trackId,
      mediaId: clip.mediaId,
      sourceStart: (BigInt(clip.sourceStart) + (from - start)).toString(),
      length: length.toString(),
      gainMilliDb: clip.gainMilliDb,
      ...(fades.fadeIn > 0n ? { fadeIn: { length: fades.fadeIn.toString(), curve: clip.fadeIn!.curve } } : {}),
      ...(fades.fadeOut > 0n ? { fadeOut: { length: fades.fadeOut.toString(), curve: clip.fadeOut!.curve } } : {}),
      ...(clip.muted ? { muted: true as const } : {}),
      ...carryLane(clip),
      offset: from - range.start,
    });
  }
  const clipboard = items.length === 0 ? null : Object.freeze({ origin: range.start, items: Object.freeze(items) });
  return { command, clipboard };
}

// Ctrl+Shift+E: a clip over the range's start is split there, and everything
// from the start on moves right by the range's length.
export function insertSilenceCommand(snapshot: Snapshot, range: TimeRange, clipId: () => string = newClipId): TimelineCommand | null {
  const length = range.end - range.start;
  const commands: Command[] = [];
  if (length <= 0n) return null;
  for (const clip of clipsOf(snapshot, range)) {
    const { start, end } = bounds(clip);
    if (end <= range.start) continue;
    const pieces: Piece[] =
      start >= range.start
        ? [{ from: start, to: end, at: start + length }]
        : [
            { from: start, to: range.start, at: start },
            { from: range.start, to: end, at: range.start + length },
          ];
    commands.push(...reshape(clip, pieces, clipId));
  }
  return issue(snapshot, commands);
}

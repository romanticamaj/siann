// Applies a command list's clip commands to a snapshot, as the engine's
// document does (architecture spec, "Commands"; m5b-engine-clip-fades): the
// expectation of a glue or a paste is the entities the list leaves, worked
// out here from the protocol's rules and not by the builders under test.
// clip.place adds a clip without fades; clip.move sets the position (and the
// track); clip.trim sets sourceStart and length, shortening the fades only when
// they no longer fit (the fade in to the new length first, the fade out to what
// is left, a side shortened to 0 removed: architecture spec, m5b-engine-clip-fades);
// clip.set_fade sets the sides it names, a length of "0" removing that side,
// and the two must fit the clip; clip.set_gain sets the gain; clip.set_mute
// sets or clears muted (m6a-engine-clip-mute); clip.set_lane and clip.place's
// optional lane set the take lane, absent while 0 (m6b-clip-lane); clip.remove
// deletes the clip.

import assert from 'node:assert/strict';

import type { AutomationLaneEntity, ClipEntity, ClipFade } from '../../../src/renderer/model/document';
import type { Snapshot } from '../../../src/renderer/model/read-model';
import { snapshotOf, withLanes } from './timeline';

type Command = Readonly<Record<string, unknown>>;

// The lane field a clip carries: an integer from 0 to 255, omitted while 0.
function laneField(id: string, lane: unknown): { lane?: number } {
  assert.ok(Number.isInteger(lane) && (lane as number) >= 0 && (lane as number) <= 255, `${id}: lane is an integer from 0 to 255`);
  return lane === 0 ? {} : { lane: lane as number };
}

export function applyClipCommands(snapshot: Snapshot, commands: readonly Command[]): Map<string, ClipEntity> {
  const clips = new Map<string, ClipEntity>(snapshot.clips.map((c) => [c.id, c]));
  for (const command of commands) {
    const id = String(command.clipId);
    const clip = clips.get(id);
    switch (command.op) {
      case 'clip.place': {
        assert.ok(!clip, `${id} already exists`);
        clips.set(id, {
          schema: 'siann.entity.clip.v1',
          id,
          trackId: String(command.trackId),
          mediaId: String(command.mediaId),
          position: command.position as ClipEntity['position'],
          sourceStart: String(command.sourceStart),
          length: String(command.length),
          gainMilliDb: typeof command.gainMilliDb === 'number' ? command.gainMilliDb : 0,
          ...('lane' in command ? laneField(id, command.lane) : {}),
        });
        break;
      }
      case 'clip.move': {
        assert.ok(clip, `${id} is unknown`);
        clips.set(id, { ...clip, position: command.position as ClipEntity['position'], ...(command.trackId ? { trackId: String(command.trackId) } : {}) });
        break;
      }
      case 'clip.trim': {
        assert.ok(clip, `${id} is unknown`);
        const length = BigInt(String(command.length));
        assert.ok(length >= 1n, `${id}: a length of at least one frame`);
        const next: { -readonly [K in keyof ClipEntity]: ClipEntity[K] } = { ...clip, sourceStart: String(command.sourceStart), length: length.toString() };
        const fadeIn = BigInt(clip.fadeIn?.length ?? '0');
        const keptIn = fadeIn < length ? fadeIn : length;
        const fadeOut = BigInt(clip.fadeOut?.length ?? '0');
        const keptOut = fadeOut < length - keptIn ? fadeOut : length - keptIn;
        if (clip.fadeIn) {
          if (keptIn > 0n) next.fadeIn = { ...clip.fadeIn, length: keptIn.toString() };
          else delete next.fadeIn;
        }
        if (clip.fadeOut) {
          if (keptOut > 0n) next.fadeOut = { ...clip.fadeOut, length: keptOut.toString() };
          else delete next.fadeOut;
        }
        clips.set(id, next);
        break;
      }
      case 'clip.set_fade': {
        assert.ok(clip, `${id} is unknown`);
        const next: { -readonly [K in keyof ClipEntity]: ClipEntity[K] } = { ...clip };
        for (const side of ['fadeIn', 'fadeOut'] as const) {
          const fade = command[side] as ClipFade | undefined;
          if (!fade) continue;
          if (fade.length === '0') delete next[side];
          else next[side] = { ...fade };
        }
        assert.ok(BigInt(next.fadeIn?.length ?? '0') + BigInt(next.fadeOut?.length ?? '0') <= BigInt(next.length), `${id}: the fades fit`);
        clips.set(id, next);
        break;
      }
      case 'clip.set_mute': {
        assert.ok(clip, `${id} is unknown`);
        assert.equal(typeof command.muted, 'boolean', `${id}: muted is a boolean`);
        const next: { -readonly [K in keyof ClipEntity]: ClipEntity[K] } = { ...clip };
        if (command.muted === true) next.muted = true;
        else delete next.muted;
        clips.set(id, next);
        break;
      }
      case 'clip.set_lane': {
        assert.ok(clip, `${id} is unknown`);
        const next: { -readonly [K in keyof ClipEntity]: ClipEntity[K] } = { ...clip };
        delete next.lane;
        clips.set(id, { ...next, ...laneField(id, command.lane) });
        break;
      }
      case 'clip.set_gain': {
        assert.ok(clip, `${id} is unknown`);
        clips.set(id, { ...clip, gainMilliDb: command.gainMilliDb as number });
        break;
      }
      case 'clip.remove': {
        assert.ok(clip, `${id} is unknown`);
        clips.delete(id);
        break;
      }
      default:
        assert.fail(`not a clip command: ${String(command.op)}`);
    }
  }
  return clips;
}

// The snapshot after the list, with a new revision.
export function applied(snapshot: Snapshot, commands: readonly Command[], revision = 'r8'): Snapshot {
  const clips = [...applyClipCommands(snapshot, commands).values()];
  return snapshotOf(snapshot.trackOrder, snapshot.tracks, snapshot.media, clips, revision);
}

// Applies a command list's automation lane commands (protocol-engine-v0.md,
// "Automation lanes"; m6a-ui-automation) with the engine's refusals as
// assertions: a used id, a taken target, an unknown lane, points that are not
// strictly increasing integers in 0..2^42, a value out of the target's range.
// read is omitted while true.
const LANE_MAX = 1n << 42n;

function checkPoints(target: { readonly ref: string; readonly param: string }, value: unknown): AutomationLaneEntity['points'] {
  assert.ok(Array.isArray(value), 'points is a list');
  let before = -1n;
  for (const point of value as Array<{ position: unknown; value: unknown }>) {
    assert.deepEqual(Object.keys(point).sort(), ['position', 'value'], 'a point has position and value only');
    assert.match(String(point.position), /^(0|[1-9][0-9]*)$/);
    assert.equal(typeof point.position, 'string');
    const at = BigInt(point.position as string);
    assert.ok(at > before && at <= LANE_MAX, `invalid_lane_points: ${at} after ${before}`);
    before = at;
    assert.ok(Number.isInteger(point.value), `an integer value: ${String(point.value)}`);
    const v = point.value as number;
    if (target.ref.startsWith('plugin_slot:')) assert.ok(v >= 0 && v <= 1_000_000, `invalid_lane_points: ${v}`);
    else if (target.param === 'pan') assert.ok(v >= -10_000 && v <= 10_000, `invalid_lane_points: ${v}`);
    else assert.ok(v === -2147483648 || (v >= -144_000 && v <= 24_000), `invalid_lane_points: ${v}`);
  }
  return value as AutomationLaneEntity['points'];
}

export function appliedLanes(snapshot: Snapshot, commands: readonly Command[]): Snapshot {
  const lanes = new Map<string, AutomationLaneEntity>(snapshot.automationLanes.map((l) => [l.id, l]));
  for (const command of commands) {
    const id = String(command.laneId);
    const current = lanes.get(id);
    switch (command.op) {
      case 'automation.add_lane': {
        assert.ok(!current, `already_exists: ${id}`);
        const target = command.target as AutomationLaneEntity['target'];
        assert.ok(![...lanes.values()].some((l) => l.target.ref === target.ref && l.target.param === target.param), 'lane_target_taken');
        lanes.set(id, { schema: 'siann.entity.automation_lane.v1', id, target, ...(command.read === false ? { read: false as const } : {}), points: checkPoints(target, command.points ?? []) });
        break;
      }
      case 'automation.set_points':
        assert.ok(current, `not_found: ${id}`);
        lanes.set(id, { ...current, points: checkPoints(current.target, command.points) });
        break;
      case 'automation.set_read': {
        assert.ok(current, `not_found: ${id}`);
        assert.equal(typeof command.read, 'boolean');
        const { read: _read, ...rest } = current;
        lanes.set(id, command.read === true ? rest : { ...rest, read: false });
        break;
      }
      default:
        assert.fail(`not a lane command: ${String(command.op)}`);
    }
  }
  return withLanes(snapshot, [...lanes.values()]);
}

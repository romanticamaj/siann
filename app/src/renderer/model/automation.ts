// A channel's automation (m6a-ui-automation; UI redesign 3.5, R and W;
// docs/schemas/protocol-engine-v0.md, "Automation lanes"; protocol-automation-
// v0.md). A channel is a track, a bus or the master, by its entity ref.
//
// - R is the document's: lit while a lane on one of the channel's targets
//   reads. A press is one command.execute of automation.set_read commands.
// - W is the engine's arm state (model/arm-store.ts): lit while any of the
//   channel's targets is armed, by any connection. It commits nothing.
// - The id of a drawn lane is the one the engine derives for a write pass, so
//   a pass and a drawn point agree on the entity (architecture spec, Write
//   modes, item 8).
// Pure and framework-free.

import type { TimelineCommand } from '../timeline/commands';
import type { CapabilitySelector } from './capabilities';
import type { AutomationLaneEntity } from './document';
import { sha256Hex } from './hash';
import type { Snapshot } from './read-model';

export interface AutomationTarget {
  readonly ref: string;
  // gain, pan, level, or a plugin slot's parameter id.
  readonly param: string;
}

export const WRITE_MODES = ['write', 'touch', 'latch'] as const;
export type WriteMode = (typeof WRITE_MODES)[number];

export interface ArmedTarget {
  readonly target: AutomationTarget;
  readonly mode: WriteMode;
  readonly trim: boolean;
}

export const targetKey = (target: AutomationTarget): string => `${target.ref}/${target.param}`;
export const sameTarget = (a: AutomationTarget, b: AutomationTarget): boolean => a.ref === b.ref && a.param === b.param;

// What R and W of a channel act on: gain and pan, the master's gain only.
export function channelTargets(ref: string): readonly AutomationTarget[] {
  if (ref.startsWith('track:') || ref.startsWith('bus:')) return [{ ref, param: 'gain' }, { ref, param: 'pan' }];
  return ref === 'master:master' ? [{ ref, param: 'gain' }] : [];
}

export function laneOn(snapshot: Snapshot, target: AutomationTarget): AutomationLaneEntity | null {
  return snapshot.automationLanes.find((lane) => sameTarget(lane.target, target)) ?? null;
}

// `read` is omitted from the entity while it is true.
export const laneReads = (lane: AutomationLaneEntity): boolean => lane.read !== false;

const channelLanes = (snapshot: Snapshot, ref: string): AutomationLaneEntity[] =>
  channelTargets(ref)
    .map((target) => laneOn(snapshot, target))
    .filter((lane) => lane !== null);

// 'none': the channel has no lane (R is disabled with the reason).
export type ReadState = 'none' | 'off' | 'on';

export function readState(snapshot: Snapshot | null, ref: string): ReadState {
  const lanes = snapshot ? channelLanes(snapshot, ref) : [];
  if (lanes.length === 0) return 'none';
  return lanes.some(laneReads) ? 'on' : 'off';
}

// A press on R: off for each reading lane while lit, else on for each lane.
export function readCommand(snapshot: Snapshot, ref: string): TimelineCommand | null {
  const lanes = channelLanes(snapshot, ref);
  const reading = lanes.filter(laneReads);
  const change = reading.length > 0 ? reading : lanes;
  if (change.length === 0) return null;
  return {
    commands: change.map((lane) => ({ op: 'automation.set_read', laneId: lane.id, read: reading.length === 0 })),
    expectedRevision: snapshot.revision,
  };
}

// The first armed target of the channel, or null while W is unlit.
export function armedOn(armed: readonly ArmedTarget[] | null, ref: string): ArmedTarget | null {
  const targets = channelTargets(ref);
  return armed?.find((entry) => targets.some((target) => sameTarget(target, entry.target))) ?? null;
}

// The params of one automation.arm; trim goes with touch and latch only.
export function armParams(ref: string, mode: WriteMode | 'off', trim: boolean): Record<string, unknown> {
  return { targets: channelTargets(ref), mode, ...(trim && (mode === 'touch' || mode === 'latch') ? { trim: true } : {}) };
}

export interface AutomationGates {
  // R and the Automation section's head.
  readonly read: boolean;
  // W and the section's body.
  readonly write: boolean;
  // The arrow and the lane rows.
  readonly lanes: boolean;
  // Tool 8.
  readonly draw: boolean;
}

// What each control needs of engine.capabilities (UI redesign 3.0).
export function automationGates(can: CapabilitySelector): AutomationGates {
  const lanes = can.feature('automationLanes');
  const read = lanes && can.command('automation.set_read');
  return {
    read,
    write: read && can.feature('automationWritePasses') && can.has('automation.arm') && can.has('automation.arm_state'),
    lanes,
    draw: lanes && can.command('automation.add_lane') && can.command('automation.set_points'),
  };
}

// "lane_" and the first 16 hex digits of the SHA-256 of "<ref>/<param>", with
// "#<n>" hashed after it while a lane on another target holds the id.
export async function deriveLaneId(snapshot: Snapshot, target: AutomationTarget): Promise<string> {
  const key = targetKey(target);
  for (let n = 0; ; n += 1) {
    const id = `lane_${(await sha256Hex(n === 0 ? key : `${key}#${n}`)).slice(0, 16)}`;
    const holder = snapshot.entities[`automation_lane:${id}`] as AutomationLaneEntity | undefined;
    if (!holder || sameTarget(holder.target, target)) return id;
  }
}

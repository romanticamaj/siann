// Which automation rows a track shows (m5c-ui-clips-automation; UI redesign
// 11.1, "Rows and the lane header"; automation-a): absent a stored list, 3.2's
// rows (laneRows: Volume, Pan, then the lanes on the track's sends and slots);
// the first close, change or add stores the list (siann.layout.v1's
// automationRows) and from then on it alone decides, in its order; a key whose
// target is gone, or is not this track's, is skipped. The parameter menu and
// the add menu list Volume, Pan and each send's level under "Channel", then
// under each slot's name the parameters that have a lane. Pure.

import type { T } from '../i18n/t';
import { laneOn, targetKey, type AutomationTarget } from '../model/automation';
import type { BusEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { laneRows, type LaneRow } from './automation-lanes';
import { laneName } from './lane-precision';
import type { MenuItem } from './ruler-menu';

export function defaultRowKeys(snapshot: Snapshot, track: TrackEntity): string[] {
  return laneRows(snapshot, track).map((row) => row.key);
}

function splitKey(key: string): AutomationTarget | null {
  const at = key.lastIndexOf('/');
  if (at <= 0 || at === key.length - 1) return null;
  return { ref: key.slice(0, at), param: key.slice(at + 1) };
}

function busName(snapshot: Snapshot, sendId: string): string {
  const send = snapshot.entities[`send:${sendId}`] as SendEntity | undefined;
  const bus = send ? (snapshot.entities[`bus:${send.busId}`] as BusEntity | undefined) : undefined;
  return bus?.name ?? sendId;
}

function slotName(snapshot: Snapshot, slotId: string): string {
  return (snapshot.entities[`plugin_slot:${slotId}`] as PluginSlotEntity | undefined)?.name ?? slotId;
}

// The row a stored key names on this track, or null.
export function rowOfKey(snapshot: Snapshot, track: TrackEntity, key: string): LaneRow | null {
  const target = splitKey(key);
  if (!target) return null;
  const lane = laneOn(snapshot, target);
  const [kind, id] = [target.ref.slice(0, target.ref.indexOf(':')), target.ref.slice(target.ref.indexOf(':') + 1)];
  if (kind === 'track') {
    if (id !== track.id || (target.param !== 'gain' && target.param !== 'pan')) return null;
    return { key: targetKey(target), target, kind: target.param, lane, name: { kind: target.param } };
  }
  if (kind === 'send') {
    if (!(track.sends ?? []).includes(id) || target.param !== 'level' || !snapshot.entities[`send:${id}`]) return null;
    return { key: targetKey(target), target, kind: 'level', lane, name: { kind: 'level', bus: busName(snapshot, id) } };
  }
  if (kind === 'plugin_slot') {
    if (!(track.inserts ?? []).includes(id) || !snapshot.entities[target.ref]) return null;
    return { key: targetKey(target), target, kind: 'slot', lane, name: { kind: 'slot', slot: slotName(snapshot, id), param: target.param } };
  }
  return null;
}

export function shownRows(snapshot: Snapshot, track: TrackEntity, stored: readonly string[] | undefined): LaneRow[] {
  if (stored === undefined) return laneRows(snapshot, track);
  const rows: LaneRow[] = [];
  for (const key of stored) {
    const row = rowOfKey(snapshot, track, key);
    if (row && !rows.some((r) => r.key === row.key)) rows.push(row);
  }
  return rows;
}

export const closeRowKeys = (keys: readonly string[], key: string): string[] => keys.filter((k) => k !== key);

export function changeRowKeys(keys: readonly string[], from: string, to: string): string[] {
  if (from === to || keys.includes(to)) return [...keys];
  return keys.map((k) => (k === from ? to : k));
}

export const addRowKey = (keys: readonly string[], key: string): string[] => (keys.includes(key) ? [...keys] : [...keys, key]);

interface Candidate {
  readonly key: string;
  readonly text: string;
  // 0: Channel; 1 + the slot's index: the slot.
  readonly group: number;
  readonly head: string;
}

// Every target the menus can offer, in their order.
function candidates(snapshot: Snapshot, track: TrackEntity, gates: { readonly sends: boolean }, t: T): Candidate[] {
  const channel = t('automationRows.channel');
  const out: Candidate[] = [];
  for (const param of ['gain', 'pan'] as const) out.push({ key: `track:${track.id}/${param}`, text: laneName({ kind: param }, t), group: 0, head: channel });
  if (gates.sends) {
    for (const id of track.sends ?? []) {
      if (!snapshot.entities[`send:${id}`]) continue;
      out.push({ key: `send:${id}/level`, text: t('automationRows.sendLevel', { bus: busName(snapshot, id) }), group: 0, head: channel });
    }
  }
  (track.inserts ?? []).forEach((id, index) => {
    const ref = `plugin_slot:${id}`;
    const lanes = snapshot.automationLanes.filter((lane) => lane.target.ref === ref).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const lane of lanes) out.push({ key: targetKey(lane.target), text: lane.target.param, group: 1 + index, head: slotName(snapshot, id) });
  });
  return out;
}

function itemsOf(list: readonly Candidate[], role: 'menuitem' | 'menuitemradio', own: string | null): MenuItem<string>[] {
  return list.map((c, i) => ({
    id: c.key,
    label: 'automationRows.paramMenu',
    text: c.text,
    key: '',
    disabled: false,
    reason: null,
    group: c.group,
    role,
    ...(role === 'menuitemradio' ? { checked: c.key === own } : {}),
    ...(i === 0 || list[i - 1]!.group !== c.group ? { head: c.head } : {}),
  }));
}

// A row's parameter menu: its own parameter checked, the others the track
// does not show yet.
export function paramMenuItems(snapshot: Snapshot, track: TrackEntity, shown: readonly string[], own: string, gates: { readonly sends: boolean }, t: T): MenuItem<string>[] {
  return itemsOf(
    candidates(snapshot, track, gates, t).filter((c) => c.key === own || !shown.includes(c.key)),
    'menuitemradio',
    own,
  );
}

// The add row's menu: what the track does not show.
export function addMenuItems(snapshot: Snapshot, track: TrackEntity, shown: readonly string[], gates: { readonly sends: boolean }, t: T): MenuItem<string>[] {
  return itemsOf(
    candidates(snapshot, track, gates, t).filter((c) => !shown.includes(c.key)),
    'menuitem',
    null,
  );
}

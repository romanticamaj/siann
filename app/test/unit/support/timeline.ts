// A small session snapshot for the timeline tests: two tracks in a trackOrder
// that is not their id order, two media entities and three audio-domain clips.
// Built as a plain frozen object (the read model's Snapshot shape); the
// geometry and command modules read only these fields.

import type { AutomationLaneEntity, ClipEntity, Entity, MarkerEntity, MediaEntity, MidiClipEntity, RootEntity, TrackEntity } from '../../../src/renderer/model/document';
import type { Snapshot } from '../../../src/renderer/model/read-model';

export function track(id: string): TrackEntity {
  return { schema: 'siann.entity.track.v1', id, name: id, kind: 'audio', channels: 2, gainMilliDb: 0, pan: 0, mute: false, solo: false };
}

export function media(id: string, frames: string, contentHash = `sha256:${'0'.repeat(63)}1`): MediaEntity {
  return { schema: 'siann.entity.media.v1', id, contentHash, format: 'wav', channels: 1, sampleRate: 48000, frames };
}

export function clip(id: string, trackId: string, mediaId: string, position: string, sourceStart: string, length: string): ClipEntity {
  return {
    schema: 'siann.entity.clip.v1',
    id,
    trackId,
    mediaId,
    position: { domain: 'audio', value: position },
    sourceStart,
    length,
    gainMilliDb: 0,
  };
}

export function snapshotOf(
  trackOrder: readonly string[],
  tracks: readonly TrackEntity[],
  mediaRows: readonly MediaEntity[],
  clips: readonly ClipEntity[],
  revision = 'r7',
): Snapshot {
  const root: RootEntity = { schema: 'siann.entity.root.v1', id: 'root', name: 'Song', sampleRate: 48000, tempo: [], trackOrder };
  const entities: Record<string, Entity> = { 'root:root': root };
  for (const t of tracks) entities[`track:${t.id}`] = t;
  for (const m of mediaRows) entities[`media:${m.id}`] = m;
  for (const c of clips) entities[`clip:${c.id}`] = c;
  const byId = <T extends { id: string }>(rows: readonly T[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
  return Object.freeze({
    revision,
    seq: '1',
    documentHash: `sha256:${'a'.repeat(64)}`,
    entities,
    entityHashes: {},
    root,
    media: byId(mediaRows),
    tracks: byId(tracks),
    clips: byId(clips),
    pluginSlots: [],
    locators: null,
    master: null,
    buses: [],
    sends: [],
    busOrder: [],
    markers: [],
    automationLanes: [],
    midiClips: [],
    vcas: [],
    groups: [],
    trackOrder,
  });
}

// trk_b is drawn first (trackOrder), then trk_a.
export function sampleSnapshot(): Snapshot {
  return snapshotOf(
    ['trk_b', 'trk_a'],
    [track('trk_a'), track('trk_b')],
    [media('med_sq', '48000'), media('med_si', '96000', `sha256:${'0'.repeat(63)}2`)],
    [
      clip('clp_1', 'trk_b', 'med_sq', '4800', '0', '24000'),
      clip('clp_2', 'trk_a', 'med_si', '0', '1000', '9600'),
      clip('clp_3', 'trk_a', 'med_sq', '48000', '24000', '24000'),
    ],
  );
}

// The snapshot with these markers (m5b-ui-markers): the markers table in id
// order, as the read model keeps it, and each one under marker:<id>.
export function withMarkers(snapshot: Snapshot, markers: readonly MarkerEntity[]): Snapshot {
  const entities: Record<string, Entity> = { ...snapshot.entities };
  for (const m of markers) entities[`marker:${m.id}`] = m;
  return Object.freeze({ ...snapshot, entities, markers: [...markers].sort((a, b) => (a.id < b.id ? -1 : 1)) });
}

// A position marker, or a cycle marker with a length.
export function marker(id: string, number: number, position: string, name: string, length?: string): MarkerEntity {
  return { schema: 'siann.entity.marker.v1', id, number, name, position, ...(length !== undefined ? { length } : {}) };
}

// The snapshot with these automation lanes (m6a-ui-automation): the lanes table in id
// order, as the read model keeps it, and each one under automation_lane:<id>.
export function withLanes(snapshot: Snapshot, lanes: readonly AutomationLaneEntity[]): Snapshot {
  const entities: Record<string, Entity> = Object.fromEntries(Object.entries(snapshot.entities).filter(([ref]) => !ref.startsWith('automation_lane:')));
  for (const l of lanes) entities[`automation_lane:${l.id}`] = l;
  return Object.freeze({ ...snapshot, entities, automationLanes: [...lanes].sort((a, b) => (a.id < b.id ? -1 : 1)) });
}

// An instrument track (m6b-midi-model): an ordinary track of kind instrument.
export function instrument(id: string): TrackEntity {
  return { ...track(id), kind: 'instrument', midiInput: { port: 0, channel: 0 } };
}

// A MIDI clip of one note over its whole length; position and length in ticks.
export function midiClip(id: string, trackId: string, position: string, length: string): MidiClipEntity {
  return { schema: 'siann.entity.midi_clip.v1', id, trackId, position: { domain: 'music', value: position }, length, events: [['0', 144, 60, 100], [length, 128, 60, 0]] };
}

// The snapshot with these MIDI clips: the table in id order, as the read model
// keeps it, and each one under midi_clip:<id>.
export function withMidiClips(snapshot: Snapshot, clips: readonly MidiClipEntity[]): Snapshot {
  const entities: Record<string, Entity> = { ...snapshot.entities };
  for (const c of clips) entities[`midi_clip:${c.id}`] = c;
  return Object.freeze({ ...snapshot, entities, midiClips: [...clips].sort((a, b) => (a.id < b.id ? -1 : 1)) });
}

// A lane on ref/param with [position, value] points; reading unless read is false.
export function lane(id: string, ref: string, param: string, points: ReadonlyArray<readonly [string, number]> = [], read = true): AutomationLaneEntity {
  return { schema: 'siann.entity.automation_lane.v1', id, target: { ref, param }, ...(read ? {} : { read: false as const }), points: points.map(([position, value]) => ({ position, value })) };
}

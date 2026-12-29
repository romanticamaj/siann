// The session document as the protocol carries it (docs/schemas/
// protocol-events-v1.md): entity JSON in its hashed form, matching
// native/libs/model/include/siann/model/entities.hpp and the model's toJson.
// 64-bit fields (ticks, frames, sample positions, seq) stay decimal strings,
// because JSON numbers lose precision above 2^53. Framework-free.

export type EntityType =
  | 'root'
  | 'media'
  | 'track'
  | 'clip'
  | 'plugin_slot'
  | 'locators'
  | 'master'
  | 'bus'
  | 'send'
  | 'marker'
  | 'automation_lane'
  | 'midi_clip'
  | 'vca'
  | 'group';

export const ENTITY_TYPES: readonly EntityType[] = [
  'root', 'media', 'track', 'clip', 'plugin_slot', 'locators', 'master', 'bus', 'send', 'marker', 'automation_lane', 'midi_clip',
  'vca', 'group',
];

export interface TempoPoint {
  readonly ticks: string;
  readonly milliBpm: number;
}

export interface RootEntity {
  readonly schema: 'siann.entity.root.v1';
  readonly id: 'root';
  readonly name: string;
  readonly sampleRate: number;
  readonly tempo: readonly TempoPoint[];
  readonly trackOrder: readonly string[];
  // The mixer's bus order (m5b-engine-buses-sends); absent while there are no buses.
  readonly busOrder?: readonly string[];
}

export interface MediaEntity {
  readonly schema: 'siann.entity.media.v1';
  readonly id: string;
  readonly contentHash: string;
  readonly originalHash?: string;
  readonly format: 'wav' | 'flac';
  readonly channels: number;
  readonly sampleRate: number;
  readonly frames: string;
  // The imported file's base name (m5b-engine-project-media); absent when the
  // media has none, and then not in the entity's JSON or its hash.
  readonly name?: string;
}

export interface TrackEntity {
  readonly schema: 'siann.entity.track.v1';
  readonly id: string;
  readonly name: string;
  // An instrument track holds MIDI clips, an audio track clips (m6b-midi-model).
  readonly kind: 'audio' | 'instrument';
  readonly channels: number;
  // Integer milli-dB; -2147483648 is minus infinity (the fader minimum).
  readonly gainMilliDb: number;
  // -10000 (hard left) to 10000 (hard right).
  readonly pan: number;
  readonly mute: boolean;
  readonly solo: boolean;
  // Plugin slot ids in signal order; absent when the track has no inserts.
  readonly inserts?: readonly string[];
  // The input it records from (m5b-engine-record): the first device input channel
  // (0-based) and 1 or 2 channels; absent while none is set.
  readonly input?: { readonly port: number; readonly channels: number };
  // Its monitoring mode (m5b-engine-monitoring); absent while off.
  readonly monitor?: 'auto' | 'input';
  // Send ids in order and the bus it outputs to (m5b-engine-buses-sends); both
  // absent while empty, the output while the track feeds the master.
  readonly sends?: readonly string[];
  readonly output?: { readonly busId: string };
  // Plain text, 1 to 16,384 UTF-8 bytes (m5b-engine-track-notes); absent while
  // the track has none (track.set_notes with "" removes it).
  readonly notes?: string;
  // An instrument track's MIDI input: an index into the engine's open MIDI inputs
  // and a channel, 0 for every one, else 1 to 16; absent while none is set.
  readonly midiInput?: { readonly port: number; readonly channel: number };
}

export interface ClipPosition {
  readonly domain: 'audio' | 'music';
  readonly value: string;
}

export interface ClipEntity {
  readonly schema: 'siann.entity.clip.v1';
  readonly id: string;
  readonly trackId: string;
  readonly mediaId: string;
  readonly position: ClipPosition;
  readonly sourceStart: string;
  readonly length: string;
  readonly gainMilliDb: number;
  // m5b-engine-clip-fades: present only while the side's length is not 0.
  readonly fadeIn?: ClipFade;
  readonly fadeOut?: ClipFade;
  // m6a-engine-clip-mute: present (true) only while the clip is muted.
  readonly muted?: true;
  // m6b-clip-lane: the take lane, 1 to 255; absent on lane 0.
  readonly lane?: number;
}

// One side of a clip's fades: length in media frames as a decimal string.
export interface ClipFade {
  readonly length: string;
  readonly curve: 'linear' | 'equal_power';
}

export interface PluginSlotEntity {
  readonly schema: 'siann.entity.plugin_slot.v1';
  readonly id: string;
  // Exactly one of trackId or busId (m5b-engine-buses-sends): a bus's slot has
  // busId and no trackId; a master's slot (m6c-engine-master-channel) has
  // master: true and neither.
  readonly trackId?: string;
  readonly busId?: string;
  readonly master?: true;
  readonly format: string;
  readonly uid: string;
  readonly name: string;
  readonly path: string;
  readonly stateBlob?: string;
  readonly bypass: boolean;
  // m6c-sidechain: the one channel whose post-fader signal keys the plugin,
  // present only while set. Nothing draws it yet.
  readonly sidechain?: { readonly trackId: string } | { readonly busId: string };
}

// The left and right locators (m5-ui-engine-loop-click): a singleton entity,
// absent until first set. Audio-domain frames as decimal strings, left < right.
export interface LocatorsEntity {
  readonly schema: 'siann.entity.locators.v1';
  readonly id: 'locators';
  readonly left: string;
  readonly right: string;
}

// The master gain (m5b-engine-master): a singleton entity, present only while the
// gain is not 0 dB. gainMilliDb has the track gain's range (-2147483648 is minus
// infinity).
export interface MasterEntity {
  readonly schema: 'siann.entity.master.v1';
  readonly id: 'master';
  readonly gainMilliDb: number;
  // m6c-engine-master-channel: written only as true, and only while not empty.
  readonly mute?: true;
  readonly inserts?: readonly string[];
}

// A bus (m5b-engine-buses-sends): always stereo, a fader like a track's, its
// inserts and its output (absent while it feeds the master).
export interface BusEntity {
  readonly schema: 'siann.entity.bus.v1';
  readonly id: string;
  readonly name: string;
  readonly channels: 2;
  readonly gainMilliDb: number;
  readonly pan: number;
  readonly mute: boolean;
  readonly solo: boolean;
  readonly inserts?: readonly string[];
  readonly output?: { readonly busId: string };
}

// A send from a track to a bus (m5b-engine-buses-sends).
export interface SendEntity {
  readonly schema: 'siann.entity.send.v1';
  readonly id: string;
  readonly trackId: string;
  readonly busId: string;
  readonly levelMilliDb: number;
  readonly pre: boolean;
  readonly enabled: boolean;
}

// A position marker or, with a length, a cycle marker (m5b-engine-markers, UI
// redesign E-8). number is 1..9999, unique among the markers of its kind; name
// is 0 to 255 UTF-8 bytes (may be empty); position and length are audio-domain
// frames as decimal strings.
export interface MarkerEntity {
  readonly schema: 'siann.entity.marker.v1';
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly position: string;
  readonly length?: string;
}

// An automation lane (m6a-lanes; protocol-engine-v0.md, "Automation lanes"):
// target ref "track:<id>", "bus:<id>", "send:<id>" or "master:master" and its
// param; points with decimal-string positions and integer values in the
// target's unit; read omitted while true. The event display draws a track's
// lanes in its rows (timeline/automation-lanes.ts, m6a-ui-automation).
export interface AutomationLaneEntity {
  readonly schema: 'siann.entity.automation_lane.v1';
  readonly id: string;
  readonly target: { readonly ref: string; readonly param: string };
  readonly read?: false;
  readonly points: ReadonlyArray<{ readonly position: string; readonly value: number }>;
}

// One channel voice message: the tick from the clip's start, the status and its data bytes.
export type MidiEvent = readonly [tick: string, status: number, data1: number, data2: number];

// A clip of MIDI events on an instrument track (m6b-midi-model;
// protocol-engine-v0.md): position and length in ticks as decimal strings. Nothing
// draws it yet.
export interface MidiClipEntity {
  readonly schema: 'siann.entity.midi_clip.v1';
  readonly id: string;
  readonly trackId: string;
  readonly position: { readonly domain: 'music'; readonly value: string };
  readonly length: string;
  readonly events: readonly MidiEvent[];
  // As on ClipEntity: 1 to 255, absent on lane 0; present (true) only while muted.
  readonly lane?: number;
  readonly muted?: true;
}

// A VCA (m6c-groups-vca; protocol-engine-v0.md): no audio passes through it;
// the channels of each group that names it hear their own gain plus its gain,
// and are silent while it is muted. Nothing draws it yet.
export interface VcaEntity {
  readonly schema: 'siann.entity.vca.v1';
  readonly id: string;
  readonly name: string;
  readonly gainMilliDb: number;
  readonly mute: boolean;
}

// A group (m6c-groups-vca): "track:<id>" and "bus:<id>" refs, sorted, a channel
// in at most one group; vcaId present only while set. Nothing draws it yet.
export interface GroupEntity {
  readonly schema: 'siann.entity.group.v1';
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly vcaId?: string;
}

export type Entity =
  | VcaEntity
  | GroupEntity
  | MidiClipEntity
  | AutomationLaneEntity
  | MarkerEntity
  | BusEntity
  | SendEntity
  | RootEntity
  | MediaEntity
  | TrackEntity
  | ClipEntity
  | PluginSlotEntity
  | LocatorsEntity
  | MasterEntity;

export interface EntityRef {
  readonly type: EntityType;
  readonly id: string;
}

const REF_RE = /^(root|media|track|clip|plugin_slot|locators|master|bus|send|marker|automation_lane|midi_clip|vca|group):([A-Za-z0-9_-]{1,64})$/;

// "<type>:<id>" as session.fetch and changedIds name an entity; null for
// anything else.
export function parseRef(text: string): EntityRef | null {
  const match = REF_RE.exec(text);
  if (!match) return null;
  return { type: match[1] as EntityType, id: match[2]! };
}

// The tables of a sync chunk and of Document::toJson(), in sync order.
export const TABLES = [
  ['media', 'media'],
  ['tracks', 'track'],
  ['clips', 'clip'],
  ['pluginSlots', 'plugin_slot'],
  // After the master (m5b-engine-buses-sends); each only in a chunk that holds rows.
  ['buses', 'bus'],
  ['sends', 'send'],
  // After the sends (m5b-engine-markers); only in a chunk that holds markers.
  ['markers', 'marker'],
  // After the markers (m6a-lanes); only in a chunk that holds lanes.
  ['automationLanes', 'automation_lane'],
  // After the lanes (m6b-midi-model); only in a chunk that holds MIDI clips.
  ['midiClips', 'midi_clip'],
  // After the MIDI clips, VCAs then groups (m6c-groups-vca); each only in a chunk that holds rows.
  ['vcas', 'vca'],
  ['groups', 'group'],
] as const;

export interface SyncChunk {
  readonly revision: string;
  readonly seq: string;
  readonly documentHash: string;
  readonly entities: number;
  readonly meters: unknown;
  readonly chunk: {
    readonly root?: RootEntity;
    readonly media?: readonly MediaEntity[];
    readonly tracks?: readonly TrackEntity[];
    readonly clips?: readonly ClipEntity[];
    // Present only in a chunk that holds slots.
    readonly pluginSlots?: readonly PluginSlotEntity[];
    // A single object, present only in the chunk that holds it.
    readonly locators?: LocatorsEntity;
    // Likewise, after the locators, and only while the master gain is not 0 dB.
    readonly master?: MasterEntity;
    readonly buses?: readonly BusEntity[];
    readonly sends?: readonly SendEntity[];
    readonly markers?: readonly MarkerEntity[];
    readonly automationLanes?: readonly AutomationLaneEntity[];
    readonly midiClips?: readonly MidiClipEntity[];
    readonly vcas?: readonly VcaEntity[];
    readonly groups?: readonly GroupEntity[];
  };
  readonly next: string | null;
}

export type ChangeKind = 'added' | 'removed' | 'modified';

export interface SessionChanged {
  readonly schema?: string;
  readonly seq: string;
  readonly sessionId?: string;
  readonly revision: string;
  readonly type: 'session.changed';
  readonly parents?: readonly string[];
  readonly cause?: string;
  readonly actor?: string;
  readonly time?: string;
  readonly documentHash: string;
  readonly changedIds: ReadonlyArray<{ readonly ref: string; readonly change: ChangeKind }>;
}

export interface FetchedEntity {
  readonly ref: string;
  readonly entity?: unknown;
  readonly missing?: true;
}

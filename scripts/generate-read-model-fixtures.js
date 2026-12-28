#!/usr/bin/env node
// Regenerates fixtures/protocol/read-model-sequence.json.
//
// A session as a client of protocol events v1 sees it
// (docs/schemas/protocol-events-v1.md, "Client read model"): a base document
// served by session.sync in chunks of 2 entities at one pinned revision, then
// three session.changed events with the session.fetch answers at each event's
// revision and the document and documentHash after each step. A second part
// (m5-ui-engine-loop-click) continues the session with the singleton locators
// entity: deltas that add, modify and remove locators:locators, and a sync of a
// document that holds it (a single object after pluginSlots). A third part
// (m5b-engine-master) does the same for the singleton master entity, and syncs a
// document holding both singletons (master after locators). A fourth part
// (m5b-engine-plan-metadata) is two events the read model does not model, right
// after the base sync: a plan.changed with the plan metadata and an
// agent.changed; a client advances lastSeq past them and changes nothing else.
// A fifth part (m5b-engine-buses-sends) adds a bus and a send, changes the bus and removes it
// with its send, and syncs a document holding them (buses and sends after the
// master, each table only in a chunk that holds rows). A sixth part
// (m5b-engine-clip-fades), also after the master steps and independent of the
// fifth, sets both fades on clp_1 and then removes them (clip.set_fade with
// length "0"), so its hash and the document hash return to the values before
// the first step. A seventh part (m5b-engine-track-notes), also after the master
// steps, sets notes on trk_1 and removes them with "", so the track and document
// hashes return to their values before. An eighth part (m5b-engine-markers, format v4), after the bus
// steps, adds a marker, moves, renames and removes it, and syncs a document
// holding markers (a table after the sends, only in a chunk that holds rows).
// A ninth part (m6a-engine-clip-mute), also after the master steps, mutes clp_1
// and unmutes it (clip.set_mute; `muted` is written only as true), so the clip
// and document hashes return to their values before.
// A tenth part (m6b-clip-lane), also after the master steps, moves clp_1 to take
// lane 2 and back to 0 (clip.set_lane; `lane` is written only while it is not 0),
// so the clip and document hashes return to their values before.
// An eleventh part (m6b-midi-model), after the marker steps and in format v6: an
// instrument track is added, gets a MIDI input, two MIDI clips are placed on it and
// one gets other events; then one clip is removed, and track.remove takes the track
// and the other clip with it, so the document hash returns to its value before.
// A twelfth part (m6c-groups-vca), after the MIDI steps and in format v7: a VCA is
// added, a group of trk_1 and trk_2 with that VCA, vca.set_gain changes the VCA
// alone (its changedIds hold only vca:<id>), group.set_mute changes both members
// (and not the group), and track.remove of trk_1 takes its clip and edits the
// group it leaves; a sync lists the vcas and groups tables after the MIDI clips.
// Hashes come from the bridge's fixture-verified src/hash (RFC 8785 and RFC 6962), independent
// of the renderer code the fixture tests.
const fs = require('node:fs');
const path = require('node:path');

const { sha256Jcs } = require('../src/hash/jcs');
const { documentHash } = require('../src/hash/merkle');

const SESSION_ID = 'ses_00c0ffee00c0ffee';
const CHUNK_ENTITIES = 2;
const TABLES = [
  ['media', 'media'],
  ['tracks', 'track'],
  ['clips', 'clip'],
  ['pluginSlots', 'plugin_slot'],
];

const hashOf = (text) => sha256Jcs({ text });

function track(id, name, overrides = {}) {
  return {
    schema: 'siann.entity.track.v1',
    id,
    name,
    kind: 'audio',
    channels: 2,
    gainMilliDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    ...overrides,
  };
}

function clip(id, trackId, mediaId, overrides = {}) {
  return {
    schema: 'siann.entity.clip.v1',
    id,
    trackId,
    mediaId,
    position: { domain: 'audio', value: '0' },
    sourceStart: '0',
    length: '48000',
    gainMilliDb: 0,
    ...overrides,
  };
}

function root(trackOrder) {
  return {
    schema: 'siann.entity.root.v1',
    id: 'root',
    name: 'Read Model Song',
    sampleRate: 48000,
    tempo: [{ ticks: '0', milliBpm: 120000 }],
    trackOrder,
  };
}

const BASE = {
  schemaVersion: 'siann.session_document.v1',
  root: root(['trk_2', 'trk_1']),
  media: [
    {
      schema: 'siann.entity.media.v1',
      id: 'med_1',
      contentHash: hashOf('loop.wav'),
      format: 'wav',
      channels: 2,
      sampleRate: 48000,
      frames: '96000',
    },
  ],
  tracks: [track('trk_1', 'Drums'), track('trk_2', 'Bass', { gainMilliDb: -3000, inserts: ['slt_1'] })],
  clips: [
    clip('clp_1', 'trk_1', 'med_1'),
    clip('clp_2', 'trk_2', 'med_1', { position: { domain: 'music', value: '3840' }, sourceStart: '24000', length: '24000' }),
  ],
  pluginSlots: [
    {
      schema: 'siann.entity.plugin_slot.v1',
      id: 'slt_1',
      trackId: 'trk_2',
      format: 'clap',
      uid: 'com.siann.test-plugin',
      name: 'SIANN Test Plugin',
      path: '/plugins/siann_test_plugin.clap',
      bypass: false,
    },
  ],
};

// Every entity of a document in sync order: root, each table in id order, then
// the locators when the document has them.
function entitiesOf(document) {
  const out = [{ type: 'root', entity: document.root }];
  for (const [table, type] of TABLES) {
    const rows = [...(document[table] || [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const entity of rows) out.push({ type, entity });
  }
  if (document.locators) out.push({ type: 'locators', entity: document.locators });
  if (document.master) out.push({ type: 'master', entity: document.master });
  // Buses and sends after the master, each in id order (m5b-engine-buses-sends).
  // Markers after the sends, in id order (m5b-engine-markers); MIDI clips last
  // (m6b-midi-model; no document here has automation lanes, which come between).
  // VCAs, then groups, after the MIDI clips (m6c-groups-vca).
  for (const [table, type] of [['buses', 'bus'], ['sends', 'send'], ['markers', 'marker'], ['midiClips', 'midi_clip'], ['vcas', 'vca'], ['groups', 'group']]) {
    const rows = [...(document[table] || [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const entity of rows) out.push({ type, entity });
  }
  return out;
}

function bus(id, overrides = {}) {
  return { schema: 'siann.entity.bus.v1', id, name: `Bus ${id}`, channels: 2, gainMilliDb: 0, pan: 0, mute: false, solo: false, ...overrides };
}

function send(id, trackId, busId) {
  return { schema: 'siann.entity.send.v1', id, trackId, busId, levelMilliDb: 0, pre: false, enabled: true };
}

function marker(id, number, name, position, length) {
  const out = { schema: 'siann.entity.marker.v1', id, number, name, position };
  if (length !== undefined) out.length = length;
  return out;
}

function locators(left, right) {
  return { schema: 'siann.entity.locators.v1', id: 'locators', left, right };
}

function master(gainMilliDb) {
  return { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb };
}

function hashDocument(document) {
  return documentHash(entitiesOf(document).map(({ type, entity }) => ({ type, id: entity.id, entityHash: sha256Jcs(entity) })));
}

function findEntity(document, ref) {
  const [type, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  return entitiesOf(document).find((e) => e.type === type && e.entity.id === id)?.entity;
}

function syncChunks(document, revision, seq) {
  const order = entitiesOf(document);
  const hash = hashDocument(document);
  const chunks = [];
  for (let offset = 0; offset < order.length; offset += CHUNK_ENTITIES) {
    const slice = order.slice(offset, offset + CHUNK_ENTITIES);
    const chunk = {};
    const rootEntry = slice.find((e) => e.type === 'root');
    if (rootEntry) chunk.root = rootEntry.entity;
    for (const [table, type] of TABLES) {
      const rows = slice.filter((e) => e.type === type).map((e) => e.entity);
      // pluginSlots only in a chunk that holds slots, as read_model.cpp emits it.
      if (table !== 'pluginSlots' || rows.length > 0) chunk[table] = rows;
    }
    // The locators as one object, only in the chunk that holds them.
    const locatorsEntry = slice.find((e) => e.type === 'locators');
    if (locatorsEntry) chunk.locators = locatorsEntry.entity;
    // The master likewise (m5b-engine-master), after the locators.
    const masterEntry = slice.find((e) => e.type === 'master');
    if (masterEntry) chunk.master = masterEntry.entity;
    // Buses and sends only in a chunk that holds rows (m5b-engine-buses-sends).
    // Markers likewise (m5b-engine-markers), after the sends, and MIDI clips
    // (m6b-midi-model) last.
    // VCAs and groups (m6c-groups-vca) after them.
    for (const [table, type] of [['buses', 'bus'], ['sends', 'send'], ['markers', 'marker'], ['midiClips', 'midi_clip'], ['vcas', 'vca'], ['groups', 'group']]) {
      const rows = slice.filter((e) => e.type === type).map((e) => e.entity);
      if (rows.length > 0) chunk[table] = rows;
    }
    const end = offset + slice.length;
    chunks.push({
      revision,
      seq,
      meters: null,
      documentHash: hash,
      entities: order.length,
      chunk,
      next: end < order.length ? `sync_1:${end}` : null,
    });
  }
  return chunks;
}

const clone = (value) => JSON.parse(JSON.stringify(value));

// The steps: what each commit does to the document, and its changedIds.
function buildSteps() {
  return recordSteps(clone(BASE), 7, 3, (commit) => {
    commit(
      (d) => {
        d.tracks.push(track('trk_3', 'Vox', { channels: 1 }));
        d.root.trackOrder = [...d.root.trackOrder, 'trk_3'];
      },
      [
        { ref: 'root:root', change: 'modified' },
        { ref: 'track:trk_3', change: 'added' },
      ],
    );
    commit(
      (d) => {
        d.clips.find((c) => c.id === 'clp_1').gainMilliDb = -6000;
      },
      [{ ref: 'clip:clp_1', change: 'modified' }],
    );
    commit(
      (d) => {
        d.tracks = d.tracks.filter((t) => t.id !== 'trk_3');
        d.root.trackOrder = d.root.trackOrder.filter((id) => id !== 'trk_3');
      },
      [
        { ref: 'root:root', change: 'modified' },
        { ref: 'track:trk_3', change: 'removed' },
      ],
    );
  });
}

// After the base steps: session.set_locators twice, then an undo to none.
function buildLocatorSteps(after) {
  const start = clone(after.document);
  start.schemaVersion = 'siann.session_document.v2';
  return recordSteps(start, Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.locators = locators('96000', '480000');
    }, [{ ref: 'locators:locators', change: 'added' }]);
    commit((d) => {
      d.locators = locators('48000', '480000');
    }, [{ ref: 'locators:locators', change: 'modified' }]);
    commit((d) => {
      delete d.locators;
    }, [{ ref: 'locators:locators', change: 'removed' }]);
  });
}

// After the locators steps: master.set_gain -6000, then -3000, then 0, which
// removes the entity (m5b-engine-master).
function buildMasterSteps(after) {
  return recordSteps(clone(after.document), Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.master = master(-6000);
    }, [{ ref: 'master:master', change: 'added' }]);
    commit((d) => {
      d.master = master(-3000);
    }, [{ ref: 'master:master', change: 'modified' }]);
    commit((d) => {
      delete d.master;
    }, [{ ref: 'master:master', change: 'removed' }]);
  });
}

// After the master steps, in format v3: bus.add b1 with send.add s1 from trk_1,
// bus.set_gain b1 -6000, then bus.remove b1, which removes the send too
// (m5b-engine-buses-sends). changedIds come in the engine's diff order.
function buildBusSteps(after) {
  const start = clone(after.document);
  start.schemaVersion = 'siann.session_document.v3';
  const dropEmpty = (d) => {
    if (d.buses.length === 0) delete d.buses;
    if (d.sends.length === 0) delete d.sends;
    if (d.root.busOrder.length === 0) delete d.root.busOrder;
    const t = d.tracks.find((x) => x.id === 'trk_1');
    if (t.sends.length === 0) delete t.sends;
  };
  return recordSteps(start, Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.buses = [bus('b1')];
      d.sends = [send('s1', 'trk_1', 'b1')];
      d.root.busOrder = ['b1'];
      d.tracks.find((x) => x.id === 'trk_1').sends = ['s1'];
    }, [
      { ref: 'root:root', change: 'modified' },
      { ref: 'track:trk_1', change: 'modified' },
      { ref: 'bus:b1', change: 'added' },
      { ref: 'send:s1', change: 'added' },
    ]);
    commit((d) => {
      d.buses[0].gainMilliDb = -6000;
    }, [{ ref: 'bus:b1', change: 'modified' }]);
    commit((d) => {
      d.buses = [];
      d.sends = [];
      d.root.busOrder = [];
      d.tracks.find((x) => x.id === 'trk_1').sends = [];
      dropEmpty(d);
    }, [
      { ref: 'root:root', change: 'modified' },
      { ref: 'track:trk_1', change: 'modified' },
      { ref: 'bus:b1', change: 'removed' },
      { ref: 'send:s1', change: 'removed' },
    ]);
  });
}

// After the master steps: clip.set_fade on clp_1 (fadeIn linear 480, fadeOut
// equal_power 960), then both sides set to length "0", which removes the fields
// (m5b-engine-clip-fades).
function buildFadeSteps(after) {
  return recordSteps(clone(after.document), Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      const c = d.clips.find((x) => x.id === 'clp_1');
      c.fadeIn = { length: '480', curve: 'linear' };
      c.fadeOut = { length: '960', curve: 'equal_power' };
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
    commit((d) => {
      const c = d.clips.find((x) => x.id === 'clp_1');
      delete c.fadeIn;
      delete c.fadeOut;
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
  });
}

// After the master steps: clip.set_mute on clp_1 (muted true), then muted false,
// which removes the field (m6a-engine-clip-mute).
function buildMuteSteps(after) {
  return recordSteps(clone(after.document), Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.clips.find((x) => x.id === 'clp_1').muted = true;
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
    commit((d) => {
      delete d.clips.find((x) => x.id === 'clp_1').muted;
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
  });
}

// After the master steps: clip.set_lane on clp_1 (lane 2), then lane 0, which
// removes the field (m6b-clip-lane).
function buildClipLaneSteps(after) {
  return recordSteps(clone(after.document), Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.clips.find((x) => x.id === 'clp_1').lane = 2;
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
    commit((d) => {
      delete d.clips.find((x) => x.id === 'clp_1').lane;
    }, [{ ref: 'clip:clp_1', change: 'modified' }]);
  });
}

// After the master steps: track.set_notes on trk_1 (multi-line, non-ASCII), then
// notes "", which removes the field (m5b-engine-track-notes).
const TRACK_NOTES = 'Verse: double it.\n副歌 louder, keep the breaths.';

function buildNotesSteps(after) {
  return recordSteps(clone(after.document), Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.tracks.find((x) => x.id === 'trk_1').notes = TRACK_NOTES;
    }, [{ ref: 'track:trk_1', change: 'modified' }]);
    commit((d) => {
      delete d.tracks.find((x) => x.id === 'trk_1').notes;
    }, [{ ref: 'track:trk_1', change: 'modified' }]);
  });
}

// After the bus steps, in format v4: marker.add m1 (a cycle marker), marker.move
// m1, marker.rename m1, then marker.remove m1 (m5b-engine-markers). A second
// marker, a position marker, is added first and stays, so the last document
// still holds the table.
function buildMarkerSteps(after) {
  const start = clone(after.document);
  start.schemaVersion = 'siann.session_document.v4';
  return recordSteps(start, Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.markers = [marker('mk_pos', 1, 'Intro', '0')];
    }, [{ ref: 'marker:mk_pos', change: 'added' }]);
    commit((d) => {
      d.markers = [marker('mk_cyc', 1, '', '96000', '48000'), ...d.markers];
    }, [{ ref: 'marker:mk_cyc', change: 'added' }]);
    commit((d) => {
      d.markers[0] = marker('mk_cyc', 1, '', '144000', '96000');
    }, [{ ref: 'marker:mk_cyc', change: 'modified' }]);
    commit((d) => {
      d.markers[0] = marker('mk_cyc', 1, 'Chorus 聲', '144000', '96000');
    }, [{ ref: 'marker:mk_cyc', change: 'modified' }]);
    commit((d) => {
      d.markers = d.markers.filter((m) => m.id !== 'mk_cyc');
    }, [{ ref: 'marker:mk_cyc', change: 'removed' }]);
  });
}

function midiClip(id, trackId, events, overrides = {}) {
  return {
    schema: 'siann.entity.midi_clip.v1',
    id,
    trackId,
    position: { domain: 'music', value: '0' },
    length: '3840',
    events,
    ...overrides,
  };
}

// After the marker steps, in format v6 (m6b-midi-model): track.add of an instrument
// track, track.set_midi_input, midi_clip.place twice, midi_clip.set_events,
// midi_clip.remove, then track.remove with its cascade.
function buildMidiSteps(after) {
  const start = clone(after.document);
  start.schemaVersion = 'siann.session_document.v6';
  return recordSteps(start, Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.tracks.push(track('trk_keys', 'Keys', { kind: 'instrument' }));
      d.root.trackOrder.push('trk_keys');
    }, [{ ref: 'root:root', change: 'modified' }, { ref: 'track:trk_keys', change: 'added' }]);
    commit((d) => {
      d.tracks.find((x) => x.id === 'trk_keys').midiInput = { port: 1, channel: 10 };
    }, [{ ref: 'track:trk_keys', change: 'modified' }]);
    commit((d) => {
      d.midiClips = [midiClip('mcl_1', 'trk_keys', [['0', 144, 60, 100], ['3840', 128, 60, 0]])];
    }, [{ ref: 'midi_clip:mcl_1', change: 'added' }]);
    commit((d) => {
      d.midiClips.push(midiClip('mcl_2', 'trk_keys', [], { position: { domain: 'music', value: '3840' }, lane: 1, muted: true }));
    }, [{ ref: 'midi_clip:mcl_2', change: 'added' }]);
    commit((d) => {
      d.midiClips[0].events = [['0', 144, 60, 100], ['0', 144, 64, 100], ['960', 128, 60, 0], ['960', 128, 64, 0]];
    }, [{ ref: 'midi_clip:mcl_1', change: 'modified' }]);
    commit((d) => {
      d.midiClips = d.midiClips.filter((c) => c.id !== 'mcl_2');
    }, [{ ref: 'midi_clip:mcl_2', change: 'removed' }]);
    commit((d) => {
      delete d.midiClips;
      d.tracks = d.tracks.filter((x) => x.id !== 'trk_keys');
      d.root.trackOrder = d.root.trackOrder.filter((id) => id !== 'trk_keys');
    }, [
      { ref: 'root:root', change: 'modified' },
      { ref: 'track:trk_keys', change: 'removed' },
      { ref: 'midi_clip:mcl_1', change: 'removed' },
    ]);
  });
}

// After the MIDI steps, in format v7 (m6c-groups-vca): vca.add, group.add,
// vca.set_gain, group.set_mute, then track.remove of a member.
function buildGroupSteps(after) {
  const start = clone(after.document);
  start.schemaVersion = 'siann.session_document.v7';
  return recordSteps(start, Number(after.event.seq), Number(after.event.revision.slice(1)), (commit) => {
    commit((d) => {
      d.vcas = [{ schema: 'siann.entity.vca.v1', id: 'vca_1', name: 'Drums VCA', gainMilliDb: 0, mute: false }];
    }, [{ ref: 'vca:vca_1', change: 'added' }]);
    commit((d) => {
      d.groups = [{
        schema: 'siann.entity.group.v1', id: 'grp_1', name: 'Drums', members: ['track:trk_1', 'track:trk_2'], vcaId: 'vca_1',
      }];
    }, [{ ref: 'group:grp_1', change: 'added' }]);
    commit((d) => {
      d.vcas[0].gainMilliDb = -6000;
    }, [{ ref: 'vca:vca_1', change: 'modified' }]);
    commit((d) => {
      for (const t of d.tracks) t.mute = true;
    }, [{ ref: 'track:trk_1', change: 'modified' }, { ref: 'track:trk_2', change: 'modified' }]);
    commit((d) => {
      d.tracks = d.tracks.filter((x) => x.id !== 'trk_1');
      d.clips = d.clips.filter((c) => c.trackId !== 'trk_1');
      d.root.trackOrder = d.root.trackOrder.filter((id) => id !== 'trk_1');
      d.groups[0].members = ['track:trk_2'];
    }, [
      { ref: 'root:root', change: 'modified' },
      { ref: 'track:trk_1', change: 'removed' },
      { ref: 'clip:clp_1', change: 'removed' },
      { ref: 'group:grp_1', change: 'modified' },
    ]);
  });
}

function recordSteps(initial, firstSeq, firstRevision, run) {
  const steps = [];
  let document = initial;
  let seq = firstSeq;
  let revision = firstRevision;
  const commit = (mutate, changedIds) => {
    const parent = `r${revision}`;
    revision += 1;
    seq += 1;
    document = clone(document);
    mutate(document);
    const id = `r${revision}`;
    const hash = hashDocument(document);
    const refs = changedIds.filter((c) => c.change !== 'removed').map((c) => c.ref);
    steps.push({
      event: {
        schema: 'siann.event.v1',
        seq: String(seq),
        sessionId: SESSION_ID,
        revision: id,
        type: 'session.changed',
        parents: [parent],
        cause: 'command',
        actor: 'protocol',
        time: `2026-11-09T00:00:0${revision}Z`,
        documentHash: hash,
        changedIds,
      },
      fetch: {
        params: { refs, revision: id },
        result: {
          revision: id,
          documentHash: hash,
          entities: refs.map((ref) => {
            const entity = findEntity(document, ref);
            return entity ? { ref, entity } : { ref, missing: true };
          }),
        },
      },
      document,
      documentHash: hash,
    });
  };

  run(commit);
  return steps;
}

// m5b-engine-plan-metadata (docs/schemas/protocol-events-v1.md, plan.changed and
// agent.changed): the events that follow the base sync, at the base revision.
function buildUnmodelled(base) {
  const envelope = (offset, type) => ({
    schema: 'siann.event.v1',
    seq: String(Number(base.seq) + offset),
    sessionId: SESSION_ID,
    revision: base.revision,
    type,
  });
  return {
    events: [
      {
        ...envelope(1, 'plan.changed'),
        plan: hashOf('a plan with metadata'),
        state: 'rejected',
        title: 'Lower the drums',
        intent: 'The drums mask the vocal.\nLower them by 6 dB.',
        actor: { kind: 'mcp', name: 'mix-assistant' },
        rejectionNote: 'Too much; try -3 dB',
      },
      {
        ...envelope(2, 'agent.changed'),
        agent: {
          id: 'agt_00c0ffee00c0ffee',
          name: 'mix-assistant',
          transport: 'mcp',
          connected: true,
          lastAction: 'submit_plan',
          lastActionAt: '2026-11-15T10:00:05Z',
        },
      },
    ],
  };
}

function buildFixture() {
  const base = { revision: 'r3', seq: '7', document: BASE, documentHash: hashDocument(BASE) };
  const steps = buildSteps();
  const locatorSteps = buildLocatorSteps(steps[steps.length - 1]);
  const withLocators = locatorSteps[0];
  const masterSteps = buildMasterSteps(locatorSteps[locatorSteps.length - 1]);
  const withMaster = masterSteps[0];
  const withBoth = { ...clone(withMaster.document), locators: locators('96000', '480000') };
  const masterEnd = masterSteps[masterSteps.length - 1];
  const busSteps = buildBusSteps(masterEnd);
  const withBus = busSteps[0];
  const fadeSteps = buildFadeSteps(masterEnd);
  const notesSteps = buildNotesSteps(masterEnd);
  const muteSteps = buildMuteSteps(masterEnd);
  const clipLaneSteps = buildClipLaneSteps(masterEnd);
  const markerSteps = buildMarkerSteps(busSteps[busSteps.length - 1]);
  const withMarkers = markerSteps[1];
  const markersEnd = markerSteps[markerSteps.length - 1];
  const midiSteps = buildMidiSteps(markersEnd);
  const withMidi = midiSteps[4];
  const groupSteps = buildGroupSteps(midiSteps[midiSteps.length - 1]);
  const withGroup = groupSteps[3];
  return {
    schemaVersion: 'siann.protocol_fixtures.v1',
    description:
      'A client read model sequence (docs/schemas/protocol-events-v1.md, "Client read model"): session.sync chunks of 2 entities at one pinned revision, then session.changed events with the session.fetch answers at each event revision and the document and documentHash after each step. Generated by scripts/generate-read-model-fixtures.js with the bridge src/hash, independent of the renderer.',
    sessionId: SESSION_ID,
    chunkEntities: CHUNK_ENTITIES,
    base,
    sync: syncChunks(BASE, base.revision, base.seq),
    steps,
    locators: {
      steps: locatorSteps,
      // A sync pinned at the revision that added the locators.
      sync: syncChunks(withLocators.document, withLocators.event.revision, withLocators.event.seq),
    },
    master: {
      steps: masterSteps,
      // A sync pinned at the revision that added the master.
      sync: syncChunks(withMaster.document, withMaster.event.revision, withMaster.event.seq),
      // A document holding the locators and the master: the master is listed
      // after the locators, here across a chunk boundary.
      both: { document: withBoth, documentHash: hashDocument(withBoth), sync: syncChunks(withBoth, 'r20', '30') },
    },
    unmodelled: buildUnmodelled(base),
    buses: {
      steps: busSteps,
      // A sync pinned at the revision that added the bus and the send.
      sync: syncChunks(withBus.document, withBus.event.revision, withBus.event.seq),
    },
    fades: {
      // The document hash before the first fade step; the last step returns to it.
      before: { revision: masterEnd.event.revision, documentHash: masterEnd.documentHash },
      steps: fadeSteps,
    },
    notes: {
      // The document hash before the notes are set; the removal returns to it.
      before: { revision: masterEnd.event.revision, documentHash: masterEnd.documentHash },
      text: TRACK_NOTES,
      steps: notesSteps,
    },
    markers: {
      steps: markerSteps,
      // A sync pinned at the revision that holds both markers.
      sync: syncChunks(withMarkers.document, withMarkers.event.revision, withMarkers.event.seq),
    },
    mute: {
      // The document hash before the mute; the unmute returns to it.
      before: { revision: masterEnd.event.revision, documentHash: masterEnd.documentHash },
      steps: muteSteps,
    },
    clipLane: {
      // The document hash before clip.set_lane; lane 0 returns to it.
      before: { revision: masterEnd.event.revision, documentHash: masterEnd.documentHash },
      steps: clipLaneSteps,
    },
    midi: {
      // The document hash before the instrument track; its removal returns to it.
      before: { revision: markersEnd.event.revision, documentHash: markersEnd.documentHash },
      steps: midiSteps,
      // A sync pinned at the revision that holds the track and both MIDI clips.
      sync: syncChunks(withMidi.document, withMidi.event.revision, withMidi.event.seq),
    },
    groups: {
      steps: groupSteps,
      // A sync pinned at the revision whose group has muted both members.
      sync: syncChunks(withGroup.document, withGroup.event.revision, withGroup.event.seq),
    },
  };
}

const FIXTURE_FILE = path.join(__dirname, '..', 'fixtures', 'protocol', 'read-model-sequence.json');

module.exports = { FIXTURE_FILE, buildFixture, entitiesOf, hashDocument };

if (require.main === module) {
  const out = buildFixture();
  fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true });
  fs.writeFileSync(FIXTURE_FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`wrote ${FIXTURE_FILE}: ${out.sync.length} sync chunks, ${out.steps.length} steps`);
}

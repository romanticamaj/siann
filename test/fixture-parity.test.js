// The shared fixtures must stay in sync with the Node reference code that
// produced them. The native engine is tested against the same files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const { sha256Jcs } = require('../src/hash/jcs');
const { documentHash } = require('../src/hash/merkle');

const generators = {
  time: require('../scripts/generate-time-fixtures'),
  hash: require('../scripts/generate-hash-fixtures'),
  model: require('../scripts/generate-model-fixtures'),
  plan: require('../scripts/generate-plan-fixtures'),
};

for (const [name, generator] of Object.entries(generators)) {
  test(`fixtures for ${name} match their Node generator`, () => {
    const committed = JSON.parse(fs.readFileSync(generator.FIXTURE_FILE, 'utf8'));
    assert.deepEqual(committed, generator.buildFixture());
  });
}

test('the click beat fixture matches its Node generator', () => {
  const { CLICK_FIXTURE_FILE, buildClickFixture } = generators.time;
  const committed = JSON.parse(fs.readFileSync(CLICK_FIXTURE_FILE, 'utf8'));
  assert.deepEqual(committed, buildClickFixture());
  // Spot checks by hand: beat 1 at 120 BPM is half a second; beat 3 starts the 97.531 BPM step.
  assert.equal(committed.beats[1].frame, '24000');
  assert.equal(committed.beats[3].frame, '72000');
  assert.deepEqual(committed.beats.filter((b) => b.accent).map((b) => b.beat), [0, 4, 8, 12, 16, 20]);
});

test('the v2 model fixture matches its Node generator', () => {
  const { FIXTURE_FILE_V2, buildFixtureV2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  assert.deepEqual(committed, buildFixtureV2());
});

// m5b-engine-record: a track's input changes that track's hash and nothing else.
test('the input model fixture matches its Node generator and changes one track hash', () => {
  const { FIXTURE_FILE_INPUT, buildFixtureInput, FIXTURE_FILE_V2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_INPUT, 'utf8'));
  assert.deepEqual(committed, buildFixtureInput());
  const v2 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  const vox = committed.document.tracks.find((track) => track.id === 'trk-vox');
  assert.deepEqual(vox.input, { port: 3, channels: 1 });
  const changed = committed.entityHashes.filter((leaf, i) => leaf.entityHash !== v2.entityHashes[i].entityHash);
  assert.deepEqual(changed.map((leaf) => `${leaf.type}:${leaf.id}`), ['track:trk-vox']);
  assert.equal(changed[0].entityHash, sha256Jcs(vox));
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  for (const track of committed.document.tracks.filter((t) => t.id !== 'trk-vox')) assert.equal(track.input, undefined);
});

// m5b-engine-track-notes: a track's notes change that track's hash and nothing else.
test('the notes model fixture matches its Node generator and changes one track hash', () => {
  const { FIXTURE_FILE_NOTES, buildFixtureNotes, TRACK_NOTES, FIXTURE_FILE_V2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_NOTES, 'utf8'));
  assert.deepEqual(committed, buildFixtureNotes());
  const v2 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  const vox = committed.document.tracks.find((track) => track.id === 'trk-vox');
  assert.equal(vox.notes, TRACK_NOTES);
  assert.match(vox.notes, /\n.*\t/);
  assert.ok(Buffer.byteLength(vox.notes, 'utf8') > vox.notes.length, 'the notes carry a multi-byte character');
  const changed = committed.entityHashes.filter((leaf, i) => leaf.entityHash !== v2.entityHashes[i].entityHash);
  assert.deepEqual(changed.map((leaf) => `${leaf.type}:${leaf.id}`), ['track:trk-vox']);
  assert.equal(changed[0].entityHash, sha256Jcs(vox));
  assert.notEqual(committed.documentHash, v2.documentHash);
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  for (const track of committed.document.tracks.filter((t) => t.id !== 'trk-vox')) assert.equal('notes' in track, false);
});

// m5-ui-engine-loop-click: v2 adds the locators entity and nothing else, so every
// v1 entity keeps its hash (the schemaVersion string is not hashed).
test('the v2 model fixture keeps every v1 entity hash and adds locators:locators', () => {
  const v1 = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE, 'utf8'));
  const v2 = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE_V2, 'utf8'));
  assert.equal(v2.document.schemaVersion, 'siann.session_document.v2');
  assert.deepEqual(v2.entityHashes.slice(0, v1.entityHashes.length), v1.entityHashes);
  const extra = v2.entityHashes.slice(v1.entityHashes.length);
  assert.deepEqual(extra.map((leaf) => `${leaf.type}:${leaf.id}`), ['locators:locators']);
  assert.equal(extra[0].entityHash, sha256Jcs(v2.document.locators));
  assert.equal(documentHash(v2.entityHashes), v2.documentHash);
  assert.notEqual(v2.documentHash, v1.documentHash);
});

// m5b-engine-master: the master entity adds the leaf master:master and changes no
// other entity hash, so the v2 document without it keeps its hash.
test('the master model fixture matches its Node generator and adds master:master only', () => {
  const { FIXTURE_FILE_V2_MASTER, buildFixtureV2Master, FIXTURE_FILE_V2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2_MASTER, 'utf8'));
  assert.deepEqual(committed, buildFixtureV2Master());
  const v2 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v2');
  assert.deepEqual(committed.document.master, { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: -6000 });
  assert.deepEqual(committed.entityHashes.slice(0, v2.entityHashes.length), v2.entityHashes);
  const extra = committed.entityHashes.slice(v2.entityHashes.length);
  assert.deepEqual(extra.map((leaf) => `${leaf.type}:${leaf.id}`), ['master:master']);
  assert.equal(extra[0].entityHash, sha256Jcs(committed.document.master));
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  assert.notEqual(committed.documentHash, v2.documentHash);
  assert.equal(v2.document.master, undefined);
});

// m5b-engine-clip-fades: only the faded clips hash differently; a clip without
// fades omits the fields and every other entity keeps its v2 hash.
test('the fades model fixture matches its Node generator and changes the faded clips only', () => {
  const { FIXTURE_FILE_V2_FADES, buildFixtureV2Fades, FIXTURE_FILE_V2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2_FADES, 'utf8'));
  assert.deepEqual(committed, buildFixtureV2Fades());
  const v2 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v2.entityHashes);
  const after = byRef(committed.entityHashes);
  const changed = [...after.keys()].filter((ref) => before.get(ref) !== after.get(ref));
  assert.deepEqual(changed, ['clip:clp_1', 'clip:clp_2', 'clip:clp_3']);
  assert.equal(before.has('clip:clp_3'), false);
  const clp1 = committed.document.clips.find((clip) => clip.id === 'clp_1');
  assert.deepEqual(clp1.fadeIn, { length: '480', curve: 'linear' });
  assert.deepEqual(clp1.fadeOut, { length: '960', curve: 'equal_power' });
  const clp3 = committed.document.clips.find((clip) => clip.id === 'clp_3');
  assert.equal('fadeIn' in clp3 || 'fadeOut' in clp3, false);
  assert.equal(after.get('clip:clp_3'), sha256Jcs(clp3));
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
});

test('the media-name model fixture matches its Node generator', () => {
  const { FIXTURE_FILE_V2_MEDIA_NAME, buildFixtureV2MediaName } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2_MEDIA_NAME, 'utf8'));
  assert.deepEqual(committed, buildFixtureV2MediaName());
});

// m5b-engine-project-media: the optional media name changes the named media's
// hashes and nothing else; without it a media entity is the v2 entity.
test('the media-name fixture changes only the media hashes of the v2 fixture', () => {
  const v2 = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE_V2, 'utf8'));
  const named = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE_V2_MEDIA_NAME, 'utf8'));
  assert.equal(named.document.schemaVersion, 'siann.session_document.v2');
  assert.equal(named.entityHashes.length, v2.entityHashes.length);
  named.entityHashes.forEach((leaf, index) => {
    const before = v2.entityHashes[index];
    assert.equal(`${leaf.type}:${leaf.id}`, `${before.type}:${before.id}`);
    if (leaf.type === 'media') {
      assert.notEqual(leaf.entityHash, before.entityHash, leaf.id);
      const entity = named.document.media.find((media) => media.id === leaf.id);
      assert.equal(entity.schema, 'siann.entity.media.v1');
      assert.equal(typeof entity.name, 'string');
      assert.equal(leaf.entityHash, sha256Jcs(entity));
      const { name, ...without } = entity;
      assert.equal(sha256Jcs(without), before.entityHash, leaf.id);
    } else {
      assert.equal(leaf.entityHash, before.entityHash, leaf.id);
    }
  });
  assert.equal(documentHash(named.entityHashes), named.documentHash);
  assert.notEqual(named.documentHash, v2.documentHash);
});

test('model fixture hashes are reproduced by the Node hash code', () => {
  const fixture = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE, 'utf8'));
  const { document } = fixture;
  const entities = [
    { type: 'root', entity: document.root },
    ...document.media.map((entity) => ({ type: 'media', entity })),
    ...document.tracks.map((entity) => ({ type: 'track', entity })),
    ...document.clips.map((entity) => ({ type: 'clip', entity })),
    ...document.pluginSlots.map((entity) => ({ type: 'plugin_slot', entity })),
  ];
  for (const { type, entity } of entities) {
    const expected = fixture.entityHashes.find((leaf) => leaf.type === type && leaf.id === entity.id);
    assert.ok(expected, `${type}:${entity.id} is listed`);
    assert.equal(sha256Jcs(entity), expected.entityHash, `${type}:${entity.id}`);
  }
  assert.equal(documentHash(fixture.entityHashes), fixture.documentHash);
});

// Hashes from the M1 fixture, before plugin slots: a track without inserts omits
// the field, so every M1 to M3 document keeps its hashes.
test('tracks without inserts keep their M1 entity hashes', () => {
  const fixture = JSON.parse(fs.readFileSync(generators.model.FIXTURE_FILE, 'utf8'));
  const m1 = {
    'trk-vox': 'sha256:9ce55936e8015ecb36ee95f7fd2ac4e615e609185b4f085ff279c227b14dbec1',
    trk_drums: 'sha256:6dd8852b81ea711a6e90c8ab1528024d52c6543eef3357e4bc36947b758ef426',
  };
  for (const [id, hash] of Object.entries(m1)) {
    const track = fixture.document.tracks.find((entity) => entity.id === id);
    assert.equal(track.inserts, undefined, id);
    assert.equal(fixture.entityHashes.find((leaf) => leaf.type === 'track' && leaf.id === id).entityHash, hash, id);
  }
  const bass = fixture.document.tracks.find((entity) => entity.id === 'trk_bass');
  assert.deepEqual(bass.inserts, ['slt_eq']);
  assert.equal(fixture.document.pluginSlots[0].schema, 'siann.entity.plugin_slot.v1');
});

test('time conversions agree with hand-checked values', () => {
  const { segmentsOf, toAudio, toMusic, superclocksPerQuarter } = generators.time;
  assert.equal(superclocksPerQuarter(120000), 141120000n);
  assert.equal(superclocksPerQuarter(65536), 258398438n);  // .5 rounds to even
  const constant = segmentsOf([[0, 120000]]);
  assert.equal(toAudio(constant, 1, 48000), 12n);   // 12.5 -> 12
  assert.equal(toAudio(constant, 3, 48000), 38n);   // 37.5 -> 38
  assert.equal(toAudio(constant, -1, 48000), -12n);
  assert.equal(toMusic(constant, 24000, 48000), 1920n);
  const steps = segmentsOf([[0, 120000], [3840, 60000]]);
  assert.equal(toAudio(steps, 5760, 48000), 96000n);
  assert.equal(toMusic(steps, 72000, 48000), 4800n);
});

// m5b-engine-buses-sends: format v3 with buses and sends; the entities without a
// new field keep their v2 hashes.
test('the buses model fixture matches its Node generator and keeps the untouched v2 hashes', () => {
  const { FIXTURE_FILE_V3_BUSES, buildFixtureV3Buses, FIXTURE_FILE_V2 } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V3_BUSES, 'utf8'));
  assert.deepEqual(committed, buildFixtureV3Buses());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v3');
  const v2 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V2, 'utf8'));
  const v2Hashes = new Map(v2.entityHashes.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const changed = committed.entityHashes
    .filter((leaf) => v2Hashes.get(`${leaf.type}:${leaf.id}`) !== leaf.entityHash)
    .map((leaf) => `${leaf.type}:${leaf.id}`);
  assert.deepEqual(changed.sort(), [
    'bus:bus-drums', 'bus:bus_fx', 'plugin_slot:slt_comp', 'root:root', 'send:snd_drums', 'send:snd_vox',
    'track:trk-vox', 'track:trk_drums',
  ]);
  for (const leaf of committed.entityHashes.filter((l) => l.type === 'bus' || l.type === 'send')) {
    const table = leaf.type === 'bus' ? committed.document.buses : committed.document.sends;
    assert.equal(leaf.entityHash, sha256Jcs(table.find((e) => e.id === leaf.id)));
  }
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  const slot = committed.document.pluginSlots.find((s) => s.id === 'slt_comp');
  assert.equal(slot.busId, 'bus-drums');
  assert.equal(slot.trackId, undefined);
});

// m5b-engine-markers: format v4 adds the markers table and nothing else, so every
// v3 entity keeps its hash; the earlier fixtures stay as they were.
test('the markers model fixture matches its Node generator and keeps every v3 hash', () => {
  const { FIXTURE_FILE_V4_MARKERS, buildFixtureV4Markers, FIXTURE_FILE_V3_BUSES } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V4_MARKERS, 'utf8'));
  assert.deepEqual(committed, buildFixtureV4Markers());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v4');
  const v3 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V3_BUSES, 'utf8'));
  assert.equal(v3.document.schemaVersion, 'siann.session_document.v3');
  assert.equal(v3.document.markers, undefined);
  const v3Hashes = new Map(v3.entityHashes.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  for (const [key, hash] of v3Hashes) {
    assert.equal(committed.entityHashes.find((l) => `${l.type}:${l.id}` === key)?.entityHash, hash, key);
  }
  const added = committed.entityHashes.filter((leaf) => !v3Hashes.has(`${leaf.type}:${leaf.id}`));
  assert.deepEqual(added.map((l) => `${l.type}:${l.id}`).sort(), ['marker:mrk-blank', 'marker:mrk_loop', 'marker:mrk_verse']);
  for (const leaf of added) {
    assert.equal(leaf.entityHash, sha256Jcs(committed.document.markers.find((m) => m.id === leaf.id)));
  }
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  // Sorted by id; a position marker 1 and a cycle marker 1 coexist; an empty name is kept.
  assert.deepEqual(committed.document.markers.map((m) => m.id), ['mrk-blank', 'mrk_loop', 'mrk_verse']);
  const ones = committed.document.markers.filter((m) => m.number === 1);
  assert.deepEqual(ones.map((m) => m.length !== undefined).sort(), [false, true]);
  assert.equal(committed.document.markers.find((m) => m.id === 'mrk-blank').name, '');
  // The earlier fixtures are untouched by the v4 generator.
  for (const [file, build] of [
    [generators.model.FIXTURE_FILE, generators.model.buildFixture],
    [generators.model.FIXTURE_FILE_V2, generators.model.buildFixtureV2],
    [generators.model.FIXTURE_FILE_V2_MASTER, generators.model.buildFixtureV2Master],
    [FIXTURE_FILE_V3_BUSES, generators.model.buildFixtureV3Buses],
  ]) {
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), build(), file);
  }
});

// m6a-lanes: format v5 adds the automationLanes table and nothing else, so every
// v4 entity keeps its hash.
test('the automation lanes model fixture matches its Node generator and keeps every v4 hash', () => {
  const { FIXTURE_FILE_V5_LANES, buildFixtureV5Lanes, FIXTURE_FILE_V4_MARKERS } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V5_LANES, 'utf8'));
  assert.deepEqual(committed, buildFixtureV5Lanes());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v5');
  const v4 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V4_MARKERS, 'utf8'));
  assert.equal(v4.document.automationLanes, undefined);
  const v4Hashes = new Map(v4.entityHashes.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  for (const [key, hash] of v4Hashes) {
    assert.equal(committed.entityHashes.find((l) => `${l.type}:${l.id}` === key)?.entityHash, hash, key);
  }
  const added = committed.entityHashes.filter((leaf) => !v4Hashes.has(`${leaf.type}:${leaf.id}`));
  assert.equal(added.length, 6);
  for (const leaf of added) {
    assert.equal(leaf.type, 'automation_lane');
    assert.equal(leaf.entityHash, sha256Jcs(committed.document.automationLanes.find((l) => l.id === leaf.id)));
  }
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  // read is written only while false; every value is an integer.
  const lanes = committed.document.automationLanes;
  assert.deepEqual(lanes.filter((l) => 'read' in l).map((l) => l.read), [false]);
  for (const lane of lanes) {
    for (const point of lane.points) {
      assert.ok(Number.isInteger(point.value));
      assert.equal(typeof point.position, 'string');
    }
  }
});

// m6a-engine-clip-mute: only the muted clip hashes differently; the format stays
// v4 and a clip that is not muted omits the field.
test('the mute model fixture matches its Node generator and changes the muted clip only', () => {
  const { FIXTURE_FILE_V4_MUTE, buildFixtureV4Mute, FIXTURE_FILE_V4_MARKERS } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V4_MUTE, 'utf8'));
  assert.deepEqual(committed, buildFixtureV4Mute());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v4');
  const v4 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V4_MARKERS, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v4.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  const changed = [...after.keys()].filter((ref) => before.get(ref) !== after.get(ref));
  assert.deepEqual(changed, ['clip:clp_1']);
  const clp1 = committed.document.clips.find((clip) => clip.id === 'clp_1');
  assert.equal(clp1.muted, true);
  assert.equal(after.get('clip:clp_1'), sha256Jcs(clp1));
  const { muted, ...unmuted } = clp1;
  assert.equal(sha256Jcs(unmuted), before.get('clip:clp_1'));
  const clp2 = committed.document.clips.find((clip) => clip.id === 'clp_2');
  assert.equal('muted' in clp2, false);
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  assert.notEqual(committed.documentHash, v4.documentHash);
});

// m6b-clip-lane: only the clip on a lane hashes differently; the format stays v5
// and a clip on lane 0 omits the field.
test('the clip lane model fixture matches its Node generator and changes the clip on a lane only', () => {
  const { FIXTURE_FILE_V5_CLIP_LANE, buildFixtureV5ClipLane, FIXTURE_FILE_V5_LANES } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V5_CLIP_LANE, 'utf8'));
  assert.deepEqual(committed, buildFixtureV5ClipLane());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v5');
  const v5 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V5_LANES, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v5.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  const changed = [...after.keys()].filter((ref) => before.get(ref) !== after.get(ref));
  assert.deepEqual(changed, ['clip:clp_1']);
  const clp1 = committed.document.clips.find((clip) => clip.id === 'clp_1');
  assert.equal(clp1.lane, 2);
  assert.equal(after.get('clip:clp_1'), sha256Jcs(clp1));
  const { lane, ...onLane0 } = clp1;
  assert.equal(sha256Jcs(onLane0), before.get('clip:clp_1'));
  const clp2 = committed.document.clips.find((clip) => clip.id === 'clp_2');
  assert.equal('lane' in clp2, false);
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  assert.notEqual(committed.documentHash, v5.documentHash);
});

// m6b-midi-model: format v6 adds an instrument track (with its trackOrder entry)
// and the midiClips table, so every v5 entity but the root keeps its hash.
test('the MIDI model fixture matches its Node generator and keeps every earlier entity hash', () => {
  const { FIXTURE_FILE_V6_MIDI, buildFixtureV6Midi, FIXTURE_FILE_V5_LANES } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V6_MIDI, 'utf8'));
  assert.deepEqual(committed, buildFixtureV6Midi());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v6');
  const v5 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V5_LANES, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v5.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...before.keys()].filter((ref) => before.get(ref) !== after.get(ref)), ['root:root']);
  assert.deepEqual([...after.keys()].filter((ref) => !before.has(ref)), ['track:trk_keys', 'midi_clip:mcl-take', 'midi_clip:mcl_chords']);
  const { document } = committed;
  assert.equal(after.get('root:root'), sha256Jcs(document.root));
  for (const clip of document.midiClips) assert.equal(after.get(`midi_clip:${clip.id}`), sha256Jcs(clip));
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  // kind is written on every track: "audio" as always, "instrument" on the new one.
  assert.deepEqual(document.tracks.map((t) => [t.id, t.kind, 'midiInput' in t]), [
    ['trk-vox', 'audio', false], ['trk_bass', 'audio', false], ['trk_drums', 'audio', false], ['trk_keys', 'instrument', true],
  ]);
  // An event is ["<tick>", status, data1, data2], non-decreasing, the end included.
  const chords = document.midiClips.find((c) => c.id === 'mcl_chords');
  const ticks = chords.events.map((event) => {
    assert.equal(event.length, 4);
    assert.match(event[0], /^(0|[1-9][0-9]*)$/);
    assert.ok(event.slice(1).every(Number.isInteger));
    return BigInt(event[0]);
  });
  assert.ok(ticks.every((tick, i) => i === 0 || tick >= ticks[i - 1]));
  assert.ok(new Set(ticks).size < ticks.length, 'a chord shares a tick');
  assert.equal(String(ticks[ticks.length - 1]), chords.length);
  assert.equal('lane' in chords || 'muted' in chords, false);
});

// m6c-engine-master-channel: the master's mute and inserts and a slot owned by the
// master are optional fields omitted at their defaults, so the document stays v6
// and every v6 entity keeps its hash; only the master and the new slot are added.
test('the master channel fixture matches its Node generator and keeps every v6 entity hash', () => {
  const { FIXTURE_FILE_V6_MASTER_CHANNEL, buildFixtureV6MasterChannel, FIXTURE_FILE_V6_MIDI } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V6_MASTER_CHANNEL, 'utf8'));
  assert.deepEqual(committed, buildFixtureV6MasterChannel());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v6');
  const v6 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V6_MIDI, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v6.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...before.keys()].filter((ref) => before.get(ref) !== after.get(ref)), []);
  assert.deepEqual([...after.keys()].filter((ref) => !before.has(ref)), ['plugin_slot:slt_master', 'master:master']);
  const { master, pluginSlots } = committed.document;
  assert.equal(master.schema, 'siann.entity.master.v1');
  assert.deepEqual(master, { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: 0, mute: true, inserts: ['slt_master'] });
  const slot = pluginSlots.find((s) => s.id === 'slt_master');
  assert.equal(slot.master, true);
  assert.equal('trackId' in slot || 'busId' in slot, false);
  for (const other of pluginSlots.filter((s) => s.id !== 'slt_master')) assert.equal('master' in other, false);
  assert.equal(after.get('master:master'), sha256Jcs(master));
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
});

// m6c-groups-vca: format v7 adds the vcas and groups tables, which nothing else
// names, so every v6 entity keeps its hash and only the new leaves are added.
test('the groups and VCAs model fixture matches its Node generator and keeps every v6 entity hash', () => {
  const { FIXTURE_FILE_V7_GROUPS, buildFixtureV7Groups, FIXTURE_FILE_V6_MIDI } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V7_GROUPS, 'utf8'));
  assert.deepEqual(committed, buildFixtureV7Groups());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v7');
  const v6 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V6_MIDI, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v6.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...before.keys()].filter((ref) => before.get(ref) !== after.get(ref)), []);
  assert.deepEqual([...after.keys()].filter((ref) => !before.has(ref)), [
    'vca:vca-1', 'vca:vca_spare', 'group:grp-keys', 'group:grp_drums',
  ]);
  const { document } = committed;
  for (const vca of document.vcas) {
    assert.deepEqual(Object.keys(vca).sort(), ['gainMilliDb', 'id', 'mute', 'name', 'schema']);
    assert.equal(after.get(`vca:${vca.id}`), sha256Jcs(vca));
  }
  for (const group of document.groups) {
    assert.equal(after.get(`group:${group.id}`), sha256Jcs(group));
    assert.deepEqual([...group.members].sort(), group.members, 'members are sorted');
    assert.equal(new Set(group.members).size, group.members.length, 'members are unique');
    for (const member of group.members) {
      const [type, id] = member.split(':');
      const table = type === 'track' ? document.tracks : document.buses;
      assert.ok(['track', 'bus'].includes(type) && table.some((entity) => entity.id === id), member);
    }
  }
  // vcaId is written only while the group has a VCA.
  assert.deepEqual(document.groups.map((g) => [g.id, g.vcaId]), [['grp-keys', undefined], ['grp_drums', 'vca-1']]);
  assert.equal('vcaId' in document.groups[0], false);
  assert.deepEqual(document.vcas.map((v) => v.id), ['vca-1', 'vca_spare']);
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
  // A channel is in at most one group.
  const members = document.groups.flatMap((g) => g.members);
  assert.equal(new Set(members).size, members.length);
});

// m6c-sidechain: plugin_slot.sidechain is optional and omitted when none, so the
// format stays v7 and only the two keyed slots change their hashes.
test('the sidechain model fixture matches its Node generator and keeps every other v7 entity hash', () => {
  const { FIXTURE_FILE_V7_SIDECHAIN, buildFixtureV7Sidechain, FIXTURE_FILE_V7_GROUPS } = generators.model;
  const committed = JSON.parse(fs.readFileSync(FIXTURE_FILE_V7_SIDECHAIN, 'utf8'));
  assert.deepEqual(committed, buildFixtureV7Sidechain());
  assert.equal(committed.document.schemaVersion, 'siann.session_document.v7');
  const v7 = JSON.parse(fs.readFileSync(FIXTURE_FILE_V7_GROUPS, 'utf8'));
  const byRef = (leaves) => new Map(leaves.map((leaf) => [`${leaf.type}:${leaf.id}`, leaf.entityHash]));
  const before = byRef(v7.entityHashes);
  const after = byRef(committed.entityHashes);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  assert.deepEqual([...before.keys()].filter((ref) => before.get(ref) !== after.get(ref)).sort(),
    ['plugin_slot:slt_comp', 'plugin_slot:slt_eq']);
  const slots = new Map(committed.document.pluginSlots.map((slot) => [slot.id, slot]));
  assert.deepEqual(slots.get('slt_eq').sidechain, { busId: 'bus_fx' });
  assert.deepEqual(slots.get('slt_comp').sidechain, { trackId: 'trk-vox' });
  for (const [id, slot] of slots) {
    if (slot.sidechain) assert.equal(after.get(`plugin_slot:${id}`), sha256Jcs(slot));
    else assert.equal('sidechain' in slot, false);
  }
  assert.equal(documentHash(committed.entityHashes), committed.documentHash);
});

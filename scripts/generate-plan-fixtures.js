#!/usr/bin/env node
// Regenerates fixtures/plan/plan-hash.json.
//
// The expected plan hashes are computed here with a deliberately separate,
// minimal strip-then-hash function. It does not import src/hash/plan-hash.js,
// only the JCS serializer, which is itself anchored by fixtures/jcs/. Node
// (test/plan-hash.test.js) and the C++ engine (native/libs/command/tests/
// plan_hash_test.cpp) must both reproduce every valid case and reject every
// invalid one with the listed code.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { sha256Jcs } = require('../src/hash/jcs');

// The architecture spec, "Canonical JSON and hashes": planHash excludes exactly these
// (the lifecycle fields, and the metadata of m5b-engine-plan-metadata).
const EXCLUDED = ['hash', 'state', 'approvedBy', 'approvedAt', 'rejectedBy', 'rejectedAt', 'rejectionNote',
  'appliedRevision', 'title', 'intent', 'actor'];

function expectedPlanHash(plan) {
  const hashed = {};
  for (const [key, value] of Object.entries(plan)) {
    if (!EXCLUDED.includes(key)) hashed[key] = value;
  }
  return sha256Jcs(hashed);
}

const h = (text) => `sha256:${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;
const entry = (type, id, hash = h(`${type}/${id}`)) => ({ type, id, hash });

const setGain = { op: 'track.set_gain', trackId: 'trk_1', gainMilliDb: -600 };
const setPan = { op: 'track.set_pan', trackId: 'trk_1', pan: -2500 };

const minimal = {
  schema: 'siann.plan.v1',
  baseRevision: 'r4',
  steps: [setGain],
  readSet: [],
  writeSet: [entry('track', 'trk_1')],
};

function buildFixture() {
  const valid = [
    ['minimal_plan', minimal],
    ['lifecycle_fields_ignored', {
      ...minimal,
      hash: `sha256:${'0'.repeat(64)}`,
      state: 'applied',
      approvedBy: 'user',
      approvedAt: '2026-11-04T10:00:00Z',
      rejectedBy: 'someone',
      rejectedAt: '2026-11-04T09:00:00Z',
      rejectionNote: 'not this one',
      appliedRevision: 'r9',
    }],
    ['absent_entity_null_hash', {
      schema: 'siann.plan.v1',
      baseRevision: 'r4',
      steps: [{ op: 'track.add', trackId: 'trk_4', name: 'Bass', channels: 2 }],
      readSet: [entry('track', 'trk_2')],
      writeSet: [entry('root', 'root'), entry('track', 'trk_4', null)],
    }],
    ['parent_plan_changes_hash', { ...minimal, parentPlan: h('parent plan') }],
    ['two_steps', { ...minimal, steps: [setGain, setPan] }],
    ['step_order_matters', { ...minimal, steps: [setPan, setGain] }],
    ['sixty_four_bit_strings_in_steps', {
      schema: 'siann.plan.v1',
      baseRevision: 'r12',
      steps: [{
        op: 'clip.place',
        clipId: 'clp_1',
        trackId: 'trk_1',
        mediaId: 'med_1',
        position: { domain: 'audio', value: '96000' },
        sourceStart: '0',
        length: '9007199254740993',
      }],
      readSet: [entry('media', 'med_1'), entry('track', 'trk_1')],
      writeSet: [entry('clip', 'clp_1', null)],
    }],
    // m5-ui-engine-loop-click: the singleton locators entity, absent at the base.
    ['locators_write_set', {
      schema: 'siann.plan.v1',
      baseRevision: 'r7',
      steps: [{ op: 'session.set_locators', left: '96000', right: '480000' }],
      readSet: [],
      writeSet: [entry('locators', 'locators', null)],
    }],
    // m5b-engine-master: the singleton master entity, absent at the base.
    ['master_write_set', {
      schema: 'siann.plan.v1',
      baseRevision: 'r7',
      steps: [{ op: 'master.set_gain', gainMilliDb: -6000 }],
      readSet: [],
      writeSet: [entry('master', 'master', null)],
    }],
    // m5b-engine-buses-sends: bus and send refs in the read and write sets.
    ['bus_and_send_sets', {
      schema: 'siann.plan.v1',
      baseRevision: 'r9',
      steps: [
        { op: 'bus.set_gain', busId: 'bus_1', gainMilliDb: -6000 },
        { op: 'send.add', sendId: 'snd_1', trackId: 'trk_1', busId: 'bus_1' },
      ],
      readSet: [],
      writeSet: [entry('bus', 'bus_1'), entry('send', 'snd_1', null), entry('track', 'trk_1')],
    }],
    // m5b-engine-markers: a marker ref (not a singleton) in the write set, which
    // sorts clip < locators < marker < master by type name.
    ['marker_write_set', {
      schema: 'siann.plan.v1',
      baseRevision: 'r11',
      steps: [
        { op: 'marker.add', markerId: 'mrk_1', position: '96000', name: 'Verse' },
        { op: 'marker.move', markerId: 'mrk_1', position: '192000' },
        { op: 'clip.move', clipId: 'clp_1', position: { domain: 'audio', value: '0' } },
        { op: 'session.set_locators', left: '0', right: '96000' },
        { op: 'master.set_gain', gainMilliDb: -3000 },
      ],
      readSet: [],
      writeSet: [
        entry('clip', 'clp_1'),
        entry('locators', 'locators'),
        entry('marker', 'mrk_1', null),
        entry('master', 'master'),
      ],
    }],
    // m6a-lanes: automation_lane is an entity type (any entity id) that sorts
    // first by type name; lane points carry the minus-infinity integer.
    ['automation_lane_write_set', {
      schema: 'siann.plan.v1',
      baseRevision: 'r12',
      steps: [
        { op: 'automation.add_lane', laneId: 'aut_1', target: { ref: 'track:trk_1', param: 'gain' },
          points: [{ position: '0', value: 0 }, { position: '48000', value: -2147483648 }] },
        { op: 'automation.set_points', laneId: 'aut-2', points: [{ position: '96000', value: 10000 }] },
        { op: 'automation.set_read', laneId: 'aut-2', read: false },
      ],
      readSet: [entry('track', 'trk_1')],
      writeSet: [
        entry('automation_lane', 'aut-2'),
        entry('automation_lane', 'aut_1', null),
      ],
    }],
    // m5b-engine-record: a track's input set and cleared (null is hashed as null).
    ['track_input_steps', {
      ...minimal,
      steps: [
        { op: 'track.set_input', trackId: 'trk_1', input: { port: 2, channels: 2 } },
        { op: 'track.set_input', trackId: 'trk_1', input: null },
      ],
      writeSet: [entry('track', 'trk_1')],
    }],
    // m5b-engine-monitoring: a track's monitoring mode set to each value.
    ['track_monitor_steps', {
      ...minimal,
      steps: [
        { op: 'track.set_monitor', trackId: 'trk_1', monitor: 'auto' },
        { op: 'track.set_monitor', trackId: 'trk_1', monitor: 'input' },
        { op: 'track.set_monitor', trackId: 'trk_1', monitor: 'off' },
      ],
      writeSet: [entry('track', 'trk_1')],
    }],
    // m5b-engine-track-notes: a track's notes set (multi-line, non-ASCII) and
    // removed with "".
    ['track_notes_steps', {
      ...minimal,
      steps: [
        { op: 'track.set_notes', trackId: 'trk_1', notes: 'Verse: double it.\n副歌 louder' },
        { op: 'track.set_notes', trackId: 'trk_1', notes: '' },
      ],
      writeSet: [entry('track', 'trk_1')],
    }],
    // m5b-engine-clip-fades: a step that sets both fades of a clip.
    ['clip_set_fade_step', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [{
        op: 'clip.set_fade',
        clipId: 'clp_1',
        fadeIn: { length: '480', curve: 'linear' },
        fadeOut: { length: '960', curve: 'equal_power' },
      }],
      readSet: [],
      writeSet: [entry('clip', 'clp_1')],
    }],
    // m6a-engine-clip-mute: a step that mutes a clip.
    ['clip_set_mute_step', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [{ op: 'clip.set_mute', clipId: 'clp_1', muted: true }],
      readSet: [],
      writeSet: [entry('clip', 'clp_1')],
    }],
    // m6b-clip-lane: a step that moves a clip to a take lane.
    ['clip_set_lane_step', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [{ op: 'clip.set_lane', clipId: 'clp_1', lane: 2 }],
      readSet: [],
      writeSet: [entry('clip', 'clp_1')],
    }],
    // m6b-midi-model: an instrument track, a MIDI clip placed on it and its events
    // replaced; midi_clip sorts between media and plugin_slot in an entity set.
    ['midi_clip_steps', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [
        { op: 'track.add', trackId: 'trk_4', name: 'Keys', channels: 2, kind: 'instrument' },
        { op: 'track.set_midi_input', trackId: 'trk_4', input: { port: 0, channel: 10 } },
        {
          op: 'midi_clip.place',
          clipId: 'mcl_1',
          trackId: 'trk_4',
          position: { domain: 'music', value: '0' },
          length: '3840',
          events: [['0', 144, 60, 100], ['3840', 128, 60, 0]],
        },
        { op: 'midi_clip.set_events', clipId: 'mcl_1', events: [['0', 192, 5, 0], ['0', 144, 62, 1]] },
      ],
      readSet: [entry('media', 'med_1'), entry('midi_clip', 'mcl_0'), entry('plugin_slot', 'slt_1')],
      writeSet: [entry('midi_clip', 'mcl_1', null), entry('root', 'root'), entry('track', 'trk_4', null)],
    }],
    // m6c-groups-vca: vca and group are entity types of the read and write sets, and
    // the vca.* and group.* commands are ordinary steps. group.set_mute writes its
    // members (the tracks), not the group.
    ['group_vca_steps', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [
        { op: 'vca.add', vcaId: 'vca_1', name: 'Drums VCA' },
        { op: 'group.add', groupId: 'grp_1', name: 'Drums', members: ['track:trk_2', 'track:trk_1'], vcaId: 'vca_1' },
        { op: 'vca.set_gain', vcaId: 'vca_1', gainMilliDb: -6000 },
        { op: 'group.set_mute', groupId: 'grp_1', mute: true },
      ],
      readSet: [entry('group', 'grp_0'), entry('media', 'med_1'), entry('vca', 'vca_0')],
      writeSet: [
        entry('group', 'grp_1', null), entry('track', 'trk_1'), entry('track', 'trk_2'), entry('vca', 'vca_1', null),
      ],
    }],
    // m5b-engine-project-media: the media entity's optional name, set by media.add
    // and by media.rename (null removes it).
    ['media_add_with_name', {
      schema: 'siann.plan.v1',
      baseRevision: 'r3',
      steps: [{
        op: 'media.add',
        mediaId: 'med_2',
        contentHash: h('kick.wav'),
        format: 'wav',
        channels: 2,
        sampleRate: 48000,
        frames: '96000',
        name: 'Kick 聲.wav',
      }],
      readSet: [],
      writeSet: [entry('media', 'med_2', null)],
    }],
    ['media_rename', {
      schema: 'siann.plan.v1',
      baseRevision: 'r5',
      steps: [
        { op: 'media.rename', mediaId: 'med_1', name: 'Loop A.flac' },
        { op: 'media.rename', mediaId: 'med_1', name: null },
      ],
      readSet: [],
      writeSet: [entry('media', 'med_1')],
    }],
    // m5b-engine-plan-metadata: a title, an intent and an actor are metadata beside
    // the plan; each case hashes as its untitled twin (minimal_plan, or two_steps).
    ['titled_plan', { ...minimal, title: 'Lower the drums' }],
    ['plan_with_intent', { ...minimal, intent: 'The drums mask the vocal.\nLower them by 6 dB.' }],
    ['plan_with_actor', { ...minimal, actor: { kind: 'mcp', name: 'mix-assistant' } }],
    ['non_ascii_title', {
      ...minimal,
      steps: [setGain, setPan],
      title: '鼓聲降低 \u{1F941}',
      intent: '讓人聲更清楚',
      actor: { kind: 'ui', name: 'SIANN' },
    }],
    ['non_bmp_key_in_step', {
      ...minimal,
      steps: [{ op: 'session.rename', name: 'Song \u{1F3B5}', '': 'private use', '\u{1F3B5}': 'note' }],
      writeSet: [entry('root', 'root')],
    }],
  ].map(([name, plan]) => ({ name, plan, planHash: expectedPlanHash(plan) }));

  const text = (plan) => JSON.stringify(plan);
  const minimalText = text(minimal);
  const invalid = [
    ['non_finite_number_in_step', minimalText.replace('-600', '1e400'), 'plan_not_canonicalizable'],
    ['lone_surrogate_in_step', text({ ...minimal, steps: [{ op: 'session.rename', name: 'x' }] })
      .replace('"name":"x"', '"name":"\\ud800"'), 'plan_not_canonicalizable'],
    ['malformed_entity_hash', text({ ...minimal, writeSet: [entry('track', 'trk_1', `sha256:${'A'.repeat(64)}`)] }),
      'invalid_entity_set'],
    ['entity_hash_without_prefix', text({ ...minimal, writeSet: [entry('track', 'trk_1', 'f'.repeat(64))] }),
      'invalid_entity_set'],
    ['unsorted_read_set', text({ ...minimal, readSet: [entry('track', 'trk_2'), entry('media', 'med_1')] }),
      'invalid_entity_set'],
    ['unsorted_ids_in_write_set', text({ ...minimal, writeSet: [entry('track', 'trk_2'), entry('track', 'trk_1')] }),
      'invalid_entity_set'],
    ['duplicate_write_set_entry', text({ ...minimal, writeSet: [entry('track', 'trk_1'), entry('track', 'trk_1')] }),
      'invalid_entity_set'],
    // vca became an entity type with m6c-groups-vca; this one never will be one.
    ['unknown_entity_type', text({ ...minimal, readSet: [entry('Track', 'trk_1')] }), 'invalid_entity_set'],
    ['invalid_entity_id', text({ ...minimal, readSet: [entry('track', 'trk 1')] }), 'invalid_entity_set'],
    ['locators_with_another_id', text({ ...minimal, readSet: [entry('locators', 'loc_1')] }), 'invalid_entity_set'],
    ['master_with_another_id', text({ ...minimal, writeSet: [entry('master', 'main')] }), 'invalid_entity_set'],
    ['unknown_field', text({ ...minimal, comment: 'not part of v1' }), 'invalid_plan'],
    ['wrong_schema', text({ ...minimal, schema: 'siann.plan.v0' }), 'invalid_plan'],
    ['empty_steps', text({ ...minimal, steps: [] }), 'invalid_plan'],
    ['step_without_op', text({ ...minimal, steps: [{ trackId: 'trk_1' }] }), 'invalid_plan'],
    ['malformed_parent_plan', text({ ...minimal, parentPlan: 'sha256:abc' }), 'invalid_plan'],
    ['unknown_state', text({ ...minimal, state: 'pending' }), 'invalid_plan'],
    ['missing_read_set', text({ ...minimal, readSet: undefined }), 'invalid_entity_set'],
    // m5b-engine-plan-metadata: the metadata's shape is checked, its limits are plan.submit's.
    ['title_not_a_string', text({ ...minimal, title: 7 }), 'invalid_plan'],
    ['intent_not_a_string', text({ ...minimal, intent: ['a'] }), 'invalid_plan'],
    ['actor_not_an_object', text({ ...minimal, actor: 'mix-assistant' }), 'invalid_plan'],
    ['actor_unknown_kind', text({ ...minimal, actor: { kind: 'robot', name: 'x' } }), 'invalid_plan'],
    ['actor_without_name', text({ ...minimal, actor: { kind: 'mcp' } }), 'invalid_plan'],
    ['actor_extra_field', text({ ...minimal, actor: { kind: 'mcp', name: 'x', id: 'agt_1' } }), 'invalid_plan'],
  ].map(([name, planText, error]) => ({ name, planText, error }));

  return {
    schemaVersion: 'siann.plan_hash_fixtures.v1',
    description: 'SIANN planHash: sha256 over the RFC 8785 JCS of a siann.plan.v1 object without hash, state, approvedBy, approvedAt, rejectedBy, rejectedAt, rejectionNote, appliedRevision and the metadata title, intent and actor ({kind: mcp | ui, name}). readSet and writeSet entries are {type, id, hash} sorted by (type, id) without duplicates; type is one of automation_lane, bus, clip, group, locators, marker, master, media, midi_clip, plugin_slot, root, send, track, vca (root, locators and master are singletons whose id is their type); hash is "sha256:" plus 64 lowercase hex digits, or null for an entity absent at baseRevision. Invalid cases are JSON texts that must be rejected with the listed code. Generated by scripts/generate-plan-fixtures.js.',
    excluded: EXCLUDED,
    valid,
    invalid,
  };
}

const FIXTURE_FILE = path.join(__dirname, '..', 'fixtures', 'plan', 'plan-hash.json');

module.exports = { FIXTURE_FILE, buildFixture };

if (require.main === module) {
  const out = buildFixture();
  fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true });
  fs.writeFileSync(FIXTURE_FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`wrote ${FIXTURE_FILE}: valid=${out.valid.length} invalid=${out.invalid.length}`);
}

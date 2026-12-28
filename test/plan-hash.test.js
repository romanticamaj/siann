const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const { FIXTURE_FILE } = require('../scripts/generate-plan-fixtures');
const { PLAN_HASH_EXCLUDED, PlanHashError, planHash } = require('../src/hash/plan-hash');

const fixture = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'));
const byName = Object.fromEntries(fixture.valid.map((c) => [c.name, c]));
const byNameInvalid = Object.fromEntries(fixture.invalid.map((c) => [c.name, c]));

test('the excluded fields match the fixture', () => {
  assert.deepEqual([...PLAN_HASH_EXCLUDED].sort(), [...fixture.excluded].sort());
});

for (const c of fixture.valid) {
  test(`planHash reproduces ${c.name}`, () => {
    assert.equal(planHash(c.plan), c.planHash);
  });
}

test('lifecycle fields do not change the hash', () => {
  assert.equal(byName.lifecycle_fields_ignored.planHash, byName.minimal_plan.planHash);
  const plan = structuredClone(byName.minimal_plan.plan);
  const values = { state: 'rejected', actor: { kind: 'ui', name: 'someone' } };
  for (const key of PLAN_HASH_EXCLUDED) {
    const changed = { ...plan, [key]: values[key] ?? 'something else' };
    assert.equal(planHash(changed), byName.minimal_plan.planHash, key);
  }
});

// m5b-engine-plan-metadata: title, intent and actor are accepted and outside the
// hash; each fixture case has the hash of its untitled twin.
test('a plan hashed with and without a title, an intent or an actor has the same hash', () => {
  for (const key of ['title', 'intent', 'actor']) assert.ok(PLAN_HASH_EXCLUDED.includes(key), key);
  assert.equal(byName.titled_plan.plan.title, 'Lower the drums');
  for (const name of ['titled_plan', 'plan_with_intent', 'plan_with_actor']) {
    assert.equal(byName[name].planHash, byName.minimal_plan.planHash, name);
  }
  assert.equal(byName.non_ascii_title.planHash, byName.two_steps.planHash);
  assert.equal(byName.non_ascii_title.plan.title, '鼓聲降低 \u{1F941}');
  const { title, intent, actor, ...untitled } = byName.non_ascii_title.plan;
  assert.deepEqual(actor, { kind: 'ui', name: 'SIANN' });
  assert.equal(planHash(untitled), planHash(byName.non_ascii_title.plan));
  assert.equal(planHash({ ...byName.minimal_plan.plan, title: 'x'.repeat(500) }), byName.minimal_plan.planHash);
});

test('parentPlan and step order change the hash', () => {
  assert.notEqual(byName.parent_plan_changes_hash.planHash, byName.minimal_plan.planHash);
  assert.notEqual(byName.step_order_matters.planHash, byName.two_steps.planHash);
});

// m5b-engine-project-media: media.add {name} and media.rename are ordinary steps;
// the name is part of the hash, and native reproduces both cases.
test('a media name in a step is part of the plan hash', () => {
  const withName = byName.media_add_with_name.plan;
  assert.equal(withName.steps[0].name, 'Kick 聲.wav');
  const { name, ...unnamed } = withName.steps[0];
  assert.notEqual(planHash({ ...withName, steps: [unnamed] }), byName.media_add_with_name.planHash);
  const rename = byName.media_rename.plan;
  assert.deepEqual(rename.steps.map((step) => step.name), ['Loop A.flac', null]);
  assert.equal(planHash(rename), byName.media_rename.planHash);
});

// m5b-engine-clip-fades: clip.set_fade is an ordinary step; its fade fields are
// part of the hash.
test('a clip.set_fade step and its fade fields are part of the plan hash', () => {
  const c = byName.clip_set_fade_step;
  assert.ok(c, 'the fixture has clip_set_fade_step');
  const step = c.plan.steps[0];
  assert.equal(step.op, 'clip.set_fade');
  assert.deepEqual(step.fadeIn, { length: '480', curve: 'linear' });
  assert.equal(planHash(c.plan), c.planHash);
  const linearOut = { ...step, fadeOut: { length: '960', curve: 'linear' } };
  assert.notEqual(planHash({ ...c.plan, steps: [linearOut] }), c.planHash);
  const { fadeOut, ...inOnly } = step;
  assert.notEqual(planHash({ ...c.plan, steps: [inOnly] }), c.planHash);
});

// m6a-engine-clip-mute: clip.set_mute is an ordinary step; the boolean is part
// of the hash.
test('a clip.set_mute step and its muted flag are part of the plan hash', () => {
  const c = byName.clip_set_mute_step;
  assert.ok(c, 'the fixture has clip_set_mute_step');
  const step = c.plan.steps[0];
  assert.deepEqual(step, { op: 'clip.set_mute', clipId: 'clp_1', muted: true });
  assert.equal(planHash(c.plan), c.planHash);
  assert.notEqual(planHash({ ...c.plan, steps: [{ ...step, muted: false }] }), c.planHash);
});

// m6b-clip-lane: clip.set_lane is an ordinary step; the lane is part of the hash.
test('a clip.set_lane step and its lane are part of the plan hash', () => {
  const c = byName.clip_set_lane_step;
  assert.ok(c, 'the fixture has clip_set_lane_step');
  const step = c.plan.steps[0];
  assert.deepEqual(step, { op: 'clip.set_lane', clipId: 'clp_1', lane: 2 });
  assert.equal(planHash(c.plan), c.planHash);
  assert.notEqual(planHash({ ...c.plan, steps: [{ ...step, lane: 3 }] }), c.planHash);
});

// m5b-engine-track-notes: track.set_notes is an ordinary step; the notes text,
// byte for byte, is part of the hash, and "" (the removal) hashes as a string.
test('a track.set_notes step and its text are part of the plan hash', () => {
  const c = byName.track_notes_steps;
  assert.ok(c, 'the fixture has track_notes_steps');
  assert.deepEqual(c.plan.steps.map((step) => [step.op, step.notes]), [
    ['track.set_notes', 'Verse: double it.\n副歌 louder'],
    ['track.set_notes', ''],
  ]);
  assert.equal(planHash(c.plan), c.planHash);
  const other = { ...c.plan.steps[0], notes: 'Verse: double it.\r\n副歌 louder' };
  assert.notEqual(planHash({ ...c.plan, steps: [other, c.plan.steps[1]] }), c.planHash);
  const { notes, ...noText } = c.plan.steps[1];
  assert.notEqual(planHash({ ...c.plan, steps: [c.plan.steps[0], noText] }), c.planHash);
});

test('planHash does not modify its input', () => {
  const plan = structuredClone(byName.lifecycle_fields_ignored.plan);
  const before = JSON.stringify(plan);
  planHash(plan);
  assert.equal(JSON.stringify(plan), before);
});

for (const c of fixture.invalid) {
  test(`planHash rejects ${c.name} with ${c.error}`, () => {
    const plan = JSON.parse(c.planText);
    assert.throws(() => planHash(plan), (error) => {
      assert.ok(error instanceof PlanHashError, `${error.name}: ${error.message}`);
      assert.equal(error.code, c.error);
      return true;
    });
  });
}

test('planHash rejects values that are not plans', () => {
  for (const value of [null, [], 'plan', 42]) {
    assert.throws(() => planHash(value), { code: 'invalid_plan' });
  }
});

// m5b-engine-markers: marker is an entity type, not a singleton (any entity id),
// and sorts between locators and master by type name.
test('a marker ref is accepted in the entity sets with any entity id, sorted by type name', () => {
  const c = byName.marker_write_set;
  assert.deepEqual(c.plan.writeSet.map((e) => e.type), ['clip', 'locators', 'marker', 'master']);
  assert.equal(planHash(c.plan), c.planHash);
  const base = { ...c.plan, writeSet: [] };
  for (const id of ['mrk_1', 'mk-2', 'marker']) {
    const plan = { ...base, readSet: [{ type: 'marker', id, hash: null }] };
    assert.match(planHash(plan), /^sha256:[0-9a-f]{64}$/, id);
  }
  const outOfOrder = { ...base, writeSet: [c.plan.writeSet[2], c.plan.writeSet[1]] };
  assert.throws(() => planHash(outOfOrder), (error) => error.code === 'invalid_entity_set');
  const badId = { ...base, writeSet: [{ type: 'marker', id: 'mrk 1', hash: null }] };
  assert.throws(() => planHash(badId), (error) => error.code === 'invalid_entity_set');
});

// m6a-lanes: automation_lane is an entity type (any entity id) that sorts first
// by type name, before bus.
test('an automation_lane ref is accepted in the entity sets and sorts before bus', () => {
  const c = byName.automation_lane_write_set;
  assert.deepEqual(c.plan.writeSet.map((e) => `${e.type}:${e.id}`), ['automation_lane:aut-2', 'automation_lane:aut_1']);
  assert.equal(planHash(c.plan), c.planHash);
  const base = { ...c.plan, readSet: [], writeSet: [] };
  const sorted = { ...base, writeSet: [{ type: 'automation_lane', id: 'aut_1', hash: null }, { type: 'bus', id: 'b', hash: null }] };
  assert.match(planHash(sorted), /^sha256:[0-9a-f]{64}$/);
  const outOfOrder = { ...base, writeSet: [...sorted.writeSet].reverse() };
  assert.throws(() => planHash(outOfOrder), (error) => error.code === 'invalid_entity_set');
});

// m6b-midi-model: the MIDI commands are ordinary steps and midi_clip an entity type
// of the read and write sets; an event's order, tick and bytes are part of the hash.
test('the MIDI steps, their events and the midi_clip entries are part of the plan hash', () => {
  const c = byName.midi_clip_steps;
  assert.ok(c, 'the fixture has midi_clip_steps');
  assert.deepEqual(c.plan.steps.map((s) => s.op), ['track.add', 'track.set_midi_input', 'midi_clip.place', 'midi_clip.set_events']);
  assert.deepEqual(c.plan.writeSet.map((e) => e.type), ['midi_clip', 'root', 'track']);
  assert.equal(planHash(c.plan), c.planHash);
  const withEvents = (events) => ({ ...c.plan, steps: [...c.plan.steps.slice(0, 3), { ...c.plan.steps[3], events }] });
  const [first, second] = c.plan.steps[3].events;
  assert.equal(planHash(withEvents([first, second])), c.planHash);
  assert.notEqual(planHash(withEvents([second, first])), c.planHash);
  assert.notEqual(planHash(withEvents([first, [second[0], 144, 62, 2]])), c.planHash);
});

// m6c-groups-vca: vca and group are entity types of the read and write sets; the
// vca.* and group.* commands are ordinary steps.
test('the group and VCA steps and the vca and group entries are part of the plan hash', () => {
  const c = byName.group_vca_steps;
  assert.ok(c, 'the fixture has group_vca_steps');
  assert.deepEqual(c.plan.steps.map((s) => s.op), ['vca.add', 'group.add', 'vca.set_gain', 'group.set_mute']);
  assert.deepEqual(c.plan.readSet.map((e) => e.type), ['group', 'media', 'vca']);
  assert.deepEqual(c.plan.writeSet.map((e) => e.type), ['group', 'track', 'track', 'vca']);
  assert.equal(planHash(c.plan), c.planHash);
  const outOfOrder = { ...c.plan, writeSet: [...c.plan.writeSet].reverse() };
  assert.throws(() => planHash(outOfOrder), (error) => error.code === 'invalid_entity_set');
  const unknown = byNameInvalid.unknown_entity_type;
  assert.ok(!unknown.planText.includes('"vca"'), 'the unknown type is one that is never valid');
});

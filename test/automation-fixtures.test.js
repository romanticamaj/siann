// The write-pass thinning fixture (fixtures/automation/thinning-v1.json,
// m6a-write-passes; architecture spec, "Automation", Write modes, item 7) that
// siann-command's write_pass_test reproduces must stay what its generator
// writes, and the generator must keep the rule's properties: the ends and
// every minus-infinity point are kept, the kept points are a subset of the
// captured ones in order, and thinning a thinned list changes nothing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const generator = require('../scripts/generate-automation-fixtures');

test('the committed thinning fixture equals the generator output', () => {
  const committed = fs.readFileSync(generator.FIXTURE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, generator.serialize(generator.build()));
});

test('the fixture covers the reference cases of the spec', () => {
  const names = generator.build().cases.map((c) => c.name);
  for (const name of ['constant', 'ramp', 'zig-zag', 'minus-infinity', 'tie', 'exact-tolerance']) {
    assert.ok(names.includes(name), name);
  }
});

test('thinning keeps the ends and minus infinity, keeps a subset in order and is idempotent', () => {
  for (const c of generator.build().cases) {
    const { points, thinned } = c;
    assert.deepEqual(thinned[0], points[0], c.name);
    assert.deepEqual(thinned[thinned.length - 1], points[points.length - 1], c.name);
    for (const point of points) {
      if (point.value === -2147483648) assert.ok(thinned.includes(point), `${c.name}: minus infinity kept`);
    }
    let at = 0;
    for (const point of thinned) {
      while (at < points.length && points[at] !== point) at += 1;
      assert.ok(at < points.length, `${c.name}: a kept point is a captured one, in order`);
    }
    assert.deepEqual(generator.thin(thinned, c.param), thinned, `${c.name}: idempotent`);
  }
});

test('a deviation of exactly the tolerance is dropped and one more is kept', () => {
  const byName = Object.fromEntries(generator.build().cases.map((c) => [c.name, c]));
  assert.equal(byName['exact-tolerance'].thinned.length, 2);
  assert.equal(byName['exact-tolerance-on-a-ramp'].thinned.length, 2);
  assert.equal(byName['just-over-tolerance'].thinned.length, 3);
  assert.deepEqual(byName.tie.thinned.map((p) => p.position).slice(0, 2), [0, 100]);
  assert.deepEqual(byName.constant.thinned.map((p) => p.position), [0, 1024]);
});

test('the committed hold-point fixture equals the generator output', () => {
  const committed = fs.readFileSync(generator.HOLD_FIXTURE_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, generator.serialize(generator.buildHolds()));
});

test('hold points are the spec\'s: the numbers of the reference cases, computed by hand', () => {
  const byName = Object.fromEntries(generator.buildHolds().cases.map((c) => [c.name, c]));
  const rows = (points) => points.map((p) => [p.position, p.value]);
  const step = byName['hold-then-step'];
  assert.deepEqual(rows(step.held), [[0, 0], [479999, 0], [480000, -10000], [480255, -10000]]);
  assert.deepEqual(rows(step.kept), rows(step.held));
  assert.deepEqual([step.captured, step.thinned], [3, 0]);
  assert.deepEqual(byName['moving-fader'].held, byName['moving-fader'].points);
  assert.deepEqual(rows(byName['moving-fader'].kept), [[0, 0], [2304, -1500]]);
  assert.equal(byName['moving-fader'].thinned, 2);
  assert.equal(byName['gap-of-hold-frames'].held.length, 2);
  assert.deepEqual(rows(byName['gap-one-more'].held), [[0, 0], [4800, 0], [4801, -10000]]);
  assert.deepEqual(rows(byName['small-step'].kept), [[0, 0], [48255, -100]]);
  assert.equal(byName['small-step'].thinned, 1);
  assert.deepEqual(rows(byName['minus-infinity'].kept), [
    [0, 0],
    [95999, 0],
    [96000, -2147483648],
    [96255, -2147483648],
  ]);
  assert.equal(byName['dropped-before-the-later'].held.length, 3);
  for (const c of generator.buildHolds().cases) {
    assert.deepEqual(generator.hold(c.held, c.sampleRate), c.held, `${c.name}: idempotent`);
  }
});

// The vectors of the app's derived automation lane ids (m6a-ui-automation) are
// what scripts/generate-automation-lane-ids.js works out with node:crypto.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { render, FILE } = require('../scripts/generate-automation-lane-ids');

test('app/test/unit/fixtures/automation-lane-ids.json is the generator\'s output, with known hashes', () => {
  const text = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(text, render());
  const byKey = new Map(JSON.parse(text).vectors.map((v) => [`${v.target.ref}/${v.target.param}/${v.taken.length}`, v.id]));
  // sha256sum of the same texts.
  assert.equal(byKey.get('track:trk_1/gain/0'), 'lane_c624c9b21a17cba9');
  assert.equal(byKey.get('track:trk_1/gain/1'), 'lane_62383cfdc4624143');
  assert.equal(byKey.get('track:trk_1/gain/2'), 'lane_505b683307e1fbc9');
  assert.equal(byKey.get('bus:bus_1/pan/0'), 'lane_7f2d34d00b7e6d5e');
  assert.equal(byKey.get('master:master/gain/0'), 'lane_18cdaebbb9855582');
});

#!/usr/bin/env node
// Regenerates fixtures/automation/thinning-v1.json (m6a-write-passes;
// architecture spec, "Automation", Write modes, item 7).
//
// The thinning of a write pass is computed here by a separate implementation
// of the rule, not by the engine's code: the first and the last captured point
// are kept, every minus-infinity point is kept, and between two kept points
// the captured point with the largest absolute deviation from the straight
// line between them is kept when that deviation is more than the tolerance
// (the earliest on a tie), recursively. Minus infinity (INT32_MIN) counts as
// -144000 for the deviation. The tolerance is 100 milli-dB for gain and level
// and 100 pan units for pan. siann-command's write_pass_test reproduces every
// case; test/automation-fixtures.test.js checks the committed file equals this
// generator's output.
//
//   node scripts/generate-automation-fixtures.js          # writes the fixture
//   node scripts/generate-automation-fixtures.js --check  # exits 1 when stale
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'automation');
const FIXTURE_FILE = path.join(FIXTURE_DIR, 'thinning-v1.json');

const MINUS_INFINITY = -2147483648;
const FLOOR = -144000;
const TOLERANCE = { gain: 100, level: 100, pan: 100 };

const deviationValue = (value) => (value === MINUS_INFINITY ? FLOOR : value);

// The kept indices between kept indices a and b (exclusive), by the rule above.
function keepBetween(points, a, b, tolerance, kept) {
  if (b - a < 2) return;
  const [p0, v0] = [points[a].position, deviationValue(points[a].value)];
  const [p1, v1] = [points[b].position, deviationValue(points[b].value)];
  let worst = -1;
  let worstDeviation = -1;
  for (let i = a + 1; i < b; i += 1) {
    const p = points[i].position;
    const line = v0 + ((v1 - v0) * (p - p0)) / (p1 - p0);
    const deviation = Math.abs(deviationValue(points[i].value) - line);
    if (deviation > worstDeviation) {
      worstDeviation = deviation;
      worst = i;
    }
  }
  if (worstDeviation > tolerance) {
    kept.add(worst);
    keepBetween(points, a, worst, tolerance, kept);
    keepBetween(points, worst, b, tolerance, kept);
  }
}

function thin(points, param) {
  if (points.length <= 2) return points.slice();
  const tolerance = TOLERANCE[param];
  const kept = new Set([0, points.length - 1]);
  points.forEach((point, i) => {
    if (point.value === MINUS_INFINITY) kept.add(i);
  });
  const anchors = [...kept].sort((x, y) => x - y);
  for (let k = 1; k < anchors.length; k += 1) {
    keepBetween(points, anchors[k - 1], anchors[k], tolerance, kept);
  }
  return [...kept].sort((x, y) => x - y).map((i) => points[i]);
}

const pts = (pairs) => pairs.map(([position, value]) => ({ position, value }));

const CASES = [
  {
    name: 'constant',
    param: 'gain',
    points: pts([[0, -6000], [256, -6000], [512, -6000], [768, -6000], [1024, -6000]]),
  },
  {
    name: 'ramp',
    param: 'gain',
    points: pts([[0, 0], [100, -1000], [200, -2000], [300, -3000], [400, -4000], [500, -5000]]),
  },
  {
    name: 'ramp-with-a-kink',
    param: 'pan',
    points: pts([[0, -10000], [100, -5000], [200, 0], [300, 0], [400, 0], [500, 5000]]),
  },
  {
    name: 'zig-zag',
    param: 'pan',
    points: pts([[0, 0], [10, 3000], [20, -3000], [30, 2000], [40, -2000], [50, 50], [60, -50], [70, 0]]),
  },
  {
    name: 'zig-zag-under-tolerance',
    param: 'level',
    points: pts([[0, -3000], [64, -2950], [128, -3050], [192, -2960], [256, -3000]]),
  },
  {
    name: 'minus-infinity',
    param: 'gain',
    points: pts([
      [0, -1000],
      [100, -1000],
      [200, MINUS_INFINITY],
      [300, MINUS_INFINITY],
      [400, -144000],
      [500, -1000],
      [600, -1000],
    ]),
  },
  {
    // Two points deviate by the same amount, on either side of the line: the
    // earlier one is kept first.
    name: 'tie',
    param: 'gain',
    points: pts([[0, 0], [100, 500], [200, 0], [300, -500], [400, 0]]),
  },
  {
    // A deviation of exactly the tolerance is dropped; one more is kept.
    name: 'exact-tolerance',
    param: 'gain',
    points: pts([[0, 0], [100, 100], [200, 0]]),
  },
  {
    name: 'just-over-tolerance',
    param: 'gain',
    points: pts([[0, 0], [100, 101], [200, 0]]),
  },
  {
    // The deviation is measured against the line between the kept neighbours,
    // here exactly 100 below a ramp: dropped.
    name: 'exact-tolerance-on-a-ramp',
    param: 'level',
    points: pts([[0, -6000], [300, -3100], [600, 0]]),
  },
  {
    name: 'exact-tolerance-pan',
    param: 'pan',
    points: pts([[0, 1000], [50, 1100], [100, 1000]]),
  },
  {
    name: 'two-points',
    param: 'level',
    points: pts([[480, -6000], [960, 0]]),
  },
  {
    name: 'one-point',
    param: 'pan',
    points: pts([[12345, 2500]]),
  },
];

function build() {
  return {
    schema: 'siann.fixture.automation_thinning.v1',
    tolerance: TOLERANCE,
    minusInfinity: MINUS_INFINITY,
    deviationFloor: FLOOR,
    cases: CASES.map((c) => ({ name: c.name, param: c.param, points: c.points, thinned: thin(c.points, c.param) })),
  };
}

function serialize(fixture) {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}

function main() {
  const text = serialize(build());
  if (process.argv.includes('--check')) {
    const same = fs.existsSync(FIXTURE_FILE) && fs.readFileSync(FIXTURE_FILE, 'utf8').replace(/\r\n/g, '\n') === text;
    if (!same) {
      console.error(`stale: ${FIXTURE_FILE}`);
      process.exit(1);
    }
    return;
  }
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.writeFileSync(FIXTURE_FILE, text);
}

if (require.main === module) main();

module.exports = { CASES, FIXTURE_FILE, build, serialize, thin };

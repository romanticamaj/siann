#!/usr/bin/env node
// The automation lane ids the app derives for a drawn lane (m6a-ui-automation;
// architecture spec, "Automation", Write modes, item 8), worked out here with
// node:crypto and not by the app's code: "lane_" and the first 16 hex digits
// of the SHA-256 of "<ref>/<param>"; while a lane on another target holds that
// id, of "<ref>/<param>#1", "#2" and so on. Writes
// app/test/unit/fixtures/automation-lane-ids.json; with --check it compares
// and fails on a difference (test/automation-lane-ids.test.js).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'app', 'test', 'unit', 'fixtures', 'automation-lane-ids.json');
const idOf = (text) => `lane_${crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)}`;

const TARGETS = [
  ['track:trk_1', 'gain'],
  ['track:trk_1', 'pan'],
  ['bus:bus_1', 'pan'],
  ['master:master', 'gain'],
  ['send:snd_1', 'level'],
  ['plugin_slot:slt_1', '0'],
];

function vectors() {
  const free = TARGETS.map(([ref, param]) => ({ target: { ref, param }, taken: [], id: idOf(`${ref}/${param}`) }));
  // A lane on another target holds the id (and then the "#1" one).
  const text = 'track:trk_1/gain';
  const clashes = [1, 2].map((n) => ({
    target: { ref: 'track:trk_1', param: 'gain' },
    taken: Array.from({ length: n }, (_, i) => idOf(i === 0 ? text : `${text}#${i}`)),
    id: idOf(`${text}#${n}`),
  }));
  return [...free, ...clashes];
}

const render = () => `${JSON.stringify({ vectors: vectors() }, null, 2)}\n`;

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const current = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
    if (current !== render()) {
      console.error(`${FILE} is out of date: run node scripts/generate-automation-lane-ids.js`);
      process.exit(1);
    }
  } else {
    fs.writeFileSync(FILE, render());
  }
}

module.exports = { render, FILE };

'use strict';

// scripts/check-tour-output.js (m5b-nightly-quality, acceptance item 1): after
// the nightly tour job's three runs of app/test/e2e/ux-tour.spec.ts, every
// locale folder has an index.json, every captured state's PNG is there and not
// empty, and the three locales captured the same states; since
// m5b-cubase-walkthrough, states 01 to 45 keep the committed file names
// (test/fixtures/tour-states-01-45.json) and every state from 46 on carries the
// criterion (B to G) of the walkthrough it shows, each of B to G at least once.
// Fixture trees are made
// in a temporary directory; the PNG bytes are the file signature (RFC 2083) and
// nothing the checker decodes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-tour-output.js');
const LOCALES = ['en', 'zh-Hant', 'zh-Hans'];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const EARLIER = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'tour-states-01-45.json'), 'utf8')).files;
const WALKTHROUGH = [
  ['46-walkthrough-b-new-project-with-imported-clips.png', 'B'],
  ['47-walkthrough-c-edited-arrangement.png', 'C'],
  ['48-walkthrough-d-count-in-running.png', 'D'],
  ['49-walkthrough-e-mixconsole.png', 'E'],
  ['50-walkthrough-f-recording.png', 'F'],
  ['51-walkthrough-g-audition-of-a-partial-plan.png', 'G'],
  ['52-walkthrough-g-rejected-plan.png', 'G'],
];
const STATES = [
  ...EARLIER.map((file) => ({ file, state: file.slice(3, -4), notes: 'a state of the tour' })),
  { file: null, state: 'Plugin insert and editor (not captured)', notes: 'a native window' },
  ...WALKTHROUGH.map(([file, criterion]) => ({ file, state: file.slice(3, -4), notes: 'a walkthrough state', criterion })),
];

function tree(edit = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-tour-check-'));
  for (const locale of LOCALES) {
    const dir = path.join(root, locale);
    fs.mkdirSync(dir);
    const shots = STATES.map((s) => ({ ...s, notes: `${s.notes} (${locale})` }));
    for (const shot of shots) if (shot.file) fs.writeFileSync(path.join(dir, shot.file), PNG);
    fs.writeFileSync(path.join(dir, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`);
  }
  edit(root);
  return root;
}

function editIndex(root, locale, change) {
  const file = path.join(root, locale, 'index.json');
  const shots = change(JSON.parse(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, JSON.stringify(shots));
}

function run(root) {
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
}

const { checkTourOutput } = fs.existsSync(SCRIPT) ? require(SCRIPT) : {};

test('the checker exists and exports checkTourOutput', () => {
  assert.ok(fs.existsSync(SCRIPT), 'scripts/check-tour-output.js exists');
  assert.equal(typeof checkTourOutput, 'function');
});

test('a complete tree in three locales passes', () => {
  const root = tree();
  const result = checkTourOutput(root, LOCALES);
  assert.deepEqual(result.errors, []);
  assert.equal(result.captured, 52, 'captured states per locale');
  const cli = run(root);
  assert.equal(cli.status, 0, cli.stderr);
});

test('a locale folder with no index.json fails', () => {
  const root = tree((dir) => fs.rmSync(path.join(dir, 'zh-Hans', 'index.json')));
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /zh-Hans/.test(e) && /index\.json/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

test('a missing locale folder fails', () => {
  const root = tree((dir) => fs.rmSync(path.join(dir, 'zh-Hant'), { recursive: true }));
  assert.ok(checkTourOutput(root, LOCALES).errors.some((e) => /zh-Hant/.test(e)));
  assert.notEqual(run(root).status, 0);
});

test('an index entry whose PNG is missing fails', () => {
  const root = tree((dir) => fs.rmSync(path.join(dir, 'en', '02-session-loaded.png')));
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /en/.test(e) && /02-session-loaded\.png/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

test('an index entry whose PNG is empty fails', () => {
  const root = tree((dir) => fs.writeFileSync(path.join(dir, 'zh-Hant', '01-empty-session.png'), ''));
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /zh-Hant/.test(e) && /01-empty-session\.png/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

test('locales with different state lists fail', () => {
  const root = tree((dir) => {
    const file = path.join(dir, 'zh-Hans', 'index.json');
    const shots = JSON.parse(fs.readFileSync(file, 'utf8')).filter((s) => s.state !== 'walkthrough-e-mixconsole');
    fs.writeFileSync(file, JSON.stringify(shots));
  });
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /zh-Hans/.test(e) && /walkthrough-e-mixconsole/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

test('an index.json that is not a list of shots fails', () => {
  const root = tree((dir) => fs.writeFileSync(path.join(dir, 'en', 'index.json'), '{"file": 1}'));
  assert.ok(checkTourOutput(root, LOCALES).errors.some((e) => /en/.test(e)));
  const empty = tree((dir) => fs.writeFileSync(path.join(dir, 'en', 'index.json'), '[]'));
  assert.ok(checkTourOutput(empty, LOCALES).errors.some((e) => /en/.test(e)), 'a tour with no state fails');
});

test('a state from 46 on without its criterion fails', () => {
  const root = tree((dir) => editIndex(dir, 'en', (shots) => shots.map((s) => (s.file?.startsWith('47-') ? { ...s, criterion: undefined } : s))));
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /^en: /.test(e) && /47-walkthrough-c-edited-arrangement\.png/.test(e) && /criterion/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

test('a criterion outside B to G fails', () => {
  for (const bad of ['A', 'H', 'b', 7]) {
    const root = tree((dir) => editIndex(dir, 'zh-Hant', (shots) => shots.map((s) => (s.file?.startsWith('48-') ? { ...s, criterion: bad } : s))));
    const result = checkTourOutput(root, LOCALES);
    assert.ok(result.errors.some((e) => /^zh-Hant: /.test(e) && /48-/.test(e) && /criterion/.test(e)), `${bad}: ${result.errors.join('\n')}`);
  }
});

test('a criterion of B to G with no state fails', () => {
  const root = tree((dir) => {
    for (const locale of LOCALES) {
      editIndex(dir, locale, (shots) => shots.map((s) => (s.file?.startsWith('50-') ? { ...s, criterion: 'E' } : s)));
    }
  });
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /^en: /.test(e) && /criterion F/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(root).status, 0);
});

// m6a-ui-tools: a later feature appends its states after the walkthrough's,
// each naming the feature it shows (`feature`, a milestone feature id) in
// place of a criterion.
test('a state after the walkthrough that names its feature passes; one that names neither a feature nor a criterion, or a feature before the walkthrough ends, fails', () => {
  const later = { file: '53-tools-range-selected.png', state: 'tools-range-selected', notes: 'a later feature', feature: 'm6a-ui-tools' };
  const add = (shot) => (dir) => {
    for (const locale of LOCALES) {
      fs.writeFileSync(path.join(dir, locale, shot.file), PNG);
      editIndex(dir, locale, (shots) => [...shots, shot]);
    }
  };
  assert.deepEqual(checkTourOutput(tree(add(later)), LOCALES).errors, []);
  for (const bad of [{ ...later, feature: undefined }, { ...later, feature: 'tools' }, { ...later, feature: 'm6a-ui-tools', criterion: 'C' }]) {
    const result = checkTourOutput(tree(add(bad)), LOCALES);
    assert.ok(result.errors.some((e) => /^en: /.test(e) && /53-tools-range-selected\.png/.test(e)), `${JSON.stringify(bad)}: ${result.errors.join('\n')}`);
  }
  // A feature's state in the middle of the walkthrough's.
  const early = tree((dir) => {
    for (const locale of LOCALES) editIndex(dir, locale, (shots) => shots.map((s) => (s.file?.startsWith('49-') ? { ...s, criterion: undefined, feature: 'm6a-ui-tools' } : s)));
  });
  assert.ok(checkTourOutput(early, LOCALES).errors.some((e) => /^en: /.test(e) && /49-/.test(e) && /after the walkthrough/.test(e)));
});

test('a state before 46 that carries a criterion fails', () => {
  const root = tree((dir) => editIndex(dir, 'zh-Hans', (shots) => shots.map((s) => (s.file?.startsWith('12-') ? { ...s, criterion: 'C' } : s))));
  const result = checkTourOutput(root, LOCALES);
  assert.ok(result.errors.some((e) => /^zh-Hans: /.test(e) && /12-clip-moved\.png/.test(e) && /criterion/.test(e)), result.errors.join('\n'));
});

test('states 01 to 45 keep their file names: a renamed or a missing earlier state fails', () => {
  const renamed = tree((dir) => {
    for (const locale of LOCALES) {
      fs.renameSync(path.join(dir, locale, '07-page-scrolled-to-mixer.png'), path.join(dir, locale, '07-mixer-in-view.png'));
      editIndex(dir, locale, (shots) => shots.map((s) => (s.file === '07-page-scrolled-to-mixer.png' ? { ...s, file: '07-mixer-in-view.png' } : s)));
    }
  });
  const result = checkTourOutput(renamed, LOCALES);
  assert.ok(result.errors.some((e) => /^en: /.test(e) && /07-mixer-in-view\.png/.test(e)), result.errors.join('\n'));
  assert.ok(result.errors.some((e) => /^en: /.test(e) && /07-page-scrolled-to-mixer\.png/.test(e)), result.errors.join('\n'));
  assert.notEqual(run(renamed).status, 0);

  const missing = tree((dir) => {
    for (const locale of LOCALES) {
      fs.rmSync(path.join(dir, locale, '33-clip-with-fades.png'));
      editIndex(dir, locale, (shots) => shots.filter((s) => s.file !== '33-clip-with-fades.png'));
    }
  });
  assert.ok(checkTourOutput(missing, LOCALES).errors.some((e) => /^en: /.test(e) && /33-clip-with-fades\.png/.test(e)));
});

test('the committed list holds states 01 to 45 in order, once each', () => {
  assert.equal(EARLIER.length, 45);
  EARLIER.forEach((file, i) => assert.match(file, new RegExp(`^${String(i + 1).padStart(2, '0')}-[a-z0-9-]+\\.png$`)));
});

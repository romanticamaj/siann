#!/usr/bin/env node
'use strict';

// Checks the UX tour's output after the nightly tour job's runs of
// app/test/e2e/ux-tour.spec.ts (m5b-nightly-quality, acceptance item 1): each
// locale folder <root>/<locale>/ has an index.json listing the states, every
// captured state's PNG is there and not empty, and every locale captured the
// same states. A state with `file: null` is one the window has no surface for
// (noted, not captured) and needs no PNG. States 01 to 45 keep their committed
// file names, and every state from 46 on carries the walkthrough criterion
// (B to G) it shows (m5b-cubase-walkthrough).
//
//   node scripts/check-tour-output.js <root> [--locales en,zh-Hant,zh-Hans]
//
// Exits 1 with one line per problem.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_LOCALES = ['en', 'zh-Hant', 'zh-Hans'];

// m5b-cubase-walkthrough: states 01 to 45 keep the file names committed in
// test/fixtures/tour-states-01-45.json (new states are appended, never
// renumbered: UI redesign spec, section 7), and every state from 46 on is the
// walkthrough's and names the criterion (B to G) it shows, each at least once.
const EARLIER_FILE = path.join(__dirname, '..', 'test', 'fixtures', 'tour-states-01-45.json');
const FIRST_WALKTHROUGH_STATE = 46;
const CRITERIA = ['B', 'C', 'D', 'E', 'F', 'G'];

function earlierStates() {
  return JSON.parse(fs.readFileSync(EARLIER_FILE, 'utf8')).files;
}

// m6a-ui-tools: a later feature appends its states after the walkthrough's,
// each naming the feature it shows (a milestone feature id) in place of a
// criterion.
const FEATURE_ID = /^m\d+[a-z]?-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function checkStates(locale, shots, earlier, errors) {
  const files = new Set(shots.map((s) => s.file).filter((f) => f !== null));
  for (const file of earlier) {
    if (!files.has(file)) errors.push(`${locale}: ${file} is missing or renamed (states 01 to 45 never change)`);
  }
  const shown = new Set();
  // The index of the walkthrough's last state: a feature's states come after it.
  let lastWalkthrough = -1;
  shots.forEach((shot, index) => {
    if (shot.file !== null && shot.criterion !== undefined) lastWalkthrough = index;
  });
  shots.forEach((shot, index) => {
    if (shot.file === null) return;
    const number = Number(/^(\d+)-/.exec(shot.file)?.[1] ?? Number.NaN);
    if (Number.isNaN(number)) {
      errors.push(`${locale}: ${shot.file} ("${shot.state}") has no state number`);
    } else if (number < FIRST_WALKTHROUGH_STATE) {
      if (!earlier.includes(shot.file)) errors.push(`${locale}: ${shot.file} ("${shot.state}") is not one of the states 01 to 45, which never change`);
      if (shot.criterion !== undefined) errors.push(`${locale}: ${shot.file} ("${shot.state}") is before ${FIRST_WALKTHROUGH_STATE} and carries a criterion`);
    } else if (shot.feature !== undefined) {
      if (typeof shot.feature !== 'string' || !FEATURE_ID.test(shot.feature)) errors.push(`${locale}: ${shot.file} ("${shot.state}") names no feature id: ${JSON.stringify(shot.feature)}`);
      else if (shot.criterion !== undefined) errors.push(`${locale}: ${shot.file} ("${shot.state}") names a feature and a criterion`);
      else if (index < lastWalkthrough) errors.push(`${locale}: ${shot.file} ("${shot.state}") is a feature's state and must come after the walkthrough's states`);
    } else if (!CRITERIA.includes(shot.criterion)) {
      errors.push(`${locale}: ${shot.file} ("${shot.state}") needs a criterion of ${CRITERIA.join(', ')}, not ${JSON.stringify(shot.criterion ?? null)}`);
    } else {
      shown.add(shot.criterion);
    }
  });
  for (const criterion of CRITERIA) {
    if (!shown.has(criterion)) errors.push(`${locale}: no state from ${FIRST_WALKTHROUGH_STATE} on shows criterion ${criterion}`);
  }
}

function readIndex(dir, locale, errors) {
  const file = path.join(dir, 'index.json');
  if (!fs.existsSync(file)) {
    errors.push(`${locale}: no index.json in ${dir}`);
    return null;
  }
  let shots;
  try {
    shots = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    errors.push(`${locale}: index.json is not JSON (${error.message})`);
    return null;
  }
  const valid = Array.isArray(shots) && shots.every((s) => s && typeof s.state === 'string'
    && (s.file === null || typeof s.file === 'string'));
  if (!valid) {
    errors.push(`${locale}: index.json is not a list of {file, state, notes}`);
    return null;
  }
  if (shots.length === 0) {
    errors.push(`${locale}: index.json lists no state`);
    return null;
  }
  return shots;
}

function checkTourOutput(root, locales = DEFAULT_LOCALES) {
  const errors = [];
  const states = new Map();
  const earlier = earlierStates();
  let captured = null;
  for (const locale of locales) {
    const dir = path.join(root, locale);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      errors.push(`${locale}: no folder ${dir}`);
      continue;
    }
    const shots = readIndex(dir, locale, errors);
    if (!shots) continue;
    for (const shot of shots) {
      if (shot.file === null) continue;
      const png = path.join(dir, shot.file);
      if (!fs.existsSync(png)) errors.push(`${locale}: ${shot.file} ("${shot.state}") is missing`);
      else if (fs.statSync(png).size === 0) errors.push(`${locale}: ${shot.file} ("${shot.state}") is empty`);
    }
    checkStates(locale, shots, earlier, errors);
    states.set(locale, shots.map((s) => s.state));
    const count = shots.filter((s) => s.file !== null).length;
    if (captured === null) captured = count;
  }
  // Every locale against the first one that has an index.
  const [first] = states.keys();
  if (first !== undefined) {
    const reference = states.get(first);
    for (const [locale, list] of states) {
      if (locale === first) continue;
      for (const state of reference) if (!list.includes(state)) errors.push(`${locale}: no state "${state}" (${first} has it)`);
      for (const state of list) if (!reference.includes(state)) errors.push(`${locale}: state "${state}" that ${first} does not have`);
      if (list.join('\n') !== reference.join('\n') && list.length === reference.length
        && list.every((s) => reference.includes(s))) {
        errors.push(`${locale}: the states are in another order than ${first}'s`);
      }
    }
  }
  return { errors, captured: captured ?? 0, locales: [...states.keys()] };
}

function main(argv) {
  const args = [...argv];
  let locales = DEFAULT_LOCALES;
  const at = args.indexOf('--locales');
  if (at >= 0) {
    locales = (args[at + 1] ?? '').split(',').filter(Boolean);
    args.splice(at, 2);
  }
  const [root] = args;
  if (!root || locales.length === 0) {
    console.error('usage: node scripts/check-tour-output.js <root> [--locales en,zh-Hant,zh-Hans]');
    return 2;
  }
  const result = checkTourOutput(path.resolve(root), locales);
  for (const error of result.errors) console.error(error);
  if (result.errors.length > 0) return 1;
  console.log(`UX tour: ${result.captured} states captured in each of ${result.locales.join(', ')}`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { checkTourOutput, DEFAULT_LOCALES };

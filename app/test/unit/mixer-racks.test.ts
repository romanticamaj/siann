// The racks the strips show (m5c-ui-mixconsole; UI redesign 3.4, 11.1
// "MixConsole strips"): of the lit racks (racks.shown, in the order they were
// lit), those the engine can show, drawn in the fixed order Routing, Inserts,
// Sends whatever the press order; with none, no rack row at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { shownRacks } from '../../src/renderer/mixer/routing';

const ALL = { routing: true, inserts: true, sends: true };
const NONE = { routing: false, inserts: false, sends: false };

test('shownRacks keeps the lit racks in the order Routing, Inserts, Sends, whatever the press order', () => {
  assert.deepEqual(shownRacks(['inserts'], ALL), ['inserts']);
  assert.deepEqual(shownRacks(['sends', 'inserts'], ALL), ['inserts', 'sends']);
  assert.deepEqual(shownRacks(['inserts', 'sends'], ALL), ['inserts', 'sends']);
  assert.deepEqual(shownRacks(['sends', 'routing'], ALL), ['routing', 'sends']);
  assert.deepEqual(shownRacks(['inserts', 'routing'], ALL), ['routing', 'inserts']);
  assert.deepEqual(shownRacks([], ALL), []);
});

test('shownRacks leaves out a lit rack the engine cannot show; none available gives an empty list', () => {
  assert.deepEqual(shownRacks(['inserts', 'sends'], { routing: true, inserts: false, sends: true }), ['sends']);
  assert.deepEqual(shownRacks(['routing', 'inserts'], { routing: false, inserts: true, sends: false }), ['inserts']);
  assert.deepEqual(shownRacks(['inserts'], { routing: true, inserts: false, sends: true }), []);
  for (const lit of [[], ['routing'], ['inserts', 'sends'], ['sends', 'routing']] as const) assert.deepEqual(shownRacks(lit, NONE), [], JSON.stringify(lit));
});

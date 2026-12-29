// The fader's dB scale (m5c-ui-mixconsole; UI redesign 11.1 "MixConsole
// strips", the mix-ai mockup's mixconsole-a): +6, 0, -6, -12, -24, -40, -60,
// signed as the app's dB formats are, each at its position on the fader taper
// of UI redesign 4.5 C7 (the breakpoints below are the spec's, not read from
// the code). A label is not drawn when it would come nearer than its own
// height to one that stays: they leave in the order -40, -6, -24, and +6, 0,
// -12 and -60 always stay. The thinning is a container query on the scale's
// height in shell.css, whose thresholds are the function's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SCALE_LABEL_PX, scaleLabels } from '../../src/renderer/mixer/fader-scale';

// Spec 4.5 C7: [dB, position] with 0 at the bottom and 1 at the top.
const C7: ReadonlyArray<readonly [number, number]> = [
  [6, 1],
  [0, 0.75],
  [-6, 0.625],
  [-12, 0.5],
  [-24, 0.3],
  [-40, 0.15],
  [-60, 0.05],
];
const TEXT: Readonly<Record<number, string>> = { 6: '+6', 0: '0', [-6]: '-6', [-12]: '-12', [-24]: '-24', [-40]: '-40', [-60]: '-60' };
const ALWAYS = [6, 0, -12, -60];

test('the label height is the scale\'s 10 px micro size', () => {
  assert.equal(SCALE_LABEL_PX, 10);
});

test('with room: seven signed labels at the taper\'s positions', () => {
  const labels = scaleLabels(400);
  assert.deepEqual(
    labels.map((l) => [l.db, l.text]),
    C7.map(([db]) => [db, TEXT[db]]),
  );
  for (const [i, [, position]] of C7.entries()) assert.ok(Math.abs(labels[i]!.position - position) < 1e-9, `${labels[i]!.text} at ${position}`);
  assert.equal(scaleLabels(100).length, 7, 'ten label heights of travel hold all seven');
});

test('as the travel shrinks -40 leaves first, then -6, then -24; +6, 0, -12 and -60 always stay', () => {
  const kept = (travel: number) => scaleLabels(travel).map((l) => l.db);
  assert.deepEqual(kept(100), [6, 0, -6, -12, -24, -40, -60]);
  assert.deepEqual(kept(99), [6, 0, -6, -12, -24, -60], 'under 100 px: -40 would come within 10 px of -60');
  assert.deepEqual(kept(80), [6, 0, -6, -12, -24, -60]);
  assert.deepEqual(kept(79), [6, 0, -12, -24, -60], 'under 80 px: -6 would come within 10 px of 0 and -12');
  assert.deepEqual(kept(57), [6, 0, -12, -24, -60], 'the travel at 280 px with two racks');
  assert.deepEqual(kept(50), [6, 0, -12, -24, -60]);
  assert.deepEqual(kept(49), [6, 0, -12, -60], 'under 50 px: -24 would come within 10 px of -12');
  for (const travel of [40, 20, 1, 0]) assert.deepEqual(kept(travel), ALWAYS, `${travel} px`);
});

test('no two kept labels are nearer than the label height while the four kept always fit', () => {
  for (let travel = 40; travel <= 400; travel += 1) {
    const at = scaleLabels(travel).map((l) => l.position * travel);
    for (let i = 1; i < at.length; i += 1) assert.ok(at[i - 1]! - at[i]! >= SCALE_LABEL_PX - 1e-9, `${travel} px: labels ${i - 1} and ${i}`);
  }
});

// The container query thresholds of shell.css are the travels where a label leaves.
test('shell.css hides each label below the travel the function drops it at', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // The last travel (in half pixels) a label is left out at: below 100, 80 and 50 px; never for the four kept always.
  const below = (db: number) => {
    let last = -1;
    for (let travel = 0; travel <= 200; travel += 0.5) if (!scaleLabels(travel).some((l) => l.db === db)) last = travel;
    return last;
  };
  assert.deepEqual([-40, -6, -24].map(below), [99.5, 79.5, 49.5]);
  for (const db of ALWAYS) assert.equal(below(db), -1);
  for (const [db, under] of [[-40, 100], [-6, 80], [-24, 50]] as const) {
    const re = new RegExp(`@container\\s+fader-scale\\s+\\(height\\s*<\\s*${under}px\\)\\s*\\{[^{}]*\\.scale\\s*>\\s*\\[data-db="${db}"\\]\\s*\\{\\s*display:\\s*none;?\\s*\\}`);
    assert.match(css, re, `${db} hides under ${under} px`);
  }
  // The strip's scale and the Channel zone's (one rule) are the size container.
  assert.ok(/\.strip \.scale,\s*\.channel-zone \.cz \.scale\s*\{[^}]*container:\s*fader-scale\s*\/\s*size/.test(css), 'the scale is the size container');
});

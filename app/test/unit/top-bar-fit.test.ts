// What the top bar gives up after the session's name (m5c-ui-transport; UI
// redesign 2.4; 11.1, the top bar's order of 2026-12-22): the steps of 2.4 in
// their order, by what fits. tightStep() is the order; neededStep() and
// fitTopBar() try each step on the bar and read whether its last group ends
// inside it, here on a bar whose layout is a table of the width each step
// needs. shell-layout.spec measures the real bar.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { fitTopBar, LAST_TIGHT_STEP, neededStep, tightStep, type TightStep } from '../../src/renderer/shell/top-bar-fit';

test('tightStep is the first step at which the bar fits, and the last one when none does', () => {
  const asked: TightStep[] = [];
  const fitsFrom = (first: number) => (step: TightStep) => {
    asked.push(step);
    return step < first;
  };
  assert.equal(tightStep(fitsFrom(0)), 0);
  // A bar that fits is asked once, and no later step is tried.
  assert.deepEqual(asked, [0]);
  assert.equal(tightStep(fitsFrom(1)), 1);
  assert.equal(tightStep(fitsFrom(2)), 2);
  asked.length = 0;
  assert.equal(tightStep(fitsFrom(9)), LAST_TIGHT_STEP);
  // The last step is not asked: there is nothing after it.
  assert.deepEqual(asked, [0, 1]);
  assert.equal(LAST_TIGHT_STEP, 2);
});

// A bar `width` px wide with 10 px of right padding, whose last group ends at
// needs[step]: the layout a step would give.
function fakeBar(width: number, needs: readonly [number, number, number]) {
  const attributes = new Map<string, string>();
  const writes: string[] = [];
  const step = () => Number(attributes.get('data-tight') ?? '0');
  const bar = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      writes.push(value);
      attributes.set(name, value);
    },
    removeAttribute: (name: string) => {
      writes.push('');
      attributes.delete(name);
    },
    getBoundingClientRect: () => ({ right: width }),
    get lastElementChild() {
      return { getBoundingClientRect: () => ({ right: needs[step()]! }) };
    },
  };
  return { bar: bar as unknown as HTMLElement, tight: () => attributes.get('data-tight') ?? null, writes };
}

test('fitTopBar sets data-tight to the first step that fits inside the bar\'s padding, and removes it when everything fits', () => {
  const g = globalThis as { getComputedStyle?: unknown };
  const before = g.getComputedStyle;
  g.getComputedStyle = () => ({ paddingRight: '10px' });
  try {
    // Everything fits: no attribute, and nothing written.
    const fits = fakeBar(1440, [1430, 1300, 1100]);
    fitTopBar(fits.bar);
    assert.equal(fits.tight(), null);
    assert.deepEqual(fits.writes, []);
    // Half a pixel past the content box is rounding, not an overflow.
    const rounding = fakeBar(1440, [1430.5, 1300, 1100]);
    fitTopBar(rounding.bar);
    assert.equal(rounding.tight(), null);
    // The right padding is not room: 1431 px does not fit in 1440 - 10.
    const one = fakeBar(1440, [1431, 1300, 1100]);
    fitTopBar(one.bar);
    assert.equal(one.tight(), '1');
    const two = fakeBar(1280, [1600, 1300, 1100]);
    fitTopBar(two.bar);
    assert.equal(two.tight(), '2');
    // Nothing fits: the last step stays.
    const none = fakeBar(960, [1600, 1300, 1100]);
    fitTopBar(none.bar);
    assert.equal(none.tight(), '2');
    // A wider window takes the step back.
    const back = fakeBar(1440, [1400, 1300, 1100]);
    back.bar.setAttribute('data-tight', '2');
    fitTopBar(back.bar);
    assert.equal(back.tight(), null);
    // neededStep answers without leaving a trace on the bar.
    const asked = fakeBar(1280, [1600, 1300, 1100]);
    asked.bar.setAttribute('data-tight', '1');
    assert.equal(neededStep(asked.bar), 2);
    assert.equal(asked.tight(), '1');
  } finally {
    g.getComputedStyle = before;
  }
});

test('shell.css reads data-tight with the parts of the widths\' rules, and a working Record button is in neither', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  const tight = css.split(/\r?\n/).filter((line) => line.includes('data-tight') && line.includes('{'));
  assert.equal(tight.length, 5);
  const all = tight.join('\n');
  for (const part of ['[data-part="branch-chip"]', '.dsp', '.dsp-load-empty', '.tbtn.record-toggle', '.tbtn.record-options-all']) assert.ok(tight.slice(0, 2).join('\n').includes(part), part);
  for (const part of ['.transport-hold-tbtn:last-child', 'display-locators', '.display-locators-empty', 'display-tempo', 'display-signature', '.brand']) assert.ok(tight.slice(2).join('\n').includes(part), part);
  assert.doesNotMatch(all, /transport-record|session/);
  // The second step's rules are the first step's and more: [data-tight] matches both.
  assert.ok(tight.slice(0, 2).every((line) => line.includes('.topbar[data-tight] ')));
  assert.ok(tight.slice(2).every((line) => line.includes('.topbar[data-tight="2"] ')));
});

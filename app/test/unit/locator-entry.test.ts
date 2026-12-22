// A typed locator (m5c-ui-transport; UI redesign 3.1, "Locators and cycle";
// 11.1): a click on a locator value opens a field that reads bar.beat (the
// display's form, 9.1) or bar.beat.sixteenth.tick (the info line's, 9.1.1.0),
// and Enter sets that locator through setLeft / setRight, so the range sent is
// one the engine takes (0 <= left < right <= 2^42) or nothing. Garbage, a
// position outside the bar's beats or sixteenths, and a left locator at or
// after the right one give null: the field is marked invalid and sends nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { TempoPoint } from '../../src/renderer/model/document';
import { editLocator, locatorPosition, parseLocator, setLeft, setRight, type LocatorRange } from '../../src/renderer/timeline/locators';

const RATE = 48000;
const TEMPO: TempoPoint[] = [];
// 120 BPM at 48 kHz: a bar is 96000 frames, a beat 24000, a sixteenth 6000, a tick 6000 / 480 = 12.5.
const BAR = 96000n;
const RANGE: LocatorRange = { left: 8n * BAR, right: 12n * BAR };

test('bar.beat and bar.beat.sixteenth.tick set the left or the right locator through setLeft and setRight', () => {
  assert.deepEqual(parseLocator('9.1', 'left', RANGE, TEMPO, RATE), setLeft(RANGE, 8n * BAR));
  assert.deepEqual(parseLocator('9.1.1.0', 'left', RANGE, TEMPO, RATE), { left: 8n * BAR, right: 12n * BAR });
  assert.deepEqual(parseLocator('5.3', 'left', RANGE, TEMPO, RATE), { left: 4n * BAR + 2n * 24000n, right: 12n * BAR });
  assert.deepEqual(parseLocator('5.3.2.0', 'left', RANGE, TEMPO, RATE), { left: 4n * BAR + 2n * 24000n + 6000n, right: 12n * BAR });
  assert.deepEqual(parseLocator('17.1', 'right', RANGE, TEMPO, RATE), setRight(RANGE, 16n * BAR));
  assert.deepEqual(parseLocator(' 17 ', 'right', RANGE, TEMPO, RATE), { left: 8n * BAR, right: 16n * BAR });
  // Without locators the right one gives the range from the start (setRight's rule); the left one gives nothing.
  assert.deepEqual(parseLocator('3.1', 'right', null, TEMPO, RATE), { left: 0n, right: 2n * BAR });
  assert.equal(parseLocator('3.1', 'left', null, TEMPO, RATE), null);
});

test('the tempo map turns bars into frames', () => {
  const tempo: TempoPoint[] = [
    { ticks: '0', milliBpm: 120000 },
    { ticks: String(2 * 7680), milliBpm: 60000 },
  ];
  // Bar 3 starts at 192000; at 60 BPM a bar is 192000 frames, so bar 5 at 576000.
  assert.deepEqual(parseLocator('5.1', 'left', { left: 0n, right: 10n * BAR }, tempo, RATE), { left: 576000n, right: 10n * BAR });
});

test('garbage, an impossible beat or sixteenth, and a left locator at or after the right one give null', () => {
  for (const text of ['', 'abc', '9.', '.1', '9..1', '9,1', '0.1', '9.0', '9.5', '9.1.5.0', '9.1.0.0', '9.1.1.480', '-1.1', '1.1.1.1.1', '9.1x']) {
    assert.equal(parseLocator(text, 'left', RANGE, TEMPO, RATE), null, JSON.stringify(text));
    assert.equal(parseLocator(text, 'right', RANGE, TEMPO, RATE), null, JSON.stringify(text));
  }
  // The left locator on the right one, or after it; the right one on the left one, or before it.
  assert.equal(parseLocator('13.1', 'left', RANGE, TEMPO, RATE), null);
  assert.equal(parseLocator('20.1', 'left', RANGE, TEMPO, RATE), null);
  assert.equal(parseLocator('9.1', 'right', RANGE, TEMPO, RATE), null);
  assert.equal(parseLocator('2.1', 'right', RANGE, TEMPO, RATE), null);
  // The right locator at the very start has nothing before it.
  assert.equal(parseLocator('1.1', 'right', null, TEMPO, RATE), null);
});

test('a locator reads bar.beat.sixteenth.tick in its cell and its field, so a typed 9.1.3.240 shows as typed', () => {
  assert.equal(locatorPosition(8n * BAR, TEMPO, RATE), '9.1.1.0');
  assert.equal(locatorPosition(12n * BAR, TEMPO, RATE), '13.1.1.0');
  const typed = parseLocator('9.1.3.240', 'left', RANGE, TEMPO, RATE)!;
  assert.equal(locatorPosition(typed.left, TEMPO, RATE), '9.1.3.240');
  assert.equal(locatorPosition(0n, TEMPO, RATE), '1.1.1.0');
});

test('Enter on the text the field opened with sends nothing, also for a locator off the tick grid', () => {
  // 8 bars and 7 frames: not on a tick (12.5 frames each), shown as 9.1.1.1.
  const off: LocatorRange = { left: 8n * BAR + 7n, right: 12n * BAR };
  const shown = locatorPosition(off.left, TEMPO, RATE);
  assert.equal(shown, '9.1.1.1');
  assert.equal(editLocator(shown, shown, 'left', off, TEMPO, RATE), 'unchanged');
  assert.equal(editLocator(` ${shown} `, shown, 'left', off, TEMPO, RATE), 'unchanged');
  // Another text is parsed as before.
  assert.deepEqual(editLocator('5.1', shown, 'left', off, TEMPO, RATE), { left: 4n * BAR, right: 12n * BAR });
  assert.equal(editLocator('x', shown, 'left', off, TEMPO, RATE), null);
});

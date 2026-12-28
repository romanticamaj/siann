// The level bars (m5c-ui-io-names; UX review audio-setup/report.md, the .lvl
// of modules 2, 3 and 5): one animation frame loop over the meter store
// writes each shown bar's width, its hold tick and its dB figure straight to
// the DOM. React renders the bars once and never hears a level: the writer
// takes elements and refs, the loop runs only while a bar is shown, and a ref
// the legend does not hold reads as an idle bar.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FLOOR_DB } from '../../src/renderer/mixer/peak-hold';
import { milliDbToPosition } from '../../src/renderer/mixer/taper';
import type { MeterReading } from '../../src/renderer/model/meter-store';
import { LevelBars, levelFigure, levelFraction, type LevelElement } from '../../src/renderer/shell/level-bars';

class Frames {
  next: Array<(time: number) => void> = [];
  cancelled = 0;
  request = (callback: (time: number) => void) => {
    this.next.push(callback);
    return this.next.length;
  };
  cancel = () => {
    this.cancelled += 1;
    this.next = [];
  };
  run(time: number) {
    const due = this.next;
    this.next = [];
    for (const fn of due) fn(time);
  }
}

const reading = (l: number, r: number, hold = l): MeterReading => ({ peak: 0, rms: 0, level: Math.max(l, r), hold, channels: [{ level: l, hold }, { level: r, hold: r }], max: 0, clip: false });

class Meters {
  values = new Map<string, MeterReading>();
  advanced: number[] = [];
  sync = () => true;
  advance = (dt: number) => void this.advanced.push(dt);
  read = (ref: string) => this.values.get(ref) ?? null;
}

const el = (): LevelElement & { classes: Set<string> } => {
  const classes = new Set<string>();
  return { style: { width: '', left: '' }, textContent: '', classes, classList: { toggle: (name: string, on?: boolean) => (on ? classes.add(name) : classes.delete(name), !!on) } };
};

test('the fraction is the strip meter\'s scale; the figure a whole dB, -inf for silence', () => {
  assert.equal(levelFraction(FLOOR_DB), 0);
  assert.equal(levelFraction(-Infinity), 0);
  assert.equal(levelFraction(-14), milliDbToPosition(-14000));
  assert.equal(levelFigure(-14.4), '-14');
  assert.equal(levelFigure(-0.4), '0');
  assert.equal(levelFigure(FLOOR_DB), '-inf');
});

test('each frame writes the width of each channel\'s bar, the hold tick and the figure; no frame runs without a bar', () => {
  const frames = new Frames();
  const meters = new Meters();
  const bars = new LevelBars(meters, frames);
  assert.equal(frames.next.length, 0, 'no loop before a bar is shown');
  const root = el();
  const left = el();
  const right = el();
  const hold = el();
  const figure = el();
  const remove = bars.add({ ref: 'master', root, bars: [left, right], hold, figure });
  assert.equal(frames.next.length, 1);
  meters.values.set('master', reading(-14, -30, -10));
  frames.run(1000);
  frames.run(1016);
  assert.equal(left.style.width, `${(levelFraction(-14) * 100).toFixed(1)}%`);
  assert.equal(right.style.width, `${(levelFraction(-30) * 100).toFixed(1)}%`);
  assert.equal(hold.style.left, `${(levelFraction(-10) * 100).toFixed(1)}%`);
  assert.equal(figure.textContent, '-10');
  assert.equal(root.classes.has('idle'), false);
  assert.ok(meters.advanced.length >= 1);
  // A ref the legend does not hold: an idle bar.
  meters.values.delete('master');
  frames.run(1032);
  assert.equal(root.classes.has('idle'), true);
  assert.equal(figure.textContent, '-inf');
  remove();
  assert.equal(frames.next.length, 0, 'the loop stops with the last bar');
  frames.run(1048);
  assert.equal(frames.next.length, 0);
});

test('the ballistics advance by the whole time between two frames, a late frame included', () => {
  const frames = new Frames();
  const meters = new Meters();
  const bars = new LevelBars(meters, frames);
  bars.add({ ref: 'master', root: el(), bars: [el()] });
  frames.run(1000);
  frames.run(1016);
  // The next frame comes four seconds later (a loaded machine, a long task).
  frames.run(5016);
  assert.deepEqual(meters.advanced, [0, 0.016, 4]);
});

test('one loop for every bar shown; a mono bar writes both channels\' louder level', () => {
  const frames = new Frames();
  const meters = new Meters();
  const bars = new LevelBars(meters, frames);
  const a = el();
  const b = el();
  const offA = bars.add({ ref: 'input:trk_a', root: el(), bars: [a] });
  const offB = bars.add({ ref: 'device_input:0', root: el(), bars: [b] });
  assert.equal(frames.next.length, 1, 'one request for both');
  meters.values.set('input:trk_a', reading(-40, -6));
  frames.run(1000);
  assert.equal(a.style.width, `${(levelFraction(-6) * 100).toFixed(1)}%`);
  offA();
  assert.equal(frames.next.length, 1, 'still running for the other');
  offB();
  assert.equal(frames.next.length, 0);
});

test('a bar taken off the loop is left idle: no figure, no width, no tick (a disarmed track, another track selected)', () => {
  const frames = new Frames();
  const meters = new Meters();
  const bars = new LevelBars(meters, frames);
  const root = el();
  const bar = el();
  const hold = el();
  const figure = el();
  meters.values.set('input:trk_a', reading(-12, -12, -12));
  const remove = bars.add({ ref: 'input:trk_a', root, bars: [bar], hold, figure });
  frames.run(1000);
  assert.equal(figure.textContent, '-12');
  assert.notEqual(bar.style.width, '0.0%');
  remove();
  assert.equal(root.classes.has('idle'), true);
  assert.equal(figure.textContent, '', 'the figure is cleared');
  assert.equal(bar.style.width, '0.0%');
  assert.equal(hold.style.visibility, 'hidden');
});

test('a pair of mono entries (a linked input, a stereo option): each bar reads its own channel\'s entry; the second alone still shows', () => {
  // protocol-engine-v0.md, engine.input_meters: device_input:<n> is one mono entry per channel.
  const mono = (db: number) => reading(db, db, db);
  const frames = new Frames();
  const meters = new Meters();
  const bars = new LevelBars(meters, frames);
  const root = el();
  const left = el();
  const right = el();
  bars.add({ ref: 'device_input:2', pair: 'device_input:3', root, bars: [left, right] });
  meters.values.set('device_input:2', mono(-14));
  meters.values.set('device_input:3', mono(-30));
  frames.run(1000);
  assert.equal(left.style.width, `${(levelFraction(-14) * 100).toFixed(1)}%`);
  assert.equal(right.style.width, `${(levelFraction(-30) * 100).toFixed(1)}%`);
  // A signal on the second channel alone.
  meters.values.set('device_input:2', mono(FLOOR_DB));
  meters.values.set('device_input:3', mono(-6));
  frames.run(1016);
  assert.equal(left.style.width, '0.0%');
  assert.equal(right.style.width, `${(levelFraction(-6) * 100).toFixed(1)}%`);
  assert.equal(root.classes.has('idle'), false);
  // Only the second metered: the first bar is empty, the pair is not idle.
  meters.values.delete('device_input:2');
  frames.run(1032);
  assert.equal(left.style.width, '0.0%');
  assert.equal(right.style.width, `${(levelFraction(-6) * 100).toFixed(1)}%`);
  assert.equal(root.classes.has('idle'), false);
  meters.values.delete('device_input:3');
  frames.run(1048);
  assert.equal(root.classes.has('idle'), true);
});

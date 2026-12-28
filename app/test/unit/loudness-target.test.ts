// The loudness target (m5c-ui-media-meter; UI redesign 11.1, "The Meter tab"
// (f); the mix-ai mockup's meter, lu()): the short-term bar and the target's
// line on -30 to 0 LUFS, and the line under the target comparing the
// integrated value: above the target in the warning colour with the
// difference in LU, at or below it in the hint colour, blank with no value.
// Written from the animation frame (MixerMeters), never through React.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { deltaLine, lufsPercent, writeLoudnessTarget, type LoudnessTargetElements } from '../../src/renderer/model/loudness-target';

const en = translator('en');

test('the bar and the target line sit on -30 to 0 LUFS, clamped', () => {
  // The mockup's (t + 30) / 30.
  assert.equal(lufsPercent(-14), '53.3%');
  assert.equal(lufsPercent(-16), '46.7%');
  assert.equal(lufsPercent(-23), '23.3%');
  assert.equal(lufsPercent(-30), '0.0%');
  assert.equal(lufsPercent(0), '100.0%');
  assert.equal(lufsPercent(-45), '0.0%');
  assert.equal(lufsPercent(3), '100.0%');
  assert.equal(lufsPercent(-Infinity), '0.0%');
  assert.equal(lufsPercent(Number.NaN), '0.0%');
});

test('the line: over, at or under the target, and blank without a value', () => {
  assert.deepEqual(deltaLine(-13.1, -14, en), { text: 'Integrated is 0.9 LU above the target', over: true });
  assert.deepEqual(deltaLine(-14.3, -14, en), { text: 'Integrated meets the target', over: false });
  assert.deepEqual(deltaLine(-20, -14, en), { text: 'Integrated is 6.0 LU below the target', over: false });
  assert.deepEqual(deltaLine(-Infinity, -14, en), { text: '', over: false });
  assert.deepEqual(deltaLine(Number.NaN, -23, en), { text: '', over: false });
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) assert.match(deltaLine(-13.1, -14, translator(locale)).text, /0\.9 LU/, locale);
});

test('writing touches an element only when its value changed', () => {
  const writes: string[] = [];
  const el = (name: string) => ({
    style: {
      set width(v: string) {
        writes.push(`${name}.width=${v}`);
      },
      set left(v: string) {
        writes.push(`${name}.left=${v}`);
      },
    },
    set textContent(v: string) {
      writes.push(`${name}.text=${v}`);
    },
    classList: { toggle: (cls: string, on?: boolean) => (writes.push(`${name}.${cls}=${String(on)}`), true) },
  });
  const targets = { bar: el('bar'), line: el('line'), delta: el('delta') } as unknown as LoudnessTargetElements;
  const shown = {};
  writeLoudnessTarget(targets, { shortTerm: -12.2, integrated: -13.1 }, -14, en, shown);
  assert.deepEqual(writes, ['bar.width=59.3%', 'line.left=53.3%', 'delta.text=Integrated is 0.9 LU above the target', 'delta.over=true']);
  writes.length = 0;
  writeLoudnessTarget(targets, { shortTerm: -12.2, integrated: -13.1 }, -14, en, shown);
  assert.deepEqual(writes, [], 'nothing changed');
  writeLoudnessTarget(targets, { shortTerm: -12.2, integrated: -13.1 }, -23, en, shown);
  assert.deepEqual(writes, ['line.left=23.3%', 'delta.text=Integrated is 9.9 LU above the target']);
});

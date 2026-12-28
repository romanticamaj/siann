// The drag tooltip's move in words (m5c-ui-clips-automation; UI redesign
// 11.1, "The drag tooltip and a muted clip"): its non-zero bars, beats and
// sixteenths and the direction, "about" when less than a sixteenth is left
// over, nothing for no move; counted in ticks through the tempo map, so a move
// across a tempo change still reads in the music's own units. At 120 BPM and
// 48 kHz a beat is 24 000 frames, a sixteenth 6 000, a bar 96 000.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { TempoPoint } from '../../src/renderer/model/document';
import { dragTip, dragWords } from '../../src/renderer/timeline/drag-words';

const RATE = 48_000;
const FLAT: readonly TempoPoint[] = [{ ticks: '0', milliBpm: 120_000 }];
const en = translator('en');
const hant = translator('zh-Hant');
const hans = translator('zh-Hans');
const BEAT = 24_000;
const SIXTEENTH = 6_000;
const BAR = 96_000;

const words = (from: number, to: number, t = en, tempo = FLAT) => dragWords(BigInt(from), BigInt(to), tempo, RATE, t);

test('bars, beats and sixteenths that are not zero, and the direction', () => {
  assert.equal(words(0, BEAT), '1 beat later');
  assert.equal(words(BAR * 3, BAR * 3 - 2 * BAR - BEAT), '2 bars 1 beat earlier');
  assert.equal(words(BEAT, BEAT + 2 * BEAT + 3 * SIXTEENTH), '2 beats 3 sixteenths later');
  assert.equal(words(0, BAR + SIXTEENTH), '1 bar 1 sixteenth later');
  assert.equal(words(0, 5 * BAR), '5 bars later');
});

test('"about" when less than a sixteenth is left over; nothing for no move', () => {
  assert.equal(words(0, BEAT + 100), 'about 1 beat later');
  assert.equal(words(BEAT, 100), 'about 3 sixteenths earlier');
  assert.equal(words(0, 0), null);
  assert.equal(words(500, 500), null);
  // Less than a sixteenth in all: said as such, with its direction.
  assert.equal(words(0, 300), 'less than a sixteenth later');
});

test('across a tempo change the words count the music, not the frames', () => {
  // 120 BPM to bar 2, then 60 BPM: a beat after bar 2 is 48 000 frames.
  const change: readonly TempoPoint[] = [
    { ticks: '0', milliBpm: 120_000 },
    { ticks: String(4 * 1920), milliBpm: 60_000 },
  ];
  assert.equal(words(BAR - BEAT, BAR + 48_000, en, change), '2 beats later');
  assert.equal(words(BAR + 48_000, BAR - BEAT, en, change), '2 beats earlier');
});

test('in Traditional and Simplified Chinese', () => {
  assert.equal(words(0, BEAT, hant), '往後 1 拍');
  assert.equal(words(BAR * 3, BAR - BEAT, hant), '往前 2 小節 1 拍');
  assert.equal(words(0, BEAT + 100, hant), '往後約 1 拍');
  assert.equal(words(0, 2 * SIXTEENTH, hant), '往後 2 個十六分音符');
  assert.equal(words(0, BEAT, hans), '往后 1 拍');
  assert.equal(words(BAR * 3, BAR - BEAT, hans), '往前 2 小节 1 拍');
  assert.equal(words(0, BEAT + 100, hans), '往后约 1 拍');
});

// Fix round 1 of m5c-ui-clips-automation: the tooltip's first line is the
// position alone (3.1's format); the words take the place of the tick delta,
// which no line carries any longer.
test('the drag tooltip of a clip: the position on its first line, the move in words, no tick delta', () => {
  const tip = dragTip(BigInt(0), BigInt(BEAT), FLAT, RATE, en);
  assert.deepEqual(tip, { line: '1.2.000', words: '1 beat later' });
  assert.doesNotMatch(tip.line, /[+-]\d/, 'no delta on the first line');
  assert.deepEqual(dragTip(BigInt(BAR), BigInt(BAR), FLAT, RATE, hant), { line: '2.1.000', words: null });
  assert.deepEqual(dragTip(BigInt(BAR), BigInt(BAR - BEAT), FLAT, RATE, hant), { line: '1.4.000', words: '往前 1 拍' });
});

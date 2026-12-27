// The locators in the ruler's upper half (m5-ui-loop-click; UI redesign spec
// 3.2, "Ruler" and "Setting one locator"): the band's geometry at a view, what
// a pointer in the upper half is over, and the range each gesture or key
// ends in. Every function returns the range to send as session.set_locators,
// or null when nothing is to be sent: the renderer never sends a pair the
// engine refuses (`invalid_locators`: 0 <= left < right <= 2^42,
// docs/schemas/protocol-engine-v0.md), and never one it already has.
//
// - With no locators, setting the right locator gives the range from 0 to that
//   position; setting the left one gives nothing (there is no right end).
// - Drawing a range of zero length gives nothing; moving keeps the length and
//   stops at 0 (and at 2^42); dragging an end stops one grid step (one pixel
//   with snap off: the grid's `minGap`) before the other end.
// - P takes the selection's span; no selection gives nothing.
//
// The band's height comes from RULER_UPPER, the one ruler constant
// (geometry.ts), never from a literal. Positions are BigInt frames.
// Framework-free.

import type { TempoPoint } from '../model/document';
import { RULER_UPPER, frameToX, xToFrame, type Viewport } from './geometry';
import { TOKENS } from '../tokens';
import { TICKS_PER_BAR, TICKS_PER_QUARTER, TICKS_PER_SIXTEENTH, formatPosition, framesToTicks, ticksToFrames } from './musical-time';
import type { Snapper } from './snap';

export interface LocatorRange {
  readonly left: bigint;
  readonly right: bigint;
}

// The engine's upper bound for a locator (protocol-engine-v0.md).
export const MAX_LOCATOR = 2n ** 42n;

// The band in the upper half, as the mockup draws it: from the left to the
// right locator, BAND_TOP below the ruler's top, ending BAND_BOTTOM_GAP above
// the half's bottom edge, with a top line and the L and R flags. The values
// are the tokens.css --locator-* tokens (tokens.ts), the mockup's draw().
const px = (name: keyof typeof TOKENS): number => Number.parseFloat(TOKENS[name]);
export const BAND_TOP = px('locator-band-top');
export const BAND_BOTTOM_GAP = px('locator-band-gap');
export const BAND_LINE = px('locator-band-line');
export const FLAG_W = px('locator-flag-w');
// The L and R labels: this far inside the band's ends.
export const LABEL_INSET = px('locator-label-inset');
// A press this close to an end (inside the band or out) takes that end.
export const END_HIT_PX = px('locator-end-hit');

export interface BandRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

// What the snap of a locator gesture does: where a frame lands, and the least
// gap an end keeps from the other (one grid step there; one pixel's frames
// with snap off).
export interface LocatorGrid {
  readonly snap: Snapper;
  minGap(at: bigint): bigint;
}

// The band's rectangle at this view, or null without locators.
export function bandRect(range: LocatorRange | null, view: Viewport): BandRect | null {
  if (!range) return null;
  const x = frameToX(range.left, view);
  return { x, y: BAND_TOP, width: frameToX(range.right, view) - x, height: RULER_UPPER - BAND_TOP - BAND_BOTTOM_GAP };
}

export type LocatorHit = 'left' | 'right' | 'body' | 'outside';

// What a point of the upper half is over: an end (within END_HIT_PX; the
// nearer one when the band is narrower than both zones), the band's body, or
// nothing. Below the upper half, and without locators, it is outside.
export function locatorHit(range: LocatorRange | null, view: Viewport, x: number, y: number): LocatorHit {
  if (!range || y < 0 || y >= RULER_UPPER) return 'outside';
  const x0 = frameToX(range.left, view);
  const x1 = frameToX(range.right, view);
  const toLeft = Math.abs(x - x0);
  const toRight = Math.abs(x - x1);
  if (toLeft <= END_HIT_PX || toRight <= END_HIT_PX) return toLeft <= toRight ? 'left' : 'right';
  if (x > x0 && x < x1) return 'body';
  return 'outside';
}

// The frame under x, never before the timeline's start.
export function frameAt(x: number, view: Viewport): bigint {
  const frame = xToFrame(x, view);
  return frame < 0n ? 0n : frame;
}

function valid(range: LocatorRange): boolean {
  return range.left >= 0n && range.left < range.right && range.right <= MAX_LOCATOR;
}

function checked(range: LocatorRange): LocatorRange | null {
  return valid(range) ? range : null;
}

const clampFrame = (frame: bigint): bigint => (frame < 0n ? 0n : frame > MAX_LOCATOR ? MAX_LOCATOR : frame);

// A drag in the empty upper half from one frame to another: the range between
// them, both snapped; zero length gives nothing.
export function drawRange(from: bigint, to: bigint, grid: LocatorGrid): LocatorRange | null {
  const a = grid.snap(clampFrame(from));
  const b = grid.snap(clampFrame(to));
  return checked(a <= b ? { left: a, right: b } : { left: b, right: a });
}

// The band dragged by `delta` frames: the length kept, the left end snapped,
// stopped at 0 and at 2^42.
export function moveRange(range: LocatorRange, delta: bigint, grid: LocatorGrid): LocatorRange | null {
  const length = range.right - range.left;
  let left = grid.snap(clampFrame(range.left + delta));
  if (left < 0n) left = 0n;
  if (left + length > MAX_LOCATOR) left = MAX_LOCATOR - length;
  return checked({ left, right: left + length });
}

// One end dragged to a frame: snapped, and stopped one grid step (minGap)
// before the other end.
export function dragEnd(range: LocatorRange, end: 'left' | 'right', frame: bigint, grid: LocatorGrid): LocatorRange | null {
  const target = grid.snap(clampFrame(frame));
  if (end === 'left') {
    const limit = range.right - grid.minGap(range.right);
    return checked({ left: target > limit ? limit : target, right: range.right });
  }
  const limit = range.left + grid.minGap(range.left);
  return checked({ left: range.left, right: target < limit ? limit : target });
}

// Ctrl-click, Ctrl+Num 1: the left locator at a position. Without locators
// there is no right end to pair it with.
export function setLeft(range: LocatorRange | null, at: bigint): LocatorRange | null {
  if (!range) return null;
  return checked({ left: at, right: range.right });
}

// Alt-click, Ctrl+Num 2: the right locator at a position; without locators
// the range from 0 to it.
export function setRight(range: LocatorRange | null, at: bigint): LocatorRange | null {
  return checked({ left: range ? range.left : 0n, right: at });
}

// P: the selection's span (selection.ts's selectionSpan), or nothing.
export function fromSelection(span: { readonly start: bigint; readonly end: bigint } | null): LocatorRange | null {
  return span ? checked({ left: span.start, right: span.end }) : null;
}

export function sameRange(a: LocatorRange | null, b: LocatorRange | null): boolean {
  return a === b || (a !== null && b !== null && a.left === b.left && a.right === b.right);
}

// A position as the locator display reads it: bar.beat, 1-based, 4/4 (spec 3.0, E-10).
export function barBeat(frame: bigint, tempo: readonly TempoPoint[], sampleRate: number): string {
  const ticks = Math.max(0, Math.round(framesToTicks(Number(frame), tempo, sampleRate)));
  const bar = Math.floor(ticks / TICKS_PER_BAR) + 1;
  const beat = Math.floor((ticks % TICKS_PER_BAR) / TICKS_PER_QUARTER) + 1;
  return `${bar}.${beat}`;
}

// A locator whole, as the top bar's locator field opens with it and its
// tooltip names it (m5c-ui-transport; transport-a): bar.beat.sixteenth.tick,
// the info line's and the record line's form (9.1.1.0), so a typed 9.1.3.240
// shows as typed. The cell itself reads barBeat (UI redesign 11.1).
export function locatorPosition(frame: bigint, tempo: readonly TempoPoint[], sampleRate: number): string {
  return formatPosition(Math.max(0, Math.round(framesToTicks(Number(frame), tempo, sampleRate))));
}

// The locator display: "9.1 – 13.1" (left – right, in bars and beats).
export const RANGE_DASH = ' \u2013 ';

export function formatLocators(range: LocatorRange, tempo: readonly TempoPoint[], sampleRate: number): string {
  return `${barBeat(range.left, tempo, sampleRate)}${RANGE_DASH}${barBeat(range.right, tempo, sampleRate)}`;
}

// The document's locators entity as a range (decimal strings to BigInt), or null.
export function rangeOf(entity: { readonly left: string; readonly right: string } | null | undefined): LocatorRange | null {
  if (!entity || !/^\d+$/.test(entity.left) || !/^\d+$/.test(entity.right)) return null;
  return { left: BigInt(entity.left), right: BigInt(entity.right) };
}

// A locator typed in the top bar (m5c-ui-transport; UI redesign 3.1, the
// Locators row): bar, bar.beat, bar.beat.sixteenth or bar.beat.sixteenth.tick,
// 1-based like the display and the info line (beat 1 to 4 in 4/4, sixteenth
// 1 to 4, tick 0 to 479), turned into frames through the tempo map and set
// through setLeft or setRight. Anything else, and a pair the engine refuses
// (the left locator at or after the right one), gives null: the field is
// marked and nothing is sent.
const LOCATOR_TEXT = /^(\d+)(?:\.(\d+)(?:\.(\d+)(?:\.(\d+))?)?)?$/;

// Enter in a locator's field: the text it opened with (`shown`) sends nothing
// ('unchanged'), so a locator off the tick grid, which reads rounded, does not
// move when nothing was typed; any other text is parseLocator's.
export function editLocator(text: string, shown: string, which: 'left' | 'right', range: LocatorRange | null, tempo: readonly TempoPoint[], sampleRate: number): LocatorRange | null | 'unchanged' {
  if (text.trim() === shown) return 'unchanged';
  return parseLocator(text, which, range, tempo, sampleRate);
}

export function parseLocator(text: string, which: 'left' | 'right', range: LocatorRange | null, tempo: readonly TempoPoint[], sampleRate: number): LocatorRange | null {
  const match = LOCATOR_TEXT.exec(text.trim());
  if (!match) return null;
  const bar = Number(match[1]);
  const beat = match[2] === undefined ? 1 : Number(match[2]);
  const sixteenth = match[3] === undefined ? 1 : Number(match[3]);
  const tick = match[4] === undefined ? 0 : Number(match[4]);
  const beatsPerBar = TICKS_PER_BAR / TICKS_PER_QUARTER;
  const sixteenthsPerBeat = TICKS_PER_QUARTER / TICKS_PER_SIXTEENTH;
  if (bar < 1 || beat < 1 || beat > beatsPerBar || sixteenth < 1 || sixteenth > sixteenthsPerBeat || tick >= TICKS_PER_SIXTEENTH) return null;
  const ticks = (bar - 1) * TICKS_PER_BAR + (beat - 1) * TICKS_PER_QUARTER + (sixteenth - 1) * TICKS_PER_SIXTEENTH + tick;
  if (!Number.isSafeInteger(ticks)) return null;
  const at = BigInt(ticksToFrames(ticks, tempo, sampleRate));
  return which === 'left' ? setLeft(range, at) : setRight(range, at);
}

// The band's text (m5c-ui-toolbar-ruler; UI redesign 11.1, "The ruler's
// text"; ruler-markers' locband): "L 9.1" at its left, "13.1 R" at its right
// and the catalog's word for cycle in the middle while cycle is on, each part
// LABEL_INSET from the ends and from the next. Too narrow for all three, the
// word goes first, then the positions, leaving L and R.
export interface BandText {
  readonly left: string;
  readonly middle: string;
  readonly right: string;
}

export function bandText(
  range: { readonly left: bigint; readonly right: bigint },
  tempo: readonly TempoPoint[],
  sampleRate: number,
  cycle: boolean,
  word: string,
  width: number,
  measure: (text: string) => number,
): BandText {
  const left = `L ${barBeat(range.left, tempo, sampleRate)}`;
  const right = `${barBeat(range.right, tempo, sampleRate)} R`;
  const plain = measure(left) + measure(right) + 3 * LABEL_INSET;
  if (cycle && word && plain + measure(word) + LABEL_INSET <= width) return { left, middle: word, right };
  if (plain <= width) return { left, middle: '', right };
  return { left: 'L', middle: '', right: 'R' };
}

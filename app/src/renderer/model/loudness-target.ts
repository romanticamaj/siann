// The Meter tab's loudness target (m5c-ui-media-meter; UI redesign 11.1, "The
// Meter tab"; the mix-ai mockup's meter section): the short-term bar and the
// target line on a -30 to 0 LUFS scale, and the line saying how far the
// integrated loudness is from the target (within 0.5 LU it meets it). The
// values arrive every frame, so they are written into the elements directly
// (only when changed), never through React state.

import type { T } from '../i18n/t';

const FLOOR = -30;

// Where a LUFS value sits on the -30 to 0 scale, as a CSS percentage.
export function lufsPercent(value: number): string {
  if (!Number.isFinite(value)) return '0.0%';
  const fraction = Math.min(1, Math.max(0, (value - FLOOR) / -FLOOR));
  return `${(fraction * 100).toFixed(1)}%`;
}

const MEETS = 0.5;

export function deltaLine(integrated: number, target: number, t: T): { text: string; over: boolean } {
  if (!Number.isFinite(integrated)) return { text: '', over: false };
  const delta = integrated - target;
  if (Math.abs(delta) <= MEETS) return { text: t('meter.deltaAt'), over: false };
  const lu = Math.abs(delta).toFixed(1);
  return delta > 0 ? { text: t('meter.deltaOver', { lu }), over: true } : { text: t('meter.deltaUnder', { lu }), over: false };
}

interface Styled {
  readonly style: { width: string; left: string };
}

export interface LoudnessTargetElements {
  readonly bar: Styled;
  readonly line: Styled;
  readonly delta: { textContent: string | null; readonly classList: { toggle(name: string, force?: boolean): boolean } };
}

// What was last written (kept by the caller).
export interface LoudnessTargetShown {
  bar?: string;
  line?: string;
  text?: string;
  over?: boolean;
}

export function writeLoudnessTarget(
  targets: LoudnessTargetElements,
  values: { readonly shortTerm: number; readonly integrated: number },
  target: number,
  t: T,
  shown: LoudnessTargetShown,
): void {
  const bar = lufsPercent(values.shortTerm);
  if (shown.bar !== bar) {
    targets.bar.style.width = bar;
    shown.bar = bar;
  }
  const line = lufsPercent(target);
  if (shown.line !== line) {
    targets.line.style.left = line;
    shown.line = line;
  }
  const delta = deltaLine(values.integrated, target, t);
  if (shown.text !== delta.text) {
    targets.delta.textContent = delta.text;
    shown.text = delta.text;
  }
  if (shown.over !== delta.over) {
    targets.delta.classList.toggle('over', delta.over);
    shown.over = delta.over;
  }
}

// The values the target compares, read from the loudness store.
export function targetValues(source: { read(field: 'shortTerm' | 'integrated'): number } | null): { shortTerm: number; integrated: number } {
  return source ? { shortTerm: source.read('shortTerm'), integrated: source.read('integrated') } : { shortTerm: -Infinity, integrated: -Infinity };
}

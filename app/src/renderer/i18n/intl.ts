// The grammar the catalogs cannot hold as plain strings (UI redesign spec
// 6.2): plurals through Intl.PluralRules (English has them, Chinese does not)
// and relative times through Intl.RelativeTimeFormat. Both take the locale
// explicitly, and the time helper takes "now" so tests can pin it.

import { htmlLang, type Locale } from './locale';
import { translator } from './t';

export type PluralForms = { readonly other: string } & Partial<Record<Intl.LDMLPluralRule, string>>;

export function plural(locale: Locale, count: number, forms: PluralForms): string {
  const category = new Intl.PluralRules(htmlLang(locale)).select(count);
  return forms[category] ?? forms.other;
}

const UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ['second', 60],
  ['minute', 60],
  ['hour', 24],
  ['day', Number.POSITIVE_INFINITY],
];

// "30 seconds ago", "5 分鐘前": the largest unit below its next one.
export function relativeTime(thenMs: number, nowMs: number, locale: Locale): string {
  let value = (thenMs - nowMs) / 1000;
  let unit: Intl.RelativeTimeFormatUnit = 'second';
  for (const [name, next] of UNITS) {
    unit = name;
    if (Math.abs(value) < next) break;
    value /= next;
  }
  const rounded = Math.round(value);
  return new Intl.RelativeTimeFormat(htmlLang(locale), { numeric: 'auto' }).format(rounded === 0 ? 0 : rounded, unit);
}

// When a recent project was last opened (m5c-ui-start-projects; UI redesign
// 11.1): "Today 14:32", "Yesterday 21:05" (a 24-hour clock in every locale),
// the weekday and the numeric date within the last 6 days, the numeric date
// in the same year, the date with its year otherwise; `full` for the
// tooltip, `datetime` for <time>, `time` the hour alone and `today` for the
// project menu's saved line. Days are calendar days in `timeZone` (the
// system's when absent). Null for an entry without a time.
export interface RecentTime {
  readonly text: string;
  readonly full: string;
  readonly datetime: string;
  readonly time: string;
  readonly today: boolean;
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 6;

function calendarDay(date: Date, timeZone: string | undefined): { year: number; serial: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const year = part('year');
  return { year, serial: Date.UTC(year, part('month') - 1, part('day')) / DAY_MS };
}

// The weekday and the numeric date: Intl's form in English ("Fri, 12/18");
// in Chinese the mockup's "12/18 週五", the date then the short weekday after
// a space (Intl writes "12/18（週五）").
function weekdayDate(at: Date, lang: string, locale: Locale, timeZone: string | undefined): string {
  if (locale === 'en') return new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'numeric', day: 'numeric', timeZone }).format(at);
  const date = new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric', timeZone }).format(at);
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone }).format(at);
  return `${date} ${weekday}`;
}

export function recentTime(iso: string | null, now: Date, locale: Locale, timeZone?: string): RecentTime | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const at = new Date(ms);
  const lang = htmlLang(locale);
  // Two digits each side of the colon in every locale ('en-GB' writes 00:05, never 12:05 AM).
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at);
  const then = calendarDay(at, timeZone);
  const today = calendarDay(now, timeZone);
  const days = today.serial - then.serial;
  const t = translator(locale);
  let text: string;
  if (days === 0) text = t('recent.today', { time });
  else if (days === 1) text = t('recent.yesterday', { time });
  else if (days > 1 && days <= WEEK_DAYS) text = weekdayDate(at, lang, locale, timeZone);
  else if (then.year === today.year) text = new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric', timeZone }).format(at);
  else text = new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone }).format(at);
  const full = new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeStyle: 'short', hourCycle: 'h23', timeZone }).format(at);
  return { text, full, datetime: at.toISOString(), time, today: days === 0 };
}

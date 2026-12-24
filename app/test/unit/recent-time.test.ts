// The time a recent project was last opened (m5c-ui-start-projects; UI
// redesign 11.1, the recent list): "Today 14:32", "Yesterday 21:05" (24-hour
// clock in every locale), the locale's weekday and numeric date within the
// last 6 days, the numeric date in the same year, the date with its year
// otherwise; the full date and time for the tooltip; nothing for an entry
// without a time. The day is the calendar day in the time zone given, and
// "now" is given too, so nothing here reads the clock. The expected words come
// from the catalogs and the hours from the fixed instants below.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { recentTime } from '../../src/renderer/i18n/intl';
import { htmlLang } from '../../src/renderer/i18n/locale';
import { translator } from '../../src/renderer/i18n/t';

const LOCALES = ['en', 'zh-Hant', 'zh-Hans'] as const;
const TAIPEI = 'Asia/Taipei';
// 20:00 on Thursday 24 December 2026 in Taipei (UTC+8, no daylight saving).
const NOW = new Date('2026-12-24T12:00:00.000Z');

test('today and yesterday by the calendar day in the time zone, with the hour on a 24-hour clock', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    // 14:32 in Taipei.
    assert.equal(recentTime('2026-12-24T06:32:00.000Z', NOW, locale, TAIPEI)!.text, t('recent.today', { time: '14:32' }), locale);
    // 21:05 on the 23rd in Taipei.
    assert.equal(recentTime('2026-12-23T13:05:00.000Z', NOW, locale, TAIPEI)!.text, t('recent.yesterday', { time: '21:05' }), locale);
    // 01:00 on the 24th in Taipei is 17:00 on the 23rd in UTC.
    assert.equal(recentTime('2026-12-23T17:00:00.000Z', NOW, locale, TAIPEI)!.text, t('recent.today', { time: '01:00' }), locale);
    assert.equal(recentTime('2026-12-23T17:00:00.000Z', NOW, locale, 'UTC')!.text, t('recent.yesterday', { time: '17:00' }), locale);
    // 00:05 is not 12:05 AM.
    assert.equal(recentTime('2026-12-23T16:05:00.000Z', NOW, locale, TAIPEI)!.text, t('recent.today', { time: '00:05' }), locale);
  }
  assert.equal(translator('en')('recent.today', { time: '14:32' }), 'Today 14:32');
  assert.equal(translator('zh-Hant')('recent.yesterday', { time: '21:05' }), '昨天 21:05');
});

test('within the last 6 days the weekday and the numeric date; the same year the numeric date; else with the year', () => {
  for (const locale of LOCALES) {
    const lang = htmlLang(locale);
    const weekday = new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: TAIPEI });
    const sameYear = new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric', timeZone: TAIPEI });
    const withYear = new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: TAIPEI });
    // Friday 18 December, 6 days before.
    const friday = new Date('2026-12-18T02:00:00.000Z');
    // English as Intl writes it; Chinese as the mockup does, the date then the weekday ("12/18 週五", not Intl's "12/18（週五）").
    const shortDay = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: TAIPEI }).format(friday);
    assert.equal(recentTime(friday.toISOString(), NOW, locale, TAIPEI)!.text, locale === 'en' ? weekday.format(friday) : `${sameYear.format(friday)} ${shortDay}`, locale);
    assert.ok(!recentTime(friday.toISOString(), NOW, locale, TAIPEI)!.text.includes('10:00'), 'no hour');
    // 7 days before: the numeric date.
    const seven = new Date('2026-12-17T02:00:00.000Z');
    assert.equal(recentTime(seven.toISOString(), NOW, locale, TAIPEI)!.text, sameYear.format(seven), locale);
    const january = new Date('2026-01-02T02:00:00.000Z');
    assert.equal(recentTime(january.toISOString(), NOW, locale, TAIPEI)!.text, sameYear.format(january), locale);
    // Another year.
    const last = new Date('2025-12-30T02:00:00.000Z');
    assert.equal(recentTime(last.toISOString(), NOW, locale, TAIPEI)!.text, withYear.format(last), locale);
    // A time ahead of now (a clock set back since): later today is today, another day its date.
    assert.equal(recentTime('2026-12-24T15:00:00.000Z', NOW, locale, TAIPEI)!.text, translator(locale)('recent.today', { time: '23:00' }), locale);
    const ahead = new Date('2026-12-27T02:00:00.000Z');
    assert.equal(recentTime(ahead.toISOString(), NOW, locale, TAIPEI)!.text, sameYear.format(ahead), locale);
    const nextYear = new Date('2027-02-01T02:00:00.000Z');
    assert.equal(recentTime(nextYear.toISOString(), NOW, locale, TAIPEI)!.text, withYear.format(nextYear), locale);
  }
  // The mockup's Chinese form.
  assert.equal(recentTime('2026-12-18T02:00:00.000Z', NOW, 'zh-Hant', TAIPEI)!.text, '12/18 週五');
});

test('the full date and time for the tooltip, the instant for <time datetime>, and nothing without a time', () => {
  for (const locale of LOCALES) {
    const when = recentTime('2026-12-24T06:32:00.000Z', NOW, locale, TAIPEI)!;
    assert.equal(when.datetime, '2026-12-24T06:32:00.000Z');
    const full = new Intl.DateTimeFormat(htmlLang(locale), { dateStyle: 'full', timeStyle: 'short', hourCycle: 'h23', timeZone: TAIPEI }).format(new Date(when.datetime));
    assert.equal(when.full, full, locale);
    assert.ok(when.full.includes('14:32'), when.full);
    assert.ok(when.full.includes('2026'), when.full);
    // The hour alone, for the saved line of the project menu.
    assert.equal(when.time, '14:32');
    assert.equal(when.today, true);
    assert.equal(recentTime('2026-12-23T13:05:00.000Z', NOW, locale, TAIPEI)!.today, false);
    assert.equal(recentTime(null, NOW, locale, TAIPEI), null);
    assert.equal(recentTime('not a time', NOW, locale, TAIPEI), null);
  }
});

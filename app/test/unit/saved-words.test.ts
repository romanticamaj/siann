// The saved state in words (m5c-ui-start-projects; UI redesign 11.1): the
// project menu's first line, "{name} · Last saved 14:32, 3 changes since",
// "{name} · Saved 14:32", or before any save in this run "{name} · No
// changes since it was opened" / "{name} · 3 changes since it was opened";
// a count that is not positive says "changed" without a number. The time is
// the hour today and the recent list's form on another day. The three
// catalogs carry each line.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { savedLine } from '../../src/renderer/model/saved-words';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const SAVED = new Date('2026-12-24T06:32:00.000Z');
const TAIPEI = 'Asia/Taipei';
const LOCALES = ['en', 'zh-Hant', 'zh-Hans'] as const;

test('after a save in this run: saved at the hour, or changed since with the count', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const line = (marked: boolean, changes: number | null) => savedLine({ name: 'Night Drive', marked, savedAt: SAVED, changes }, locale, NOW, TAIPEI);
    assert.equal(line(false, 0), t('saved.saved', { name: 'Night Drive', time: '14:32' }), locale);
    assert.equal(line(true, 3), t('saved.lastSaved', { name: 'Night Drive', time: '14:32', count: 3 }), locale);
    assert.equal(line(true, 0), t('saved.lastSavedChanged', { name: 'Night Drive', time: '14:32' }), locale);
    assert.equal(line(true, null), t('saved.lastSavedChanged', { name: 'Night Drive', time: '14:32' }), locale);
    // Saved on another day: the recent list's form.
    const yesterday = savedLine({ name: 'A', marked: false, savedAt: new Date('2026-12-23T13:05:00.000Z'), changes: 0 }, locale, NOW, TAIPEI);
    assert.equal(yesterday, t('saved.saved', { name: 'A', time: t('recent.yesterday', { time: '21:05' }) }), locale);
  }
  assert.equal(savedLine({ name: 'Night Drive', marked: true, savedAt: SAVED, changes: 3 }, 'en', NOW, TAIPEI), 'Night Drive · Last saved 14:32, 3 changes since');
  assert.equal(savedLine({ name: 'Night Drive', marked: true, savedAt: SAVED, changes: 1 }, 'en', NOW, TAIPEI), 'Night Drive · Last saved 14:32, 1 change since');
  assert.equal(savedLine({ name: 'Night Drive', marked: true, savedAt: SAVED, changes: 3 }, 'zh-Hant', NOW, TAIPEI), 'Night Drive · 上次儲存 14:32，之後有 3 次變更');
  assert.equal(savedLine({ name: 'Night Drive', marked: false, savedAt: SAVED, changes: 0 }, 'en', NOW, TAIPEI), 'Night Drive · Saved 14:32');
});

test('before any save in this run: no changes since it was opened, or the count since then', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const line = (marked: boolean, changes: number | null) => savedLine({ name: 'Walk', marked, savedAt: null, changes }, locale, NOW, TAIPEI);
    assert.equal(line(false, 0), t('saved.unchanged', { name: 'Walk' }), locale);
    assert.equal(line(true, 3), t('saved.changesSinceOpen', { name: 'Walk', count: 3 }), locale);
    assert.equal(line(true, -2), t('saved.changedSinceOpen', { name: 'Walk' }), locale);
  }
  assert.equal(savedLine({ name: 'Walk', marked: false, savedAt: null, changes: 0 }, 'en', NOW, TAIPEI), 'Walk · No changes since it was opened');
  assert.equal(savedLine({ name: 'Walk', marked: true, savedAt: null, changes: 3 }, 'en', NOW, TAIPEI), 'Walk · 3 changes since it was opened');
});

test('the button\'s tooltip says a change is recorded, in the three catalogs', () => {
  assert.equal(translator('en')('session.changedTitle'), 'Changed since the last save. Every change is recorded: closing loses nothing.');
  assert.equal(translator('zh-Hant')('session.changedTitle'), '上次儲存後有變更；所有變更都已記錄，關閉不會遺失。');
  assert.ok(translator('zh-Hans')('session.changedTitle').length > 0);
});

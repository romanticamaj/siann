// The done message of a removal (m5c-ui-feedback-window; UI redesign 11.1,
// "What is not asked"; the arrange report's section 12, dialogs): what went
// with it, in three locales. Tracks: their clips and automation lanes,
// counted. A bus: the sends removed and the outputs moved to the main output
// (the old question's RemovalSummary). A media file: not deleted from the
// computer. Clips: how many.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { busRemovedWords, clipsRemovedWords, mediaRemovedWords, trackRemovalCounts, tracksRemovedWords } from '../../src/renderer/model/removal-words';
import type { Snapshot } from '../../src/renderer/model/read-model';

const LOCALES = ['en', 'zh-Hant', 'zh-Hans'] as const;

test('one track: its name, and its clips and automation lanes counted', () => {
  assert.deepEqual(tracksRemovedWords(['Vox Lead'], { clips: 3, lanes: 2 }, translator('en')), { text: 'Removed track “Vox Lead”', detail: '3 clips and 2 automation lanes went with it' });
  assert.deepEqual(tracksRemovedWords(['Vox Lead'], { clips: 3, lanes: 2 }, translator('zh-Hant')), { text: '已移除音軌「Vox Lead」', detail: '3 個片段、2 條自動化軌一起移除' });
  assert.deepEqual(tracksRemovedWords(['Vox Lead'], { clips: 3, lanes: 2 }, translator('zh-Hans')), { text: '已移除音轨「Vox Lead」', detail: '3 个片段、2 条自动化轨一起移除' });
  assert.deepEqual(tracksRemovedWords(['Gtr'], { clips: 1, lanes: 0 }, translator('en')), { text: 'Removed track “Gtr”', detail: '1 clip went with it' });
  assert.deepEqual(tracksRemovedWords(['Gtr'], { clips: 0, lanes: 1 }, translator('en')), { text: 'Removed track “Gtr”', detail: '1 automation lane went with it' });
  assert.deepEqual(tracksRemovedWords(['Gtr'], { clips: 0, lanes: 0 }, translator('en')), { text: 'Removed track “Gtr”', detail: '' });
});

test('several tracks: their count', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const words = tracksRemovedWords(['A', 'B'], { clips: 4, lanes: 0 }, t);
    assert.equal(words.text, t('removed.tracks', { count: 2 }));
    assert.ok(words.detail.includes('4'));
  }
  assert.equal(tracksRemovedWords(['A', 'B'], { clips: 0, lanes: 0 }, translator('en')).text, 'Removed 2 tracks');
});

test('a bus: the sends removed and the outputs moved to the main output', () => {
  const summary = { sends: ['Vox Lead', 'Keys'], tracks: ['Delay'], buses: ['Verb 2'] };
  assert.deepEqual(busRemovedWords('Verb', summary, translator('en')), {
    text: 'Removed bus “Verb”',
    detail: 'The sends of Vox Lead, Keys were removed. Delay, Verb 2 now output to the main output.',
  });
  assert.deepEqual(busRemovedWords('Verb', summary, translator('zh-Hant')), {
    text: '已移除匯流排「Verb」',
    detail: 'Vox Lead、Keys 送到它的傳送已一起移除。Delay、Verb 2 改輸出到主輸出。',
  });
  assert.deepEqual(busRemovedWords('Verb', { sends: [], tracks: [], buses: [] }, translator('en')), { text: 'Removed bus “Verb”', detail: '' });
  for (const locale of LOCALES) assert.ok(busRemovedWords('Verb', summary, translator(locale)).detail.length > 0);
});

test('a media file: it leaves the project, not the computer', () => {
  assert.deepEqual(mediaRemovedWords('pad_swell.wav', translator('en')), { text: 'Removed “pad_swell.wav” from the project', detail: 'The file on your computer is not deleted.' });
  assert.deepEqual(mediaRemovedWords('pad_swell.wav', translator('zh-Hant')), { text: '已從專案移除「pad_swell.wav」', detail: '你電腦上原本的檔案不會被刪除。' });
  assert.equal(mediaRemovedWords('pad_swell.wav', translator('zh-Hans')).text, '已从工程移除「pad_swell.wav」');
});

test('clips: how many', () => {
  assert.deepEqual(clipsRemovedWords(4, translator('en')), { text: 'Deleted 4 clips', detail: '' });
  assert.deepEqual(clipsRemovedWords(1, translator('en')), { text: 'Deleted 1 clip', detail: '' });
  assert.equal(clipsRemovedWords(4, translator('zh-Hant')).text, '已刪除 4 個片段');
  assert.equal(clipsRemovedWords(4, translator('zh-Hans')).text, '已删除 4 个片段');
});

test('the counts of a track removal: its clips and the lanes on the track', () => {
  const snapshot = {
    clips: [{ trackId: 'a' }, { trackId: 'a' }, { trackId: 'b' }, { trackId: 'c' }],
    automationLanes: [{ target: { ref: 'track:a', param: 'gain' } }, { target: { ref: 'track:b', param: 'pan' } }, { target: { ref: 'bus:a', param: 'gain' } }],
  } as unknown as Snapshot;
  assert.deepEqual(trackRemovalCounts(snapshot, ['a', 'b']), { clips: 3, lanes: 2 });
  assert.deepEqual(trackRemovalCounts(snapshot, ['z']), { clips: 0, lanes: 0 });
});

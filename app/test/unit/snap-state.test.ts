// What snapping does, in words (m5c-ui-toolbar-ruler; UI redesign 11.1, "What
// snapping does"; toolbar-a's span.hint and the grid field's <em>): the grid
// value only for the two grid types, "triplet" only where Triplets apply, and
// with snap off the modifier that skips snapping once, from the tool
// modifiers table. The expected sentences are the spec's (en) and the
// mockup's state() (zh-TW), written here by hand.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { gridFieldText, snapHint } from '../../src/renderer/timeline/snap-state';
import type { GridType, SnapSettings, SnapType } from '../../src/renderer/timeline/snap';

const en = translator('en');
const zh = translator('zh-Hant');
const on = (grid: GridType, type: SnapType = 'grid', triplet = false): SnapSettings => ({ on: true, grid, type, triplet });

test('each snap type reads its own sentence, the grid value only for the grid types (en)', () => {
  assert.equal(snapHint(en, on('1/16'), 'other'), 'Snap: Grid 1/16');
  assert.equal(snapHint(en, on('1/16', 'grid', true), 'other'), 'Snap: Grid 1/16 triplet');
  assert.equal(snapHint(en, on('adapt'), 'other'), 'Snap: Grid, adapt to zoom');
  assert.equal(snapHint(en, on('1/8', 'gridRelative'), 'other'), 'Snap: Grid Relative 1/8');
  assert.equal(snapHint(en, on('adapt', 'gridRelative'), 'other'), 'Snap: Grid Relative, adapt to zoom');
  assert.equal(snapHint(en, on('1/16', 'events'), 'other'), 'Snap: Events');
  assert.equal(snapHint(en, on('1/16', 'events', true), 'other'), 'Snap: Events');
  assert.equal(snapHint(en, on('1/16', 'cursor'), 'other'), 'Snap: Magnetic Cursor');
  assert.equal(snapHint(en, on('bar'), 'other'), 'Snap: Grid Bar');
  assert.equal(snapHint(en, on('beat', 'grid', true), 'other'), 'Snap: Grid Beat', 'Triplets change nothing for Beat');
  for (const grid of ['1/2', '1/4', '1/8', '1/16', '1/32'] as const) {
    assert.equal(snapHint(en, on(grid), 'other'), `Snap: Grid ${grid}`);
    assert.equal(snapHint(en, on(grid, 'grid', true), 'other'), `Snap: Grid ${grid} triplet`);
  }
});

test('snap off names the modifier that skips snapping once, written for the platform', () => {
  const off: SnapSettings = { on: false, grid: '1/16', type: 'grid', triplet: true };
  assert.equal(snapHint(en, off, 'other'), 'Snap is off (hold Ctrl while dragging to skip snapping once)');
  assert.equal(snapHint(en, off, 'mac'), 'Snap is off (hold \u2318 while dragging to skip snapping once)');
  assert.equal(snapHint(zh, off, 'other'), '貼齊已關閉（拖曳時按住 Ctrl 可暫時不貼齊）');
});

test('the sentences in zh-Hant: the glossary\'s 貼齊 and 格線', () => {
  assert.equal(snapHint(zh, on('1/16'), 'other'), '貼齊：格線 1/16');
  assert.equal(snapHint(zh, on('1/16', 'grid', true), 'other'), '貼齊：格線 1/16 三連音');
  assert.equal(snapHint(zh, on('adapt'), 'other'), '貼齊：格線，依縮放調整');
  assert.equal(snapHint(zh, on('1/8', 'gridRelative'), 'other'), '貼齊：相對格線 1/8');
  assert.equal(snapHint(zh, on('1/16', 'events'), 'other'), '貼齊：事件');
  assert.equal(snapHint(zh, on('1/16', 'cursor'), 'other'), '貼齊：磁性游標');
  assert.equal(snapHint(zh, on('bar'), 'other'), '貼齊：格線 小節');
});

test('the grid field reads the value, with T for triplets where they apply', () => {
  assert.equal(gridFieldText(en, on('1/16')), '1/16');
  assert.equal(gridFieldText(en, on('1/16', 'grid', true)), '1/16T');
  assert.equal(gridFieldText(zh, on('1/32', 'grid', true)), '1/32T', 'the note values are the same text in every locale');
  assert.equal(gridFieldText(en, on('bar', 'grid', true)), 'Bar');
  assert.equal(gridFieldText(zh, on('beat')), '拍');
  assert.equal(gridFieldText(en, on('adapt', 'grid', true)), 'Adapt to Zoom');
});

// The start view's recent list as a listbox (m5c-ui-start-projects; UI
// redesign 11.1, the recent list): the filter matches the name, case ignored;
// the first row that is not missing is selected when the view appears (none
// when every row is missing, and the name field takes the focus); Up and Down
// move and stop at the ends; Enter opens a row and opens the menu of a
// missing one; a row's menu is Open, Show in File Manager, Remove from list,
// and Remove from list alone on a missing row; the count line under the list.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { RecentProject } from '../../src/renderer/model/project';
import { countLine, enterAction, filterRecent, firstSelectable, moveSelection, rowMenu } from '../../src/renderer/model/recent-list';

const row = (name: string, missing = false): RecentProject => ({ path: `/music/${name}.siann`, name, folder: '/music', openedAt: null, missing });
const ROWS = [row('Night Drive'), row('UX Tour'), row('Walk'), row('night shift', true), row('Demo Pack')];

test('the filter matches the name, case ignored, and keeps the order', () => {
  assert.deepEqual(filterRecent(ROWS, '').map((r) => r.name), ROWS.map((r) => r.name));
  assert.deepEqual(filterRecent(ROWS, '  ').map((r) => r.name), ROWS.map((r) => r.name));
  assert.deepEqual(filterRecent(ROWS, 'NIGHT').map((r) => r.name), ['Night Drive', 'night shift']);
  assert.deepEqual(filterRecent(ROWS, 'tour').map((r) => r.name), ['UX Tour']);
  // The folder is not matched.
  assert.deepEqual(filterRecent(ROWS, 'music'), []);
  assert.deepEqual(filterRecent([row('未命名專案 2')], '專案').map((r) => r.name), ['未命名專案 2']);
});

test('the first row that is not missing is selected; with none, nothing is', () => {
  assert.equal(firstSelectable(ROWS), 0);
  assert.equal(firstSelectable([row('Gone', true), row('Kept')]), 1);
  assert.equal(firstSelectable([row('Gone', true), row('Also gone', true)]), -1);
  assert.equal(firstSelectable([]), -1);
});

test('Up and Down move the selection and stop at the ends; missing rows can be selected', () => {
  assert.equal(moveSelection(5, 0, 1), 1);
  assert.equal(moveSelection(5, 2, 1), 3, 'onto the missing row');
  assert.equal(moveSelection(5, 4, 1), 4);
  assert.equal(moveSelection(5, 0, -1), 0);
  assert.equal(moveSelection(5, -1, 1), 0, 'nothing selected: Down takes the first');
  assert.equal(moveSelection(5, -1, -1), 4, 'nothing selected: Up takes the last');
  assert.equal(moveSelection(0, -1, 1), -1);
});

test('Enter or a double click opens a row, and opens the menu of a missing row', () => {
  assert.equal(enterAction(row('Kept')), 'open');
  assert.equal(enterAction(row('Gone', true)), 'missing');
});

test('a row\'s menu: Open, Show in File Manager, Remove from list; a missing row: Remove from list alone', () => {
  assert.deepEqual(rowMenu(row('Kept'), { open: true, show: true }), ['open', 'show', 'remove']);
  assert.deepEqual(rowMenu(row('Kept'), { open: true, show: false }), ['open', 'remove']);
  assert.deepEqual(rowMenu(row('Gone', true), { open: true, show: true }), ['remove']);
});

test('the count line in the three catalogs', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    assert.equal(countLine(t, 6), t('start.count', { count: 6 }), locale);
    assert.ok(countLine(t, 6).includes('6'), locale);
  }
  assert.equal(countLine(translator('en'), 1), '1 project · Double-click or press Enter to open');
  assert.equal(countLine(translator('en'), 6), '6 projects · Double-click or press Enter to open');
  assert.equal(countLine(translator('zh-Hant'), 6), '6 個專案 · 連按兩下或按 Enter 開啟');
});

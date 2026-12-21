// A track header's menu (m5c-ui-add-track; UI redesign 11.1): the mockup's
// .menu of .mi items with their keys in a kbd, .mh the track's name and an hr
// between the groups (arrange/mockup.html, #atMenu's markup in its script).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { trackMenuItems } from '../../src/renderer/timeline/track-menu';
import { TrackMenuView } from '../../src/renderer/timeline/TrackMenu';
import { byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FULL = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as Capabilities;
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
// The menu the script writes for a header, with the track's name in place of its expression.
const source = /showMenu\(\$\('#atMenu'\),[^`]*`([^`]*)`/.exec(HTML)![1]!.replace('${tracks[sel][0]}', 'Keys');
const MOCKUP = parse(`<div class="menu">${source}</div>`);

function render(options: { lanesOpen?: boolean; guarded?: boolean; locale?: 'en' | 'zh-Hant' } = {}): Element {
  const items = trackMenuItems(capabilitySelector(FULL), { lanesOpen: options.lanesOpen ?? false, guarded: options.guarded ?? false }, 'other');
  return find(
    parse(renderToStaticMarkup(<TrackMenuView t={translator(options.locale ?? 'zh-Hant')} name="Keys" items={items} guard="held" onChoose={() => undefined} />)),
    byClass('menu'),
  );
}

// An item's words without its key.
const words = (item: Element) => item.children.filter((c): c is string => typeof c === 'string').join('').trim();

test('a .menu[role=menu]: the track\'s name in .mh, then .mi items with their keys and an hr between groups', () => {
  const app = render();
  assert.equal(app.attrs.role, 'menu');
  assert.match(app.attrs['aria-label']!, /Keys/);
  assert.equal(text(find(app, byClass('mh'))), text(find(MOCKUP, byClass('mh'))));
  assert.deepEqual(elements(app).map((el) => (el.tag === 'hr' ? 'hr' : classes(el)[0])), ['mh', 'mi', 'mi', 'mi', 'hr', 'mi', 'hr', 'mi']);
  for (const item of findAll(app, byClass('mi'))) assert.ok(item.tag === 'button' && /^menuitem/.test(item.attrs.role!), words(item));
});

test('the words are the mockup\'s for the items it can do today; its greyed and unplanned ones are absent', () => {
  const app = findAll(render(), byClass('mi'));
  const mockup = findAll(MOCKUP, byClass('mi')).filter((el) => !classes(el).includes('off')).map(words).filter((w) => w !== '依聲道拆成多條音軌');
  assert.deepEqual(app.map(words), mockup);
  assert.deepEqual(app.map(words), ['重新命名', '在下方新增音軌…', '複製音軌', '顯示自動化', '移除音軌']);
  assert.equal(findAll(render(), (el) => el.tag === 'small').length, 0);
  assert.deepEqual(app.map((item) => findAll(item, (el) => el.tag === 'kbd').map(text).join('')), ['F2', 'T', '', '', 'Shift+Delete']);
});

test('show automation is a checkbox item, marked while the lanes are open', () => {
  const item = (open: boolean) => findAll(render({ lanesOpen: open }), (el) => el.attrs.role === 'menuitemcheckbox')[0]!;
  assert.deepEqual([classes(item(false)), item(false).attrs['aria-checked']], [['mi'], 'false']);
  assert.deepEqual([classes(item(true)), item(true).attrs['aria-checked']], [['mi', 'chk'], 'true']);
});

test('while a proposal is heard the editing items are disabled with the reason', () => {
  const items = findAll(render({ guarded: true }), byClass('mi'));
  assert.deepEqual(items.map((i) => 'disabled' in i.attrs), [true, true, true, false, true]);
  assert.equal(items[0]!.attrs.title, 'held');
});

// The send menus ported from the UX review's mix-ai/mockup.html (m5c-ui-sends;
// UI redesign 3.4, 11.1, 11.2): the empty slot's menu is #sd-menu of sends-a
// (.mh "Send {track} to", a button per bus with its colour dot, an hr, the
// add item with the plus icon); a send's menu and a bus's output menu are
// the two static menus of the dialogs section ("傳送格的選項（右鍵）" and
// "輸出選單（路由機架）"), the output menu's disabled destination taking
// sends-a's #rt-menu reason. The app's items are the shared .mi with .chk on
// the checked ones (app/renderer/ui/base.css), where the mockup writes a
// span.chk; everything else is compared with the mockup's markup and words.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { addSendItems, sendMenuItems } from '../../src/renderer/mixer/send-menu';
import { AddSendMenuView, OutputMenuView, SendOptionsMenuView } from '../../src/renderer/mixer/SendMenu';
import { outputChoices } from '../../src/renderer/mixer/routing';
import { trackColourVar } from '../../src/renderer/timeline/track-colour';
import { byAttr, byClass, classes, elements, find, findAll, parse, styleOf, text, type Element } from './support/mockup';
import { bus, busSnapshot, send } from './support/buses';
import { track } from './support/timeline';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FULL = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as Capabilities;
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const block = (re: RegExp) => parse(re.exec(HTML)![1]!);
const SD_MENU = find(block(/(<div class="menu" id="sd-menu"[\s\S]*?<\/div>)\n\s*<div class="menu" id="rt-menu"/), byClass('menu'));
const RT_MENU = find(block(/(<div class="menu" id="rt-menu"[\s\S]*?<\/div>)\n\s*<\/div>/), byClass('menu'));
const DIALOG_MENUS = block(/傳送格的選項（右鍵）<\/p>\s*([\s\S]*?)<p class="lab-cap"[^>]*>輸出選單/);
const SEND_MENU = find(DIALOG_MENUS, byClass('menu'));
const OUTPUT_MENU = find(block(/輸出選單（路由機架）<\/p>\s*(<div class=\"menu\"[^\n]*?<\/button><\/div>)/), byClass('menu'));

const zh = translator('zh-Hant');
const en = translator('en');
// The mockup's buttons and the app's .mi, in order, hr as 'hr'.
const shape = (menu: Element) => elements(menu).map((el) => (el.tag === 'hr' ? 'hr' : el.tag === 'button' ? 'item' : classes(el)[0]));
// An item's words: its own text, without the hint in small or kbd.
const words = (item: Element) => item.children.map((c) => (typeof c === 'string' ? c : c.tag === 'small' || c.tag === 'kbd' ? '' : text(c))).join('').trim();
const hintOf = (item: Element) => {
  const hint = findAll(item, (el) => el.tag === 'small' || el.tag === 'kbd')[0];
  return hint ? text(hint) : '';
};

function addMenu(buses: ReturnType<typeof bus>[], t = zh): Element {
  const snap = busSnapshot(buses, [], [{ ...track('trk_bg'), name: 'Vox BG' }]);
  const items = addSendItems(snap, capabilitySelector(FULL));
  return find(parse(renderToStaticMarkup(<AddSendMenuView t={t} track="Vox BG" items={items} guard={null} onChoose={() => undefined} />)), byClass('menu'));
}

test('the empty slot\'s menu is #sd-menu: .mh, a .mi per bus with its colour dot, hr, the add item with the plus icon', () => {
  const app = addMenu([bus('bus_v', 'Verb'), bus('bus_d', 'Delay')]);
  assert.equal(app.attrs.role, 'menu');
  assert.ok(classes(app).includes('send-menu'));
  assert.equal(app.attrs['data-popup'], '');
  assert.deepEqual(shape(app), shape(SD_MENU));
  assert.equal(text(find(app, byClass('mh'))), text(find(SD_MENU, byClass('mh'))));
  const items = findAll(app, byClass('mi'));
  assert.deepEqual(items.map(words), findAll(SD_MENU, (el) => el.tag === 'button').map(words));
  for (const item of items) assert.equal(item.attrs.role, 'menuitem');
  // Each bus with the mockup's .tdot on the colour of its id.
  const dots = items.slice(0, 2).map((i) => find(i, byClass('tdot')));
  assert.deepEqual(dots.map((d) => styleOf(d, '--c')), [`var(${trackColourVar('bus_v')})`, `var(${trackColourVar('bus_d')})`]);
  assert.deepEqual(items.slice(0, 2).map((i) => i.attrs['data-testid']), ['send-menu-bus-bus_v', 'send-menu-bus-bus_d']);
  // The add item: the plus icon, then its words.
  const add = items[2]!;
  assert.equal(add.attrs['data-testid'], 'send-menu-add-bus');
  assert.ok(find(add, (el) => el.tag === 'svg'), 'the plus icon');
  assert.equal(words(add), '新增匯流排並傳送…');
  assert.equal(text(find(addMenu([bus('bus_v', 'Verb')], en), byClass('mh'))), 'Send Vox BG to');
});

test('with no bus the menu is the header and the add item alone, with no line', () => {
  const app = addMenu([]);
  assert.deepEqual(shape(app), ['mh', 'item']);
  assert.equal(find(app, byClass('mi')).attrs['data-testid'], 'send-menu-add-bus');
});

function sendMenu(pre: boolean, enabled: boolean, guard: string | null = null): Element {
  const items = sendMenuItems(send('snd_1', 'trk_a', 'bus_v', -6000, pre, enabled), { guarded: guard !== null }, 'other');
  return find(parse(renderToStaticMarkup(<SendOptionsMenuView t={zh} track="Vox Lead" bus="Verb" items={items} guard={guard} onChoose={() => undefined} />)), byClass('menu'));
}

test('a send\'s menu is the dialogs section\'s: its header, groups and words, the checked items .chk', () => {
  const app = sendMenu(false, true);
  assert.equal(app.attrs.role, 'menu');
  assert.ok(classes(app).includes('send-menu'));
  assert.equal(text(find(app, byClass('mh'))), text(find(SEND_MENU, byClass('mh'))));
  assert.deepEqual(shape(app), shape(SEND_MENU));
  const items = findAll(app, byClass('mi'));
  const mockup = findAll(SEND_MENU, (el) => el.tag === 'button');
  assert.deepEqual(items.map(words), mockup.map(words));
  // The hints: the mockup's, Delete written by the key table.
  assert.deepEqual(items.map(hintOf), mockup.map(hintOf));
  // The checked ones, where the mockup draws its check: on, post.
  const checked = (menu: Element[]) => menu.map((el) => (el.tag === 'button' && find(el, byClass('chk')).children.length > 0) || classes(el).includes('chk'));
  assert.deepEqual(items.map((i) => classes(i).includes('chk')), checked(mockup));
  assert.deepEqual(items.map((i) => i.attrs.role), ['menuitemcheckbox', 'menuitemradio', 'menuitemradio', 'menuitem', 'menuitem', 'menuitem']);
  assert.deepEqual(items.map((i) => i.attrs['aria-checked'] ?? null), ['true', 'true', 'false', null, null, null]);
  assert.ok(classes(items[5]!).includes('danger'), 'remove reads as the mockup\'s red item');
  // A pre-fader send that is off: pre checked, on not.
  const pre = findAll(sendMenu(true, false), byClass('mi'));
  assert.deepEqual(pre.map((i) => classes(i).includes('chk')), [false, false, true, false, false, false]);
});

test('while a proposal is heard the send menu\'s structural items are disabled with the reason; the level items are not', () => {
  const items = findAll(sendMenu(false, true, 'held'), byClass('mi'));
  assert.deepEqual(items.map((i) => 'disabled' in i.attrs), [true, true, true, false, false, true]);
  assert.equal(items[0]!.attrs.title, 'held');
  assert.equal(items[3]!.attrs.title, undefined);
});

function outputMenu(t = zh): Element {
  // Delay outputs to Verb: on Verb's menu Delay would loop.
  const snap = busSnapshot([bus('bus_v', 'Verb'), { ...bus('bus_d', 'Delay'), output: { busId: 'bus_v' } }], []);
  const choices = outputChoices(snap, { kind: 'bus', id: 'bus_v' });
  return find(parse(renderToStaticMarkup(<OutputMenuView t={t} owner="Verb" ownerId="bus_v" choices={choices} current={null} guard={null} onChoose={() => undefined} />)), byClass('menu'));
}

test('the output menu: the owner\'s header, the current output .chk, a looping bus disabled with its reason', () => {
  const app = outputMenu();
  assert.ok(classes(app).includes('output-menu'));
  assert.equal(app.attrs.role, 'menu');
  assert.equal(text(find(app, byClass('mh'))), text(find(OUTPUT_MENU, byClass('mh'))));
  assert.deepEqual(shape(app), shape(OUTPUT_MENU));
  const [master, delay] = findAll(app, byClass('mi'));
  assert.deepEqual([words(master!), words(delay!)], findAll(OUTPUT_MENU, (el) => el.tag === 'button').map(words));
  assert.deepEqual([master!.attrs.role, master!.attrs['aria-checked']], ['menuitemradio', 'true']);
  assert.ok(classes(master!).includes('chk'));
  assert.ok(!('disabled' in master!.attrs));
  assert.equal(delay!.attrs['aria-checked'], 'false');
  assert.ok('disabled' in delay!.attrs, 'the looping destination is disabled');
  // Its reason in small, sends-a's #rt-menu sentence, and the item described by it.
  const reason = find(delay!, (el) => el.tag === 'small');
  assert.equal(text(reason), text(find(RT_MENU, (el) => el.tag === 'small')));
  assert.equal(delay!.attrs['aria-describedby'], reason.attrs.id);
  assert.ok(reason.attrs.id);
  assert.equal(text(find(outputMenu(en), (el) => el.tag === 'small')), 'Delay already outputs to Verb: it would loop back');
  assert.ok(findAll(app, byAttr('data-testid', 'output-menu-bus_d')).length === 1);
  assert.ok(findAll(app, byAttr('data-testid', 'output-menu-master')).length === 1);
});

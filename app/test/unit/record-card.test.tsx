// The record path's popups, ported from the accepted mockup
// (m5c-ui-record-path; UI redesign 11.1, "From plugged in to recording";
// docs/superpowers/specs/2026-12-20-siann-ux-review/audio-setup/mockup.html,
// section record-path: the `.cards` row and the demo script's popup()):
//
// - a card is `div.pop[role=dialog]` holding `b.t`, `p` and `div.acts >
//   button` (the mockup's `btn0 strong`), labelled by its title and described
//   by its sentence;
// - the input card holds the open input's ports as `[role=option]` rows of a
//   listbox (`span.pn`, then the name), as popup('arm') draws them; the
//   levels are m5c-ui-io-names';
// - the notice is popup('mon'): Got it (`btn0 strong`) and Don't remind
//   again (`btn0 quiet`);
// - the monitor menu is the `.pop.menu` of the cards row with the shared `.mh`
//   for the mockup's `.gh` and three `.mi` items, role=menuitemradio, the
//   current one aria-checked and `.chk`;
// - where a card goes, the list keys, the one card at a time and the notice's
//   once per run and never again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';

import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { recordCard, armCard, type CardContext } from '../../src/renderer/model/record-card';
import type { TrackEntity } from '../../src/renderer/model/document';
import { cardPlace, listKey, MonitorMenuView, NoticeCardView, RecordCardView } from '../../src/renderer/shell/RecordCard';
import { RecordCards } from '../../src/renderer/shell/record-context';
import { byAttr, byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';
import { snapshotOf, track } from './support/timeline';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'audio-setup', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const SECTION = HTML.slice(HTML.indexOf('<section data-module="record-path">'), HTML.indexOf('</section>', HTML.indexOf('<section data-module="record-path">')));
const CARDS = findAll(parse(SECTION.slice(SECTION.indexOf('<div class="cards">'))), (el) => classes(el).includes('pop') && classes(el).includes('static'));
// popup()'s templates in the demo script.
const template = (kind: string) => parse(new RegExp(`${kind}:\\[\\d+,\\d+,\`([^\`]*)\`\\]`).exec(HTML)![1]!);

const vox = (): TrackEntity => ({ ...track('trk_a'), name: 'Vox Lead', channels: 1 });
const ctx = (locale: Locale = 'en', tracks: TrackEntity[] = [vox()]): CardContext => ({ t: translator(locale), snapshot: snapshotOf(tracks.map((t) => t.id), tracks, [], []), selectedTrack: null, device: 'Scarlett 4i4 USB', open: 2 });

function render(node: ReactNode, locale: Locale = 'en'): Element {
  const before = localeStore();
  installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(<>{node}</>));
  } finally {
    installLocaleStore(before);
  }
}

const shape = (el: Element): string => `${el.tag}${classes(el).filter((c) => !c.startsWith('record-') && !c.startsWith('monitor-') && c !== 'static').sort().map((c) => `.${c}`).join('')}(${elements(el).map(shape).join(',')})`;

test('a reason card is the mockup\'s: div.pop[role=dialog] with b.t, p and div.acts > button, labelled and described by its text', () => {
  const mockup = CARDS[0]!;
  assert.equal(text(find(mockup, byClass('t'))), '還不能錄音');
  for (const block of ['noDevice', 'noInput', 'nothingArmed'] as const) {
    const card = recordCard(block, ctx())!;
    const pop = find(render(<RecordCardView card={card} onAction={() => undefined} onChoose={() => undefined} />), byClass('pop'));
    assert.equal(shape(pop), shape(mockup), block);
    assert.equal(pop.attrs.role, 'dialog');
    assert.ok(classes(pop).includes('record-card'), 'its own root class');
    const title = find(pop, byClass('t'));
    const sentence = find(pop, (el) => el.tag === 'p');
    assert.equal(title.tag, 'b');
    assert.equal(text(title), card.title);
    assert.equal(text(sentence), card.text);
    assert.equal(pop.attrs['aria-labelledby'], title.attrs.id);
    assert.equal(pop.attrs['aria-describedby'], sentence.attrs.id);
    const button = find(find(pop, byClass('acts')), (el) => el.tag === 'button');
    assert.deepEqual(classes(button).sort(), ['btn0', 'strong']);
    assert.equal(text(button), card.action.label);
  }
});

test('the zh-TW no-device card carries the mockup\'s title and sentence, and the Studio Setup name for its button', () => {
  const card = recordCard('noDevice', ctx('zh-Hant'))!;
  const pop = find(render(<RecordCardView card={card} onAction={() => undefined} onChoose={() => undefined} />, 'zh-Hant'), byClass('pop'));
  assert.equal(text(find(pop, byClass('t'))), text(find(CARDS[0]!, byClass('t'))));
  assert.ok(text(find(pop, (el) => el.tag === 'p')).startsWith('沒有執行中的音訊裝置'), 'the mockup\'s sentence');
  assert.equal(text(find(pop, (el) => el.tag === 'button')), '開啟工作室設定');
  // The nothing-armed card is popup('rec').
  const rec = template('rec');
  const armed = find(render(<RecordCardView card={recordCard('nothingArmed', ctx('zh-Hant'))!} onAction={() => undefined} onChoose={() => undefined} />, 'zh-Hant'), byClass('pop'));
  assert.equal(text(find(armed, (el) => el.tag === 'p')), text(find(rec, (el) => el.tag === 'p')));
  assert.equal(text(find(armed, (el) => el.tag === 'button')), text(find(rec, (el) => el.tag === 'button')).replace('音訊 1', 'Vox Lead'));
});

test('the input card is popup(\'arm\'): b.t, p, then a listbox of [role=option] rows with span.pn and the name', () => {
  const script = /arm:\[\d+,\d+,`<b class="t">([^<]*)<\/b><p>([^<]*)<\/p>\$\{opts\}`\]/.exec(HTML)!;
  assert.ok(script, 'popup(\'arm\') is title, sentence, the options');
  assert.match(HTML, /<div role="option" tabindex="0" data-k="\$\{it\.k\}"><span class="pn">\$\{it\.pn\}<\/span><span>\$\{it\.n\}<\/span>/);
  const card = armCard('noTrackInput', 'trk_a', ctx('zh-Hant'))!;
  const pop = find(render(<RecordCardView card={card} onAction={() => undefined} onChoose={() => undefined} />, 'zh-Hant'), byClass('pop'));
  assert.equal(pop.attrs.role, 'dialog');
  assert.deepEqual(elements(pop).map((el) => el.tag), ['b', 'p', 'div']);
  assert.equal(text(elements(pop)[0]!), script[1]!.replace('音訊 1', 'Vox Lead'));
  assert.equal(text(elements(pop)[1]!), script[2]);
  const list = elements(pop)[2]!;
  assert.ok(classes(list).includes('menu'));
  assert.equal(list.attrs.role, 'listbox');
  assert.equal(list.attrs['aria-label'], translator('zh-Hant')('record.card.inputs', { track: 'Vox Lead' }));
  const options = findAll(list, byAttr('role', 'option'));
  const t = translator('zh-Hant');
  assert.deepEqual(
    options.map((o) => [text(find(o, byClass('pn'))), text(elements(o)[1]!)]),
    [
      ['1', t('input.mono', { n: '1' })],
      ['2', t('input.mono', { n: '2' })],
      ['1/2', t('input.stereo', { first: '1', second: '2' })],
    ],
  );
  // One row takes the tab stop (roving), the rest -1.
  assert.deepEqual(options.map((o) => o.attrs.tabindex), ['0', '-1', '-1']);
  assert.equal(findAll(pop, byClass('acts')).length, 0, 'the list is the action');
});

test('the notice is popup(\'mon\'): b.t, p, Got it (strong) and Don\'t remind again (quiet)', () => {
  const mon = template('mon');
  const pop = find(render(<NoticeCardView track="音訊 1" onOk={() => undefined} onNever={() => undefined} />, 'zh-Hant'), byClass('pop'));
  assert.equal(pop.attrs.role, 'dialog');
  assert.equal(shape(pop), `div.pop(${elements(mon).map(shape).join(',')})`);
  assert.equal(text(find(pop, byClass('t'))), text(find(mon, byClass('t'))));
  assert.equal(text(find(pop, (el) => el.tag === 'p')), text(find(mon, (el) => el.tag === 'p')));
  const buttons = findAll(pop, (el) => el.tag === 'button');
  const want = findAll(mon, (el) => el.tag === 'button');
  assert.deepEqual(buttons.map((b) => [classes(b).sort().join(' '), text(b)]), want.map((b) => [classes(b).sort().join(' '), text(b)]));
  assert.equal(pop.attrs['aria-labelledby'], find(pop, byClass('t')).attrs.id);
});

test('the monitor menu: .pop.menu[role=menu], .mh "Monitor <track>" and three .mi[role=menuitemradio], the current one checked', () => {
  const mockup = CARDS.find((el) => classes(el).includes('menu'))!;
  const items = findAll(mockup, byClass('mi'));
  assert.deepEqual(items.map((b) => text(elements(b)[0]!).split('\u3000')[0]), ['關閉', '自動', '永遠聽輸入']);
  for (const mode of ['off', 'auto', 'input'] as const) {
    const menu = find(render(<MonitorMenuView track="Vox Lead" mode={mode} onChoose={() => undefined} />, 'zh-Hant'), byClass('menu'));
    assert.ok(classes(menu).includes('pop') && classes(menu).includes('monitor-menu'));
    assert.equal(menu.attrs.role, 'menu');
    const head = elements(menu)[0]!;
    assert.ok(classes(head).includes('mh'), 'the shared .mh for the mockup\'s .gh');
    assert.equal(text(head), translator('zh-Hant')('monitor.label', { track: 'Vox Lead' }));
    assert.equal(menu.attrs['aria-label'], text(head));
    const mis = findAll(menu, byClass('mi'));
    assert.equal(mis.length, 3);
    assert.deepEqual(mis.map((m) => m.attrs.role), ['menuitemradio', 'menuitemradio', 'menuitemradio']);
    const index = { off: 0, auto: 1, input: 2 }[mode];
    assert.deepEqual(mis.map((m) => m.attrs['aria-checked']), [0, 1, 2].map((i) => String(i === index)));
    assert.deepEqual(mis.map((m) => classes(m).includes('chk')), [0, 1, 2].map((i) => i === index));
    assert.deepEqual(mis.map((m) => text(elements(m)[0]!).split(/\u3000| /)[0]), ['關閉', '自動', '永遠聽輸入']);
    // Auto carries its plain sentence, as the mockup's second span.
    assert.equal(text(find(mis[1]!, byClass('sub'))), '停止和錄音時聽輸入，播放時聽已錄的');
  }
});

test('a card goes under its button, inside the window', () => {
  const view = { width: 1440, height: 900 };
  assert.deepEqual(cardPlace({ left: 600, top: 10, bottom: 38 }, { width: 264, height: 120 }, view, 4), { left: 600, top: 42 });
  // Near the right edge it moves left; near the bottom it goes above the button.
  assert.deepEqual(cardPlace({ left: 1400, top: 10, bottom: 38 }, { width: 264, height: 120 }, view, 4), { left: 1176, top: 42 });
  assert.deepEqual(cardPlace({ left: 100, top: 860, bottom: 880 }, { width: 264, height: 120 }, view, 4), { left: 100, top: 736 });
  // Larger than the window: from its top left corner.
  assert.deepEqual(cardPlace({ left: 100, top: 10, bottom: 38 }, { width: 2000, height: 1000 }, view, 4), { left: 0, top: 0 });
});

test('the list keys: Up and Down move and stop at the ends, Home and End jump, Enter and Space choose, Escape closes', () => {
  assert.equal(listKey('ArrowDown', 0, 3), 1);
  assert.equal(listKey('ArrowDown', 2, 3), 2);
  assert.equal(listKey('ArrowUp', 1, 3), 0);
  assert.equal(listKey('ArrowUp', 0, 3), 0);
  assert.equal(listKey('Home', 2, 3), 0);
  assert.equal(listKey('End', 0, 3), 2);
  assert.equal(listKey('Enter', 1, 3), 'choose');
  assert.equal(listKey(' ', 1, 3), 'choose');
  assert.equal(listKey('Escape', 1, 3), 'close');
  assert.equal(listKey('a', 1, 3), null);
});

test('one card at a time; the notice shows once per run, and never once the user said so', () => {
  let preference: 'ask' | 'never' = 'ask';
  const cards = new RecordCards({ notice: () => preference });
  let changes = 0;
  cards.subscribe(() => (changes += 1));
  assert.equal(cards.getSnapshot(), null);
  cards.open({ button: 'record' });
  assert.deepEqual(cards.getSnapshot(), { at: { button: 'record' }, kind: 'card', element: null });
  cards.open({ button: 'arm', trackId: 'trk_a' });
  assert.deepEqual(cards.getSnapshot()?.at, { button: 'arm', trackId: 'trk_a' }, 'the second replaces the first');
  cards.close();
  assert.equal(cards.getSnapshot(), null);
  assert.equal(changes, 3);
  // The notice: once per run.
  assert.equal(cards.wantsNotice(), true);
  cards.open({ button: 'monitor', trackId: 'trk_a' }, 'notice');
  assert.equal(cards.wantsNotice(), false, 'shown in this run');
  cards.close();
  assert.equal(cards.wantsNotice(), false);
  // A new run asks again, unless "Don't remind again" was pressed.
  assert.equal(new RecordCards({ notice: () => preference }).wantsNotice(), true);
  preference = 'never';
  assert.equal(new RecordCards({ notice: () => preference }).wantsNotice(), false);
});

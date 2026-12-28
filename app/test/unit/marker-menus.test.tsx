// The marker head's buttons and the marker and ruler menus
// (m5c-ui-toolbar-ruler; UI redesign 11.1, "The marker head and its menus",
// "The ruler's menu"; ruler-markers): div.mk with the flag, "Markers" and the
// three .mb buttons (+ Marker, + Cycle, Go to), their disabled states and
// reasons; the Go to list, the marker menu and the ruler's menu on the shared
// .menu (.mh, .mi, kbd, hr). The structure is the mockup's own markup and
// script (support/arrange-mockup.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { tipWithKey } from '../../src/renderer/keys/chord-label';
import { goToList, markerMenuHeader, markerMenuItems } from '../../src/renderer/timeline/marker-menu';
import { MarkerGoMenuView, MarkerHeadView, MarkerMenuView, type MarkerHeadViewProps } from '../../src/renderer/timeline/MarkerMenus';
import { RulerMenuView } from '../../src/renderer/timeline/RulerMenu';
import { rulerMenuHeader, rulerMenuItems } from '../../src/renderer/timeline/ruler-menu';
import { goToMarkup, markerHeadMarkup, markerMenuMarkup, MARKERS, rulerMenuMarkup } from './support/arrange-mockup';
import { byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { marker, snapshotOf, withMarkers } from './support/timeline';

const en = translator('en');
const zh = translator('zh-Hant');
const noop = () => undefined;
const first = (markup: string): Element => elements(parse(markup))[0]!;

function head(over: Partial<MarkerHeadViewProps> = {}): Element {
  const props: MarkerHeadViewProps = { t: en, guard: null, hasLocators: true, hasMarkers: true, goToOpen: false, onAdd: noop, onAddCycle: noop, onGoTo: noop, ...over };
  return first(renderToStaticMarkup(<MarkerHeadView {...props} />));
}

// The children without the word's own span (an element added so the word can give way first).
const ported = (el: Element) => elements(el).filter((child) => !classes(child).includes('mk-word'));

test('the head is div.mk with the flag, Markers, a spacer and the three .mb buttons', () => {
  const app = head();
  const mockup = markerHeadMarkup();
  assert.ok(classes(app).includes('mk'));
  assert.ok(classes(app).length > 1, 'a root class of the module for shell.css');
  assert.equal(app.attrs['data-part'], 'marker-head');
  assert.deepEqual(ported(app).map(sig), elements(mockup).map(sig));
  assert.equal(text(find(app, byClass('mk-word'))), 'Markers');
  // The flag carries the row's name (the review of 2026-12-28): the word gives
  // way whole in a narrow list, and the flag still says "Markers" to a screen
  // reader and in its tooltip; the word is then decoration beside it.
  const flag = elements(app)[0]!;
  assert.equal(flag.tag, 'svg');
  assert.equal(flag.attrs.role, 'img');
  assert.equal(flag.attrs['aria-label'], 'Markers');
  assert.equal(flag.attrs['aria-hidden'], undefined);
  assert.equal(text(find(flag, (el) => el.tag === 'title')), 'Markers');
  assert.equal(find(app, byClass('mk-word')).attrs['aria-hidden'], 'true');
  const buttons = findAll(app, byClass('mb'));
  assert.deepEqual(buttons.map((b) => b.attrs['data-testid']), ['marker-add', 'marker-add-cycle', 'marker-go-to']);
  // Each word in its own span, so it can shorten with an ellipsis beside its icon.
  assert.deepEqual(buttons.map((b) => elements(b).map((el) => el.tag).filter((tag) => tag !== 'span')), elements(mockup).filter((el) => classes(el).includes('mb')).map((b) => elements(b).map((el) => el.tag)));
  assert.deepEqual(buttons.map((b) => text(b)), ['Marker', 'Cycle', 'Go to']);
  assert.equal(buttons[0]!.attrs.title, tipWithKey(en, en('markers.addTitle'), 'marker.insert', 'other'));
  assert.equal(buttons[1]!.attrs.title, en('markers.addCycleTitle'));
  assert.equal(buttons[2]!.attrs['aria-haspopup'], 'menu');
  assert.equal(buttons[2]!.attrs['aria-expanded'], 'false');
  for (const b of buttons) assert.ok(b.attrs['aria-label'], 'its accessible name whole');
  for (const b of buttons) assert.equal(b.attrs['aria-disabled'], undefined);
  // zh-TW: the mockup's words.
  const zhApp = head({ t: zh });
  assert.equal(text(find(zhApp, byClass('mk-word'))), '標記');
  assert.equal(elements(zhApp)[0]!.attrs['aria-label'], '標記');
  const mButtons = elements(mockup).filter((el) => classes(el).includes('mb'));
  assert.deepEqual(findAll(zhApp, byClass('mb')).map(text), mButtons.map(text));
});

test('disabled states: + Cycle without locators, Go to without markers, both adds under the edit guard, each with its reason', () => {
  const cycle = findAll(head({ hasLocators: false }), byClass('mb'))[1]!;
  assert.equal(cycle.attrs['aria-disabled'], 'true');
  assert.equal(cycle.attrs.title, en('markers.noLocators'));
  assert.equal(en('markers.noLocators'), 'Set the locators first');
  const go = findAll(head({ hasMarkers: false }), byClass('mb'))[2]!;
  assert.equal(go.attrs['aria-disabled'], 'true');
  assert.equal(go.attrs.title, en('markers.noMarkers'));
  const guarded = findAll(head({ guard: 'A proposal is heard' }), byClass('mb'));
  assert.deepEqual(guarded.map((b) => b.attrs['aria-disabled']), ['true', 'true', undefined]);
  assert.deepEqual(guarded.slice(0, 2).map((b) => b.attrs.title), ['A proposal is heard', 'A proposal is heard']);
});

const S = withMarkers(snapshotOf([], [], [], []), [
  marker('mk_a', 1, '0', 'Intro'),
  marker('mk_b', 2, '192000', 'Verse 1'),
  marker('mk_c', 3, '384000', 'Chorus'),
  marker('mk_h', 1, '576000', 'Hook 迴圈', '192000'),
]);

test('the Go to list: .mh Markers, the position markers with their position column and keys, hr, .mh Cycle markers', () => {
  const app = first(renderToStaticMarkup(<MarkerGoMenuView t={zh} list={goToList(S, zh, 'other')} onPosition={noop} onCycle={noop} />));
  const mockup = goToMarkup(MARKERS);
  assert.ok(classes(app).includes('menu'));
  assert.equal(app.attrs.role, 'menu');
  assert.equal(app.attrs['data-testid'], 'marker-go-menu');
  assert.deepEqual(elements(app).map(sig), elements(mockup).map(sig));
  assert.deepEqual(elements(app).filter((el) => classes(el).includes('mh')).map(text), elements(mockup).filter((el) => classes(el).includes('mh')).map(text));
  const items = elements(app).filter((el) => el.tag === 'button');
  const mItems = elements(mockup).filter((el) => el.tag === 'button');
  assert.deepEqual(items.map((el) => elements(el).map((c) => c.tag)), mItems.map((el) => elements(el).map((c) => c.tag)));
  assert.deepEqual(items.map((el) => text(elements(el)[0]!)), ['1.1', '3.1', '5.1', '7.1']);
  assert.deepEqual(items.map((el) => el.attrs.role), ['menuitem', 'menuitem', 'menuitem', 'menuitem']);
  assert.equal(text(find(items[2]!, (el) => el.tag === 'kbd')), 'Shift+3');
  assert.equal(items[3]!.attrs.title, zh('markers.setsLocators'));
});

test('the marker menu: .mh with the marker, Rename with its kbd, Move cursor, the range items for a cycle marker, hr, Delete with its kbd', () => {
  for (const [id, m] of [['mk_c', MARKERS[2]!], ['mk_h', MARKERS[3]!]] as const) {
    const entity = S.markers.find((x) => x.id === id)!;
    const items = markerMenuItems(entity, { guard: null, gates: { locate: true, locators: true } }, zh, 'other');
    const app = first(renderToStaticMarkup(<MarkerMenuView t={zh} header={markerMenuHeader(entity, zh)} items={items} onChoose={noop} />));
    const mockup = markerMenuMarkup(m);
    assert.ok(classes(app).includes('menu'));
    assert.equal(app.attrs['data-testid'], 'marker-menu');
    assert.deepEqual(elements(app).map((el) => sig(el)), elements(mockup).map((el) => sig(el)), id);
    assert.deepEqual(elements(app).filter((el) => el.tag === 'button').map(text), elements(mockup).filter((el) => el.tag === 'button').map(text), id);
  }
  const guarded = markerMenuItems(S.markers[0]!, { guard: 'held', gates: { locate: true, locators: true } }, en, 'other');
  const app = first(renderToStaticMarkup(<MarkerMenuView t={en} header="x" items={guarded} onChoose={noop} />));
  const buttons = elements(app).filter((el) => el.tag === 'button');
  assert.deepEqual(buttons.map((b) => b.attrs['aria-disabled']), ['true', undefined, 'true']);
  // A disabled item shows its reason at its right in place of its key (11.1, "Styles"), not only in a tooltip.
  assert.deepEqual(buttons.map((b) => findAll(b, (el) => el.tag === 'small').map(text).join('')), ['held', '', 'held']);
  assert.deepEqual(buttons.map((b) => findAll(b, (el) => el.tag === 'kbd').length), [0, 0, 0]);
  assert.deepEqual(buttons.map((b) => b.attrs.title), [undefined, undefined, undefined]);
});

test('the ruler\'s menu: .mh Position, the three items with their gestures, hr, Add marker here; no time format items', () => {
  const input = { frame: 4n * 96000n, locators: { left: 0n, right: 8n * 96000n }, tempo: [], sampleRate: 48000, gates: { markers: true, locators: true, locate: true }, guard: null };
  const app = first(renderToStaticMarkup(<RulerMenuView t={zh} header={rulerMenuHeader(input, zh)} items={rulerMenuItems(input, zh, 'other')} onChoose={noop} />));
  const mockup = rulerMenuMarkup(0);
  assert.ok(classes(app).includes('menu'));
  assert.equal(app.attrs['data-testid'], 'ruler-menu');
  // The mockup's first five rows, without its two time format items and the hr before them.
  assert.deepEqual(elements(app).map(sig), elements(mockup).slice(0, 6).map(sig));
  assert.deepEqual(elements(app).filter((el) => el.tag === 'button').map(text), elements(mockup).slice(0, 6).filter((el) => el.tag === 'button').map(text));
  assert.equal(text(elements(app)[0]!), '位置 5');
  const disabled = rulerMenuItems({ ...input, locators: null }, en, 'other');
  const off = elements(first(renderToStaticMarkup(<RulerMenuView t={en} header="x" items={disabled} onChoose={noop} />))).filter((el) => el.tag === 'button')[1]!;
  assert.equal(off.attrs['aria-disabled'], 'true');
  assert.equal(text(find(off, (el) => el.tag === 'small')), en('rulerMenu.noLocators'));
  assert.equal(findAll(off, (el) => el.tag === 'kbd').length, 0, 'the reason takes the gesture\'s place');
  assert.equal(off.attrs.title, undefined);
});

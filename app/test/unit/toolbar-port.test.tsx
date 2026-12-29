// The project zone toolbar (m5c-ui-toolbar-ruler; UI redesign 11.1, "The
// grid", "What snapping does", "Tools and their tooltip", "Styles"; 11.2),
// ported from the UX review's toolbar-a (arrange/mockup.html): the tool group
// (.seg with nine .b, each its icon and the key digit in <sub>, .gap before
// tools 3 and 6), the snap .split (the toggle, then the type in <em> with a
// chevron), the grid field (grid icon, the value in <em>, chevron), auto-scroll
// with its word, the .spacer and span.hint saying what snapping does. The
// expectations come from the mockup's own markup and script
// (support/arrange-mockup.ts), not from the code under test. Recorded
// differences: the group is role=group with aria-pressed buttons (11.1); the
// app adds its refusal line and the proposal pill; a part whose engine method
// is missing is absent and takes no space (11.2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { HeardContext } from '../../src/renderer/plans/heard-context';
import type { GridType, SnapType } from '../../src/renderer/timeline/snap';
import { GridMenuView, SnapTypeMenuView, Toolbar, type ToolbarProps } from '../../src/renderer/timeline/Toolbar';
import { gridMenuMarkup, snapMenuMarkup, toolbarMarkup, toolsMarkup } from './support/arrange-mockup';
import { byAttr, byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { onPlatform, PLATFORMS } from './support/platform';

const noop = () => undefined;
const ALL = { select: true, range: true, split: true, glue: true, erase: true, zoom: true, mute: true, draw: true, play: true, snap: true, autoScroll: true };
const NONE = { select: false, range: false, split: false, glue: false, erase: false, zoom: false, mute: false, draw: false, play: false, snap: false, autoScroll: false };
const en = translator('en');
const zh = translator('zh-Hant');

function props(over: Partial<ToolbarProps> = {}): ToolbarProps {
  return {
    tool: 'select',
    snap: { on: true, grid: '1/16' as GridType, type: 'grid' as SnapType, triplet: false },
    autoScroll: true,
    gates: ALL,
    error: null,
    onTool: noop,
    onSnapToggle: noop,
    onGrid: noop,
    onTriplet: noop,
    onSnapType: noop,
    onAutoScroll: noop,
    ...over,
  };
}

function withLocale<T>(locale: Locale | undefined, run: () => T): T {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return run();
  } finally {
    installLocaleStore(before);
  }
}

const render = (over: Partial<ToolbarProps> = {}, locale?: Locale): Element =>
  withLocale(locale, () => find(parse(renderToStaticMarkup(<Toolbar {...props(over)} />)), byClass('arr-toolbar')));
const part = (root: Element, id: string) => find(root, byAttr('data-part', id));
// The app's own pieces: the refusal line and the pill.
const ported = (root: Element) => elements(root).filter((el) => el.attrs['data-testid'] !== 'timeline-error' && el.attrs['data-part'] !== 'proposal-pill');
// Tag and classes, children in order, without svg drawings and the state classes.
const shape = (el: Element): string =>
  `${el.tag}${classes(el).filter((c) => c !== 'on' && c !== 'chk').sort().map((c) => `.${c}`).join('')}(${elements(el).filter((c) => c.tag !== 'svg').map(shape).join(',')})`;

test('the toolbar\'s children are toolbar-a\'s, in its order: .seg, .split, the grid field, auto-scroll, .spacer, span.hint', () => {
  const app = render();
  const mockup = toolbarMarkup();
  assert.equal(app.attrs['data-part'], 'toolbar');
  assert.ok(classes(app).length > 1, 'a root class of the module for shell.css');
  const mine = ported(app).map((el) => sig(el).replace(/\.on\b/, ''));
  const theirs = elements(mockup).map((el) => sig(el).replace(/\.on\b/, ''));
  assert.deepEqual(mine, theirs);
  assert.deepEqual(theirs, ['div.seg', 'div.split', 'button.field', 'button.field', 'span.spacer', 'span.hint']);
  assert.equal(elements(app).at(-1)!.attrs['data-testid'], 'timeline-error', 'the refusal line ends the toolbar without a plan');
});

test('the tools: .seg with nine .b, their icons and <sub> digits, .gap before tools 3 and 6, role=group with aria-pressed', () => {
  for (const [tool, index] of [['select', 0], ['split', 2], ['play', 8]] as const) {
    const seg = part(render({ tool }), 'tools');
    const mockup = toolsMarkup(index);
    assert.deepEqual(elements(seg).map((el) => sig(el)), elements(mockup).map((el) => sig(el)), tool);
    assert.equal(seg.attrs.role, 'group', 'a recorded difference: role=group, not radiogroup');
    assert.ok(seg.attrs['aria-label']);
    const buttons = elements(seg).filter((el) => el.tag === 'button');
    assert.equal(buttons.length, 9);
    assert.deepEqual(buttons.map((b) => text(find(b, (el) => el.tag === 'sub'))), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    assert.deepEqual(buttons.map((b) => b.attrs['data-part']), ['tool-1', 'tool-2', 'tool-3', 'tool-4', 'tool-5', 'tool-6', 'tool-7', 'tool-8', 'tool-9']);
    assert.deepEqual(buttons.map((b) => b.attrs['aria-pressed']), buttons.map((_, i) => String(i === index)));
    for (const b of buttons) {
      assert.ok(b.attrs['aria-label'], 'named');
      assert.ok(!('title' in b.attrs), 'no title: the tooltip is the shared .tooltip');
      assert.equal(elements(b)[0]!.tag, 'svg');
      assert.ok(!findAll(b, (el) => el.tag === 'kbd').length, 'the digit is <sub>, not <kbd>');
    }
    const gaps = elements(seg).filter((el) => classes(el).includes('gap'));
    for (const gap of gaps) assert.equal(gap.attrs['aria-hidden'], 'true');
  }
});

test('the snap split: the toggle (magnet, Snap) carries data-part snap; the type button its <em> and chevron', () => {
  const mockup = find(toolbarMarkup(), byClass('split'));
  for (const on of [true, false]) {
    const split = find(render({ snap: { on, grid: '1/16', type: 'gridRelative', triplet: false } }), byClass('split'));
    assert.equal(shape(split), shape(mockup));
    const [toggle, type] = elements(split);
    assert.equal(toggle!.attrs['data-part'], 'snap');
    assert.equal(toggle!.attrs['data-testid'], 'snap-toggle');
    assert.equal(toggle!.attrs['aria-pressed'], String(on));
    assert.equal(classes(toggle!).includes('on'), on);
    assert.equal(text(toggle!), 'Snap');
    assert.equal(type!.attrs['aria-haspopup'], 'menu');
    assert.equal(type!.attrs['data-testid'], 'snap-type');
    assert.equal(text(find(type!, (el) => el.tag === 'em')), 'Grid Relative');
    assert.ok(!('data-part' in type!.attrs), 'the new parts carry no id');
  }
});

test('the grid field reads the value in <em>, with T for triplets; auto-scroll has its word', () => {
  const mockup = toolbarMarkup();
  const mGrid = elements(mockup)[2]!;
  const mFollow = elements(mockup)[3]!;
  for (const [grid, triplet, shown] of [['1/16', false, '1/16'], ['1/16', true, '1/16T'], ['bar', true, 'Bar'], ['adapt', false, 'Adapt to Zoom']] as const) {
    const field = part(render({ snap: { on: true, grid, type: 'grid', triplet } }), 'grid-type');
    assert.equal(shape(field), shape(mGrid));
    assert.equal(text(find(field, (el) => el.tag === 'em')), shown);
    assert.equal(field.attrs['aria-haspopup'], 'menu');
    assert.equal(field.attrs['data-grid'], grid);
  }
  const follow = part(render(), 'auto-scroll');
  assert.equal(follow.attrs['aria-pressed'], 'true');
  assert.ok(classes(follow).includes('on'));
  assert.equal(text(follow), 'Follow');
  // The word in its own span, which gives way after the hint (11.1, "What snapping does").
  assert.equal(text(find(follow, (el) => el.tag === 'span')), 'Follow');
  assert.equal(classes(mFollow).includes('field'), true);
  assert.equal(part(render({ autoScroll: false }), 'auto-scroll').attrs['aria-pressed'], 'false');
});

test('span.hint says what snapping does, its whole text in its tooltip', () => {
  const hint = (over: Partial<ToolbarProps>, locale?: Locale) => find(render(over, locale), byClass('hint'));
  assert.equal(text(hint({})), 'Snap: Grid 1/16');
  assert.equal(hint({}).attrs.title, 'Snap: Grid 1/16');
  assert.equal(hint({}).tag, 'span');
  assert.ok(!('role' in hint({}).attrs) && !('tabindex' in hint({}).attrs), 'text, not a control');
  // The key that skips snapping is written for the window's platform (keys/chord-label.ts).
  for (const platform of PLATFORMS) {
    const off = onPlatform(platform, () => hint({ snap: { on: false, grid: '1/16', type: 'grid', triplet: false } }));
    assert.equal(text(off), en('snap.hintOff', { key: { other: 'Ctrl', mac: '\u2318' }[platform] }), platform);
  }
  // zh-TW: the mockup's static row.
  assert.equal(text(hint({}, 'zh-Hant')), text(find(toolbarMarkup(), byClass('hint'))));
});

test('the zh-TW words are the mockup\'s: 貼齊, 格線, 跟隨', () => {
  const app = render({ snap: { on: true, grid: '1/16', type: 'grid', triplet: false } }, 'zh-Hant');
  const mockup = toolbarMarkup();
  const [mToggle, mType] = elements(find(mockup, byClass('split')));
  const [toggle, type] = elements(find(app, byClass('split')));
  assert.equal(text(toggle!), text(mToggle!));
  assert.equal(text(type!), text(mType!));
  assert.equal(text(part(app, 'grid-type')), text(elements(mockup)[2]!));
  assert.equal(text(part(app, 'auto-scroll')), text(elements(mockup)[3]!));
});

test('an absent part takes no space: no .tool-empty or .field-empty box on a reduced engine (11.2)', () => {
  const reduced = render({ gates: { ...ALL, mute: false, draw: false } });
  const seg = part(reduced, 'tools');
  assert.equal(elements(seg).filter((el) => el.tag === 'button').length, 7);
  assert.ok(!findAll(reduced, part7 => part7.attrs['data-part'] === 'tool-7').length);
  const none = render({ gates: NONE });
  assert.ok(!findAll(none, byAttr('data-part', 'snap')).length);
  assert.ok(!findAll(none, byAttr('data-part', 'grid-type')).length);
  assert.ok(!findAll(none, byAttr('data-part', 'auto-scroll')).length);
  assert.ok(!findAll(none, byClass('split')).length);
  assert.ok(!findAll(none, byClass('hint')).length, 'no snapping, nothing to say about it');
  for (const app of [reduced, none]) {
    for (const gone of ['tool-empty', 'field-empty', 'auto-scroll-empty']) assert.ok(!findAll(app, byClass(gone)).length, gone);
    assert.ok(!findAll(app, (el) => el.attrs['aria-hidden'] === 'true' && el.children.length === 0 && !classes(el).includes('gap')).length, 'no empty box');
  }
});

test('the data-part ids stay: toolbar, tools, tool-1 to tool-9, snap, grid-type, auto-scroll', () => {
  const app = render();
  const ids = findAll(app, byAttr('data-part')).map((el) => el.attrs['data-part']);
  assert.deepEqual(ids, ['toolbar', 'tools', 'tool-1', 'tool-2', 'tool-3', 'tool-4', 'tool-5', 'tool-6', 'tool-7', 'tool-8', 'tool-9', 'snap', 'grid-type', 'auto-scroll']);
});

test('Play is aria-disabled with the transport\'s reason; the guarded tools with the guard\'s while a branch is heard', () => {
  const reason = 'No audio device is running, so the transport is unavailable';
  const noDevice = part(render({ playUnavailable: reason }), 'tool-9');
  assert.equal(noDevice.attrs['aria-disabled'], 'true');
  assert.equal(part(render(), 'tool-9').attrs['aria-disabled'], undefined);
  const markup = (heard: string | null) => find(parse(renderToStaticMarkup(<HeardContext.Provider value={heard}><Toolbar {...props()} /></HeardContext.Provider>)), byClass('arr-toolbar'));
  const guarded = markup('p1');
  for (const id of ['tool-3', 'tool-4', 'tool-5', 'tool-7', 'tool-8']) assert.equal(part(guarded, id).attrs['aria-disabled'], 'true', id);
  for (const id of ['tool-1', 'tool-2', 'tool-6', 'tool-9']) assert.equal(part(guarded, id).attrs['aria-disabled'], undefined, id);
  assert.equal(part(markup('main'), 'tool-7').attrs['aria-disabled'], undefined);
  assert.ok(en(GUARD_REASON));
});

test('the grid menu is the shared .menu: .mh, the seven values, hr, Triplets, hr, Adapt to Zoom with its hint; .chk on the current', () => {
  const view = (grid: GridType, triplet: boolean, t = en) => parse(renderToStaticMarkup(<GridMenuView t={t} grid={grid} triplet={triplet} onChoose={noop} onTriplet={noop} />)).children[0] as Element;
  const app = view('1/16', false);
  const mockup = gridMenuMarkup('1/16', false);
  assert.ok(classes(app).includes('menu'));
  assert.equal(app.attrs.role, 'menu');
  assert.equal(app.attrs['data-testid'], 'grid-type-menu');
  const mine = elements(app).map((el) => sig(el).replace(/\.chk\b/, ''));
  const theirs = elements(mockup).map((el) => sig(el).replace(/\.chk\b/, ''));
  assert.deepEqual(mine, theirs);
  assert.equal(text(elements(app)[0]!), 'Grid spacing');
  const items = elements(app).filter((el) => el.tag === 'button');
  assert.deepEqual(items.map((el) => text(el).replace(/finer as you zoom in$/, '')), ['Bar', 'Beat', '1/2', '1/4', '1/8', '1/16', '1/32', 'Triplets', 'Adapt to Zoom']);
  assert.deepEqual(items.map((el) => el.attrs.role), [...Array(7).fill('menuitemradio'), 'menuitemcheckbox', 'menuitemradio']);
  assert.deepEqual(items.map((el) => classes(el).includes('chk')), [false, false, false, false, false, true, false, false, false]);
  // Adapt to Zoom's hint is a sentence: a <small> in the UI font (toolbar-a's kbd in --font-ui), not a kbd in the number font (11.1, "Styles").
  assert.equal(text(find(items[8]!, (el) => el.tag === 'small')), 'finer as you zoom in');
  assert.ok(!findAll(app, (el) => el.tag === 'kbd').length, 'no kbd: no item is marked as the default, and the hint is not a key');
  // Triplets: checked when on; aria-disabled with its reason for Bar, Beat and Adapt to Zoom.
  const tripOn = elements(view('1/8', true)).filter((el) => el.tag === 'button')[7]!;
  assert.equal(tripOn.attrs['aria-checked'], 'true');
  assert.ok(classes(tripOn).includes('chk'));
  for (const grid of ['bar', 'beat', 'adapt'] as const) {
    const trip = elements(view(grid, true)).filter((el) => el.tag === 'button')[7]!;
    assert.equal(trip.attrs['aria-disabled'], 'true', grid);
    // Its reason is written at its right (the report's .mi rule, m5c-ui-sends' decision; 11.1, "Styles"), not only in a tooltip.
    assert.equal(text(find(trip, (el) => el.tag === 'small')), en('grid.tripletsOff'), grid);
    assert.equal(trip.attrs.title, undefined, grid);
    assert.ok(!classes(trip).includes('chk'), `${grid}: no T shown, no tick`);
  }
  assert.equal(elements(view('adapt', false)).filter((el) => el.tag === 'button').findIndex((el) => classes(el).includes('chk')), 8);
  // zh-TW: the mockup's words.
  const zhItems = elements(view('1/16', false, zh)).filter((el) => el.tag === 'button');
  const mItems = elements(mockup).filter((el) => el.tag === 'button');
  assert.equal(text(elements(view('1/16', false, zh))[0]!), text(elements(mockup)[0]!));
  assert.deepEqual(zhItems.slice(0, 5).map(text), mItems.slice(0, 5).map(text));
  assert.equal(text(zhItems[7]!), text(mItems[7]!));
  assert.equal(text(zhItems[8]!), text(mItems[8]!));
});

test('the snap type menu: four .mi, one sentence each in its small, .chk on the current type', () => {
  const view = (type: SnapType, t = en) => parse(renderToStaticMarkup(<SnapTypeMenuView t={t} type={type} onChoose={noop} />)).children[0] as Element;
  const app = view('events');
  const mockup = snapMenuMarkup('事件');
  assert.ok(classes(app).includes('menu'));
  assert.equal(app.attrs.role, 'menu');
  assert.equal(app.attrs['data-testid'], 'snap-type-menu');
  // The mockup's sentence is a kbd set in --font-ui; the app's is a <small> in the UI font (11.1, "Styles").
  assert.deepEqual(elements(app).map((el) => shape(el)), elements(mockup).map((el) => shape(el).replace('kbd()', 'small()')));
  const items = elements(app);
  assert.deepEqual(items.map((el) => el.attrs['data-testid']), ['snap-type-grid', 'snap-type-gridRelative', 'snap-type-events', 'snap-type-cursor']);
  assert.deepEqual(items.map((el) => el.attrs.role), Array(4).fill('menuitemradio'));
  assert.deepEqual(items.map((el) => classes(el).includes('chk')), [false, false, true, false]);
  for (const item of items) assert.ok(text(find(item, (el) => el.tag === 'small')).length > 0, 'one sentence per type');
  assert.ok(!findAll(app, (el) => el.tag === 'kbd').length, 'a sentence is not a key');
  // zh-TW: the mockup's words and sentences.
  assert.deepEqual(elements(view('grid', zh)).map(text), elements(snapMenuMarkup()).map(text));
});

test('with a reviewable plan the pill ends the toolbar', () => {
  const app = render({ pill: { lead: 'Add track Pad', steps: '6 steps', on: true, onToggle: noop } });
  const pill = elements(app).at(-1)!;
  assert.equal(pill.attrs['data-part'], 'proposal-pill');
  assert.equal(sig(pill), 'span.overlaypill');
  assert.equal(text(find(pill, (el) => el.tag === 'b')), 'Add track Pad');
  assert.equal(find(pill, byClass('tog')).attrs['aria-pressed'], 'true');
});

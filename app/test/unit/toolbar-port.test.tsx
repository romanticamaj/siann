// The project zone toolbar port (m5-ui-port-toolbar; UI redesign 10.9, 10.10
// P1-16, 3.0, 3.2, 10.8): the toolbar renders what the mockup's app.innerHTML
// template writes in div.arr-toolbar, with tool() for each tool, on the
// timeline's own state. The expectations come from the mockup's script
// (support/mockup.ts) and from app/test/fidelity/manifest.json (which parts are
// pending), not from the code under test:
//
// - the children in the template's order: .seg (the tools), the snap, grid
//   type and auto-scroll .field, the .spacer, then the box of the proposal
//   pill (m5b-ui-ghosts);
// - tools 1 to 7 and 9 as tool() returns them: .b with the small icon and
//   its kbd, .on on the active one (Glue and Erase landed with
//   m5b-ui-edit-more; Range Selection, Zoom, Mute and Play with M6a's
//   m6a-ui-tools); the box of tool 8 (m6a-ui-automation) stays where tool()
//   would put it, empty under its hold token; Mute's box is the empty
//   .tool-empty box on an engine without clip mute, Play is disabled with the
//   transport's reason without a device, Mute with the edit guard's;
// - the snap field: magnet, label, the snap type in <em>, chevron, .on when
//   snap is on, the <em> naming the chosen snap type; the snap type menu
//   (m5b-ui-edit-more) lists the four types as menuitemradio; the grid type
//   field: grid, the grid type's label, chevron;
//   auto-scroll: the follow icon alone, .on when it follows;
// - the labels per locale are the mockup's L() (en and zh-TW);
// - the ids are the mockup's minus the pending parts'; the test ids of
//   m5-ui-edit-basics stay; no media button and no Delete clip button.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { HeardContext } from '../../src/renderer/plans/heard-context';
import type { GridType, SnapType } from '../../src/renderer/timeline/snap';
import { SnapTypeMenu, Toolbar, type ToolbarProps } from '../../src/renderer/timeline/Toolbar';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, styleOf, text, type Element } from './support/mockup';

const MANIFEST = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
  gates: Record<string, string>;
  rules: Array<{ match: string[]; gate: string }>;
};

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const pending = (id: string) => {
  const rule = MANIFEST.rules.find((r) => r.match.some((p) => glob(p).test(id)));
  assert.ok(rule, `no manifest rule owns ${id}`);
  return MANIFEST.gates[rule.gate] === 'pending';
};

const noop = () => undefined;
const ALL = { select: true, range: true, split: true, glue: true, erase: true, zoom: true, mute: true, play: true, snap: true, autoScroll: true };
const NONE = { select: false, range: false, split: false, glue: false, erase: false, zoom: false, mute: false, play: false, snap: false, autoScroll: false };
// The tools M5, M5b and M6a landed, by tool() number, with their tool and test id.
const LANDED: Record<string, readonly [ToolbarProps['tool'], string]> = {
  'tool-1': ['select', 'tool-select'],
  'tool-2': ['range', 'tool-range'],
  'tool-3': ['split', 'tool-split'],
  'tool-4': ['glue', 'tool-glue'],
  'tool-5': ['erase', 'tool-erase'],
  'tool-6': ['zoom', 'tool-zoom'],
  'tool-7': ['mute', 'tool-mute'],
  'tool-9': ['play', 'tool-play'],
};

function props(over: Partial<ToolbarProps> = {}): ToolbarProps {
  return {
    tool: 'select',
    snap: { on: true, grid: 'adapt' as GridType, type: 'grid' as SnapType },
    autoScroll: false,
    gates: ALL,
    error: null,
    onTool: noop,
    onSnapToggle: noop,
    onGrid: noop,
    onSnapType: noop,
    onAutoScroll: noop,
    ...over,
  };
}

function render(over: Partial<ToolbarProps> = {}, locale?: Locale): Element {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return find(parse(renderToStaticMarkup(<Toolbar {...props(over)} />)), byClass('arr-toolbar'));
  } finally {
    installLocaleStore(before);
  }
}

const mockupToolbar = (lang = 'en') => find(parse(loadMockup(lang).projectHead), byClass('arr-toolbar'));
const part = (root: Element, id: string) => find(root, byAttr('data-part', id));
// The app-only refusal line is not the mockup's; it draws nothing when empty.
const ported = (root: Element) => elements(root).filter((el) => el.attrs['data-testid'] !== 'timeline-error');

// An empty box (UI redesign 3.0): no child, no text, no role, no focus, no id, hidden from assistive technology.
function assertEmptyBox(el: Element, what: string): void {
  assert.deepEqual(el.children, [], `${what}: nothing in it`);
  assert.equal(el.attrs['aria-hidden'], 'true', `${what}: aria-hidden`);
  for (const name of ['role', 'tabindex', 'data-part', 'data-testid', 'title', 'aria-label']) assert.ok(!(name in el.attrs), `${what}: no ${name}`);
}

// An icon as ic(name, 's') writes it: svg.i.s, the 16 px viewBox and the P table's drawing.
function assertIcon(app: Element, mockup: Element, what: string): void {
  assert.equal(app.tag, 'svg', what);
  assert.deepEqual(classes(app).sort(), classes(mockup).sort(), `${what}: class`);
  assert.equal(app.attrs.viewBox ?? app.attrs.viewbox, mockup.attrs.viewBox ?? mockup.attrs.viewbox, `${what}: viewBox`);
  assert.deepEqual(
    elements(app).map((el) => ({ tag: el.tag, attrs: el.attrs })),
    elements(mockup).map((el) => ({ tag: el.tag, attrs: el.attrs })),
    `${what}: the drawing`,
  );
}

test('the toolbar has the template\'s children in its order and classes; without a reviewable plan nothing follows the refusal line', () => {
  const app = render();
  const mockup = mockupToolbar();
  assert.equal(app.tag, 'div');
  assert.equal(app.attrs['data-part'], 'toolbar');
  const mine = ported(app);
  const theirs = elements(mockup);
  // No reviewable plan: the pill is not in the DOM, and no box replaces it (UI redesign 3.0, m5b-ui-ghosts).
  assert.equal(mine.length, theirs.length - 1);
  const strip = (el: Element) => sig(el).replace(/\.on\b/, '');
  assert.deepEqual(mine.map((el) => strip(el).replace(/^button/, 'span')), theirs.slice(0, -1).map(strip));
  assert.deepEqual(mine.slice(0, 5).map((el) => el.attrs['data-part'] ?? (classes(el).includes('spacer') ? 'spacer' : '?')), ['tools', 'snap', 'grid-type', 'auto-scroll', 'spacer']);
  assert.equal(sig(theirs.at(-1)!), 'span.overlaypill');
  const all = elements(app);
  assert.equal(all.at(-1)!.attrs['data-testid'], 'timeline-error', 'the refusal line ends the toolbar');
  assert.ok(!findAll(app, byAttr('data-part', 'proposal-pill')).length);
  assert.ok(!findAll(app, (el) => classes(el).some((c) => /proposal|pill/.test(c))).length, 'no hold');
});

// m5b-ui-ghosts (UI redesign 4.2): the pill names the overlaid plan and toggles its ghosts.
test('with a reviewable plan the pill ends the toolbar: span.overlaypill, the spark icon, <b>lead</b> · steps, .tog as a button with aria-pressed', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const app = render({ pill: { lead: 'Add track Pad', steps: '6 steps', on: true, onToggle: noop } }, locale);
    const mockup = mockupToolbar(lang);
    const pill = elements(app).at(-1)!;
    const mPill = elements(mockup).at(-1)!;
    assert.equal(sig(pill), sig(mPill));
    assert.equal(pill.attrs['data-part'], 'proposal-pill');
    assert.deepEqual(elements(pill).map(sig).map((s) => s.replace(/^button/, 'span')), elements(mPill).map(sig));
    const [icon, name, tog] = elements(pill);
    assertIcon(icon!, elements(mPill)[0]!, 'the spark');
    assert.equal(text(find(name!, (el) => el.tag === 'b')), 'Add track Pad');
    assert.equal(text(name!), 'Add track Pad · 6 steps');
    assert.equal(tog!.tag, 'button');
    assert.equal(tog!.attrs['aria-pressed'], 'true');
    assert.ok(tog!.attrs['aria-label']);
    assert.equal(text(tog!), text(elements(mPill)[2]!), locale);
    assertIcon(elements(tog!)[0]!, elements(elements(mPill)[2]!)[0]!, 'the check');
    // The refusal line stays before the pill.
    const all = elements(app);
    assert.ok(all.findIndex((el) => el.attrs['data-testid'] === 'timeline-error') < all.length - 1);
  }
  const off = elements(render({ pill: { lead: 'x', steps: '1 step', on: false, onToggle: noop } })).at(-1)!;
  assert.equal(find(off, byClass('tog')).attrs['aria-pressed'], 'false');
});

test('the tools: 1 to 7 and 9 as tool() returns them, the box of 8 empty in its place', () => {
  for (const [active, [tool]] of Object.entries(LANDED)) {
    const app = part(render({ tool }), 'tools');
    const mockup = part(mockupToolbar(), 'tools');
    assert.equal(sig(app), 'div.seg');
    const mine = elements(app);
    const theirs = elements(mockup);
    assert.equal(mine.length, 9);
    assert.equal(theirs.length, 9);
    for (let i = 0; i < 9; i += 1) {
      const id = theirs[i]!.attrs['data-part']!;
      if (LANDED[id]) {
        const el = mine[i]!;
        assert.equal(el.tag, 'button', `${id}: a button`);
        assert.equal(el.attrs['data-part'], id);
        assert.equal(el.attrs['data-testid'], LANDED[id]![1]);
        assert.ok(classes(el).includes('b'), `${id}: .b`);
        assert.equal(classes(el).includes('on'), id === active, `${id}: .on`);
        assert.equal(el.attrs['aria-pressed'], String(id === active), `${id}: aria-pressed`);
        assert.ok(el.attrs['aria-label'], `${id}: named`);
        const [icon, kbd, ...rest] = elements(el);
        const [mIcon, mKbd] = elements(theirs[i]!);
        assertIcon(icon!, mIcon!, id);
        assert.equal(kbd!.tag, 'kbd');
        assert.equal(text(kbd!), text(mKbd!));
        assert.deepEqual(rest, [], `${id}: the icon and the kbd only`);
      } else {
        assert.ok(pending(id), `${id} is pending`);
        assertEmptyBox(mine[i]!, id);
        // Its hold token's box (shell.css), m6a-ui-automation's until it lands.
        assert.deepEqual(classes(mine[i]!), [`hold-${id}`], id);
      }
    }
  }
  // tool() with the mockup's arguments writes the same as the template.
  const mockup = loadMockup();
  for (const [icon, key] of [['range', 2], ['cut', 3], ['glue', 4], ['erase', 5], ['zoom', 6], ['mutex', 7], ['mon', 9]] as const) {
    assert.equal(sig(find(parse(mockup.tool(icon, key)), byClass('b'))), 'span.b', `${icon} ${key}`);
  }
  assert.equal(sig(find(parse(mockup.tool('ptr', 1, true)), byClass('b'))), 'span.b.on');
  // The parts of tools 2, 4 to 7 and 9 are reported; the one hold left is 8's (m6a-ui-tools landed 2, 6, 7 and 9).
  for (const id of ['tool-2', 'tool-4', 'tool-5', 'tool-6', 'tool-7', 'tool-9']) assert.ok(!pending(id), id);
  assert.ok(pending('tool-8'));
  const app = part(render(), 'tools');
  assert.deepEqual(
    elements(app).flatMap((el) => classes(el).filter((c) => c.startsWith('hold-'))),
    ['hold-tool-8'],
  );
  // The test ids of m5-ui-edit-basics stay.
  const all = render();
  assert.equal(part(all, 'tool-1').attrs['data-testid'], 'tool-select');
  assert.equal(part(all, 'tool-3').attrs['data-testid'], 'tool-split');
});

test('the snap field: magnet, label, the snap type, chevron; .on and pressed with snap', () => {
  for (const on of [true, false]) {
    const field = part(render({ snap: { on, grid: 'adapt', type: 'grid' } }), 'snap');
    const mField = part(mockupToolbar(), 'snap');
    assert.equal(sig(field).replace(/^button/, 'span').replace(/\.on\b/, ''), 'span.field');
    assert.equal(classes(field).includes('on'), on);
    assert.equal(field.attrs['aria-pressed'], String(on));
    assert.equal(field.attrs['data-testid'], 'snap-toggle');
    assert.deepEqual(elements(field).map((el) => el.tag), elements(mField).map((el) => el.tag));
    const [magnet, em, chev] = elements(field);
    const [mMagnet, mEm, mChev] = elements(mField);
    assertIcon(magnet!, mMagnet!, 'magnet');
    assert.equal(em!.tag, 'em');
    assert.equal(text(em!), text(mEm!));
    assertIcon(chev!, mChev!, 'chev');
    assert.equal(field.attrs['aria-haspopup'], 'menu', 'the chevron opens the snap type menu');
  }
});

// m5b-ui-edit-more (UI redesign 3.2, "Snap types"): the field's <em> names the chosen type.
test('the snap field\'s <em> reads the chosen snap type', () => {
  const words: Record<SnapType, string> = { grid: 'Grid', gridRelative: 'Grid Relative', events: 'Events', cursor: 'Magnetic Cursor' };
  for (const type of ['grid', 'gridRelative', 'events', 'cursor'] as const) {
    const field = part(render({ snap: { on: true, grid: 'bar', type } }), 'snap');
    assert.equal(text(find(field, (el) => el.tag === 'em')), words[type], type);
    assert.equal(field.attrs['data-snap-type'], type);
  }
  const zh = part(render({ snap: { on: true, grid: 'bar', type: 'events' } }, 'zh-Hant'), 'snap');
  assert.equal(text(find(zh, (el) => el.tag === 'em')), '事件');
});

test('the snap type menu lists Grid, Grid Relative, Events and Magnetic Cursor as menuitemradio, the current one checked', () => {
  const before = localeStore();
  try {
    const menu = find(parse(renderToStaticMarkup(<SnapTypeMenu type="events" x={10} y={20} onChoose={noop} onClose={noop} />)), byAttr('role', 'menu'));
    assert.equal(menu.attrs['data-testid'], 'snap-type-menu');
    assert.ok(classes(menu).includes('grid-type-menu'), 'the grid type menu\'s look');
    const items = findAll(menu, byAttr('role', 'menuitemradio'));
    assert.deepEqual(items.map((el) => el.attrs['data-testid']), ['snap-type-grid', 'snap-type-gridRelative', 'snap-type-events', 'snap-type-cursor']);
    assert.deepEqual(items.map(text), ['Grid', 'Grid Relative', 'Events', 'Magnetic Cursor']);
    assert.deepEqual(items.map((el) => el.attrs['aria-checked']), ['false', 'false', 'true', 'false']);
    for (const item of items) assert.ok(classes(item).includes('time-format-item'));
  } finally {
    installLocaleStore(before);
  }
});

test('the grid type field: grid icon, the grid type\'s label, chevron, for Bar, Beat and Adapt to Zoom', () => {
  const mField = part(mockupToolbar(), 'grid-type');
  const labels: Record<GridType, string> = { bar: 'Bar', beat: 'Beat', adapt: 'Adapt to Zoom' };
  for (const grid of ['bar', 'beat', 'adapt'] as const) {
    const field = part(render({ snap: { on: true, grid, type: 'grid' } }), 'grid-type');
    assert.equal(sig(field).replace(/^button/, 'span'), 'span.field');
    assert.equal(field.attrs['data-testid'], 'grid-type');
    assert.equal(field.attrs['aria-haspopup'], 'menu');
    const [grid1, chev] = elements(field);
    const [mGrid, mChev] = elements(mField);
    assertIcon(grid1!, mGrid!, 'grid');
    assertIcon(chev!, mChev!, 'chev');
    assert.equal(elements(field).length, 2);
    assert.equal(text(field), labels[grid]);
  }
  // The mockup's own grid type is Adapt to Zoom.
  assert.equal(text(part(render({ snap: { on: true, grid: 'adapt', type: 'grid' } }), 'grid-type')), text(mField));
});

test('auto-scroll: the follow icon alone, the mockup\'s inline padding, .on and pressed when it follows', () => {
  const mField = part(mockupToolbar(), 'auto-scroll');
  for (const autoScroll of [true, false]) {
    const field = part(render({ autoScroll }), 'auto-scroll');
    assert.equal(sig(field).replace(/^button/, 'span').replace(/\.on\b/, ''), 'span.field');
    assert.equal(classes(field).includes('on'), autoScroll);
    assert.equal(field.attrs['aria-pressed'], String(autoScroll));
    assert.equal(field.attrs['data-testid'], 'auto-scroll');
    assert.equal(styleOf(field, 'padding'), styleOf(mField, 'padding'));
    assert.equal(elements(field).length, 1);
    assertIcon(elements(field)[0]!, elements(mField)[0]!, 'follow');
    assert.equal(text(field), '');
    assert.ok(field.attrs['aria-label'], 'named for assistive technology');
  }
});

test('the labels are the mockup\'s in en and zh-TW', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const app = render({ snap: { on: true, grid: 'adapt', type: 'grid' } }, locale);
    const mockup = mockupToolbar(lang);
    for (const id of ['snap', 'grid-type']) assert.equal(text(part(app, id)), text(part(mockup, id)), `${locale}: ${id}`);
    for (const id of ['tool-1', 'tool-2', 'tool-4', 'tool-5', 'tool-6', 'tool-7', 'tool-9']) assert.equal(text(part(app, id)), text(part(mockup, id)), `${locale}: ${id}`);
  }
});

test('the ids are the mockup\'s minus the pending parts\'; no media button, no Delete clip button', () => {
  const app = render();
  const ids = (root: Element) => findAll(root, byAttr('data-part')).map((el) => el.attrs['data-part']!).sort();
  // The pill (m5b-ui-ghosts) is there only with a reviewable plan.
  assert.deepEqual(ids(app), ids(mockupToolbar()).filter((id) => !pending(id) && id !== 'proposal-pill'));
  assert.deepEqual(ids(render({ pill: { lead: 'x', steps: '1 step', on: true, onToggle: noop } })), ids(mockupToolbar()).filter((id) => !pending(id)));
  assert.deepEqual(ids(app), ['auto-scroll', 'grid-type', 'snap', 'tool-1', 'tool-2', 'tool-3', 'tool-4', 'tool-5', 'tool-6', 'tool-7', 'tool-9', 'toolbar', 'tools'].sort());
  const testids = findAll(app, byAttr('data-testid')).map((el) => el.attrs['data-testid']!);
  for (const id of ['tool-select', 'tool-range', 'tool-split', 'tool-glue', 'tool-erase', 'tool-zoom', 'tool-mute', 'tool-play', 'snap-toggle', 'grid-type', 'auto-scroll', 'timeline-error']) assert.ok(testids.includes(id), id);
  assert.ok(!testids.some((id) => id === 'media-pool' || id.startsWith('pool-') || id === 'delete-clip'), testids.join(' '));
  // No refusal: the line is there, empty.
  assert.equal(text(find(app, byAttr('data-testid', 'timeline-error'))), '');
  const refused = render({ error: { code: 'revision_mismatch', message: 'stale' } });
  assert.match(text(find(refused, byAttr('data-testid', 'timeline-error'))), /revision_mismatch|stale|\S/);
  assert.equal(find(refused, byAttr('data-testid', 'timeline-error')).attrs['data-code'], 'revision_mismatch');
});

test('an engine without the tools, snap or the transport keeps their boxes, empty (UI redesign 3.0)', () => {
  const app = render({ gates: NONE });
  const ids = findAll(app, byAttr('data-part')).map((el) => el.attrs['data-part']);
  assert.deepEqual(ids.sort(), ['toolbar', 'tools']);
  const tools = elements(part(app, 'tools'));
  assert.equal(tools.length, 9, 'every tool keeps its box');
  tools.forEach((box, i) => assertEmptyBox(box, `tool ${i + 1}`));
  const row = ported(app);
  // Every box but the pill's, which is not in the DOM without a reviewable plan (UI redesign 3.0).
  assert.equal(row.length, elements(mockupToolbar()).length - 1, 'no field collapses');
  for (const box of row.slice(1, 4)) assertEmptyBox(box, 'a field');
  for (const id of ['tool-select', 'tool-range', 'tool-split', 'tool-glue', 'tool-erase', 'tool-zoom', 'tool-mute', 'tool-play', 'snap-toggle', 'grid-type', 'auto-scroll']) assert.ok(!findAll(app, byAttr('data-testid', id)).length, id);
  // Glue alone missing (no clip.trim): its box is the empty tool box, the others stay.
  const noGlue = render({ gates: { ...ALL, glue: false } });
  assert.deepEqual(classes(elements(part(noGlue, 'tools'))[3]!), ['tool-empty']);
  assertEmptyBox(elements(part(noGlue, 'tools'))[3]!, 'tool 4');
  assert.equal(part(noGlue, 'tool-5').attrs['data-testid'], 'tool-erase');
});

// m6a-ui-tools (UI redesign 3.0, 3.2): without features.clipMute or the
// command clip.set_mute, the Mute tool is not in the DOM and its box is the
// empty .tool-empty box, while Range Selection, Zoom and Play, which need no
// clip mute, are rendered.
test('without clip mute, tool 7 is an empty box and tools 2, 6 and 9 are rendered', () => {
  const app = render({ gates: { ...ALL, mute: false } });
  const tools = elements(part(app, 'tools'));
  assert.deepEqual(classes(tools[6]!), ['tool-empty']);
  assertEmptyBox(tools[6]!, 'tool 7');
  assert.ok(!findAll(app, byAttr('data-part', 'tool-7')).length, 'no tool-7 id');
  assert.ok(!findAll(app, byAttr('data-testid', 'tool-mute')).length);
  for (const id of ['tool-2', 'tool-6', 'tool-9']) assert.equal(part(app, id).tag, 'button', id);
});

// The Play tool without a device (UI redesign 3.0: disabled with a tooltip
// naming the reason); the Mute tool under the edit guard (4.5 C5); Range
// Selection, Zoom and Play are not held by the guard.
test('Play is disabled with the transport\'s reason as its title; Mute is disabled with the guard\'s reason while a branch is heard', () => {
  const reason = 'No audio device is running, so the transport is unavailable';
  const noDevice = part(render({ playUnavailable: reason }), 'tool-9');
  assert.ok('disabled' in noDevice.attrs);
  assert.equal(noDevice.attrs.title, reason);
  const free = part(render(), 'tool-9');
  assert.ok(!('disabled' in free.attrs));
  assert.match(free.attrs.title ?? '', /Play/);
  const markup = (heard: string | null) =>
    find(
      parse(
        renderToStaticMarkup(
          <HeardContext.Provider value={heard}>
            <Toolbar {...props()} />
          </HeardContext.Provider>,
        ),
      ),
      byClass('arr-toolbar'),
    );
  const guarded = markup('p1');
  const guard = translator('en')(GUARD_REASON);
  assert.ok('disabled' in part(guarded, 'tool-7').attrs);
  assert.equal(part(guarded, 'tool-7').attrs.title, guard);
  for (const id of ['tool-2', 'tool-6', 'tool-9', 'tool-1']) assert.ok(!('disabled' in part(guarded, id).attrs), id);
  assert.ok(!('disabled' in part(markup('main'), 'tool-7').attrs));
});

// Each new tool names itself and its key (tipWithKey), as tools 1 to 5 do.
test('tools 2, 6, 7 and 9 are named and their tooltips give their keys', () => {
  const app = render();
  const names: Record<string, RegExp> = { 'tool-2': /Range/, 'tool-6': /Zoom/, 'tool-7': /Mute/, 'tool-9': /Play/ };
  for (const [id, name] of Object.entries(names)) {
    const el = part(app, id);
    assert.match(el.attrs['aria-label'] ?? '', name, id);
    assert.match(el.attrs.title ?? '', new RegExp(`\\(${id.slice(5)}\\)`), id);
  }
  const zh = render({}, 'zh-Hant');
  assert.equal(part(zh, 'tool-6').attrs['aria-label'], '縮放');
  assert.equal(part(zh, 'tool-7').attrs['aria-label'], '靜音');
  assert.equal(part(zh, 'tool-9').attrs['aria-label'], '播放');
  assert.equal(part(zh, 'tool-2').attrs['aria-label'], '範圍');
});

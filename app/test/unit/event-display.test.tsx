// The event display ported from the mockup (m5-ui-port-arrange-canvas;
// mockup.html lines 281-287; docs/harness/agent-rules.md, "UI fidelity"): the
// DOM structure, class names and ids are the mockup's, so ui/project-zone.css
// lays it out.
//
//   div.arr-body[arrange]
//     the track list (not ported here: m5-ui-port-track-list), its divider
//     div.lanes[event-display]
//       canvas#tl                  draw()'s surface (the content layer)
//       div.hscroll[scroll-zoom]   i (the scroll thumb), u (the zoom)
//
// Extras the mockup does not have, allowed as extras only: the overlay canvas
// (the second layer of UI redesign 5.2), the drag tooltip, and the zoom's
// range input inside u. The track list's marker row is the mockup's
// div.mk[marker-head] with the marker track (m5b-ui-markers), else an empty
// box (UI redesign 3.0): no role, not focusable, hidden, no data-part, no text.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { CommandRegistry } from '../../src/renderer/keys/commands';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { PeaksCache } from '../../src/renderer/model/peaks-cache';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { editGates, Timeline, zoomAt, zoomValue } from '../../src/renderer/timeline/Timeline';
import { MAX_FRAMES_PER_PIXEL } from '../../src/renderer/timeline/zoom';
import { sampleSnapshot } from './support/timeline';
import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import { clipMenuItems, spaceMenuItems } from '../../src/renderer/timeline/clip-menu';
import { EventDisplayMenuView } from '../../src/renderer/timeline/EventDisplayMenu';
import { MenuItems } from '../../src/renderer/timeline/RulerMenu';
import { clipMenuMarkup, spaceMenuMarkup } from './support/arrange-mockup';
import { byClass, classes, elements, find, findAll, parse as parseDoc, sig, text, type Element } from './support/mockup';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const NO_MARKERS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-no-markers.json'), 'utf8')) as Capabilities;
const MOCKUP = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-11-13-siann-ui-redesign', 'mockup.html'), 'utf8');

function fakeClient(): SessionClient {
  const snapshot = sampleSnapshot();
  const model = {
    getSnapshot: () => snapshot,
    getView: () => ({ snapshot, gesture: null, overlaid: null }),
    select: (ref: string) => snapshot.entities[ref],
    subscribe: () => () => undefined,
  };
  return {
    model,
    execute: async () => undefined,
    request: async () => undefined,
    subscribe: () => () => undefined,
    getState: () => ({ sessionId: 'ses_test' }),
  } as unknown as SessionClient;
}

function render(caps: Capabilities = FULL): string {
  return renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <Timeline client={fakeClient()} peaks={{ get: () => undefined, subscribe: () => () => undefined } as unknown as PeaksCache} commands={new CommandRegistry()} />
    </CapabilitiesContext.Provider>,
  );
}

// An opening tag as "tag#id.class1.class2[data-part]".
function tagOf(whole: string): string {
  const [, tag, attrs] = /^<([a-z0-9]+)((?:\s[^>]*)?)\/?>$/.exec(whole)!;
  const id = /\sid="([^"]*)"/.exec(attrs!)?.[1];
  const cls = /\sclass="([^"]*)"/.exec(attrs!)?.[1]?.trim().split(/\s+/).filter(Boolean) ?? [];
  const part = /\sdata-part="([^"]*)"/.exec(attrs!)?.[1];
  return `${tag}${id ? `#${id}` : ''}${cls.map((c) => `.${c}`).join('')}${part ? `[${part}]` : ''}`;
}

// The element starting at the first match of `open`, as its markup.
function element(markup: string, open: RegExp): string {
  const at = markup.search(open);
  assert.ok(at >= 0, `${open} in ${markup.slice(0, 400)}`);
  let depth = 0;
  const re = /<(\/?)([a-z0-9]+)((?:\s[^>]*)?)>/g;
  re.lastIndex = at;
  for (let m = re.exec(markup); m; m = re.exec(markup)) {
    const voidTag = /^(input|br|img|meta|link)$/.test(m[2]!) || m[0].endsWith('/>');
    if (m[1]) {
      depth -= 1;
      if (depth === 0) return markup.slice(at, m.index + m[0].length);
    } else if (!voidTag) depth += 1;
  }
  throw new Error(`unclosed ${open}`);
}

// The direct children of an element's markup, as tag strings.
function children(markup: string): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const m of markup.matchAll(/<(\/?)([a-z0-9]+)((?:\s[^>]*)?)>/g)) {
    const voidTag = /^(input|br|img|meta|link)$/.test(m[2]!) || m[0].endsWith('/>');
    if (m[1]) {
      depth -= 1;
      continue;
    }
    if (depth === 1) out.push(tagOf(m[0]));
    if (!voidTag) depth += 1;
  }
  return out;
}

// The mockup's event display, from the app.innerHTML template.
const MOCKUP_LANES = (() => {
  const line = MOCKUP.split('\n').find((l) => l.includes('class="lanes"'))!;
  const html = line.trim().replace(/\$\{dp\('([a-z0-9-]+)'\)\}/g, 'data-part="$1"');
  return element(html, /<div class="lanes"/);
})();

test('the event display is the mockup\'s: .lanes holding canvas#tl first, .hscroll with its i, and the zoom control', () => {
  const markup = render();
  const lanes = element(markup, /<div class="lanes"/);
  assert.match(lanes, /^<div class="lanes" data-testid="event-display" data-part="event-display"[^>]*>/);
  const mockup = children(MOCKUP_LANES);
  // The mockup draws: <canvas id="tl"> and <div class="hscroll" data-part="scroll-zoom"><i></i><u></u></div>.
  assert.deepEqual(mockup, ['canvas#tl', 'div.hscroll[scroll-zoom]']);
  const app = children(lanes);
  // m5c-ui-toolbar-ruler: the zoom control (.zoomer, toolbar-a) is the third extra.
  // The drag tooltip is the shared two-line .tooltip (11.1), placed by its own .drag-tooltip.
  const extras = ['canvas.timeline-layer.timeline-overlay', 'div.tooltip.drag-tooltip', 'div.zoomer'];
  assert.deepEqual(app.filter((tag) => !extras.includes(tag)), mockup, 'the mockup\'s children in its order');
  assert.deepEqual(app.filter((tag) => extras.includes(tag)), extras, 'the two extras');
  assert.equal(app[0], 'canvas#tl', 'the content canvas first');
  assert.match(lanes, /<canvas id="tl" data-testid="timeline-content"><\/canvas>/);
  assert.match(lanes, /<canvas class="timeline-layer timeline-overlay" data-testid="timeline-canvas"><\/canvas>/);
  // .hscroll: the mockup's i; its u (the old zoom handle) is no longer rendered
  // since the slider moved to the zoom control (UI redesign 3.2, 11.1).
  const hscroll = element(lanes, /<div class="hscroll"/);
  assert.deepEqual(children(element(MOCKUP_LANES, /<div class="hscroll"/)), ['i', 'u']);
  assert.deepEqual(children(hscroll), ['i']);
  // The old classes are gone.
  assert.doesNotMatch(markup, /class="[^"]*\b(event-display|arrange|zoom-slider)\b/);
});

test('the arrange body is .arr-body[arrange] with the track list, its divider and the event display', () => {
  const markup = render();
  const body = element(markup, /<div class="arr-body"/);
  assert.match(body, /^<div class="arr-body" data-part="arrange" style="grid-template-columns:[^"]*var\(--divider-w\) minmax\(0, 1fr\)"/);
  const kids = children(body);
  assert.equal(kids.length, 3);
  assert.equal(kids[0], 'div.headers[track-list]');
  assert.equal(kids[2], 'div.lanes[event-display]');
});

// m5b-ui-markers: with features.markers and the marker commands the row's
// element is the mockup's div.mk[marker-head] (its flag icon and label).
test("with the marker track, the track list has the mockup's div.mk[marker-head] between its head and its body", () => {
  const list = element(render(), /<div class="headers"/);
  // m5c-ui-toolbar-ruler: .marker-head is the marker head's own root class (its buttons' scope in shell.css).
  assert.deepEqual(children(list), ['div.corner[track-list-head]', 'div.mk.marker-head[marker-head]', 'div.track-list-body']);
  const head = element(list, /<div class="mk marker-head"/);
  // The flag, "Markers", the spacer and the three buttons (+ Marker, + Cycle, Go to).
  assert.deepEqual(children(head), ['svg.i.s', 'span.mk-word', 'span.spacer', 'button.mb', 'button.mb', 'button.mb']);
  assert.match(head, /<span class="mk-word" aria-hidden="true">Markers<\/span>/);
});

test('without the marker track, the track list has one empty, hidden element in the marker row, between its head and its body', () => {
  const list = element(render(NO_MARKERS), /<div class="headers"/);
  const kids = children(list);
  assert.deepEqual(kids, ['div.corner[track-list-head]', 'div', 'div.track-list-body']);
  // The marker row: no role, not focusable, hidden from assistive technology, no part id, no text, no class.
  const row = [...list.matchAll(/<div aria-hidden="true"><\/div>/g)];
  assert.equal(row.length, 1, 'one empty element');
  const at = list.indexOf(row[0]![0]);
  assert.ok(at > list.indexOf('track-list-head') && at < list.indexOf('track-list-body'));
  assert.doesNotMatch(row[0]![0], /role=|tabindex=|data-part|class=/);
});

// The zoom slider's scale (m5c-ui-toolbar-ruler: the slider is the zoom
// control's, .zoomer at the lower right; the scroll bar keeps its thumb only).
test('the zoom slider\'s fraction follows the zoom; the scroll bar has no handle of its own', () => {
  assert.equal(zoomAt(MAX_FRAMES_PER_PIXEL), 0, 'all the way out: the left end');
  assert.equal(zoomAt(1), 1, 'one frame per pixel: the right end');
  assert.equal(zoomAt(2 ** 10), 0.5, 'half the octaves');
  assert.ok(zoomAt(256) > zoomAt(512), 'zooming in moves the handle right');
  assert.equal(zoomValue(2 ** 10), 10);
  assert.equal(zoomAt(0), 1, 'clamped');
  assert.equal(zoomAt(2 ** 30), 0, 'clamped');
  assert.doesNotMatch(element(render(), /<div class="hscroll"/), /<u/);
  const css = fs.readFileSync(path.join(ROOT, 'app', 'renderer', 'shell.css'), 'utf8');
  assert.doesNotMatch(css, /\.hscroll u\b/, 'no handle rule left in shell.css');
});

// m5c-ui-clips-automation (UI redesign 11.1, "The clip's menu", "The menu of
// empty space"): both menus are the shared .menu as event-display-a writes
// them: .mh, button.mi with its key in kbd or its reason in small, hr between
// groups; the mockup's "需要引擎" rename item is not design (11.2) and is absent.
const sigs = (el: Element): string[] => elements(el).map((c) => sig(c));
const kids = (el: Element): string[] => elements(el).map((c) => c.tag);
const zhT = translator('zh-Hant');
const MENU_GATES = editGates(capabilitySelector(FULL));

test('the clip menu is event-display-a\'s markup: .mh, the items with kbd, hr between the groups', () => {
  const items = clipMenuItems(
    { count: 1, title: 'Chorus A · take 3', muted: false, gates: MENU_GATES, locators: true, loop: true, editor: true, media: true, cursorInside: true, glue: true, device: true, guard: null },
    zhT,
    'other',
  );
  const app = elements(parseDoc(renderToStaticMarkup(<EventDisplayMenuView t={zhT} label="x" testid="clip-menu" header="Chorus A · take 3" items={items} onChoose={() => undefined} />)))[0]!;
  const mockup = clipMenuMarkup();
  assert.ok(classes(app).includes('menu'));
  assert.equal(app.attrs.role, 'menu');
  // The mockup's children without its engine-wanting rename item.
  const theirs = sigs(mockup).filter((s) => s !== 'button.mi.off');
  assert.deepEqual(sigs(app), theirs);
  const buttons = elements(app).filter((c) => c.tag === 'button');
  const mockButtons = elements(mockup).filter((c) => c.tag === 'button' && !classes(c).includes('off'));
  assert.deepEqual(buttons.map(kids), mockButtons.map(kids), 'kbd where the mockup has one');
  const label = (b: Element) => b.children.filter((c): c is string => typeof c === 'string').join('');
  assert.deepEqual(buttons.slice(0, 5).map(label), ['剪下', '複製', '複製一份', '重複…', '刪除']);
  assert.equal(text(find(app, byClass('mh'))), 'Chorus A · take 3');
  assert.ok(buttons.every((b) => b.attrs.role === 'menuitem'));
});

test('a disabled item is aria-disabled with its reason in small; choosing it does nothing', () => {
  const items = clipMenuItems(
    { count: 2, title: 'x', muted: false, gates: MENU_GATES, locators: true, loop: true, editor: true, media: true, cursorInside: false, glue: true, device: true, guard: null },
    translator('en'),
    'other',
  );
  const app = elements(parseDoc(renderToStaticMarkup(<EventDisplayMenuView t={translator('en')} label="x" testid="clip-menu" header="2 clips" items={items} onChoose={() => undefined} />)))[0]!;
  const split = find(app, (el) => el.attrs['data-testid'] === 'clip-menu-split');
  assert.equal(split.attrs['aria-disabled'], 'true');
  assert.deepEqual(kids(split), ['small']);
  assert.equal(text(find(split, (el) => el.tag === 'small')), 'The cursor is not over a selected clip');
  // The rendered buttons' handlers: the disabled one chooses nothing, an enabled one chooses its id.
  const chosen: string[] = [];
  const buttonsOf = (node: unknown): Array<{ props: Record<string, unknown> }> => {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(buttonsOf);
    const element = node as { type?: unknown; props?: Record<string, unknown> };
    if (element.type === 'button') return [element as { props: Record<string, unknown> }];
    return buttonsOf(element.props?.children);
  };
  const tree = MenuItems({ t: translator('en'), items, testid: 'clip-menu', onChoose: (id) => chosen.push(id) });
  for (const button of buttonsOf(tree)) (button.props.onClick as () => void)();
  assert.ok(!chosen.includes('split'), 'the disabled item');
  assert.ok(chosen.includes('cut') && chosen.includes('delete'));
});

test('the empty-space menu: the mockup\'s groups, the tools under .mh as radios, the active one .chk', () => {
  const items = spaceMenuItems(
    { clipboard: true, gates: MENU_GATES, locate: true, markers: true, importable: true, media: true, tool: 'select', tools: ['select', 'range', 'split'], disabledTools: {}, guard: null },
    zhT,
    'other',
  );
  const app = elements(parseDoc(renderToStaticMarkup(<EventDisplayMenuView t={zhT} label="x" testid="event-display-menu" header={null} items={items} onChoose={() => undefined} />)))[0]!;
  const mockup = spaceMenuMarkup();
  // The app adds Media (the old menu's item) to the third group.
  const theirs = sigs(mockup);
  const mine = sigs(app);
  assert.deepEqual(mine.filter((s, i) => !(s === 'button.mi' && i === 9)), theirs);
  assert.equal(app.attrs['data-testid'], 'event-display-menu');
  const media = find(app, (el) => el.attrs['data-testid'] === 'menu-open-media');
  assert.equal(text(media).startsWith('媒體'), true);
  const radios = findAll(app, (el) => el.attrs.role === 'menuitemradio');
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map((r) => r.attrs['aria-checked']), ['true', 'false', 'false']);
  assert.ok(classes(radios[0]!).includes('chk'));
  assert.equal(text(find(app, byClass('mh'))), '工具');
});

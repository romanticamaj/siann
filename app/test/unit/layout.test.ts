// The zone layout reducer (m5-ui-shell; UI redesign spec 2.3 and 2.4): pure
// functions over the stored layout (siann.layout.v1) and the window size.
// The stored layout is what the user chose; the effective layout is what a
// window of this size shows (the event display keeps 360x320 px, small
// windows start with zones collapsed, the right zone becomes a drawer) and
// never rewrites the stored one.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARROW_STEP,
  ARROW_STEP_LARGE,
  DEFAULT_LAYOUT,
  DEFAULT_SIZES,
  INSPECTOR_SECTIONS,
  EVENT_MIN_HEIGHT,
  EVENT_MIN_WIDTH,
  LAYOUT_KEY,
  PROJECT_CHROME,
  STATUS_BAR,
  TOP_BAR,
  TRACK_LIST_DEFAULT,
  TRACK_LIST_MAX,
  TRACK_LIST_MIN,
  effectiveLayout,
  initialShellState,
  rightTab,
  limits,
  nextTab,
  parseLayout,
  reduce,
  serializeLayout,
  shownRightTab,
  viewFor,
  type Layout,
  type ShellAction,
  type ShellState,
  type Viewport,
  type Zone,
} from '../../src/renderer/shell/layout';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import type { ClipEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { RecordState } from '../../src/renderer/model/record';
import { TakeLaneLatch } from '../../src/renderer/timeline/take-lanes';
import { clip, snapshotOf, track } from './support/timeline';

const WIDE: Viewport = { width: 1440, height: 900 };

function run(state: ShellState, ...actions: ShellAction[]): ShellState {
  return actions.reduce(reduce, state);
}

const start = () => initialShellState(DEFAULT_LAYOUT);

test('the defaults are 216, 280 and 348 px, nothing collapsed, under siann.layout.v1', () => {
  assert.equal(LAYOUT_KEY, 'siann.layout.v1');
  assert.deepEqual(DEFAULT_SIZES, { channel: 148, left: 216, lower: 280, right: 348 });
  assert.deepEqual(DEFAULT_LAYOUT.sizes, DEFAULT_SIZES);
  // The Channel zone (m5b-ui-editor-channel) is off by default.
  assert.deepEqual(DEFAULT_LAYOUT.collapsed, { channel: true, left: false, lower: false, right: false });
  assert.deepEqual(DEFAULT_LAYOUT.tabs, { channel: 'channel', left: 'track', lower: 'mixconsole', right: 'plans' });
  assert.equal(DEFAULT_LAYOUT.stripWidth, 'normal');
  assert.deepEqual(DEFAULT_LAYOUT.trackHeights, {});
  const shown = effectiveLayout(start(), WIDE);
  for (const zone of ['left', 'lower', 'right'] as const) {
    assert.equal(shown.zones[zone].visible, true, zone);
    assert.equal(shown.zones[zone].size, DEFAULT_SIZES[zone], zone);
  }
  assert.equal(shown.zones.right.drawer, false);
});

test('the ranges: left 180-420, right 300-560, lower 160 up to what leaves the event display 320 px high', () => {
  assert.deepEqual(limits('left', WIDE), { min: 180, max: 420 });
  assert.deepEqual(limits('right', WIDE), { min: 300, max: 560 });
  const lower = limits('lower', WIDE);
  assert.equal(lower.min, 160);
  // Top bar, status bar, the project zone's toolbar and info line, one divider.
  assert.equal(lower.max, WIDE.height - TOP_BAR - STATUS_BAR - PROJECT_CHROME - EVENT_MIN_HEIGHT - 1);
  assert.equal(TOP_BAR, 48);
  assert.equal(STATUS_BAR, 24);
  assert.equal(EVENT_MIN_HEIGHT, 320);
  assert.equal(EVENT_MIN_WIDTH, 360);
  // Never below its minimum, however small the window.
  assert.equal(limits('lower', { width: 960, height: 600 }).max, 160);
});

test('a drag clamps to the range of each zone', () => {
  const cases: Array<[Zone, number, number]> = [
    ['left', 300, 300],
    ['left', 900, 420],
    ['left', 180, 180],
    ['right', 400, 400],
    ['right', 1000, 560],
    ['right', 300, 300],
    ['lower', 200, 200],
    ['lower', 2000, limits('lower', WIDE).max],
    ['lower', 160, 160],
  ];
  for (const [zone, size, expected] of cases) {
    const next = reduce(start(), { type: 'resize', zone, size, viewport: WIDE });
    assert.equal(next.layout.sizes[zone], expected, `${zone} ${size}`);
    assert.equal(next.layout.collapsed[zone], false, `${zone} ${size}`);
  }
});

test('a drag below the minimum collapses; restore returns the last size', () => {
  for (const zone of ['left', 'lower', 'right'] as const) {
    const sized = reduce(start(), { type: 'resize', zone, size: limits(zone, WIDE).min + 24, viewport: WIDE });
    const collapsed = reduce(sized, { type: 'resize', zone, size: limits(zone, WIDE).min - 1, viewport: WIDE });
    assert.equal(collapsed.layout.collapsed[zone], true, zone);
    assert.equal(effectiveLayout(collapsed, WIDE).zones[zone].visible, false, zone);
    const restored = reduce(collapsed, { type: 'show', zone, viewport: WIDE });
    assert.equal(restored.layout.collapsed[zone], false, zone);
    assert.equal(restored.layout.sizes[zone], limits(zone, WIDE).min + 24, `${zone} keeps its last size`);
    // A toggle twice is the same round trip.
    const toggled = run(sized, { type: 'toggle', zone, viewport: WIDE }, { type: 'toggle', zone, viewport: WIDE });
    assert.deepEqual(toggled.layout, sized.layout, zone);
  }
});

test('an arrow step moves a boundary by 8 px inside the range', () => {
  assert.equal(ARROW_STEP, 8);
  const grown = reduce(start(), { type: 'step', zone: 'left', direction: 1, viewport: WIDE });
  assert.equal(grown.layout.sizes.left, 224);
  const shrunk = reduce(start(), { type: 'step', zone: 'right', direction: -1, viewport: WIDE });
  assert.equal(shrunk.layout.sizes.right, 340);
  const atMax = reduce(
    reduce(start(), { type: 'resize', zone: 'left', size: 418, viewport: WIDE }),
    { type: 'step', zone: 'left', direction: 1, viewport: WIDE },
  );
  assert.equal(atMax.layout.sizes.left, 420);
  const atMin = reduce(
    reduce(start(), { type: 'resize', zone: 'lower', size: 164, viewport: WIDE }),
    { type: 'step', zone: 'lower', direction: -1, viewport: WIDE },
  );
  assert.equal(atMin.layout.sizes.lower, 160);
  assert.equal(atMin.layout.collapsed.lower, false, 'a key step never collapses');
});

test('Shift+arrow moves a boundary by 32 px; Home and End take it to its minimum and maximum', () => {
  assert.equal(ARROW_STEP_LARGE, 32);
  const grown = reduce(start(), { type: 'step', zone: 'left', direction: 1, large: true, viewport: WIDE });
  assert.equal(grown.layout.sizes.left, 248);
  const shrunk = reduce(start(), { type: 'step', zone: 'lower', direction: -1, large: true, viewport: WIDE });
  assert.equal(shrunk.layout.sizes.lower, 248);
  for (const zone of ['left', 'lower', 'right'] as const) {
    const { min, max } = limits(zone, WIDE);
    const low = reduce(start(), { type: 'edge', zone, edge: 'min', viewport: WIDE });
    assert.equal(low.layout.sizes[zone], min, `${zone} Home`);
    assert.equal(low.layout.collapsed[zone], false, `${zone} Home never collapses`);
    const high = reduce(start(), { type: 'edge', zone, edge: 'max', viewport: WIDE });
    assert.equal(high.layout.sizes[zone], max, `${zone} End`);
    // A hidden zone is shown at the edge.
    const hidden = reduce(start(), { type: 'hide', zone, viewport: WIDE });
    assert.equal(reduce(hidden, { type: 'edge', zone, edge: 'min', viewport: WIDE }).layout.collapsed[zone], false, zone);
  }
});

test('reset returns the default size and shows the zone', () => {
  for (const zone of ['left', 'lower', 'right'] as const) {
    const moved = run(
      start(),
      { type: 'resize', zone, size: limits(zone, WIDE).min + 40, viewport: WIDE },
      { type: 'hide', zone, viewport: WIDE },
    );
    const reset = reduce(moved, { type: 'reset', zone, viewport: WIDE });
    assert.equal(reset.layout.sizes[zone], DEFAULT_SIZES[zone], zone);
    assert.equal(reset.layout.collapsed[zone], false, zone);
  }
});

test('the project zone has no collapse action', () => {
  const state = start();
  const project = 'project' as unknown as Zone;
  for (const type of ['toggle', 'hide', 'resize', 'step', 'reset'] as const) {
    const action = { type, zone: project, size: 0, direction: -1, viewport: WIDE } as unknown as ShellAction;
    assert.equal(reduce(state, action), state, type);
  }
  assert.equal('project' in effectiveLayout(state, WIDE).zones, false);
});

test('tabs: showTab shows a zone on a tab, and hides it when it already shows that tab', () => {
  const hidden = reduce(start(), { type: 'hide', zone: 'lower', viewport: WIDE });
  const shown = reduce(hidden, { type: 'showTab', zone: 'lower', tab: 'mixconsole', viewport: WIDE });
  assert.equal(effectiveLayout(shown, WIDE).zones.lower.visible, true);
  assert.equal(shown.layout.tabs.lower, 'mixconsole');
  const again = reduce(shown, { type: 'showTab', zone: 'lower', tab: 'mixconsole', viewport: WIDE });
  assert.equal(effectiveLayout(again, WIDE).zones.lower.visible, false);
});

// Ctrl+Alt+P and the Plans button only show the right zone on the Plans tab
// (UI redesign spec 2.1 and 3.6): pressed again they leave it shown, unlike
// Ctrl+Alt+R (a toggle) and Alt+F3 / F3 (show, then hide).
test('tabs: openTab shows a zone on a tab and leaves it shown when it already shows that tab', () => {
  const right = reduce(reduce(start(), { type: 'hide', zone: 'right', viewport: WIDE }), {
    type: 'openTab',
    zone: 'right',
    tab: 'plans',
    viewport: WIDE,
  });
  assert.equal(effectiveLayout(right, WIDE).zones.right.visible, true);
  assert.equal(right.layout.tabs.right, 'plans');
  const again = reduce(right, { type: 'openTab', zone: 'right', tab: 'plans', viewport: WIDE });
  assert.equal(effectiveLayout(again, WIDE).zones.right.visible, true);
  assert.deepEqual(again, right);
});

// m5b-ui-meter (UI redesign 2.1: the right zone's tabs are Plans, Media,
// Meter): the Meter tab is a right-zone tab, kept in siann.layout.v1; an
// engine without features.loudness has no Meter tab, so the zone shows Plans
// while the stored choice stays.
test('the Meter tab is a right-zone tab: selected, toggled, stored, and shown as Plans when the engine has no loudness', () => {
  const meter = reduce(start(), { type: 'tab', zone: 'right', tab: 'meter' });
  assert.equal(meter.layout.tabs.right, 'meter');
  assert.equal(reduce(meter, { type: 'tab', zone: 'right', tab: 'nonsense' }), meter, 'an unknown tab is refused');
  // Selected again with showTab it hides the zone, as the other tabs do.
  const hidden = reduce(meter, { type: 'showTab', zone: 'right', tab: 'meter', viewport: WIDE });
  assert.equal(effectiveLayout(hidden, WIDE).zones.right.visible, false);
  const shown = reduce(hidden, { type: 'showTab', zone: 'right', tab: 'meter', viewport: WIDE });
  assert.equal(effectiveLayout(shown, WIDE).zones.right.visible, true);
  // openTab plans (Ctrl+Alt+P, the Plans button) comes back to Plans.
  assert.equal(reduce(meter, { type: 'openTab', zone: 'right', tab: 'plans', viewport: WIDE }).layout.tabs.right, 'plans');
  // Kept in siann.layout.v1.
  assert.equal(parseLayout(serializeLayout(meter.layout)).tabs.right, 'meter');
  assert.equal(parseLayout(JSON.stringify({ tabs: { right: 'meter' } })).tabs.right, 'meter');
  assert.equal(parseLayout(JSON.stringify({ tabs: { right: 'mixer' } })).tabs.right, 'plans');
  // What the zone shows: the stored tab when the engine has it, Plans otherwise.
  assert.equal(shownRightTab('meter', { meter: true }), 'meter');
  assert.equal(shownRightTab('meter', { meter: false }), 'plans');
  assert.equal(shownRightTab('plans', { meter: true }), 'plans');
});

test('the event display keeps 360x320: the lower zone, then the right, then the left give way, the stored layout untouched', () => {
  const big = run(
    start(),
    { type: 'resize', zone: 'left', size: 420, viewport: WIDE },
    { type: 'resize', zone: 'right', size: 560, viewport: WIDE },
    { type: 'resize', zone: 'lower', size: limits('lower', WIDE).max, viewport: WIDE },
  );
  // 1300 wide: 1300 - 420 - 560 - 2 = 318 < 216 + 1 + 360 (the track list,
  // its divider and the event display). The right zone gives way first.
  const narrow: Viewport = { width: 1300, height: 900 };
  const shown = effectiveLayout(big, narrow);
  const width = (s: typeof shown) =>
    narrow.width -
    (s.zones.left.visible ? s.zones.left.size + 1 : 0) -
    (s.zones.right.visible && !s.zones.right.drawer ? s.zones.right.size + 1 : 0);
  assert.ok(width(shown) >= TRACK_LIST_DEFAULT + 1 + EVENT_MIN_WIDTH, `project zone ${width(shown)} px wide`);
  assert.equal(shown.zones.left.size, 420, 'the left zone gives way last');
  assert.ok(shown.zones.right.size < 560);
  assert.equal(big.layout.sizes.right, 560, 'the stored layout is not rewritten');
  // Vertically: a shorter window shrinks the lower zone first, then hides it.
  const short: Viewport = { width: 1440, height: 800 };
  const v = effectiveLayout(big, short);
  const eventHeight = short.height - TOP_BAR - STATUS_BAR - PROJECT_CHROME - (v.zones.lower.visible ? v.zones.lower.size + 1 : 0);
  assert.ok(eventHeight >= EVENT_MIN_HEIGHT, `event display ${eventHeight} px high`);
  assert.equal(v.zones.lower.visible, true);
  assert.equal(big.layout.sizes.lower, limits('lower', WIDE).max);
  // 600 high: at its minimum the lower zone still leaves too little; it hides.
  const opened = reduce(start(), { type: 'show', zone: 'lower', viewport: { width: 1440, height: 600 } });
  assert.equal(effectiveLayout(opened, { width: 1440, height: 600 }).zones.lower.visible, false);
  // The left zone gives way last, in a window narrower than the shell allows
  // (a browser tab): it shrinks to what leaves the track list and 360 px, then hides.
  const tab: Viewport = { width: 900, height: 900 };
  const left = reduce(big, { type: 'show', zone: 'left', viewport: tab });
  assert.equal(effectiveLayout(left, tab).zones.left.visible, true);
  assert.equal(effectiveLayout(left, tab).zones.left.size, 900 - (TRACK_LIST_DEFAULT + 1 + EVENT_MIN_WIDTH) - 1);
  const tiny: Viewport = { width: 700, height: 900 };
  assert.equal(effectiveLayout(reduce(big, { type: 'show', zone: 'left', viewport: tiny }), tiny).zones.left.visible, false);
  assert.equal(big.layout.sizes.left, 420);
});

test('small windows: the right zone is a drawer under 1280, the left starts collapsed under 1100, the lower under 760 high', () => {
  const at = (width: number, height: number) => effectiveLayout(start(), { width, height });
  assert.equal(at(1280, 900).zones.right.drawer, false);
  assert.equal(at(1279, 900).zones.right.drawer, true);
  assert.equal(at(1279, 900).zones.right.visible, false, 'the drawer starts closed');
  assert.equal(at(1100, 900).zones.left.visible, true);
  assert.equal(at(1099, 900).zones.left.visible, false);
  assert.equal(at(1440, 760).zones.lower.visible, true);
  assert.equal(at(1440, 759).zones.lower.visible, false);
  // The keys and buttons still open them, without touching the stored layout.
  const small: Viewport = { width: 1024, height: 700 };
  const opened = run(
    start(),
    { type: 'toggle', zone: 'left', viewport: small },
    { type: 'toggle', zone: 'right', viewport: small },
  );
  assert.equal(effectiveLayout(opened, small).zones.left.visible, true);
  assert.equal(effectiveLayout(opened, small).zones.right.visible, true);
  assert.equal(effectiveLayout(opened, small).zones.right.drawer, true);
  assert.deepEqual(opened.layout, DEFAULT_LAYOUT);
  const closed = reduce(opened, { type: 'toggle', zone: 'right', viewport: small });
  assert.equal(effectiveLayout(closed, small).zones.right.visible, false);
  assert.deepEqual(closed.layout, DEFAULT_LAYOUT);
});

test('serialize and parse one object; unknown or corrupt JSON falls back to the defaults', () => {
  const changed = run(
    start(),
    { type: 'resize', zone: 'left', size: 300, viewport: WIDE },
    { type: 'hide', zone: 'right', viewport: WIDE },
    { type: 'tab', zone: 'lower', tab: 'mixconsole' },
  ).layout;
  const withHeights: Layout = { ...changed, stripWidth: 'narrow', trackHeights: { ses_a: { trk_1: 96 } } };
  const text = serializeLayout(withHeights);
  const object = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(object).sort(), ['addTrack', 'autoScroll', 'automationLanes', 'automationRows', 'collapsed', 'inspector', 'monitorNotice', 'racks', 'sizes', 'snap', 'stripWidth', 'tabs', 'takeLanes', 'timeFormat', 'trackHeights', 'trackList']);
  assert.deepEqual(parseLayout(text), withHeights);
  for (const bad of [null, '', '{', 'null', '42', '[]', '"x"']) assert.deepEqual(parseLayout(bad), DEFAULT_LAYOUT, String(bad));
  // Field by field: a bad field falls back, the rest is kept.
  const partial = parseLayout(
    JSON.stringify({ sizes: { left: 'wide', lower: 200, right: -5 }, collapsed: { left: 'yes', right: true }, tabs: { lower: 'nope' }, stripWidth: 3, trackHeights: { s: { t: 'x' } } }),
  );
  assert.deepEqual(partial.sizes, { channel: 148, left: 216, lower: 200, right: 348 });
  assert.deepEqual(partial.collapsed, { channel: true, left: false, lower: false, right: true });
  assert.deepEqual(partial.tabs, DEFAULT_LAYOUT.tabs);
  assert.equal(partial.stripWidth, 'normal');
  assert.deepEqual(partial.trackHeights, { s: {} });
});

test('the same stored layout serves every session; only the reserved track heights are per session id', () => {
  const layout: Layout = { ...DEFAULT_LAYOUT, sizes: { channel: 148, left: 250, lower: 200, right: 400 }, trackHeights: { ses_a: { trk_1: 96 } } };
  const a = viewFor(layout, 'ses_a');
  const b = viewFor(layout, 'ses_b');
  assert.deepEqual({ ...a, trackHeights: null }, { ...b, trackHeights: null }, 'no lane is open in either');
  assert.deepEqual(a.sizes, layout.sizes);
  assert.deepEqual(a.trackHeights, { trk_1: 96 });
  assert.deepEqual(b.trackHeights, {});
});

test('the layout store reads and writes one key and survives storage that throws', () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  saved.set(LAYOUT_KEY, serializeLayout({ ...DEFAULT_LAYOUT, sizes: { channel: 148, left: 300, lower: 200, right: 400 } }));
  const store = createLayoutStore({ storage });
  assert.equal(store.getSnapshot().layout.sizes.left, 300);
  let calls = 0;
  const off = store.subscribe(() => (calls += 1));
  store.dispatch({ type: 'hide', zone: 'right', viewport: WIDE });
  assert.equal(calls, 1);
  assert.deepEqual([...saved.keys()], [LAYOUT_KEY]);
  assert.equal(parseLayout(saved.get(LAYOUT_KEY)!).collapsed.right, true);
  // An action that changes nothing writes nothing and notifies nobody.
  store.dispatch({ type: 'hide', zone: 'right', viewport: WIDE });
  assert.equal(calls, 1);
  off();
  const blocked = () => {
    throw new Error('blocked');
  };
  const broken = createLayoutStore({ storage: { getItem: blocked, setItem: blocked } });
  assert.deepEqual(broken.getSnapshot().layout, DEFAULT_LAYOUT);
  broken.dispatch({ type: 'hide', zone: 'left', viewport: WIDE });
  assert.equal(broken.getSnapshot().layout.collapsed.left, true);
  assert.deepEqual(createLayoutStore({ storage: null }).getSnapshot().layout, DEFAULT_LAYOUT);
});

// m5-ui-arrange: the track list / event display boundary (spec 2.3: 216 px,
// 140-420 px, never collapses) and the per-session track heights.
test('the track list is 216 px by default, drags within 140-420 and never collapses', () => {
  assert.equal(TRACK_LIST_DEFAULT, 216);
  assert.equal(TRACK_LIST_MIN, 140);
  assert.equal(TRACK_LIST_MAX, 420);
  assert.equal(DEFAULT_LAYOUT.trackList, 216);
  const at = (size: number) => reduce(start(), { type: 'trackListResize', size }).layout.trackList;
  assert.equal(at(300), 300);
  assert.equal(at(900), 420);
  assert.equal(at(100), 140, 'below the minimum it stops there');
  assert.equal(at(0), 140, 'and never collapses');
  assert.equal(at(Number.NaN), 216, 'a bad size changes nothing');
  assert.equal(at(250.6), 251);
});

test('the track list boundary keys: arrows 8 px, Shift 32 px, Home and End, Enter resets', () => {
  const step = (direction: 1 | -1, large = false, from = start()) =>
    reduce(from, { type: 'trackListStep', direction, large }).layout.trackList;
  assert.equal(step(1), 224);
  assert.equal(step(-1), 208);
  assert.equal(step(1, true), 248);
  assert.equal(step(-1, true), 184);
  const nearMin = reduce(start(), { type: 'trackListResize', size: 144 });
  assert.equal(step(-1, false, nearMin), 140);
  assert.equal(reduce(start(), { type: 'trackListEdge', edge: 'min' }).layout.trackList, 140);
  assert.equal(reduce(start(), { type: 'trackListEdge', edge: 'max' }).layout.trackList, 420);
  const moved = reduce(start(), { type: 'trackListResize', size: 333 });
  assert.equal(reduce(moved, { type: 'trackListReset' }).layout.trackList, 216);
  // The zone guard does not swallow it, and it leaves the zones alone.
  assert.deepEqual(reduce(moved, { type: 'trackListReset' }).layout.sizes, DEFAULT_SIZES);
});

test('track heights: one track or all, per session id, clamped to 24-240', () => {
  const one = reduce(start(), { type: 'trackHeight', sessionId: 'ses_a', trackId: 'trk_1', height: 96 });
  assert.deepEqual(one.layout.trackHeights, { ses_a: { trk_1: 96 } });
  const clamped = reduce(one, { type: 'trackHeight', sessionId: 'ses_a', trackId: 'trk_2', height: 5 });
  assert.deepEqual(clamped.layout.trackHeights, { ses_a: { trk_1: 96, trk_2: 24 } });
  const all = reduce(clamped, { type: 'allTrackHeights', sessionId: 'ses_a', trackIds: ['trk_1', 'trk_2', 'trk_3'], height: 500 });
  assert.deepEqual(all.layout.trackHeights, { ses_a: { trk_1: 240, trk_2: 240, trk_3: 240 } });
  const other = reduce(all, { type: 'trackHeight', sessionId: 'ses_b', trackId: 'trk_1', height: 64 });
  assert.deepEqual(other.layout.trackHeights.ses_a, { trk_1: 240, trk_2: 240, trk_3: 240 });
  assert.deepEqual(other.layout.trackHeights.ses_b, { trk_1: 64 });
  assert.deepEqual(viewFor(other.layout, 'ses_b').trackHeights, { trk_1: 64 });
  // An unchanged height is the same state (nothing to store).
  assert.equal(reduce(one, { type: 'trackHeight', sessionId: 'ses_a', trackId: 'trk_1', height: 96 }), one);
  assert.equal(reduce(start(), { type: 'trackHeight', sessionId: '', trackId: 'trk_1', height: 96 }).layout, DEFAULT_LAYOUT, 'no session, nothing stored');
});

test('the track list width and heights round-trip through siann.layout.v1; bad values fall back', () => {
  const layout: Layout = { ...DEFAULT_LAYOUT, trackList: 300, trackHeights: { ses_a: { trk_1: 96 } } };
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
  for (const bad of ['wide', -5, 0, 1000, null]) {
    const parsed = parseLayout(JSON.stringify({ trackList: bad }));
    assert.equal(parsed.trackList, bad === 1000 ? 420 : 216, String(bad));
  }
  assert.equal(parseLayout(JSON.stringify({ trackList: 100 })).trackList, 216, 'below the minimum: the default');
  const heights = parseLayout(JSON.stringify({ trackHeights: { s: { a: 500, b: 10, c: 'x' } } })).trackHeights;
  assert.deepEqual(heights, { s: { a: 240, b: 24 } });
});

// m5-ui-edit-basics (UI redesign spec 0.5, 4.5 C10 and P1-8): snap is a view
// setting of the stored layout, on with grid Adapt to Zoom by default, per
// user and never per session.
test('snap: on with grid Adapt to Zoom and type Grid by default; J toggles it and the grid type is set; both round-trip', () => {
  assert.deepEqual(DEFAULT_LAYOUT.snap, { on: true, grid: 'adapt', type: 'grid', triplet: false });
  const off = reduce(start(), { type: 'snapToggle' });
  assert.deepEqual(off.layout.snap, { on: false, grid: 'adapt', type: 'grid', triplet: false });
  assert.deepEqual(reduce(off, { type: 'snapToggle' }).layout.snap, { on: true, grid: 'adapt', type: 'grid', triplet: false });
  const bar = reduce(start(), { type: 'setGrid', grid: 'bar' });
  assert.deepEqual(bar.layout.snap, { on: true, grid: 'bar', type: 'grid', triplet: false });
  assert.equal(reduce(bar, { type: 'setGrid', grid: 'bar' }), bar, 'unchanged: the same state');
  assert.equal(reduce(bar, { type: 'setGrid', grid: 'triplet' as never }), bar, 'an unknown grid type is ignored');
  assert.deepEqual(reduce(bar, { type: 'setGrid', grid: 'beat' }).layout.snap, { on: true, grid: 'beat', type: 'grid', triplet: false });
  assert.equal(bar.layout.sizes, start().layout.sizes, 'nothing else changes');
  const layout: Layout = { ...DEFAULT_LAYOUT, snap: { on: false, grid: 'beat', type: 'events', triplet: false } };
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
});

// m5b-ui-edit-more (UI redesign 3.2, "Snap types"): the snap type menu's choice.
test('the snap type is set from its menu, persists in siann.layout.v1, and an unknown value falls back to Grid', () => {
  const events = reduce(start(), { type: 'setSnapType', snapType: 'events' });
  assert.deepEqual(events.layout.snap, { on: true, grid: 'adapt', type: 'events', triplet: false });
  assert.equal(reduce(events, { type: 'setSnapType', snapType: 'events' }), events, 'unchanged: the same state');
  assert.equal(reduce(events, { type: 'setSnapType', snapType: 'shuffle' as never }), events, 'an unknown type is ignored');
  for (const type of ['grid', 'gridRelative', 'events', 'cursor'] as const) {
    const state = reduce(start(), { type: 'setSnapType', snapType: type });
    assert.equal(parseLayout(serializeLayout(state.layout)).snap.type, type, type);
  }
  assert.equal(parseLayout(JSON.stringify({ snap: { on: false, grid: 'bar', type: 'shuffle', triplet: false } })).snap.type, 'grid');
  assert.deepEqual(parseLayout(JSON.stringify({ snap: { on: false, grid: 'bar', type: 7 } })).snap, { on: false, grid: 'bar', type: 'grid', triplet: false });
  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'setSnapType', snapType: 'cursor' });
  assert.deepEqual((JSON.parse(saved.get(LAYOUT_KEY)!) as { snap: unknown }).snap, { on: true, grid: 'adapt', type: 'cursor', triplet: false });
});

test('a stored siann.layout.v1 without snap, or with a bad one, loads with the defaults', () => {
  const stored = JSON.stringify({ sizes: { left: 250, lower: 200, right: 400 }, trackList: 300 });
  const parsed = parseLayout(stored);
  assert.deepEqual(parsed.snap, { on: true, grid: 'adapt', type: 'grid', triplet: false });
  assert.equal(parsed.trackList, 300, 'the rest is kept');
  assert.deepEqual(parseLayout(JSON.stringify({ snap: { on: 'no', grid: 'triplet' } })).snap, { on: true, grid: 'adapt', type: 'grid', triplet: false });
  assert.deepEqual(parseLayout(JSON.stringify({ snap: { on: false } })).snap, { on: false, grid: 'adapt', type: 'grid', triplet: false });
  assert.deepEqual(parseLayout(JSON.stringify({ snap: 'bar' })).snap, { on: true, grid: 'adapt', type: 'grid', triplet: false });
  // The store applies and saves it.
  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'setGrid', grid: 'bar' });
  store.dispatch({ type: 'snapToggle' });
  assert.deepEqual((JSON.parse(saved.get(LAYOUT_KEY)!) as { snap: unknown }).snap, { on: false, grid: 'bar', type: 'grid', triplet: false });
});

// m5c-ui-toolbar-ruler (UI redesign 11.1, "The grid"; Phase 1's snap state):
// the note values and Triplets are kept in siann.layout.v1 with the rest of
// the snap state; a stored layout without triplet reads false, an unknown
// grid still reads Adapt to Zoom.
test('snap.grid takes the five note values, snap.triplet round-trips and the snapTriplet action toggles it', () => {
  for (const grid of ['1/2', '1/4', '1/8', '1/16', '1/32'] as const) {
    const state = reduce(start(), { type: 'setGrid', grid });
    assert.equal(state.layout.snap.grid, grid);
    assert.equal(parseLayout(serializeLayout(state.layout)).snap.grid, grid, grid);
  }
  const on = reduce(reduce(start(), { type: 'setGrid', grid: '1/16' }), { type: 'snapTriplet' });
  assert.deepEqual(on.layout.snap, { on: true, grid: '1/16', type: 'grid', triplet: true });
  assert.deepEqual(parseLayout(serializeLayout(on.layout)).snap, { on: true, grid: '1/16', type: 'grid', triplet: true });
  const off = reduce(on, { type: 'snapTriplet' });
  assert.equal(off.layout.snap.triplet, false);
  assert.equal(parseLayout(serializeLayout(off.layout)).snap.triplet, false);
  // Without triplet, or with a bad one: false. An unknown grid: Adapt to Zoom.
  assert.equal(parseLayout(JSON.stringify({ snap: { on: true, grid: '1/8' } })).snap.triplet, false);
  assert.equal(parseLayout(JSON.stringify({ snap: { on: true, grid: '1/8', triplet: 'yes' } })).snap.triplet, false);
  assert.deepEqual(parseLayout(JSON.stringify({ snap: { on: true, grid: '1/64', triplet: true } })).snap, { on: true, grid: 'adapt', type: 'grid', triplet: true });
  // The store saves it.
  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'setGrid', grid: '1/32' });
  store.dispatch({ type: 'snapTriplet' });
  assert.deepEqual((JSON.parse(saved.get(LAYOUT_KEY)!) as { snap: unknown }).snap, { on: true, grid: '1/32', type: 'grid', triplet: true });
});

test('the zone rule reserves the track list and 360 px for the event display', () => {
  // 1440 wide, left 420, right 560: 1440 - 421 - 561 = 458 < 216 + 1 + 360.
  const big = run(
    start(),
    { type: 'resize', zone: 'left', size: 420, viewport: WIDE },
    { type: 'resize', zone: 'right', size: 560, viewport: WIDE },
  );
  const shown = effectiveLayout(big, WIDE);
  assert.equal(shown.trackList, 216);
  assert.equal(shown.zones.right.size, 1440 - 421 - (216 + 1 + 360) - 1, 'the right zone gives way');
  // A narrower track list leaves the right zone more.
  const narrowList = reduce(big, { type: 'trackListResize', size: 140 });
  assert.equal(effectiveLayout(narrowList, WIDE).zones.right.size, 1440 - 421 - (140 + 1 + 360) - 1);
});

// m5-ui-transport (UI redesign spec 3.1): auto-scroll (on by default, as in
// Cubase) and the position display's primary format (Bars+Beats by default,
// Seconds secondary) are per-viewer view state in siann.layout.v1; neither
// reaches the engine.
test('auto-scroll and the primary time format: defaults, F and the period key, kept in siann.layout.v1', () => {
  assert.equal(DEFAULT_LAYOUT.autoScroll, true);
  assert.equal(DEFAULT_LAYOUT.timeFormat, 'bars');
  const off = reduce(start(), { type: 'autoScroll' });
  assert.equal(off.layout.autoScroll, false);
  assert.equal(reduce(off, { type: 'autoScroll' }).layout.autoScroll, true);
  assert.equal(reduce(off, { type: 'autoScroll', enabled: false }), off, 'unchanged: the same state');
  const seconds = reduce(start(), { type: 'exchangeFormats' });
  assert.equal(seconds.layout.timeFormat, 'seconds');
  assert.equal(reduce(seconds, { type: 'exchangeFormats' }).layout.timeFormat, 'bars');
  // The zones are untouched.
  assert.deepEqual(seconds.layout.sizes, DEFAULT_LAYOUT.sizes);

  const layout: Layout = { ...DEFAULT_LAYOUT, autoScroll: false, timeFormat: 'seconds' };
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
  for (const bad of ['yes', 1, null]) assert.equal(parseLayout(JSON.stringify({ autoScroll: bad })).autoScroll, true, String(bad));
  for (const bad of ['beats', 1, null]) assert.equal(parseLayout(JSON.stringify({ timeFormat: bad })).timeFormat, 'bars', String(bad));
  // A layout stored before this ticket gets the defaults.
  const older = parseLayout(JSON.stringify({ trackList: 300 }));
  assert.equal(older.autoScroll, true);
  assert.equal(older.timeFormat, 'bars');

  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'autoScroll' });
  store.dispatch({ type: 'exchangeFormats' });
  assert.deepEqual([...saved.keys()], [LAYOUT_KEY]);
  const stored = JSON.parse(saved.get(LAYOUT_KEY)!) as { autoScroll: unknown; timeFormat: unknown };
  assert.equal(stored.autoScroll, false);
  assert.equal(stored.timeFormat, 'seconds');
});

// m5b-ui-inserts-master landed the rack switches (mixer-racks; UI redesign
// 3.4) with Inserts; m5b-ui-sends-buses added Routing and Sends (10.11, 25).
// m5c-ui-mixconsole (11.1, "MixConsole strips") shows up to two racks at
// once: racks.shown is a list of at most two, in the order they were lit;
// pressing a lit switch turns it off, pressing an unlit one lights it and,
// with two lit, the one lit earliest goes off. A stored string reads as a
// one-item list, null as empty, m5b-ui-inserts-master's racks.inserts as
// before; anything else, a list longer than two or with a duplicate, the
// default (Inserts alone).
test('the rack switches: Inserts lit by default, up to two lit, a third drops the earliest, a lit one pressed turns it off', () => {
  assert.deepEqual(DEFAULT_LAYOUT.racks, { shown: ['inserts'] });
  const off = reduce(start(), { type: 'rack', rack: 'inserts' });
  assert.deepEqual(off.layout.racks, { shown: [] }, 'the lit switch pressed: none lit');
  assert.deepEqual(reduce(off, { type: 'rack', rack: 'inserts' }).layout.racks, { shown: ['inserts'] });
  const sends = reduce(start(), { type: 'rack', rack: 'sends' });
  assert.deepEqual(sends.layout.racks, { shown: ['inserts', 'sends'] }, 'another pressed lights it beside the first');
  const routing = reduce(sends, { type: 'rack', rack: 'routing' });
  assert.deepEqual(routing.layout.racks, { shown: ['sends', 'routing'] }, 'a third lit: the one lit earliest goes off');
  assert.deepEqual(reduce(routing, { type: 'rack', rack: 'sends' }).layout.racks, { shown: ['routing'] }, 'a lit one pressed goes off, the other stays');
  assert.deepEqual(reduce(routing, { type: 'rack', rack: 'inserts' }).layout.racks, { shown: ['routing', 'inserts'] });
  // visible: adds without toggling, removes without toggling.
  assert.equal(reduce(off, { type: 'rack', rack: 'inserts', visible: false }), off, 'unchanged: the same state');
  assert.equal(reduce(sends, { type: 'rack', rack: 'sends', visible: true }), sends, 'already lit: the same state');
  assert.deepEqual(reduce(off, { type: 'rack', rack: 'routing', visible: true }).layout.racks, { shown: ['routing'] });
  assert.deepEqual(reduce(sends, { type: 'rack', rack: 'routing', visible: true }).layout.racks, { shown: ['sends', 'routing'] });
  assert.deepEqual(reduce(sends, { type: 'rack', rack: 'inserts', visible: false }).layout.racks, { shown: ['sends'] });
  assert.deepEqual(reduce(start(), { type: 'rack', rack: 'eq' as 'inserts' }).layout, DEFAULT_LAYOUT, 'an unknown rack changes nothing');
  // The zones are untouched.
  assert.deepEqual(off.layout.sizes, DEFAULT_LAYOUT.sizes);
});

test('the rack switches are parsed from every stored shape, and saved and read back', () => {
  // A layout stored before the switches has no racks: the default.
  assert.deepEqual(parseLayout(JSON.stringify({ trackList: 300 })).racks, { shown: ['inserts'] });
  const bad: unknown[] = ['no', 1, null, { inserts: 'off' }, { shown: 'eq' }, { shown: ['eq'] }, { shown: ['inserts', 'eq'] }, { shown: 3 }];
  // A list longer than two, or with a duplicate, is not a state the switches make.
  bad.push({ shown: ['routing', 'inserts', 'sends'] }, { shown: ['sends', 'sends'] });
  for (const value of bad) assert.deepEqual(parseLayout(JSON.stringify({ racks: value })).racks, { shown: ['inserts'] }, JSON.stringify(value));
  // m5b-ui-sends-buses stored one rack or null.
  for (const shown of ['routing', 'inserts', 'sends'] as const) assert.deepEqual(parseLayout(JSON.stringify({ racks: { shown } })).racks, { shown: [shown] });
  assert.deepEqual(parseLayout(JSON.stringify({ racks: { shown: null } })).racks, { shown: [] });
  // m5b-ui-inserts-master stored racks.inserts.
  assert.deepEqual(parseLayout(JSON.stringify({ racks: { inserts: false } })).racks, { shown: [] });
  assert.deepEqual(parseLayout(JSON.stringify({ racks: { inserts: true } })).racks, { shown: ['inserts'] });
  // Lists, in the order lit.
  for (const shown of [[], ['sends'], ['sends', 'routing'], ['inserts', 'sends']]) assert.deepEqual(parseLayout(JSON.stringify({ racks: { shown } })).racks, { shown });
  const layout: Layout = { ...DEFAULT_LAYOUT, racks: { shown: ['sends', 'inserts'] } };
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);

  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'rack', rack: 'routing' });
  assert.deepEqual((JSON.parse(saved.get(LAYOUT_KEY)!) as { racks: unknown }).racks, { shown: ['inserts', 'routing'] });
  // A reload reads it back.
  const reloaded = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: () => undefined } });
  assert.deepEqual(reloaded.getSnapshot().layout.racks, { shown: ['inserts', 'routing'] });
});

// m5b-ui-media: the right zone has the Plans and the Media tab (UI redesign
// 3.0, UR-5). Ctrl+P and the event display's menu open the Media tab, also
// from a collapsed right zone; on an engine without media.import a stored
// Media tab shows the Plans tab.
test('tabs: the right zone has plans and media; openTab media opens a collapsed right zone on it', () => {
  assert.deepEqual(DEFAULT_LAYOUT.tabs.right, 'plans');
  const collapsed = reduce(start(), { type: 'hide', zone: 'right', viewport: WIDE });
  assert.equal(effectiveLayout(collapsed, WIDE).zones.right.visible, false);
  const media = reduce(collapsed, { type: 'openTab', zone: 'right', tab: 'media', viewport: WIDE });
  assert.equal(effectiveLayout(media, WIDE).zones.right.visible, true);
  assert.equal(media.layout.tabs.right, 'media');
  assert.deepEqual(reduce(media, { type: 'openTab', zone: 'right', tab: 'media', viewport: WIDE }), media, 'pressed again it stays');
  const back = reduce(media, { type: 'tab', zone: 'right', tab: 'plans' });
  assert.equal(back.layout.tabs.right, 'plans');
  assert.equal(reduce(back, { type: 'tab', zone: 'right', tab: 'meter' }).layout.tabs.right, 'meter', 'the Meter tab (m5b-ui-meter)');
  // Kept under siann.layout.v1 and read back.
  assert.equal(parseLayout(serializeLayout(media.layout)).tabs.right, 'media');
  assert.equal(parseLayout(JSON.stringify({ tabs: { right: 'pool' } })).tabs.right, 'plans');
});

test('tabs: a stored Media tab falls back to Plans when the engine has no Media tab', () => {
  const media = reduce(start(), { type: 'tab', zone: 'right', tab: 'media' }).layout;
  assert.equal(rightTab(media, { media: true }), 'media');
  assert.equal(rightTab(media, { media: false }), 'plans');
  assert.equal(rightTab(DEFAULT_LAYOUT, { media: true }), 'plans');
  assert.equal(rightTab(DEFAULT_LAYOUT, { media: false }), 'plans');
});

// m5b-ui-editor-channel (UI redesign 2.1, 2.3, 2.4): the Channel zone is a
// zone of its own at the window's left edge, off by default, kept in
// siann.layout.v1, and the lower zone has the Editor tab beside MixConsole.
// m5c-ui-channel-inspector (11.1, 4A): 148 px by default, 148 to 240 px.
test('the Channel zone: 148 px, 148-240, collapsed by default; a drag below 148 collapses; steps, edges and reset', () => {
  assert.deepEqual(limits('channel', WIDE), { min: 148, max: 240 });
  assert.equal(effectiveLayout(start(), WIDE).zones.channel.visible, false, 'off by default');
  const shown = reduce(start(), { type: 'toggle', zone: 'channel', viewport: WIDE });
  assert.equal(effectiveLayout(shown, WIDE).zones.channel.visible, true);
  assert.equal(effectiveLayout(shown, WIDE).zones.channel.size, 148);
  assert.equal(reduce(shown, { type: 'resize', zone: 'channel', size: 400, viewport: WIDE }).layout.sizes.channel, 240);
  assert.equal(reduce(shown, { type: 'resize', zone: 'channel', size: 200, viewport: WIDE }).layout.sizes.channel, 200);
  const collapsed = reduce(shown, { type: 'resize', zone: 'channel', size: 147, viewport: WIDE });
  assert.equal(collapsed.layout.collapsed.channel, true);
  assert.equal(collapsed.layout.sizes.channel, 148, 'the last size is kept');
  assert.equal(reduce(shown, { type: 'step', zone: 'channel', direction: 1, viewport: WIDE }).layout.sizes.channel, 156);
  assert.equal(reduce(shown, { type: 'step', zone: 'channel', direction: -1, large: true, viewport: WIDE }).layout.sizes.channel, 148);
  assert.equal(reduce(shown, { type: 'edge', zone: 'channel', edge: 'max', viewport: WIDE }).layout.sizes.channel, 240);
  assert.equal(reduce(shown, { type: 'edge', zone: 'channel', edge: 'min', viewport: WIDE }).layout.sizes.channel, 148);
  const reset = reduce(reduce(shown, { type: 'resize', zone: 'channel', size: 220, viewport: WIDE }), { type: 'reset', zone: 'channel', viewport: WIDE });
  assert.equal(reset.layout.sizes.channel, 148);
  // Shown and hidden independently of the left zone.
  const leftHidden = reduce(shown, { type: 'hide', zone: 'left', viewport: WIDE });
  assert.equal(effectiveLayout(leftHidden, WIDE).zones.channel.visible, true);
  assert.equal(effectiveLayout(leftHidden, WIDE).zones.left.visible, false);
  assert.equal(reduce(shown, { type: 'toggle', zone: 'channel', viewport: WIDE }).layout.collapsed.channel, true);
});

test('the Channel zone round-trips through siann.layout.v1; a stored layout without it loads it off at 148 px, a stored 96 loads as 148', () => {
  const layout = run(start(), { type: 'show', zone: 'channel', viewport: WIDE }, { type: 'resize', zone: 'channel', size: 190, viewport: WIDE }).layout;
  const object = JSON.parse(serializeLayout(layout)) as { sizes: Record<string, unknown>; collapsed: Record<string, unknown> };
  assert.equal(object.sizes.channel, 190);
  assert.equal(object.collapsed.channel, false);
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
  // A layout stored before m5b-ui-editor-channel.
  const old = parseLayout(JSON.stringify({ sizes: { left: 300, lower: 200, right: 400 }, collapsed: { left: false, lower: false, right: false } }));
  assert.equal(old.collapsed.channel, true);
  assert.equal(old.sizes.channel, 148);
  assert.equal(old.sizes.left, 300);
  // A layout stored by m5b-ui-editor-channel: its 96 px default and its range are under the minimum.
  assert.equal(parseLayout(JSON.stringify({ sizes: { channel: 96 } })).sizes.channel, 148);
  assert.equal(parseLayout(JSON.stringify({ sizes: { channel: 160 } })).sizes.channel, 160);
  // Out of range: below the minimum falls back, above the maximum clamps.
  assert.equal(parseLayout(JSON.stringify({ sizes: { channel: 50 } })).sizes.channel, 148);
  assert.equal(parseLayout(JSON.stringify({ sizes: { channel: 500 } })).sizes.channel, 240);
  assert.equal(parseLayout(JSON.stringify({ collapsed: { channel: 'no' } })).collapsed.channel, true);
});

test('the event display keeps its width: the lower, the right, the left, then the Channel zone give way (to 148, then hidden), the stored layout untouched', () => {
  const big = run(
    start(),
    { type: 'show', zone: 'channel', viewport: WIDE },
    { type: 'resize', zone: 'channel', size: 240, viewport: WIDE },
    { type: 'resize', zone: 'left', size: 420, viewport: WIDE },
    { type: 'resize', zone: 'right', size: 560, viewport: WIDE },
  );
  const width = (shown: ReturnType<typeof effectiveLayout>, viewport: Viewport) =>
    viewport.width -
    (shown.zones.channel.visible ? shown.zones.channel.size + 1 : 0) -
    (shown.zones.left.visible ? shown.zones.left.size + 1 : 0) -
    (shown.zones.right.visible && !shown.zones.right.drawer ? shown.zones.right.size + 1 : 0);
  const floor = TRACK_LIST_DEFAULT + 1 + EVENT_MIN_WIDTH;
  for (const w of [1440, 1400, 1300]) {
    const viewport = { width: w, height: 900 };
    const shown = effectiveLayout(big, viewport);
    assert.ok(width(shown, viewport) >= floor, `${w}: project zone ${width(shown, viewport)} px`);
    assert.equal(shown.zones.channel.size, 240, `${w}: the Channel zone gives way last`);
  }
  // At 1300 the right zone has given way (to its minimum, then hidden); the left and the Channel zone keep theirs.
  const at1300 = effectiveLayout(big, { width: 1300, height: 900 });
  assert.equal(at1300.zones.right.visible, false);
  assert.equal(at1300.zones.left.size, 420);
  assert.equal(at1300.zones.left.visible, true);
  // A narrow browser tab: the left zone hides before the Channel zone shrinks.
  const tab: Viewport = { width: 900, height: 900 };
  const opened = run(big, { type: 'show', zone: 'left', viewport: tab }, { type: 'show', zone: 'channel', viewport: tab });
  const narrow = effectiveLayout(opened, tab);
  assert.equal(narrow.zones.left.visible, false, 'the left zone hides first');
  assert.equal(narrow.zones.channel.visible, true);
  assert.ok(width(narrow, tab) >= floor);
  // Narrower still: the Channel zone shrinks toward 148, then hides.
  const tight: Viewport = { width: 800, height: 900 };
  const tighter = effectiveLayout(run(opened, { type: 'show', zone: 'channel', viewport: tight }), tight);
  assert.equal(tighter.zones.channel.visible, true);
  assert.equal(tighter.zones.channel.size, 800 - floor - 1);
  const least: Viewport = { width: floor + 1 + 148, height: 900 };
  const atLeast = effectiveLayout(run(opened, { type: 'show', zone: 'channel', viewport: least }), least);
  assert.equal(atLeast.zones.channel.visible, true);
  assert.equal(atLeast.zones.channel.size, 148, 'its minimum');
  const tiny: Viewport = { width: floor + 148, height: 900 };
  assert.equal(effectiveLayout(run(opened, { type: 'show', zone: 'channel', viewport: tiny }), tiny).zones.channel.visible, false, 'under its minimum: hidden');
  assert.equal(big.layout.sizes.channel, 240, 'the stored layout is not rewritten');
  assert.equal(big.layout.collapsed.channel, false);
});

test('under 1100 px the Channel zone starts collapsed with the left zone; shown, it is remembered for the window only', () => {
  const shown = reduce(start(), { type: 'show', zone: 'channel', viewport: WIDE });
  const small: Viewport = { width: 1080, height: 900 };
  const at = effectiveLayout(shown, small);
  assert.equal(at.zones.channel.visible, false);
  assert.equal(at.zones.left.visible, false);
  assert.equal(effectiveLayout(shown, { width: 1100, height: 900 }).zones.channel.visible, true);
  const opened = reduce(shown, { type: 'toggle', zone: 'channel', viewport: small });
  assert.equal(effectiveLayout(opened, small).zones.channel.visible, true);
  assert.deepEqual(opened.opened, ['channel']);
  assert.deepEqual(opened.layout, shown.layout, 'the stored layout is untouched');
  const closed = reduce(opened, { type: 'toggle', zone: 'channel', viewport: small });
  assert.equal(effectiveLayout(closed, small).zones.channel.visible, false);
  assert.deepEqual(closed.layout, shown.layout);
});

test('the lower zone\'s tabs are MixConsole and Editor; an unknown one falls back', () => {
  const editor = reduce(start(), { type: 'tab', zone: 'lower', tab: 'editor' });
  assert.equal(editor.layout.tabs.lower, 'editor');
  assert.equal(parseLayout(serializeLayout(editor.layout)).tabs.lower, 'editor');
  assert.equal(parseLayout(JSON.stringify({ tabs: { lower: 'sampler' } })).tabs.lower, 'mixconsole');
  const hidden = reduce(start(), { type: 'hide', zone: 'lower', viewport: WIDE });
  const opened = reduce(hidden, { type: 'openTab', zone: 'lower', tab: 'editor', viewport: WIDE });
  assert.equal(effectiveLayout(opened, WIDE).zones.lower.visible, true);
  assert.equal(opened.layout.tabs.lower, 'editor');
  assert.equal(reduce(start(), { type: 'tab', zone: 'lower', tab: 'meter' }).layout.tabs.lower, 'mixconsole');
});

test('nextTab steps through a zone\'s tabs and wraps; a one-tab zone stays', () => {
  assert.equal(nextTab('lower', 'mixconsole', 1), 'editor');
  assert.equal(nextTab('lower', 'editor', 1), 'mixconsole');
  assert.equal(nextTab('lower', 'mixconsole', -1), 'editor');
  assert.equal(nextTab('right', 'plans', 1, { media: true, meter: true }), 'media');
  assert.equal(nextTab('right', 'meter', 1, { media: true, meter: true }), 'plans');
  assert.equal(nextTab('right', 'plans', -1, { media: true, meter: true }), 'meter');
  // The right zone's tabs as the engine has them.
  assert.equal(nextTab('right', 'plans', 1, { media: false, meter: true }), 'meter');
  assert.equal(nextTab('right', 'plans', 1, {}), 'plans');
  assert.equal(nextTab('left', 'track', 1), 'track');
  assert.equal(nextTab('channel', 'channel', -1), 'channel');
});

// m5b-ui-notepad (UI redesign 3.4), m6a-ui-automation and
// m5c-ui-channel-inspector (11.1, "The Channel zone and the Inspector", (f)):
// siann.layout.v1 keeps per Inspector section true, false or nothing, nothing
// being the automatic rule; the stored booleans of notepad and automation read
// as before.
test('the Inspector sections: nothing stored by default, each true, false or absent, parsed field by field', () => {
  assert.deepEqual(INSPECTOR_SECTIONS, ['routing', 'inserts', 'sends', 'agentChanges', 'automation', 'notepad']);
  assert.deepEqual(DEFAULT_LAYOUT.inspector, {});
  // A layout stored before this feature has no inspector field: nothing stored.
  assert.deepEqual(parseLayout(JSON.stringify({ trackList: 300 })).inspector, {});
  for (const bad of ['yes', 1, null, [], { notepad: 'open', automation: 2, sends: null }]) assert.deepEqual(parseLayout(JSON.stringify({ inspector: bad })).inspector, {}, JSON.stringify(bad));
  for (const section of INSPECTOR_SECTIONS) {
    assert.deepEqual(parseLayout(JSON.stringify({ inspector: { [section]: true } })).inspector, { [section]: true }, `${section} true`);
    assert.deepEqual(parseLayout(JSON.stringify({ inspector: { [section]: false } })).inspector, { [section]: false }, `${section} false`);
    assert.deepEqual(parseLayout(JSON.stringify({ inspector: { [section]: 'x' } })).inspector, {}, `${section} not a boolean: absent`);
  }
  assert.deepEqual(parseLayout(JSON.stringify({ inspector: { inserts: true, editor: true } })).inspector, { inserts: true }, 'an unknown section is dropped');
  // The booleans of m5b-ui-notepad and m6a-ui-automation round-trip.
  const old = parseLayout(JSON.stringify({ inspector: { notepad: true, automation: false } }));
  assert.deepEqual(old.inspector, { notepad: true, automation: false });
  assert.deepEqual(JSON.parse(serializeLayout(old)).inspector, { notepad: true, automation: false });
  const layout: Layout = { ...DEFAULT_LAYOUT, inspector: { routing: true, sends: false, agentChanges: false, notepad: true } };
  assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
});

test('a section head sets its section explicitly; Ctrl-click opens one and shuts the others, all recorded', () => {
  const open = reduce(start(), { type: 'section', section: 'sends', open: true });
  assert.deepEqual(open.layout.inspector, { sends: true });
  const shut = reduce(open, { type: 'section', section: 'sends', open: false });
  assert.deepEqual(shut.layout.inspector, { sends: false }, 'false is kept, not dropped: it overrides the automatic rule');
  assert.equal(reduce(open, { type: 'section', section: 'sends', open: true }), open, 'unchanged: the same state');
  // Without open the stored value flips (nothing reads as shut).
  assert.deepEqual(reduce(start(), { type: 'section', section: 'notepad' }).layout.inspector, { notepad: true });
  assert.deepEqual(reduce(open, { type: 'section', section: 'routing', open: true }).layout.inspector, { sends: true, routing: true });
  assert.deepEqual(reduce(start(), { type: 'section', section: 'editor' as 'notepad', open: true }).layout, DEFAULT_LAYOUT, 'an unknown section changes nothing');
  const only = reduce(open, { type: 'sectionOnly', section: 'automation' });
  assert.deepEqual(only.layout.inspector, { routing: false, inserts: false, sends: false, agentChanges: false, automation: true, notepad: false });
  assert.equal(reduce(only, { type: 'sectionOnly', section: 'automation' }), only, 'unchanged: the same state');
  assert.deepEqual(reduce(start(), { type: 'sectionOnly', section: 'editor' as 'notepad' }).layout, DEFAULT_LAYOUT);
  assert.deepEqual(only.layout.sizes, DEFAULT_LAYOUT.sizes);

  const saved = new Map<string, string>();
  const store = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) } });
  store.dispatch({ type: 'section', section: 'notepad', open: true });
  store.dispatch({ type: 'section', section: 'inserts', open: false });
  assert.deepEqual((JSON.parse(saved.get(LAYOUT_KEY)!) as { inspector: unknown }).inspector, { notepad: true, inserts: false });
  const reloaded = createLayoutStore({ storage: { getItem: (k) => saved.get(k) ?? null, setItem: () => undefined } });
  assert.deepEqual(reloaded.getSnapshot().layout.inspector, { notepad: true, inserts: false });
  reloaded.dispatch({ type: 'sectionOnly', section: 'sends' });
  assert.deepEqual(reloaded.getSnapshot().layout.inspector, { routing: false, inserts: false, sends: true, agentChanges: false, automation: false, notepad: false });
});


// m6a-ui-automation (UI redesign 3.2, "Automation lanes"): the tracks whose
// lanes are open, per track and per session id, in siann.layout.v1.
test('open automation lanes: none by default, toggled per track and session, stored and parsed', () => {
  assert.deepEqual(DEFAULT_LAYOUT.automationLanes, {});
  const toggle = (sessionId: string, trackId: string, open?: boolean): ShellAction => ({ type: 'automationLanes', sessionId, trackId, ...(open === undefined ? {} : { open }) });
  const two = run(start(), toggle('ses_a', 'trk_1'), toggle('ses_a', 'trk_2'), toggle('ses_b', 'trk_1'));
  assert.deepEqual(two.layout.automationLanes, { ses_a: ['trk_1', 'trk_2'], ses_b: ['trk_1'] });
  assert.equal(reduce(two, toggle('ses_a', 'trk_1', true)), two, 'open already');
  const shut = reduce(two, toggle('ses_a', 'trk_1'));
  assert.deepEqual(shut.layout.automationLanes, { ses_a: ['trk_2'], ses_b: ['trk_1'] });
  assert.equal(reduce(shut, toggle('', 'trk_1')), shut, 'no session');
  assert.deepEqual(viewFor(two.layout, 'ses_a').automationLanes, ['trk_1', 'trk_2']);
  assert.deepEqual(viewFor(two.layout, null).automationLanes, []);
  assert.deepEqual(parseLayout(serializeLayout(two.layout)), two.layout);
  assert.deepEqual(parseLayout(JSON.stringify({ automationLanes: { s: ['a', 3, 'a'], t: 'x' } })).automationLanes, { s: ['a'] });
  assert.deepEqual(parseLayout(JSON.stringify({ automationLanes: 7 })).automationLanes, {});
});

// m5c-ui-add-track (UI redesign 11.1): the add panel's last choice, per user.
test('the remembered add choice: one mono audio track by default, set by its action, parsed field by field and stored', () => {
  const first = { kind: 'audio', channels: 1, output: null, noInput: false } as const;
  assert.deepEqual(DEFAULT_LAYOUT.addTrack, first);
  const choice = { kind: 'bus', channels: 2, output: 'bus_1', noInput: true } as const;
  const state = run(start(), { type: 'rememberAddTrack', choice });
  assert.deepEqual(state.layout.addTrack, choice);
  assert.equal(run(state, { type: 'rememberAddTrack', choice: { ...choice } }), state, 'the same choice changes nothing');
  assert.deepEqual(parseLayout(serializeLayout(state.layout)).addTrack, choice);
  assert.deepEqual(parseLayout('{}').addTrack, first, 'a layout stored before the panel existed');
  assert.deepEqual(parseLayout(JSON.stringify({ addTrack: { kind: 'midi', channels: 6, output: 4, noInput: 'yes' } })).addTrack, first);
  assert.deepEqual(parseLayout(JSON.stringify({ addTrack: { kind: 'bus', channels: 2 } })).addTrack, { kind: 'bus', channels: 2, output: null, noInput: false });
});

// m5c-ui-record-path (UI redesign 11.1): "Don't remind again" on the monitoring
// notice is kept per user in siann.layout.v1.
test('monitorNotice is ask by default, an unknown value reads as ask, never is written and read back', () => {
  assert.equal(DEFAULT_LAYOUT.monitorNotice, 'ask');
  assert.equal(parseLayout(null).monitorNotice, 'ask');
  assert.equal(parseLayout(JSON.stringify({ monitorNotice: 'later' })).monitorNotice, 'ask');
  assert.equal(parseLayout(JSON.stringify({ monitorNotice: 3 })).monitorNotice, 'ask');
  assert.equal(parseLayout(JSON.stringify({ monitorNotice: 'never' })).monitorNotice, 'never');
  const state = run(initialShellState(DEFAULT_LAYOUT), { type: 'monitorNotice', value: 'never' });
  assert.equal(state.layout.monitorNotice, 'never');
  assert.equal(parseLayout(serializeLayout(state.layout)).monitorNotice, 'never');
  assert.equal(viewFor(state.layout, null).monitorNotice, 'never');
  // The store writes it, and a new store (a new run) reads it.
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  const first = createLayoutStore({ storage });
  first.dispatch({ type: 'monitorNotice', value: 'never' });
  assert.equal(createLayoutStore({ storage }).getSnapshot().layout.monitorNotice, 'never');
});

// m6b-ui-take-lanes (UI redesign 3.5): open take lanes are a view setting, per
// session and track, in siann.layout.v1, as the automation lanes are.
test('open take lanes: none by default, toggled or set per track and session, stored and parsed', () => {
  assert.deepEqual(DEFAULT_LAYOUT.takeLanes, {});
  const toggle = (sessionId: string, trackId: string, open?: boolean): ShellAction => ({ type: 'takeLanes', sessionId, trackId, ...(open === undefined ? {} : { open }) });
  const two = run(start(), toggle('ses_a', 'trk_1'), toggle('ses_a', 'trk_2', true), toggle('ses_b', 'trk_1'));
  assert.deepEqual(two.layout.takeLanes, { ses_a: ['trk_1', 'trk_2'], ses_b: ['trk_1'] });
  assert.equal(reduce(two, toggle('ses_a', 'trk_1', true)), two, 'open already');
  const shut = reduce(two, toggle('ses_a', 'trk_1'));
  assert.deepEqual(shut.layout.takeLanes, { ses_a: ['trk_2'], ses_b: ['trk_1'] });
  assert.equal(reduce(shut, toggle('ses_a', 'trk_1', false)), shut, 'closed already');
  assert.equal(reduce(shut, toggle('', 'trk_1')), shut, 'no session');
  assert.deepEqual(two.layout.automationLanes, {}, 'the automation lanes are apart');
  assert.deepEqual(viewFor(two.layout, 'ses_a').takeLanes, ['trk_1', 'trk_2']);
  assert.deepEqual(viewFor(two.layout, null).takeLanes, []);
  assert.deepEqual(parseLayout(serializeLayout(two.layout)), two.layout);
  assert.deepEqual(parseLayout(JSON.stringify({ takeLanes: { s: ['a', 3, 'a'], t: 'x' } })).takeLanes, { s: ['a'] });
  assert.deepEqual(parseLayout('{}').takeLanes, {}, 'a layout stored before take lanes');
});

// The lanes open once by themselves when a loop recording ends (3.5): the
// record state had a `loop`, then the document holds the take's committed clip
// (clp_<takeId>) with a lane above 0 on its track. A close after that stays.
test('the take lanes open once after a loop recording, and a later close stays closed', () => {
  const pass = (id: string, lane: number, muted: boolean): ClipEntity => ({ ...clip(id, 'trk_v', 'med_tk1', '0', '0', '48000'), ...(lane > 0 ? { lane } : {}), ...(muted ? { muted: true as const } : {}) });
  const before = snapshotOf(['trk_v', 'trk_o'], [track('trk_v'), track('trk_o')], [], []);
  const after = snapshotOf(['trk_v', 'trk_o'], [track('trk_v'), track('trk_o')], [], [pass('clp_tk1', 0, true), pass('clp_tk1_2', 1, false)]);
  const take = { takeId: 'tk1', trackId: 'trk_v', startFrame: '0', durableFrames: '96000', pass: 2, firstPass: 1, endedBy: null, overflows: null };
  const recording: RecordState = { recording: true, committing: false, armed: ['trk_v'], loop: { left: '0', right: '48000' }, takes: [take] };
  const store = createLayoutStore({ storage: null });
  const latch = new TakeLaneLatch();
  const open = (snapshot: Snapshot) => {
    for (const trackId of latch.snapshot(snapshot)) store.dispatch({ type: 'takeLanes', sessionId: 'ses_1', trackId, open: true });
    return store.getSnapshot().layout.takeLanes.ses_1 ?? [];
  };
  latch.record(recording);
  assert.deepEqual(open(before), [], 'nothing before the commit');
  latch.record({ ...recording, recording: false, committing: true, takes: [{ ...take, endedBy: 'stop' }] });
  assert.deepEqual(open(after), ['trk_v'], 'open once the take\'s clips arrive');
  store.dispatch({ type: 'takeLanes', sessionId: 'ses_1', trackId: 'trk_v' });
  latch.record({ ...recording, recording: false, committing: false, takes: [{ ...take, endedBy: 'stop' }] });
  assert.deepEqual(open(after), [], 'a later close stays closed');
  // A recording without a loop opens nothing, and neither does a loop of one pass.
  const plain = new TakeLaneLatch();
  plain.record({ ...recording, loop: null });
  assert.deepEqual(plain.snapshot(after), []);
  const single = new TakeLaneLatch();
  single.record(recording);
  assert.deepEqual(single.snapshot(snapshotOf(['trk_v'], [track('trk_v')], [], [pass('clp_tk1', 0, false)])), []);
  assert.deepEqual(single.snapshot(after), [], 'the take was seen committed: the latch is spent');
});

// m5c-ui-clips-automation (UI redesign 11.1, "Which rows a track shows"):
// automationRows[sessionId][trackId], the shown targets' keys in order.
test('the shown automation rows: none stored by default, set per track and session, stored and parsed; a malformed one is dropped', () => {
  assert.deepEqual(DEFAULT_LAYOUT.automationRows, {});
  const set = (sessionId: string, trackId: string, keys: readonly string[]): ShellAction => ({ type: 'automationRows', sessionId, trackId, keys });
  const two = run(start(), set('ses_a', 'trk_1', ['track:trk_1/pan']), set('ses_a', 'trk_2', []), set('ses_b', 'trk_1', ['track:trk_1/gain', 'send:snd_1/level']));
  assert.deepEqual(two.layout.automationRows, { ses_a: { trk_1: ['track:trk_1/pan'], trk_2: [] }, ses_b: { trk_1: ['track:trk_1/gain', 'send:snd_1/level'] } });
  assert.equal(reduce(two, set('', 'trk_1', [])), two, 'no session');
  assert.equal(reduce(two, set('ses_a', 'trk_1', ['track:trk_1/pan'])), two, 'the same list');
  assert.deepEqual(parseLayout(serializeLayout(two.layout)), two.layout);
  assert.deepEqual(parseLayout(JSON.stringify({ automationRows: { s: { a: ['x/gain', 3, 'x/gain', 'y/pan'], b: 'no', c: [] }, t: 7 } })).automationRows, { s: { a: ['x/gain', 'y/pan'], c: [] } });
  assert.deepEqual(parseLayout(JSON.stringify({ automationRows: [1] })).automationRows, {});
  assert.deepEqual(parseLayout(null).automationRows, {});
});

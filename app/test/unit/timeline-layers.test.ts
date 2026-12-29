// The event display's two layers (m5-ui-arrange; UI redesign spec 5.2): the
// content layer (ruler, grid, clips, waveforms) is redrawn only when the
// snapshot, the zoom, the scroll, the size or the selection changes; the
// overlay layer (project cursor, selection outline, drag preview) redraws on
// its own, so a frame in which only the cursor moved leaves the content
// alone. Both canvases are sized to their container in device pixels and
// follow a resize and a device-pixel-ratio change. The wheel is the
// canvas's: plain wheel scrolls vertically, Shift+wheel horizontally,
// Ctrl+wheel zooms at the pointer, Ctrl+Shift+wheel changes track heights,
// and every one of them prevents the page's default (no page scroll, no
// browser zoom). Runs on fake canvases (support/surface.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { MeterFrame } from '../../src/renderer/model/meter-frames';
import type { PeaksCache } from '../../src/renderer/model/peaks-cache';
import type { ReadModel, Snapshot } from '../../src/renderer/model/read-model';
import { LANES_TOP, clipBox, cornerHandles, repeatHandle, xToFrame } from '../../src/renderer/timeline/geometry';
import type { PeakPyramid } from '../../src/renderer/model/peaks';
import { TOKENS } from '../../src/renderer/tokens';
import { RULER_HEIGHT, RULER_UPPER, TimelineCanvas, type GhostSource, type PlayheadSource, type LaneHeightSource, type LocatorBandSource } from '../../src/renderer/timeline/TimelineCanvas';
import type { Ghost } from '../../src/renderer/plans/ghosts';
import { fadeCurvePoints, fadeHandles, fadeShadePoints } from '../../src/renderer/timeline/fades';
import { ghostClipBox } from '../../src/renderer/timeline/ghost-geometry';
import { bandRect, type LocatorRange } from '../../src/renderer/timeline/locators';
import type { ClipEntity, LocatorsEntity } from '../../src/renderer/model/document';
import { CLIP_DIMMED_ALPHA } from '../../src/renderer/timeline/dimming';
import { clearFrames, fakeSurface, type Call, flushFrames, installSurfaceGlobals, setDevicePixelRatio } from './support/surface';
import { settle, until } from './support/fakes';
import { clip, lane, marker, instrument, media, midiClip, sampleSnapshot, snapshotOf, track, withLanes, withMarkers, withMidiClips } from './support/timeline';
import { markerColourVar } from '../../src/renderer/timeline/markers';

installSurfaceGlobals();

// The scroll-zoom bar under the canvases (--scrollbar-h).
const SCROLLBAR = Number.parseFloat(TOKENS['scrollbar-h']);

function modelOf(initial: Snapshot) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const model = {
    getSnapshot: () => snapshot,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  } as unknown as ReadModel;
  return {
    model,
    set(next: Snapshot) {
      snapshot = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

function playheadOf() {
  let frame: MeterFrame | null = null;
  const listeners = new Set<() => void>();
  const source: PlayheadSource = {
    playhead: () => frame,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  return {
    source,
    emit(playheadSamples: string, playing = true) {
      frame = { epoch: '1', engineTimestampMicros: '0', playheadSamples, playing, entries: [] };
      for (const fn of [...listeners]) fn();
    },
  };
}

function heightsOf(initial: Record<string, number> = {}) {
  let heights = initial;
  const listeners = new Set<() => void>();
  const source: LaneHeightSource = {
    get: () => heights,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  return {
    source,
    set(next: Record<string, number>) {
      heights = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

const peaks = { get: () => undefined, subscribe: () => () => undefined } as unknown as PeaksCache;

function make(options: { ratio?: number; snapshot?: Snapshot } = {}) {
  clearFrames();
  setDevicePixelRatio(options.ratio ?? 1);
  const surface = fakeSurface(800, 300);
  const model = modelOf(options.snapshot ?? sampleSnapshot());
  const playhead = playheadOf();
  const heights = heightsOf();
  const located: string[] = [];
  // The cursor's clock (transport/playhead-clock.ts), moved by hand.
  const clock = { now: 1000, advance(ms: number) { this.now += ms; } };
  const timeline = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: model.model,
    peaks,
    execute: async () => undefined,
    playhead: playhead.source,
    laneHeights: heights.source,
    onLocate: (frames) => void located.push(frames),
    now: () => clock.now,
  });
  flushFrames();
  return { surface, model, playhead, heights, timeline, located, clock, hooks: timeline.testHooks() };
}

test('a playhead-only change redraws the overlay and not the content', () => {
  const { hooks, playhead, timeline } = make();
  const content = hooks.contentDraws();
  const overlay = hooks.overlayDraws();
  assert.equal(content, 1, 'one first content draw');
  // Locates while stopped: one overlay draw each.
  for (let i = 1; i <= 5; i += 1) {
    playhead.emit(String(i * 4800), false);
    flushFrames();
  }
  assert.equal(hooks.contentDraws(), content, 'the content layer was not redrawn');
  assert.equal(hooks.overlayDraws(), overlay + 5);
  assert.equal(hooks.cursorX(), 5 * 4800 / hooks.view().framesPerPixel);
  // A frame with the same playhead (meters only) draws nothing.
  playhead.emit('24000', false);
  assert.equal(flushFrames(), 0, 'no frame scheduled');
  // Stopped and idle: no animation frame is pending.
  playhead.emit('24000', false);
  flushFrames();
  assert.equal(flushFrames(), 0);
  timeline.destroy();
});

test('while playing the cursor follows the clock on every animation frame between realtime frames; the content is not redrawn; stopped, the loop ends', () => {
  const { hooks, playhead, timeline, clock } = make();
  const content = hooks.contentDraws();
  // 100 frames per px at 48 kHz: 1 ms is 48 frames, 0.48 px.
  playhead.emit('4800', true);
  flushFrames();
  assert.equal(hooks.cursorX(), 48);
  let overlay = hooks.overlayDraws();
  // No new realtime frame: each animation frame extrapolates (50 ms: 2400 frames).
  clock.advance(50);
  assert.equal(flushFrames(), 1, 'the overlay asked for the next animation frame itself');
  assert.equal(hooks.cursorX(), 72);
  assert.equal(hooks.overlayDraws(), overlay + 1);
  clock.advance(25);
  flushFrames();
  assert.equal(hooks.cursorX(), 84);
  overlay = hooks.overlayDraws();
  for (let i = 0; i < 10; i += 1) {
    clock.advance(1);
    flushFrames();
  }
  assert.equal(hooks.overlayDraws(), overlay + 10, 'one overlay draw per animation frame');
  assert.equal(hooks.contentDraws(), content, 'the content layer was not redrawn');
  // A late realtime frame: the lead is bounded (playhead-clock.ts MAX_LEAD_MS).
  playhead.emit('9600', true);
  flushFrames();
  clock.advance(10_000);
  flushFrames();
  assert.ok(hooks.cursorX()! <= 96 + (250 * 48) / 100, `bounded lead: ${hooks.cursorX()}`);
  // The stop frame shows the engine's position, and no frame is pending after.
  playhead.emit('12000', false);
  flushFrames();
  assert.equal(hooks.cursorX(), 120);
  clock.advance(100);
  assert.equal(flushFrames(), 0, 'stopped: the loop ended');
  assert.equal(hooks.cursorX(), 120);
  timeline.destroy();
});

test('a snapshot, a zoom, a scroll, a lane height or a size change redraws the content', () => {
  const { hooks, model, heights, surface, timeline } = make();
  let content = hooks.contentDraws();
  const expectContent = (what: string) => {
    flushFrames();
    assert.equal(hooks.contentDraws(), content + 1, what);
    content = hooks.contentDraws();
  };
  model.set({ ...sampleSnapshot(), revision: 'r8' });
  expectContent('snapshot');
  timeline.zoomIn();
  expectContent('zoom');
  surface.fire('wheel', { deltaY: 100, shiftKey: true });
  expectContent('horizontal scroll');
  heights.set({ trk_a: 200, trk_b: 200 });
  expectContent('lane heights');
  surface.fire('wheel', { deltaY: 40 });
  expectContent('vertical scroll');
  surface.resize(640, 280);
  expectContent('size');
  // Nothing changed: no draw.
  assert.equal(flushFrames(), 0);
  assert.equal(hooks.contentDraws(), content);
  timeline.destroy();
});

// The canvases end at the top of the scroll-zoom bar (--scrollbar-h, 8 px),
// where the mockup's canvas ends (m5-ui-port-arrange-canvas).
test('the canvases are the container size less the scroll-zoom bar, in device pixels, and follow a resize and a ratio change', () => {
  const { surface, hooks, timeline } = make({ ratio: 2 });
  assert.equal(SCROLLBAR, 8);
  for (const canvas of [surface.content, surface.overlay]) {
    assert.equal(canvas.width, 1600);
    assert.equal(canvas.height, 2 * (300 - SCROLLBAR));
    assert.equal(canvas.style.width, '800px');
    assert.equal(canvas.style.height, `${300 - SCROLLBAR}px`);
  }
  assert.equal(hooks.view().width, 800);
  assert.equal(hooks.view().height, 300 - SCROLLBAR);
  surface.resize(1000, 420);
  flushFrames();
  for (const canvas of [surface.content, surface.overlay]) {
    assert.equal(canvas.width, 2000);
    assert.equal(canvas.height, 2 * (420 - SCROLLBAR));
  }
  assert.equal(hooks.view().width, 1000);
  setDevicePixelRatio(1.5);
  flushFrames();
  for (const canvas of [surface.content, surface.overlay]) {
    assert.equal(canvas.width, 1500);
    assert.equal(canvas.height, 1.5 * (420 - SCROLLBAR));
  }
  timeline.destroy();
});

test('the wheel: Ctrl zooms at the pointer, Shift scrolls horizontally, Ctrl+Shift changes heights, plain scrolls lanes; each prevents the default', () => {
  const tall = snapshotOf(
    ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'],
    ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'].map((id) => track(id)),
    [],
    [],
  );
  const { surface, hooks, timeline } = make({ snapshot: tall });
  const heightChanges: Array<[readonly string[], number]> = [];
  timeline.onLaneHeights((ids, height) => heightChanges.push([ids, height]));
  const before = hooks.view();
  const anchor = xToFrame(300, before);
  const zoom = surface.fire('wheel', { deltaY: -100, ctrlKey: true, clientX: 300, clientY: 100 });
  assert.equal(zoom.defaultPrevented, true);
  const zoomed = hooks.view();
  assert.ok(zoomed.framesPerPixel < before.framesPerPixel, 'wheel up zooms in');
  const after = xToFrame(300, zoomed);
  assert.ok(after - anchor <= 1n && anchor - after <= 1n, `${after} vs ${anchor}`);

  const scroll = surface.fire('wheel', { deltaY: 50, shiftKey: true });
  assert.equal(scroll.defaultPrevented, true);
  assert.equal(hooks.view().framesPerPixel, zoomed.framesPerPixel);
  assert.equal(BigInt(hooks.view().scrollFrames), BigInt(zoomed.scrollFrames) + BigInt(Math.round(50 * zoomed.framesPerPixel)));
  assert.equal(hooks.view().scrollY, 0);
  const scrolledFrames = hooks.view().scrollFrames;

  const heights =surface.fire('wheel', { deltaY: -100, ctrlKey: true, shiftKey: true });
  assert.equal(heights.defaultPrevented, true);
  assert.deepEqual(heightChanges, [[tall.trackOrder, 64]]);
  assert.equal(hooks.view().framesPerPixel, zoomed.framesPerPixel, 'heights only');

  // Chromium on Windows and Linux turns a vertical wheel with Shift held into
  // deltaX (deltaY = 0): Ctrl+Shift+wheel must still change the heights.
  const swappedUp = surface.fire('wheel', { deltaX: -100, deltaY: 0, ctrlKey: true, shiftKey: true });
  assert.equal(swappedUp.defaultPrevented, true);
  assert.equal(heightChanges.length, 2, 'a Shift-swapped wheel up changes the heights');
  assert.deepEqual(heightChanges[1], heightChanges[0], 'the same step as an unswapped wheel up');
  const swappedDown = surface.fire('wheel', { deltaX: 100, deltaY: 0, ctrlKey: true, shiftKey: true });
  assert.equal(swappedDown.defaultPrevented, true);
  assert.equal(heightChanges.length, 3, 'a Shift-swapped wheel down changes the heights');
  assert.ok(heightChanges[2]![1] < heightChanges[1]![1], `shorter: ${heightChanges[2]![1]}`);
  assert.equal(hooks.view().framesPerPixel, zoomed.framesPerPixel, 'heights only');
  assert.equal(hooks.view().scrollFrames, scrolledFrames, 'no horizontal scroll');

  // 8 lanes of 53 px under a 300 px view: the lanes scroll.
  const lanes = surface.fire('wheel', { deltaY: 60 });
  assert.equal(lanes.defaultPrevented, true);
  assert.equal(hooks.view().scrollY, 60);
  timeline.destroy();
});

test("the selected clip has draw()'s 1.5 px outline on the content layer; an empty session shows the guidance", () => {
  const { surface, hooks, timeline } = make();
  const rect = hooks.clips().find((r) => r.clipId === 'clp_1')!;
  surface.fire('pointerdown', { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 });
  surface.fire('pointerup', { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 });
  surface.contentCalls.clear();
  flushFrames();
  assert.equal(timeline.getState().selectedClipId, 'clp_1');
  assert.equal(hooks.selectionOutline(), 1.5);
  assert.equal(surface.contentCalls.calls.filter((c) => c.kind === 'stroke' && c.lineWidth === 1.5).length, 1, 'one 1.5 px outline');
  assert.equal(hooks.guidance(), null);
  timeline.destroy();

  const empty = make({ snapshot: snapshotOf([], [], [], []) });
  assert.ok(empty.hooks.guidance(), 'guidance text');
  assert.ok(empty.surface.contentCalls.texts.includes(empty.hooks.guidance()!));
  empty.timeline.destroy();
});

// UI redesign spec 1.2: a muted or implicitly muted track's clips are drawn
// at 50 % (draw()'s clip()) and its lane is not dimmed; dimmedLanes() names
// those tracks (the clip alpha and the undimmed lane are held in the
// draw()-port tests below).
test('muted and implicitly muted tracks are dimmed: dimmedLanes() names them', () => {
  const base = sampleSnapshot();
  const soloed = { ...base, entities: { ...base.entities, 'track:trk_a': { ...track('trk_a'), solo: true } } };
  const solo = { ...soloed, tracks: [soloed.entities['track:trk_a'] as ReturnType<typeof track>, track('trk_b')] };
  const { hooks, timeline } = make({ snapshot: solo });
  assert.deepEqual(hooks.dimmedLanes(), ['trk_b']);
  timeline.destroy();
});

// m5-ui-transport (UI redesign spec 3.1, 3.2, 5.2): auto-scroll pages the
// view in the overlay's frame, so the content layer is redrawn only on a page
// turn; a cursor move inside the view, a locate while stopped and a playhead
// move with auto-scroll off all leave the content alone.
test('a cursor-only frame, a locate and a playhead move without a page turn do not redraw the content', () => {
  const { hooks, playhead, timeline } = make();
  timeline.setAutoScroll(true);
  flushFrames();
  const content = hooks.contentDraws();
  const view = hooks.view();
  // 800 px at 100 frames per px: frames [0, 80000) are in view.
  for (const frames of ['4800', '40000', '79000']) {
    playhead.emit(frames, true);
    flushFrames();
  }
  // A locate while stopped, past the right edge: the cursor moves, the view does not.
  playhead.emit('200000', false);
  flushFrames();
  assert.equal(hooks.cursorX(), 2000);
  assert.equal(hooks.contentDraws(), content, 'no page turn, no content draw');
  assert.equal(hooks.view().scrollFrames, view.scrollFrames);
  // Auto-scroll off: playing past the edge moves nothing either.
  timeline.setAutoScroll(false);
  playhead.emit('300000', true);
  flushFrames();
  assert.equal(hooks.contentDraws(), content);
  assert.equal(hooks.view().scrollFrames, view.scrollFrames);
  timeline.destroy();
});

test('auto-scroll pages when the cursor leaves the view while playing, once per page, and not during a clip drag', () => {
  const { hooks, playhead, timeline } = make();
  timeline.setAutoScroll(true);
  flushFrames();
  let content = hooks.contentDraws();
  playhead.emit('80000', true);
  flushFrames();
  assert.equal(hooks.view().scrollFrames, '80000', 'the cursor lands at the left edge');
  assert.equal(hooks.cursorX(), 0);
  flushFrames();
  assert.equal(hooks.contentDraws(), content + 1, 'one content draw for the page turn');
  content = hooks.contentDraws();
  playhead.emit('120000', true);
  flushFrames();
  assert.equal(hooks.view().scrollFrames, '80000');
  assert.equal(hooks.contentDraws(), content, 'inside the new page: no content draw');
  timeline.destroy();

  // A clip drag held (clp_1 is on the first page): the cursor leaves the
  // view, the view stays; after the release paging resumes.
  const second = make();
  second.timeline.setAutoScroll(true);
  flushFrames();
  const clip = second.hooks.clips().find((r) => r.clipId === 'clp_1')!;
  const grab = { clientX: clip.x + clip.width / 2, clientY: clip.y + clip.height / 2 };
  second.surface.fire('pointerdown', grab);
  second.surface.fire('pointermove', { clientX: grab.clientX + 30, clientY: grab.clientY });
  second.playhead.emit('90000', true);
  flushFrames();
  assert.equal(second.hooks.view().scrollFrames, '0', 'no page turn while the drag is held');
  second.surface.fire('pointerup', { clientX: grab.clientX + 30, clientY: grab.clientY });
  second.playhead.emit('91000', true);
  flushFrames();
  assert.equal(second.hooks.view().scrollFrames, '91000', 'paging resumes after the release');
  second.timeline.destroy();
});

test('auto-scroll follows the clock: the page turns when the extrapolated cursor leaves the view, between realtime frames', () => {
  const { hooks, playhead, timeline, clock } = make();
  timeline.setAutoScroll(true);
  playhead.emit('79000', true);
  flushFrames();
  assert.equal(hooks.view().scrollFrames, '0');
  // 50 ms later, no new frame: 79000 + 2400 is past the right edge (80000).
  clock.advance(50);
  flushFrames();
  assert.equal(hooks.view().scrollFrames, '81400', 'the cursor lands at the left edge');
  assert.equal(hooks.cursorX(), 0);
  timeline.destroy();
});

test('a press and release in the ruler\'s lower half locates once; a vertical drag zooms instead; the upper half does neither', () => {
  const { surface, hooks, timeline, located } = make();
  timeline.zoomIn();
  flushFrames();
  const view = hooks.view();
  // The lower half of the ruler: y in [RULER_UPPER, RULER_HEIGHT), [18, 40).
  surface.fire('pointerdown', { clientX: 250, clientY: 24 });
  surface.fire('pointermove', { clientX: 251, clientY: 25 });
  surface.fire('pointerup', { clientX: 251, clientY: 25 });
  assert.deepEqual(located, [xToFrame(250, view).toString()], 'one locate at the frame under the press');
  assert.deepEqual(hooks.view(), view, 'the view is unchanged');

  // A vertical drag beyond the threshold zooms about the pointer and does not locate.
  surface.fire('pointerdown', { clientX: 250, clientY: 20 });
  surface.fire('pointermove', { clientX: 250, clientY: 40 });
  surface.fire('pointerup', { clientX: 250, clientY: 60 });
  assert.equal(located.length, 1, 'no second locate');
  assert.ok(hooks.view().framesPerPixel < view.framesPerPixel, 'dragged down: zoomed in');

  // The upper half (the locators', P1-7): no locate, no zoom.
  const zoomed = hooks.view();
  surface.fire('pointerdown', { clientX: 300, clientY: 8 });
  surface.fire('pointerup', { clientX: 300, clientY: 8 });
  surface.fire('pointerdown', { clientX: 300, clientY: 8 });
  surface.fire('pointermove', { clientX: 300, clientY: 60 });
  surface.fire('pointerup', { clientX: 300, clientY: 60 });
  assert.equal(located.length, 1);
  assert.deepEqual(hooks.view(), zoomed);

  // A locate never goes before the session's start.
  timeline.destroy();
  const start = make();
  start.surface.fire('pointerdown', { clientX: 0, clientY: 24 });
  start.surface.fire('pointerup', { clientX: 0, clientY: 24 });
  assert.deepEqual(start.located, ['0']);
  start.timeline.destroy();
});

// UI redesign spec 3.2: the ruler's halves are 18 and 22 px (RULER_UPPER and
// RULER_LOWER), not two halves of its height: the press and the pointer
// switch at the upper half's height.
test("the ruler switches from the locators' half to the cursor's at RULER_UPPER, not at half the height", () => {
  const { surface, hooks, timeline, located } = make();
  assert.equal(hooks.view().rulerHeight, RULER_HEIGHT);
  assert.notEqual(RULER_UPPER, RULER_HEIGHT / 2);
  const move = (y: number) => {
    surface.fire('pointermove', { clientX: 200, clientY: y });
    return surface.overlay.style.cursor;
  };
  assert.equal(move(RULER_UPPER - 1), 'default', "the locators' half");
  assert.equal(move(RULER_UPPER), 'ns-resize', "the cursor's half starts at RULER_UPPER");
  assert.equal(move(RULER_HEIGHT / 2 - 1), 'ns-resize');
  assert.equal(move(RULER_HEIGHT - 1), 'ns-resize');
  surface.fire('pointerdown', { clientX: 200, clientY: RULER_UPPER - 1 });
  surface.fire('pointerup', { clientX: 200, clientY: RULER_UPPER - 1 });
  assert.deepEqual(located, [], "a press in the locators' half does not locate");
  surface.fire('pointerdown', { clientX: 200, clientY: RULER_UPPER });
  surface.fire('pointerup', { clientX: 200, clientY: RULER_UPPER });
  assert.equal(located.length, 1, 'a press at RULER_UPPER locates');
  timeline.destroy();
});

// UI redesign spec 3.1, "Set the cursor": Shift+Alt-click in the event
// display locates too, on an empty lane and on a clip alike, and neither
// selects, drags nor places.
test('Shift+Alt-click in the event display locates at the pressed frame and does not select or drag', () => {
  const { surface, hooks, timeline, located } = make();
  const view = hooks.view();
  const clip = hooks.clips().find((r) => r.clipId === 'clp_1')!;
  const other = hooks.clips().find((r) => r.clipId === 'clp_2')!;
  surface.fire('pointerdown', { clientX: other.x + other.width / 2, clientY: other.y + other.height / 2 });
  surface.fire('pointerup', { clientX: other.x + other.width / 2, clientY: other.y + other.height / 2 });
  assert.equal(timeline.getState().selectedClipId, 'clp_2');
  assert.deepEqual(located, [], 'a plain click on a clip does not locate');

  // On the clip: a locate, the selection stays, a following move drags nothing.
  const onClip = { clientX: clip.x + 10, clientY: clip.y + clip.height / 2, shiftKey: true, altKey: true };
  surface.fire('pointerdown', onClip);
  surface.fire('pointermove', { ...onClip, clientX: onClip.clientX + 40 });
  surface.fire('pointerup', { ...onClip, clientX: onClip.clientX + 40 });
  assert.deepEqual(located, [xToFrame(onClip.clientX, view).toString()]);
  assert.equal(timeline.getState().selectedClipId, 'clp_2', 'the selection is unchanged');
  assert.deepEqual(hooks.clips().find((r) => r.clipId === 'clp_1'), clip, 'the clip did not move');

  // On an empty stretch of a lane: a locate, and the selection is not cleared.
  const empty = { clientX: 700, clientY: clip.y + clip.height / 2, shiftKey: true, altKey: true };
  surface.fire('pointerdown', empty);
  surface.fire('pointerup', empty);
  assert.deepEqual(located.at(-1), xToFrame(700, view).toString());
  assert.equal(timeline.getState().selectedClipId, 'clp_2');

  // Shift alone or Alt alone in the event display does not locate.
  for (const mods of [{ shiftKey: true }, { altKey: true }]) {
    surface.fire('pointerdown', { clientX: 700, clientY: empty.clientY, ...mods });
    surface.fire('pointerup', { clientX: 700, clientY: empty.clientY, ...mods });
  }
  assert.equal(located.length, 2);
  timeline.destroy();
});

// m5-ui-edit-basics: a selection of several clips, each outlined; Shift-click
// adds; the snap guide and the preview of an Alt-drag copy are drawn on the
// overlay only, so the content layer is not redrawn while dragging.
test('a multi-clip selection outlines every selected clip; the snap guide and the copy preview are overlay-only', () => {
  const { surface, hooks, timeline } = make();
  const at = (id: string) => {
    const rect = hooks.clips().find((r) => r.clipId === id)!;
    return { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 };
  };
  surface.fire('pointerdown', at('clp_1'));
  surface.fire('pointerup', at('clp_1'));
  surface.fire('pointerdown', { ...at('clp_3'), shiftKey: true });
  surface.fire('pointerup', { ...at('clp_3'), shiftKey: true });
  assert.deepEqual(hooks.selectedClips(), ['clp_1', 'clp_3']);
  assert.equal(timeline.getState().selectedClipId, 'clp_3', 'the last clicked is the primary');
  const outlines = () => surface.contentCalls.calls.filter((c) => c.kind === 'stroke' && c.lineWidth === 1.5).length;
  surface.contentCalls.clear();
  timeline.invalidate();
  flushFrames();
  assert.equal(outlines(), 2, 'two outlines');
  timeline.selectAll();
  surface.contentCalls.clear();
  flushFrames();
  assert.deepEqual([...hooks.selectedClips()].sort(), ['clp_1', 'clp_2', 'clp_3']);
  assert.equal(outlines(), 3, 'three outlines');

  // An Alt-drag of clp_1: the copies are previewed and the snap guide shown, on the overlay.
  flushFrames();
  const content = hooks.contentDraws();
  const overlay = hooks.overlayDraws();
  const from = at('clp_1');
  surface.fire('pointerdown', { ...from, altKey: true });
  for (let dx = 10; dx <= 50; dx += 10) {
    surface.fire('pointermove', { clientX: from.clientX + dx, clientY: from.clientY, altKey: true });
    flushFrames();
  }
  assert.equal(hooks.contentDraws(), content, 'no content redraw during the drag');
  assert.ok(hooks.overlayDraws() > overlay);
  assert.notEqual(hooks.snapGuide(), null, 'the snap guide (snap is on by default)');
  assert.ok(surface.overlayCalls.alphas.some((a) => a > 0 && a < 1), 'a translucent copy preview');
  surface.fire('pointerup', { clientX: from.clientX + 50, clientY: from.clientY, altKey: true });
  flushFrames();
  assert.equal(hooks.snapGuide(), null, 'gone after the drop');
  timeline.destroy();
});

// ---------------------------------------------------------------- m5-ui-loop-click

function bandSource(initial = true) {
  let cycle = initial;
  let enabled = true;
  const listeners = new Set<() => void>();
  const edits: Array<LocatorRange | null> = [];
  let toggles = 0;
  const source: LocatorBandSource = {
    enabled: () => enabled,
    cycle: () => cycle,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    setLocators: (range) => void edits.push(range),
    toggleCycle: () => {
      toggles += 1;
      return true;
    },
  };
  return {
    source,
    edits,
    toggles: () => toggles,
    setCycle(next: boolean) {
      cycle = next;
      for (const fn of [...listeners]) fn();
    },
    setEnabled(next: boolean) {
      enabled = next;
    },
  };
}

function withLocators(snapshot: Snapshot, left: string, right: string): Snapshot {
  const locators: LocatorsEntity = { schema: 'siann.entity.locators.v1', id: 'locators', left, right };
  return { ...snapshot, locators };
}

function bandRig(snapshot: Snapshot, band = bandSource()) {
  clearFrames();
  const surface = fakeSurface(800, 300);
  const m = modelOf(snapshot);
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async () => ({}),
    framesPerPixel: 100,
    locators: band.source,
  });
  flushFrames();
  return { surface, m, canvas, band, hooks: canvas.testHooks() };
}

const UPPER_Y = RULER_UPPER / 2;

// The band's end labels (m5c-ui-toolbar-ruler: "L 9.1" and "13.1 R" where they fit, else L and R).
const isEnd = (text: string, end: 'L' | 'R') => text === end || (end === 'L' ? text.startsWith('L ') : text.endsWith(' R'));

test('the band is drawn light with cycle on and grey with it off, no band without locators', () => {
  const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'));
  const band = r.hooks.locatorBand();
  assert.ok(band);
  assert.deepEqual({ x: band.x, y: band.y, width: band.width, height: band.height }, { ...bandRect({ left: 10000n, right: 30000n }, r.hooks.view())! });
  assert.equal(band.cycle, true);
  assert.ok(r.surface.contentCalls.texts.some((t) => isEnd(t, 'L')) && r.surface.contentCalls.texts.some((t) => isEnd(t, 'R')));
  r.band.setCycle(false);
  flushFrames();
  assert.equal(r.hooks.locatorBand()?.cycle, false);
  // No locators: no band.
  r.m.set(sampleSnapshot());
  flushFrames();
  assert.equal(r.hooks.locatorBand(), null);
  r.canvas.destroy();
});

test('the band fills, lines and labels in the light palette with cycle on and the grey one with it off; the tint covers the range over the lanes', () => {
  // Each token reads as its own name, so a fill names the token it drew in.
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = g.getComputedStyle;
  g.getComputedStyle = () => ({ getPropertyValue: (name: string) => name });
  try {
    const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'));
    const view = r.hooks.view();
    const rect = bandRect({ left: 10000n, right: 30000n }, view)!;
    const calls = r.surface.contentCalls;
    // The band's own fills are in the ruler's upper half (the grid's bar lines share --white-a060).
    const fillAt = (style: string) => calls.fills.filter((f) => f.style === style && f.rect[1] < RULER_UPPER).map((f) => f.rect);
    const tintAt = () => calls.fills.filter((f) => f.style === '--white-a028').map((f) => f.rect);
    const labelStyle = (end: 'L' | 'R') => calls.labels.filter((l) => isEnd(l.text, end)).map((l) => l.style);
    const tint: [number, number, number, number] = [rect.x, LANES_TOP, rect.width, 300 - SCROLLBAR - LANES_TOP];
    const assertDrawn = (on: boolean) => {
      const fill = on ? '--tx-1-a200' : '--white-a060';
      const line = on ? '--tx-1' : '--tx-3';
      // The band's text passes 4.5 to 1 in both states (UI redesign 11.1, "The ruler's text"): --tx-2 off.
      const label = on ? '--lit-1' : '--tx-2';
      assert.deepEqual(fillAt(fill), [[rect.x, rect.y, rect.width, rect.height]], `the band's fill (cycle ${on ? 'on' : 'off'})`);
      assert.ok(fillAt(line).some(([x, y, w]) => x === rect.x && y === rect.y && w === rect.width), `the band's top line (cycle ${on ? 'on' : 'off'})`);
      assert.equal(calls.paths.filter((p) => p.style === line).length, 2, 'both flags in the line colour');
      assert.deepEqual(labelStyle('L'), [label]);
      assert.deepEqual(labelStyle('R'), [label]);
      assert.deepEqual(fillAt(on ? '--white-a060' : '--tx-1-a200'), [], 'not the other palette');
      // The tint: the range, from the lanes' top to the display's bottom.
      assert.deepEqual(tintAt(), [tint], 'the tint over the lanes');
    };
    assertDrawn(true);
    calls.clear();
    r.band.setCycle(false);
    flushFrames();
    assertDrawn(false);
    // No locators: no band and no tint.
    calls.clear();
    r.m.set(sampleSnapshot());
    flushFrames();
    assert.deepEqual(tintAt(), []);
    assert.deepEqual(fillAt('--white-a060'), []);
    r.canvas.destroy();
  } finally {
    g.getComputedStyle = saved;
  }
});

test('nothing is drawn and the upper half is inert without the capability', () => {
  const band = bandSource();
  band.setEnabled(false);
  const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'), band);
  assert.equal(r.hooks.locatorBand(), null);
  assert.ok(!r.surface.contentCalls.texts.includes('R'));
  r.surface.fire('pointerdown', { clientX: 150, clientY: UPPER_Y });
  r.surface.fire('pointermove', { clientX: 250, clientY: UPPER_Y });
  r.surface.fire('pointerup', { clientX: 250, clientY: UPPER_Y });
  r.surface.fire('pointerdown', { clientX: 200, clientY: UPPER_Y });
  r.surface.fire('pointerup', { clientX: 200, clientY: UPPER_Y });
  assert.deepEqual(band.edits, []);
  assert.equal(band.toggles(), 0);
  // And with no source at all (an engine without E-1) the band is never drawn.
  const plain = make({ snapshot: withLocators(sampleSnapshot(), '10000', '30000') });
  assert.equal(plain.hooks.locatorBand(), null);
  plain.timeline.destroy();
  r.canvas.destroy();
});

test('a cycle change redraws the band from the source, not through React', () => {
  const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'));
  const before = r.hooks.contentDraws();
  r.band.setCycle(false);
  assert.equal(flushFrames(), 1);
  assert.equal(r.hooks.contentDraws(), before + 1);
  r.canvas.destroy();
});

test('the upper half: draw on release, click the band to toggle, drag the band and an end, Mod-click and Alt-click', () => {
  const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'));
  r.canvas.setSnap({ on: false, grid: 'bar' });
  const drag = (from: number, to: number, mods: Record<string, unknown> = {}) => {
    r.surface.fire('pointerdown', { clientX: from, clientY: UPPER_Y, ...mods });
    if (to !== from) r.surface.fire('pointermove', { clientX: to, clientY: UPPER_Y, ...mods });
    r.surface.fire('pointerup', { clientX: to, clientY: UPPER_Y, ...mods });
  };
  // Draw outside the band (x 400 -> 500): one edit on release, nothing before.
  r.surface.fire('pointerdown', { clientX: 400, clientY: UPPER_Y });
  r.surface.fire('pointermove', { clientX: 500, clientY: UPPER_Y });
  assert.deepEqual(r.band.edits, []);
  // The preview shows on the band while dragging.
  flushFrames();
  assert.equal(r.hooks.locatorBand()?.left, '40000');
  r.surface.fire('pointerup', { clientX: 500, clientY: UPPER_Y });
  assert.deepEqual(r.band.edits, [{ left: 40000n, right: 50000n }]);
  // Click the band (x 200): cycle toggles, nothing is edited.
  drag(200, 200);
  assert.equal(r.band.toggles(), 1);
  assert.equal(r.band.edits.length, 1);
  // Drag the band by 50 px: moved, the length kept.
  drag(200, 250);
  assert.deepEqual(r.band.edits.at(-1), { left: 15000n, right: 35000n });
  // Drag the right end past the left: stops one pixel (100 frames) before it.
  drag(300, 20);
  assert.deepEqual(r.band.edits.at(-1), { left: 10000n, right: 10100n });
  // Mod-click (Ctrl) sets the left locator, Alt-click the right one.
  drag(150, 150, { ctrlKey: true });
  assert.deepEqual(r.band.edits.at(-1), { left: 15000n, right: 30000n });
  drag(450, 450, { altKey: true });
  assert.deepEqual(r.band.edits.at(-1), { left: 10000n, right: 45000n });
  // A zero-length draw hands null (nothing to send).
  drag(600, 600);
  assert.equal(r.band.toggles(), 1);
  r.canvas.destroy();
});

// m5c-ui-toolbar-ruler (UI redesign 11.1, "The ruler's text"): the band's
// text passes 4.5 to 1 in both states on the band's fill over the ruler's
// upper half and over the toolbar's surface; the colours are the ones the
// canvas draws in (each token read as its own name), their values tokens.ts's.
function luminance(colour: string): number {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  const rgb = hex ? [0, 2, 4].map((i) => Number.parseInt(hex[1]!.slice(i, i + 2), 16)) : null;
  if (!rgb) throw new Error(`not a #rrggbb colour: ${colour}`);
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

// An rgb(r g b / a) fill over a #rrggbb surface, as #rrggbb.
function over(fill: string, surface: string): string {
  const m = /^rgb\((\d+) (\d+) (\d+) \/ (\.\d+|[01](?:\.\d+)?)\)$/.exec(fill);
  if (!m) throw new Error(`not an rgb(r g b / a) fill: ${fill}`);
  const a = Number(m[4]);
  const base = [0, 2, 4].map((i) => Number.parseInt(surface.slice(1 + i, 3 + i), 16));
  return `#${[1, 2, 3].map((i, k) => Math.round(Number(m[i]) * a + base[k]! * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

test('the band\'s text passes 4.5 to 1 in both states, on the band over the ruler and over the toolbar\'s surface', () => {
  withNamedTokens(() => {
    const r = bandRig(withLocators(sampleSnapshot(), '10000', '30000'));
    const calls = r.surface.contentCalls;
    const value = (style: string) => TOKENS[style.replace(/^--/, '') as keyof typeof TOKENS] as string;
    for (const cycle of [true, false]) {
      calls.clear();
      r.band.setCycle(cycle);
      flushFrames();
      const labels = calls.labels.filter((l) => isEnd(l.text, 'L') || isEnd(l.text, 'R'));
      assert.ok(labels.length >= 2, `the band's labels (cycle ${cycle ? 'on' : 'off'})`);
      const fill = cycle ? '--tx-1-a200' : '--white-a060';
      for (const label of labels) {
        for (const surface of ['--ruler-upper', '--bg-2']) {
          const ratio = contrast(value(label.style), over(value(fill), value(surface)));
          assert.ok(ratio >= 4.5, `${label.text} in ${label.style} on ${fill} over ${surface}: ${ratio.toFixed(2)} to 1 (cycle ${cycle ? 'on' : 'off'})`);
        }
      }
    }
    r.canvas.destroy();
  });
});

// m5c-ui-toolbar-ruler (UI redesign 11.1, "The ruler's menu"): a right-click
// on the ruler names the frame under the pointer snapped as a locator click
// is; the marker row (with or without markers) is the ruler's and the
// marker's alone: its empty space opens nothing, and the event display's own
// menu is for the lanes only.
test('contextAt: the ruler\'s frame is snapped as a locator click is; the marker row\'s empty space is inert', () => {
  const r = bandRig(sampleSnapshot());
  r.canvas.setSnap({ on: true, grid: 'beat' });
  // A beat at 120 BPM is 24000 frames; x 230 is frame 23000 at 100 frames a pixel.
  assert.deepEqual(r.canvas.contextAt(230, UPPER_Y), { kind: 'ruler', frame: 24000n });
  assert.deepEqual(r.canvas.contextAt(230, RULER_HEIGHT - 2), { kind: 'ruler', frame: 24000n });
  r.canvas.setSnap({ on: false, grid: 'beat' });
  assert.deepEqual(r.canvas.contextAt(230, UPPER_Y), { kind: 'ruler', frame: 23000n });
  // The marker row without the marker track: inert, not the event display's.
  assert.deepEqual(r.canvas.contextAt(230, RULER_HEIGHT + 5), { kind: 'none' });
  // m5c-ui-clips-automation: on the lanes a clip is the clip's menu, selected; empty space the lane's at the edit frame.
  assert.equal(r.canvas.contextAt(230, LANES_TOP + 5)?.kind, 'clip', 'the lanes are the event display\'s');
  assert.deepEqual(r.hooks.selectedClips(), ['clp_1'], 'a right-click outside the selection selects the clip');
  r.canvas.destroy();
  const m = markerRig();
  // Past every marker (the cycle marker ends at 480 px): empty space in the row.
  assert.deepEqual(m.canvas.contextAt(700, 50), { kind: 'none' });
  const shape = m.hooks.markers().find((s) => s.id === 'mk_2')!;
  assert.deepEqual(m.canvas.contextAt(shape.label.x + 2, 50), { kind: 'marker', markerId: 'mk_2' });
  // Empty lane space: the lane's track and the snapped edit frame.
  const space = m.canvas.contextAt(700, LANES_TOP + 5);
  assert.equal(space?.kind, 'lane');
  assert.equal(space?.kind === 'lane' ? space.trackId : null, 't0');
  m.canvas.destroy();
});

test('with snap on the drawn range lands on the grid', () => {
  const r = bandRig(sampleSnapshot());
  r.canvas.setSnap({ on: true, grid: 'beat' });
  // A beat at 120 BPM is 24000 frames: x 230 (23000) and 470 (47000) snap to 24000 and 48000.
  r.surface.fire('pointerdown', { clientX: 230, clientY: UPPER_Y });
  r.surface.fire('pointermove', { clientX: 470, clientY: UPPER_Y });
  r.surface.fire('pointerup', { clientX: 470, clientY: UPPER_Y });
  assert.deepEqual(r.band.edits, [{ left: 24000n, right: 48000n }]);
  r.canvas.destroy();
});

// ---------------------------------------------------------------- m5-ui-port-arrange-canvas
//
// The content layer is the mockup's draw() (mockup.html lines 376-472), its
// parameters from tokens.ts and its colours from tokens.css; each custom
// property reads as its own name here, so a call names the token it drew in.

const RU = RULER_UPPER;

function withNamedTokens<T>(fn: () => T): T {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = g.getComputedStyle;
  g.getComputedStyle = () => ({ getPropertyValue: (name: string) => name });
  try {
    return fn();
  } finally {
    g.getComputedStyle = saved;
  }
}

function drawRig(snapshot: Snapshot, options: { framesPerPixel?: number; band?: boolean; pyramid?: PeakPyramid; fadesEnabled?: boolean } = {}) {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(800, 300);
  const m = modelOf(snapshot);
  const playhead = playheadOf();
  const band = bandSource();
  const pyramid = options.pyramid;
  const cache = { get: () => pyramid, subscribe: () => () => undefined } as unknown as PeaksCache;
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks: cache,
    execute: async () => ({}),
    framesPerPixel: options.framesPerPixel ?? 100,
    playhead: playhead.source,
    locators: options.band ? band.source : undefined,
    ...(options.fadesEnabled ? { fadesEnabled: () => true } : {}),
  });
  flushFrames();
  return { surface, m, canvas, playhead, hooks: canvas.testHooks() };
}

const H = 300 - SCROLLBAR;
const BAR = 96000;

test("the content frame draws draw()'s lanes, tint, grid, dividers and ruler, in its order, and leaves the marker row empty", () => {
  withNamedTokens(() => {
    const three = withLocators(snapshotOf(['t0', 't1', 't2'], ['t0', 't1', 't2'].map((id) => track(id)), [], []), String(8 * BAR), String(12 * BAR));
    // 40 px per bar (the mockup's PXB): a beat is 10 px.
    const r = drawRig(three, { framesPerPixel: 2400, band: true });
    const calls = r.surface.contentCalls.calls;
    const at = (style: string, rect: readonly number[]) => calls.findIndex((c) => c.kind === 'fillRect' && c.style === style && rect.every((v, i) => c.args[i] === v));
    // Lanes in --lane-even and --lane-odd, from LANES_TOP.
    const lanes = [at('--lane-even', [0, LANES_TOP, 800, 53]), at('--lane-odd', [0, LANES_TOP + 53, 800, 53]), at('--lane-even', [0, LANES_TOP + 106, 800, 53])];
    for (const index of lanes) assert.ok(index >= 0, `lanes ${lanes}`);
    // The cycle range's tint over the lanes: bars 9 to 13.
    const tint = at('--white-a028', [320, LANES_TOP, 160, H - LANES_TOP]);
    // Beat lines, and bar lines: --white-a110 every fourth bar, --white-a060 between.
    const beat = at('--white-a026', [10, LANES_TOP, 1, H - LANES_TOP]);
    const bar1 = at('--white-a110', [0, LANES_TOP, 1, H - LANES_TOP]);
    const bar2 = at('--white-a060', [40, LANES_TOP, 1, H - LANES_TOP]);
    const bar5 = at('--white-a110', [160, LANES_TOP, 1, H - LANES_TOP]);
    for (const [name, index] of Object.entries({ tint, beat, bar1, bar2, bar5 })) assert.ok(index >= 0, name);
    assert.ok(at('--white-a026', [20, LANES_TOP, 1, H - LANES_TOP]) >= 0 && at('--white-a026', [30, LANES_TOP, 1, H - LANES_TOP]) >= 0);
    // Lane dividers at each lane's last row.
    const dividers = [1, 2, 3].map((i) => at('--divider', [0, LANES_TOP + i * 53 - 1, 800, 1]));
    for (const index of dividers) assert.ok(index >= 0, `dividers ${dividers}`);
    // The ruler: the upper half, the band, the line under it, the lower half.
    const upper = at('--ruler-upper', [0, 0, 800, RU]);
    const band = calls.findIndex((c) => c.kind === 'fillRect' && c.style === '--tx-1-a200');
    const line = at('--white-a050', [0, RU, 800, 1]);
    const lower = at('--bg-2', [0, RU + 1, 800, RULER_HEIGHT - RU - 1]);
    // Ticks: a major tick every fourth bar, minor ones, the quarters in --button-line.
    const major = at('--ruler-major', [0, RU + 3, 1, RULER_HEIGHT - RU - 3]);
    const minor = at('--ruler-minor', [40, RULER_HEIGHT - 9, 1, 9]);
    const quarter = at('--button-line', [10, RULER_HEIGHT - 5, 1, 5]);
    assert.ok(at('--ruler-major', [160, RU + 3, 1, RULER_HEIGHT - RU - 3]) >= 0, 'bar 5 is major');
    const bottom = at('--divider', [0, RULER_HEIGHT - 1, 800, 1]);
    for (const [name, index] of Object.entries({ upper, band, line, lower, major, minor, quarter, bottom })) assert.ok(index >= 0, name);
    // In draw()'s order.
    const order = [Math.max(...lanes), tint, beat, bar1, Math.max(...dividers), upper, band, line, lower, major, bottom];
    assert.deepEqual([...order].sort((a, b) => a - b), order, `the order: ${order}`);
    // Bar numbers at RU + 10 in --fw-ui --fs-micro, lit every fourth bar.
    const labels = calls.filter((c) => c.kind === 'fillText' && c.args[1] === RU + 10);
    // draw() labels every bar at its 40 px per bar: 1 to 20 across 800 px.
    assert.deepEqual(labels.slice(0, 5).map((c) => [c.text, c.args[0], c.style]), [['1', 4, '--lit-1'], ['2', 44, '--tx-3'], ['3', 84, '--tx-3'], ['4', 124, '--tx-3'], ['5', 164, '--lit-1']]);
    assert.deepEqual(labels.map((c) => c.text), Array.from({ length: 20 }, (_, i) => String(i + 1)));
    for (const label of labels) assert.ok(label.font.startsWith(`${TOKENS['fw-ui']} ${TOKENS['fs-micro']} `), label.font);
    // The marker row (RULER_HEIGHT to LANES_TOP) is empty: nothing is drawn in it.
    const inRow = calls.filter((c) => (c.kind === 'fillRect' || c.kind === 'strokeRect') && c.args[1]! < LANES_TOP && c.args[1]! + c.args[3]! > RULER_HEIGHT);
    assert.deepEqual(inRow, [], 'the marker track row is empty');
    assert.ok(!calls.some((c) => c.kind === 'fillText' && c.args[1]! >= RULER_HEIGHT && c.args[1]! < LANES_TOP), 'no text in the marker row');
    // Lanes are not dimmed (draw() does not dim them).
    for (const index of lanes) assert.equal(calls[index]!.alpha, 1);
    r.canvas.destroy();
  });
});

test("a clip is draw()'s clip(): body, title strip, title, outline; a muted track's clip at 50 %", () => {
  withNamedTokens(() => {
    const base = sampleSnapshot();
    const muted = { ...track('trk_b'), mute: true };
    const snapshot = { ...base, tracks: [track('trk_a'), muted], entities: { ...base.entities, 'track:trk_b': muted } };
    const r = drawRig(snapshot);
    const calls = r.surface.contentCalls.calls;
    const rects = r.hooks.clips();
    const bodyOf = (id: string) => {
      const box = clipBox(rects.find((c) => c.clipId === id)!);
      return calls.find((c) => c.kind === 'fill' && c.path?.some((s) => s.op === 'roundRect' && s.args.join() === [box.x, box.y, box.width, box.height, 4].join()));
    };
    // clp_1 is on the muted trk_b, clp_2 on trk_a.
    assert.equal(bodyOf('clp_1')?.alpha, 0.5, "the muted track's clip at 50 %");
    assert.equal(bodyOf('clp_2')?.alpha, 1);
    assert.deepEqual(r.hooks.dimmedLanes(), ['trk_b'], 'dimmedLanes still reports');
    // The title strip --clip-title-h high at the box's top, then the title in --bg-well.
    const box = clipBox(rects.find((c) => c.clipId === 'clp_2')!);
    const strip = calls.findIndex((c) => c.kind === 'fillRect' && c.args.join() === [box.x, box.y, box.width, Number.parseFloat(TOKENS['clip-title-h'])].join());
    assert.ok(strip >= 0, 'the title strip');
    const title = calls.findIndex((c) => c.kind === 'fillText' && c.text === 'med_si');
    assert.ok(title > strip);
    assert.deepEqual(calls[title]!.args.slice(0, 2), [box.x + 6, box.y + 7]);
    assert.equal(calls[title]!.style, '--bg-well');
    // The unselected outline: --black-a550 at 1 px, half a pixel inside the box.
    const outline = calls.find((c) => c.kind === 'stroke' && c.style === '--black-a550' && c.path?.some((s) => s.op === 'roundRect' && s.args.join() === [box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1, 4].join()));
    assert.ok(outline, 'the outline');
    assert.equal(outline.lineWidth, 1);
    r.canvas.destroy();
  });
});

// m6a-ui-tools (UI redesign 3.2, "The Mute tool"): a muted clip is drawn at
// CLIP_DIMMED_ALPHA, the alpha draw() gives a clip of a muted track, also on a
// track that is not muted; its lane stays undimmed. clipAlpha() reports it.
test('a muted clip is drawn at CLIP_DIMMED_ALPHA on an unmuted track; clipAlpha() reports each clip\'s alpha', () => {
  withNamedTokens(() => {
    const base = sampleSnapshot();
    const muted = { ...(base.entities['clip:clp_2'] as ClipEntity), muted: true as const };
    const snapshot = { ...base, clips: base.clips.map((c) => (c.id === 'clp_2' ? muted : c)), entities: { ...base.entities, 'clip:clp_2': muted } };
    const r = drawRig(snapshot);
    const calls = r.surface.contentCalls.calls;
    const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_2')!);
    const body = calls.find((c) => c.kind === 'fill' && c.path?.some((s) => s.op === 'roundRect' && s.args.join() === [box.x, box.y, box.width, box.height, 4].join()));
    assert.equal(body?.alpha, CLIP_DIMMED_ALPHA);
    assert.equal(r.hooks.clipAlpha('clp_2'), CLIP_DIMMED_ALPHA);
    assert.equal(r.hooks.clipAlpha('clp_1'), 1);
    assert.equal(r.hooks.clipAlpha('clp_3'), 1, 'its neighbour on the same track is not dimmed');
    assert.deepEqual(r.hooks.dimmedLanes(), [], 'no lane is dimmed');
    assert.equal(r.hooks.clipAlpha('nope'), null);
    r.canvas.destroy();
  });
});

// m6a-ui-tools (UI redesign 3.2, "The Range Selection tool"): with the Range
// Selection tool a drag on the lanes draws the range on the overlay as the
// rubber band is drawn (a --select fill at 12 % and a --select outline), from
// its start to its end on its lanes, and sends nothing; range() reports it.
test('the Range Selection tool draws the range with the rubber band\'s tokens and sends nothing', () => {
  withNamedTokens(() => {
    const sent: unknown[] = [];
    clearFrames();
    setDevicePixelRatio(1);
    const surface = fakeSurface(800, 300);
    const m = modelOf(sampleSnapshot());
    const canvas = new TimelineCanvas({
      content: surface.content,
      overlay: surface.overlay,
      container: surface.container,
      model: m.model,
      peaks,
      execute: async (commands) => void sent.push(commands),
      framesPerPixel: 100,
    });
    flushFrames();
    canvas.setTool('range');
    const hooks = canvas.testHooks();
    // From trk_b's lane (the first) at x 100 to trk_a's (the second) at x 300,
    // snapped to the Adapt grid at 100 frames per pixel.
    surface.fire('pointerdown', { clientX: 100, clientY: LANES_TOP + 20 });
    surface.fire('pointermove', { clientX: 300, clientY: LANES_TOP + 53 + 20 });
    flushFrames();
    const range = hooks.range();
    assert.ok(range, 'a range while dragging');
    assert.deepEqual(range.trackIds, ['trk_b', 'trk_a']);
    const calls = surface.overlayCalls.calls;
    const fill = calls.find((c) => c.kind === 'fillRect' && c.style === '--select' && c.alpha === 0.12);
    const outline = calls.find((c) => c.kind === 'strokeRect' && c.style === '--select');
    assert.ok(fill, 'the --select fill at 12 %');
    assert.ok(outline, 'the --select outline');
    const x0 = Number(BigInt(range.start)) / 100;
    const x1 = Number(BigInt(range.end)) / 100;
    assert.deepEqual([fill.args[0], fill.args[2]], [x0, x1 - x0]);
    assert.equal(fill.args[1], LANES_TOP);
    surface.fire('pointerup', { clientX: 300, clientY: LANES_TOP + 53 + 20 });
    flushFrames();
    assert.deepEqual(hooks.range(), range, 'the range stays after the release');
    assert.deepEqual(sent, [], 'drawing a range sends nothing');
    // A click (under the threshold) clears it; so does another tool.
    surface.fire('pointerdown', { clientX: 500, clientY: LANES_TOP + 20 });
    surface.fire('pointerup', { clientX: 501, clientY: LANES_TOP + 20 });
    assert.equal(hooks.range(), null);
    surface.fire('pointerdown', { clientX: 100, clientY: LANES_TOP + 20 });
    surface.fire('pointermove', { clientX: 300, clientY: LANES_TOP + 20 });
    surface.fire('pointerup', { clientX: 300, clientY: LANES_TOP + 20 });
    assert.ok(hooks.range());
    canvas.setTool('select');
    assert.equal(hooks.range(), null);
    canvas.destroy();
  });
});

test('the title is clipTitle() in --fw-strong --fs-micro, follows a media rename in the next snapshot, and needs a box wider than 26 px', () => {
  withNamedTokens(() => {
    const base = sampleSnapshot();
    const tiny = { schema: 'siann.entity.clip.v1' as const, id: 'clp_t', trackId: 'trk_a', mediaId: 'med_si', position: { domain: 'audio' as const, value: '30000' }, sourceStart: '0', length: '2000', gainMilliDb: 0 };
    const snapshot = { ...base, clips: [...base.clips, tiny], entities: { ...base.entities, 'clip:clp_t': tiny } };
    const r = drawRig(snapshot);
    const content = r.surface.content;
    const texts = () => r.surface.contentCalls.calls.filter((c) => c.kind === 'fillText' && c.font.startsWith(`${TOKENS['fw-strong']} ${TOKENS['fs-micro']} `)).map((c) => c.text);
    assert.deepEqual(texts().sort(), ['med_si', 'med_sq', 'med_sq'], 'the media id while the media has no name; nothing on an 18 px box');
    assert.deepEqual(r.hooks.clips().map((c) => [c.clipId, c.title]), [['clp_1', 'med_sq'], ['clp_2', 'med_si'], ['clp_t', 'med_si'], ['clp_3', 'med_sq']]);
    // media.rename: the next snapshot carries the name.
    const named = { ...(base.entities['media:med_sq'] as ReturnType<typeof media>), name: 'Kick 909' };
    r.surface.contentCalls.clear();
    r.m.set({ ...snapshot, revision: 'r8', media: [snapshot.media[0]!, named], entities: { ...snapshot.entities, 'media:med_sq': named } });
    flushFrames();
    assert.deepEqual(texts().sort(), ['Kick 909', 'Kick 909', 'med_si']);
    assert.equal(r.hooks.clips().find((c) => c.clipId === 'clp_1')!.title, 'Kick 909');
    assert.equal(r.surface.content, content, 'the same canvas');
    r.canvas.destroy();
  });
});

test('a selected clip without fades has the selected outline, the two corner squares and the repeat handle, no fade shade, curve or triangle; no ghost without a plan; a selection redraws the content', () => {
  withNamedTokens(() => {
    const r = drawRig(sampleSnapshot());
    const rect = r.hooks.clips().find((c) => c.clipId === 'clp_1')!;
    const box = clipBox(rect);
    const draws = r.hooks.contentDraws();
    const overlays = r.hooks.overlayDraws();
    r.surface.contentCalls.clear();
    r.surface.overlayCalls.clear();
    r.surface.fire('pointerdown', { clientX: box.x + 100, clientY: box.y + 20 });
    r.surface.fire('pointerup', { clientX: box.x + 100, clientY: box.y + 20 });
    flushFrames();
    assert.deepEqual(r.hooks.selectedClips(), ['clp_1']);
    assert.equal(r.hooks.contentDraws(), draws + 1, 'a selection change redraws the content layer');
    assert.ok(r.hooks.overlayDraws() > overlays);
    const calls = r.surface.contentCalls.calls;
    const outline = calls.find((c) => c.kind === 'stroke' && c.style === '--select' && c.lineWidth === 1.5);
    assert.ok(outline?.path?.some((s) => s.op === 'roundRect' && s.args.join() === [box.x + 0.25, box.y + 0.25, box.width - 0.5, box.height - 0.5, 4].join()), 'the outline 0.25 px inside the box');
    for (const corner of cornerHandles(box)) {
      assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === '--select' && c.args.join() === [corner.x, corner.y, corner.width, corner.height].join()), `the corner at ${corner.x}`);
    }
    // The repeat handle (m5b-ui-edit-more): draw()'s 3.2 px disc in --select on the right border, half way down below the title strip.
    const handle = repeatHandle(box);
    const arcs = calls.filter((c) => c.path?.some((s) => s.op === 'arc'));
    assert.equal(arcs.length, 1, 'one disc: the repeat handle');
    assert.equal(arcs[0]!.kind, 'fill');
    assert.equal(arcs[0]!.style, '--select');
    assert.deepEqual(arcs[0]!.path!.find((s) => s.op === 'arc')!.args.slice(0, 3), [handle.x, handle.y, 3.2]);
    // A clip without fades, in a rig without fadesEnabled and without a ghost
    // source: no fade (shade, curve, triangle) and no ghost on either layer.
    // The fades drawn are the m5b-ui-fades tests at the end of this file.
    for (const call of [...calls, ...r.surface.overlayCalls.calls]) {
      assert.ok(!call.path?.some((s) => s.op === 'quadraticCurveTo'), 'no fade curve');
      if (call !== arcs[0]) assert.ok(!call.path?.some((s) => s.op === 'arc'), 'no other disc');
      assert.notEqual(call.style, '--bg-0-a550', 'no fade shade');
      assert.ok(!/^--ai/.test(call.style), 'no ghost');
      if (call.kind === 'fill' && call.path && call.path.length === 3 && call.path[0]!.args[1]! > RULER_HEIGHT) assert.fail(`a triangle at ${JSON.stringify(call.path)}: no fade triangle`);
    }
    r.canvas.destroy();
  });
});

test("the project cursor: a 1 px line from RU + 2 to the surface's height, the glow from LANES_TOP, and draw()'s five-point head", () => {
  withNamedTokens(() => {
    const r = drawRig(sampleSnapshot());
    r.surface.overlayCalls.clear();
    r.playhead.emit('4800', false);
    flushFrames();
    const px = 48.5;
    const calls = r.surface.overlayCalls.calls;
    const line = calls.find((c) => c.kind === 'stroke' && c.style === '--select');
    assert.deepEqual(line?.path, [{ op: 'moveTo', args: [px, RU + 2] }, { op: 'lineTo', args: [px, H] }]);
    assert.equal(line?.lineWidth, 1);
    assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === '--white-a070' && c.args.join() === [px - 3, LANES_TOP, 6, H - LANES_TOP].join()), 'the glow');
    const head = calls.find((c) => c.kind === 'fill' && c.style === '--select');
    assert.deepEqual(head?.path?.map((s) => [s.op, ...s.args]), [
      ['moveTo', px - 5.5, RU + 2],
      ['lineTo', px + 5.5, RU + 2],
      ['lineTo', px + 5.5, RU + 8],
      ['lineTo', px, RU + 13],
      ['lineTo', px - 5.5, RU + 8],
    ]);
    r.canvas.destroy();
  });
});

test("parts() names the surface's parts with their boxes and no pending part", () => {
  const r = drawRig(withLocators(sampleSnapshot(), '10000', '30000'), { band: true });
  r.playhead.emit('4800', false);
  flushFrames();
  const parts = r.hooks.parts();
  const byId = Object.fromEntries(parts.map((p) => [p.id, p]));
  assert.deepEqual(parts.map((p) => p.id), ['ruler-upper', 'ruler-lower', 'lane-1', 'lane-2', 'clip-1', 'clip-2', 'clip-3', 'locator-band', 'cursor', 'cursor-head']);
  assert.deepEqual(byId['ruler-upper'], { id: 'ruler-upper', x: 0, y: 0, w: 800, h: RU });
  assert.deepEqual(byId['ruler-lower'], { id: 'ruler-lower', x: 0, y: RU, w: 800, h: RULER_HEIGHT - RU });
  assert.deepEqual(byId['lane-2'], { id: 'lane-2', x: 0, y: LANES_TOP + 53, w: 800, h: 53 });
  const box = clipBox(r.hooks.clips()[0]!);
  assert.deepEqual(byId['clip-1'], { id: 'clip-1', x: box.x, y: box.y, w: box.width, h: box.height });
  const band = r.hooks.locatorBand()!;
  assert.deepEqual(byId['locator-band'], { id: 'locator-band', x: band.x, y: band.y, w: band.width, h: band.height });
  assert.deepEqual(byId.cursor, { id: 'cursor', x: 48, y: RU + 2, w: 1, h: H - RU - 2 });
  assert.deepEqual(byId['cursor-head'], { id: 'cursor-head', x: 43, y: RU + 2, w: 11, h: 11 });
  for (const id of parts.map((p) => p.id)) assert.doesNotMatch(id, /^(marker-track|marker-head|clip-ghost-|lane-ghost)/);
  // The waveform interiors (the fidelity run masks them): each clip's box below its title strip.
  assert.deepEqual(r.hooks.masks()[0], { x: box.x, y: box.y + 13, w: box.width, h: box.height - 13 });
  // Without locators and without a playhead: neither part.
  const bare = drawRig(sampleSnapshot());
  assert.deepEqual(bare.hooks.parts().map((p) => p.id), ['ruler-upper', 'ruler-lower', 'lane-1', 'lane-2', 'clip-1', 'clip-2', 'clip-3']);
  bare.canvas.destroy();
  r.canvas.destroy();
});

test('a press in the marker row does nothing', () => {
  const executed: unknown[] = [];
  clearFrames();
  const surface = fakeSurface(800, 300);
  const m = modelOf(sampleSnapshot());
  const located: string[] = [];
  const canvas = new TimelineCanvas({ content: surface.content, overlay: surface.overlay, container: surface.container, model: m.model, peaks, execute: async (c) => void executed.push(c), onLocate: (f) => void located.push(f) });
  flushFrames();
  const hooks = canvas.testHooks();
  const view = hooks.view();
  canvas.setPlacing('med_sq');
  surface.fire('pointerdown', { clientX: 100, clientY: RULER_HEIGHT + 5 });
  surface.fire('pointermove', { clientX: 100, clientY: RULER_HEIGHT + 30 });
  surface.fire('pointerup', { clientX: 100, clientY: RULER_HEIGHT + 30 });
  assert.deepEqual(executed, [], 'no placement');
  assert.deepEqual(located, [], 'no locate');
  assert.deepEqual(hooks.view(), view, 'no zoom');
  assert.equal(canvas.getState().placingMediaId, 'med_sq', 'still armed');
  canvas.destroy();
});

test('the waveform: two tones per device-pixel column from the peaks, the outer one at 50 % alpha by globalAlpha; waveColumns() holds the outer heights', () => {
  withNamedTokens(() => {
    // med_sq is 48000 frames: loud for the first 24000, silent after.
    const levelOf = (k: number) => {
      const binFrames = 256 * 4 ** k;
      const binCount = Math.ceil(48000 / binFrames);
      const values = Int16Array.from(Array.from({ length: binCount }, (_, i) => (i * binFrames < 24000 ? [-30000, 30000] : [0, 0])).flat());
      return { binFrames, binCount, values };
    };
    const pyramid: PeakPyramid = { channels: 1, frames: 48000, sampleRate: 48000, levels: [0, 1, 2, 3, 4].map(levelOf) };
    const base = sampleSnapshot();
    const muted = { ...track('trk_a'), mute: true };
    const snapshot = { ...base, tracks: [muted, track('trk_b')], entities: { ...base.entities, 'track:trk_a': muted } };
    const r = drawRig(snapshot, { pyramid });
    // clp_1 (trk_b): frames 0..24000 of med_sq, all loud; clp_3 (trk_a, muted): 24000..48000, silent.
    const loud = r.hooks.waveColumns('clp_1');
    assert.ok(loud.length >= 230, `${loud.length} columns`);
    const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_1')!);
    const half = (box.height - 13) / 2 - 2;
    for (const h of loud) assert.ok(Math.abs(h - (30000 / 32767) * half) < 1e-9, `outer ${h}`);
    assert.ok(r.hooks.waveColumns('clp_3').every((h) => h === 0.5), 'silence is half a pixel');
    assert.deepEqual(r.hooks.peakColumns('clp_1'), { drawn: loud.length, nonZero: loud.length });
    const inside = (b: ReturnType<typeof clipBox>) =>
      r.surface.contentCalls.calls.filter((c) => c.kind === 'fillRect' && c.args[2] === 1 && c.args[0]! >= b.x && c.args[0]! < b.x + b.width && c.args[1]! > b.y + 13 - 1 && c.args[1]! < b.y + b.height);
    assert.deepEqual([...new Set(inside(box).map((c) => c.alpha))].sort(), [0.5, 1], 'the outer layer at .5, the inner at 1');
    // The muted track's clip: .5 of each.
    const box3 = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_3')!);
    assert.deepEqual([...new Set(inside(box3).map((c) => c.alpha))].sort(), [0.25, 0.5]);
    r.canvas.destroy();
  });
});

test('the waveform fills between the min and the max: a one-sided signal is drawn above the middle only', () => {
  withNamedTokens(() => {
    // med_sq: 0 to +30000 throughout (never below zero).
    const levelOf = (k: number) => {
      const binFrames = 256 * 4 ** k;
      const binCount = Math.ceil(48000 / binFrames);
      return { binFrames, binCount, values: Int16Array.from(Array.from({ length: binCount }, () => [0, 30000]).flat()) };
    };
    const pyramid: PeakPyramid = { channels: 1, frames: 48000, sampleRate: 48000, levels: [0, 1, 2, 3, 4].map(levelOf) };
    const r = drawRig(sampleSnapshot(), { pyramid });
    const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_1')!);
    const half = (box.height - 13) / 2 - 2;
    const mid = box.y + 13 + (box.height - 13) / 2;
    const rects = r.surface.contentCalls.calls.filter((c) => c.kind === 'fillRect' && c.args[2] === 1 && c.args[0]! >= box.x && c.args[0]! < box.x + box.width && c.args[1]! > box.y + 13 - 1 && c.args[1]! < box.y + box.height);
    const outer = rects.filter((c) => c.alpha === 0.5);
    const inner = rects.filter((c) => c.alpha === 1);
    assert.ok(outer.length >= 230 && inner.length === outer.length, `${outer.length} outer, ${inner.length} inner columns`);
    for (const c of outer) {
      assert.ok(Math.abs(c.args[1]! - (mid - (30000 / 32767) * half)) < 1e-9, `outer top ${c.args[1]}`);
      assert.ok(Math.abs(c.args[1]! + c.args[3]! - mid) < 1e-9, `outer ends at the middle: ${c.args[1]! + c.args[3]!}`);
    }
    for (const c of inner) {
      assert.ok(Math.abs(c.args[1]! - (mid - (30000 / 32767) * half * 0.52)) < 1e-9, `inner top ${c.args[1]}`);
      assert.ok(Math.abs(c.args[1]! + c.args[3]! - mid) < 1e-9, `inner ends at the middle`);
    }
    r.canvas.destroy();
  });
});

// ---- m5b-ui-ghosts (UI redesign 4.2, 5.2): the ghosts are drawn on the
// content layer, which redraws when the ghosts change (the selected plan, its
// preview, its ticked steps, the toggle); the hovered step's outline is the
// overlay's, and a frame in which only the cursor moved leaves the content alone.

function ghostSource(initial: readonly Ghost[] = []) {
  let ghosts = initial;
  let outline: number | null = null;
  const pinned: number[] = [];
  const listeners = new Set<() => void>();
  const reveals = new Set<(step: number) => void>();
  const source: GhostSource = {
    ghosts: () => ghosts,
    outlineStep: () => outline,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    pin: (step) => void pinned.push(step),
    onReveal: (fn) => {
      reveals.add(fn);
      return () => void reveals.delete(fn);
    },
  };
  return {
    source,
    pinned,
    set(next: readonly Ghost[]) {
      ghosts = next;
      for (const fn of [...listeners]) fn();
    },
    hover(step: number | null) {
      outline = step;
      for (const fn of [...listeners]) fn();
    },
    reveal(step: number) {
      for (const fn of [...reveals]) fn(step);
    },
  };
}

const SAMPLE_GHOSTS: readonly Ghost[] = [
  { kind: 'track-add', step: 1, trackId: 'trk_new', name: 'Pad', channels: 2, key: 'ghost' },
  { kind: 'clip-place', step: 2, clipId: 'clp_new', trackId: 'trk_new', mediaId: 'med_sq', position: '0', sourceStart: '0', length: '9600' },
  { kind: 'clip-move', step: 3, clipId: 'clp_1', mediaId: 'med_sq', fromTrackId: 'trk_b', trackId: 'trk_b', from: '4800', position: '19200', sourceStart: '0', length: '24000' },
];

function ghostRig(initial: readonly Ghost[] = SAMPLE_GHOSTS, height = 300) {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(800, height);
  const m = modelOf(sampleSnapshot());
  const playhead = playheadOf();
  const ghosts = ghostSource(initial);
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async () => ({}),
    framesPerPixel: 100,
    playhead: playhead.source,
    ghosts: ghosts.source,
  });
  flushFrames();
  return { surface, canvas, playhead, ghosts, hooks: canvas.testHooks() };
}

test('new ghosts, the toggle and a ticked step redraw the content once; the hovered step redraws the overlay only', () => {
  const r = ghostRig([]);
  let content = r.hooks.contentDraws();
  const expectContent = (what: string) => {
    flushFrames();
    assert.equal(r.hooks.contentDraws(), content + 1, what);
    content = r.hooks.contentDraws();
  };
  r.ghosts.set(SAMPLE_GHOSTS);
  expectContent('ghosts of a selected plan');
  r.ghosts.set(SAMPLE_GHOSTS.filter((g) => g.step !== 2));
  expectContent('a step unticked');
  r.ghosts.set([]);
  expectContent('the toggle off');
  r.ghosts.set(SAMPLE_GHOSTS);
  expectContent('the toggle on');
  const overlay = r.hooks.overlayDraws();
  r.ghosts.hover(2);
  flushFrames();
  assert.equal(r.hooks.contentDraws(), content, 'a hover leaves the content alone');
  assert.equal(r.hooks.overlayDraws(), overlay + 1);
  assert.equal(r.hooks.ghostOutline(), 2);
  r.ghosts.hover(null);
  flushFrames();
  assert.equal(r.hooks.ghostOutline(), null);
  assert.equal(r.hooks.contentDraws(), content);
  r.canvas.destroy();
});

test('with ghosts on, a playhead-only frame does not redraw the content', () => {
  const r = ghostRig();
  const content = r.hooks.contentDraws();
  for (let i = 1; i <= 5; i += 1) {
    r.playhead.emit(String(i * 4800), true);
    flushFrames();
  }
  assert.equal(r.hooks.contentDraws(), content);
  r.canvas.destroy();
});

test('the hooks give the ghosts of the last content frame and their parts: clip-ghost-new, clip-ghost-move, lane-ghost', () => {
  withNamedTokens(() => {
    const r = ghostRig();
    assert.deepEqual(r.hooks.ghosts(), SAMPLE_GHOSTS);
    const parts = new Map(r.hooks.parts().map((p) => [p.id, p]));
    // trk_b and trk_a, 53 px each from LANES_TOP: the proposed lane is the third.
    assert.deepEqual(parts.get('lane-ghost'), { id: 'lane-ghost', x: 0, y: LANES_TOP + 2 * 53, w: 800, h: 53 });
    assert.deepEqual(parts.get('clip-ghost-new'), { id: 'clip-ghost-new', x: 1, y: LANES_TOP + 2 * 53 + 3, w: 94, h: 46 });
    assert.deepEqual(parts.get('clip-ghost-move'), { id: 'clip-ghost-move', x: 193, y: LANES_TOP + 3, w: 238, h: 46 });
    // Drawn in the agent violet, dashed and hatched; the original of the moved clip at 38 %.
    const calls = r.surface.contentCalls.calls;
    assert.ok(calls.some((c) => c.kind === 'stroke' && c.style === '--ai' && c.lineWidth === 1.25), 'the dashed outline');
    assert.ok(calls.some((c) => c.kind === 'stroke' && c.style === '--ai-a160' && c.lineWidth === 4), 'the clip hatch');
    assert.ok(calls.some((c) => c.kind === 'stroke' && c.style === '--ai-a070' && c.lineWidth === 5), 'the lane hatch');
    assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai-a100'), 'the ghost body');
    assert.ok(calls.some((c) => c.alpha === 0.38), 'the original at 38 %');
    r.ghosts.set([]);
    flushFrames();
    assert.deepEqual(r.hooks.ghosts(), []);
    assert.ok(!r.hooks.parts().some((p) => /ghost/.test(p.id)));
    r.canvas.destroy();
  });
});

test('a click on a ghost clip pins its step and selects nothing; a click on a moved original selects it and pins its step', () => {
  const r = ghostRig();
  const parts = new Map(r.hooks.parts().map((p) => [p.id, p]));
  const ghost = parts.get('clip-ghost-new')!;
  r.surface.fire('pointerdown', { clientX: ghost.x + 20, clientY: ghost.y + 20 });
  r.surface.fire('pointerup', { clientX: ghost.x + 20, clientY: ghost.y + 20 });
  flushFrames();
  assert.deepEqual(r.ghosts.pinned, [2]);
  assert.deepEqual(r.hooks.selectedClips(), []);
  const original = r.hooks.clips().find((c) => c.clipId === 'clp_1')!;
  const box = clipBox(original);
  r.surface.fire('pointerdown', { clientX: box.x + 10, clientY: box.y + 20 });
  r.surface.fire('pointerup', { clientX: box.x + 10, clientY: box.y + 20 });
  flushFrames();
  assert.deepEqual(r.hooks.selectedClips(), ['clp_1']);
  assert.deepEqual(r.ghosts.pinned, [2, 3]);
  r.canvas.destroy();
});

test('a reveal scrolls by the least amount that shows the step\'s ghosts', () => {
  const far: readonly Ghost[] = [{ kind: 'clip-place', step: 1, clipId: 'clp_far', trackId: 'trk_a', mediaId: 'med_sq', position: '200000', sourceStart: '0', length: '9600' }];
  const r = ghostRig(far);
  assert.equal(r.hooks.view().scrollFrames, '0');
  r.ghosts.reveal(1);
  flushFrames();
  // The ghost's box ends at x 2095 (200000 / 100 + 96 - 1); the view is 800 px wide: 1295 px of scroll.
  assert.equal(r.hooks.view().scrollFrames, String(1295 * 100));
  // Already in view: no scroll.
  r.ghosts.reveal(1);
  flushFrames();
  assert.equal(r.hooks.view().scrollFrames, String(1295 * 100));
  r.canvas.destroy();
});

// 4.2, "Linking": a gain, pan, mute, solo or rename ghost lives on the track
// header (and the strip), not on the canvas; a reveal still scrolls the lanes,
// which the track list follows, by the least amount that shows the track's row.
test('a reveal of a header-only ghost (gain, pan, mute, solo, rename) scrolls the lanes to its track\'s row', () => {
  const header: readonly Ghost[] = [
    { kind: 'gain', step: 1, trackId: 'trk_a', before: 0, after: -3000 },
    { kind: 'pan', step: 2, trackId: 'trk_a', before: 0, after: 0.5 },
    { kind: 'mute', step: 3, trackId: 'trk_a', before: false, after: true },
    { kind: 'solo', step: 4, trackId: 'trk_a', before: false, after: true },
    { kind: 'rename', step: 5, trackId: 'trk_a', before: 'A', after: 'A2' },
  ];
  for (const g of header) {
    // trk_b, then trk_a (LANES_TOP + 53 to LANES_TOP + 106); 60 px of lanes
    // show above the horizontal scrollbar.
    const r = ghostRig([g], LANES_TOP + 60 + SCROLLBAR);
    assert.equal(r.hooks.view().scrollY ?? 0, 0);
    r.ghosts.reveal(g.step);
    flushFrames();
    assert.equal(r.hooks.view().scrollY, 46, `${g.kind}: the row's bottom meets the view's`);
    assert.equal(r.hooks.view().scrollFrames, '0', `${g.kind}: no sideways scroll`);
    r.ghosts.reveal(g.step);
    flushFrames();
    assert.equal(r.hooks.view().scrollY, 46, `${g.kind}: already in view`);
    assert.ok(!r.hooks.parts().some((p) => /ghost/.test(p.id)), `${g.kind}: nothing drawn on the canvas`);
    r.canvas.destroy();
  }
});

test('a removed track\'s lane is cross-hatched in violet with its step disc (lane-ghost-remove), even with no clip on it', () => {
  withNamedTokens(() => {
    const removal: readonly Ghost[] = [{ kind: 'track-remove', step: 4, trackId: 'trk_a' }];
    const r = ghostRig(removal);
    const parts = new Map(r.hooks.parts().map((p) => [p.id, p]));
    // trk_b, then trk_a: the second lane.
    assert.deepEqual(parts.get('lane-ghost-remove'), { id: 'lane-ghost-remove', x: 0, y: LANES_TOP + 53, w: 800, h: 53 });
    const calls = r.surface.contentCalls.calls;
    assert.ok(calls.some((c) => c.kind === 'stroke' && c.style === '--ai-a070' && c.lineWidth === 5), 'the lane cross-hatch');
    assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai'), 'the step disc');
    r.ghosts.set([]);
    flushFrames();
    assert.ok(!r.hooks.parts().some((p) => p.id === 'lane-ghost-remove'));
    r.canvas.destroy();
  });
});

// m5b-ui-audition (UI redesign 4.3): while the proposal is heard every ghost
// the event display draws is solid (what is playing): the proposed lane, a
// ghost clip, a removed lane and a removed clip lose their hatch and their
// dashed outline, the locator ghost band its dash; the value each replaces,
// main's, is the faint outline: a moved clip's original is its outline in
// --ai-a300 instead of the clip at 38 %.
test('while the proposal is heard every canvas ghost is solid, unhatched and undashed, a moved clip\'s original its faint outline', () => {
  withNamedTokens(() => {
    const solid = (ghosts: readonly Ghost[]) => ghosts.map((g) => ({ ...g, mode: 'solid' }) as Ghost);
    const locators: Ghost = { kind: 'locators', step: 4, before: null, after: { left: '9600', right: '19200' } };
    const removal: readonly Ghost[] = [
      { kind: 'track-remove', step: 1, trackId: 'trk_a' },
      { kind: 'clip-remove', step: 1, clipId: 'clp_2', trackId: 'trk_a', mediaId: 'med_si', position: '0', sourceStart: '1000', length: '9600', cascade: true },
    ];
    const hatch = (c: Call) => c.kind === 'stroke' && (c.style === '--ai-a070' || c.style === '--ai-a160');
    const ghostStrokes = (calls: readonly Call[]) => calls.filter((c) => (c.kind === 'stroke' || c.kind === 'strokeRect') && c.style.startsWith('--ai'));
    for (const set of [[...SAMPLE_GHOSTS, locators], removal]) {
      // Dashed and hatched as m5b-ui-ghosts draws a proposal.
      const dashed = ghostRig(set);
      const before = dashed.surface.contentCalls.calls;
      assert.ok(ghostStrokes(before).some((c) => c.dash.length > 0), 'a dashed ghost outline');
      assert.ok(before.some(hatch), 'a hatch');
      dashed.canvas.destroy();

      const r = ghostRig(solid(set));
      const calls = r.surface.contentCalls.calls;
      assert.deepEqual(calls.filter(hatch), [], 'no lane or clip hatch');
      assert.deepEqual(ghostStrokes(calls).filter((c) => c.dash.length > 0), [], 'no dashed ghost outline');
      if (set === removal) {
        // The removed lane and clip: the ghost body, an unbroken outline and the step disc.
        const lane = r.hooks.parts().find((p) => p.id === 'lane-ghost-remove')!;
        assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === '--ai-a100' && c.args[1] === lane.y && c.args[2] === lane.w), 'the removed lane\'s body');
        const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_2')!);
        assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai-a100' && c.path?.[0]?.op === 'roundRect' && c.path[0].args[0] === box.x && c.path[0].args[1] === box.y), 'the removed clip\'s body');
        assert.ok(calls.some((c) => c.kind === 'stroke' && c.style === '--ai' && c.lineWidth === 1.25), 'the removed clip\'s outline');
        assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai'), 'the step disc');
      } else {
        // The proposed lane: the ghost body over the lane, no hatch.
        const lane = r.hooks.parts().find((p) => p.id === 'lane-ghost')!;
        assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === '--ai-a100' && c.args[1] === lane.y && c.args[2] === lane.w), 'the proposed lane\'s body');
        // The locator ghost band's outline, unbroken.
        assert.ok(calls.some((c) => c.kind === 'strokeRect' && c.style === '--ai' && c.dash.length === 0), 'the band\'s outline');
        // The moved clip's original: its faint outline, not the clip at 38 %.
        assert.ok(!calls.some((c) => c.alpha === 0.38), 'no clip at 38 %');
        const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_1')!);
        const outline = calls.filter((c) => c.kind === 'stroke' && c.style === '--ai-a300' && c.path?.[0]?.op === 'roundRect');
        assert.equal(outline.length, 1, 'one faint outline');
        assert.ok(Math.abs(outline[0]!.path![0]!.args[0]! - box.x) < 1 && Math.abs(outline[0]!.path![0]!.args[1]! - box.y) < 1, 'at the original\'s box');
        assert.deepEqual(outline[0]!.dash, []);
        // Its peak columns are not drawn, and the hook says it is an outline,
        // so a wait for every clip's waveform (the UX tour's) passes it by.
        assert.deepEqual(r.hooks.peakColumns('clp_1'), { drawn: 0, nonZero: 0, outline: true });
      }
      r.canvas.destroy();
    }
  });
});

// ---- m5b-ui-fades (UI redesign 3.2, "How a fade is drawn"; 4.2, 4.3): a
// clip's fades are draw()'s --bg-0-a550 shade and its 1 px --select line on
// the real gain curve at the real length, with the waveform's columns scaled
// by the gain; the triangles at the fades' ends are the content layer's on a
// selected clip and the overlay's on a hovered one, only while the engine
// lists the fades (fadesEnabled); a plan's fade step is a dashed --ai curve,
// a removed side's shade cross-hatched, solid while heard.

const FADES = { fadeIn: { length: '4800', curve: 'linear' as const }, fadeOut: { length: '2400', curve: 'equal_power' as const } };

function fadedSnapshot(): Snapshot {
  const base = sampleSnapshot();
  const clp1 = { ...(base.entities['clip:clp_1'] as Snapshot['clips'][number]), ...FADES };
  return { ...base, clips: base.clips.map((c) => (c.id === 'clp_1' ? clp1 : c)), entities: { ...base.entities, 'clip:clp_1': clp1 } };
}

// The points of a path made of moveTo / lineTo (closePath dropped).
const pointsOf = (call: Call | undefined) => (call?.path ?? []).filter((s) => s.op === 'moveTo' || s.op === 'lineTo').map((s) => [s.args[0], s.args[1]]);
const same = (a: ReadonlyArray<readonly number[]>, b: ReadonlyArray<readonly [number, number]>) => a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]);
// A filled triangle: moveTo, two lineTo and closePath.
const isTriangle = (c: Call) => c.kind === 'fill' && c.path?.length === 4 && c.path[0]!.op === 'moveTo' && c.path[1]!.op === 'lineTo' && c.path[2]!.op === 'lineTo' && c.path[3]!.op === 'closePath';
const triangleAt = (calls: readonly Call[], points: ReadonlyArray<readonly [number, number]>) => calls.some((c) => isTriangle(c) && c.style === '--select' && same(pointsOf(c), points));

function loudPyramid(): PeakPyramid {
  const levelOf = (k: number) => {
    const binFrames = 256 * 4 ** k;
    const binCount = Math.ceil(48000 / binFrames);
    return { binFrames, binCount, values: Int16Array.from(Array.from({ length: binCount }, () => [-30000, 30000]).flat()) };
  };
  return { channels: 1, frames: 48000, sampleRate: 48000, levels: [0, 1, 2, 3, 4].map(levelOf) };
}

test("a clip's fades: draw()'s --bg-0-a550 shade and a 1 px --select line on the gain curve at the real length, on an unselected clip, with or without fadesEnabled", () => {
  withNamedTokens(() => {
    for (const fadesEnabled of [true, false]) {
      const r = drawRig(fadedSnapshot(), { fadesEnabled });
      const calls = r.surface.contentCalls.calls;
      const box = clipBox(r.hooks.clips().find((c) => c.clipId === 'clp_1')!);
      // 4800 and 2400 frames at 100 frames per pixel: 48 and 24 px.
      for (const [side, px, curve] of [['fadeIn', 48, 'linear'], ['fadeOut', 24, 'equal_power']] as const) {
        const shade = calls.filter((c) => c.kind === 'fill' && c.style === '--bg-0-a550' && same(pointsOf(c), fadeShadePoints(box, side, px, curve)));
        assert.equal(shade.length, 1, `${side}: the shade between the curve and the title strip`);
        assert.equal(shade[0]!.path!.at(-1)!.op, 'closePath');
        const line = calls.filter((c) => c.kind === 'stroke' && c.style === '--select' && same(pointsOf(c), fadeCurvePoints(box, side, px, curve)));
        assert.equal(line.length, 1, `${side}: the curve`);
        assert.equal(line[0]!.lineWidth, 1);
        assert.ok(calls.indexOf(line[0]!) > calls.indexOf(shade[0]!), 'the line over the shade');
      }
      // Exactly the two sides' shades: the other clips have no fade.
      assert.equal(calls.filter((c) => c.style === '--bg-0-a550').length, 2);
      // Unselected: no triangle on the content layer.
      assert.deepEqual(calls.filter(isTriangle), [], 'no triangle on an unselected clip');
      r.canvas.destroy();
    }
  });
});

test("a faded clip's waveform: each column scaled by the fade gain at its frame, the unfaded middle as before", () => {
  withNamedTokens(() => {
    const outerOf = (snapshot: Snapshot) => {
      const r = drawRig(snapshot, { pyramid: loudPyramid() });
      const rect = r.hooks.clips().find((c) => c.clipId === 'clp_1')!;
      const box = clipBox(rect);
      const columns = r.surface.contentCalls.calls
        .filter((c) => c.kind === 'fillRect' && c.alpha === 0.5 && c.args[2] === 1 && c.args[0]! >= box.x && c.args[0]! < box.x + box.width && c.args[1]! > box.y + 13 - 1 && c.args[1]! < box.y + box.height)
        .map((c) => ({ x: c.args[0]!, half: c.args[3]! / 2 }));
      r.canvas.destroy();
      return { rect, box, columns };
    };
    const plain = outerOf(sampleSnapshot());
    const faded = outerOf(fadedSnapshot());
    assert.ok(faded.columns.length >= 230 && faded.columns.length === plain.columns.length, `${faded.columns.length} columns`);
    const full = (30000 / 32767) * ((faded.box.height - 13) / 2 - 2);
    // The architecture spec's gains: linear x in, sin(x pi / 2) out, mirrored from the clip's end.
    const gainAt = (n: number) => {
      let gain = 1;
      if (n < 4800) gain *= n / 4800;
      const m = 24000 - 1 - n;
      if (m < 2400) gain *= Math.sin(((m / 2400) * Math.PI) / 2);
      return gain;
    };
    let scaled = 0;
    faded.columns.forEach((c, i) => {
      const n = Math.min(23999, Math.floor((c.x + 0.5 - faded.rect.x) * 100));
      const expected = Math.max(full * gainAt(n), 0.5);
      assert.ok(Math.abs(c.half - expected) < 1e-9, `column at ${c.x} (frame ${n}): ${c.half}, expected ${expected}`);
      assert.ok(Math.abs(plain.columns[i]!.half - full) < 1e-9, 'unfaded: full height');
      if (gainAt(n) < 1) scaled += 1;
    });
    assert.ok(scaled >= 70, `${scaled} columns inside the fades`);
  });
});

test("the fade triangles: on the content layer for a selected clip, on the overlay for a hovered one, at fadeHandles(); none with fadesEnabled off", () => {
  withNamedTokens(() => {
    for (const fadesEnabled of [true, false]) {
      // Selected: the content layer's.
      const r = drawRig(fadedSnapshot(), { fadesEnabled });
      const rect = r.hooks.clips().find((c) => c.clipId === 'clp_1')!;
      const box = clipBox(rect);
      const handles = fadeHandles(box, FADES, 100);
      r.surface.fire('pointerdown', { clientX: box.x + 100, clientY: box.y + 20 });
      r.surface.fire('pointerup', { clientX: box.x + 100, clientY: box.y + 20 });
      flushFrames();
      assert.deepEqual(r.hooks.selectedClips(), ['clp_1']);
      const content = r.surface.contentCalls.calls;
      for (const side of ['fadeIn', 'fadeOut'] as const) {
        assert.equal(triangleAt(content, handles[side].points), fadesEnabled, `${side}: the selected clip's triangle on the content layer (fadesEnabled ${fadesEnabled})`);
      }
      assert.equal(content.filter(isTriangle).length, fadesEnabled ? 2 : 0);
      r.canvas.destroy();

      // Hovered, not selected: the overlay's, and none on the content layer.
      const h = drawRig(fadedSnapshot(), { fadesEnabled });
      h.surface.contentCalls.clear();
      h.surface.overlayCalls.clear();
      h.surface.fire('pointermove', { clientX: box.x + 100, clientY: box.y + 20 });
      flushFrames();
      assert.deepEqual(h.hooks.selectedClips(), []);
      const overlay = h.surface.overlayCalls.calls;
      for (const side of ['fadeIn', 'fadeOut'] as const) {
        assert.equal(triangleAt(overlay, handles[side].points), fadesEnabled, `${side}: the hovered clip's triangle on the overlay (fadesEnabled ${fadesEnabled})`);
      }
      assert.equal(overlay.filter(isTriangle).length, fadesEnabled ? 2 : 0);
      assert.deepEqual(h.surface.contentCalls.calls.filter(isTriangle), [], 'no triangle on the content layer for a hovered clip');
      h.canvas.destroy();
    }
  });
});

test("a plan's fade step: the proposed side a dashed --ai curve at its length, a side set to 0 its current shade cross-hatched, the step's disc; solid while heard", () => {
  withNamedTokens(() => {
    const ghost: Ghost = {
      kind: 'fade',
      step: 2,
      clipId: 'clp_1',
      trackId: 'trk_b',
      position: '4800',
      length: '24000',
      before: { fadeIn: { length: '4800', curve: 'linear' }, fadeOut: null },
      after: { fadeIn: null, fadeOut: { length: '2400', curve: 'equal_power' } },
    };
    for (const mode of [undefined, 'solid'] as const) {
      const r = ghostRig([mode ? ({ ...ghost, mode } as Ghost) : ghost]);
      const calls = r.surface.contentCalls.calls;
      const rect = r.hooks.clips().find((c) => c.clipId === 'clp_1')!;
      const box = ghostClipBox(rect.y, rect.height, '4800', '24000', r.hooks.view());
      assert.deepEqual(box, clipBox(rect), "the ghost on the clip's box");
      // The fade out the step adds: a --ai line on the proposed curve (24 px, equal power).
      const curve = calls.filter((c) => c.kind === 'stroke' && c.style === '--ai' && same(pointsOf(c), fadeCurvePoints(box, 'fadeOut', 24, 'equal_power')));
      assert.equal(curve.length, 1, 'the proposed curve');
      assert.equal(curve[0]!.lineWidth, 1.25);
      if (mode) assert.deepEqual(curve[0]!.dash, [], 'heard: unbroken');
      else assert.ok(curve[0]!.dash.length > 0, 'dashed');
      // The fade in the step removes: its current shade (48 px, linear).
      const shadePath = (c: Call) => same(pointsOf(c), fadeShadePoints(box, 'fadeIn', 48, 'linear'));
      const hatch = calls.filter((c) => c.kind === 'stroke' && c.style === '--ai-a160');
      if (mode) {
        assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai-a100' && shadePath(c)), 'heard: the removed shade as the ghost body');
        assert.deepEqual(hatch, [], 'heard: no hatch');
      } else {
        const clip = calls.findIndex((c) => c.kind === 'clip' && shadePath(c));
        assert.ok(clip >= 0, 'the hatch clipped to the removed shade');
        assert.ok(hatch.length > 0 && hatch.every((c) => calls.indexOf(c) > clip), 'cross-hatched inside it');
        assert.ok(hatch.some((c) => (c.path ?? []).length >= 4), 'both diagonals: crossed');
      }
      // No violet on the side the step leaves alone, and the clip's own fade shade is not drawn (clp_1 has none in main).
      assert.ok(!calls.some((c) => c.style === '--bg-0-a550'), 'no fade in main');
      // The step's disc.
      assert.ok(calls.some((c) => c.kind === 'fill' && c.style === '--ai' && c.path?.some((s) => s.op === 'arc')), 'the step disc');
      assert.ok(calls.some((c) => c.kind === 'fillText' && c.text === '2'), 'the step number');
      r.canvas.destroy();
    }
  });
});

// ---- m5b-ui-markers (UI redesign 3.2, "Marker track" and "How markers are
// drawn"; 4.2): with the marker track enabled (features.markers and the four
// commands) the content layer draws draw()'s marker row (--bg-info, the
// divider at TOP - 1) and on it each position marker's 14 % tint, 2 px bar and
// "N  name" label in its track-palette colour, then each cycle marker's tinted
// range with its two bars and label; parts() reports marker-track. The
// gestures each send one command list; without the track the row stays empty.

const MARKER_SET = [marker('mk_1', 1, '0', 'Intro'), marker('mk_2', 2, '384000', 'Verse 1'), marker('mk_c', 1, '768000', 'Loop', '384000')];

// One track with a clip over bars 1 to 16 (40 px a bar at 2400 frames per pixel), and the markers.
function markerSnapshot(markers = MARKER_SET): Snapshot {
  return withMarkers(snapshotOf(['t0'], [track('t0')], [media('med_sq', '1536000')], [clip('clp_1', 't0', 'med_sq', '0', '0', '1536000')]), markers);
}

function markerRig(options: { enabled?: boolean; snapshot?: Snapshot; ghosts?: readonly Ghost[]; allows?: (op: string) => boolean } = {}) {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(800, 300);
  const m = modelOf(options.snapshot ?? markerSnapshot());
  const playhead = playheadOf();
  const band = bandSource();
  const ghosts = ghostSource(options.ghosts ?? []);
  const executed: Array<{ commands: unknown; revision: string }> = [];
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async (commands, revision) => void executed.push({ commands, revision }),
    framesPerPixel: 2400,
    playhead: playhead.source,
    locators: band.source,
    ghosts: ghosts.source,
    ...(options.allows ? { allows: options.allows } : {}),
    markersEnabled: () => options.enabled ?? true,
  });
  flushFrames();
  return { surface, m, canvas, playhead, band, executed, hooks: canvas.testHooks() };
}

test("the marker row: draw()'s --bg-info row and divider, each flag's tint, bar and label, then the cycle marker; marker-track in parts()", () => {
  withNamedTokens(() => {
    const r = markerRig();
    const calls = r.surface.contentCalls.calls;
    const at = (style: string, rect: readonly number[], alpha = 1) =>
      calls.findIndex((c) => c.kind === 'fillRect' && c.style === style && c.alpha === alpha && rect.every((v, i) => c.args[i] === v));
    const row = at('--bg-info', [0, 40, 800, 20]);
    const divider = at('--divider', [0, 59, 800, 1]);
    const c1 = markerColourVar('mk_1');
    const c2 = markerColourVar('mk_2');
    const cc = markerColourVar('mk_c');
    // Intro: its tint to Verse 1 at 160 px; Verse 1's to the end of the clip at 640 px (a cycle marker ends no tint).
    const tint1 = at(c1, [1, 42, 158, 15], 0.14);
    const bar1 = at(c1, [0, 42, 2, 15]);
    const tint2 = at(c2, [161, 42, 478, 15], 0.14);
    const bar2 = at(c2, [160, 42, 2, 15]);
    // The cycle marker over bars 9 to 13: its range at 14 % and a bar inside each end.
    const cycleTint = at(cc, [320, 42, 160, 15], 0.14);
    const cycleLeft = at(cc, [320, 42, 2, 15]);
    const cycleRight = at(cc, [478, 42, 2, 15]);
    for (const [name, index] of Object.entries({ row, divider, tint1, bar1, tint2, bar2, cycleTint, cycleLeft, cycleRight })) assert.ok(index >= 0, name);
    assert.ok(row < tint1 && tint1 < bar1, 'the row, then the flags');
    assert.ok(Math.max(tint2, bar2) < cycleTint, 'the cycle marker above the position tints');
    // The labels at x + 7 and the row's middle, in --fw-strong --fs-micro.
    const labels = calls.filter((c) => c.kind === 'fillText' && c.args[1] === 50);
    assert.deepEqual(labels.map((c) => [c.text, c.args[0]]), [['1  Intro', 7], ['2  Verse 1', 167], ['1  Loop', 327]]);
    for (const label of labels) assert.ok(label.font.startsWith(`${TOKENS['fw-strong']} ${TOKENS['fs-micro']} `), label.font);
    // The parts: the marker row, and one part per marker drawn.
    const parts = Object.fromEntries(r.hooks.parts().map((p) => [p.id, p]));
    assert.deepEqual(parts['marker-track'], { id: 'marker-track', x: 0, y: 40, w: 800, h: 20 });
    assert.deepEqual(r.hooks.markers().map((s) => s.id), ['mk_1', 'mk_2', 'mk_c']);
    r.canvas.destroy();
  });
});

test('without the marker track: no marker-track part, nothing drawn in the row, and a press there sends nothing', () => {
  withNamedTokens(() => {
    const r = markerRig({ enabled: false });
    const calls = r.surface.contentCalls.calls;
    assert.ok(!r.hooks.parts().some((p) => p.id.startsWith('marker')), 'no marker part');
    const inRow = calls.filter((c) => (c.kind === 'fillRect' || c.kind === 'strokeRect') && c.args[1]! < LANES_TOP && c.args[1]! + c.args[3]! > RULER_HEIGHT);
    assert.deepEqual(inRow, [], 'the row is empty');
    assert.deepEqual(r.hooks.markers(), []);
    r.surface.fire('pointerdown', { clientX: 103, clientY: 50, altKey: true });
    r.surface.fire('pointerup', { clientX: 103, clientY: 50, altKey: true });
    r.surface.fire('pointerdown', { clientX: 560, clientY: 50, ctrlKey: true });
    r.surface.fire('pointermove', { clientX: 640, clientY: 50, ctrlKey: true });
    r.surface.fire('pointerup', { clientX: 640, clientY: 50, ctrlKey: true });
    assert.equal(r.canvas.insertMarker(), false);
    assert.deepEqual(r.executed, []);
    r.canvas.destroy();
  });
});

test('Alt-click adds a snapped position marker, Ctrl-drag on empty space a cycle marker, Insert one at the cursor: one command list each', () => {
  const r = markerRig();
  // Snap on, Adapt to Zoom: a beat (24000 frames, 10 px) at this zoom. 103 px is 247200 frames: beat 10.
  r.surface.fire('pointerdown', { clientX: 103, clientY: 50, altKey: true });
  r.surface.fire('pointerup', { clientX: 103, clientY: 50, altKey: true });
  assert.equal(r.executed.length, 1);
  const [add] = r.executed[0]!.commands as Array<Record<string, unknown>>;
  assert.deepEqual({ ...add, markerId: undefined }, { op: 'marker.add', markerId: undefined, position: '240000' });
  assert.match(String(add!.markerId), /^mk_[0-9a-f]{16}$/);
  assert.equal(r.executed[0]!.revision, 'r7');
  // Ctrl-drag from 560 to 640 px (bars 15 to 17).
  r.surface.fire('pointerdown', { clientX: 560, clientY: 50, ctrlKey: true });
  r.surface.fire('pointermove', { clientX: 600, clientY: 50, ctrlKey: true });
  r.surface.fire('pointerup', { clientX: 640, clientY: 50, ctrlKey: true });
  assert.equal(r.executed.length, 2);
  const [cycle] = r.executed[1]!.commands as Array<Record<string, unknown>>;
  assert.deepEqual({ op: cycle!.op, position: cycle!.position, length: cycle!.length }, { op: 'marker.add', position: '1344000', length: '192000' });
  // A Ctrl-click without a drag draws nothing.
  r.surface.fire('pointerdown', { clientX: 700, clientY: 50, ctrlKey: true });
  r.surface.fire('pointerup', { clientX: 700, clientY: 50, ctrlKey: true });
  assert.equal(r.executed.length, 2);
  // Insert: at the project cursor, unsnapped.
  r.playhead.emit('100001', false);
  flushFrames();
  assert.equal(r.canvas.insertMarker(), true);
  const [inserted] = r.executed[2]!.commands as Array<Record<string, unknown>>;
  assert.deepEqual({ op: inserted!.op, position: inserted!.position }, { op: 'marker.add', position: '100001' });
  r.canvas.destroy();
});

test('a drag moves a marker (snapped; Ctrl unsnapped), an edge drag resizes a cycle marker, a click selects and Delete removes it', () => {
  const r = markerRig();
  // Verse 1's flag at 160 px dragged 24 px (57600 frames): 441600, snapped to beat 18.
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50 });
  r.surface.fire('pointermove', { clientX: 175, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 185, clientY: 50 });
  assert.deepEqual(r.executed.map((e) => e.commands), [[{ op: 'marker.move', markerId: 'mk_2', position: '432000' }]]);
  // With Ctrl: unsnapped.
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50, ctrlKey: true });
  r.surface.fire('pointermove', { clientX: 185, clientY: 50, ctrlKey: true });
  r.surface.fire('pointerup', { clientX: 185, clientY: 50, ctrlKey: true });
  assert.deepEqual(r.executed[1]!.commands, [{ op: 'marker.move', markerId: 'mk_2', position: '441600' }]);
  // The cycle marker's right edge (480 px) to 520 px: length 480000.
  r.surface.fire('pointerdown', { clientX: 480, clientY: 50 });
  r.surface.fire('pointermove', { clientX: 500, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 520, clientY: 50 });
  assert.deepEqual(r.executed[2]!.commands, [{ op: 'marker.move', markerId: 'mk_c', position: '768000', length: '480000' }]);
  // A click selects (no command); a click on empty space clears; Delete removes the selected one.
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 161, clientY: 50 });
  assert.equal(r.executed.length, 3);
  assert.equal(r.hooks.selectedMarker(), 'mk_2');
  void r.canvas.deleteSelected();
  assert.deepEqual(r.executed[3]!.commands, [{ op: 'marker.remove', markerId: 'mk_2' }]);
  r.surface.fire('pointerdown', { clientX: 700, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 700, clientY: 50 });
  assert.equal(r.hooks.selectedMarker(), null);
  r.canvas.destroy();
});

test('a marker selection and a clip selection exclude each other', () => {
  const r = markerRig();
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 161, clientY: 50 });
  assert.equal(r.hooks.selectedMarker(), 'mk_2');
  // A click on the clip in the lane selects it and drops the marker.
  r.surface.fire('pointerdown', { clientX: 300, clientY: LANES_TOP + 30 });
  r.surface.fire('pointerup', { clientX: 300, clientY: LANES_TOP + 30 });
  assert.deepEqual(r.hooks.selectedClips(), ['clp_1']);
  assert.equal(r.hooks.selectedMarker(), null);
  // And the other way round.
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 161, clientY: 50 });
  assert.equal(r.hooks.selectedMarker(), 'mk_2');
  assert.deepEqual(r.hooks.selectedClips(), []);
  void r.canvas.deleteSelected();
  assert.deepEqual(r.executed.map((e) => e.commands), [[{ op: 'marker.remove', markerId: 'mk_2' }]], 'the marker, not the clip');
  r.canvas.destroy();
});

test('a double-click on a cycle marker outside its name sets the locators to it; on its name it does not', () => {
  const r = markerRig();
  r.surface.fire('dblclick', { clientX: 400, clientY: 50 });
  assert.deepEqual(r.band.edits, [{ left: 768000n, right: 1152000n }]);
  // The name "1  Loop" from 327 px.
  r.surface.fire('dblclick', { clientX: 335, clientY: 50 });
  assert.equal(r.band.edits.length, 1);
  assert.deepEqual(r.executed, []);
  r.canvas.destroy();
});

test('the edit guard (allows) holds every marker gesture: nothing is sent', () => {
  const r = markerRig({ allows: (op) => !op.startsWith('marker.') });
  r.surface.fire('pointerdown', { clientX: 103, clientY: 50, altKey: true });
  r.surface.fire('pointerup', { clientX: 103, clientY: 50, altKey: true });
  r.surface.fire('pointerdown', { clientX: 161, clientY: 50 });
  r.surface.fire('pointermove', { clientX: 185, clientY: 50 });
  r.surface.fire('pointerup', { clientX: 185, clientY: 50 });
  assert.equal(r.canvas.insertMarker(), false);
  assert.deepEqual(r.executed, []);
  r.canvas.destroy();
});

test('the marker keys locate: position markers by number (never a cycle marker), next and previous over both kinds', () => {
  clearFrames();
  const surface = fakeSurface(800, 300);
  const m = modelOf(markerSnapshot([...MARKER_SET, marker('mk_3', 3, '960000', 'Chorus'), marker('mk_c3', 3, '48000', 'Fill', '24000')]));
  const playhead = playheadOf();
  const located: bigint[] = [];
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async () => undefined,
    playhead: playhead.source,
    locate: (frame) => void located.push(frame),
    markersEnabled: () => true,
  });
  flushFrames();
  assert.equal(canvas.goToMarker(3), true);
  assert.equal(canvas.goToMarker(4), false);
  playhead.emit('400000', false);
  flushFrames();
  assert.equal(canvas.nextMarker(), true);
  assert.equal(canvas.previousMarker(), true);
  assert.deepEqual(located, [960000n, 768000n, 384000n]);
  playhead.emit('960000', false);
  flushFrames();
  assert.equal(canvas.nextMarker(), false, 'nothing after the last marker');
  canvas.destroy();
});

test("a plan's marker steps: a ghost flag and a ghost range numbered by step, a moved or removed marker dimmed (parts marker-ghost-*)", () => {
  withNamedTokens(() => {
    const ghosts: Ghost[] = [
      { kind: 'marker-add', step: 2, markerId: 'mk_new', number: 3, name: 'Bridge', position: '1152000', length: null },
      { kind: 'marker-add', step: 3, markerId: 'mk_cy2', number: 2, name: 'Fill', position: '1344000', length: '96000' },
      { kind: 'marker-move', step: 4, markerId: 'mk_1', number: 1, name: 'Intro', before: { position: '0', length: null }, after: { position: '96000', length: null } },
      { kind: 'marker-remove', step: 5, markerId: 'mk_2', number: 2, name: 'Verse 1', position: '384000', length: null },
    ];
    const r = markerRig({ ghosts });
    const calls = r.surface.contentCalls.calls;
    const parts = r.hooks.parts().map((p) => p.id);
    for (const id of ['marker-ghost-add', 'marker-ghost-add-2', 'marker-ghost-move', 'marker-ghost-remove']) assert.ok(parts.includes(id), id);
    const byId = Object.fromEntries(r.hooks.parts().map((p) => [p.id, p]));
    // The ghost flag at bar 13 (480 px), the ghost range over bars 15 and 16 (560 to 600 px), in the marker row.
    assert.equal(byId['marker-ghost-add']!.x, 480);
    assert.deepEqual([byId['marker-ghost-add-2']!.x, byId['marker-ghost-add-2']!.w], [560, 40]);
    for (const id of ['marker-ghost-add', 'marker-ghost-add-2', 'marker-ghost-move']) assert.deepEqual([byId[id]!.y, byId[id]!.h], [42, 15], id);
    // In the agent violet: the bars in --ai, each with its step's number.
    assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === '--ai' && c.args[0] === 480 && c.args[2] === 2), 'the ghost flag\'s bar');
    // Each step's number on its disc, in the marker row (the ruler's bar numbers are above it).
    for (const step of ['2', '3', '4', '5']) {
      assert.ok(calls.some((c) => c.kind === 'fillText' && c.text === step && c.style === '--ai-ink' && c.args[1]! > RULER_HEIGHT && c.args[1]! < LANES_TOP), `step ${step}`);
    }
    // The moved and the removed marker are dimmed (draw()'s 38 %).
    const dimmed = (colour: string, x: number) => calls.some((c) => c.kind === 'fillRect' && c.style === colour && c.args[0] === x && c.args[2] === 2 && c.alpha === 0.38);
    assert.ok(dimmed(markerColourVar('mk_1'), 0), 'Intro dimmed where it is');
    assert.ok(dimmed(markerColourVar('mk_2'), 160), 'Verse 1 dimmed');
    // The cycle marker no step names stays at full strength.
    assert.ok(calls.some((c) => c.kind === 'fillRect' && c.style === markerColourVar('mk_c') && c.args[0] === 320 && c.args[2] === 2 && c.alpha === 1));
    // Without the marker track no marker ghost is drawn either.
    const off = markerRig({ ghosts, enabled: false });
    assert.ok(!off.hooks.parts().some((p) => p.id.startsWith('marker')));
    off.canvas.destroy();
    r.canvas.destroy();
  });
});

// ---- m6a-ui-automation (UI redesign 3.2, "Automation lanes"): the open
// rows on the canvas, and what a gesture on one sends and selects.

function laneRig(snapshot: Snapshot, allows: (op: string) => boolean = () => true, open: readonly string[] = ['trk_a']) {
  clearFrames();
  const surface = fakeSurface(800, 400);
  const m = modelOf(snapshot);
  const sent: unknown[][] = [];
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async (commands) => void sent.push(commands as unknown[]),
    framesPerPixel: 100,
    allows,
    automationLanes: { open: () => open, subscribe: () => () => undefined },
  });
  canvas.setSnap({ on: false, grid: 'bar' });
  flushFrames();
  const hooks = canvas.testHooks();
  const row = (param: string) => {
    const at = hooks.laneRows().find((r) => r.key === `track:trk_a/${param}`)!;
    return { ...at, mid: at.y + at.height / 2 };
  };
  const drag = (from: [number, number], to: [number, number], keys: Record<string, boolean> = {}) => {
    surface.fire('pointerdown', { clientX: from[0], clientY: from[1], ...keys });
    surface.fire('pointermove', { clientX: to[0], clientY: to[1], ...keys });
    surface.fire('pointerup', { clientX: to[0], clientY: to[1], ...keys });
    flushFrames();
  };
  return { surface, m, canvas, hooks, sent, row, drag };
}

const PAN_LANE = () => withLanes(sampleSnapshot(), [lane('lane_1', 'track:trk_a', 'pan', [['10000', 0], ['20000', 0], ['30000', 0]])]);

test('Draw on a row without a lane sends one automation.add_lane with the derived id; nothing is sent outside a row or while the guard holds', async () => {
  const r = laneRig(sampleSnapshot());
  r.canvas.setTool('draw');
  const { mid } = r.row('pan');
  r.drag([50, mid], [50, mid]);
  await until(() => r.sent.length === 1, 'the command');
  const [command] = r.sent[0] as Array<{ op: string; laneId: string; points: unknown; read: boolean }>;
  assert.equal(command!.op, 'automation.add_lane');
  assert.match(command!.laneId, /^lane_[0-9a-f]{16}$/);
  assert.deepEqual(command!.points, [{ position: '5000', value: 0 }]);
  const clip = r.hooks.clips()[0]!;
  r.drag([clip.x + 20, clip.y + 30], [clip.x + 120, clip.y + 30]);
  await settle();
  assert.equal(r.sent.length, 1, 'a clip is not the Draw tool\'s');
  assert.deepEqual(r.hooks.selectedClips(), []);
  r.canvas.destroy();
  const held = laneRig(PAN_LANE(), () => false);
  held.canvas.setTool('draw');
  held.drag([150, held.row('pan').mid], [150, held.row('pan').mid - 10]);
  await settle();
  assert.deepEqual(held.sent, []);
  held.canvas.destroy();
});

test('Object Selection on a row: click and Ctrl-click select points, a drag moves them, a segment moves its ends, Delete takes points before clips', async () => {
  const r = laneRig(PAN_LANE());
  const { mid, height } = r.row('pan');
  const quarter = (height - 8) / 4;
  r.canvas.selectAll();
  assert.ok(r.hooks.selectedClips().length > 0);
  r.drag([100, mid], [100, mid]);
  assert.deepEqual(r.hooks.selectedPoints(), ['10000']);
  assert.deepEqual(r.hooks.selectedClips(), [], 'points and clips are never selected together');
  r.drag([200, mid], [200, mid], { ctrlKey: true });
  assert.deepEqual(r.hooks.selectedPoints(), ['10000', '20000']);
  r.drag([100, mid], [105, mid - quarter]);
  await settle();
  const points = (list: ReadonlyArray<readonly [string, number]>) => [{ op: 'automation.set_points', laneId: 'lane_1', points: list.map(([position, value]) => ({ position, value })) }];
  assert.deepEqual(r.sent, [points([['10500', 5000], ['20500', 5000], ['30000', 0]])]);
  // The refused or pending edit leaves the document as it was here; a segment's drag keeps the frames.
  r.drag([250, mid], [290, mid + quarter]);
  await settle();
  assert.deepEqual(r.sent[1], points([['10000', 0], ['20000', -5000], ['30000', -5000]]));
  assert.deepEqual(r.hooks.selectedPoints(), []);
  r.drag([300, mid], [300, mid]);
  await r.canvas.deleteSelected();
  assert.deepEqual(r.sent[2], points([['10000', 0], ['20000', 0]]));
  // m5c-ui-clips-automation (UI redesign 11.1): a click on a row's empty space adds a point there, selected.
  r.drag([500, mid - quarter], [500, mid - quarter]);
  await settle();
  assert.deepEqual(r.hooks.selectedPoints(), ['50000']);
  assert.equal(r.sent.length, 4);
  const last = (r.sent[3] as Array<{ points: Array<{ position: string; value: number }> }>)[0]!.points;
  assert.deepEqual(last.at(-1), { position: '50000', value: 5000 });
  r.canvas.destroy();
});

// m5c-ui-clips-automation (UI redesign 11.1): an automation row and the add
// row open no menu; a segment released where it was pressed adds a point on
// the curve; each row is 72 px and its scale's marks are the row's values.
test('an automation row is a row for the context menu; a segment click adds a point on the curve; the scale has the row\'s marks', async () => {
  const r = laneRig(PAN_LANE());
  const { mid, y, height } = r.row('pan');
  assert.equal(height, 72);
  assert.deepEqual(r.canvas.contextAt(100, mid), { kind: 'row' });
  assert.deepEqual(r.canvas.contextAt(100, y + height + 4), { kind: 'row' }, 'the add row');
  assert.deepEqual(r.hooks.laneScale('track:trk_a/pan').map((m) => m.label), ['R', 'C', 'L']);
  // Between the points at 10000 and 20000 the pan lane is flat at 0: a click there adds 15000.
  r.drag([150, mid], [150, mid]);
  await settle();
  const sent = r.sent.at(-1) as Array<{ points: Array<{ position: string; value: number }> }>;
  assert.deepEqual(sent[0]!.points.map((p) => p.position), ['10000', '15000', '20000', '30000']);
  assert.deepEqual(r.hooks.selectedPoints(), ['15000']);
  r.canvas.destroy();
});

test('a lane that does not read is drawn at 45 %, and the selection follows the points the lane still has', () => {
  const r = laneRig(PAN_LANE());
  const { mid } = r.row('pan');
  r.drag([100, mid], [100, mid]);
  r.drag([300, mid], [300, mid], { ctrlKey: true });
  const curves = () => r.surface.contentCalls.calls.filter((c) => c.kind === 'stroke' && c.lineWidth === 1.5).map((c) => c.alpha);
  assert.deepEqual(curves().slice(-1), [1]);
  r.surface.contentCalls.clear();
  r.m.set(withLanes(sampleSnapshot(), [lane('lane_1', 'track:trk_a', 'pan', [['30000', 0]], false)]));
  flushFrames();
  assert.deepEqual(curves(), [0.45]);
  assert.deepEqual(r.hooks.selectedPoints(), ['30000']);
  assert.deepEqual(r.hooks.laneRows().map((row) => [row.key, row.lane, row.points.length]), [['track:trk_a/gain', null, 0], ['track:trk_a/pan', 'lane_1', 1]]);
  r.m.set(sampleSnapshot());
  assert.deepEqual(r.hooks.selectedPoints(), []);
  r.canvas.destroy();
});

// m6b-midi-model: the app holds MIDI clips and draws none (a later feature
// does): the instrument track's row is drawn as a track without clips is.
test('an instrument track has its row and its MIDI clips are not drawn', () => {
  withNamedTokens(() => {
    const base = sampleSnapshot();
    const tracks = [...base.tracks, instrument('trk_c')];
    const plain = snapshotOf(['trk_b', 'trk_a', 'trk_c'], tracks, base.media, base.clips);
    const bare = drawRig(plain);
    const bareCalls = [...bare.surface.contentCalls.calls];
    const bareParts = bare.hooks.parts();
    bare.canvas.destroy();
    const r = drawRig(withMidiClips(plain, [midiClip('mcl_1', 'trk_c', '0', '3840'), midiClip('mcl_2', 'trk_c', '960', '960')]));
    assert.deepEqual(r.surface.contentCalls.calls, bareCalls);
    assert.deepEqual(r.hooks.clips().map((c) => c.clipId).sort(), ['clp_1', 'clp_2', 'clp_3']);
    assert.deepEqual(r.hooks.parts(), bareParts);
    assert.ok(bareCalls.length > 0);
    r.canvas.destroy();
  });
});

// m5c-ui-feedback-window (UI redesign 11.1, "What is not asked"): every way a
// clip is removed reports its removal once, for the one done message with
// Undo: Delete, Ctrl+X and the Erase tool's click.
function removalRig(revisions: readonly (string | null)[] = ['r8', 'r9', 'r10']) {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(800, 300);
  const snapshot = snapshotOf(
    ['t0'],
    [track('t0')],
    [media('med_sq', '1536000')],
    [clip('clp_1', 't0', 'med_sq', '0', '0', '384000'), clip('clp_2', 't0', 'med_sq', '480000', '0', '384000')],
  );
  const m = modelOf(snapshot);
  const sent: unknown[] = [];
  const removed: Array<{ count: number; revision: string }> = [];
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model: m.model,
    peaks,
    execute: async (commands) => {
      const revision = revisions[sent.length] ?? null;
      sent.push(commands);
      if (revision === null) throw Object.assign(new Error('refused'), { code: 'revision_conflict' });
      return { revision: { id: revision } };
    },
    framesPerPixel: 2400,
    clipboard: { get: () => null, set: () => undefined } as never,
    onClipsRemoved: (removal) => void removed.push(removal),
  });
  flushFrames();
  return { surface, canvas, sent, removed };
}

test('the Erase tool reports the clip it removed, with the revision, once', async () => {
  const r = removalRig();
  r.canvas.setTool('erase');
  // clp_1 covers 0 to 160 px.
  r.surface.fire('pointerdown', { clientX: 80, clientY: LANES_TOP + 30 });
  r.surface.fire('pointerup', { clientX: 80, clientY: LANES_TOP + 30 });
  await settle();
  assert.deepEqual(r.sent, [[{ op: 'clip.remove', clipId: 'clp_1' }]]);
  assert.deepEqual(r.removed, [{ count: 1, revision: 'r8' }]);
  // A click on empty space removes nothing and reports nothing.
  r.surface.fire('pointerdown', { clientX: 180, clientY: LANES_TOP + 30 });
  r.surface.fire('pointerup', { clientX: 180, clientY: LANES_TOP + 30 });
  await settle();
  assert.equal(r.removed.length, 1);
  r.canvas.destroy();
});

test('Cut reports the clips it removed in its one revision, once; Delete too', async () => {
  const r = removalRig();
  r.canvas.selectAll();
  assert.equal(await r.canvas.cut(), true);
  assert.equal(r.sent.length, 1);
  assert.deepEqual(r.removed, [{ count: 2, revision: 'r8' }]);
  const deleted = await r.canvas.deleteSelected();
  assert.deepEqual(deleted, { count: 2, revision: 'r9' });
  assert.deepEqual(r.removed, [{ count: 2, revision: 'r8' }, { count: 2, revision: 'r9' }]);
  r.canvas.destroy();
});

test('a refused removal reports nothing', async () => {
  const r = removalRig([null, null]);
  r.canvas.selectAll();
  await r.canvas.cut();
  r.canvas.setTool('erase');
  r.surface.fire('pointerdown', { clientX: 80, clientY: LANES_TOP + 30 });
  r.surface.fire('pointerup', { clientX: 80, clientY: LANES_TOP + 30 });
  await settle();
  assert.equal(r.sent.length, 2);
  assert.deepEqual(r.removed, []);
  r.canvas.destroy();
});

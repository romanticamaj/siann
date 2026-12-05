// The Zoom tool (m6a-ui-tools; UI redesign 3.2, "The Zoom tool"): a click
// zooms in one step (ZOOM_STEP, as H) about the pointer, Alt-click zooms out
// one step about it, a drag zooms to the dragged frames, and a drag under
// DRAG_THRESHOLD_PX is a click. It changes the view only: the canvas sends no
// request. The expected views are zoom.ts's own zoomAbout and zoomToRange,
// whose arithmetic timeline-zoom.test.ts holds.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PeaksCache } from '../../src/renderer/model/peaks-cache';
import type { ReadModel } from '../../src/renderer/model/read-model';
import { DRAG_THRESHOLD_PX, LANES_TOP, xToFrame, type Viewport } from '../../src/renderer/timeline/geometry';
import { TimelineCanvas } from '../../src/renderer/timeline/TimelineCanvas';
import { ZOOM_STEP, zoomAbout, zoomToRange, zoomToolClick, zoomToolDrag } from '../../src/renderer/timeline/zoom';
import { clearFrames, fakeSurface, flushFrames, installSurfaceGlobals, setDevicePixelRatio } from './support/surface';
import { sampleSnapshot } from './support/timeline';

installSurfaceGlobals();

const VIEW: Viewport = { framesPerPixel: 100, scrollFrames: '10000', rulerHeight: 40, lanesTop: 60, laneHeight: 53, width: 800, height: 300 };

test('a click zooms in one step about the pointer; Alt-click zooms out one step', () => {
  assert.deepEqual(zoomToolClick(VIEW, 200, false), zoomAbout(VIEW, 200, 1 / ZOOM_STEP));
  assert.equal(zoomToolClick(VIEW, 200, false).framesPerPixel, 50);
  assert.deepEqual(zoomToolClick(VIEW, 200, true), zoomAbout(VIEW, 200, ZOOM_STEP));
  assert.equal(zoomToolClick(VIEW, 200, true).framesPerPixel, 200);
  // The frame under the pointer stays under it.
  assert.equal(xToFrame(200, zoomToolClick(VIEW, 200, false)), xToFrame(200, VIEW));
});

test('a drag zooms to the dragged frames, either direction; under the threshold it is a click', () => {
  const start = xToFrame(100, VIEW);
  const end = xToFrame(500, VIEW);
  assert.deepEqual(zoomToolDrag(VIEW, 100, 500, false), zoomToRange(VIEW, start, end, 0));
  assert.deepEqual(zoomToolDrag(VIEW, 500, 100, false), zoomToRange(VIEW, start, end, 0));
  const short = 100 + DRAG_THRESHOLD_PX - 1;
  assert.deepEqual(zoomToolDrag(VIEW, 100, short, false), zoomToolClick(VIEW, 100, false));
  assert.deepEqual(zoomToolDrag(VIEW, 100, short, true), zoomToolClick(VIEW, 100, true));
});

function canvas() {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(800, 300);
  const snapshot = sampleSnapshot();
  const model = { getSnapshot: () => snapshot, subscribe: () => () => undefined } as unknown as ReadModel;
  const requests: unknown[] = [];
  const timeline = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model,
    peaks: { get: () => undefined, subscribe: () => () => undefined } as unknown as PeakCacheLike,
    execute: async (commands) => void requests.push(commands),
    locate: (frame) => void requests.push(['locate', frame]),
    onLocate: (frames) => void requests.push(['onLocate', frames]),
  });
  flushFrames();
  return { surface, timeline, requests };
}
type PeakCacheLike = PeaksCache;

test('on the canvas: a click, an Alt-click and a drag with the Zoom tool change the view and send nothing', () => {
  const { surface, timeline, requests } = canvas();
  timeline.setTool('zoom');
  assert.equal(timeline.testHooks().tool(), 'zoom');
  const y = LANES_TOP + 20;
  const before = timeline.getView().framesPerPixel;
  surface.fire('pointerdown', { clientX: 300, clientY: y });
  surface.fire('pointerup', { clientX: 300, clientY: y });
  assert.equal(timeline.getView().framesPerPixel, before / ZOOM_STEP);
  surface.fire('pointerdown', { clientX: 300, clientY: y, altKey: true });
  surface.fire('pointerup', { clientX: 300, clientY: y, altKey: true });
  assert.equal(timeline.getView().framesPerPixel, before);
  // A drag over a clip (clp_2 of trk_a is under y = LANES_TOP + 53 + 20) zooms, it does not move the clip.
  const view = timeline.getView();
  surface.fire('pointerdown', { clientX: 10, clientY: LANES_TOP + 73 });
  surface.fire('pointermove', { clientX: 60, clientY: LANES_TOP + 73 });
  surface.fire('pointerup', { clientX: 60, clientY: LANES_TOP + 73 });
  assert.deepEqual(timeline.getView(), zoomToRange(view, xToFrame(10, view), xToFrame(60, view), 0));
  flushFrames();
  assert.deepEqual(requests, [], 'no request');
  assert.deepEqual(timeline.testHooks().selectedClips(), [], 'nothing selected');
  timeline.destroy();
});

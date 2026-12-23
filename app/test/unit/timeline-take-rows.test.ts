// The open take lane rows as the content layer draws them (m6b-ui-take-lanes;
// UI redesign 3.5; the arrange mockup's takes-a): each 40 px row is a lane of
// its own, so the locator range's tint (3.2) and the beat and bar lines run
// through it as through a track's lane (takes-a calls gridLines on every
// .tlane), and the 26 px foot row alone is plain. A clip in a take row is
// takes-a's piece(..., '', 'dim' | 'lit'): no title strip and no title, the
// waveform over its whole 36 px. Runs on fake canvases (support/surface.ts);
// each custom property reads as its own name, so a call names its token.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { LocatorsEntity } from '../../src/renderer/model/document';
import type { PeakPyramid } from '../../src/renderer/model/peaks';
import type { PeaksCache } from '../../src/renderer/model/peaks-cache';
import type { ReadModel, Snapshot } from '../../src/renderer/model/read-model';
import { CLIP_TITLE_HEIGHT, TAKE_FOOT_HEIGHT, TAKE_LANE_HEIGHT, clipBox, clipWaveArea, titleStrip } from '../../src/renderer/timeline/geometry';
import { TimelineCanvas } from '../../src/renderer/timeline/TimelineCanvas';
import { clearFrames, fakeSurface, flushFrames, installSurfaceGlobals, setDevicePixelRatio, type Call } from './support/surface';
import { clip, media, snapshotOf, track } from './support/timeline';

installSurfaceGlobals();

const WIDTH = 800;
const BAR = 96000;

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

// trk_a, then trk_b (the odd lane, so its own lane is --lane-odd and its take
// rows --lane-even) with three passes of 24000 frames at 4800 on lanes 0, 1
// and 2, the last one heard; trk_c under it.
function takesSnapshot(): Snapshot {
  const pass = (id: string, lane: number, muted: boolean) => ({ ...clip(id, 'trk_b', 'med_sq', '4800', '0', '24000'), ...(lane > 0 ? { lane } : {}), ...(muted ? { muted: true as const } : {}) });
  return snapshotOf(
    ['trk_a', 'trk_b', 'trk_c'],
    [track('trk_a'), track('trk_b'), track('trk_c')],
    [media('med_sq', '48000')],
    [pass('clp_t1', 0, true), pass('clp_t2', 1, true), pass('clp_t3', 2, false)],
  );
}

function withLocators(snapshot: Snapshot, left: string, right: string): Snapshot {
  const locators: LocatorsEntity = { schema: 'siann.entity.locators.v1', id: 'locators', left, right };
  return { ...snapshot, locators };
}

function loudPyramid(): PeakPyramid {
  const levelOf = (k: number) => {
    const binFrames = 256 * 4 ** k;
    const binCount = Math.ceil(48000 / binFrames);
    return { binFrames, binCount, values: Int16Array.from(Array.from({ length: binCount }, () => [-30000, 30000]).flat()) };
  };
  return { channels: 1, frames: 48000, sampleRate: 48000, levels: [0, 1, 2, 3, 4].map(levelOf) };
}

function rig(snapshot: Snapshot, options: { framesPerPixel: number; pyramid?: PeakPyramid }) {
  clearFrames();
  setDevicePixelRatio(1);
  const surface = fakeSurface(WIDTH, 420);
  const model = { getSnapshot: () => snapshot, subscribe: () => () => undefined } as unknown as ReadModel;
  const cache = { get: () => options.pyramid, subscribe: () => () => undefined } as unknown as PeaksCache;
  const canvas = new TimelineCanvas({
    content: surface.content,
    overlay: surface.overlay,
    container: surface.container,
    model,
    peaks: cache,
    execute: async () => ({}),
    framesPerPixel: options.framesPerPixel,
    locators: { enabled: () => true, cycle: () => true, subscribe: () => () => undefined, setLocators: () => undefined, toggleCycle: () => true },
    mutedUnder: () => true,
    takeLanes: { enabled: () => true, open: () => ['trk_b'], subscribe: () => () => undefined },
  });
  flushFrames();
  return { surface, canvas, hooks: canvas.testHooks(), calls: surface.contentCalls.calls };
}

const LANE_FILLS = new Set(['--lane-even', '--lane-odd']);
const GRID = new Set(['--white-a026', '--white-a060', '--white-a110']);

test('the take rows are filled before the locator tint and the grid, so both run through them; the foot row alone is plain', () => {
  withNamedTokens(() => {
    // 40 px per bar; the locators on bars 3 to 5 (80 to 160 px).
    const r = rig(withLocators(takesSnapshot(), String(2 * BAR), String(4 * BAR)), { framesPerPixel: 2400 });
    const rows = r.hooks.takeRows();
    assert.deepEqual(rows.map((row) => [row.trackId, row.index, row.height]), [['trk_b', 0, TAKE_LANE_HEIGHT], ['trk_b', 1, TAKE_LANE_HEIGHT], ['trk_b', 2, TAKE_LANE_HEIGHT]]);
    const first = rows[0]!.y;
    const foot = first + 3 * TAKE_LANE_HEIGHT;
    const fillRects = r.calls.map((call, index) => ({ call, index })).filter(({ call }) => call.kind === 'fillRect');
    const indexOf = (match: (call: Call) => boolean) => fillRects.find(({ call }) => match(call))?.index ?? -1;
    const same = (call: Call, rect: readonly number[]) => rect.every((v, i) => call.args[i] === v);

    // The block of take rows and the foot on --lane-even, under everything else.
    const block = indexOf((c) => c.style === '--lane-even' && same(c, [0, first, WIDTH, 3 * TAKE_LANE_HEIGHT + TAKE_FOOT_HEIGHT]));
    const tint = indexOf((c) => c.style === '--white-a028' && c.args[0] === 80 && c.args[2] === 80);
    const grid = fillRects.filter(({ call }) => GRID.has(call.style) && call.args[2] === 1 && call.args[1]! <= first && call.args[1]! + call.args[3]! >= foot);
    assert.ok(block >= 0, 'the take block is filled in --lane-even');
    assert.ok(tint >= 0, 'the locator range is tinted');
    assert.ok(grid.length >= 20, `beat and bar lines through the rows: ${grid.length}`);
    assert.ok(grid.some(({ call }) => call.style === '--white-a026') && grid.some(({ call }) => call.style === '--white-a060') && grid.some(({ call }) => call.style === '--white-a110'));
    const tintCall = r.calls[tint]!;
    assert.ok(tintCall.args[1]! <= first && tintCall.args[1]! + tintCall.args[3]! >= foot, 'the tint spans the take rows');
    assert.ok(block < tint, `the block (${block}) before the tint (${tint})`);
    const firstLine = Math.min(...grid.map((g) => g.index));
    const lastLine = Math.max(...grid.map((g) => g.index));
    assert.ok(tint < firstLine, 'the tint before the grid');

    // Nothing opaque is laid over the take rows after the tint: a lane fill
    // there would hide the tint and the grid lines.
    const over = fillRects.filter(({ call, index }) => index > tint && LANE_FILLS.has(call.style) && call.args[1]! < foot && call.args[1]! + call.args[3]! > first);
    assert.deepEqual(over.map(({ call }) => call.args), [], 'no lane fill over the take rows after the tint');

    // The foot row: plain --lane-even over the tint and the grid (takes-a's
    // foot has no gridLines), then its divider.
    const footFill = indexOf((c) => c.style === '--lane-even' && same(c, [0, foot, WIDTH, TAKE_FOOT_HEIGHT]));
    assert.ok(footFill > lastLine, `the foot (${footFill}) after the grid (${lastLine})`);
    for (let row = 1; row <= 3; row += 1) {
      const divider = indexOf((c) => c.style === '--divider' && same(c, [0, first + row * TAKE_LANE_HEIGHT - 1, WIDTH, 1]));
      assert.ok(divider > lastLine, `the divider under take row ${row}`);
    }
    const footDivider = indexOf((c) => c.style === '--divider' && same(c, [0, foot + TAKE_FOOT_HEIGHT - 1, WIDTH, 1]));
    assert.ok(footDivider > footFill, 'the divider under the foot row');
    r.canvas.destroy();
  });
});

test('the waveform of a clip without a title strip takes the whole box', () => {
  const box = { x: 10, y: 100, width: 200, height: 36 };
  assert.deepEqual(clipWaveArea(box), { y: 100 + CLIP_TITLE_HEIGHT, height: 36 - CLIP_TITLE_HEIGHT });
  assert.deepEqual(clipWaveArea(box, false), { y: 100, height: 36 });
});

test('a clip in a take row is drawn without a title strip or a title, its waveform over the whole 36 px; the clip in the track\'s own row keeps both', () => {
  withNamedTokens(() => {
    // 100 frames per px: each pass is 240 px wide from 48 px.
    const r = rig(takesSnapshot(), { framesPerPixel: 100, pyramid: loudPyramid() });
    const rects = r.hooks.clips() as Array<{ clipId: string; x: number; y: number; width: number; height: number; takeRow?: number }>;
    const inRows = rects.filter((rect) => rect.takeRow !== undefined);
    assert.deepEqual(inRows.map((rect) => [rect.clipId, rect.takeRow]), [['clp_t1', 0], ['clp_t2', 1], ['clp_t3', 2]]);
    const fillRects = r.calls.filter((call) => call.kind === 'fillRect');
    const texts = r.calls.filter((call) => call.kind === 'fillText');
    const stripOf = (box: ReturnType<typeof clipBox>) => {
      const strip = titleStrip(box);
      return fillRects.filter((c) => c.args[0] === strip.x && c.args[1] === strip.y && c.args[2] === strip.width && c.args[3] === strip.height);
    };
    const columnsIn = (box: ReturnType<typeof clipBox>) => fillRects.filter((c) => c.args[2] === 1 && c.args[0]! >= box.x && c.args[0]! < box.x + box.width && c.args[1]! >= box.y && c.args[1]! + c.args[3]! <= box.y + box.height);
    for (const rect of inRows) {
      const box = clipBox(rect);
      assert.equal(box.height, TAKE_LANE_HEIGHT - 4, 'takes-a: .tlane .clip{top:2px;bottom:2px}');
      assert.deepEqual(stripOf(box), [], `${rect.clipId}: no title strip`);
      assert.deepEqual(texts.filter((c) => c.args[1]! >= box.y && c.args[1]! < box.y + box.height).map((c) => c.text), [], `${rect.clipId}: no title`);
      // The loud waveform: centred on the box, 2 px from its top and bottom.
      const columns = columnsIn(box);
      assert.ok(columns.length >= 2 * 230, `${rect.clipId}: ${columns.length} waveform rects`);
      const half = box.height / 2 - 2;
      const tallest = Math.max(...columns.map((c) => c.args[3]!));
      assert.ok(Math.abs(tallest - 2 * (30000 / 32767) * half) < 1e-9, `${rect.clipId}: outer height ${tallest}`);
      for (const c of columns) assert.ok(Math.abs(c.args[1]! + c.args[3]! / 2 - (box.y + box.height / 2)) < 1e-9, `${rect.clipId}: centred`);
      assert.ok(columns.some((c) => c.args[1]! < box.y + CLIP_TITLE_HEIGHT), `${rect.clipId}: the waveform reaches where a strip would be`);
    }
    // The muted takes at 34 %, the heard one at 100 % with its --white-a550 line.
    const bodyAlpha = (rect: { x: number; y: number; width: number; height: number }) => {
      const box = clipBox(rect);
      return r.calls.find((c) => c.kind === 'fill' && c.path?.[0]?.op === 'roundRect' && c.path[0].args[0] === box.x && c.path[0].args[1] === box.y)?.alpha;
    };
    assert.deepEqual(inRows.map(bodyAlpha), [0.34, 0.34, 1]);
    assert.equal(r.calls.filter((c) => c.kind === 'stroke' && c.style === '--white-a550').length, 1);
    // The track's own row: the heard take on top, with its strip and its title.
    const own = rects.filter((rect) => rect.takeRow === undefined && rect.clipId === 'clp_t3');
    assert.equal(own.length, 1);
    const ownBox = clipBox(own[0]!);
    assert.ok(stripOf(ownBox).length >= 1, 'the own row keeps the title strip');
    assert.ok(texts.some((c) => c.args[1]! >= ownBox.y && c.args[1]! < ownBox.y + CLIP_TITLE_HEIGHT), 'the own row keeps the title');
    r.canvas.destroy();
  });
});

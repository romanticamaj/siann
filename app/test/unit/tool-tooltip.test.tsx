// The tools' tooltip (m5c-ui-toolbar-ruler; UI redesign 11.1, "Tools and
// their tooltip"; toolbar-a's .tooltip): the shared two-line .tooltip, the
// name and the key from the preset, then one sentence of how to use it in
// <small>; opened on hover and on keyboard focus (the Toolbar's openTip is
// that state), role=tooltip and named by aria-describedby, the button has no
// title. A disabled tool's second line is its reason (the guard's, or no
// device for Play). The mockup's own template (support/arrange-mockup.ts)
// gives the structure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { HeardContext } from '../../src/renderer/plans/heard-context';
import { Toolbar, type ToolbarProps } from '../../src/renderer/timeline/Toolbar';
import { toolTip } from '../../src/renderer/timeline/tool-hints';
import type { Tool } from '../../src/renderer/timeline/TimelineCanvas';
import { TOOLS, tooltipMarkup } from './support/arrange-mockup';
import { byAttr, byClass, elements, find, findAll, parse, text, type Element } from './support/mockup';

const noop = () => undefined;
const en = translator('en');
const ALL = { select: true, range: true, split: true, glue: true, erase: true, zoom: true, mute: true, draw: true, play: true, snap: true, autoScroll: true };
const ORDER: readonly Tool[] = ['select', 'range', 'split', 'glue', 'erase', 'zoom', 'mute', 'draw', 'play'];
const NAMES = {
  select: 'command.tool.select',
  range: 'command.tool.range',
  split: 'command.tool.split',
  glue: 'command.tool.glue',
  erase: 'command.tool.erase',
  zoom: 'command.tool.zoom',
  mute: 'command.tool.mute',
  draw: 'command.tool.draw',
  play: 'command.tool.play',
} as const;

function render(over: Partial<ToolbarProps>, heard: string | null = null): Element {
  const props: ToolbarProps = {
    tool: 'select',
    snap: { on: true, grid: 'adapt', type: 'grid', triplet: false },
    autoScroll: false,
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
  return parse(renderToStaticMarkup(<HeardContext.Provider value={heard}><Toolbar {...props} /></HeardContext.Provider>));
}

const small = (tip: Element) => text(find(tip, (el) => el.tag === 'small'));

test('the tooltip of an open tool: .tooltip with the name, the preset\'s key in kbd, the sentence in small', () => {
  for (const [i, tool] of ORDER.entries()) {
    const root = render({ openTip: tool });
    const tip = find(root, byClass('tooltip'));
    const mockup = tooltipMarkup(i);
    assert.equal(tip.attrs.role, 'tooltip');
    assert.deepEqual(elements(tip).map((el) => el.tag), elements(mockup).map((el) => el.tag), tool);
    const hint = toolTip(tool, en, 'other', null);
    assert.equal(text(find(tip, (el) => el.tag === 'kbd')), String(i + 1), `${tool}: the key from the preset`);
    assert.equal(small(tip), hint.sentence);
    assert.ok(text(tip).startsWith(en(NAMES[tool])), tool);
    // The button points at it; no title anywhere on the tools.
    const button = find(root, byAttr('data-part', `tool-${i + 1}`));
    assert.ok(tip.attrs.id);
    assert.equal(button.attrs['aria-describedby'], tip.attrs.id);
    for (const b of findAll(root, byClass('b'))) assert.ok(!('title' in b.attrs));
  }
  assert.equal(TOOLS.length, 9, 'the mockup has nine tools');
  // Closed: no tooltip, nothing described.
  const closed = render({});
  assert.equal(findAll(closed, byClass('tooltip')).length, 0);
  assert.equal(findAll(closed, byAttr('aria-describedby')).length, 0);
});

test('every sentence takes its keys from the preset and the tool modifiers table', () => {
  assert.equal(toolTip('split', en, 'other', null).sentence, en('tool.splitHint', { key: 'Ctrl' }));
  assert.equal(toolTip('split', en, 'mac', null).sentence, en('tool.splitHint', { key: '\u2318' }));
  assert.equal(toolTip('range', en, 'other', null).sentence, en('tool.rangeHint', { split: 'Shift+X', remove: 'Delete' }));
  assert.equal(toolTip('select', en, 'other', null).sentence, en('tool.selectHint', { copy: 'Alt', split: 'Alt' }));
  assert.equal(toolTip('zoom', en, 'mac', null).sentence, en('tool.zoomHint', { key: '\u2325' }));
  for (const tool of ORDER) {
    const tip = toolTip(tool, en, 'other', null);
    assert.equal(tip.key, String(ORDER.indexOf(tool) + 1));
    assert.equal(tip.name, en(NAMES[tool]));
    assert.doesNotMatch(tip.sentence, /\{/, `${tool}: every placeholder filled`);
  }
});

test('a disabled tool\'s second line is its reason: the guard\'s, or no device for Play', () => {
  const guarded = render({ openTip: 'erase' }, 'p1');
  assert.equal(small(find(guarded, byClass('tooltip'))), en(GUARD_REASON));
  const reason = 'No audio device is running, so the transport is unavailable';
  const play = render({ openTip: 'play', playUnavailable: reason });
  assert.equal(small(find(play, byClass('tooltip'))), reason);
  assert.equal(toolTip('play', en, 'other', reason).sentence, reason);
});

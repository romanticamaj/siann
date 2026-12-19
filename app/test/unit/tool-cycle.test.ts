// F9 and F10 (m6a-ui-tools; UI redesign 3.2, "Previous and next tool"): the
// previous and the next tool in the toolbar's order (the mockup's tool()
// numbers 1 to 9: Object Selection, Range Selection, Split, Glue, Erase,
// Zoom, Mute, Draw, Play) among those this engine renders and that are
// enabled now, wrapping at both ends. Draw (8) landed with
// m6a-ui-automation.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TOOL_ORDER, nextTool, previousTool, type Tool } from '../../src/renderer/timeline/tools';

const all = () => true;

test('the toolbar\'s order, by tool() number', () => {
  assert.deepEqual(TOOL_ORDER, ['select', 'range', 'split', 'glue', 'erase', 'zoom', 'mute', 'draw', 'play']);
});

test('F10 walks forward and wraps; F9 walks back and wraps', () => {
  const forward: Tool[] = [];
  let tool: Tool = 'select';
  for (let i = 0; i < 9; i += 1) forward.push((tool = nextTool(tool, all)));
  assert.deepEqual(forward, ['range', 'split', 'glue', 'erase', 'zoom', 'mute', 'draw', 'play', 'select']);
  const back: Tool[] = [];
  tool = 'select';
  for (let i = 0; i < 9; i += 1) back.push((tool = previousTool(tool, all)));
  assert.deepEqual(back, ['play', 'draw', 'mute', 'zoom', 'erase', 'glue', 'split', 'range', 'select']);
});

test('tools this engine does not render, or that are disabled now, are skipped', () => {
  // No clip mute (absent), no device (Play disabled), a proposal heard (Split, Glue, Erase, Mute disabled).
  const usable = (tool: Tool) => !['mute', 'draw', 'play', 'split', 'glue', 'erase'].includes(tool);
  assert.equal(nextTool('zoom', usable), 'select');
  assert.equal(nextTool('select', usable), 'range');
  assert.equal(nextTool('range', usable), 'zoom');
  assert.equal(previousTool('select', usable), 'zoom');
  assert.equal(previousTool('zoom', usable), 'range');
});

test('the current tool is kept when it is the only usable one, and left when it is no longer usable', () => {
  assert.equal(nextTool('select', (t) => t === 'select'), 'select');
  assert.equal(previousTool('select', (t) => t === 'select'), 'select');
  // The current tool became unusable (the device went): the walk still moves from where it is.
  assert.equal(nextTool('play', (t) => t !== 'play'), 'select');
  assert.equal(previousTool('play', (t) => t !== 'play'), 'draw');
  // An engine without the automation lanes renders no Draw: the walk steps over it.
  assert.equal(nextTool('mute', (t) => t !== 'draw'), 'play');
  assert.equal(previousTool('play', (t) => t !== 'draw'), 'mute');
});

// The event display's two menus (m5c-ui-clips-automation; UI redesign 11.1,
// "The clip's menu", "The menu of empty space"; the arrange review's
// event-display-a, its contextmenu handler): the items and their groups in the
// mockup's order, each item's key from the preset (Glue has none), an item
// whose gate is false absent, one that can do nothing now aria-disabled with
// its reason, the head, Mute or Unmute by the clicked clip; the empty space's
// Paste, cursor, marker, import, Select All, Zoom Full, Media and the tools as
// radios. Rename clip is absent (E-4): the mockup's "需要引擎" item is not design
// (11.2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { translator } from '../../src/renderer/i18n/t';
import { formatChord } from '../../src/renderer/keys/chord-label';
import { CUBASE_PRESET } from '../../src/renderer/keys/preset-cubase';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { CLIP_MENU_COMMANDS, clipMenuHead, clipMenuItems, menuClip, menuOf, SPACE_MENU_COMMANDS, spaceMenuItems, type ClipMenuInput, type SpaceMenuInput } from '../../src/renderer/timeline/clip-menu';
import { editGates } from '../../src/renderer/timeline/Timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const t = translator('en');
const GATES = editGates(capabilitySelector(FULL));

const clipInput = (over: Partial<ClipMenuInput> = {}): ClipMenuInput => ({
  count: 1,
  title: 'Chorus A · take 3',
  muted: false,
  gates: GATES,
  locators: true,
  loop: true,
  editor: true,
  media: true,
  cursorInside: true,
  glue: true,
  device: true,
  guard: null,
  ...over,
});

const spaceInput = (over: Partial<SpaceMenuInput> = {}): SpaceMenuInput => ({
  clipboard: true,
  gates: GATES,
  locate: true,
  markers: true,
  importable: true,
  media: true,
  tool: 'select',
  tools: ['select', 'range', 'split', 'glue', 'erase', 'zoom', 'mute', 'draw', 'play'],
  disabledTools: {},
  guard: null,
  ...over,
});

test('the clip menu: event-display-a\'s items in its four groups, each with the preset\'s key; Glue has none', () => {
  const items = clipMenuItems(clipInput(), t, 'other');
  assert.deepEqual(
    items.map((i) => [i.id, t(i.label), i.key, i.group]),
    [
      ['cut', 'Cut', 'Ctrl+X', 0],
      ['copy', 'Copy', 'Ctrl+C', 0],
      ['duplicate', 'Duplicate', 'Ctrl+D', 0],
      ['repeat', 'Repeat…', 'Ctrl+K', 0],
      ['delete', 'Delete', 'Delete', 0],
      ['split', 'Split at Cursor', 'Alt+X', 1],
      ['glue', 'Glue', '', 1],
      ['mute', 'Mute', 'Alt+M', 1],
      ['locators', 'Locators to Selection', 'P', 2],
      ['loop', 'Loop Selection', 'Alt+P', 2],
      ['zoomEvent', 'Zoom to Clip', 'Shift+E', 2],
      ['editor', 'Open in Editor', formatChord('Enter', 'other'), 3],
      // Show in Media does more than Ctrl+P (it selects the clip's file), so it shows no key, as the mockup.
      ['showMedia', 'Show in Media', '', 3],
    ],
  );
  assert.ok(items.every((i) => !i.disabled && i.reason === null));
  // No rename item (E-4), no command id beyond the key layer's.
  assert.deepEqual(Object.values(CLIP_MENU_COMMANDS), [
    'edit.cut',
    'edit.copy',
    'edit.duplicate',
    'edit.repeat',
    'edit.delete',
    'edit.splitAtCursor',
    'edit.glue',
    'edit.toggleMuteClips',
    'transport.locatorsToSelection',
    'transport.loopSelection',
    'view.zoomEvent',
    'editor.open',
    'media.open',
  ]);
  // macOS writes the keys its way.
  assert.equal(clipMenuItems(clipInput(), t, 'mac').find((i) => i.id === 'cut')!.key, '⌘X');
});

test('Mute or Unmute by the clicked clip\'s state', () => {
  assert.equal(t(clipMenuItems(clipInput({ muted: true }), t, 'other').find((i) => i.id === 'mute')!.label), 'Unmute');
  assert.equal(t(clipMenuItems(clipInput({ muted: false }), t, 'other').find((i) => i.id === 'mute')!.label), 'Mute');
});

test('the head: the clip\'s title for one clip, the count for several', () => {
  assert.equal(clipMenuHead(clipInput(), t), 'Chorus A · take 3');
  assert.equal(clipMenuHead(clipInput({ count: 3 }), t), '3 clips');
  assert.equal(clipMenuHead(clipInput({ count: 3 }), translator('zh-Hant')), '3 個片段');
});

test('each gate false makes its item absent', () => {
  const without = (over: Partial<ClipMenuInput>, id: string) => assert.ok(!clipMenuItems(clipInput(over), t, 'other').some((i) => i.id === id), id);
  const gated = (command: keyof typeof GATES, id: string) => without({ gates: { ...GATES, [command]: false } }, id);
  gated('edit.cut', 'cut');
  gated('edit.copy', 'copy');
  gated('edit.duplicate', 'duplicate');
  gated('edit.repeat', 'repeat');
  gated('edit.delete', 'delete');
  gated('edit.splitAtCursor', 'split');
  gated('edit.glue', 'glue');
  gated('edit.toggleMuteClips', 'mute');
  gated('view.zoomEvent', 'zoomEvent');
  without({ locators: false }, 'locators');
  without({ loop: false }, 'loop');
  without({ editor: false }, 'editor');
  without({ media: false }, 'showMedia');
  // A group emptied leaves no stray separator: the groups that remain keep their order.
  const bare = clipMenuItems(clipInput({ locators: false, loop: false, gates: { ...GATES, 'view.zoomEvent': false } }), t, 'other');
  assert.deepEqual([...new Set(bare.map((i) => i.group))], [0, 1, 3]);
});

test('an item that can do nothing now is disabled with its reason', () => {
  const reason = (over: Partial<ClipMenuInput>, id: string) => clipMenuItems(clipInput(over), t, 'other').find((i) => i.id === id)!;
  const split = reason({ cursorInside: false }, 'split');
  assert.equal(split.disabled, true);
  assert.equal(split.reason, 'The cursor is not over a selected clip');
  assert.equal(reason({ glue: false }, 'glue').reason, 'Nothing to glue: select pieces of one file that touch');
  assert.equal(reason({ device: false }, 'loop').reason, 'No audio device is running');
  // The edit guard holds every structural item with its reason; copy, the locators, zoom and the tabs stay.
  const guarded = clipMenuItems(clipInput({ guard: 'A proposal is heard' }), t, 'other');
  const held = guarded.filter((i) => i.disabled).map((i) => i.id);
  assert.deepEqual(held, ['cut', 'duplicate', 'repeat', 'delete', 'split', 'glue', 'mute']);
  assert.ok(guarded.filter((i) => i.disabled).every((i) => i.reason === 'A proposal is heard'));
});

test('the empty-space menu: Paste, Paste at Origin | cursor, marker, import | Select All, Zoom Full, Media | Tools', () => {
  const items = spaceMenuItems(spaceInput(), t, 'other');
  assert.deepEqual(
    items.slice(0, 8).map((i) => [i.id, t(i.label), i.key, i.group]),
    [
      ['paste', 'Paste', 'Ctrl+V', 0],
      ['pasteAtOrigin', 'Paste at Origin', 'Alt+V', 0],
      ['locate', 'Move cursor here', '', 1],
      ['marker', 'Add marker here', '', 1],
      ['import', 'Import audio here…', '', 1],
      ['selectAll', 'Select All', 'Ctrl+A', 2],
      ['zoomFull', 'Zoom Full', 'Shift+F', 2],
      ['media', 'Media', 'Ctrl+P', 2],
    ],
  );
  const tools = items.slice(8);
  assert.deepEqual(
    tools.map((i) => [i.id, i.key, i.role, i.checked === true, i.group]),
    [
      ['tool:select', '1', 'menuitemradio', true, 3],
      ['tool:range', '2', 'menuitemradio', false, 3],
      ['tool:split', '3', 'menuitemradio', false, 3],
      ['tool:glue', '4', 'menuitemradio', false, 3],
      ['tool:erase', '5', 'menuitemradio', false, 3],
      ['tool:zoom', '6', 'menuitemradio', false, 3],
      ['tool:mute', '7', 'menuitemradio', false, 3],
      ['tool:draw', '8', 'menuitemradio', false, 3],
      ['tool:play', '9', 'menuitemradio', false, 3],
    ],
  );
  assert.equal(tools[0]!.head, 'Tools');
  assert.ok(tools.slice(1).every((i) => i.head === undefined));
  assert.equal(t(tools[0]!.label), 'Object Selection Tool');
  // The active tool is the checked one.
  const split = spaceMenuItems(spaceInput({ tool: 'split' }), t, 'other');
  assert.deepEqual(split.filter((i) => i.checked).map((i) => i.id), ['tool:split']);
});

test('the empty-space menu: Paste disabled with nothing copied, import absent without the bridge, tools only those rendered', () => {
  const empty = spaceMenuItems(spaceInput({ clipboard: false }), t, 'other');
  for (const id of ['paste', 'pasteAtOrigin']) {
    const item = empty.find((i) => i.id === id)!;
    assert.equal(item.disabled, true, id);
    assert.equal(item.reason, 'Nothing copied');
  }
  assert.ok(!spaceMenuItems(spaceInput({ importable: false }), t, 'other').some((i) => i.id === 'import'));
  assert.ok(!spaceMenuItems(spaceInput({ media: false }), t, 'other').some((i) => i.id === 'media'));
  assert.ok(!spaceMenuItems(spaceInput({ markers: false }), t, 'other').some((i) => i.id === 'marker'));
  assert.ok(!spaceMenuItems(spaceInput({ locate: false }), t, 'other').some((i) => i.id === 'locate'));
  assert.ok(!spaceMenuItems(spaceInput({ gates: { ...GATES, 'edit.paste': false, 'edit.pasteAtOrigin': false } }), t, 'other').some((i) => i.id.startsWith('paste')));
  const fewer = spaceMenuItems(spaceInput({ tools: ['select', 'split'], disabledTools: { split: 'A proposal is heard' } }), t, 'other');
  assert.deepEqual(fewer.filter((i) => i.id.startsWith('tool:')).map((i) => [i.id, i.disabled, i.reason]), [
    ['tool:select', false, null],
    ['tool:split', true, 'A proposal is heard'],
  ]);
  // The guard holds the marker and the import; the cursor is not held (the ruler item's rule).
  const guarded = spaceMenuItems(spaceInput({ guard: 'A proposal is heard' }), t, 'other');
  assert.deepEqual(guarded.filter((i) => i.disabled && !i.id.startsWith('tool:')).map((i) => i.id), ['paste', 'pasteAtOrigin', 'marker', 'import']);
});

test('which menu a right-click opens: a clip\'s, the empty space\'s, the ruler\'s or a marker\'s; none on an automation or take row', () => {
  assert.equal(menuOf({ kind: 'clip', clipId: 'clp_1', frame: 0n }), 'clip');
  assert.equal(menuOf({ kind: 'lane', trackId: 'trk_a', frame: 0n }), 'space');
  assert.equal(menuOf({ kind: 'lane', trackId: null, frame: 0n }), 'space');
  assert.equal(menuOf({ kind: 'ruler', frame: 0n }), 'ruler');
  assert.equal(menuOf({ kind: 'marker', markerId: 'mrk_1' }), 'marker');
  assert.equal(menuOf({ kind: 'row' }), null);
  assert.equal(menuOf({ kind: 'none' }), null);
  assert.equal(menuOf(null), null);
});

// The clip the menu is about (11.1, "The clip's menu": Mute or Unmute "worded
// by the clicked clip's state", Show in Media "with the clip's media row"):
// the clicked clip while it is in the selection, also when it is not the
// primary one; the primary one for the menu key, or once the clicked clip
// left the selection.
test('menuClip: the clicked clip of a selection, not its primary clip', () => {
  assert.equal(menuClip('clp_b', ['clp_a', 'clp_b'], 'clp_a'), 'clp_b', 'a clip inside the selection that is not the primary one');
  assert.equal(menuClip('clp_a', ['clp_a', 'clp_b'], 'clp_a'), 'clp_a');
  assert.equal(menuClip(null, ['clp_a', 'clp_b'], 'clp_a'), 'clp_a', 'the menu key: the primary clip');
  assert.equal(menuClip('clp_gone', ['clp_a'], 'clp_a'), 'clp_a', 'the clicked clip left the selection');
  assert.equal(menuClip(null, [], null), null);
});

// The menu of empty space: Paste and Paste at Origin run the command whose
// key they show (11.1: Paste goes to the project cursor as Ctrl+V does, not
// to the pointer; only the items named "here" use the pointer's frame).
test('the empty-space menu\'s Paste and Paste at Origin run the commands whose keys they show', () => {
  assert.deepEqual(SPACE_MENU_COMMANDS, { paste: 'edit.paste', pasteAtOrigin: 'edit.pasteAtOrigin' });
  const items = spaceMenuItems(spaceInput(), t, 'other');
  for (const [id, command] of Object.entries(SPACE_MENU_COMMANDS)) {
    const item = items.find((i) => i.id === id)!;
    assert.equal(item.key, formatChord(CUBASE_PRESET.find((b) => b.commandId === command)!.chord, 'other'), id);
    assert.equal(item.label, `command.${command}`, id);
    assert.doesNotMatch(t(item.label), /here/i, `${id} is not a "here" item`);
  }
});

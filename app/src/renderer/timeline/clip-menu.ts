// The event display's two menus (m5c-ui-clips-automation; UI redesign 11.1,
// "The clip's menu", "The menu of empty space"; the arrange review's
// event-display-a, its contextmenu handler).
//
// The clip's menu: a head (the clicked clip's title, or "N clips"), then Cut,
// Copy, Duplicate, Repeat…, Delete | Split at Cursor, Glue, Mute or Unmute
// (worded by the clicked clip) | Locators to Selection, Loop Selection, Zoom
// to Clip | Open in Editor, Show in Media. Each item is the key layer's
// command with the preset's key (Glue has none; Show in Media does more than
// Ctrl+P, so it shows none). An item whose engine gate is false is absent; one
// that can do nothing now is aria-disabled with its reason: the cursor
// outside the selected clips, nothing to glue, no audio device for Loop
// Selection, the edit guard for every structural edit. Rename is absent
// (E-4): the mockup's engine-wanting item is not design (11.2).
//
// The menu of empty space: Paste, Paste at Origin (disabled "Nothing copied")
// | Move cursor here, Add marker here, Import audio here… (absent without the
// bridge or media.import) | Select All, Zoom Full, Media | "Tools" and the
// tools as radios, the active one checked, each with its key. "Here" is the
// snapped edit frame under the pointer, for the three items that say "here";
// Paste is edit.paste, at the project cursor as its key. Pure.

import type { T } from '../i18n/t';
import { keyOf, type Platform } from '../keys/chord-label';
import type { CommandId } from '../keys/commands';
import type { MenuItem } from './ruler-menu';
import type { CanvasContext } from './TimelineCanvas';
import { TOOL_COMMANDS } from './tool-hints';
import type { Tool } from './tools';

export type ClipMenuId =
  | 'cut'
  | 'copy'
  | 'duplicate'
  | 'repeat'
  | 'delete'
  | 'split'
  | 'glue'
  | 'mute'
  | 'locators'
  | 'loop'
  | 'zoomEvent'
  | 'editor'
  | 'showMedia';

export const CLIP_MENU_COMMANDS: Readonly<Record<ClipMenuId, CommandId>> = {
  cut: 'edit.cut',
  copy: 'edit.copy',
  duplicate: 'edit.duplicate',
  repeat: 'edit.repeat',
  delete: 'edit.delete',
  split: 'edit.splitAtCursor',
  glue: 'edit.glue',
  mute: 'edit.toggleMuteClips',
  locators: 'transport.locatorsToSelection',
  loop: 'transport.loopSelection',
  zoomEvent: 'view.zoomEvent',
  editor: 'editor.open',
  showMedia: 'media.open',
};

type EditGate =
  | 'edit.cut'
  | 'edit.copy'
  | 'edit.duplicate'
  | 'edit.repeat'
  | 'edit.delete'
  | 'edit.splitAtCursor'
  | 'edit.glue'
  | 'edit.toggleMuteClips'
  | 'view.zoomEvent'
  | 'edit.paste'
  | 'edit.pasteAtOrigin'
  | 'edit.selectAll'
  | 'view.zoomFull';

export interface ClipMenuInput {
  // How many clips the menu acts on (the selection, the clicked clip in it).
  readonly count: number;
  // The clicked clip's title, and whether it is muted.
  readonly title: string;
  readonly muted: boolean;
  // Timeline.tsx's editGates.
  readonly gates: Readonly<Partial<Record<EditGate | string, boolean>>>;
  // The window commands the engine lists: the locators, the loop, the Editor tab, the Media tab.
  readonly locators: boolean;
  readonly loop: boolean;
  readonly editor: boolean;
  readonly media: boolean;
  // What can be done now.
  readonly cursorInside: boolean;
  readonly glue: boolean;
  readonly device: boolean;
  // The edit guard's reason, or null.
  readonly guard: string | null;
}

export interface SpaceMenuInput {
  readonly clipboard: boolean;
  readonly gates: Readonly<Partial<Record<EditGate | string, boolean>>>;
  readonly locate: boolean;
  readonly markers: boolean;
  // The media bridge and media.import.
  readonly importable: boolean;
  readonly media: boolean;
  readonly tool: Tool;
  // The tools the toolbar renders, and the reasons of the disabled ones.
  readonly tools: readonly Tool[];
  readonly disabledTools: Readonly<Partial<Record<Tool, string>>>;
  readonly guard: string | null;
}

// The clip a clip menu is about (11.1, "The clip's menu"): the clicked clip
// while it is in the selection, whether or not it is the primary one, so Mute
// or Unmute is worded by it and Show in Media reveals its file; the primary
// clip for the menu key (nothing clicked), or once the clicked clip left the
// selection. The other items act on the selection, as their keys do.
export function menuClip(clicked: string | null, selected: readonly string[], primary: string | null): string | null {
  return clicked !== null && selected.includes(clicked) ? clicked : primary;
}

// The items the edit guard holds (they send structural commands).
const GUARDED: ReadonlySet<ClipMenuId> = new Set<ClipMenuId>(['cut', 'duplicate', 'repeat', 'delete', 'split', 'glue', 'mute']);

export function clipMenuHead(input: Pick<ClipMenuInput, 'count' | 'title'>, t: T): string {
  return input.count > 1 ? t('clipMenu.count', { count: input.count }) : input.title;
}

export function clipMenuItems(input: ClipMenuInput, t: T, platform: Platform): MenuItem<ClipMenuId>[] {
  const gate = (id: EditGate) => input.gates[id] === true;
  const items: MenuItem<ClipMenuId>[] = [];
  const add = (id: ClipMenuId, shown: boolean, group: number, label: MenuItem<ClipMenuId>['label'], reason: string | null = null, key = keyOf(CLIP_MENU_COMMANDS[id], platform)) => {
    if (!shown) return;
    const held = GUARDED.has(id) ? input.guard : null;
    const why = held ?? reason;
    items.push({ id, label, key, disabled: why !== null, reason: why, group });
  };
  add('cut', gate('edit.cut'), 0, 'command.edit.cut');
  add('copy', gate('edit.copy'), 0, 'command.edit.copy');
  add('duplicate', gate('edit.duplicate'), 0, 'command.edit.duplicate');
  add('repeat', gate('edit.repeat'), 0, 'clipMenu.repeat');
  add('delete', gate('edit.delete'), 0, 'command.edit.delete');
  add('split', gate('edit.splitAtCursor'), 1, 'command.edit.splitAtCursor', input.cursorInside ? null : t('clipMenu.reason.cursor'));
  add('glue', gate('edit.glue'), 1, 'command.edit.glue', input.glue ? null : t('clipMenu.reason.glue'));
  add('mute', gate('edit.toggleMuteClips'), 1, input.muted ? 'command.edit.unmuteClips' : 'command.edit.muteClips');
  add('locators', input.locators, 2, 'command.transport.locatorsToSelection');
  add('loop', input.loop, 2, 'command.transport.loopSelection', input.device ? null : t('clipMenu.reason.device'));
  add('zoomEvent', gate('view.zoomEvent'), 2, 'command.view.zoomEvent');
  add('editor', input.editor, 3, 'clipMenu.editor', null, keyOf('focus.enterZone', platform));
  add('showMedia', input.media, 3, 'clipMenu.showMedia', null, '');
  return items;
}

export type SpaceMenuId = 'paste' | 'pasteAtOrigin' | 'locate' | 'marker' | 'import' | 'selectAll' | 'zoomFull' | 'media' | `tool:${Tool}`;

// The empty-space items that are a key command run it through the key
// layer's registry, as the clip menu's do: Paste pastes at the project cursor
// as Ctrl+V does, not at the pointer (only the items named "here" use the
// pointer's frame).
export const SPACE_MENU_COMMANDS = { paste: 'edit.paste', pasteAtOrigin: 'edit.pasteAtOrigin' } as const satisfies Partial<Record<SpaceMenuId, CommandId>>;

const TOOL_LABELS: Readonly<Record<Tool, MenuItem<SpaceMenuId>['label']>> = {
  select: 'command.tool.select',
  range: 'command.tool.range',
  split: 'command.tool.split',
  glue: 'command.tool.glue',
  erase: 'command.tool.erase',
  zoom: 'command.tool.zoom',
  mute: 'command.tool.mute',
  draw: 'command.tool.draw',
  play: 'command.tool.play',
};

export function spaceMenuItems(input: SpaceMenuInput, t: T, platform: Platform): MenuItem<SpaceMenuId>[] {
  const items: MenuItem<SpaceMenuId>[] = [];
  const nothing = input.clipboard ? null : t('clipMenu.reason.clipboard');
  const paste = (id: 'paste' | 'pasteAtOrigin', command: 'edit.paste' | 'edit.pasteAtOrigin') => {
    if (input.gates[command] !== true) return;
    const why = input.guard ?? nothing;
    items.push({ id, label: `command.${command}`, key: keyOf(command, platform), disabled: why !== null, reason: why, group: 0 });
  };
  paste('paste', 'edit.paste');
  paste('pasteAtOrigin', 'edit.pasteAtOrigin');
  if (input.locate) items.push({ id: 'locate', label: 'rulerMenu.locate', key: '', disabled: false, reason: null, group: 1 });
  if (input.markers) items.push({ id: 'marker', label: 'rulerMenu.marker', key: '', disabled: input.guard !== null, reason: input.guard, group: 1 });
  if (input.importable) items.push({ id: 'import', label: 'clipMenu.import', key: '', disabled: input.guard !== null, reason: input.guard, group: 1 });
  if (input.gates['edit.selectAll'] !== false) items.push({ id: 'selectAll', label: 'command.edit.selectAll', key: keyOf('edit.selectAll', platform), disabled: false, reason: null, group: 2 });
  items.push({ id: 'zoomFull', label: 'command.view.zoomFull', key: keyOf('view.zoomFull', platform), disabled: false, reason: null, group: 2 });
  if (input.media) items.push({ id: 'media', label: 'command.media.open', key: keyOf('media.open', platform), disabled: false, reason: null, group: 2, testid: 'menu-open-media' });
  input.tools.forEach((tool, i) => {
    const reason = input.disabledTools[tool] ?? null;
    items.push({
      id: `tool:${tool}`,
      label: TOOL_LABELS[tool],
      key: keyOf(TOOL_COMMANDS[tool], platform),
      disabled: reason !== null,
      reason,
      group: 3,
      role: 'menuitemradio',
      checked: input.tool === tool,
      ...(i === 0 ? { head: t('clipMenu.tools') } : {}),
    });
  });
  return items;
}

// Which menu a right-click opens on what TimelineCanvas.contextAt found: a
// clip's, the empty space's, the ruler's or a marker's; none on an automation
// row, a take row or its foot, the add row, or outside.
export function menuOf(context: CanvasContext | null): 'clip' | 'space' | 'ruler' | 'marker' | null {
  switch (context?.kind) {
    case 'clip':
      return 'clip';
    case 'lane':
      return 'space';
    case 'ruler':
      return 'ruler';
    case 'marker':
      return 'marker';
    default:
      return null;
  }
}

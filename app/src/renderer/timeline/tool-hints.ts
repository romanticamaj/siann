// The tools' tooltip and the hint line (m5c-ui-toolbar-ruler; UI redesign
// 11.1, "Tools and their tooltip"): each tool's name, its key from the preset
// and one sentence of how to use it, the sentence's keys from the preset and
// the tool modifiers table, written for the platform. A disabled tool's
// sentence is its reason. Pure.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import { formatModifier, keyOf, type Platform } from '../keys/chord-label';
import type { CommandId } from '../keys/commands';
import { TOOL_MODIFIERS } from '../keys/tool-modifiers';
import type { Tool } from './tools';

export const TOOL_COMMANDS: Readonly<Record<Tool, CommandId>> = {
  select: 'tool.select',
  range: 'tool.range',
  split: 'tool.split',
  glue: 'tool.glue',
  erase: 'tool.erase',
  zoom: 'tool.zoom',
  mute: 'tool.mute',
  draw: 'tool.draw',
  play: 'tool.play',
};

const NAMES: Readonly<Record<Tool, MessageKey>> = {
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

export interface ToolTip {
  readonly name: string;
  readonly key: string;
  readonly sentence: string;
}

function sentenceOf(tool: Tool, t: T, platform: Platform): string {
  const mod = (key: keyof typeof TOOL_MODIFIERS) => formatModifier(TOOL_MODIFIERS[key], platform);
  switch (tool) {
    case 'select':
      return t('tool.selectHint', { copy: mod('copy'), split: mod('splitClick') });
    case 'range':
      return t('tool.rangeHint', { split: keyOf('edit.splitRange', platform), remove: keyOf('edit.deleteTime', platform) });
    case 'split':
      return t('tool.splitHint', { key: mod('noSnap') });
    case 'glue':
      return t('tool.glueHint');
    case 'erase':
      return t('tool.eraseHint');
    case 'zoom':
      return t('tool.zoomHint', { key: formatModifier('Alt', platform) });
    case 'mute':
      return t('tool.muteHint');
    case 'draw':
      return t('tool.drawHint');
    case 'play':
      return t('tool.playHint');
  }
}

// A tool's tooltip; `reason` (why it is disabled) replaces the sentence.
export function toolTip(tool: Tool, t: T, platform: Platform, reason: string | null): ToolTip {
  return { name: t(NAMES[tool]), key: keyOf(TOOL_COMMANDS[tool], platform), sentence: reason ?? sentenceOf(tool, t, platform) };
}

// The hint line's keys: the previous and the next tool.
export function toolKeys(t: T, platform: Platform): string {
  return t('info.toolKeys', { previous: keyOf('tool.previous', platform), next: keyOf('tool.next', platform) });
}

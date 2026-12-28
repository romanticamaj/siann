// W's menu (m5c-ui-clips-automation; UI redesign 11.1, "A click adds a point,
// and W's menu"; automation-a's contextmenu on W): on every W (the track
// header, the mixer strip, the Inspector), .mh "Write mode", then Touch, Latch
// and Write as radios each with its sentence, a separator, Trim as a checkbox
// (disabled with its reason under Write). A choice is
// AutomationController.choose for that channel: it re-arms the channel when
// it is armed and arms nothing otherwise. Pure.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import type { WriteMode } from '../model/automation';
import type { WriteChoice } from '../model/automation-control';
import type { MenuItem } from '../timeline/ruler-menu';

export type WriteMenuId = 'touch' | 'latch' | 'write' | 'trim';

const MODES: ReadonlyArray<readonly [WriteMode, MessageKey, MessageKey]> = [
  ['touch', 'automation.mode.touch', 'writeMenu.touch'],
  ['latch', 'automation.mode.latch', 'writeMenu.latch'],
  ['write', 'automation.mode.write', 'writeMenu.write'],
];

export function writeMenuItems(choice: WriteChoice, t: T): MenuItem<WriteMenuId>[] {
  const modes: MenuItem<WriteMenuId>[] = MODES.map(([mode, label, sentence], i) => ({
    id: mode,
    label,
    key: '',
    disabled: false,
    reason: null,
    group: 0,
    role: 'menuitemradio',
    checked: choice.mode === mode,
    hint: t(sentence),
    ...(i === 0 ? { head: t('writeMenu.title') } : {}),
  }));
  const onWrite = choice.mode === 'write';
  return [
    ...modes,
    {
      id: 'trim',
      label: 'automation.trim',
      key: '',
      disabled: onWrite,
      reason: onWrite ? t('automation.reason.trimWrite') : null,
      group: 1,
      role: 'menuitemcheckbox',
      checked: !onWrite && choice.trim,
    },
  ];
}

// What a choice changes, for AutomationController.choose.
export function writeMenuChange(id: WriteMenuId, choice: WriteChoice): Partial<WriteChoice> {
  return id === 'trim' ? { trim: !choice.trim } : { mode: id };
}

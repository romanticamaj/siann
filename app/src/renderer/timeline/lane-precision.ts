// A lane's name, and how exactly the engine applies it (m6a-precision; m6a-
// ui-automation; docs/schemas/protocol-plugins-v0.md, "Automation
// precision"): gain, pan and level as features.automation.precision.builtin
// says; a plugin slot as its own instance reports in engine.status, block
// accurate without one. null on an engine that does not say. Pure.

import type { T } from '../i18n/t';
import type { AutomationTarget } from '../model/automation';
import type { Capabilities } from '../model/capabilities';
import { pluginOf, type EngineStatus } from '../model/engine-status';
import type { LaneName } from './automation-lanes';

export type Precision = 'sample' | 'block';

const SLOT = 'plugin_slot:';

export function precisionOf(target: AutomationTarget, capabilities: Capabilities | null, status: EngineStatus | null): Precision | null {
  const automation = capabilities?.features?.automation as { precision?: { builtin?: unknown } } | null | undefined;
  const precision = automation?.precision;
  if (!precision) return null;
  if (!target.ref.startsWith(SLOT)) return precision.builtin === 'sample' || precision.builtin === 'block' ? precision.builtin : null;
  return pluginOf(status, target.ref.slice(SLOT.length))?.sampleAccurateParameters ? 'sample' : 'block';
}

// The slots whose instance is sample-accurate, as one comparable string: the
// track list commits when this changes, not on every engine.status poll.
export function accurateSlots(status: EngineStatus | null): string {
  return (status?.plugins ?? []).filter((p) => p.sampleAccurateParameters).map((p) => p.slotId).join('\n');
}

export function laneName(name: LaneName, t: T): string {
  switch (name.kind) {
    case 'gain':
      return t('info.volume');
    case 'pan':
      return t('strip.pan');
    case 'level':
      return t('automation.lane.level', { bus: name.bus });
    case 'slot':
      return t('automation.lane.slot', { slot: name.slot, param: name.param });
  }
}

export function laneTitle(name: string, precision: Precision | null, t: T): string {
  return precision ? t('automation.lane.title', { name, precision: t(precision === 'sample' ? 'automation.precision.sample' : 'automation.precision.block') }) : name;
}

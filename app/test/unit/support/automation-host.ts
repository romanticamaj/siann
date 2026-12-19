// An automation host for the port tests (m6a-ui-automation): the real
// AutomationController over a client that answers nothing, on a snapshot, the
// capabilities and the arm state given (nothing armed when absent).

import type { ArmedTarget } from '../../../src/renderer/model/automation';
import { AutomationController } from '../../../src/renderer/model/automation-control';
import { capabilitySelector, type Capabilities } from '../../../src/renderer/model/capabilities';
import type { Snapshot } from '../../../src/renderer/model/read-model';

export function automationHost(snapshot: Snapshot | null, caps: Capabilities | null, armed: readonly ArmedTarget[] = [], blocked = false): AutomationController {
  return new AutomationController({
    client: { request: async () => ({}), execute: async () => ({}) },
    model: { getSnapshot: () => snapshot, subscribe: () => () => undefined },
    arm: { getSnapshot: () => armed, subscribe: () => () => undefined },
    capabilities: () => capabilitySelector(caps),
    toasts: { push: () => 0 },
    locale: () => 'en',
    blocked: () => blocked,
  });
}

// The full fixture without the automation lanes, or without the write passes
// (UI redesign 3.0: their parts are absent and their boxes stay).
export function withoutAutomation(caps: Capabilities, what: 'lanes' | 'writePasses'): Capabilities {
  const features = { ...caps.features, automationWritePasses: false, ...(what === 'lanes' ? { automationLanes: false } : {}) };
  return {
    ...caps,
    features,
    methods: (caps.methods ?? []).filter((m) => !m.startsWith('automation.')),
    commands: (caps.commands ?? []).filter((c) => (what === 'lanes' ? !c.startsWith('automation.') : c !== 'automation.write_pass')),
  };
}

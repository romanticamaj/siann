// The master as an insert owner (m6c-ui-master-channel; UI redesign 3.4;
// docs/schemas/protocol-plugins-v0.md: a master's slot carries "master": true
// in place of trackId or busId, and the master lists it in its inserts). The
// rack and the picker call PluginActions with the owner {master: true}:
// chain() reads master:master's inserts (none while the entity is absent),
// instantiate() sends plugin.instantiate {master: true, index, descriptor},
// replace() finds the owner from the slot and sends plugin.insert
// {master: true, ...} at the old index in one command.execute; the picker
// opens on the master with no track.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PickerController } from '../../src/renderer/mixer/picker';
import { createRecentPlugins } from '../../src/renderer/mixer/plugin-recent';
import type { Entity } from '../../src/renderer/model/document';
import { PluginActions, type RegistryEntry } from '../../src/renderer/model/plugin-actions';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { snapshotOf } from './support/timeline';

const LIMITER: RegistryEntry = { format: 'clap', path: '/plugins/limiter.clap', uid: 'org.test.limiter', name: 'Limiter', approved: true };
const COMP: RegistryEntry = { format: 'clap', path: '/plugins/comp.clap', uid: 'org.test.comp', name: 'Comp', approved: true };

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly revision: string | undefined;
}

function client(master: Record<string, unknown> | null, slots: Record<string, Record<string, unknown>> = {}) {
  const base = snapshotOf([], [], [], [], 'r9');
  const entities: Record<string, Entity> = { ...base.entities };
  if (master) entities['master:master'] = { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: 0, ...master } as unknown as Entity;
  for (const [id, slot] of Object.entries(slots)) entities[`plugin_slot:${id}`] = { schema: 'siann.entity.plugin_slot.v1', id, format: 'clap', uid: 'u', name: 'Old', path: '/p', bypass: false, ...slot } as unknown as Entity;
  const snap = { ...base, entities } as Snapshot;
  const calls: Call[] = [];
  return {
    calls,
    model: { getSnapshot: () => snap, select: (ref: string) => snap.entities[ref] },
    async request(method: string, params: Record<string, unknown>, revision?: string): Promise<unknown> {
      calls.push({ method, params, revision });
      if (method === 'plugin.instantiate') return { state: 'done', result: { slotId: 'slt_new', capabilities: { editor: false } } };
      if (method === 'plugin.registry') return { plugins: [LIMITER, COMP] };
      return {};
    },
  };
}

test('chain() of the master reads master:master\'s inserts, and none while the entity is absent', () => {
  assert.deepEqual(new PluginActions({ client: client(null) }).chain({ master: true }), []);
  assert.deepEqual(new PluginActions({ client: client({ mute: true }) }).chain({ master: true }), []);
  assert.deepEqual(new PluginActions({ client: client({ inserts: ['slt_a', 'slt_b'] }) }).chain({ master: true }), ['slt_a', 'slt_b']);
});

test('instantiate() on the master sends plugin.instantiate {master: true, index, descriptor} at the end of its chain', async () => {
  const c = client({ inserts: ['slt_a'] });
  const result = await new PluginActions({ client: c }).instantiate({ master: true }, LIMITER);
  assert.equal(result.slotId, 'slt_new');
  assert.deepEqual(c.calls, [{ method: 'plugin.instantiate', params: { master: true, index: 1, descriptor: { format: 'clap', path: '/plugins/limiter.clap' } }, revision: 'r9' }]);
  const empty = client(null);
  await new PluginActions({ client: empty }).instantiate({ master: true }, LIMITER);
  assert.deepEqual(empty.calls[0]!.params, { master: true, index: 0, descriptor: { format: 'clap', path: '/plugins/limiter.clap' } });
  assert.equal('trackId' in empty.calls[0]!.params, false);
});

test('replace() of a master slot resolves its owner and sends plugin.remove and plugin.insert {master: true} at its index', async () => {
  const c = client({ inserts: ['slt_a', 'slt_b'] }, { slt_a: { master: true }, slt_b: { master: true } });
  const actions = new PluginActions({ client: c });
  assert.equal(actions.slot('slt_b')?.master, true);
  const id = await actions.replace('slt_b', COMP);
  assert.match(id, /^slt_[0-9a-f]{16}$/);
  assert.equal(c.calls.length, 1);
  const [call] = c.calls;
  assert.equal(call!.method, 'command.execute');
  assert.equal(call!.revision, 'r9');
  assert.deepEqual(call!.params, {
    commands: [
      { op: 'plugin.remove', slotId: 'slt_b' },
      { op: 'plugin.insert', master: true, index: 1, slotId: id, descriptor: { format: 'clap', uid: 'org.test.comp', name: 'Comp', path: '/plugins/comp.clap' }, stateBlob: null },
    ],
  });
});

test('the picker opens on the master with no track, at the slot after its chain, and inserts there', async () => {
  const c = client({ inserts: ['slt_a'] });
  const actions = new PluginActions({ client: c });
  const picker = new PickerController({ actions, recent: createRecentPlugins({ storage: null }) });
  await picker.open({ master: true });
  const state = picker.getSnapshot();
  assert.deepEqual(state.owner, { master: true });
  assert.equal(state.trackId, null);
  assert.equal(state.slot, 2);
  await picker.choose(LIMITER);
  assert.deepEqual(c.calls.find((call) => call.method === 'plugin.instantiate')?.params, { master: true, index: 1, descriptor: { format: 'clap', path: '/plugins/limiter.clap' } });
});

// The plugin picker at the slot and the plugin actions (m5c-ui-inserts; UI
// redesign 3.4, 11.1 "Inserts and the plugin picker" D1 to D8; the mix-ai
// mockup's inserts-a and inserts-states; docs/schemas/protocol-plugins-v0.md).
//
// The controller (mixer/picker.ts): its phases (reading, none, list,
// checking, failed), its rows (Recently used then All plugins with an empty
// search, one flat list with a search), the active row moved by the arrows and
// stopping at the ends, choosing (an allowed install inserts with one
// plugin.instantiate and opens the editor when it can; a not-allowed one asks
// first and sends nothing), the question then plugin.approve then the insert,
// no other way to plugin.approve, a failure kept with its code, retry and
// back, and Replace as one command.execute of plugin.remove and plugin.insert.
// The actions (model/plugin-actions.ts): instantiate's slot id and
// capabilities, the quiet editor request, replace. The panel
// (mixer/PluginPicker.tsx), rendered with react-dom/server against the
// mockup's #pk markup and the states' panels. A fake client.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { PickerController, type PickerRow } from '../../src/renderer/mixer/picker';
import { PickerPanel } from '../../src/renderer/mixer/PluginPicker';
import { createRecentPlugins } from '../../src/renderer/mixer/plugin-recent';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { PluginSlotEntity, TrackEntity } from '../../src/renderer/model/document';
import { PluginActions, type RegistryEntry } from '../../src/renderer/model/plugin-actions';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { HeardContext } from '../../src/renderer/plans/heard-context';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { byAttr, byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { onPlatform } from './support/platform';
import { snapshotOf, track } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
// inserts-a's picker (#pk): .ph, the input, .list[role=listbox], .pf.
const PK = find(parse(/(<div class="menu picker" id="pk"[\s\S]*?<\/div>\n\s*<\/div>)\n\s*<\/div>\n\s*<div>/.exec(HTML)![1]!), byClass('picker'));

const TEST_PLUGIN: RegistryEntry = { format: 'clap', path: '/plugins/siann_test_plugin.clap', uid: 'org.siann.test-plugin', name: 'SIANN Test Plugin', approved: true };
const SURGE: RegistryEntry = { format: 'clap', path: '/plugins/Surge XT.clap', uid: null, name: 'Surge XT', approved: false };
const REVERB: RegistryEntry = { format: 'vst3', path: '/plugins/Room.vst3', uid: 'com.x.room', name: 'Room Reverb', approved: true };
const SURGE_ALLOWED: RegistryEntry = { ...SURGE, uid: 'org.surge', approved: true };

const slotEntity = (id: string, name = 'Comp'): PluginSlotEntity => ({ schema: 'siann.entity.plugin_slot.v1', id, trackId: 'trk_a', format: 'clap', uid: 'u', name, path: '/p', bypass: false });

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly expectedRevision: string | undefined;
}

// A client double that answers each method from a table (a function may throw or return a promise).
function fakeClient(answers: Record<string, (params: Record<string, unknown>) => unknown>, inserts: string[] = ['slt_1', 'slt_2']) {
  const a: TrackEntity = { ...track('trk_a'), name: 'Vox', inserts };
  const base = snapshotOf(['trk_a'], [a], [], [], 'r12');
  const snap = { ...base, entities: { ...base.entities, 'plugin_slot:slt_1': slotEntity('slt_1', 'Comp'), 'plugin_slot:slt_2': slotEntity('slt_2', 'Gate') } };
  const calls: Call[] = [];
  const model = { getSnapshot: () => snap, select: (ref: string) => snap.entities[ref as keyof typeof snap.entities] };
  return {
    calls,
    model,
    async request(method: string, params: Record<string, unknown>, expectedRevision?: string): Promise<unknown> {
      calls.push({ method, params, expectedRevision });
      const answer = answers[method];
      if (!answer) throw new ProtocolError('not_supported', `no ${method}`);
      return answer(params);
    },
  };
}

const registry = (...entries: RegistryEntry[]) => () => ({ plugins: entries });
const instantiated = (slotId: string, editor?: boolean) => () => ({
  jobId: 'job_1',
  kind: 'plugin.instantiate',
  state: 'done',
  result: { revision: 'r13', slotId, ...(editor === undefined ? {} : { capabilities: { editor } }) },
});
const opened = (p: Record<string, unknown>) => ({ slotId: p.slotId, editorOpen: true, nativeHandle: '42' });

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

function controller(client: ReturnType<typeof fakeClient>, options: { editor?: boolean; approve?: boolean; recent?: ReturnType<typeof createRecentPlugins> } = {}) {
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const actions = new PluginActions({ client, toasts, locale: () => 'en' });
  const recent = options.recent ?? createRecentPlugins({ storage: memory() });
  const picker = new PickerController({ actions, recent, canEditor: () => options.editor ?? true, canApprove: () => options.approve ?? true });
  return { picker, actions, recent, toasts };
}

const methods = (client: ReturnType<typeof fakeClient>) => client.calls.map((c) => c.method);
const optionNames = (rows: readonly PickerRow[]) => rows.flatMap((r) => (r.kind === 'option' ? [r.entry.name] : [`[${r.group}]`]));

// ---- the controller

test('the phases: reading while plugin.registry is asked, none for an empty registry, list otherwise', async () => {
  let answer: (value: unknown) => void = () => undefined;
  const client = fakeClient({ 'plugin.registry': () => new Promise((resolve) => (answer = resolve)) });
  const { picker } = controller(client);
  assert.equal(picker.getSnapshot().phase, 'closed');
  const opening = picker.open({ trackId: 'trk_a' }, { at: { x: 100, y: 40 } });
  assert.equal(picker.getSnapshot().phase, 'reading');
  assert.deepEqual(picker.getSnapshot().at, { x: 100, y: 40 });
  assert.equal(picker.getSnapshot().slot, 3, 'the slot it inserts into: the chain\'s length plus one');
  answer({ plugins: [] });
  await opening;
  assert.equal(picker.getSnapshot().phase, 'none');
  const listed = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN) })).picker;
  await listed.open({ trackId: 'trk_a' });
  assert.equal(listed.getSnapshot().phase, 'list');
});

test('rows: Recently used then All plugins with an empty search (the recent ones in both); one flat list with a search', async () => {
  const client = fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE, REVERB) });
  const recent = createRecentPlugins({ storage: memory() });
  recent.record(TEST_PLUGIN);
  recent.record({ format: 'clap', path: '/plugins/uninstalled.clap' });
  const { picker } = controller(client, { recent });
  await picker.open({ trackId: 'trk_a' });
  assert.deepEqual(optionNames(picker.rows()), ['[recent]', 'SIANN Test Plugin', '[all]', 'Room Reverb', 'SIANN Test Plugin', 'Surge XT']);
  assert.deepEqual(picker.options().map((e) => e.name), ['SIANN Test Plugin', 'Room Reverb', 'SIANN Test Plugin', 'Surge XT']);
  // No recent plugin: no Recently used head.
  const fresh = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE) })).picker;
  await fresh.open({ trackId: 'trk_a' });
  assert.deepEqual(optionNames(fresh.rows()), ['[all]', 'SIANN Test Plugin', 'Surge XT']);
  // A search: the name or the file name, no head.
  picker.search('  R ');
  assert.deepEqual(optionNames(picker.rows()), ['Room Reverb', 'Surge XT']);
  picker.search('siann_test');
  assert.deepEqual(optionNames(picker.rows()), ['SIANN Test Plugin'], 'by the file name');
  picker.search('nothing like it');
  assert.deepEqual(picker.rows(), []);
});

test('the active row moves with next and prev, stops at the ends, and goes back to the first match on a search', async () => {
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE, REVERB) }));
  await picker.open({ trackId: 'trk_a' });
  assert.equal(picker.getSnapshot().active, 0);
  picker.prev();
  assert.equal(picker.getSnapshot().active, 0, 'stops at the top');
  picker.next();
  picker.next();
  assert.equal(picker.getSnapshot().active, 2);
  picker.next();
  assert.equal(picker.getSnapshot().active, 2, 'stops at the bottom');
  picker.setActive(1);
  assert.equal(picker.getSnapshot().active, 1);
  picker.search('s');
  assert.equal(picker.getSnapshot().active, 0);
});

test('choosing an allowed install: one plugin.instantiate at the end of the chain, recorded as recent, closed, then the editor opens', async () => {
  const client = fakeClient({ 'plugin.registry': registry(TEST_PLUGIN), 'plugin.instantiate': instantiated('slt_3', true), 'plugin.open_editor': opened });
  const { picker, recent, actions } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  assert.equal(await picker.chooseActive(), true);
  const call = client.calls.find((c) => c.method === 'plugin.instantiate')!;
  assert.deepEqual(call.params, { trackId: 'trk_a', index: 2, descriptor: { format: 'clap', path: '/plugins/siann_test_plugin.clap' } });
  assert.equal(call.expectedRevision, 'r12');
  assert.equal(picker.getSnapshot().open, false);
  assert.deepEqual(recent.list(), [{ format: 'clap', path: TEST_PLUGIN.path }]);
  assert.deepEqual(methods(client), ['plugin.registry', 'plugin.instantiate', 'plugin.open_editor']);
  assert.deepEqual(client.calls[2]!.params, { slotId: 'slt_3' });
  assert.equal(actions.editorOpen('slt_3'), true);
  assert.equal(picker.getSnapshot().inserted, 'slt_3');
});

test('the editor is not asked for when the plugin has none (capabilities.editor false) or the engine lacks the editor methods', async () => {
  for (const [what, editor, can] of [
    ['capabilities.editor false', false, true],
    ['no editor methods', true, false],
  ] as const) {
    const client = fakeClient({ 'plugin.registry': registry(TEST_PLUGIN), 'plugin.instantiate': instantiated('slt_3', editor), 'plugin.open_editor': opened });
    const { picker } = controller(client, { editor: can });
    await picker.open({ trackId: 'trk_a' });
    await picker.choose(TEST_PLUGIN);
    assert.deepEqual(methods(client), ['plugin.registry', 'plugin.instantiate'], what);
  }
  // A job without capabilities is asked (not false).
  const client = fakeClient({ 'plugin.registry': registry(TEST_PLUGIN), 'plugin.instantiate': instantiated('slt_3'), 'plugin.open_editor': opened });
  const { picker } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  await picker.choose(TEST_PLUGIN);
  assert.deepEqual(methods(client), ['plugin.registry', 'plugin.instantiate', 'plugin.open_editor']);
});

test('choosing a not-allowed install asks and sends nothing; cancel sends nothing', async () => {
  const client = fakeClient({ 'plugin.registry': registry(SURGE), 'plugin.approve': () => SURGE_ALLOWED, 'plugin.instantiate': instantiated('slt_3') });
  const { picker } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  assert.equal(await picker.chooseActive(), false);
  assert.deepEqual(picker.getSnapshot().confirm, SURGE);
  assert.equal(picker.getSnapshot().open, true);
  picker.cancel();
  assert.equal(picker.getSnapshot().confirm, null);
  assert.equal(await picker.choose(SURGE), false);
  assert.deepEqual(picker.getSnapshot().confirm, SURGE);
  picker.cancel();
  assert.deepEqual(methods(client), ['plugin.registry'], 'no approval, no insert');
});

test('the confirmation runs plugin.approve, then the insert, in that order, the phase checking in between', async () => {
  let release: () => void = () => undefined;
  const client = fakeClient({
    'plugin.registry': registry(SURGE),
    'plugin.approve': () => new Promise((resolve) => (release = () => resolve(SURGE_ALLOWED))),
    'plugin.instantiate': instantiated('slt_3'),
    'plugin.open_editor': opened,
  });
  const { picker, recent } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  await picker.choose(SURGE);
  const confirming = picker.confirm();
  assert.equal(picker.getSnapshot().phase, 'checking');
  assert.equal(picker.getSnapshot().checking?.name, 'Surge XT');
  assert.equal(picker.getSnapshot().confirm, null);
  release();
  assert.equal(await confirming, true);
  assert.deepEqual(methods(client), ['plugin.registry', 'plugin.approve', 'plugin.instantiate', 'plugin.open_editor']);
  assert.deepEqual(client.calls[1]!.params, { format: 'clap', path: '/plugins/Surge XT.clap', approved: true });
  assert.equal(picker.getSnapshot().open, false);
  assert.deepEqual(recent.list().map((r) => r.path), [SURGE.path]);
});

test('without plugin.approve listed, the confirmation approves nothing', async () => {
  const client = fakeClient({ 'plugin.registry': registry(SURGE), 'plugin.approve': () => SURGE_ALLOWED });
  const { picker } = controller(client, { approve: false });
  await picker.open({ trackId: 'trk_a' });
  await picker.choose(SURGE);
  assert.equal(await picker.confirm(), false);
  assert.deepEqual(methods(client), ['plugin.registry']);
  assert.equal(picker.getSnapshot().confirm, null);
});

test('plugin.approve is reached by no path but the confirmation (every public method, a not-allowed install)', async () => {
  const client = fakeClient({ 'plugin.registry': registry(SURGE), 'plugin.approve': () => SURGE_ALLOWED, 'plugin.instantiate': instantiated('slt_3') });
  const { picker } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  picker.search('surge');
  picker.next();
  picker.prev();
  picker.setActive(0);
  await picker.chooseActive();
  await picker.choose(SURGE);
  await picker.retry();
  picker.back();
  picker.cancel();
  await picker.confirm();
  picker.rows();
  picker.options();
  await picker.open({ trackId: 'trk_a' }, { replace: { slotId: 'slt_1' } });
  await picker.choose(SURGE);
  picker.close();
  await picker.confirm();
  assert.ok(!methods(client).includes('plugin.approve'), methods(client).join(', '));
  assert.ok(!methods(client).includes('plugin.instantiate'));
  assert.ok(!methods(client).includes('command.execute'));
});

for (const step of ['approve', 'instantiate'] as const) {
  test(`a refused ${step} keeps the picker open in the failed phase with the code; retry repeats it; back returns to the list`, async () => {
    let fail = true;
    const client = fakeClient({
      'plugin.registry': registry(step === 'approve' ? SURGE : TEST_PLUGIN),
      'plugin.approve': () => {
        if (fail) throw new ProtocolError('plugin_load_failed', 'the library did not load');
        return SURGE_ALLOWED;
      },
      'plugin.instantiate': () => (fail ? { jobId: 'j', kind: 'plugin.instantiate', state: 'failed', error: { code: 'plugin_load_failed', message: 'the library did not load' } } : instantiated('slt_3')()),
      'plugin.open_editor': opened,
    });
    const { picker } = controller(client);
    await picker.open({ trackId: 'trk_a' });
    if (step === 'approve') {
      await picker.choose(SURGE);
      assert.equal(await picker.confirm(), false);
    } else {
      assert.equal(await picker.choose(TEST_PLUGIN), false);
    }
    const state = picker.getSnapshot();
    assert.equal(state.open, true);
    assert.equal(state.phase, 'failed');
    assert.equal(state.failure?.code, 'plugin_load_failed');
    assert.equal(state.failure?.entry?.name, step === 'approve' ? 'Surge XT' : 'SIANN Test Plugin');
    const before = client.calls.filter((c) => c.method === (step === 'approve' ? 'plugin.approve' : 'plugin.instantiate')).length;
    await picker.retry();
    assert.equal(client.calls.filter((c) => c.method === (step === 'approve' ? 'plugin.approve' : 'plugin.instantiate')).length, before + 1, 'retry repeats the failed step');
    assert.equal(picker.getSnapshot().phase, 'failed');
    picker.back();
    assert.equal(picker.getSnapshot().phase, 'list');
    assert.equal(picker.getSnapshot().failure, null);
    fail = false;
    if (step === 'approve') {
      await picker.choose(SURGE);
      assert.equal(await picker.confirm(), true);
    } else {
      assert.equal(await picker.choose(TEST_PLUGIN), true);
    }
    assert.equal(picker.getSnapshot().open, false);
  });
}

test('a registry that cannot be read fails with its code; retry asks again', async () => {
  let fail = true;
  const client = fakeClient({
    'plugin.registry': () => {
      if (fail) throw new ProtocolError('internal_error', 'disk');
      return { plugins: [TEST_PLUGIN] };
    },
  });
  const { picker } = controller(client);
  await picker.open({ trackId: 'trk_a' });
  assert.equal(picker.getSnapshot().phase, 'failed');
  assert.equal(picker.getSnapshot().failure?.step, 'registry');
  fail = false;
  await picker.retry();
  assert.equal(picker.getSnapshot().phase, 'list');
});

test('replace: one command.execute of plugin.remove and plugin.insert at the old index with a fresh slt_ id, the uid, name and path, stateBlob null', async () => {
  const client = fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, REVERB), 'command.execute': () => ({ revision: 'r13' }), 'plugin.open_editor': opened });
  const { picker } = controller(client);
  await picker.open({ trackId: 'trk_a' }, { replace: { slotId: 'slt_2' } });
  assert.deepEqual(picker.getSnapshot().replace, { slotId: 'slt_2', name: 'Gate' });
  assert.equal(picker.getSnapshot().slot, 2, 'the replaced slot\'s number');
  assert.equal(await picker.choose(REVERB), true);
  const executes = client.calls.filter((c) => c.method === 'command.execute');
  assert.equal(executes.length, 1, 'one request');
  assert.equal(executes[0]!.expectedRevision, 'r12');
  const commands = executes[0]!.params.commands as Array<Record<string, unknown>>;
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], { op: 'plugin.remove', slotId: 'slt_2' });
  const insert = commands[1]!;
  assert.match(insert.slotId as string, /^slt_[0-9a-f]{16}$/);
  assert.deepEqual({ ...insert, slotId: 'x' }, {
    op: 'plugin.insert',
    trackId: 'trk_a',
    index: 1,
    slotId: 'x',
    descriptor: { format: 'vst3', uid: 'com.x.room', name: 'Room Reverb', path: '/plugins/Room.vst3' },
    stateBlob: null,
  });
  assert.ok(!methods(client).includes('plugin.instantiate'));
  assert.equal(picker.getSnapshot().open, false);
  // The editor request follows for the new slot.
  assert.deepEqual(client.calls.at(-1), { method: 'plugin.open_editor', params: { slotId: insert.slotId }, expectedRevision: undefined });
});

test('a late answer of a closed session is dropped', async () => {
  let answer: (value: unknown) => void = () => undefined;
  const client = fakeClient({ 'plugin.registry': () => new Promise((resolve) => (answer = resolve)) });
  const { picker } = controller(client);
  const opening = picker.open({ trackId: 'trk_a' });
  picker.close();
  answer({ plugins: [TEST_PLUGIN] });
  await opening;
  assert.equal(picker.getSnapshot().open, false);
  assert.equal(picker.getSnapshot().installs, null);
});

// ---- the actions

test('instantiate resolves the new slot id and the plugin\'s capabilities', async () => {
  const client = fakeClient({ 'plugin.instantiate': instantiated('slt_9', false) });
  const actions = new PluginActions({ client });
  assert.deepEqual(await actions.instantiate({ trackId: 'trk_a' }, TEST_PLUGIN), { slotId: 'slt_9', capabilities: { editor: false } });
  const none = new PluginActions({ client: fakeClient({ 'plugin.instantiate': instantiated('slt_8') }) });
  assert.deepEqual(await none.instantiate({ busId: 'bus_1' }, TEST_PLUGIN), { slotId: 'slt_8', capabilities: null });
});

test('openEditorQuiet is silent on editor_failed and raises the toast for another code', async () => {
  for (const [code, toasted] of [
    ['editor_failed', 0],
    ['plugin_missing', 1],
  ] as const) {
    const client = fakeClient({
      'plugin.open_editor': () => {
        throw new ProtocolError(code, `refused: ${code}`);
      },
    });
    const toasts = new ToastStore({ schedule: () => () => undefined });
    const actions = new PluginActions({ client, toasts, locale: () => 'en' });
    await actions.openEditorQuiet('slt_1');
    assert.equal(toasts.getSnapshot().length, toasted, code);
    assert.equal(actions.editorOpen('slt_1'), false);
  }
});

test('replace sends the one command with the expected revision and resolves the new slot id; a refusal throws its code', async () => {
  const client = fakeClient({ 'command.execute': () => ({ revision: 'r13' }) });
  const actions = new PluginActions({ client });
  const slotId = await actions.replace('slt_1', TEST_PLUGIN);
  assert.match(slotId, /^slt_[0-9a-f]{16}$/);
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0]!.expectedRevision, 'r12');
  assert.equal((client.calls[0]!.params.commands as Array<{ index?: number }>)[1]!.index, 0);
  const refused = new PluginActions({
    client: fakeClient({
      'command.execute': () => {
        throw new ProtocolError('plugin_not_approved', 'not approved');
      },
    }),
  });
  await assert.rejects(refused.replace('slt_1', TEST_PLUGIN), (error: { code?: string }) => error.code === 'plugin_not_approved');
});

test('bypass and Remove commit through command.execute; the editor opens and closes, its state from editorOpen', async () => {
  let editorOpen = true;
  const client = fakeClient({
    'command.execute': () => ({ revision: 'r13' }),
    'plugin.open_editor': (p) => ({ slotId: p.slotId, editorOpen, nativeHandle: editorOpen ? '42' : '0' }),
    'plugin.close_editor': (p) => ({ slotId: p.slotId, editorOpen: false, nativeHandle: '0' }),
  });
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const actions = new PluginActions({ client, toasts, locale: () => 'en' });
  await actions.setBypass('slt_1', true);
  await actions.remove('slt_2');
  assert.deepEqual(
    client.calls.map((c) => [c.method, c.params, c.expectedRevision]),
    [
      ['command.execute', { commands: [{ op: 'plugin.set_bypass', slotId: 'slt_1', bypass: true }] }, 'r12'],
      ['command.execute', { commands: [{ op: 'plugin.remove', slotId: 'slt_2' }] }, 'r12'],
    ],
  );
  await actions.toggleEditor('slt_1');
  assert.equal(actions.editorOpen('slt_1'), true);
  await actions.toggleEditor('slt_1');
  assert.equal(actions.editorOpen('slt_1'), false);
  editorOpen = false;
  await actions.toggleEditor('slt_1');
  assert.equal(actions.editorOpen('slt_1'), false);
  assert.deepEqual(toasts.getSnapshot(), []);
});

// ---- the panel

function render(picker: PickerController, options: { caps?: Capabilities | null; heard?: string | null; locale?: Locale } = {}): Element {
  const caps = options.caps === undefined ? FULL : options.caps;
  const heard = options.heard ?? null;
  const before = localeStore();
  if (options.locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => options.locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(
      renderToStaticMarkup(
        <CapabilitiesContext.Provider value={caps}>
          <HeardContext.Provider value={heard}>
            <PickerPanel picker={picker} trackName={() => 'Vox'} busName={() => 'Bus 1'} />
          </HeardContext.Provider>
        </CapabilitiesContext.Provider>,
      ),
    );
  } finally {
    installLocaleStore(before);
  }
}

const panel = (root: Element) => find(root, byAttr('data-testid', 'plugin-picker'));
const options = (root: Element) => findAll(root, byAttr('role', 'option'));

test('the panel is inserts-a\'s #pk: .menu.picker > .ph + input + .list[role=listbox] + .pf; no dialog, no close button, no category or vendor', async () => {
  const recent = createRecentPlugins({ storage: memory() });
  recent.record(TEST_PLUGIN);
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE, REVERB) }), { recent });
  await picker.open({ trackId: 'trk_a' }, { at: { x: 10, y: 20 } });
  // The mockup writes the keys as Windows and Linux do; a Mac's Return is Apple's glyph (keys/chord-label.ts).
  const root = panel(onPlatform('other', () => render(picker)));
  assert.deepEqual(findAll(find(panel(onPlatform('mac', () => render(picker))), byClass('pf')), (el) => el.tag === 'kbd').map(text), ['\u2191', '\u2193', '\u21a9', 'Esc']);
  assert.equal(root.tag, 'div');
  assert.deepEqual(classes(root).sort(), classes(PK).sort(), 'the mockup\'s classes, .menu.picker');
  assert.deepEqual(elements(root).map(sig), ['div.ph', 'input', 'div.list', 'div.pf']);
  assert.deepEqual(elements(PK).map((el) => el.tag), elements(root).map((el) => el.tag), 'the mockup\'s order');
  assert.equal(findAll(root, (el) => el.tag === 'dialog').length, 0);
  assert.equal(findAll(root, byAttr('data-testid', 'picker-close')).length, 0);
  assert.equal(findAll(root, (el) => /category|vendor/i.test(`${el.attrs.class ?? ''} ${el.attrs['data-testid'] ?? ''}`)).length, 0);
  assert.ok(!/categor|vendor/i.test(text(root)));
  // The head: "Insert on <b>Vox</b> · slot 3".
  const head = find(root, byClass('ph'));
  assert.equal(text(head), 'Insert on Vox · slot 3');
  assert.equal(text(find(head, (el) => el.tag === 'b')), 'Vox');
  // The footer's three hints, the mockup's kbd.
  const pf = find(root, byClass('pf'));
  assert.equal(elements(pf).length, elements(find(PK, byClass('pf'))).length);
  assert.deepEqual(findAll(pf, (el) => el.tag === 'kbd').map(text), findAll(find(PK, byClass('pf')), (el) => el.tag === 'kbd').map(text));
  assert.equal(text(pf), '↑↓ SelectEnter Insert and open editorEsc Close');
});

test('the search field is a combobox owning the listbox; the options carry ids, aria-selected and .cur on the active one', async () => {
  const recent = createRecentPlugins({ storage: memory() });
  recent.record(TEST_PLUGIN);
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE, REVERB) }), { recent });
  await picker.open({ trackId: 'trk_a' });
  picker.next();
  const root = render(picker);
  const input = find(root, (el) => el.tag === 'input');
  const list = find(root, byClass('list'));
  assert.equal(input.attrs.role, 'combobox');
  assert.equal(input.attrs['aria-expanded'], 'true');
  assert.equal(input.attrs['aria-controls'], list.attrs.id);
  assert.equal(input.attrs.placeholder, 'Search plugins');
  assert.equal(list.attrs.role, 'listbox');
  const rows = options(root);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.attrs['aria-selected']), ['false', 'true', 'false', 'false']);
  assert.equal(input.attrs['aria-activedescendant'], rows[1]!.attrs.id);
  assert.ok(classes(rows[1]!).includes('cur'));
  assert.equal(new Set(rows.map((r) => r.attrs.id)).size, 4, 'unique ids');
  // The group heads, as the mockup's .mh.
  assert.deepEqual(findAll(list, byClass('mh')).map(text), ['Recently used', 'All plugins']);
  // An allowed row: name then .fmt; a not-allowed one: name then .need, never cut.
  const surge = rows.find((r) => r.attrs['data-name'] === 'Surge XT')!;
  assert.equal(text(find(surge, byClass('need'))), 'First use: needs your permission');
  assert.equal(findAll(surge, byClass('fmt')).length, 0);
  const room = rows.find((r) => r.attrs['data-name'] === 'Room Reverb')!;
  assert.equal(text(find(room, byClass('fmt'))), 'VST3');
  assert.equal(room.attrs['data-file'], 'Room.vst3');
  // A search: no head; no match reads "No plugin matches".
  picker.search('room');
  assert.equal(findAll(render(picker), byClass('mh')).length, 0);
  picker.search('zzz');
  assert.equal(text(find(render(picker), byAttr('data-testid', 'picker-no-match'))), 'No plugin matches');
});

test('without plugin.approve a not-allowed row is aria-disabled with the reason; while a proposal is heard every row is held with its reason', async () => {
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN, SURGE) }));
  await picker.open({ trackId: 'trk_a' });
  const noApprove = { ...FULL, methods: FULL.methods!.filter((m) => m !== 'plugin.approve') };
  const rows = options(render(picker, { caps: noApprove }));
  const surge = rows.find((r) => r.attrs['data-name'] === 'Surge XT')!;
  assert.equal(surge.attrs['aria-disabled'], 'true');
  assert.ok((surge.attrs.title ?? '').length > 0);
  assert.ok(!('aria-disabled' in rows.find((r) => r.attrs['data-name'] === 'SIANN Test Plugin')!.attrs));
  for (const row of options(render(picker, { heard: 'p1' }))) {
    assert.equal(row.attrs['aria-disabled'], 'true');
    assert.equal(row.attrs.title, translator('en')(GUARD_REASON));
  }
});

test('the question is the shared .dlg.ask dialog: its title names the plugin, .code the file\'s whole path, Cancel quiet and focused first, "Allow and insert" the dialogs\' primary', async () => {
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(SURGE) }));
  await picker.open({ trackId: 'trk_a' });
  await picker.choose(SURGE);
  const root = render(picker);
  assert.equal(findAll(root, byAttr('data-testid', 'confirm-dialog')).length, 0, 'not the destructive confirmation');
  const ask = find(root, byAttr('data-testid', 'allow-dialog'));
  assert.equal(ask.tag, 'dialog');
  assert.deepEqual(classes(ask).sort(), ['ask', 'dlg']);
  assert.equal(ask.attrs.role, 'alertdialog');
  assert.deepEqual(elements(ask).map(sig), ['h3', 'div.bd', 'div.ft'], 'export\'s question: the title, the body, the buttons');
  const title = find(ask, (el) => el.tag === 'h3');
  assert.equal(text(title), 'Allow "Surge XT" to load?');
  assert.equal(ask.attrs['aria-labelledby'], title.attrs.id);
  const body = find(ask, byClass('bd'));
  assert.ok(text(find(body, (el) => el.tag === 'p')).length > 20);
  const code = find(body, byClass('code'));
  assert.equal(text(code), '/plugins/Surge XT.clap');
  assert.equal(code.attrs['data-testid'], 'allow-path');
  const buttons = findAll(find(ask, byClass('ft')), (el) => el.tag === 'button');
  assert.deepEqual(buttons.map((b) => b.attrs['data-testid']), ['allow-cancel', 'allow-ok']);
  assert.deepEqual(buttons.map((b) => classes(b).sort()), [['btn', 'quiet'], ['btn', 'primary']]);
  assert.deepEqual(buttons.map(text), ['Cancel', 'Allow and insert']);
  assert.equal(find(root, byAttr('data-testid', 'plugin-picker')).attrs['data-phase'], 'list', 'the list stays under the question');
});

test('shell.css draws the picker as .picker and the question with the shared .dlg rules: no .plugin-picker, no second primary button', () => {
  const css = fs.readFileSync(path.join(ROOT, 'app', 'renderer', 'shell.css'), 'utf8');
  assert.ok(!/\.plugin-picker\b/.test(css), 'the old class is gone');
  assert.ok(/^\.picker \{/m.test(css), 'the mockup\'s .picker');
  assert.ok(!/\.confirm-dialog[^{]*\.primary/.test(css), 'no copy of .dlg .btn.primary');
  assert.ok(!/\.confirm-dialog-(detail|note)/.test(css));
});

test('the four states in words: reading and checking are role=status with the spinner, none found names the formats, failed is role=alert with its code small', async () => {
  // Reading.
  const slow = controller(fakeClient({ 'plugin.registry': () => new Promise(() => undefined) })).picker;
  void slow.open({ trackId: 'trk_a' });
  const reading = find(render(slow), byAttr('data-testid', 'picker-state'));
  assert.equal(reading.attrs.role, 'status');
  assert.equal(findAll(reading, byClass('spin')).length, 1);
  assert.equal(text(reading), 'Reading this computer\'s plugin list…');
  // None found.
  const empty = controller(fakeClient({ 'plugin.registry': registry() })).picker;
  await empty.open({ trackId: 'trk_a' });
  const none = find(render(empty), byAttr('data-testid', 'picker-state'));
  assert.equal(text(find(none, (el) => el.tag === 'b')), 'No plugins found');
  assert.ok(text(none).includes('SIANN looks in the system\'s plugin folders for CLAP. Install a plugin there and restart SIANN.'), text(none));
  // Checking.
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(SURGE), 'plugin.approve': () => new Promise(() => undefined) }));
  await picker.open({ trackId: 'trk_a' });
  await picker.choose(SURGE);
  void picker.confirm();
  const checking = find(render(picker), byAttr('data-testid', 'picker-state'));
  assert.equal(checking.attrs.role, 'status');
  assert.equal(findAll(checking, byClass('spin')).length, 1);
  assert.ok(text(checking).includes('Checking Surge XT…'));
  assert.ok(text(checking).includes('The first time takes a few seconds.'));
  // Failed.
  const failing = controller(
    fakeClient({
      'plugin.registry': registry(SURGE),
      'plugin.approve': () => {
        throw new ProtocolError('plugin_load_failed', 'dlopen failed');
      },
    }),
  ).picker;
  await failing.open({ trackId: 'trk_a' });
  await failing.choose(SURGE);
  await failing.confirm();
  const failed = find(render(failing), byAttr('data-testid', 'picker-state'));
  assert.equal(failed.attrs.role, 'alert');
  assert.equal(text(find(failed, (el) => el.tag === 'b')), 'Surge XT could not be loaded');
  assert.ok(text(failed).includes('The file may be damaged or not made for this computer. It was not added to the project.'));
  assert.equal(text(find(failed, byAttr('data-testid', 'picker-retry'))), 'Try again');
  assert.equal(text(find(failed, byAttr('data-testid', 'picker-back'))), 'Back to list');
  assert.equal(text(find(failed, (el) => el.tag === 'small')), 'Code plugin_load_failed');
  assert.ok(!text(failed).includes('dlopen'), 'words, not the engine\'s message');
  // Another code reads its catalog sentence.
  const other = controller(
    fakeClient({
      'plugin.registry': registry(SURGE),
      'plugin.approve': () => {
        throw new ProtocolError('plugin_not_found', 'no such descriptor');
      },
    }),
  ).picker;
  await other.open({ trackId: 'trk_a' });
  await other.choose(SURGE);
  await other.confirm();
  const otherState = find(render(other), byAttr('data-testid', 'picker-state'));
  assert.ok(text(otherState).includes('The plugin was not found'), text(otherState));
  assert.equal(text(find(otherState, (el) => el.tag === 'small')), 'Code plugin_not_found');
  // A registry that cannot be read: its line and Try again, no Back to list.
  const unreadable = controller(fakeClient({})).picker;
  await unreadable.open({ trackId: 'trk_a' });
  const broken = find(render(unreadable), byAttr('data-testid', 'picker-state'));
  assert.equal(broken.attrs.role, 'alert');
  assert.equal(text(find(broken, (el) => el.tag === 'b')), 'The plugin list could not be read');
  assert.equal(findAll(broken, byAttr('data-testid', 'picker-retry')).length, 1);
  assert.equal(findAll(broken, byAttr('data-testid', 'picker-back')).length, 0);
});

test('the replace head names the plugin it replaces; Chinese text is the catalog\'s', async () => {
  const { picker } = controller(fakeClient({ 'plugin.registry': registry(TEST_PLUGIN) }));
  await picker.open({ trackId: 'trk_a' }, { replace: { slotId: 'slt_1' } });
  assert.equal(text(find(render(picker), byClass('ph'))), 'Replace Comp on Vox · slot 1');
  await picker.open({ busId: 'bus_1' });
  assert.equal(text(find(render(picker), byClass('ph'))), 'Insert on Bus 1 · slot 1');
  await picker.open({ trackId: 'trk_a' });
  const zh = render(picker, { locale: 'zh-Hant' });
  assert.equal(text(find(zh, byClass('ph'))), '插入效果到 Vox · 第 3 格');
});

// The insert slot that explains itself (m5c-ui-inserts; UI redesign 3.4,
// 11.1 "Inserts and the plugin picker" D6, D9, D10; the mix-ai mockup's
// inserts-a and inserts-states). slotWords turns engine.status plugins[]
// into words; a strip's loaded slot is inserts-a's .slot with the dot (.pw,
// bypass), the name (.n) and the invisible .slot-open (as the send slot), no
// hover buttons; its menu is inserts-a's loaded-slot menu, each item present
// only with its command or methods; a missing or not-allowed slot shows the
// warn icon, the name and the word, the sentence in its description, and its
// menu is state 5 or 6 of inserts-states. The Inspector's .islot is the
// same slot with the mockup's e (m5c-ui-channel-inspector (h)) and shows the
// word, not the code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';

import { translator } from '../../src/renderer/i18n/t';
import { allowState, insertMenuItems, slotWords, stateMenuItems } from '../../src/renderer/mixer/inserts';
import { InsertMenuView, InsertStateMenuView } from '../../src/renderer/mixer/InsertMenu';
import { InsertRack, InspectorInserts, pickerAt, samePath } from '../../src/renderer/mixer/InsertSlot';
import { InsertsContext, type InsertsHost } from '../../src/renderer/mixer/inserts-context';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { PluginSlotEntity, TrackEntity } from '../../src/renderer/model/document';
import { parseEngineStatus, type EngineStatus } from '../../src/renderer/model/engine-status';
import type { SessionClient } from '../../src/renderer/model/session-client';
import type { GhostView } from '../../src/renderer/plans/ghost-context';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { byAttr, byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { snapshotOf, track } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
// inserts-a's loaded-slot menu and missing slot; inserts-states' states 5 and 6.
const LOADED_MENU = find(parse(/已載入插槽的選單[^<]*<\/p>\s*(<div class="menu"[\s\S]*?<\/button>\s*<\/div>)\s*<p/.exec(HTML)![1]!), byClass('menu'));
const MISSING_SLOT = find(parse(/外掛沒載入時的插槽[^<]*<\/p>\s*<div[^>]*>(<div class="slot"[\s\S]*?<\/div>)<\/div>/.exec(HTML)![1]!), byClass('slot'));
const STATE_5 = find(parse(/5\. 插槽裡的外掛找不到[^<]*<\/p>(<div class="menu"[\s\S]*?<\/button><\/div>)/.exec(HTML)![1]!), byClass('menu'));
const STATE_6 = find(parse(/6\. 外掛還沒被允許[^<]*<\/p>(<div class="menu"[\s\S]*?<\/button><\/div>)/.exec(HTML)![1]!), byClass('menu'));

const en = translator('en');
const zh = translator('zh-Hant');

const statusOf = (plugins: ReadonlyArray<{ slotId: string; state: string; code?: string }>): EngineStatus =>
  parseEngineStatus({
    device: null,
    xruns: '0',
    plugins: plugins.map((p) => ({ slotId: p.slotId, trackId: 'trk_a', format: 'clap', uid: 'u', state: p.state, error: p.code ? { code: p.code, message: `engine: ${p.code}` } : null })),
  })!;

// ---- slotWords

test('slotWords: every code engine.status can give a slot, in words', () => {
  const table: ReadonlyArray<readonly [string, string | undefined, string | null, string | null]> = [
    // state, code -> kind, word (en)
    ['missing', 'plugin_not_approved', 'notAllowed', 'Locked'],
    ['missing', 'plugin_not_registered', 'missing', 'Missing'],
    ['missing', 'plugin_not_found', 'missing', 'Missing'],
    ['missing', 'plugin_load_failed', 'failed', 'Failed'],
    ['missing', 'no_plugin_host', 'failed', 'Failed'],
    ['missing', 'something_new', 'failed', 'Failed'],
    ['missing', undefined, 'failed', 'Failed'],
    ['missing', 'plugin_missing', 'loading', 'Loading'],
    ['running', 'state_missing', 'defaults', null],
  ];
  for (const [state, code, kind, word] of table) {
    const words = slotWords(statusOf([{ slotId: 'slt_1', state, code }]), 'slt_1');
    assert.equal(words?.kind, kind, `${state} ${code}`);
    assert.equal(words.word === null ? null : en(words.word), word, `${state} ${code}`);
    assert.equal(words.code, code ?? '', `${state} ${code}`);
  }
  assert.equal(slotWords(statusOf([{ slotId: 'slt_1', state: 'running' }]), 'slt_1'), null, 'a running slot needs no words');
  assert.equal(slotWords(statusOf([]), 'slt_1'), null, 'no row');
  assert.equal(slotWords(null, 'slt_1'), null, 'no status');
  // The bold lines and sentences of states 5 and 6, in English and as the mockup writes them.
  const missing = slotWords(statusOf([{ slotId: 's', state: 'missing', code: 'plugin_not_found' }]), 's')!;
  assert.equal(en(missing.line!), 'Not on this computer');
  assert.equal(en(missing.body!), 'The sound skips this slot. Its settings stay in the project: install the plugin again and it comes back.');
  assert.equal(zh(missing.line!), text(find(STATE_5, (el) => el.tag === 'b')));
  const notAllowed = slotWords(statusOf([{ slotId: 's', state: 'missing', code: 'plugin_not_approved' }]), 's')!;
  assert.equal(en(notAllowed.line!), 'Not allowed to load yet');
  assert.equal(en(notAllowed.body!), 'The project uses it, but you have not allowed it on this computer.');
  assert.equal(zh(notAllowed.line!), text(find(STATE_6, (el) => el.tag === 'b')));
  assert.equal(zh(missing.word!), text(find(MISSING_SLOT, byClass('v'))), 'the mockup\'s 找不到');
  const defaults = slotWords(statusOf([{ slotId: 's', state: 'running', code: 'state_missing' }]), 's')!;
  assert.equal(en(defaults.body!), 'Its saved settings were not found: it runs with its defaults.');
});

// ---- the menus' items

test('the loaded slot\'s menu: editor, bypass, a line, Replace, Remove, each only with its command or methods; the guard holds all but the editor', () => {
  const all = insertMenuItems({ bypass: false, editorOpen: false }, capabilitySelector(FULL), { guarded: false }, 'other');
  assert.deepEqual(all.map((i) => i.id), ['editor', 'bypass', 'replace', 'remove']);
  assert.deepEqual(all.map((i) => i.group), [0, 0, 1, 1]);
  assert.equal(en(all[0]!.label), 'Open editor');
  assert.equal(all[1]!.role, 'menuitemcheckbox');
  assert.equal(all[1]!.checked, false);
  assert.equal(insertMenuItems({ bypass: true, editorOpen: true }, capabilitySelector(FULL), { guarded: false }, 'other')[1]!.checked, true);
  assert.equal(en(insertMenuItems({ bypass: false, editorOpen: true }, capabilitySelector(FULL), { guarded: false }, 'other')[0]!.label), 'Close editor');
  const held = insertMenuItems({ bypass: false, editorOpen: false }, capabilitySelector(FULL), { guarded: true }, 'other');
  assert.deepEqual(held.map((i) => [i.id, i.disabled]), [['editor', false], ['bypass', true], ['replace', true], ['remove', true]]);
  const without = (methods: string[], commands: string[]) =>
    insertMenuItems({ bypass: false, editorOpen: false }, capabilitySelector({ ...FULL, methods: FULL.methods!.filter((m) => !methods.includes(m)), commands: FULL.commands!.filter((c) => !commands.includes(c)) }), { guarded: false }, 'other').map((i) => i.id);
  assert.deepEqual(without(['plugin.close_editor'], []), ['bypass', 'replace', 'remove']);
  assert.deepEqual(without([], ['plugin.set_bypass']), ['editor', 'replace', 'remove']);
  assert.deepEqual(without([], ['plugin.insert']), ['editor', 'bypass', 'remove']);
  assert.deepEqual(without([], ['plugin.remove']), ['editor', 'bypass']);
});

test('the state menus: Use another plugin, Allow (not allowed only, with a matching install and plugin.approve), Remove this slot', () => {
  const can = capabilitySelector(FULL);
  assert.deepEqual(stateMenuItems('missing', can, { guarded: false, allowable: true }).map((i) => i.id), ['another', 'removeSlot']);
  assert.deepEqual(stateMenuItems('failed', can, { guarded: false, allowable: true }).map((i) => i.id), ['another', 'removeSlot']);
  assert.deepEqual(stateMenuItems('notAllowed', can, { guarded: false, allowable: true }).map((i) => i.id), ['another', 'allow', 'removeSlot']);
  assert.deepEqual(stateMenuItems('notAllowed', can, { guarded: false, allowable: false }).map((i) => i.id), ['another', 'removeSlot'], 'no matching install');
  const noApprove = capabilitySelector({ ...FULL, methods: FULL.methods!.filter((m) => m !== 'plugin.approve') });
  assert.deepEqual(stateMenuItems('notAllowed', noApprove, { guarded: false, allowable: true }).map((i) => i.id), ['another', 'removeSlot']);
  const items = stateMenuItems('notAllowed', can, { guarded: true, allowable: true });
  assert.deepEqual(items.map((i) => [i.id, i.disabled]), [['another', true], ['allow', false], ['removeSlot', true]], 'an approval is no revision');
  assert.deepEqual(items.map((i) => en(i.label)), ['Use another plugin…', 'Allow…', 'Remove this slot']);
});

// ---- the menus' markup

const renderView = (node: ReactNode) => parse(renderToStaticMarkup(node));
const shape = (menu: Element) => elements(menu).map((el) => (el.tag === 'hr' ? 'hr' : el.tag === 'button' ? 'item' : classes(el)[0]));

test('the loaded slot\'s menu is inserts-a\'s: .mh "{plugin} · {owner}", the items with their hints, Remove on the error colour', () => {
  const items = insertMenuItems({ bypass: true, editorOpen: false }, capabilitySelector(FULL), { guarded: false }, 'other');
  const menu = find(renderView(<InsertMenuView t={zh} plugin="SIANN Test Plugin" owner="Vox Lead" items={items} guard={null} onChoose={() => undefined} />), byClass('menu'));
  assert.deepEqual(shape(menu), shape(LOADED_MENU));
  assert.equal(text(find(menu, byClass('mh'))), text(find(LOADED_MENU, byClass('mh'))));
  const mine = findAll(menu, (el) => el.tag === 'button');
  const theirs = findAll(LOADED_MENU, (el) => el.tag === 'button');
  assert.deepEqual(mine.map(text), theirs.map(text), 'the mockup\'s words and hints');
  assert.equal(mine[1]!.attrs.role, 'menuitemcheckbox');
  assert.equal(mine[1]!.attrs['aria-checked'], 'true');
  assert.ok(classes(mine[1]!).includes('chk'));
  assert.ok(classes(mine[3]!).includes('danger'));
  assert.deepEqual(mine.map((b) => b.attrs['data-testid']), ['insert-menu-editor', 'insert-menu-bypass', 'insert-menu-replace', 'insert-menu-remove']);
  const english = find(renderView(<InsertMenuView t={en} plugin="Comp" owner="Vox" items={items} guard={null} onChoose={() => undefined} />), byClass('menu'));
  assert.deepEqual(findAll(english, (el) => el.tag === 'button').map(text), ['Open editorDouble-click', 'BypassClick the dot', 'Replace plugin…', 'RemoveDelete']);
});

test('states 5 and 6: .mh "{plugin} · {owner} slot {n}", the bold line and the sentence, a line, then the actions', () => {
  const missing = slotWords(statusOf([{ slotId: 's', state: 'missing', code: 'plugin_not_found' }]), 's')!;
  const five = find(
    renderView(<InsertStateMenuView t={zh} plugin="LSP Compressor" owner="Bass" n={1} words={missing} items={stateMenuItems('missing', capabilitySelector(FULL), { guarded: false, allowable: false })} allowed={false} guard={null} onChoose={() => undefined} />),
    byClass('menu'),
  );
  assert.deepEqual(shape(five), shape(STATE_5).map((s) => (s === undefined ? 'about' : s)));
  assert.equal(text(find(five, byClass('mh'))), text(find(STATE_5, byClass('mh'))));
  assert.deepEqual(findAll(five, (el) => el.tag === 'button').map(text), findAll(STATE_5, (el) => el.tag === 'button').map(text));
  const about = find(five, byClass('about'));
  assert.equal(text(find(about, (el) => el.tag === 'b')), text(find(STATE_5, (el) => el.tag === 'b')));
  const notAllowed = slotWords(statusOf([{ slotId: 's', state: 'missing', code: 'plugin_not_approved' }]), 's')!;
  const six = find(
    renderView(<InsertStateMenuView t={en} plugin="TAL-Chorus-LX" owner="Keys" n={1} words={notAllowed} items={stateMenuItems('notAllowed', capabilitySelector(FULL), { guarded: false, allowable: true })} allowed={false} guard={null} onChoose={() => undefined} />),
    byClass('menu'),
  );
  assert.equal(text(find(six, byClass('mh'))), 'TAL-Chorus-LX · Keys slot 1');
  assert.equal(text(find(six, byClass('about'))), 'Not allowed to load yetThe project uses it, but you have not allowed it on this computer.');
  assert.deepEqual(findAll(six, (el) => el.tag === 'button').map((b) => b.attrs['data-testid']), ['insert-state-another', 'insert-state-allow', 'insert-state-removeSlot']);
  // After Allow: the line that it loads after a restart, and no Allow item.
  const allowed = find(
    renderView(<InsertStateMenuView t={en} plugin="TAL-Chorus-LX" owner="Keys" n={1} words={notAllowed} items={stateMenuItems('notAllowed', capabilitySelector(FULL), { guarded: false, allowable: false })} allowed guard={null} onChoose={() => undefined} />),
    byClass('menu'),
  );
  const done = find(allowed, byAttr('data-testid', 'insert-state-allowed'));
  assert.equal(text(done), 'Allowed. It loads after SIANN restarts.');
  assert.equal(done.attrs.role, 'status');
  assert.equal(findAll(allowed, byClass('about')).length, 0, 'the not-allowed sentence is no longer true');
  assert.ok(!text(allowed).includes('you have not allowed it'), text(allowed));
});

// ---- the slots

const pluginSlot = (id: string, name: string, bypass = false): PluginSlotEntity => ({ schema: 'siann.entity.plugin_slot.v1', id, trackId: 'trk_a', format: 'clap', uid: `org.${id}`, name, path: `/plugins/${id}.clap`, bypass });

function renderRack(slots: PluginSlotEntity[], status: EngineStatus | null, options: { caps?: Capabilities; inspector?: boolean; ring?: string } = {}): Element {
  const t: TrackEntity = { ...track('trk_a'), name: 'Vox', inserts: slots.map((s) => s.id) };
  const base = snapshotOf(['trk_a'], [t], [], []);
  const snap = { ...base, entities: { ...base.entities, ...Object.fromEntries(slots.map((s) => [`plugin_slot:${s.id}`, s])) } };
  const model = { getSnapshot: () => snap, select: (ref: string) => (snap.entities as Record<string, unknown>)[ref], subscribe: () => () => undefined };
  const client = { model, getState: () => ({ status: 'connected' }), subscribe: () => () => undefined } as unknown as SessionClient;
  const host = {
    actions: { editorOpen: () => false, subscribe: () => () => undefined, getVersion: () => 0 },
    picker: { open: async () => undefined },
    status: { getSnapshot: () => status, subscribe: () => () => undefined },
  } as unknown as InsertsHost;
  const view: GhostView = {
    ghosts: options.ring ? [{ kind: 'insert-bypass', step: 2, trackId: 'trk_a', slotId: options.ring, before: false, after: true }] : [],
    outline: null,
    pin: () => undefined,
  };
  return renderView(
    <CapabilitiesContext.Provider value={options.caps ?? FULL}>
      <InsertsContext.Provider value={host}>
        {options.inspector ? <InspectorInserts client={client} track={t} view={view} /> : <InsertRack client={client} owner={{ kind: 'track', id: 'trk_a', name: 'Vox', inserts: t.inserts }} view={view} />}
      </InsertsContext.Provider>
    </CapabilitiesContext.Provider>,
  );
}

test('a strip\'s loaded slot is inserts-a\'s: .slot.insert-slot > button.pw + span.n + button.slot-open; no hover buttons', () => {
  const rack = find(renderRack([pluginSlot('slt_1', 'Comp'), pluginSlot('slt_2', 'Gate', true)], statusOf([{ slotId: 'slt_1', state: 'running' }])), byClass('ins'));
  const [comp, gate] = findAll(rack, byClass('insert-slot'));
  assert.deepEqual(elements(comp!).map(sig), ['button.pw', 'span.n', 'button.slot-open']);
  assert.equal(findAll(rack, byClass('slot-btn')).length, 0, 'the old hover buttons are gone');
  assert.equal(text(find(comp!, byClass('n'))), 'Comp');
  const dot = find(comp!, byClass('pw'));
  assert.equal(dot.attrs['data-testid'], 'slot-bypass-slt_1');
  assert.equal(dot.attrs['aria-pressed'], 'false');
  assert.equal(dot.attrs['aria-label'], 'Bypass Comp');
  assert.ok(classes(gate!).includes('off'), 'bypassed: the mockup\'s .slot.off');
  assert.equal(find(gate!, byClass('pw')).attrs['aria-pressed'], 'true');
  const open = find(comp!, byClass('slot-open'));
  assert.equal(open.attrs['data-testid'], 'slot-open-slt_1');
  assert.equal(open.attrs['aria-haspopup'], 'menu');
  assert.ok((open.attrs['aria-label'] ?? '').includes('Comp'));
  assert.equal(comp!.attrs['data-testid'], 'slot-slt_1');
  assert.ok(!('data-editor' in comp!.attrs), 'no editor open');
});

test('the plan\'s dashed ring stays on the dot', () => {
  const rack = renderRack([pluginSlot('slt_1', 'Comp')], null, { ring: 'slt_1' });
  const dot = find(rack, byAttr('data-testid', 'slot-bypass-slt_1'));
  assert.ok(classes(dot).includes('ghost'));
  assert.equal(dot.attrs['data-ghost'], '2');
});

test('without plugin.set_bypass the dot is a mark, not a button', () => {
  const rack = renderRack([pluginSlot('slt_1', 'Comp')], null, { caps: { ...FULL, commands: FULL.commands!.filter((c) => c !== 'plugin.set_bypass') } });
  const slot = find(rack, byClass('insert-slot'));
  assert.deepEqual(elements(slot).map(sig), ['span.pw', 'span.n', 'button.slot-open']);
});

for (const [code, word, kind] of [
  ['plugin_not_found', 'Missing', 'missing'],
  ['plugin_not_approved', 'Locked', 'notAllowed'],
  ['plugin_load_failed', 'Failed', 'failed'],
] as const) {
  test(`a ${kind} slot: the warn icon, the name, the word ${word} (no code), the sentence as its description`, () => {
    const root = renderRack([pluginSlot('slt_1', 'LSP Compressor')], statusOf([{ slotId: 'slt_1', state: 'missing', code }]));
    const slot = find(root, byClass('insert-slot'));
    assert.ok(classes(slot).includes('missing'));
    assert.equal(slot.attrs['data-words'], kind);
    assert.deepEqual(elements(slot).filter((el) => !('hidden' in el.attrs)).map(sig), ['svg.i.s', 'span.n', 'span.v', 'button.slot-open']);
    assert.deepEqual(elements(MISSING_SLOT).map((el) => el.tag), ['svg', 'span', 'span'], 'the mockup\'s icon, name and word');
    assert.equal(text(find(slot, byClass('v'))), word);
    assert.ok(!text(slot).includes(code), 'no code');
    const open = find(slot, byClass('slot-open'));
    const described = find(root, byAttr('id', open.attrs['aria-describedby']!));
    assert.ok(text(described).length > 20, text(described));
    assert.ok((slot.attrs.title ?? '').startsWith('LSP Compressor · '), slot.attrs.title);
    assert.ok(!(slot.attrs.title ?? '').includes(code));
  });
}

test('a running slot whose state was not found says so in its tooltip only', () => {
  const slot = find(renderRack([pluginSlot('slt_1', 'Comp')], statusOf([{ slotId: 'slt_1', state: 'running', code: 'state_missing' }])), byClass('insert-slot'));
  assert.deepEqual(elements(slot).map(sig), ['button.pw', 'span.n', 'button.slot-open']);
  assert.equal(slot.attrs.title, 'Comp · Its saved settings were not found: it runs with its defaults.');
});

test('the Inspector\'s .islot is the dot, the name, the opener and the e, no Remove, and shows the word, not the code', () => {
  const root = renderRack([pluginSlot('slt_1', 'Comp'), pluginSlot('slt_2', 'Gate')], statusOf([{ slotId: 'slt_2', state: 'missing', code: 'plugin_not_approved' }]), { inspector: true });
  const [comp, gate] = findAll(root, (el) => classes(el).includes('islot') && !classes(el).includes('empty'));
  assert.equal(findAll(root, (el) => classes(el).includes('islot') && classes(el).includes('empty')).length, 0, 'no empty slot');
  assert.deepEqual(elements(comp!).map(sig), ['button.pw', 'span.islot-name', 'button.slot-open', 'em']);
  assert.deepEqual(findAll(comp!, (el) => el.tag === 'button').map((b) => b.attrs['data-testid']), ['islot-bypass-slt_1', 'islot-open-slt_1', 'islot-edit-slt_1']);
  assert.equal(text(find(gate!, byClass('islot-state'))), 'Locked');
  assert.ok(!text(gate!).includes('plugin_not_approved'));
});

test('Allow… finds the slot\'s install by its path, whatever the separators, without case on a Windows drive only', () => {
  assert.equal(samePath('C:\\Plugins\\Surge XT.clap', 'c:/plugins/Surge XT.clap'), true);
  assert.equal(samePath('/plugins/Surge XT.clap', '/plugins/Surge XT.clap'), true);
  assert.equal(samePath('/plugins/Surge XT.clap', '/Plugins/surge xt.clap'), false);
  assert.equal(samePath('C:/Plugins/A.clap', 'C:/Plugins/B.clap'), false);
});

// ---- Allow… in every slot of the install (D10)

test('allowState: the allowed line and Allow… come from the registry\'s approved flag, so every slot of the install agrees', () => {
  const install = { format: 'clap', uid: 'org.siann.test-plugin', name: 'SIANN Test Plugin', path: '/plugins/SIANN Test Plugin.clap', approved: false };
  assert.deepEqual(allowState(null), { allowable: false, allowed: false }, 'no matching install: neither');
  assert.deepEqual(allowState(install), { allowable: true, allowed: false }, 'not allowed yet: Allow…');
  // Allowed from another slot, the Channel zone's strip, or before a reload: the line, no Allow….
  assert.deepEqual(allowState({ ...install, approved: true }), { allowable: false, allowed: true });
});

// ---- Chinese text is at least 11 px (11.2, D12)

test('shell.css sets the module\'s 10 px text to --fs-small (11 px) under :lang(zh): the slot\'s word, .islot-state and the picker\'s small lines', () => {
  const css = fs.readFileSync(path.join(ROOT, 'app', 'renderer', 'shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((x) => x.trim().replace(/\s+/g, ' ')), body: m[2]! }));
  const zh = (selector: string) => rules.some((r) => r.selectors.includes(`:lang(zh) ${selector}`) && /font-size:\s*var\(--fs-small\)/.test(r.body));
  for (const selector of ['.slot.insert-slot > .v', '.islot-state', '.picker .pk-state small', '.picker .need', '.picker > .pf', '.insert-menu .mi small']) {
    assert.ok(zh(selector), `:lang(zh) ${selector} { font-size: var(--fs-small) }`);
  }
});

// D1: the picker opens at the slot that asked for it, at the slot's right
// edge and top (usePopup keeps it inside the window). Two slots give two
// places, so a constant or the slot's left edge fails.
test('pickerAt: the slot\'s right edge and its top', () => {
  const slot = (left: number, top: number, width: number, height: number) =>
    ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) }) as unknown as Parameters<typeof pickerAt>[0];
  assert.deepEqual(pickerAt(slot(120, 640, 78, 18)), { x: 198, y: 640 });
  assert.deepEqual(pickerAt(slot(8, 96.5, 229, 22)), { x: 237, y: 96.5 });
});

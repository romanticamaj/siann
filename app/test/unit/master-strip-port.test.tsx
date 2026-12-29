// The master's M, insert rack and e (m6c-ui-master-channel; UI redesign 3.4,
// 3.0, 10.11, 28): the parts strip-master-mute, -inserts, -edit and -buttons
// ported from the old mockup's master (mockup.html, lines 199-208), inside
// the M5c strip layout. The expectations come from the mockup's own markup
// (support/mockup.ts), the capability fixtures and the spec's words, not from
// the code under test:
//
// - the master's rows in the mockup's order and classes: .ins (the Inserts
//   rack, data-part-of="inserts", a .slot per master slot and the .slot.empty
//   "+"), the loudness .panrow, .btns[data-part-of=buttons] holding M
//   (.msr.m, data-part-of=mute) then e (.msr.e, data-part-of=edit), as
//   buttons where the mockup has spans (as on the track strips), .fad,
//   .readout, the automation .btns, .nametag;
// - M lit (.on, aria-pressed) from master:master's mute; e from the lit prop;
//   a press of M is one command.execute of master.set_mute with the flipped
//   committed value;
// - without features.masterMute or the command master.set_mute, no M and an
//   empty hidden box in its place; without features.masterInserts (or
//   without plugins) no rack: the empty box while the Inserts rack shows;
//   e present in every case (it needs no engine method).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Mixer } from '../../src/renderer/mixer/Mixer';
import { toggleMasterMute } from '../../src/renderer/mixer/Strip';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { MasterEntity, PluginSlotEntity, TrackEntity } from '../../src/renderer/model/document';
import type { GestureController } from '../../src/renderer/model/gesture-controller';
import type { MeterLegend } from '../../src/renderer/model/meter-frames';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { RealtimeClient } from '../../src/renderer/model/realtime-client';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { AutomationContext } from '../../src/renderer/shell/automation-context';
import { automationHost } from './support/automation-host';
import { recordHost } from './support/record-host';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, text, type Element } from './support/mockup';
import { snapshotOf, track } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as Capabilities;
const FULL = read('capabilities-full.json');
const NO_MUTE = read('capabilities-no-master-mute.json');
const NO_INSERTS = read('capabilities-no-master-inserts.json');
const NO_PLUGINS = read('capabilities-no-plugins.json');
const MOCKUP = loadMockup('en');
const mockupMaster = () => find(parse(MOCKUP.master), byClass('strip'));
const LEGEND: MeterLegend = { epoch: '1', entities: ['master', 'track:trk_a'] };

interface Call {
  readonly commands: readonly Record<string, unknown>[];
  readonly revision: string | undefined;
}

function fakeClient(snap: Snapshot, calls: Call[] = []) {
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return {
    model,
    getState: () => ({ status: 'connected', legend: LEGEND }),
    subscribe: () => () => undefined,
    execute: async (commands: readonly Record<string, unknown>[], revision?: string) => {
      calls.push({ commands, revision });
    },
  } as unknown as SessionClient;
}

const gestures = {} as unknown as GestureController;
const realtime = { subscribe: () => () => undefined } as unknown as RealtimeClient;

const masterSlot = (id: string, name: string, bypass = false): PluginSlotEntity => ({ schema: 'siann.entity.plugin_slot.v1', id, master: true, format: 'clap', uid: `org.test.${id}`, name, path: `/plugins/${id}.clap`, bypass });

function session(master: Partial<MasterEntity> | null, slots: readonly PluginSlotEntity[] = []): Snapshot {
  const kick: TrackEntity = { ...track('trk_a'), name: 'Kick' };
  const base = snapshotOf(['trk_a'], [kick], [], []);
  const entities = { ...base.entities };
  for (const s of slots) entities[`plugin_slot:${s.id}`] = s;
  const entity = master === null ? null : ({ schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: 0, ...master } as MasterEntity);
  if (entity) entities['master:master'] = entity;
  return { ...base, entities, pluginSlots: [...slots], master: entity } as Snapshot;
}

interface Options {
  readonly caps?: Capabilities;
  readonly racks?: readonly ('routing' | 'inserts' | 'sends')[];
  readonly lit?: boolean;
}

function render(snap: Snapshot, options: Options = {}): Element {
  const caps = options.caps ?? FULL;
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
      <RecordContext.Provider value={recordHost(snap, caps)}>
        <AutomationContext.Provider value={automationHost(snap, caps)}>
          <Mixer client={fakeClient(snap)} gestures={gestures} realtime={realtime} racks={options.racks ? { shown: options.racks } : undefined} masterEditLit={options.lit ?? false} onEditMaster={() => undefined} onEditChannel={() => undefined} />
        </AutomationContext.Provider>
      </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  return find(parse(renderToStaticMarkup(node)), byAttr('data-testid', 'mixer-strip-master'));
}

// The mockup's spans are the app's buttons (as on the track strips); the app's lit classes aside.
const shape = (el: Element) => `${el.tag === 'span' ? 'button' : el.tag}.${classes(el).filter((c) => c !== 'on').sort().join('.')}`;
const partOf = (root: Element, part: string) => findAll(root, byAttr('data-part-of', part));

function assertEmptyBox(el: Element, what: string): void {
  assert.deepEqual(el.children, [], `${what}: nothing in it`);
  assert.equal(el.attrs['aria-hidden'], 'true', `${what}: aria-hidden`);
  for (const name of ['role', 'tabindex', 'data-part', 'data-part-of', 'data-part-item', 'data-testid']) assert.ok(!(name in el.attrs), `${what}: no ${name}`);
}

test('the master has the mockup\'s rows: the rack, the loudness row, M and e in the buttons row, the fader area, the readout, R and W, the name', () => {
  const master = render(session(null));
  const mockup = mockupMaster();
  assert.deepEqual(elements(master).map(sig), elements(mockup).map(sig));
  assert.deepEqual(elements(master).map(sig), ['div.ins', 'div.panrow', 'div.btns', 'div.fad', 'div.readout', 'div.btns', 'div.nametag']);
  const [, , buttons] = elements(master);
  const mButtons = find(mockup, byAttr('data-part', 'strip-master-buttons'));
  assert.equal(buttons!.attrs['data-part-of'], 'buttons');
  assert.ok(!('aria-hidden' in buttons!.attrs), 'the row holds controls');
  assert.deepEqual(elements(buttons!).map(shape), elements(mButtons).map(shape));
  const [m, e] = elements(buttons!);
  assert.equal(m!.tag, 'button');
  assert.equal(m!.attrs['data-part-of'], 'mute');
  assert.equal(m!.attrs['data-testid'], 'strip-master-mute');
  assert.equal(m!.attrs['aria-label'], 'Master mute');
  assert.equal(text(m!), 'M');
  assert.equal(e!.tag, 'button');
  assert.equal(e!.attrs['data-part-of'], 'edit');
  assert.equal(e!.attrs['data-testid'], 'strip-master-edit');
  assert.equal(e!.attrs['aria-label'], 'Master channel settings');
  assert.equal(text(e!), 'e');
  // The mockup's two spans carry their own ids.
  assert.deepEqual(elements(mButtons).map((el) => el.attrs['data-part']), ['strip-master-mute', 'strip-master-edit']);
});

test('the Inserts rack is the track strips\' rack on the master\'s slots: a .slot per slot in its order, then the empty "+"', () => {
  const master = render(session({ inserts: ['slt_lim'] }, [masterSlot('slt_lim', 'Limiter')]));
  const [ins] = elements(master);
  const mIns = find(mockupMaster(), byAttr('data-part', 'strip-master-inserts'));
  assert.equal(ins!.attrs['data-part-of'], 'inserts');
  assert.equal(ins!.attrs.role, 'group');
  assert.equal(ins!.attrs['aria-label'], 'Master inserts');
  // The mockup's .slot "Limiter" and .slot.empty "+".
  const slots = elements(ins!);
  assert.deepEqual(slots.map((el) => (classes(el).includes('empty') ? 'slot.empty' : classes(el).includes('slot') ? 'slot' : sig(el))), elements(mIns).map((el) => classes(el).join('.')));
  assert.equal(text(find(slots[0]!, byClass('n'))), text(elements(mIns)[0]!));
  assert.equal(text(slots[1]!), text(elements(mIns)[1]!));
  assert.equal(slots[1]!.attrs['aria-label'], 'Add insert to Master');
  assert.equal(slots[0]!.attrs['data-slot-id'], 'slt_lim');
  // While master:master is absent the rack is two empty slots.
  const none = elements(render(session(null)))[0]!;
  assert.deepEqual(elements(none).map((el) => classes(el).join('.')), ['slot.empty', 'slot.empty']);
});

test('M is lit by master:master\'s mute and shows the committed value; e is lit by its prop', () => {
  for (const [mute, lit] of [[false, false], [true, true], [true, false], [false, true]] as const) {
    const master = render(session(mute ? { mute: true } : null), { lit });
    const m = find(master, byAttr('data-part-of', 'mute'));
    const e = find(master, byAttr('data-part-of', 'edit'));
    assert.deepEqual(classes(m).sort(), ['m', 'msr', ...(mute ? ['on'] : [])].sort());
    assert.equal(m.attrs['aria-pressed'], String(mute));
    assert.deepEqual(classes(e).sort(), ['e', 'msr', ...(lit ? ['on'] : [])].sort());
    assert.equal(e.attrs['aria-pressed'], String(lit));
    assert.ok(!classes(master).includes('muted') || mute);
  }
});

test('a press of M is one command.execute of master.set_mute, the committed value flipped, at the current revision', async () => {
  const calls: Call[] = [];
  await toggleMasterMute(fakeClient(session(null), calls));
  const muted = session({ mute: true });
  await toggleMasterMute(fakeClient(muted, calls));
  assert.deepEqual(calls, [
    { commands: [{ op: 'master.set_mute', muted: true }], revision: 'r7' },
    { commands: [{ op: 'master.set_mute', muted: false }], revision: 'r7' },
  ]);
});

test('without features.masterMute or master.set_mute: no M, an empty box in its place; e stays', () => {
  const withoutCommand: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'master.set_mute') };
  for (const caps of [NO_MUTE, withoutCommand]) {
    const master = render(session({ mute: true }), { caps });
    assert.equal(partOf(master, 'mute').length, 0);
    const buttons = find(master, byAttr('data-part-of', 'buttons'));
    const [box, e] = elements(buttons);
    assert.equal(sig(box!), 'span.msr-box');
    assertEmptyBox(box!, 'M\'s box');
    assert.equal(e!.attrs['data-part-of'], 'edit');
    // The rack is unaffected.
    assert.equal(partOf(master, 'inserts').length, 1);
  }
});

test('without features.masterInserts the master\'s Inserts box is empty while the rack shows; without plugins there is no rack row; e stays', () => {
  const master = render(session({ inserts: ['slt_lim'] }, [masterSlot('slt_lim', 'Limiter')]), { caps: NO_INSERTS });
  assert.equal(partOf(master, 'inserts').length, 0);
  const [ins] = elements(master);
  assert.equal(sig(ins!), 'div.ins');
  assert.equal(ins!.attrs['data-rack'], 'inserts');
  assertEmptyBox({ ...ins!, attrs: Object.fromEntries(Object.entries(ins!.attrs).filter(([k]) => k !== 'data-rack')) }, 'the Inserts box');
  assert.equal(partOf(master, 'edit').length, 1);
  assert.equal(partOf(master, 'mute').length, 1);
  // No plugins: the Inserts rack cannot show anywhere, so no rack row (m5c-ui-mixconsole).
  const bare = render(session(null), { caps: NO_PLUGINS });
  assert.equal(partOf(bare, 'inserts').length, 0);
  assert.equal(findAll(bare, byClass('ins')).length, 0);
  assert.equal(bare.attrs['data-racks'], '0');
  assert.equal(partOf(bare, 'edit').length, 1);
});

test('Routing and Sends stay empty boxes on the master; Inserts holds the rack between them', () => {
  const master = render(session(null), { racks: ['routing', 'sends'] });
  const racks = findAll(master, byClass('ins'));
  assert.equal(racks.length, 2);
  for (const box of racks) assert.equal(box.children.length, 0);
  const mixed = render(session(null), { racks: ['inserts', 'sends'] });
  const [inserts, sends] = findAll(mixed, byClass('ins'));
  assert.equal(inserts!.attrs['data-part-of'], 'inserts');
  assert.equal(sends!.children.length, 0);
  assert.equal(sends!.attrs['aria-hidden'], 'true');
});

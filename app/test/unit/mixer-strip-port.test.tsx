// The MixConsole strips of the accepted design (m5c-ui-mixconsole; UI redesign
// 3.4, 11.1 "MixConsole strips"; the mix-ai mockup's mixconsole-a). The
// expectations come from the UX review's mockup, whose makeMixer() is run
// here on its own data, and from the spec, not from the code under test:
//
// - up to two racks on a strip, in the fixed order Routing, Inserts, Sends
//   (the mockup's .rack is the app's .ins, the box the shared rules draw);
//   a bus strip's Sends, the master's racks and a ghost strip's racks are
//   empty boxes; with none lit there is no rack row at all;
// - the selected track's strip carries .sel, and its name tag is the
//   mockup's button, pressed (aria-pressed; aria-selected is no state of a
//   group): a press on the tag or the strip's blank area selects with the
//   track list's modifiers, Enter or Space on the focused tag too, a press
//   on a control, a slot, the fader or the knob does not;
// - the master stands outside the scroller, the last strip in DOM order;
// - a gain step's badge is placed in the fader area, beside the fader;
// - the rack switches are the mockup's .seglab and .seg, aria-pressed each.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { installLocaleStore, localeStore } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { Mixer } from '../../src/renderer/mixer/Mixer';
import { BusSelection } from '../../src/renderer/mixer/bus-selection';
import { STRIP_CONTROLS, stripKeyMode, stripPressMode } from '../../src/renderer/mixer/strip-select';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { BusEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import type { GestureController } from '../../src/renderer/model/gesture-controller';
import type { MeterLegend } from '../../src/renderer/model/meter-frames';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { RealtimeClient } from '../../src/renderer/model/realtime-client';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { GhostContext, type GhostView } from '../../src/renderer/plans/ghost-context';
import type { Ghost } from '../../src/renderer/plans/ghosts';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import type { Rack } from '../../src/renderer/shell/layout';
import { RackSwitches } from '../../src/renderer/shell/RackSwitches';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { AutomationContext } from '../../src/renderer/shell/automation-context';
import { automationHost } from './support/automation-host';
import { recordHost } from './support/record-host';
import { byAttr, byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { track } from './support/timeline';
import { bus, busSnapshot, send } from './support/buses';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;

// ---- the mix-ai mockup's makeMixer(), run on its own mixconsole-a data.

const MIX_AI = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');

interface MixAiChannel {
  readonly n: string;
  readonly type: 'track' | 'bus' | 'master';
}
interface MixAiConfig {
  sel?: number;
  addBus?: boolean;
  racks: string[];
  rackSeg?: string;
  ch: MixAiChannel[];
}

const mixAi = (() => {
  const script = MIX_AI.slice(MIX_AI.indexOf('const $=(s,r=document)'));
  const helpers = script.slice(0, script.indexOf('makeMixer($(\'#mx\')'));
  const call = /makeMixer\(\$\('#mx'\),(\{[\s\S]*?\]\})\);/.exec(script);
  assert.ok(call, 'mixconsole-a\'s makeMixer call');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('document', `${helpers}\nreturn { makeMixer, config: () => (${call[1]}) };`)({ querySelector: () => null, querySelectorAll: () => [] }) as {
    makeMixer(root: { innerHTML: string; addEventListener(): void; scrollLeft?: number }, cfg: MixAiConfig): unknown;
    config(): MixAiConfig;
  };
})();

// mixconsole-a's strips with these racks lit (no switch row: rackSeg left out).
function mockupMixer(racks: string[]): Element {
  const root = { innerHTML: '', addEventListener: () => undefined };
  mixAi.makeMixer(root, { ...mixAi.config(), racks, rackSeg: undefined });
  return parse(root.innerHTML);
}
const mockupStrips = (racks: string[]) => findAll(mockupMixer(racks), byClass('strip'));
const mockupOf = (racks: string[], type: MixAiChannel['type']) => mockupStrips(racks)[mixAi.config().ch.findIndex((c) => c.type === type)]!;

// The mockup's .rack is the shared .ins; its name tag is a button where the
// app's is the shared div (a press on it selects through the strip).
const asApp = (s: string) => s.replace(/^div\.rack$/, 'div.ins').replace(/^button\.nametag$/, 'div.nametag');

// ---- the app's Mixer.

function fakeClient(snap: Snapshot, legend: MeterLegend) {
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return { model, getState: () => ({ status: 'connected', legend }), subscribe: () => () => undefined, execute: async () => undefined } as unknown as SessionClient;
}
const gestures = {} as unknown as GestureController;
const realtime = { subscribe: () => () => undefined } as unknown as RealtimeClient;

interface Options {
  racks?: readonly Rack[];
  selected?: readonly string[];
  ghosts?: readonly Ghost[];
  caps?: Capabilities | null;
  locale?: Locale;
}

function render(tracks: TrackEntity[], buses: BusEntity[], sends: SendEntity[], options: Options = {}): Element {
  const snap = busSnapshot(buses, sends, tracks);
  const caps = options.caps === undefined ? FULL : options.caps;
  const legend: MeterLegend = { epoch: '1', entities: ['master', ...tracks.map((t) => `track:${t.id}`), ...buses.map((b) => `bus:${b.id}`)] };
  const view: GhostView = { ghosts: options.ghosts ?? [], outline: null, pin: () => undefined };
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
      <RecordContext.Provider value={recordHost(snap, caps)}>
        <GhostContext.Provider value={view}>
          <AutomationContext.Provider value={automationHost(snap, caps)}>
            <Mixer
              client={fakeClient(snap, legend)}
              gestures={gestures}
              realtime={realtime}
              racks={options.racks === undefined ? undefined : { shown: options.racks }}
              selectedTrackIds={options.selected ?? []}
              selectedTrackId={options.selected?.[0] ?? null}
              busSelection={new BusSelection()}
              onSelectTrack={() => undefined}
            />
          </AutomationContext.Provider>
        </GhostContext.Provider>
      </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  const before = localeStore();
  if (options.locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => options.locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(node));
  } finally {
    installLocaleStore(before);
  }
}

const kick = (): TrackEntity => ({ ...track('trk_a'), name: 'Kick' });
const snare = (): TrackEntity => ({ ...track('trk_b'), name: 'Snare' });
const verb = (): BusEntity => bus('bus_v', 'Verb');
const strips = (root: Element) => findAll(root, byClass('strip'));
const stripById = (root: Element, testId: string) => find(root, byAttr('data-testid', testId));
const racksOf = (strip: Element) => elements(strip).filter((el) => classes(el).includes('ins'));

function assertEmptyBox(el: Element, what: string): void {
  assert.deepEqual(el.children, [], `${what}: nothing in it`);
  assert.equal(el.attrs['aria-hidden'], 'true', `${what}: aria-hidden`);
  for (const name of ['role', 'tabindex', 'data-part', 'data-part-of', 'data-part-item', 'data-testid']) assert.ok(!(name in el.attrs), `${what}: no ${name}`);
}

// ---- racks

test('a track strip holds two racks in the fixed order, its rows as makeMixer() draws them', () => {
  for (const pressed of [['inserts', 'sends'], ['sends', 'inserts']] as const) {
    const app = stripById(render([kick(), snare()], [verb()], [], { racks: pressed }), 'mixer-strip-trk_a');
    const mockup = mockupOf(['inserts', 'sends'], 'track');
    assert.deepEqual(elements(app).map(sig), elements(mockup).map(sig).map(asApp), `pressed ${pressed.join(', ')}`);
    const [inserts, sends] = racksOf(app);
    assert.equal(inserts!.attrs['data-part-of'], 'inserts', 'Inserts first');
    assert.equal(sends!.attrs['aria-label'], 'Kick sends', 'Sends second');
    // Two slots in each, as the mockup's two-slot racks (Kick has neither an insert nor a send).
    const [mIns, mSends] = elements(mockup).filter((el) => classes(el).includes('rack'));
    assert.equal(findAll(inserts!, byClass('slot')).length, findAll(mIns!, byClass('slot')).length);
    assert.equal(findAll(sends!, byClass('slot')).length, findAll(mSends!, byClass('slot')).length);
    assert.equal(app.attrs['data-racks'], '2');
  }
  // Routing comes before both, whatever the press order.
  const app = stripById(render([kick()], [verb()], [], { racks: ['sends', 'routing'] }), 'mixer-strip-trk_a');
  const [routing, sends] = racksOf(app);
  assert.equal(routing!.attrs['aria-label'], 'Kick routing');
  assert.equal(sends!.attrs['aria-label'], 'Kick sends');
  const mockup = mockupOf(['routing', 'sends'], 'track');
  assert.deepEqual(elements(app).map(sig), elements(mockup).map(sig).map(asApp));
});

test('a bus strip\'s Sends, the master\'s Sends and a ghost strip\'s racks are empty boxes that keep the rows aligned', () => {
  const ghosts: Ghost[] = [{ kind: 'track-add', step: 1, trackId: 'trk_new', name: 'Pad', channels: 2, key: 'ghost' }];
  const root = render([kick()], [verb()], [], { racks: ['inserts', 'sends'], ghosts });
  // The bus: its insert rack, then the empty box of Sends (a send goes from a track), as makeMixer() draws it.
  const busStrip = stripById(root, 'mixer-strip-bus-bus_v');
  const mBus = mockupOf(['inserts', 'sends'], 'bus');
  assert.deepEqual(elements(busStrip).map(sig).filter((s) => s.includes('ins')), elements(mBus).map(sig).filter((s) => s === 'div.rack').map(asApp));
  const [busInserts, busSends] = racksOf(busStrip);
  assert.equal(busInserts!.attrs['data-part-of'], 'inserts');
  assertEmptyBox(busSends!, 'the bus\'s Sends');
  assert.equal(elements(find(mBus, (el) => classes(el).includes('rack') && el !== elements(mBus)[0])).length, 0, 'the mockup\'s bus Sends rack is empty too');
  // The master: its insert rack (m6c-ui-master-channel), then the empty box of Sends; two racks as the mockup's master.
  const master = stripById(root, 'mixer-strip-master');
  const mMaster = mockupOf(['inserts', 'sends'], 'master');
  assert.equal(racksOf(master).length, 2);
  assert.equal(elements(mMaster).filter((el) => classes(el).includes('rack')).length, 2);
  const [masterInserts, masterSends] = racksOf(master);
  assert.equal(masterInserts!.attrs['data-part-of'], 'inserts');
  assertEmptyBox(masterSends!, 'the master\'s Sends');
  // A proposed track: both racks empty, no role or data-part; the first keeps the old mockup's
  // data-part-of (strip-ghost-inserts, the part id the fidelity check finds).
  const ghost = find(root, byAttr('data-part-key', 'ghost'));
  assert.equal(racksOf(ghost).length, 2);
  const [first, second] = racksOf(ghost);
  assert.equal(first!.attrs['data-part-of'], 'inserts');
  assertEmptyBox({ ...first!, attrs: Object.fromEntries(Object.entries(first!.attrs).filter(([k]) => k !== 'data-part-of')) }, 'the ghost\'s rack 1');
  assertEmptyBox(second!, 'the ghost\'s rack 2');
  // The id is the Inserts box's alone: with Routing and Sends lit no box of the ghost carries it.
  const other = find(render([kick()], [verb()], [], { racks: ['routing', 'sends'], ghosts }), byAttr('data-part-key', 'ghost'));
  assert.equal(racksOf(other).length, 2);
  for (const [i, box] of racksOf(other).entries()) assertEmptyBox(box, `the ghost's rack ${i + 1} without Inserts`);
  const late = racksOf(find(render([kick()], [verb()], [], { racks: ['routing', 'inserts'], ghosts }), byAttr('data-part-key', 'ghost')));
  assert.deepEqual(late.map((box) => box.attrs['data-part-of']), [undefined, 'inserts']);
  // Every strip has the same number of rack rows.
  assert.deepEqual([...new Set(strips(root).map((s) => s.attrs['data-racks']))], ['2']);
});

test('with no rack lit, or none the engine can show, there is no rack row and it takes no space', () => {
  const root = render([kick()], [verb()], [], { racks: [] });
  assert.equal(findAll(root, byClass('ins')).length, 0);
  assert.equal(findAll(mockupMixer([]), byClass('rack')).length, 0, 'the mockup draws none either');
  assert.deepEqual([...new Set(strips(root).map((s) => s.attrs['data-racks']))], ['0']);
  const app = stripById(root, 'mixer-strip-trk_a');
  assert.deepEqual(elements(app).map(sig), elements(mockupOf([], 'track')).map(sig).map(asApp));
  // Inserts lit on an engine without plugins, Sends on one without sends: nothing.
  const reduced: Capabilities = { ...FULL, features: { ...FULL.features, plugins: false, sends: false } };
  const bare = render([kick()], [verb()], [], { racks: ['inserts', 'sends'], caps: reduced });
  assert.equal(findAll(bare, byClass('ins')).length, 0);
  // One of the two left: one row on every strip.
  const one = render([kick()], [verb()], [], { racks: ['inserts', 'sends'], caps: { ...FULL, features: { ...FULL.features, sends: false } } });
  assert.deepEqual([...new Set(strips(one).map((s) => s.attrs['data-racks']))], ['1']);
  assert.equal(racksOf(stripById(one, 'mixer-strip-trk_a'))[0]!.attrs['data-part-of'], 'inserts');
});

test('the default is Inserts alone: one rack row', () => {
  const root = render([kick()], [], []);
  const app = stripById(root, 'mixer-strip-trk_a');
  assert.equal(racksOf(app).length, 1);
  assert.equal(racksOf(app)[0]!.attrs['data-part-of'], 'inserts');
});

// ---- selection

test('the selected tracks\' strips carry .sel and their name tag is a pressed button; no group carries aria-selected', () => {
  const root = render([kick(), snare()], [verb()], [], { selected: ['trk_b'] });
  const [a, b] = [stripById(root, 'mixer-strip-trk_a'), stripById(root, 'mixer-strip-trk_b')];
  const tag = (strip: Element) => find(strip, byClass('nametag'));
  assert.ok(!classes(a).includes('sel'));
  assert.ok(classes(b).includes('sel'));
  // The mockup's button.nametag: focusable, named by the track, pressed when selected.
  for (const [strip, pressed] of [[a, 'false'], [b, 'true']] as const) {
    assert.equal(tag(strip).attrs.role, 'button');
    assert.equal(tag(strip).attrs.tabindex, '0');
    assert.equal(tag(strip).attrs['aria-pressed'], pressed);
  }
  const both = render([kick(), snare()], [], [], { selected: ['trk_a', 'trk_b'] });
  for (const id of ['trk_a', 'trk_b']) assert.equal(tag(stripById(both, `mixer-strip-${id}`)).attrs['aria-pressed'], 'true', id);
  // aria-selected is a state of option, row, tab and gridcell, not of a group (WAI-ARIA 1.2).
  for (const strip of strips(root)) {
    assert.equal(strip.attrs.role, 'group');
    assert.ok(!('aria-selected' in strip.attrs), strip.attrs['data-testid']);
  }
  // The master is not selectable: its tag is no button.
  const master = tag(stripById(root, 'mixer-strip-master'));
  assert.ok(!('role' in master.attrs) && !('tabindex' in master.attrs) && !('aria-pressed' in master.attrs));
});

test('Enter or Space on the focused name tag selects with the modifier\'s mode; another key, or a key in a field inside the tag, does not', () => {
  const tag = {};
  const key = (k: string, mods: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}, target: unknown = tag) =>
    stripKeyMode({ key: k, target, currentTarget: tag, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  for (const k of ['Enter', ' ']) {
    assert.equal(key(k), 'replace', k);
    assert.equal(key(k, { ctrlKey: true }), 'toggle', k);
    assert.equal(key(k, { metaKey: true }), 'toggle', k);
    assert.equal(key(k, { shiftKey: true }), 'range', k);
  }
  for (const k of ['a', 'Tab', 'Escape', 'ArrowLeft', 'F2']) assert.equal(key(k), null, k);
  // The bus's rename field sits inside the tag: its Enter is its own.
  assert.equal(key('Enter', {}, {}), null);
});

// A minimal Element.closest() over the parsed markup, for the selector list
// the strip's press handler uses (tags, classes, [attr="value"]).
function withParents(root: Element): Map<Element, Element | null> {
  const parents = new Map<Element, Element | null>([[root, null]]);
  const walk = (el: Element) => {
    for (const child of elements(el)) {
      parents.set(child, el);
      walk(child);
    }
  };
  walk(root);
  return parents;
}
function matches(el: Element, selector: string): boolean {
  const re = /^([a-z][\w-]*)?((?:\.[\w-]+)*)((?:\[[\w-]+="[^"]*"\])*)(?::not\(\.([\w-]+)\))?$/;
  const m = re.exec(selector.trim());
  assert.ok(m, `selector ${selector}`);
  if (m[4] && classes(el).includes(m[4])) return false;
  if (m[1] && el.tag !== m[1]) return false;
  for (const cls of (m[2] ?? '').split('.').filter(Boolean)) if (!classes(el).includes(cls)) return false;
  for (const a of (m[3] ?? '').matchAll(/\[([\w-]+)="([^"]*)"\]/g)) if (el.attrs[a[1]!] !== a[2]) return false;
  return true;
}
function target(el: Element, parents: Map<Element, Element | null>) {
  return {
    closest: (list: string) => {
      for (let at: Element | null = el; at && at.tag !== '#root'; at = parents.get(at) ?? null) if (list.split(',').some((s) => matches(at!, s))) return at;
      return null;
    },
  };
}

test('a press on the name tag or the strip\'s blank area selects with the modifier\'s mode; on a control, slot, fader or knob it does not', () => {
  const root = render([{ ...kick(), inserts: [] }], [verb()], [send('snd_1', 'trk_a', 'bus_v')], { racks: ['inserts', 'sends'] });
  const parents = withParents(root);
  const strip = stripById(root, 'mixer-strip-trk_a');
  const press = (el: Element, mods: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) =>
    stripPressMode({ target: target(el, parents), button: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  const blank = [strip, find(strip, byClass('nametag')), find(strip, byClass('fad')), find(strip, byClass('panrow')), find(strip, byClass('readout'))];
  for (const el of blank) {
    assert.equal(press(el), 'replace', sig(el));
    assert.equal(press(el, { ctrlKey: true }), 'toggle', `Ctrl on ${sig(el)}`);
    assert.equal(press(el, { metaKey: true }), 'toggle', `Cmd on ${sig(el)}`);
    assert.equal(press(el, { shiftKey: true }), 'range', `Shift on ${sig(el)}`);
  }
  const controls = [
    find(strip, byAttr('data-testid', 'mute-trk_a')),
    find(strip, byAttr('data-testid', 'fader-trk_a')),
    find(strip, byClass('cap')),
    find(strip, byAttr('data-testid', 'pan-trk_a')),
    find(strip, byClass('slot')),
    ...findAll(strip, byClass('slot')).flatMap((s) => elements(s)),
    find(strip, byAttr('data-testid', 'edit-trk_a')),
  ];
  for (const el of controls) assert.equal(press(el), null, `${sig(el)} selects nothing`);
  // Only the primary button selects.
  assert.equal(stripPressMode({ target: target(strip, parents), button: 2, ctrlKey: false, metaKey: false, shiftKey: false }), null);
  // The bus strip's rule, a slot included.
  for (const s of ['button', '[role="slider"]', '.ftrack', 'svg.knob', '.slot']) assert.ok(STRIP_CONTROLS.split(',').map((x) => x.trim()).includes(s), s);
});

// ---- the master pinned

test('the master stands outside the scroller, the last strip in DOM order inside the mixer', () => {
  const ghosts: Ghost[] = [{ kind: 'track-add', step: 1, trackId: 'trk_new', name: 'Pad', channels: 2, key: 'ghost' }];
  const root = render([kick(), snare()], [verb()], [], { ghosts });
  const mixer = find(root, byAttr('data-part', 'mixer'));
  const [scroller, master, ...rest] = elements(mixer);
  assert.ok(classes(scroller!).includes('mixer-scroll'), 'the scroller first');
  assert.equal(master!.attrs['data-testid'], 'mixer-strip-master', 'then the master');
  assert.deepEqual(rest.map(sig), ['canvas.master-meters'], 'then its own meter canvas');
  // The tracks, the buses, the ghosts and Add Bus scroll, with their canvas.
  assert.deepEqual(
    elements(scroller!).filter((el) => classes(el).includes('strip') || classes(el).includes('addbus')).map((el) => el.attrs['data-testid']),
    ['mixer-strip-trk_a', 'mixer-strip-trk_b', 'mixer-strip-bus-bus_v', 'mixer-strip-ghost', 'mixer-add-bus'],
  );
  assert.equal(findAll(scroller!, byClass('mixer-meters')).length, 1);
  assert.equal(findAll(scroller!, byClass('master')).length, 0);
  const all = strips(root);
  assert.equal(all.at(-1)!.attrs['data-testid'], 'mixer-strip-master');
  // strip-N numbering: the tracks' and the ghost's data-part-item in order, the master by its key.
  assert.deepEqual(all.filter((s) => s.attrs['data-part-item'] === 'strip' && !s.attrs['data-part-key']).map((s) => s.attrs['data-testid']), ['mixer-strip-trk_a', 'mixer-strip-trk_b']);
});

// ---- the gain step badge

test('a gain step\'s badge sits in the fader area, so it stays beside the fader whatever racks show', () => {
  const ghosts: Ghost[] = [{ kind: 'gain', step: 3, trackId: 'trk_a', before: -9000, after: -6000 }];
  for (const racks of [[], ['inserts'], ['inserts', 'sends']] as const) {
    const strip = stripById(render([kick()], [], [], { racks, ghosts }), 'mixer-strip-trk_a');
    const badge = find(strip, byAttr('data-part-of', 'gain-step-ghost'));
    assert.equal(text(badge), '3');
    const fad = find(strip, byClass('fad'));
    assert.ok(findAll(fad, byAttr('data-part-of', 'gain-step-ghost')).includes(badge), `in the fader area with ${racks.length} racks`);
    assert.ok(!elements(strip).includes(badge), 'not a row of the strip');
  }
});

// ---- the rack switches

function switches(shown: readonly Rack[], available = { routing: true, inserts: true, sends: true }, locale?: Locale): Element {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(<RackSwitches shown={shown} available={available} onPress={() => undefined} />));
  } finally {
    installLocaleStore(before);
  }
}

test('the rack switches are the mockup\'s visible label and .seg, a pressed state per switch', () => {
  const ltabs = parse(/<div class="ltabs">([\s\S]*?)<\/div>\s*<div class="mixer" id="mx">/.exec(MIX_AI)![1]!);
  const mLabel = find(ltabs, byClass('seglab'));
  const mSeg = find(ltabs, byClass('seg'));
  const root = switches(['sends', 'inserts']);
  const group = find(root, byAttr('data-part', 'mixer-racks'));
  assert.equal(group.attrs.role, 'group');
  const [label, seg] = elements(group);
  assert.equal(sig(label!), sig(mLabel));
  assert.equal(text(label!), 'Racks');
  assert.equal(group.attrs['aria-labelledby'], label!.attrs.id, 'the group is named by its visible label');
  assert.equal(sig(seg!), sig(mSeg));
  const buttons = elements(seg!);
  assert.deepEqual(buttons.map((b) => b.tag), elements(mSeg).map((b) => b.tag));
  assert.deepEqual(buttons.map((b) => b.attrs['data-r']), elements(mSeg).map((b) => b.attrs['data-r']), 'Routing, Inserts, Sends');
  assert.deepEqual(buttons.map((b) => b.attrs['aria-pressed']), elements(mSeg).map((b) => b.attrs['aria-pressed']), 'mixconsole-a lights Inserts and Sends');
  assert.deepEqual(buttons.map(text), ['Routing', 'Inserts', 'Sends']);
  assert.deepEqual(buttons.map((b) => b.attrs['data-testid']), ['rack-routing', 'rack-inserts', 'rack-sends']);
  // The Chinese labels are the mockup's words.
  assert.deepEqual(elements(find(switches(['inserts'], undefined, 'zh-Hant'), byClass('seg'))).map(text), elements(mSeg).map(text));
  assert.equal(text(find(switches(['inserts'], undefined, 'zh-Hant'), byClass('seglab'))), text(mLabel));
  // A switch only where its rack can be; none: no group at all.
  assert.deepEqual(elements(find(switches(['inserts'], { routing: true, inserts: false, sends: true }), byClass('seg'))).map((b) => b.attrs['data-r']), ['routing', 'sends']);
  assert.equal(findAll(switches(['inserts'], { routing: false, inserts: false, sends: false }), byAttr('data-part', 'mixer-racks')).length, 0);
});

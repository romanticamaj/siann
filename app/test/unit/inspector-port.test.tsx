// The Inspector port (m5-ui-port-inspector; UI redesign 10.9, 10.10 P1-14,
// 3.0, 3.4): the left zone renders what the mockup's app.innerHTML template
// writes inside aside.leftzone, on the selected track of the read model. The
// expectations come from the mockup's own script (support/mockup.ts) and from
// app/test/fidelity/manifest.json (which parts are pending), not from the code
// under test:
//
// - the rows in the template's order and classes: .z-head (the title and its
//   .k hint), .i-track (.i-name, .i-btns, the volume and pan .i-row), then the
//   sections (m5c-ui-channel-inspector: the arrange mockup's inspector-a, each
//   head one button with a summary; no foot and no empty box, 11.2);
// - .i-name: the colour swatch as the mockup styles it, the name, mono or
//   stereo in <small>; .i-btns: M and S as .msr.m and .msr.s (.on from the
//   track), record, monitor, read, write and e, each only where it can be;
// - the volume row: the label, .hs with its fill and thumb at the taper's
//   position, the value in b.num as dB with one decimal; the pan row: the
//   label, .hs with its thumb only, the value as C, L35, R100;
// - the labels per locale are the mockup's (en and zh-TW);
// - the ids are the mockup's minus the pending parts' and minus the foot's;
// - with no track selected: the head and inspector-a's empty state.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, localeStore } from '../../src/renderer/i18n/t';
import { milliDbToPosition } from '../../src/renderer/mixer/taper';
import { toPosition } from '../../src/renderer/mixer/value-gesture';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { AutomationLaneEntity, BusEntity, ClipEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import { bus, send } from './support/buses';
import type { GestureController } from '../../src/renderer/model/gesture-controller';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { InsertsContext, type InsertsHost } from '../../src/renderer/mixer/inserts-context';
import type { PickerController } from '../../src/renderer/mixer/picker';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import type { PluginActions } from '../../src/renderer/model/plugin-actions';
import { Inspector } from '../../src/renderer/shell/Inspector';
import type { InspectorSection, InspectorSections } from '../../src/renderer/shell/layout';
import { chordsOf, currentPlatform, formatChord } from '../../src/renderer/keys/chord-label';
import type { CommandId } from '../../src/renderer/keys/commands';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { AutomationContext } from '../../src/renderer/shell/automation-context';
import type { ArmedTarget } from '../../src/renderer/model/automation';
import { automationHost, withoutAutomation } from './support/automation-host';
import { recordHost } from './support/record-host';
import { translator } from '../../src/renderer/i18n/t';
import { PlanStore } from '../../src/renderer/model/plan-store';
import { namesFromSnapshot } from '../../src/renderer/plans/describe';
import { GhostContext } from '../../src/renderer/plans/ghost-context';
import type { Ghost } from '../../src/renderer/plans/ghosts';
import { planNameParts } from '../../src/renderer/plans/plan-name';
import { BAR, hashOf, mockupPlans, PENDING, RISER, T } from './support/mockup-plan';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, styleOf, text, type Element } from './support/mockup';
import { clip, lane, snapshotOf, track, withLanes } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const MANIFEST = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
  gates: Record<string, string>;
  rules: Array<{ match: string[]; gate: string }>;
};

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const pending = (id: string) => {
  const rule = MANIFEST.rules.find((r) => r.match.some((p) => glob(p).test(id)));
  assert.ok(rule, `no manifest rule owns ${id}`);
  return MANIFEST.gates[rule.gate] === 'pending';
};

function fakeClient(tracks: TrackEntity[], clips: readonly ClipEntity[] = [], slots: readonly PluginSlotEntity[] = [], buses: readonly BusEntity[] = [], sends: readonly SendEntity[] = [], lanes: readonly AutomationLaneEntity[] = []) {
  const base = withLanes(snapshotOf(tracks.map((t) => t.id), tracks, [], clips), lanes);
  // m5b-ui-sends-buses: the buses (root.busOrder in their order) and the sends.
  const root = { ...base.root!, ...(buses.length > 0 ? { busOrder: buses.map((b) => b.id) } : {}) };
  const rows = [...buses.map((b) => [`bus:${b.id}`, b] as const), ...sends.map((s) => [`send:${s.id}`, s] as const)];
  const snap = { ...base, root, buses, sends, busOrder: root.busOrder ?? [], entities: { ...base.entities, 'root:root': root, ...Object.fromEntries(slots.map((s) => [`plugin_slot:${s.id}`, s])), ...Object.fromEntries(rows) } };
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return { model, getState: () => ({ status: 'connected', legend: null }), subscribe: () => () => undefined, execute: async () => undefined } as unknown as SessionClient;
}

const gestures = {} as unknown as GestureController;

// The Inspector's rows, as the zone body holds them (a #root of its children).
interface RenderOptions {
  trackId?: string | null;
  caps?: Capabilities | null;
  locale?: Locale;
  slots?: readonly PluginSlotEntity[];
  ghosts?: readonly Ghost[];
  buses?: readonly BusEntity[];
  sends?: readonly SendEntity[];
  channel?: boolean;
  lanes?: readonly AutomationLaneEntity[];
  armed?: readonly ArmedTarget[];
  clips?: readonly ClipEntity[];
  // siann.layout.v1's inspector map (m5c-ui-channel-inspector).
  sections?: InspectorSections;
  onSection?: (section: InspectorSection, only: boolean) => void;
  onAddTrack?: () => void;
}

function render(tracks: TrackEntity[], options: RenderOptions = {}): Element {
  const trackId = options.trackId === undefined ? (tracks[0]?.id ?? null) : options.trackId;
  const caps = options.caps === undefined ? FULL : options.caps;
  const client = fakeClient(tracks, options.clips ?? [], options.slots ?? [], options.buses ?? [], options.sends ?? [], options.lanes ?? []);
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
      <RecordContext.Provider value={recordHost(client.model.getSnapshot(), caps)}>
        <GhostContext.Provider value={{ ghosts: options.ghosts ?? [], outline: null, pin: () => undefined }}>
          <AutomationContext.Provider value={automationHost(client.model.getSnapshot(), caps, options.armed)}>
            <Inspector client={client} gestures={gestures} trackId={trackId} channelVisible={options.channel ?? false} onEditChannel={() => undefined} sections={options.sections} onSection={options.onSection} onAddTrack={options.onAddTrack} />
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

const mockupZone = (lang = 'en') => find(parse(loadMockup(lang).leftzone), byClass('leftzone'));
const withoutTooltip = (el: Element) => elements(el).filter((child) => !classes(child).includes('value-tooltip'));

// No empty box anywhere (11.2, m5c-ui-channel-inspector (j)): no hold, no
// msr-box, no hs-box, no foot, no element that is only aria-hidden and empty.
function assertNoBox(root: Element, what: string): void {
  for (const name of ['inspector-hold', 'msr-box', 'hs-box', 'z-foot']) assert.equal(findAll(root, byClass(name)).length, 0, `${what}: no .${name}`);
  const empty = findAll(root, (el) => el.attrs['aria-hidden'] === 'true' && el.children.length === 0 && el.tag !== 'path');
  assert.deepEqual(empty.map(sig), [], `${what}: no empty aria-hidden element`);
}

// The mockup's selected track: Vox Lead, mono, +1.5 dB, C.
const vox = (): TrackEntity => ({ ...track('trk_a'), name: 'Vox Lead', channels: 1, gainMilliDb: 1500, pan: 0 });

test('the left zone: the head, the track block, then the sections in inspector-a\'s order; no foot and no empty box', () => {
  const app = render([vox()], { lanes: [lane('l1', 'track:trk_a', 'gain')] });
  const mockup = mockupZone();
  assert.deepEqual(elements(app).map(sig).slice(0, 2), ['div.z-head', 'div.i-track']);
  // inspector-a's order: Routing, Inserts, Sends, (Agent changes,) Automation, Notepad.
  assert.deepEqual(elements(app).slice(2).map((el) => el.attrs['data-part']), ['inspector-routing', 'inspector-inserts', 'inspector-sends', 'inspector-automation', 'inspector-notepad']);
  assert.ok(elements(app).slice(2).every((el) => classes(el).includes('sec')));
  assertNoBox(app, 'a track');
  const track = find(app, byClass('i-track'));
  assert.deepEqual(elements(track).map(sig), elements(find(mockup, byClass('i-track'))).map(sig));
  assert.deepEqual(elements(track).map(sig), ['div.i-name', 'div.i-btns', 'div.i-row', 'div.i-row']);
});

// The hint is the preset's Alt+I written for the platform the test runs on
// (formatChord, as the head does): Alt+I on Windows and Linux, as the mockup
// draws it, and ⌥I on macOS, so the mockup's text is compared without it.
test('the head: the title and the key hint of the left zone', () => {
  assert.equal(formatChord('Alt+I', 'other'), 'Alt+I');
  assert.equal(formatChord('Alt+I', 'mac'), '⌥I');
  const hint = formatChord('Alt+I', currentPlatform());
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const head = find(render([vox()], { locale }), byClass('z-head'));
    const mHead = find(mockupZone(lang), byClass('z-head'));
    assert.deepEqual(elements(head).map(sig), ['span.k']);
    assert.equal(text(elements(head)[0]!), hint);
    assert.equal(text(elements(mHead)[0]!), 'Alt+I');
    assert.equal(text(head).slice(0, -hint.length), text(mHead).slice(0, -'Alt+I'.length), locale);
  }
});

test('the track block: the swatch in the track colour, the name, mono or stereo, the stripe in the track colour', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const app = render([vox()], { locale });
    const name = find(app, byClass('i-name'));
    const mName = find(mockupZone(lang), byClass('i-name'));
    const [swatch, label, small] = elements(name);
    const [mSwatch, mSmall] = elements(mName);
    // The swatch: the mockup's inline style, with the track's own colour (trk_a hashes to --track-8).
    for (const property of ['width', 'height', 'border-radius']) assert.equal(styleOf(swatch!, property), styleOf(mSwatch!, property), property);
    assert.equal(styleOf(swatch!, 'background'), 'var(--track-8)');
    // The mockup's name is a text node; the app's isolates it in a span (UI redesign 3.0, bidi).
    assert.equal(label!.tag, 'span');
    assert.equal(label!.attrs.dir, 'auto');
    assert.equal(text(label!), 'Vox Lead');
    assert.equal(sig(small!), sig(mSmall!));
    assert.equal(text(small!), text(mSmall!), `${locale}: mono`);
    // The left stripe the shared rule draws in --track-6 (Vox Lead's) is the track's colour.
    assert.match(styleOf(find(app, byClass('i-track')), 'box-shadow')!, /var\(--track-8\)/);
  }
  const stereo = render([{ ...vox(), channels: 2 }], { locale: 'zh-Hant' });
  assert.equal(text(find(find(stereo, byClass('i-name')), (el) => el.tag === 'small')), '立體聲');
  assert.equal(text(find(find(render([{ ...vox(), channels: 2 }]), byClass('i-name')), (el) => el.tag === 'small')), 'Stereo');
});

test('the buttons: M and S as .msr.m and .msr.s with .on from the track, record and monitor (m5b-ui-recording), read and write (m6a-ui-automation), then e', () => {
  for (const [mute, solo] of [[false, false], [true, false], [false, true]] as const) {
    const btns = find(render([{ ...vox(), mute, solo }]), byClass('i-btns'));
    const mBtns = find(mockupZone(), byClass('i-btns'));
    assert.equal(elements(btns).length, elements(mBtns).length, 'seven places, as the mockup');
    const [m, s, ...boxes] = elements(btns);
    assert.equal(m!.tag, 'button');
    assert.deepEqual(classes(m!).sort(), ['m', 'msr', ...(mute ? ['on'] : [])].sort());
    assert.equal(m!.attrs['aria-pressed'], String(mute));
    assert.equal(text(m!), 'M');
    assert.deepEqual(classes(s!).sort(), ['msr', 's', ...(solo ? ['on'] : [])].sort());
    assert.equal(s!.attrs['aria-pressed'], String(solo));
    assert.equal(text(s!), 'S');
    // Record enable and monitor landed with m5b-ui-recording (recording-port.test.tsx).
    const [record, monitor, ...rest] = boxes;
    assert.equal(record!.attrs['data-part'], 'inspector-record');
    assert.equal(monitor!.attrs['data-part'], 'inspector-monitor');
    assert.equal(rest.length, 3);
    // R and W (m6a-ui-automation): the mockup's span.msr.rd and span.msr; no lane and nothing armed here.
    const mRest = elements(mBtns).slice(4, 6);
    assert.deepEqual(rest.slice(0, 2).map((el) => [el.tag, el.attrs['data-part'], classes(el).sort(), text(el)]), mRest.map((el) => ['button', el.attrs['data-part'], classes(el).filter((c) => c !== 'on').sort(), text(el)]));
    // m5b-ui-editor-channel: the mockup's span.msr.e, last in the row.
    const e = rest[2]!;
    const mE = elements(mBtns).at(-1)!;
    assert.equal(e.tag, 'button');
    assert.deepEqual(classes(e).sort(), classes(mE).sort());
    assert.deepEqual(classes(e).sort(), ['e', 'msr']);
    assert.equal(e.attrs['data-part'], 'inspector-edit');
    assert.equal(e.attrs['data-part'], mE.attrs['data-part']);
    assert.equal(styleOf(e, 'margin-left'), styleOf(mE, 'margin-left'));
    assert.equal(e.attrs['aria-pressed'], 'false');
    assert.equal(text(e), 'e');
  }
});

// m5b-ui-editor-channel: the Inspector's e is lit while the Channel zone shows the selected track.
test('the Inspector\'s e is lit while the Channel zone shows the selected track', () => {
  const lit = find(render([vox()], { channel: true }), byAttr('data-part', 'inspector-edit'));
  assert.deepEqual(classes(lit).sort(), ['e', 'msr', 'on']);
  assert.equal(lit.attrs['aria-pressed'], 'true');
  const off = find(render([vox()], { channel: false }), byAttr('data-part', 'inspector-edit'));
  assert.equal(off.attrs['aria-pressed'], 'false');
});

test('the volume row: the label, .hs with fill and thumb at the taper\'s position, the value in dB with one decimal', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const [volume] = findAll(render([vox()], { locale }), byClass('i-row'));
    const [mVolume] = findAll(mockupZone(lang), byClass('i-row'));
    assert.deepEqual(elements(volume!).map(sig), elements(mVolume!).map(sig));
    const [label, hs, value] = elements(volume!);
    const [mLabel, mHs, mValue] = elements(mVolume!);
    assert.equal(text(label!), text(mLabel!), locale);
    assert.deepEqual(withoutTooltip(hs!).map(sig), elements(mHs!).map(sig));
    const [fill, thumb] = withoutTooltip(hs!);
    const [mFill, mThumb] = elements(mHs!);
    // +1.5 dB: the mockup writes 81 %, the taper's 81.25 % to a whole percent.
    const at = `${(milliDbToPosition(1500) * 100).toFixed(1)}%`;
    assert.equal(styleOf(fill!, 'width'), at);
    assert.equal(styleOf(thumb!, 'left'), at);
    assert.ok(Math.abs(parseFloat(at) - parseFloat(styleOf(mFill!, 'width')!)) < 0.5);
    assert.ok(Math.abs(parseFloat(at) - parseFloat(styleOf(mThumb!, 'left')!)) < 0.5);
    assert.equal(text(value!), text(mValue!));
    assert.equal(text(value!), '+1.5 dB');
    assert.equal(hs!.attrs.role, 'slider');
    assert.equal(hs!.attrs['aria-valuenow'], '1500');
    assert.equal(hs!.attrs['aria-valuetext'], '+1.5 dB');
    assert.equal(hs!.attrs['data-testid'], 'inspector-volume');
    assert.equal(value!.attrs['data-testid'], 'inspector-volume-value');
  }
  for (const [milliDb, shown] of [[-6500, '-6.5 dB'], [-650, '-0.7 dB'], [0, '0.0 dB'], [-2147483648, '-inf dB']] as const) {
    for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
      const [row] = findAll(render([{ ...vox(), gainMilliDb: milliDb }], { locale }), byClass('i-row'));
      assert.equal(text(elements(row!)[2]!), shown, locale);
    }
  }
});

test('the pan row: the label, .hs with its thumb only, the value as C, L35, R100', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const [, pan] = findAll(render([vox()], { locale }), byClass('i-row'));
    const [, mPan] = findAll(mockupZone(lang), byClass('i-row'));
    assert.deepEqual(elements(pan!).map(sig), elements(mPan!).map(sig));
    const [label, hs, value] = elements(pan!);
    const [mLabel, mHs, mValue] = elements(mPan!);
    assert.equal(text(label!), text(mLabel!), locale);
    assert.deepEqual(withoutTooltip(hs!).map(sig), elements(mHs!).map(sig));
    assert.deepEqual(withoutTooltip(hs!).map(sig), ['u']);
    assert.equal(parseFloat(styleOf(withoutTooltip(hs!)[0]!, 'left')!), parseFloat(styleOf(elements(mHs!)[0]!, 'left')!));
    assert.equal(text(value!), text(mValue!));
    assert.equal(hs!.attrs['data-testid'], 'inspector-pan');
  }
  for (const [pan, shown, left] of [[-3500, 'L35', '32.5%'], [10_000, 'R100', '100.0%'], [-10_000, 'L100', '0.0%']] as const) {
    const [, row] = findAll(render([{ ...vox(), pan }]), byClass('i-row'));
    const [, hs, value] = elements(row!);
    assert.equal(text(value!), shown);
    assert.equal(hs!.attrs['aria-valuetext'], shown);
    assert.equal(styleOf(withoutTooltip(hs!)[0]!, 'left'), left);
  }
});

test('without the automation lanes the Automation section is left out, and takes no space (11.2)', () => {
  const app = render([vox()], { caps: withoutAutomation(FULL, 'lanes') });
  assert.equal(findAll(app, byAttr('data-part', 'inspector-automation')).length, 0);
  assert.deepEqual(findAll(app, byClass('sec')).map((el) => el.attrs['data-part']), ['inspector-routing', 'inspector-inserts', 'inspector-sends', 'inspector-notepad']);
  assertNoBox(app, 'no lanes');
});

test('the foot is gone (6A): no Track tab and no Editor box, with a track or without', () => {
  for (const tracks of [[vox()], []]) {
    const app = render(tracks, { trackId: tracks[0]?.id ?? null });
    assert.equal(findAll(app, byClass('z-foot')).length, 0);
    assert.equal(findAll(app, byAttr('data-part', 'inspector-tabs')).length, 0);
  }
});

test('the ids are the mockup\'s minus the pending parts\' and the foot\'s, and no pending id is anywhere', () => {
  const app = render([vox()], { lanes: [lane('l1', 'track:trk_a', 'gain')] });
  const ids = (root: Element) => findAll(root, byAttr('data-part')).map((el) => el.attrs['data-part']!).sort();
  const expected = ['inspector-automation', 'inspector-read', 'inspector-write', 'inspector-buttons', 'inspector-edit', 'inspector-head', 'inspector-inserts', 'inspector-monitor', 'inspector-mute', 'inspector-name', 'inspector-notepad', 'inspector-pan', 'inspector-record', 'inspector-routing', 'inspector-sends', 'inspector-solo', 'inspector-track', 'inspector-volume'].sort();
  assert.deepEqual(ids(app), expected);
  const mockup = ids(mockupZone());
  for (const id of expected) {
    assert.ok(mockup.includes(id), `${id} is the old mockup's`);
    assert.ok(!pending(id), `${id} landed`);
  }
  // The mockup's own that are not here: the foot (6A) and Agent changes, shown only with a pending change.
  assert.deepEqual(mockup.filter((id) => !expected.includes(id) && !pending(id)), ['inspector-agent-changes', 'inspector-tabs']);
});

test('with no track selected, or a track gone, the zone shows its head and inspector-a\'s empty state', () => {
  for (const trackId of [null, 'trk_gone']) {
    const app = render([vox()], { trackId });
    assert.deepEqual(elements(app).map(sig), ['div.z-head', 'div.i-empty'], String(trackId));
    assert.equal(findAll(app, (el) => el.attrs.role === 'slider').length, 0);
    assertNoBox(app, 'empty');
  }
});

test('a selection change shows the other track', () => {
  const other: TrackEntity = { ...track('trk_b'), name: 'Kick', gainMilliDb: -4000, pan: 2500, mute: true };
  const app = render([vox(), other], { trackId: 'trk_b' });
  assert.equal(text(elements(find(app, byClass('i-name')))[1]!), 'Kick');
  const [volume, pan] = findAll(app, byClass('i-row'));
  assert.equal(text(elements(volume!)[2]!), '-4.0 dB');
  assert.equal(text(elements(pan!)[2]!), 'R25');
  assert.ok(classes(find(app, byAttr('data-part', 'inspector-mute'))).includes('on'));
});

test('reduced capabilities leave the controls out, and they take no space (11.2)', () => {
  // Without mute, solo, recording (m5b-ui-recording) and the automation lanes the row is e alone.
  const noMuteSolo: Capabilities = {
    ...FULL,
    commands: (FULL.commands ?? []).filter((c) => c !== 'track.set_mute' && c !== 'track.set_solo'),
    features: { ...FULL.features, recording: false, monitoring: false, automationLanes: false },
  };
  const btns = find(render([vox()], { caps: noMuteSolo }), byClass('i-btns'));
  // e needs no engine method (m5b-ui-editor-channel) and stays.
  assert.deepEqual(elements(btns).map((el) => el.attrs['data-part']), ['inspector-edit']);
  const bare = render([vox()], { caps: null });
  assert.equal(findAll(bare, (el) => el.attrs.role === 'slider').length, 0);
  // The rows keep their label and value; the slider is left out.
  for (const row of findAll(bare, byClass('i-row'))) {
    assert.deepEqual(elements(row).map((el) => el.tag), ['span', 'b']);
  }
  assertNoBox(bare, 'no capabilities');
  // No section the engine cannot show: with none listed, only the track block.
  assert.deepEqual(elements(bare).map(sig), ['div.z-head', 'div.i-track']);
});

// ---- m5b-ui-ghosts (UI redesign 4.2, 4.4): the Agent changes section is
// sec('Agent changes'): .sec > button.sec-h (chevron, title, the summary "N
// pending") and .sec-b with one .hist row per applied plan that touched the
// track ("rN · <the step> by <b>plan name</b>"), then the pending lines. Since
// m5c-ui-channel-inspector (11.1 (f)) it is rendered only while the track has
// a pending change, and is then open. The Volume and Pan rows carry the
// pending values as added elements.

interface ReviewOptions {
  readonly clips?: readonly ClipEntity[];
  // The ticked steps of the plan under review (0-based; null: all).
  readonly ticked?: ReadonlySet<number> | null;
  // More plans for the store, as plan.list gives them.
  readonly extra?: readonly unknown[];
}

function renderReview(tracks: TrackEntity[], trackId: string, ghosts: readonly Ghost[], locale?: Locale, options: ReviewOptions & { sections?: InspectorSections } = {}): Element {
  const plans = new PlanStore({ now: () => 0 });
  plans.fromList({ plans: [...mockupPlans().map((p) => p.raw), ...(options.extra ?? [])] });
  const plan = plans.getSnapshot().byHash.get(PENDING);
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={FULL}>
      <GhostContext.Provider value={{ ghosts, outline: null, pin: () => undefined, plan, ticked: options.ticked ?? null }}>
        <Inspector client={fakeClient(tracks, options.clips)} gestures={gestures} trackId={trackId} plans={plans} sections={options.sections} />
      </GhostContext.Provider>
    </CapabilitiesContext.Provider>
  );
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(node));
  } finally {
    installLocaleStore(before);
  }
}

const keysTrack = (): TrackEntity => ({ ...track(T.keys), name: 'Keys', gainMilliDb: -8000, pan: -3500 });
const voxTrack = (): TrackEntity => ({ ...track(T.lead), name: 'Vox Lead', gainMilliDb: 1500 });

test('Agent changes is sec(): its head with the pending count, open, a .hist row per applied plan that touched the track, then the pending line', () => {
  for (const [locale, lang, sum] of [['en', 'en', '1 pending'], ['zh-Hant', 'zh-TW', '1 個待審核']] as const) {
    const zone = renderReview([keysTrack()], T.keys, [{ kind: 'pan', step: 4, trackId: T.keys, before: -3500, after: -2000 }], locale);
    const app = find(zone, byAttr('data-part', 'inspector-agent-changes'));
    const mockup = find(mockupZone(lang), byAttr('data-part', 'inspector-agent-changes'));
    assert.equal(sig(app), 'div.sec', 'open by itself');
    const [head, body] = elements(app);
    const [mHead] = elements(mockup);
    assert.equal(sig(head!), 'button.sec-h');
    assert.equal(head!.attrs['aria-expanded'], 'true');
    assert.deepEqual(elements(head!).map(sig), ['svg.ch.i.s', 'span.sum']);
    // The old mockup's title, then inspector-a's summary.
    // The wording table (11.1) says AI assistant where the mockup's zh-TW says 代理.
    assert.equal(text(head!), `${locale === 'en' ? text(mHead!) : 'AI 助手的變更'}${sum}`, locale);
    const rows = elements(body!);
    assert.ok(rows.every((row) => sig(row) === 'div.hist'));
    // The applied plan of the mockup's history changed Keys' pan at r31.
    const t = translator(locale);
    const plan = mockupPlans()[2]!;
    // The mockup's applied plan carries a title, so it leads the row (m5b-ui-plan-metadata).
    const name = planNameParts(plan, t, namesFromSnapshot(null), capabilitySelector(FULL))!;
    assert.equal(name.lead, plan.title);
    const [applied, pendingRow] = rows;
    assert.equal(text(find(applied!, byClass('mono'))), 'r31');
    assert.equal(text(find(applied!, (el) => el.tag === 'b')), name.lead);
    assert.ok(text(applied!).includes(name.steps), locale);
    assert.ok(text(pendingRow!).includes('4'), 'the pending step\'s number');
  }
  // Shut by a stored false, its head and summary stay.
  const shut = find(renderReview([keysTrack()], T.keys, [], undefined, { sections: { agentChanges: false } }), byAttr('data-part', 'inspector-agent-changes'));
  assert.equal(sig(shut), 'div.sec.shut');
  assert.deepEqual(elements(shut).map(sig), ['button.sec-h']);
  assert.equal(text(find(shut, byClass('sum'))), '1 pending');
});

test('a track with nothing pending has no Agent changes section, whatever was applied to it or stored', () => {
  for (const sections of [undefined, { agentChanges: true }]) {
    assert.equal(findAll(renderReview([voxTrack()], T.lead, [], undefined, { sections }), byAttr('data-part', 'inspector-agent-changes')).length, 0);
  }
  // Keys has an applied plan but, with no plan under review, nothing pending.
  assert.equal(findAll(render([keysTrack()]), byAttr('data-part', 'inspector-agent-changes')).length, 0);
});

test('the Volume and Pan rows show a pending value beside the current one; a rename shows both names', () => {
  const zone = renderReview([keysTrack()], T.keys, [
    { kind: 'gain', step: 3, trackId: T.keys, before: -8000, after: -6000 },
    { kind: 'pan', step: 4, trackId: T.keys, before: -3500, after: -2000 },
    { kind: 'rename', step: 5, trackId: T.keys, before: 'Keys', after: 'Rhodes' },
  ]);
  const [volume, pan] = findAll(zone, byClass('i-row'));
  // The current value without its unit, then the pending one: 4.2's "the value
  // shows both" in the value column, which shell.css lets grow (ghosts.spec.ts
  // checks nothing is cut off).
  const value = (row: Element) => find(row, (el) => el.tag === 'b');
  assert.equal(text(value(volume!)), '-8.0 → -6.0 dB');
  assert.equal(text(find(volume!, byClass('ghost-to'))), '→ -6.0 dB');
  assert.equal(text(value(pan!)), 'L35 → L20');
  assert.equal(text(find(pan!, byClass('ghost-to'))), '→ L20');
  assert.equal(text(find(zone, byAttr('data-testid', 'inspector-track'))), 'Keys → Rhodes');
  assert.deepEqual(elements(find(zone, byClass('ghost-rename'))).map(sig), ['span.ghost-was', 'span.ghost-arrow', 'span.ghost-name']);
  // Without a ghost the values keep their unit.
  const [plainVolume] = findAll(renderReview([keysTrack()], T.keys, []), byClass('i-row'));
  assert.equal(text(value(plainVolume!)), '-8.0 dB');
});

// 4.2: a pending gain puts a ghost cap on the Volume slider at the new
// position, joined to the real one; a pending pan a violet tick on the Pan
// slider. The marks are the ticked steps' (the ghost list is), aria-hidden,
// and go with the ghosts.
test('the Volume slider carries a ghost thumb at each pending gain, joined to the thumb before it; the Pan slider a violet tick', () => {
  const at = (kind: 'gain' | 'pan', value: number) => `${(toPosition(kind, value) * 100).toFixed(1)}%`;
  const span = (kind: 'gain', from: number, to: number) => ((toPosition(kind, to) - toPosition(kind, from)) * 100).toFixed(1);
  const zone = renderReview([keysTrack()], T.keys, [
    { kind: 'gain', step: 3, trackId: T.keys, before: -8000, after: -6000 },
    { kind: 'gain', step: 6, trackId: T.keys, before: -6000, after: 0 },
    { kind: 'pan', step: 4, trackId: T.keys, before: -3500, after: -2000 },
  ]);
  const volume = find(zone, byAttr('data-testid', 'inspector-volume'));
  const pan = find(zone, byAttr('data-testid', 'inspector-pan'));
  // The marks sit before the thumb, so the fill and the thumb stay the mockup's <i> and <u>.
  assert.deepEqual(withoutTooltip(volume).map(sig), ['i', 'span.ghost-line', 'span.ghost-thumb', 'span.ghost-line', 'span.ghost-thumb', 'u']);
  assert.deepEqual(withoutTooltip(pan).map(sig), ['span.ghost-tick', 'u']);
  const [, line3, thumb3, line6, thumb6] = withoutTooltip(volume);
  // Step 3 runs from the real thumb (-8.0 dB) to -6.0 dB; step 6 on from there to 0.0 dB.
  assert.equal(styleOf(thumb3!, 'left'), at('gain', -6000));
  assert.equal(styleOf(line3!, 'left'), at('gain', -8000));
  assert.equal(parseFloat(styleOf(line3!, 'width')!).toFixed(1), span('gain', -8000, -6000));
  assert.equal(styleOf(thumb6!, 'left'), at('gain', 0));
  assert.equal(styleOf(line6!, 'left'), at('gain', -6000));
  assert.equal(parseFloat(styleOf(line6!, 'width')!).toFixed(1), span('gain', -6000, 0));
  const [tick] = withoutTooltip(pan);
  assert.equal(styleOf(tick!, 'left'), at('pan', -2000));
  // Hidden from assistive technology (the value text says both values), each with its step.
  for (const [el, step] of [[line3, '3'], [thumb3, '3'], [line6, '6'], [thumb6, '6'], [tick, '4']] as const) {
    assert.equal(el!.attrs['aria-hidden'], 'true');
    assert.equal(el!.attrs['data-ghost'], step);
  }
  assert.equal(thumb3!.attrs['data-testid'], 'inspector-volume-ghost-3');
  assert.equal(tick!.attrs['data-testid'], 'inspector-pan-ghost-4');
  // The sliders' own values are the track's, not the plan's.
  assert.equal(volume.attrs['aria-valuenow'], '-8000');
  assert.equal(pan.attrs['aria-valuenow'], '-3500');
  // Step 3 unticked: only step 6's mark, joined to the real thumb (its before is then the track's value).
  const one = withoutTooltip(find(renderReview([keysTrack()], T.keys, [{ kind: 'gain', step: 6, trackId: T.keys, before: -8000, after: 0 }]), byAttr('data-testid', 'inspector-volume')));
  assert.deepEqual(one.map(sig), ['i', 'span.ghost-line', 'span.ghost-thumb', 'u']);
  assert.equal(styleOf(one[1]!, 'left'), at('gain', -8000));
  // A ghost with no known before starts at the real thumb too.
  const unknown = withoutTooltip(find(renderReview([keysTrack()], T.keys, [{ kind: 'gain', step: 3, trackId: T.keys, before: null, after: -6000 }]), byAttr('data-testid', 'inspector-volume')));
  assert.equal(styleOf(unknown[1]!, 'left'), at('gain', -8000));
  // The ghosts toggled off (the plan still pending) or no ghost: the mockup's sliders alone.
  const off = renderReview([keysTrack()], T.keys, []);
  assert.deepEqual(withoutTooltip(find(off, byAttr('data-testid', 'inspector-volume'))).map(sig), ['i', 'u']);
  assert.deepEqual(withoutTooltip(find(off, byAttr('data-testid', 'inspector-pan'))).map(sig), ['u']);
  // Another track's ghosts stay off this track's sliders.
  const other = renderReview([keysTrack(), voxTrack()], T.lead, [{ kind: 'gain', step: 3, trackId: T.keys, before: -8000, after: -6000 }]);
  assert.equal(findAll(other, byClass('ghost-thumb')).length, 0);
});

test('the slider ghost marks are drawn on the --ai tokens, the thumb in the strip\'s .cap.ghost look (shell.css)', () => {
  const renderer = path.resolve(__dirname, '..', '..', '..', 'renderer');
  const css = fs.readFileSync(path.join(renderer, 'shell.css'), 'utf8');
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, selector);
    return css.slice(start + selector.length + 2, css.indexOf('}', start));
  };
  const squash = (decl: string) => decl.replace(/\s+/g, '');
  const capGhost = /\.cap\.ghost\{([^}]*)\}/.exec(fs.readFileSync(path.join(renderer, 'ui', 'lower-zone.css'), 'utf8'))![1]!;
  const thumb = squash(rule('.hs > .ghost-thumb'));
  // The strip's ghost cap's hatch, dashed violet edge and glow, declaration for declaration.
  for (const decl of capGhost.split(';')) assert.ok(thumb.includes(squash(decl)), decl);
  for (const selector of ['.hs > .ghost-line', '.hs > .ghost-tick', '.hs > .ghost-tick::after']) assert.match(rule(selector), /background: var\(--ai\)/, selector);
  // No literal colour: the --ai tokens only.
  for (const selector of ['.hs > .ghost-thumb', '.hs > .ghost-line', '.hs > .ghost-tick', '.hs > .ghost-tick::after']) assert.doesNotMatch(rule(selector), /#[0-9a-f]{3,8}\b|rgb\(/i, selector);
});

test('a pending mute or solo puts the dashed ring on the Inspector\'s M or S (.msr.ghost), as on the header and the strip', () => {
  const zone = renderReview([keysTrack()], T.keys, [
    { kind: 'mute', step: 3, trackId: T.keys, before: false, after: true },
    { kind: 'solo', step: 4, trackId: T.keys, before: false, after: true },
  ]);
  const mute = find(zone, byAttr('data-testid', 'inspector-mute'));
  const solo = find(zone, byAttr('data-testid', 'inspector-solo'));
  assert.deepEqual(classes(mute).sort(), ['ghost', 'm', 'msr']);
  assert.deepEqual(classes(solo).sort(), ['ghost', 'msr', 's']);
  assert.equal(mute.attrs['data-ghost'], '3');
  assert.equal(solo.attrs['data-ghost'], '4');
  const plain = renderReview([keysTrack()], T.keys, [{ kind: 'solo', step: 4, trackId: T.keys, before: false, after: true }]);
  assert.ok(!classes(find(plain, byAttr('data-testid', 'inspector-mute'))).includes('ghost'));
});

const fxTrack = (): TrackEntity => ({ ...track(T.fx), name: 'FX', gainMilliDb: -12000, mute: true });
const riser = () => clip(RISER, T.fx, 'med_fx', String(5 * BAR), '0', String(2 * BAR));
const pendingRows = (zone: Element) => findAll(find(zone, byAttr('data-part', 'inspector-agent-changes')), byAttr('data-testid')).map((el) => el.attrs['data-testid']!).filter((id) => id.startsWith('agent-pending-'));

test('what is pending on a track is every ticked step of the plan under review on it, its clips\' steps too, with the ghosts shown or not', () => {
  // Step 5 unmutes FX, step 6 moves the Riser, a clip on FX (the step names the clip only).
  const shown = renderReview([fxTrack()], T.fx, [{ kind: 'mute', step: 5, trackId: T.fx, before: true, after: false }], undefined, { clips: [riser()] });
  assert.deepEqual(pendingRows(shown), ['agent-pending-5', 'agent-pending-6']);
  // The ghosts toggled off (Ctrl+Alt+G): the plan is still pending.
  const hidden = renderReview([fxTrack()], T.fx, [], undefined, { clips: [riser()] });
  assert.deepEqual(pendingRows(hidden), ['agent-pending-5', 'agent-pending-6']);
  // An unticked step is not what approving would do.
  const ticked = renderReview([fxTrack()], T.fx, [], undefined, { clips: [riser()], ticked: new Set([0, 1, 2, 3, 5]) });
  assert.deepEqual(pendingRows(ticked), ['agent-pending-6']);
  // A track whose only pending change is a clip's: its row, not "No pending change".
  const onlyClip = renderReview([fxTrack()], T.fx, [], undefined, { clips: [riser()], ticked: new Set([5]) });
  assert.deepEqual(pendingRows(onlyClip), ['agent-pending-6']);
  assert.equal(text(find(find(onlyClip, byAttr('data-part', 'inspector-agent-changes')), byClass('sum'))), '1 pending');
});

test('an applied plan that only changed a track\'s clips is listed as touching it', () => {
  const trimmed = { schema: 'siann.plan.v1', hash: hashOf('e'), state: 'applied', appliedRevision: 'r35', baseRevision: 'r34', steps: [{ op: 'clip.trim', clipId: RISER, sourceStart: '0', length: String(BAR) }], readSet: [], writeSet: [], stale: [] };
  const zone = renderReview([fxTrack()], T.fx, [], undefined, { clips: [riser()], extra: [trimmed] });
  const row = find(zone, byAttr('data-testid', `agent-change-${'e'.repeat(8)}`));
  assert.equal(text(find(row, byClass('mono'))), 'r35');
  // A plan that touched neither the track nor its clips is not.
  assert.equal(findAll(renderReview([keysTrack()], T.keys, [], undefined, { clips: [riser()], extra: [trimmed] }), byAttr('data-testid', `agent-change-${'e'.repeat(8)}`)).length, 0);
});

// ---- m5b-ui-inserts-master: the Inserts section, inspector-a's
// sec('Inserts', ...): .sec with its head (the chevron, the title, the count
// or "None") and the "+" beside it, .sec-b with a .islot per slot in the
// track's inserts order, each the bypass dot, the name and the mockup's
// <em>e</em> (m5c-ui-channel-inspector (h): Remove and Replace in its menu
// and Delete), no empty slot; with none, the hint line. Open by itself when
// the track has an insert. Without plugins the section is left out.

const islot = (id: string, name: string, bypass = false): PluginSlotEntity => ({
  schema: 'siann.entity.plugin_slot.v1',
  id,
  trackId: 'trk_a',
  format: 'clap',
  uid: `org.test.${id}`,
  name,
  path: `/plugins/${id}.clap`,
  bypass,
});

test('the Inserts section is sec(\'Inserts\'): its head with the count and the +, a .islot per slot with its dot and e, no empty slot', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const withTwo: TrackEntity = { ...vox(), inserts: ['slt_2', 'slt_1'] };
    const app = find(render([withTwo], { locale, slots: [islot('slt_1', 'Comp'), islot('slt_2', 'De-ess')] }), byAttr('data-part', 'inspector-inserts'));
    const mockup = find(mockupZone(lang), byAttr('data-part', 'inspector-inserts'));
    assert.equal(sig(app), 'div.sec', 'two inserts: open by itself');
    assert.deepEqual(elements(app).map(sig), ['button.sec-h', 'button.plus', 'div.sec-b']);
    const [head, plus, body] = elements(app);
    const [mHead, mBody] = elements(mockup);
    assert.equal(text(head!), text(mHead!), `${locale}: the title and the count 2`);
    assert.ok(classes(find(head!, byClass('sum'))).includes('count'), 'a count never shortens');
    assert.equal(plus!.attrs['data-testid'], 'inspector-inserts-add');
    assert.equal(plus!.attrs['aria-label'], translator(locale)('inserts.addTo', { track: 'Vox Lead' }));
    assert.equal(plus!.attrs.title, plus!.attrs['aria-label']);
    assert.deepEqual(elements(plus!).map(sig), ['svg.i.s']);
    const slots = elements(body!);
    assert.deepEqual(slots.map(sig), ['div.insert-slot.islot', 'div.insert-slot.islot']);
    const [first, second] = slots;
    assert.equal(text(find(first!, byClass('islot-name'))), 'De-ess', 'signal order');
    assert.equal(text(find(second!, byClass('islot-name'))), 'Comp');
    // The mockup's em is the e control's place.
    const em = find(first!, (el) => el.tag === 'em');
    assert.equal(text(em), text(find(elements(mBody!)[0]!, (el) => el.tag === 'em')));
    const e = find(em, (el) => el.tag === 'button');
    assert.equal(e.attrs['data-testid'], 'islot-edit-slt_2');
    assert.equal(text(e), 'e');
    // The bypass dot; no Remove button (its menu and Delete).
    const dot = find(first!, byAttr('data-testid', 'islot-bypass-slt_2'));
    assert.equal(sig(dot), 'button.pw');
    assert.equal(dot.attrs['aria-pressed'], 'false');
    assert.equal(findAll(first!, byAttr('data-testid', 'islot-remove-slt_2')).length, 0);
    assert.equal(find(first!, byAttr('data-testid', 'islot-open-slt_2')).attrs['aria-haspopup'], 'menu');
  }
});

test('the Inserts section lists every slot without a limit; with none it is shut and says None, open it says so in a hint', () => {
  const ids = ['s1', 's2', 's3', 's4', 's5', 's6'];
  const many: TrackEntity = { ...vox(), inserts: ids };
  const body = find(find(render([many], { slots: ids.map((id) => islot(id, id.toUpperCase())) }), byAttr('data-part', 'inspector-inserts')), byClass('sec-b'));
  assert.deepEqual(elements(body).map(sig), ids.map(() => 'div.insert-slot.islot'));
  for (const [locale, none, hint] of [['en', 'None', 'No inserts yet.'], ['zh-Hant', '沒有', '還沒有插入效果。']] as const) {
    const shut = find(render([vox()], { locale }), byAttr('data-part', 'inspector-inserts'));
    assert.equal(sig(shut), 'div.sec.shut');
    assert.deepEqual(elements(shut).map(sig), ['button.sec-h', 'button.plus']);
    assert.equal(text(find(shut, byClass('sum'))), none, locale);
    const open = find(render([vox()], { locale, sections: { inserts: true } }), byAttr('data-part', 'inspector-inserts'));
    assert.deepEqual(elements(find(open, byClass('sec-b'))).map(sig), ['div.hint']);
    assert.equal(text(find(open, byClass('hint'))), hint, `${locale}: inspector-a's hint`);
  }
});

test('without plugins the Inserts section is left out, and the old box rules are gone from shell.css', () => {
  const noPlugins = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-no-plugins.json'), 'utf8')) as Capabilities;
  const app = render([vox()], { caps: noPlugins });
  assert.equal(findAll(app, byAttr('data-part', 'inspector-inserts')).length, 0);
  assertNoBox(app, 'no plugins');
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  assert.doesNotMatch(css, /\.inspector-hold/);
});

test('a missing plugin shows its state in words, not the engine\'s code (engine.status plugins[]; m5c-ui-inserts D9)', () => {
  const withOne: TrackEntity = { ...vox(), inserts: ['slt_1'] };
  const status = parseEngineStatus({
    device: null,
    xruns: '0',
    plugins: [{ slotId: 'slt_1', trackId: 'trk_a', format: 'clap', uid: 'org.x', state: 'missing', error: { code: 'plugin_not_approved', message: 'org.x is not approved' } }],
  });
  const actions = { editorOpen: () => false, subscribe: () => () => undefined, getVersion: () => 0 } as unknown as PluginActions;
  const host = { actions, picker: {} as PickerController, status: { subscribe: () => () => undefined, getSnapshot: () => status } } as unknown as InsertsHost;
  const markup = parse(
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={FULL}>
        <InsertsContext.Provider value={host}>
          <Inspector client={fakeClient([withOne], [], [islot('slt_1', 'Comp')])} gestures={gestures} trackId="trk_a" />
        </InsertsContext.Provider>
      </CapabilitiesContext.Provider>,
    ),
  );
  const slot = find(markup, byAttr('data-testid', 'islot-slt_1'));
  assert.ok(classes(slot).includes('missing'));
  assert.equal(slot.attrs['data-state'], 'missing');
  assert.equal(text(find(slot, byClass('islot-state'))), 'Locked');
  assert.equal(slot.attrs.title, 'Comp · Not allowed to load yet. The project uses it, but you have not allowed it on this computer.');
});

test('a slot ghost in the Inspector: a dashed slot numbered by its step, a dimmed removal, a ring on bypass', () => {
  const withTwo: TrackEntity = { ...vox(), inserts: ['slt_1', 'slt_2'] };
  const ghosts: Ghost[] = [
    { kind: 'insert-remove', step: 2, trackId: 'trk_a', slotId: 'slt_1' },
    { kind: 'insert-bypass', step: 3, trackId: 'trk_a', slotId: 'slt_2', before: false, after: true },
    { kind: 'insert-add', step: 4, trackId: 'trk_a', slotId: 'slt_7', name: 'Limiter', index: 2 },
  ];
  const body = find(find(render([withTwo], { slots: [islot('slt_1', 'Comp'), islot('slt_2', 'EQ')], ghosts }), byAttr('data-part', 'inspector-inserts')), byClass('sec-b'));
  assert.deepEqual(elements(body).map(sig), ['div.ghost-removed.insert-slot.islot', 'div.insert-slot.islot', 'div.ghost.islot']);
  const [removed, bypassed, added] = elements(body);
  assert.equal(removed!.attrs['data-ghost'], '2');
  assert.ok(classes(find(bypassed!, byAttr('data-testid', 'islot-bypass-slt_2'))).includes('ghost'));
  assert.equal(text(find(added!, byClass('stepn'))), '4');
  assert.equal(text(find(added!, byClass('islot-name'))), 'Limiter');
});

test('a stored gain above +6 dB pins the thumb at the end and warns on the value', () => {
  const [row] = findAll(render([{ ...vox(), gainMilliDb: 9000 }]), byClass('i-row'));
  const [, hs, value] = elements(row!);
  assert.equal(styleOf(withoutTooltip(hs!)[1]!, 'left'), '100.0%');
  assert.equal(text(value!), '+9.0 dB');
  assert.ok(classes(value!).includes('warn'));
  assert.ok(classes(hs!).includes('warn'));
});

// ---- m5b-ui-sends-buses (UI redesign 3.0, 3.4; 10.11, 25). The Routing
// section is sec('Routing', ...): .sec > button.sec-h (the summary "Input ->
// Output"), .sec-b with two .irow, each a label and a .pick (In: the input
// selector of m5b-ui-recording; Out: the output selector, the master and the
// buses in busOrder), data-part inspector-routing, shut by default; a row
// that cannot be is left out, and with neither the section is. The Sends
// section is sec('Sends', body, count): a .islot per send in the track's
// sends order, the count or "None" at the right of the head and the "+"
// beside it, open by itself with a send (m5c-ui-channel-inspector). Without
// features.sends or send.add it is left out.

const mockupSec = (id: string, lang = 'en') => find(mockupZone(lang), byAttr('data-part', id));

test('the Routing section is sec(\'Routing\'): shut with its summary; open, In and Out rows of a label and a .pick, against the mockup\'s markup', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const routed: TrackEntity = { ...vox(), output: { busId: 'bus_v' } };
    const shut = find(render([routed], { locale, buses: [bus('bus_d', 'Delay'), bus('bus_v', 'Verb')] }), byAttr('data-part', 'inspector-routing'));
    assert.equal(sig(shut), 'div.sec.shut', 'shut by default');
    assert.deepEqual(elements(shut).map(sig), ['button.sec-h']);
    const sum = find(shut, byClass('sum'));
    assert.match(text(sum), / → Verb$/, `${locale}: the input, then the output`);
    assert.equal(sum.attrs.title, text(sum), 'its whole text in the tooltip');
    assert.ok(!classes(sum).includes('count'));
    const app = find(render([routed], { locale, buses: [bus('bus_d', 'Delay'), bus('bus_v', 'Verb')], sections: { routing: true } }), byAttr('data-part', 'inspector-routing'));
    const mockup = mockupSec('inspector-routing', lang);
    assert.equal(sig(app), sig(mockup));
    const [head, body] = elements(app);
    const [mHead, mBody] = elements(mockup);
    assert.ok(text(head!).startsWith(text(mHead!)), `${locale}: the title`);
    // The In and Out rows are the mockup's; the level row under In
    // (m5c-ui-io-names) and the monitoring latency's .mini after them are the
    // UX review's (audio-setup, record-path and track-io; m5c-ui-record-path).
    // The In row's .pick is track-io's button (recording-port.test.tsx).
    assert.deepEqual([elements(body!)[0]!, elements(body!)[2]!].map(sig), elements(mBody!).map(sig));
    assert.deepEqual(elements(body!).map(sig), ['div.irow', 'div.irow.meter', 'div.irow', 'div.mini.monitor-latency']);
    const [inRow, , outRow] = elements(body!);
    const [mIn, mOut] = elements(mBody!);
    assert.deepEqual(elements(outRow!).map(sig), elements(mOut!).map(sig), locale);
    for (const [row, m] of [[inRow!, mIn!], [outRow!, mOut!]] as const) {
      assert.equal(text(elements(row)[0]!), text(elements(m)[0]!), `${locale}: the label`);
      assert.ok(findAll(find(row, byClass('pick')), (el) => el.tag === 'svg').length === 1, 'the chevron');
    }
    assert.equal(outRow!.attrs['data-testid'], 'inspector-out-row');
    assert.equal(text(find(outRow!, byClass('pick-name'))), 'Verb');
    // m5c-ui-sends: a button over the .pick that opens the output menu.
    const opener = find(outRow!, byAttr('data-testid', 'inspector-output'));
    assert.equal(opener.tag, 'button');
    assert.equal(opener.attrs['aria-haspopup'], 'menu');
    assert.equal(findAll(outRow!, (el) => el.tag === 'select').length, 0);
  }
  // A track on the master reads the master's name.
  const master = find(render([vox()], { buses: [bus('bus_v', 'Verb')], sections: { routing: true } }), byAttr('data-testid', 'inspector-out-row'));
  assert.equal(text(find(master, byClass('pick-name'))), 'Master');
});

test('the Routing section by capability: In only, Out only, both; neither leaves it out', () => {
  const noRecording: Capabilities = { ...FULL, features: { ...FULL.features, recording: false, monitoring: false } };
  const noBuses: Capabilities = { ...FULL, features: { ...FULL.features, buses: false, sends: false } };
  const neither: Capabilities = { ...noBuses, features: { ...noBuses.features, recording: false, monitoring: false } };
  const section = (caps: Capabilities | null) => findAll(render([vox()], { caps, sections: { routing: true } }), byAttr('data-part', 'inspector-routing'))[0];
  const rows = (caps: Capabilities | null) => {
    const sec = section(caps);
    return sec ? elements(find(sec, byClass('sec-b'))) : null;
  };
  // Out only: no In row; the summary is the output's name alone.
  const outOnly = rows(noRecording)!;
  assert.deepEqual(outOnly.map((el) => el.attrs['data-testid']), ['inspector-out-row']);
  assert.equal(text(find(section(noRecording)!, byClass('sum'))), 'Master');
  // In only: no Out row (the monitoring latency stays: features.monitoring).
  const inOnly = rows(noBuses)!;
  assert.deepEqual(inOnly.map((el) => el.attrs['data-testid']), ['inspector-in-row', 'inspector-input-level', 'monitor-latency']);
  assert.doesNotMatch(text(find(section(noBuses)!, byClass('sum'))), /→/);
  // Neither: no section.
  for (const caps of [neither, null]) assert.equal(section(caps), undefined);
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  assert.doesNotMatch(css, /--hold-inspector-routing-h/);
});

test('the Sends section is sec(\'Sends\', body, count): open with a send, a .islot per send of the dot, the name and the value; the + at the head', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const sends = [send('snd_1', 'trk_a', 'bus_v', -6000, false, true), send('snd_2', 'trk_a', 'bus_d', 0, true, false)];
    const withTwo: TrackEntity = { ...vox(), sends: ['snd_2', 'snd_1'] };
    const app = find(render([withTwo], { locale, buses: [bus('bus_v', 'Verb'), bus('bus_d', 'Delay')], sends }), byAttr('data-part', 'inspector-sends'));
    const mockup = mockupSec('inspector-sends', lang);
    assert.equal(sig(app), 'div.sec', 'open by itself');
    assert.deepEqual(elements(app).map(sig), ['button.sec-h', 'button.plus', 'div.sec-b']);
    const [head, plus, body] = elements(app);
    const [mHead] = elements(mockup);
    assert.equal(text(head!), text(mHead!).replace(/0$/, '2'), `${locale}: the title and the count`);
    assert.equal(plus!.attrs['data-testid'], 'inspector-sends-add');
    assert.equal(plus!.attrs['aria-haspopup'], 'menu');
    assert.deepEqual(elements(body!).map(sig), ['div.islot.off.send-slot', 'div.islot.send-slot']);
    const [first, second] = elements(body!);
    assert.equal(text(find(first!, byClass('islot-name'))), 'Delay', 'the track\'s sends order');
    // The on dot only: PRE/POST and Remove are in the send's menu (m5c-ui-channel-inspector (h)).
    assert.deepEqual(findAll(second!, (el) => el.tag === 'button').map((b) => [sig(b), b.attrs['data-testid']]), [['button.on.pw', 'islot-send-on-snd_1']]);
    const level = find(second!, byClass('islot-name'));
    assert.equal(level.attrs.role, 'slider');
    assert.equal(level.attrs['aria-valuetext'], '-6.0 dB');
    // inspector-a writes the value whole ("-12.0 dB"): one decimal and the unit (11.1 (h)).
    assert.equal(text(find(second!, byClass('v'))), '-6.0 dB', `${locale}: the value whole, with its unit`);
    assert.equal(find(second!, byClass('v')).attrs['data-testid'], 'islot-send-value-snd_1');
    assert.equal(text(find(first!, byClass('v'))), `${locale === 'en' ? 'pre' : '前'} 0.0 dB`, `${locale}: the pre mark, a space, the value whole`);
    assert.deepEqual(elements(second!).filter((el) => !classes(el).includes('value-tooltip')).map(sig), ['button.on.pw', 'span.islot-name.send-level', 'span.v']);
  }
  // No send: shut with None; open it says so in a hint.
  for (const [locale, none, hint] of [['en', 'None', 'No sends yet.'], ['zh-Hant', '沒有', '還沒有傳送。']] as const) {
    const shut = find(render([vox()], { locale }), byAttr('data-part', 'inspector-sends'));
    assert.equal(sig(shut), 'div.sec.shut');
    assert.equal(text(find(shut, byClass('sum'))), none);
    const open = find(render([vox()], { locale, sections: { sends: true } }), byAttr('data-part', 'inspector-sends'));
    assert.equal(text(find(open, byClass('hint'))), hint);
  }
  // No bus to send to: the + opens the menu that adds one (m5c-ui-sends);
  // on an engine without bus.add it is aria-disabled with the reason.
  const lone = find(find(render([vox()]), byAttr('data-part', 'inspector-sends')), byClass('plus'));
  assert.ok(!('aria-disabled' in lone.attrs));
  assert.equal(lone.attrs['aria-haspopup'], 'menu');
  const noBusAdd: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'bus.add') };
  const stuck = find(find(render([vox()], { caps: noBusAdd }), byAttr('data-part', 'inspector-sends')), byClass('plus'));
  assert.equal(stuck.attrs['aria-disabled'], 'true');
  assert.equal(stuck.attrs.title, 'Add a bus to send to');
});

test('without features.sends or send.add the Sends section is left out', () => {
  for (const caps of [
    { ...FULL, features: { ...FULL.features, sends: false } },
    { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'send.add') },
  ] as Capabilities[]) {
    const app = render([vox()], { caps, buses: [bus('bus_v', 'Verb')] });
    assert.equal(findAll(app, byAttr('data-part', 'inspector-sends')).length, 0);
    assertNoBox(app, 'no sends');
  }
});

test('a send ghost in the Inspector: a dashed slot numbered by its step; a removed send dims', () => {
  const ghosts: Ghost[] = [
    { kind: 'send-add', step: 4, sendId: 'snd_9', trackId: 'trk_a', busId: 'bus_v', busName: 'Verb' },
    { kind: 'send-remove', step: 5, sendId: 'snd_1', trackId: 'trk_a', busId: 'bus_v', cascade: true },
  ];
  const body = find(find(render([{ ...vox(), sends: ['snd_1'] }], { buses: [bus('bus_v', 'Verb')], sends: [send('snd_1', 'trk_a', 'bus_v')], ghosts }), byAttr('data-part', 'inspector-sends')), byClass('sec-b'));
  assert.deepEqual(elements(body).map(sig), ['div.ghost-removed.islot.send-slot', 'div.ghost.islot']);
  assert.equal(text(find(elements(body)[1]!, byClass('stepn'))), '4');
  assert.equal(elements(body)[0]!.attrs['data-ghost'], '5');
});


// m6a-ui-automation (UI redesign 3.5): sec('Automation','',L('Read')), its head
// toggling like the Notepad's; the body (the app's own, the mockup draws it
// shut) holds the write mode and Trim, shown from the selected track's arm
// state while it is armed, else from the app's choice.
const TRK = 'track:trk_a';
const automation = (root: Element) => find(root, byAttr('data-part', 'inspector-automation'));

test('the Automation section: the head with the read state and the write mode at its right, shut by default', () => {
  for (const [locale, lang, sum] of [['en', 'en', 'Read · Touch'], ['zh-Hant', 'zh-TW', '讀取 · 觸控']] as const) {
    const app = automation(render([vox()], { locale, lanes: [lane('l1', TRK, 'gain')] }));
    const mockup = automation(mockupZone(lang));
    assert.equal(sig(app), sig(mockup));
    const [head, ...body] = elements(app);
    const [mHead] = elements(mockup);
    assert.deepEqual(body, [], 'shut: no body');
    assert.equal(sig(head!), 'button.sec-h');
    assert.equal(head!.attrs['data-testid'], 'inspector-automation-toggle');
    // The old mockup's title, then inspector-a's summary (讀取 · 觸控).
    const mTitle = mHead!.children.filter((c) => typeof c === 'string').join('');
    assert.equal(text(head!), `${mTitle}${sum}`, locale);
    assert.equal(head!.attrs['aria-expanded'], 'false');
  }
  const off = automation(render([vox()], { lanes: [lane('l1', TRK, 'gain', [], false)] }));
  assert.equal(text(find(off, byClass('sum'))), 'Off · Touch');
  assert.equal(text(find(automation(render([vox()])), byClass('sum'))), 'Off · Touch', 'no lane reads');
  assert.equal(text(find(automation(render([vox()], { caps: withoutAutomation(FULL, 'writePasses') })), byClass('sum'))), 'Off', 'without write passes, the read state alone');
});

test('open, the section holds the mode and Trim: the app\'s choice, or the selected track\'s armed mode', () => {
  const at = (root: Element, id: string) => find(root, byAttr('data-testid', id));
  const open = automation(render([vox()], { sections: { automation: true } }));
  assert.equal(sig(open), 'div.sec');
  const mode = at(open, 'automation-mode');
  assert.equal(mode.tag, 'select');
  assert.deepEqual(findAll(mode, (el) => el.tag === 'option').map((o) => [o.attrs.value, text(o)]), [['write', 'Write'], ['touch', 'Touch'], ['latch', 'Latch']]);
  assert.equal(text(find(open, byClass('pick-name'))), 'Touch');
  const trim = at(open, 'automation-trim');
  assert.equal(trim.attrs.role, 'switch');
  assert.equal(trim.attrs['aria-checked'], 'false');
  assert.ok(!('aria-disabled' in trim.attrs));
  const armed = automation(render([vox()], { sections: { automation: true }, armed: [{ target: { ref: TRK, param: 'gain' }, mode: 'latch', trim: true }] }));
  assert.equal(text(find(armed, byClass('pick-name'))), 'Latch');
  assert.equal(at(armed, 'automation-trim').attrs['aria-checked'], 'true');
  const write = automation(render([vox()], { sections: { automation: true }, armed: [{ target: { ref: TRK, param: 'gain' }, mode: 'write', trim: false }] }));
  assert.equal(at(write, 'automation-trim').attrs['aria-disabled'], 'true');
  assert.equal(at(write, 'automation-trim').attrs.title, translator('en')('automation.reason.trimWrite'));
});

test('without the write passes W is left out and the section has its head only; without the lanes both are', () => {
  const noWrite = render([vox()], { sections: { automation: true }, caps: withoutAutomation(FULL, 'writePasses') });
  assert.ok(find(noWrite, byAttr('data-part', 'inspector-read')));
  assert.equal(findAll(noWrite, byAttr('data-part', 'inspector-write')).length, 0);
  assert.equal(elements(automation(noWrite)).length, 1, 'the head only');
  const none = render([vox()], { caps: withoutAutomation(FULL, 'lanes') });
  assert.equal(findAll(none, byAttr('data-part', 'inspector-read')).length, 0);
  assert.equal(findAll(none, byAttr('data-part', 'inspector-write')).length, 0);
  assert.equal(findAll(none, byAttr('data-part', 'inspector-automation')).length, 0);
  assertNoBox(none, 'no lanes');
});


// ---- m5c-ui-channel-inspector (UI redesign 11.1 "The Channel zone and the
// Inspector" (e)-(j); the arrange mockup's inspector-a): every head is one
// button (chevron, title, span.sum) with aria-expanded; the stored value of
// siann.layout.v1 wins, else the automatic rule; a click reports the toggle,
// Ctrl-click (Cmd-click on macOS) that section alone; "+" is a sibling of the
// head and does not toggle; with no track the empty state.

test('every head is inspector-a\'s: one button with the chevron, the title and the summary; aria-expanded follows the section', () => {
  const app = render([vox()], { lanes: [lane('l1', 'track:trk_a', 'gain')] });
  for (const sec of findAll(app, byClass('sec'))) {
    const head = elements(sec)[0]!;
    assert.equal(sig(head), 'button.sec-h', sec.attrs['data-part']);
    assert.equal(head.attrs.type, 'button');
    assert.deepEqual(elements(head).map(sig).map((s) => s.replace('.count', '')), ['svg.ch.i.s', 'span.sum'], sec.attrs['data-part']);
    assert.equal(head.attrs['aria-expanded'], String(!classes(sec).includes('shut')));
    // A shut section has no body (inspector-a hides it).
    if (classes(sec).includes('shut')) assert.equal(findAll(sec, byClass('sec-b')).length, 0);
  }
  // Only Inserts and Sends carry the +.
  assert.deepEqual(findAll(app, byClass('plus')).map((el) => el.attrs['data-testid']), ['inspector-inserts-add', 'inspector-sends-add']);
});

test('the open state: a stored value wins over the automatic rule, both ways, for every section', () => {
  const sends = [send('snd_1', 'trk_a', 'bus_v')];
  const full = { slots: [islot('slt_1', 'Comp')], buses: [bus('bus_v', 'Verb')], sends, lanes: [lane('l1', 'track:trk_a', 'gain')] };
  const busy: TrackEntity = { ...vox(), inserts: ['slt_1'], sends: ['snd_1'], notes: 'Double at 17.' };
  const shut = (root: Element) => Object.fromEntries(findAll(root, byClass('sec')).map((s) => [s.attrs['data-part'], classes(s).includes('shut')]));
  // Automatic: an insert and a send open theirs; Routing, Automation and Notepad stay shut.
  assert.deepEqual(shut(render([busy], full)), { 'inspector-routing': true, 'inspector-inserts': false, 'inspector-sends': false, 'inspector-automation': true, 'inspector-notepad': true });
  const allOpen = { routing: true, inserts: true, sends: true, automation: true, notepad: true };
  assert.deepEqual(shut(render([{ ...vox(), notes: '' }], { ...full, sections: allOpen })), { 'inspector-routing': false, 'inspector-inserts': false, 'inspector-sends': false, 'inspector-automation': false, 'inspector-notepad': false });
  const allShut = { routing: false, inserts: false, sends: false, automation: false, notepad: false };
  assert.deepEqual(shut(render([busy], { ...full, sections: allShut })), { 'inspector-routing': true, 'inspector-inserts': true, 'inspector-sends': true, 'inspector-automation': true, 'inspector-notepad': true });
});

test('the Notepad\'s summary is the note\'s first line, its whole text in the tooltip', () => {
  const app = render([{ ...vox(), notes: 'Double the chorus vocal at bar 17.\r\nKeep the breath.' }]);
  const sum = find(find(app, byAttr('data-part', 'inspector-notepad')), byClass('sum'));
  assert.equal(text(sum), 'Double the chorus vocal at bar 17.');
  assert.equal(sum.attrs.title, 'Double the chorus vocal at bar 17.');
  assert.equal(text(find(find(render([vox()]), byAttr('data-part', 'inspector-notepad')), byClass('sum'))), '', 'no note, no summary');
});

test('the head\'s click reports the toggle, Ctrl-click (Cmd-click on macOS) that section alone; the + does not toggle', () => {
  // The handlers are React's; their wiring is read from the rendered tree by the e2e spec (inspector.spec.ts).
  // Here: every head is a button with its test id, and the + is outside it.
  const app = render([vox()], { lanes: [lane('l1', 'track:trk_a', 'gain')] });
  const heads = findAll(app, byClass('sec-h')).map((h) => h.attrs['data-testid']);
  assert.deepEqual(heads, ['inspector-routing-toggle', 'inspector-inserts-toggle', 'inspector-sends-toggle', 'inspector-automation-toggle', 'inspector-notepad-toggle']);
  for (const head of findAll(app, byClass('sec-h'))) assert.equal(findAll(head, byClass('plus')).length, 0, 'the + is not nested in the head');
});

// inspector-a's #inspEmpty, its template as the mockup's script writes it.
const ARRANGE = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const EMPTY = find(parse(/\$\('#inspEmpty'\)\.innerHTML=head\+`([\s\S]*?)`;/.exec(ARRANGE)![1]!.replace(/\$\{ic\([^}]*\)\}/g, '<svg class="i s"></svg>')), byClass('i-empty'));

test('nothing selected: inspector-a\'s empty state, the project\'s facts, Add Track with its key, the key rows from the preset', () => {
  const ids = ['t1', 't2', 't3', 't4', 't5', 't6', 't7'];
  const tracks = ids.map((id) => ({ ...track(id), name: id }));
  const clips = [clip('c1', 't1', 'm1', '0', '0', String(48000 * 32))];
  for (const [locale, words] of [
    ['en', { title: 'No track selected', counts: '7 tracks · 1 bus', length: '16 bars · 0:32', add: 'Add Track', keys: ['Mute / Solo', 'Record enable', 'Key Commands'] }],
    ['zh-Hant', { title: '沒有選取音軌', counts: '7 條 · 1 個匯流排', length: '16 小節 · 0:32', add: '新增音軌', keys: ['靜音 / 獨奏', '錄音待命', '按鍵指令一覽'] }],
  ] as const) {
    const app = render(tracks, { trackId: null, locale, clips, buses: [bus('bus_v', 'Verb')], onAddTrack: () => undefined });
    const empty = find(app, byClass('i-empty'));
    assert.deepEqual(elements(empty).map(sig), elements(EMPTY).map(sig), 'h3, dl, the button, the key list');
    const [h3, dl, button, ul] = elements(empty);
    assert.equal(text(h3!), words.title);
    if (locale === 'zh-Hant') {
      assert.equal(text(h3!), text(elements(EMPTY)[0]!));
      // The sentence between the title and the facts.
      assert.equal(empty.children.filter((c) => typeof c === 'string').join('').trim(), EMPTY.children.filter((c) => typeof c === 'string').join('').trim());
      assert.deepEqual(findAll(dl!, (el) => el.tag === 'dt').map(text), findAll(elements(EMPTY)[1]!, (el) => el.tag === 'dt').map(text));
    }
    const dds = findAll(dl!, (el) => el.tag === 'dd');
    assert.deepEqual(dds.map(text), ['Song', words.counts, words.length, '120.00', '48 kHz'], locale);
    assert.deepEqual(dds.map((dd) => classes(dd).includes('mono')), [false, false, true, true, true], 'inspector-a\'s mono figures');
    assert.equal(sig(button!), 'button.btn');
    assert.equal(button!.attrs['data-testid'], 'inspector-add-track');
    assert.equal(text(find(button!, (el) => el.tag === 'kbd')), formatChord(chordsOf('track.add')[0]!, currentPlatform()));
    assert.ok(text(button!).startsWith(words.add));
    const rows = findAll(ul!, (el) => el.tag === 'li');
    assert.deepEqual(rows.map((li) => text(elements(li)[0]!)), [...words.keys]);
    const [ms, rec, help] = rows.map((li) => text(find(li, (el) => el.tag === 'kbd')));
    const key = (id: CommandId) => formatChord(chordsOf(id)[0]!, currentPlatform());
    assert.equal(ms, `${key('track.muteSelected')} / ${key('track.soloSelected')}`);
    assert.equal(rec, key('track.recordEnable'));
    assert.equal(help, locale === 'en' ? 'Help menu' : '說明選單');
    assertNoBox(app, locale);
  }
});

test('the empty state by capability: no Add Track without track.add, no Record enable row without recording', () => {
  const noAdd: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'track.add') };
  assert.equal(findAll(render([], { trackId: null, caps: noAdd, onAddTrack: () => undefined }), byAttr('data-testid', 'inspector-add-track')).length, 0);
  assert.equal(findAll(render([], { trackId: null }), byAttr('data-testid', 'inspector-add-track')).length, 0, 'nothing to call');
  const noRecording: Capabilities = { ...FULL, features: { ...FULL.features, recording: false } };
  const rows = findAll(render([], { trackId: null, caps: noRecording }), (el) => el.tag === 'li').map((li) => text(elements(li)[0]!));
  assert.deepEqual(rows, ['Mute / Solo', 'Key Commands']);
  // An empty session: no clips, the length 0.
  const dds = findAll(render([], { trackId: null }), (el) => el.tag === 'dd').map(text);
  assert.deepEqual(dds, ['Song', '0 tracks · 0 buses', '0 bars · 0:00', '120.00', '48 kHz']);
});

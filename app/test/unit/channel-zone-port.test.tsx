// The Channel zone (m5c-ui-channel-inspector; UI redesign 2.1, 3.4, 11.1 "The
// Channel zone and the Inspector" (b), (c); the mix-ai mockup's channel-a).
// The zone is channel-a's .cz on the selected track: the head (.zh: the
// colour dot, the name, mono or stereo), Routing, Inserts and Sends as a
// .sec-h and a .sec-b each (every slot, then the empty one), a spacer, the
// pan row, M S R W and record in one .btns, the fader, the readout and the
// name tag; a section the engine cannot show is left out (11.2), and with no
// track the zone is empty. The expectations are channel-a's markup
// (docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/mockup.html) and
// the decisions' words, not the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { installLocaleStore, localeStore } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { ChannelZone } from '../../src/renderer/mixer/ChannelZone';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { BusEntity, PluginSlotEntity, SendEntity, TrackEntity } from '../../src/renderer/model/document';
import type { GestureController } from '../../src/renderer/model/gesture-controller';
import { MeterStore } from '../../src/renderer/model/meter-store';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { RealtimeClient } from '../../src/renderer/model/realtime-client';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { GhostContext } from '../../src/renderer/plans/ghost-context';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { AutomationContext } from '../../src/renderer/shell/automation-context';
import { automationHost, withoutAutomation } from './support/automation-host';
import { recordHost } from './support/record-host';
import { byAttr, byClass, classes, elements, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { track } from './support/timeline';
import { bus, busSnapshot, send } from './support/buses';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FIXTURES = path.join(ROOT, 'app', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const NO_PLUGINS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-no-plugins.json'), 'utf8')) as Capabilities;
const MIX_AI = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
// channel-a's new zone: the second .cz of the module, 148 px.
const CHANNEL_A = (() => {
  const module = /<section data-module="channel-a">([\s\S]*?)<\/section>/.exec(MIX_AI)![1]!;
  const markup = /新設計：148 px<\/p>\s*(<div class="cz"[\s\S]*)<\/div>\s*<\/div>\s*$/.exec(module.trim())![1]!;
  return findAll(parse(markup), byClass('cz'))[0]!;
})();

const slot = (id: string, name: string, bypass = false): PluginSlotEntity => ({
  schema: 'siann.entity.plugin_slot.v1',
  id,
  trackId: 'trk_a',
  format: 'clap',
  uid: `org.test.${id}`,
  name,
  path: `/plugins/${id}.clap`,
  bypass,
});

function fakeClient(snap: Snapshot) {
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return { model, getState: () => ({ status: 'connected', legend: null }), subscribe: () => () => undefined, execute: async () => undefined } as unknown as SessionClient;
}
const gestures = {} as unknown as GestureController;
const realtime = { subscribe: () => () => undefined } as unknown as RealtimeClient;

interface Options {
  readonly trackId?: string | null;
  readonly caps?: Capabilities | null;
  readonly slots?: readonly PluginSlotEntity[];
  readonly buses?: readonly BusEntity[];
  readonly sends?: readonly SendEntity[];
  readonly locale?: Locale;
  // m6c-ui-master-channel: the zone's subject, and the master entity of the session.
  readonly subject?: 'track' | 'master';
  readonly master?: Record<string, unknown> | null;
}

function render(tracks: TrackEntity[], options: Options = {}): Element {
  const base = busSnapshot(options.buses ?? [], options.sends ?? [], tracks);
  const masterEntity = options.master ? { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: 0, ...options.master } : null;
  const snap: Snapshot = {
    ...base,
    pluginSlots: options.slots ?? [],
    ...(masterEntity ? { master: masterEntity } : {}),
    entities: { ...base.entities, ...Object.fromEntries((options.slots ?? []).map((s) => [`plugin_slot:${s.id}`, s])), ...(masterEntity ? { 'master:master': masterEntity } : {}) },
  } as Snapshot;
  const caps = options.caps === undefined ? FULL : options.caps;
  const trackId = options.trackId === undefined ? (tracks[0]?.id ?? null) : options.trackId;
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
      <RecordContext.Provider value={recordHost(snap, caps)}>
        <GhostContext.Provider value={{ ghosts: [], outline: null, pin: () => undefined }}>
          <AutomationContext.Provider value={automationHost(snap, caps)}>
            <ChannelZone client={fakeClient(snap)} gestures={gestures} realtime={realtime} store={new MeterStore(realtime)} trackId={trackId} subject={options.subject} />
          </AutomationContext.Provider>
        </GhostContext.Provider>
      </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  const before = localeStore();
  if (options.locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => options.locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return find(parse(renderToStaticMarkup(node)), byAttr('data-testid', 'channel-zone'));
  } finally {
    installLocaleStore(before);
  }
}

const vox = (): TrackEntity => ({ ...track('trk_a'), name: 'Vox Lead', channels: 1, gainMilliDb: 500, inserts: ['s1', 's2'], sends: ['snd_1', 'snd_2'] });
const fullSession = { slots: [slot('s1', 'SIANN Test Plugin'), slot('s2', 'LSP Compressor', true)], buses: [bus('bus_v', 'Verb'), bus('bus_d', 'Delay')], sends: [send('snd_1', 'trk_a', 'bus_v', -6000), send('snd_2', 'trk_a', 'bus_d', -12000, true)] };
const cz = (root: Element) => find(root, byClass('cz'));
// The part list of a .cz: its children's signatures, the spacer as "spacer".
const parts = (el: Element) => elements(el).map((child) => (child.tag === 'div' && classes(child).length === 0 ? 'spacer' : sig(child)));

test('the zone is channel-a\'s .cz: the head, the three sections, a spacer, pan, buttons, fader, readout, name tag', () => {
  const zone = render([vox()], fullSession);
  assert.deepEqual(elements(zone).map(sig), ['div.cz', 'canvas.channel-meters'], 'the zone\'s meter canvas stays beside the .cz');
  const app = cz(zone);
  // channel-a's .cz has its sections inline; the app's sit in one scrolling part (11.1 (c)).
  const mockup = parts(CHANNEL_A);
  assert.deepEqual(mockup, ['div.zh', 'div.sec-h', 'div.sec-b', 'div.sec-h', 'div.sec-b', 'div.sec-h', 'div.sec-b', 'spacer', 'div.panrow', 'div.btns', 'div.fad', 'div.readout', 'div.nametag']);
  const own = elements(app);
  assert.deepEqual(own.map(sig), ['div.zh', 'div.cz-secs', 'div.cz-gap', 'div.panrow', 'div.btns', 'div.fad', 'div.readout', 'div.nametag']);
  assert.deepEqual(elements(own[1]!).map(sig), mockup.slice(1, 7));
  assert.equal(app.attrs['data-testid'], 'channel-mixer-strip-trk_a', 'the channel- prefix of the old strip\'s id');
  assert.equal(findAll(zone, byAttr('data-part-item')).length, 0, 'not a MixConsole strip');
  assert.equal(findAll(zone, byClass('strip')).length, 0);
});

test('the head: the colour dot in the track colour, the name, mono or stereo', () => {
  for (const [locale, small] of [['en', 'Mono'], ['zh-Hant', '單聲道']] as const) {
    const zh = find(cz(render([vox()], { ...fullSession, locale })), byClass('zh'));
    assert.deepEqual(elements(zh).map(sig), ['span.tdot', 'span.nm', 'span.ch']);
    const [dot, name, ch] = elements(zh);
    assert.match(dot!.attrs.style ?? '', /var\(--track-8\)/);
    assert.equal(text(name!), 'Vox Lead');
    assert.equal(name!.attrs.dir, 'auto');
    assert.equal(name!.attrs.title, 'Vox Lead', 'a long name keeps its whole text in a tooltip');
    assert.equal(text(ch!), small, locale);
  }
  assert.equal(text(elements(find(cz(render([{ ...vox(), channels: 2 }], fullSession)), byClass('zh')))[2]!), 'Stereo');
});

test('Routing, Inserts and Sends: the titles and counts of channel-a, every slot and send, then the empty slot', () => {
  for (const [locale, words] of [
    ['en', { routing: 'Routing', inserts: 'Inserts', sends: 'Sends', insert: '+ Insert', send: '+ Send', pre: 'pre' }],
    ['zh-Hant', { routing: '路由', inserts: '插入效果', sends: '傳送', insert: '＋ 插入效果', send: '＋ 傳送', pre: '前' }],
  ] as const) {
    const secs = find(cz(render([vox()], { ...fullSession, locale })), byClass('cz-secs'));
    const [rh, rb, ih, ib, sh, sb] = elements(secs);
    assert.deepEqual(elements(rh!).map((el) => text(el)), [words.routing]);
    assert.deepEqual(elements(ih!).map((el) => text(el)), [words.inserts, '2']);
    assert.deepEqual(elements(sh!).map((el) => text(el)), [words.sends, '2']);
    // channel-a's titles in zh-TW.
    if (locale === 'zh-Hant') {
      const mh = findAll(CHANNEL_A, byClass('sec-h'));
      assert.deepEqual([rh, ih, sh].map((h) => text(elements(h!)[0]!)), mh.map((h) => text(elements(h)[0]!)));
      assert.equal(text(elements(ib!).at(-1)!), text(findAll(CHANNEL_A, byClass('empty'))[0]!), 'the empty insert slot\'s words');
      assert.equal(text(elements(sb!).at(-1)!), text(findAll(CHANNEL_A, byClass('empty'))[1]!), 'the empty send slot\'s words');
    }
    // Routing: the input slot and the output slot.
    assert.deepEqual(findAll(rb!, byAttr('data-testid')).map((el) => el.attrs['data-testid']).filter((id) => /^channel-(strip-input|output)-/.test(id!)), ['channel-strip-input-trk_a', 'channel-output-trk_a']);
    // Inserts: both slots in signal order, the bypassed one .off, then "+ Insert".
    const islots = elements(ib!);
    assert.deepEqual(islots.map((el) => el.attrs['data-testid']), ['channel-slot-s1', 'channel-slot-s2', 'channel-slot-add-trk_a-2']);
    assert.ok(classes(islots[1]!).includes('off'));
    assert.equal(text(islots[2]!), words.insert);
    // Sends: both sends, the pre-fader one with its mark, then "+ Send".
    const sslots = elements(sb!);
    assert.deepEqual(sslots.map((el) => el.attrs['data-testid']), ['channel-send-snd_1', 'channel-send-snd_2', 'channel-send-add-trk_a-2']);
    // 11.1 (b): "Pre -12.0 dB", as channel-a draws "前 −12.0 dB": the mark, a space, the value with its unit.
    assert.equal(text(find(sslots[1]!, byClass('v'))), `${words.pre} -12.0 dB`, `${locale}: the pre-fader send's value, whole`);
    assert.equal(text(find(sslots[0]!, byClass('v'))), '-6.0 dB', `${locale}: the post-fader send's value, whole`);
    assert.equal(text(sslots[2]!), words.send);
  }
});

test('Routing is channel-a\'s: a .kv row each, the label In or Out, then button.slot.route with the name', () => {
  // channel-a: <div class="kv">輸入<button class="slot route"><span class="n">…</span></button></div>, then 輸出.
  const mb = findAll(CHANNEL_A, byClass('sec-b'))[0]!;
  const mockRows = elements(mb);
  assert.deepEqual(mockRows.map(sig), ['div.kv', 'div.kv']);
  const shape = (row: Element) => [sig(row), row.children.filter((c) => typeof c === 'string').join('').trim(), elements(row).map(sig), elements(elements(row)[0]!).map(sig)];
  assert.deepEqual(mockRows.map(shape), [
    ['div.kv', '輸入', ['button.route.slot'], ['span.n']],
    ['div.kv', '輸出', ['button.route.slot'], ['span.n']],
  ]);
  for (const [locale, labels] of [
    ['en', ['In', 'Out']],
    ['zh-Hant', ['輸入', '輸出']],
  ] as const) {
    const secs = find(cz(render([vox()], { ...fullSession, locale })), byClass('cz-secs'));
    const rb = elements(secs)[1]!;
    const rows = elements(rb);
    // The fixture's session has no input device open: the input's slot is also .unset (dashed).
    assert.deepEqual(rows.map(shape).map(([s, label, kids]) => [s, label, (kids as string[]).map((k) => k.replace('.unset', ''))]), [
      ['div.kv', labels[0], ['button.route.slot']],
      ['div.kv', labels[1], ['button.route.slot']],
    ], locale);
    if (locale === 'zh-Hant') assert.deepEqual(rows.map((row) => row.children.filter((c) => typeof c === 'string').join('').trim()), mockRows.map((row) => row.children.filter((c) => typeof c === 'string').join('').trim()), 'channel-a\'s labels');
    const [inSlot, outSlot] = rows.map((row) => elements(row)[0]!);
    assert.equal(inSlot!.attrs['data-testid'], 'channel-strip-input-trk_a');
    assert.equal(outSlot!.attrs['data-testid'], 'channel-output-trk_a');
    assert.equal(outSlot!.attrs['aria-haspopup'], 'menu');
    // The name in .n, no "In" / "Out" mark inside the slot (the label column says it).
    for (const s of [inSlot!, outSlot!]) {
      assert.deepEqual(elements(s).map(sig), ['span.n'], `${locale}: the slot holds the name alone`);
      assert.equal(findAll(s, (el) => el.tag === 'em').length, 0);
    }
    assert.equal(text(elements(outSlot!)[0]!), locale === 'en' ? 'Master' : '主輸出');
  }
});

test('no rack limit: five inserts give five slots and the empty one', () => {
  const ids = ['s1', 's2', 's3', 's4', 's5'];
  const many: TrackEntity = { ...vox(), inserts: ids };
  const secs = find(cz(render([many], { ...fullSession, slots: ids.map((id) => slot(id, id.toUpperCase())) })), byClass('cz-secs'));
  const body = elements(secs)[3]!;
  assert.deepEqual(elements(body).map((el) => el.attrs['data-testid']), [...ids.map((id) => `channel-slot-${id}`), 'channel-slot-add-trk_a-5']);
  // No send and no insert: one empty slot each, the count 0.
  const bare = find(cz(render([{ ...vox(), inserts: [], sends: [] }], fullSession)), byClass('cz-secs'));
  assert.equal(text(elements(elements(bare)[2]!)[1]!), '0');
  assert.equal(elements(elements(bare)[3]!).length, 1);
  assert.equal(elements(elements(bare)[5]!).length, 1);
});

test('pan, M S R W and record in one row, the fader, the readout, the name tag; no e', () => {
  const app = cz(render([vox()], fullSession));
  const btns = find(app, byClass('btns'));
  assert.deepEqual(elements(btns).map((el) => el.attrs['data-testid']), ['channel-mute-trk_a', 'channel-solo-trk_a', 'channel-strip-read-trk_a', 'channel-strip-write-trk_a', 'channel-strip-record-trk_a']);
  // channel-a's row: M, S, R, W, record; the mockup draws no e in the zone.
  assert.deepEqual(elements(find(CHANNEL_A, byClass('btns'))).map((el) => text(el)), ['M', 'S', 'R', 'W', '']);
  assert.equal(findAll(app, (el) => classes(el).includes('msr') && classes(el).includes('e')).length, 0);
  assert.equal(find(app, byClass('panrow')).attrs['data-part-of'], 'pan');
  assert.ok(find(app, byAttr('data-testid', 'channel-pan-trk_a')));
  const fad = find(app, byClass('fad'));
  assert.deepEqual(elements(fad).map(sig), ['div.scale', 'div.ftrack', 'div.meter']);
  assert.equal(find(fad, byClass('ftrack')).attrs['data-testid'], 'channel-fader-trk_a');
  assert.equal(find(fad, byClass('meter')).attrs['data-testid'], 'channel-meter-trk_a');
  const readout = find(app, byClass('readout'));
  assert.equal(text(find(readout, byAttr('data-testid', 'channel-fader-value-trk_a'))), '+0.5 dB');
  assert.ok(find(readout, byAttr('data-testid', 'channel-peak-value-trk_a')));
  assert.equal(text(find(app, byClass('nametag'))), 'Vox Lead');
  assert.equal(find(app, byClass('nametag')).attrs['data-testid'], 'channel-strip-name-trk_a');
});

test('a section the engine cannot show is left out, and takes no space (11.2)', () => {
  const titles = (caps: Capabilities | null) => {
    const secs = findAll(cz(render([vox()], { ...fullSession, caps })), byClass('cz-secs'))[0];
    return secs ? findAll(secs, byClass('sec-h')).map((h) => text(elements(h)[0]!)) : [];
  };
  assert.deepEqual(titles(FULL), ['Routing', 'Inserts', 'Sends']);
  assert.deepEqual(titles(NO_PLUGINS), ['Routing', 'Sends']);
  const noBuses: Capabilities = { ...FULL, features: { ...FULL.features, buses: false, sends: false } };
  assert.deepEqual(titles(noBuses), ['Routing', 'Inserts'], 'the input slot alone keeps Routing');
  const noRouting: Capabilities = { ...noBuses, features: { ...noBuses.features, recording: false, monitoring: false } };
  assert.deepEqual(titles(noRouting), ['Inserts']);
  // No hold box anywhere, and the buttons an engine lacks are left out.
  const bare = render([vox()], { ...fullSession, caps: withoutAutomation({ ...noRouting, commands: (FULL.commands ?? []).filter((c) => c !== 'track.set_mute') }, 'lanes') });
  assert.equal(findAll(bare, (el) => el.attrs['aria-hidden'] === 'true' && el.tag !== 'canvas' && el.children.length === 0 && !classes(el).includes('scale')).filter((el) => !classes(el).includes('value-tooltip')).length, 0);
  assert.deepEqual(elements(find(bare, byClass('btns'))).map((el) => el.attrs['data-testid']), ['channel-solo-trk_a']);
});

test('with no track selected, or a track gone, the zone holds its canvas and nothing else', () => {
  for (const trackId of [null, 'trk_gone']) {
    const zone = render([vox()], { ...fullSession, trackId });
    assert.deepEqual(elements(zone).map(sig), ['canvas.channel-meters'], String(trackId));
    assert.equal(text(zone), '');
  }
});

// m6c-ui-master-channel (UI redesign 3.4, "The Channel zone has a subject";
// 10.11, 28): with the master as its subject the zone holds channel-a's
// column for the master: the head (the master's colour, its name, stereo),
// the Inserts section only (where plugins and features.masterInserts are
// listed), no pan row, the buttons M R W, the fader with its scale and meter
// (meter key master), the readout and the name tag; its test ids prefixed
// channel-, no data-part-item.

const masterSlot = (id: string, name: string): PluginSlotEntity => ({ schema: 'siann.entity.plugin_slot.v1', id, master: true, format: 'clap', uid: `org.test.${id}`, name, path: `/plugins/${id}.clap`, bypass: false });
const masterSession = { ...fullSession, slots: [...fullSession.slots, masterSlot('m1', 'Limiter')], master: { gainMilliDb: -3000, mute: true, inserts: ['m1'] } };

test('the master as the subject: channel-a\'s column with the head, the Inserts section, M R W, the fader, the readout, the name tag', () => {
  for (const [locale, words] of [
    ['en', { name: 'Master', ch: 'Stereo', inserts: 'Inserts', insert: '+ Insert' }],
    ['zh-Hant', { name: '主輸出', ch: '立體聲', inserts: '插入效果', insert: '＋ 插入效果' }],
  ] as const) {
    const zone = render([vox()], { ...masterSession, subject: 'master', locale });
    assert.deepEqual(elements(zone).map(sig), ['div.cz', 'canvas.channel-meters']);
    const app = cz(zone);
    assert.equal(app.attrs['data-testid'], 'channel-mixer-strip-master');
    assert.equal(app.attrs['aria-label'], words.name);
    assert.match(app.attrs.style ?? '', /--c:\s*var\(--lit-1\)/, 'the master\'s colour');
    assert.deepEqual(elements(app).map(sig), ['div.zh', 'div.cz-secs', 'div.cz-gap', 'div.btns', 'div.fad', 'div.readout', 'div.nametag'], `${locale}: no pan row`);
    const [dot, name, ch] = elements(find(app, byClass('zh')));
    assert.match(dot!.attrs.style ?? '', /var\(--lit-1\)/);
    assert.equal(text(name!), words.name);
    assert.equal(text(ch!), words.ch);
    const secs = find(app, byClass('cz-secs'));
    const [ih, ib, ...rest] = elements(secs);
    assert.deepEqual(rest, [], 'Inserts only: no Routing and no Sends');
    assert.deepEqual(elements(ih!).map((el) => text(el)), [words.inserts, '1']);
    assert.deepEqual(elements(ib!).map((el) => el.attrs['data-testid']), ['channel-slot-m1', 'channel-slot-add-master-1']);
    assert.equal(text(elements(ib!)[1]!), words.insert);
    assert.equal(text(find(elements(ib!)[0]!, byClass('n'))), 'Limiter');
    const btns = find(app, byClass('btns'));
    assert.deepEqual(elements(btns).map((el) => el.attrs['data-testid']), ['channel-strip-master-mute', 'channel-strip-master-read', 'channel-strip-master-write']);
    const [m] = elements(btns);
    assert.deepEqual(classes(m!).sort(), ['m', 'msr', 'on']);
    assert.equal(m!.attrs['aria-pressed'], 'true');
    assert.equal(findAll(app, (el) => classes(el).includes('msr') && classes(el).includes('e')).length, 0, 'no e in the zone');
    const fad = find(app, byClass('fad'));
    assert.deepEqual(elements(fad).map(sig), ['div.scale', 'div.ftrack', 'div.meter']);
    assert.equal(find(fad, byClass('ftrack')).attrs['data-testid'], 'channel-fader-master');
    assert.equal(find(fad, byClass('meter')).attrs['data-testid'], 'channel-meter-master');
    const readout = find(app, byClass('readout'));
    assert.equal(text(find(readout, byAttr('data-testid', 'channel-fader-value-master'))), '-3.0 dB');
    assert.ok(find(readout, byAttr('data-testid', 'channel-peak-value-master')));
    assert.equal(text(find(app, byClass('nametag'))), words.name);
    assert.equal(find(app, byClass('nametag')).attrs['data-testid'], 'channel-strip-name-master');
    assert.equal(findAll(zone, byAttr('data-part-item')).length, 0, 'not a MixConsole strip');
    assert.equal(findAll(zone, byClass('panrow')).length, 0, 'no pan and no loudness row');
    for (const el of findAll(zone, byAttr('data-testid'))) assert.match(el.attrs['data-testid']!, /^channel-/, el.attrs['data-testid']!);
  }
});

test('the master\'s column leaves out what the engine cannot show: Inserts without features.masterInserts or plugins, M without features.masterMute', () => {
  const noInserts: Capabilities = { ...FULL, features: { ...FULL.features, masterInserts: false } };
  for (const caps of [noInserts, NO_PLUGINS]) {
    const app = cz(render([vox()], { ...masterSession, subject: 'master', caps }));
    assert.equal(findAll(app, byClass('sec-h')).length, 0);
    assert.equal(findAll(app, byAttr('data-testid', 'channel-slot-m1')).length, 0);
  }
  const noMute: Capabilities = { ...FULL, features: { ...FULL.features, masterMute: false } };
  const app = cz(render([vox()], { ...masterSession, subject: 'master', caps: noMute }));
  assert.deepEqual(elements(find(app, byClass('btns'))).map((el) => el.attrs['data-testid']), ['channel-strip-master-read', 'channel-strip-master-write']);
  // While master:master is absent: 0 dB, unmuted, no slot.
  const bare = cz(render([vox()], { ...fullSession, subject: 'master' }));
  assert.equal(text(find(bare, byAttr('data-testid', 'channel-fader-value-master'))), '0.0 dB');
  assert.equal(find(bare, byAttr('data-testid', 'channel-strip-master-mute')).attrs['aria-pressed'], 'false');
  assert.deepEqual(elements(elements(find(bare, byClass('cz-secs')))[1]!).map((el) => el.attrs['data-testid']), ['channel-slot-add-master-0']);
});

test('with the track as the subject the zone shows the selected track, whatever the master', () => {
  assert.equal(cz(render([vox()], { ...masterSession, subject: 'track' })).attrs['data-testid'], 'channel-mixer-strip-trk_a');
  assert.equal(cz(render([vox()], masterSession)).attrs['data-testid'], 'channel-mixer-strip-trk_a');
  // The master is shown with no track selected too.
  assert.equal(cz(render([vox()], { ...masterSession, trackId: null, subject: 'master' })).attrs['data-testid'], 'channel-mixer-strip-master');
});

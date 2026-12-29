// The track list port (m5-ui-port-track-list; UI redesign 10.9, 10.10 P1-15,
// 3.0, 3.3, 10.8 (4)): the TrackList renders what the mockup's app.innerHTML
// template writes for div.headers, and one header per track as th() returns
// it, on real data. The expectations come from the mockup's own script
// (support/mockup.ts) and from app/test/fidelity/manifest.json (which parts are
// pending), not from the code under test:
//
// - .headers holds .corner (.add, then .cnt), the marker head (the mockup's
//   div.mk[marker-head] with the flag icon and "Markers" when the engine lists
//   features.markers and the marker commands, m5b-ui-markers; the row's empty
//   box otherwise), then the headers (in the app inside the scroll wrappers, as their only
//   children, so .th:nth-child(odd) keeps the mockup's parity);
// - a header is .th with --c, .col, .idx, .body with .r1 (.name, .msr.m,
//   .msr.s, record enable .msr.r (m5b-ui-recording), then read .msr.rd and
//   write .msr, m6a-ui-automation) and .r2 (.db.num,
//   .pan.num, .hmeter); sel, muted and .on follow the track;
// - the number, gain and pan read as the mockup's fdb / fpan for its seven
//   tracks (the app's gain keeps its ASCII minus, as the strip's readout does);
// - the ids of the fidelity run (data-part-item / data-part-of, counted as
//   mockup-fidelity.spec.ts counts them) are the mockup's minus the pending
//   parts', and an empty box carries no id, role, focus or text;
// - the head's count, "7 tracks · 17 clips", in three locales with English
//   plurals.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { en } from '../../src/renderer/i18n/en';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, localeStore } from '../../src/renderer/i18n/t';
import { zhHans } from '../../src/renderer/i18n/zh-Hans';
import { zhHant } from '../../src/renderer/i18n/zh-Hant';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { AutomationLaneEntity, ClipEntity, TrackEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { HeardContext, HeardTakeContext } from '../../src/renderer/plans/heard-context';
import type { HeardTake } from '../../src/renderer/model/plan-store';
import { AutomationContext } from '../../src/renderer/shell/automation-context';
import type { ArmedTarget } from '../../src/renderer/model/automation';
import { automationHost, withoutAutomation } from './support/automation-host';
import { recordHost } from './support/record-host';
import { GhostContext } from '../../src/renderer/plans/ghost-context';
import type { Ghost } from '../../src/renderer/plans/ghosts';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import { trackColourVar } from '../../src/renderer/timeline/track-colour';
import { TrackHeaderView, TrackList } from '../../src/renderer/timeline/TrackList';
import { ARRANGE_HTML, automationHeadersMarkup } from './support/arrange-mockup';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, styleOf, text, type Element } from './support/mockup';
import { clip, instrument, lane, media, snapshotOf, track, withLanes } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const MANIFEST = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
  gates: Record<string, string>;
  rules: Array<{ match: string[]; gate: string }>;
};
const MOCKUP = loadMockup('en');

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const pending = (id: string) => {
  const rule = MANIFEST.rules.find((r) => r.match.some((p) => glob(p).test(id)));
  assert.ok(rule, `no manifest rule owns ${id}`);
  return MANIFEST.gates[rule.gate] === 'pending';
};

// The mockup's seven tracks (its T without the ghost track) as entities: the
// mockup's dB and pan percent in the model's units.
const MOCKUP_TRACKS = MOCKUP.T.filter((t) => !t.ghost);
const IDS = MOCKUP_TRACKS.map((_, i) => `trk_${String.fromCharCode(97 + i)}`);
const mockupEntities = (): TrackEntity[] =>
  MOCKUP_TRACKS.map((t, i) => ({ ...track(IDS[i]!), name: t.n, gainMilliDb: Math.round(t.db * 1000), pan: t.pan * 100, mute: t.mute === true }));
const SELECTED = IDS[MOCKUP_TRACKS.findIndex((t) => t.sel)]!;

function snapshotWith(tracks: readonly TrackEntity[], clipCount = 0): Snapshot {
  const clips: ClipEntity[] = [];
  for (let i = 0; i < clipCount; i += 1) clips.push(clip(`clp_${i}`, tracks[i % tracks.length]!.id, 'med_sq', String(i * 48000), '0', '48000'));
  return snapshotOf(
    tracks.map((t) => t.id),
    tracks,
    clipCount > 0 ? [media('med_sq', '48000')] : [],
    clips,
  );
}

function fakeClient(snap: Snapshot) {
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return { model, getState: () => ({ status: 'connected', legend: null }), subscribe: () => () => undefined, execute: async () => undefined } as unknown as SessionClient;
}

function withLocale<T>(locale: Locale | undefined, fn: () => T): T {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return fn();
  } finally {
    installLocaleStore(before);
  }
}

function render(
  tracks: TrackEntity[],
  options: { selected?: readonly string[]; caps?: Capabilities | null; locale?: Locale; clips?: number; lanes?: readonly AutomationLaneEntity[]; armed?: readonly ArmedTarget[]; open?: readonly string[] } = {},
): Element {
  const snap = withLanes(snapshotWith(tracks, options.clips ?? 0), options.lanes ?? []);
  const layout = createLayoutStore({ storage: null });
  for (const trackId of options.open ?? []) layout.dispatch({ type: 'automationLanes', sessionId: 'ses_1', trackId });
  const caps = options.caps === undefined ? FULL : options.caps;
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
     <RecordContext.Provider value={recordHost(snap, caps)}>
      <AutomationContext.Provider value={automationHost(snap, caps, options.armed)}>
      <TrackList
        client={fakeClient(snap)}
        realtime={null}
        timeline={null}
        layout={layout}
        sessionId="ses_1"
        selectedTrackId={options.selected?.[0] ?? null}
        selectedTrackIds={options.selected}
        onSelectTrack={() => undefined}
      />
      </AutomationContext.Provider>
     </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  return withLocale(options.locale, () => parse(renderToStaticMarkup(node)));
}

const list = (root: Element) => find(root, byClass('headers'));
const headers = (root: Element) => findAll(root, byClass('th'));
const mockupHeaders = (lang = 'en') => find(parse(loadMockup(lang).headers), byClass('headers'));
const mockupHeader = (i: number) => find(parse(MOCKUP.th(MOCKUP.T[i]!, i)), byClass('th'));
// The app's own pieces inside a header: the lane-height handle and the automation lanes' arrow.
const APP_ONLY = new Set(['track-resize', 'lanes-arrow']);
const ported = (el: Element) => elements(el).filter((child) => !classes(child).some((c) => APP_ONLY.has(c)));
// The mockup's classes that a pending feature adds (.ghost: m5b-ui-ghosts).
const landed = (el: Element) => classes(el).filter((c) => c !== 'ghost').sort();
// The app writes the gain with an ASCII minus; the mockup's fdb writes U+2212.
const ascii = (s: string) => s.replace(/−/g, '-');

// The text an element holds itself, without its children's (the mockup's marker head word beside its buttons).
const own = (el: Element) => el.children.filter((c): c is string => typeof c === 'string').join('').trim();

// An empty box (UI redesign 3.0): no child, no text, no role, no focus, no id, hidden from assistive technology.
function assertEmptyBox(el: Element, what: string): void {
  assert.deepEqual(el.children, [], `${what}: nothing in it`);
  assert.equal(el.attrs['aria-hidden'], 'true', `${what}: aria-hidden`);
  for (const name of ['role', 'tabindex', 'data-part', 'data-part-of', 'data-part-item', 'data-testid']) assert.ok(!(name in el.attrs), `${what}: no ${name}`);
}

// The ids the fidelity run reads (mockup-fidelity.spec.ts, collectDom): data-part, and data-part-item numbered in document order with its data-part-of children.
function ids(root: Element): string[] {
  const out: string[] = [];
  for (const el of findAll(root, byAttr('data-part'))) out.push(el.attrs['data-part']!);
  const counts = new Map<string, number>();
  for (const item of findAll(root, byAttr('data-part-item'))) {
    const name = item.attrs['data-part-item']!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    const id = `${name}-${item.attrs['data-part-key'] ?? counts.get(name)}`;
    out.push(id);
    const walk = (el: Element) => {
      for (const child of elements(el)) {
        if ('data-part-item' in child.attrs) continue;
        if ('data-part-of' in child.attrs) out.push(`${id}-${child.attrs['data-part-of']}`);
        walk(child);
      }
    };
    walk(item);
  }
  return out.sort();
}

test('the list is .headers holding .corner (.add, then .cnt), the marker head, then the headers', () => {
  const root = list(render(mockupEntities(), { clips: 17 }));
  const mockup = mockupHeaders();
  assert.equal(sig(root), sig(mockup));
  assert.equal(root.attrs['data-part'], 'track-list');
  assert.equal(root.attrs['data-testid'], 'track-list');
  assert.equal(root.attrs.role, 'group');
  const [corner, marker, body, ...rest] = elements(root);
  assert.deepEqual(rest, [], 'the head, the marker box and the body of headers');
  // The head: .corner with .add and .cnt, as the template writes it.
  const mCorner = elements(mockup)[0]!;
  assert.equal(sig(corner!), sig(mCorner));
  assert.equal(corner!.attrs['data-part'], 'track-list-head');
  assert.deepEqual(elements(corner!).map((el) => classes(el)), elements(mCorner).map((el) => classes(el)));
  // The marker head (m5b-ui-markers): the mockup's div.mk[marker-head], the flag icon and "Markers".
  const mMarker = elements(mockup)[1]!;
  assert.equal(sig(mMarker), 'div.mk');
  assert.ok(classes(marker!).includes('mk'));
  assert.equal(marker!.attrs['data-part'], 'marker-head');
  assert.equal(marker!.attrs['data-part'], mMarker.attrs['data-part']);
  // m5c-ui-toolbar-ruler: ruler-markers' head, the flag, the word, a spacer and the three .mb buttons.
  assert.deepEqual(elements(marker!).filter((el) => !classes(el).includes('mk-word')).map(sig), ['svg.i.s', 'span.spacer', 'button.mb', 'button.mb', 'button.mb']);
  const paths = (el: Element) => findAll(el, (e) => e.tag === 'path').map((e) => e.attrs.d);
  assert.deepEqual(paths(elements(marker!)[0]!), paths(elements(mMarker)[0]!), "the mockup's flag");
  assert.equal(text(find(marker!, byClass('mk-word'))), 'Markers');
  assert.equal(text(find(marker!, byClass('mk-word'))), own(mMarker));
  assert.ok(!('role' in marker!.attrs) && !('tabindex' in marker!.attrs), 'a label holding buttons, not a control');
  // The headers, in document order, are the only children of the scroll column.
  assert.ok(classes(body!).includes('track-list-body'));
  const column = find(body!, byClass('track-list-column'));
  assert.deepEqual(elements(column).map((el) => classes(el)[0]), IDS.map(() => 'th'));
  assert.deepEqual(elements(mockup).slice(2, 2 + IDS.length).map((el) => classes(el)[0]), IDS.map(() => 'th'));
});

test('the add button is the mockup\'s .add: the plus icon and its visible label, in three locales', () => {
  for (const [locale, lang, label] of [
    ['en', 'en', 'Track'],
    ['zh-Hant', 'zh-TW', '音軌'],
    ['zh-Hans', 'zh-TW', '音轨'],
  ] as const) {
    const add = find(render(mockupEntities(), { locale }), byClass('add'));
    const mAdd = find(mockupHeaders(lang), byClass('add'));
    assert.equal(add.tag, 'button', locale);
    assert.equal(add.attrs['data-part'], 'track-add');
    assert.equal(add.attrs['data-testid'], 'track-add');
    assert.deepEqual(elements(add).map(sig), elements(mAdd).map(sig), `${locale}: svg.i.s`);
    assert.equal(find(add, (el) => el.tag === 'path').attrs.d, find(mAdd, (el) => el.tag === 'path').attrs.d, 'the mockup\'s plus');
    assert.equal(text(add), label, locale);
    if (locale !== 'zh-Hans') assert.equal(text(add), text(mAdd), `${locale}: the mockup's label`);
  }
});

test('each header equals th() for a non-ghost track: .th with --c, .col, .idx, .body with .r1 and .r2', () => {
  const app = headers(render(mockupEntities(), { selected: [SELECTED] }));
  assert.equal(app.length, MOCKUP_TRACKS.length);
  for (const [i, header] of app.entries()) {
    const mockup = mockupHeader(i);
    const what = `${MOCKUP_TRACKS[i]!.n}`;
    assert.deepEqual(landed(header), landed(mockup), `${what}: .th and its state classes`);
    assert.equal(styleOf(header, '--c'), `var(${trackColourVar(IDS[i]!)})`, what);
    assert.deepEqual(ported(header).map(sig), elements(mockup).map(sig), `${what}: .col, .idx, .body`);
    assert.deepEqual(ported(header).map(sig), ['div.col', 'div.idx', 'div.body']);
    const body = find(header, byClass('body'));
    const mBody = find(mockup, byClass('body'));
    assert.deepEqual(elements(body).map(sig), elements(mBody).map(sig), `${what}: .r1, .r2`);
    // .r1: the name, M, S and record enable (m5b-ui-recording), then read and write (m6a-ui-automation).
    const r1 = elements(find(body, byClass('r1')));
    const mR1 = elements(find(mBody, byClass('r1')));
    assert.equal(r1.length, mR1.length, what);
    assert.deepEqual(r1.slice(0, 3).map((el) => [el.tag === 'button' ? 'span' : el.tag, ...landed(el)]), mR1.slice(0, 3).map((el) => [el.tag, ...landed(el)]), `${what}: name, M, S`);
    assert.deepEqual(r1.slice(1, 3).map((el) => el.tag), ['button', 'button']);
    assert.equal(text(r1[0]!), MOCKUP_TRACKS[i]!.n);
    assert.deepEqual(r1.slice(1, 3).map(text), ['M', 'S']);
    assert.equal(r1[3]!.tag, 'button');
    assert.deepEqual(landed(r1[3]!).filter((c) => c !== 'on'), landed(mR1[3]!).filter((c) => c !== 'on'), `${what}: record enable`);
    // th() draws a reading lane and no armed one; here no lane exists and nothing is armed.
    assert.deepEqual(r1.slice(4).map((el) => [el.tag, ...classes(el).sort(), text(el)]), [['button', 'msr', 'rd', 'R'], ['button', 'msr', 'W']]);
    assert.deepEqual(mR1.slice(4).map((el) => classes(el).filter((c) => c !== 'on').sort()), [['msr', 'rd'], ['msr']]);
    assert.deepEqual(r1.slice(4).map(text), mR1.slice(4).map(text));
    // .r2: gain, pan and the meter well (DOM, empty: one canvas paints the bar).
    // The mono or stereo label before them is m5c-ui-add-track's (below).
    const r2 = elements(find(body, byClass('r2'))).filter((el) => !classes(el).includes('cfg'));
    const mR2 = elements(find(mBody, byClass('r2')));
    assert.deepEqual(r2.map(sig), mR2.map(sig), `${what}: .db.num, .pan.num, .hmeter`);
    assert.deepEqual(r2.map(sig), ['span.db.num', 'span.num.pan', 'span.hmeter']);
    assert.deepEqual(r2[2]!.children, [], 'the well holds no <i>');
  }
});

// m5c-ui-add-track (UI redesign 11.1; arrange/mockup.html, add-track-a): the
// channels label is the first child of .r2, as that mockup's draw() writes it.
test('the second row starts with the track\'s mono or stereo label, in three locales', () => {
  for (const [locale, one, two] of [['en', 'mono', 'stereo'], ['zh-Hant', '單', '立體'], ['zh-Hans', '单', '立体']] as const) {
    const [a, b] = headers(render([{ ...track('trk_a'), channels: 1 }, track('trk_b')], { locale }));
    const first = (h: Element) => elements(find(h, byClass('r2')))[0]!;
    assert.deepEqual([sig(first(a!)), text(first(a!))], ['span.cfg', one], locale);
    assert.deepEqual([sig(first(b!)), text(first(b!))], ['span.cfg', two], locale);
    assert.equal(first(a!).attrs['data-testid'], 'track-channels-trk_a');
  }
});

test('the add button opens a dialog and says whether it is open; a header can take the focus for its menu', () => {
  const root = render([track('trk_a')]);
  const add = find(root, byClass('add'));
  assert.equal(add.attrs['aria-haspopup'], 'dialog');
  assert.equal(add.attrs['aria-expanded'], 'false');
  assert.equal(headers(root)[0]!.attrs.tabindex, '0');
});

test('sel on a selected track, muted on a muted or implicitly muted one, .on from mute and solo', () => {
  const tracks = [{ ...track('trk_a'), mute: true }, { ...track('trk_b'), solo: true }, track('trk_c')];
  const [a, b, c] = headers(render(tracks, { selected: ['trk_c'] }));
  assert.deepEqual(classes(a!).sort(), ['muted', 'th']);
  assert.deepEqual(classes(b!).sort(), ['th'], 'the soloed track is heard');
  assert.deepEqual(classes(c!).sort(), ['muted', 'sel', 'th'], 'muted by the other\'s solo, and selected');
  const msr = (h: Element) => findAll(h, (el) => el.tag === 'button' && classes(el).includes('msr')).map((el) => classes(el).join(' '));
  // M, S, record enable (m5b-ui-recording), R and W (m6a-ui-automation); nothing armed, no lane here.
  assert.deepEqual(msr(a!), ['msr m on', 'msr s', 'msr r', 'msr rd', 'msr']);
  assert.deepEqual(msr(b!), ['msr m', 'msr s on', 'msr r', 'msr rd', 'msr']);
  assert.deepEqual(msr(c!), ['msr m', 'msr s', 'msr r', 'msr rd', 'msr']);
  for (const h of [a!, b!, c!]) assert.ok(!('style' in h.attrs) || !/opacity/.test(h.attrs.style!), 'the shared rule dims, not an inline opacity');
  assert.equal(a!.attrs['data-dimmed'], 'true');
  assert.equal(c!.attrs['data-dimmed'], 'true');
  assert.equal(b!.attrs['data-dimmed'], undefined);
  assert.equal(c!.attrs['aria-selected'], 'true');
});

test('the number is the index + 1, the gain formatDb with one decimal, the pan formatPan: the mockup\'s values', () => {
  const app = headers(render(mockupEntities()));
  for (const [i, header] of app.entries()) {
    const t = MOCKUP_TRACKS[i]!;
    const mockup = mockupHeader(i);
    assert.equal(text(find(header, byClass('idx'))), String(i + 1));
    assert.equal(text(find(header, byClass('idx'))), text(find(mockup, byClass('idx'))));
    assert.equal(text(find(header, byClass('db'))), ascii(`${MOCKUP.fdb(t.db)} dB`), t.n);
    assert.equal(text(find(header, byClass('db'))), ascii(text(find(mockup, byClass('db')))), t.n);
    assert.equal(text(find(header, byClass('pan'))), MOCKUP.fpan(t.pan), t.n);
    assert.equal(text(find(header, byClass('pan'))), text(find(mockup, byClass('pan'))), t.n);
  }
  // Values the mockup does not show: a hard pan, a gain below -10 dB.
  const [h] = headers(render([{ ...track('trk_a'), gainMilliDb: -12340, pan: 10000 }]));
  assert.equal(text(find(h!, byClass('db'))), '-12.3 dB');
  assert.equal(text(find(h!, byClass('pan'))), 'R100');
});

test('the ids are the mockup\'s minus the pending parts\', and no pending id is anywhere', () => {
  const root = list(render(mockupEntities(), { clips: 17 }));
  const mockup = mockupHeaders();
  const mockupIds = findAll(mockup, byAttr('data-part')).map((el) => el.attrs['data-part']!);
  // The mockup's list names the read and write buttons: landed (m6a-ui-automation), as record (m5b-ui-recording) and the marker head (m5b-ui-markers).
  for (const id of ['track-1-read', 'track-1-write']) {
    assert.ok(mockupIds.includes(id), `the mockup has ${id}`);
    assert.ok(!pending(id), `${id} landed`);
    assert.ok(ids(root).includes(id), id);
  }
  assert.ok(mockupIds.includes('track-1-record') && !pending('track-1-record'));
  assert.ok(mockupIds.includes('marker-head') && !pending('marker-head'), 'marker-head landed');
  // The ghost track landed with m5b-ui-ghosts: it is drawn for a reviewable plan only, and there is none here.
  assert.ok(mockupIds.includes('track-ghost') && !pending('track-ghost'));
  assert.deepEqual(ids(root), mockupIds.filter((id) => !pending(id) && !/ghost/.test(id)).sort());
  for (const id of ids(root)) assert.ok(!pending(id), id);
  assert.ok(!ids(root).some((id) => /^track-ghost$/.test(id)));
  assert.ok(ids(root).includes('track-1-record'));
  assert.ok(ids(root).includes('marker-head'));
  assert.ok(!findAll(root, byAttr('data-part')).some((el) => /ghost/.test(el.attrs['data-part']!)));
  // The test ids the specs use stay.
  const h = headers(root)[0]!;
  for (const part of ['colour', 'number', 'name', 'mute', 'solo', 'record', 'read', 'write', 'gain', 'pan', 'meter']) {
    assert.equal(find(h, byAttr('data-part-of', part)).attrs['data-testid'], `track-${part}-${IDS[0]}`, part);
  }
  assert.equal(h.attrs['data-testid'], `track-header-${IDS[0]}`);
  assert.equal(find(h, byClass('track-resize')).attrs['data-testid'], `track-resize-${IDS[0]}`);
});

test("the marker head's label is the mockup's L('Markers') in en and zh-TW, the glossary's in zh-Hans", () => {
  for (const [locale, lang, label] of [
    ['en', 'en', 'Markers'],
    ['zh-Hant', 'zh-TW', '標記'],
    ['zh-Hans', 'zh-TW', '标记'],
  ] as const) {
    const marker = find(render(mockupEntities(), { locale }), byAttr('data-part', 'marker-head'));
    const mMarker = find(mockupHeaders(lang), byAttr('data-part', 'marker-head'));
    assert.equal(text(find(marker, byClass('mk-word'))), label, locale);
    if (locale !== 'zh-Hans') assert.equal(text(find(marker, byClass('mk-word'))), own(mMarker), `${locale}: the mockup's label`);
  }
});

// m5b-ui-markers (UI redesign 3.0): without features.markers or the marker
// commands the marker head is the row's empty box, as before the feature.
test('reduced capabilities: the marker head is the empty box (no .mk, no id, no role, no focus, hidden)', () => {
  const noFeature: Capabilities = { ...FULL, features: Object.fromEntries(Object.entries(FULL.features ?? {}).filter(([name]) => name !== 'markers')) };
  const noCommands: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => !c.startsWith('marker.')) };
  for (const [what, caps] of [['no feature', noFeature], ['no commands', noCommands], ['unknown', null]] as const) {
    const [, marker] = elements(list(render(mockupEntities(), { caps })));
    assert.equal(marker!.tag, 'div', what);
    assert.deepEqual(classes(marker!), [], `${what}: no .mk, which would draw the row`);
    assertEmptyBox(marker!, `${what}: the marker box`);
    assert.ok(!ids(list(render(mockupEntities(), { caps }))).includes('marker-head'), what);
  }
});

// m5c-ui-toolbar-ruler (UI redesign 11.1): the head's buttons exist only with
// the marker track; the capability fixtures without the feature or without
// the marker commands leave the row's empty box and no button.
test('the marker head\'s buttons are absent without features.markers or the marker commands (fixtures)', () => {
  for (const name of ['capabilities-no-markers.json', 'capabilities-markers-no-commands.json']) {
    const caps = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as Capabilities;
    const root = render(mockupEntities(), { caps });
    assert.equal(findAll(root, byClass('mb')).length, 0, name);
    assert.equal(findAll(root, byClass('mk')).length, 0, name);
  }
  const full = render(mockupEntities());
  assert.equal(findAll(full, byClass('mb')).length, 3);
});

test('reduced capabilities remove the add button, M and S, and their boxes stay', () => {
  const noTrackCommands: Capabilities = {
    ...FULL,
    commands: (FULL.commands ?? []).filter((c) => !['track.add', 'track.set_mute', 'track.set_solo', 'track.rename'].includes(c)),
    // Record enable needs features.recording (m5b-ui-recording), R and W features.automationLanes.
    features: { ...FULL.features, recording: false, automationLanes: false },
  };
  for (const caps of [noTrackCommands, null]) {
    const root = render([track('trk_a')], { caps });
    const corner = find(root, byClass('corner'));
    assert.deepEqual(elements(corner).map((el) => classes(el)), [['cnt']], 'the count stays, the add button goes');
    const r1 = elements(find(root, byClass('r1')));
    assert.equal(findAll(find(root, byClass('r1')), (el) => el.tag === 'button').length, 0);
    assert.equal(r1.length, 6, 'the name and five boxes');
    for (const box of r1.slice(1)) assertEmptyBox(box, 'an unlisted button');
    assert.ok(!('data-renamable' in find(root, byClass('name')).attrs));
    assert.ok(!('data-addable' in find(root, byClass('track-list-body')).attrs));
  }
});

test('rename: the name gives way to the input, an app-only element, and the row keeps its boxes', () => {
  const t: TrackEntity = { ...track('trk_a'), name: 'Kick' };
  const snap = snapshotWith([t]);
  const row = (editing: boolean) =>
    find(
      parse(
        renderToStaticMarkup(
          <CapabilitiesContext.Provider value={FULL}>
            <TrackHeaderView
              track={t}
              number={1}
              height={53}
              dimmed={false}
              selected={false}
              canRename
              client={fakeClient(snap)}
              editing={editing}
              onEditing={() => undefined}
              onSelect={() => undefined}
              onResize={() => undefined}
            />
          </CapabilitiesContext.Provider>,
        ),
      ),
      byClass('r1'),
    );
  const at = row(false);
  assert.equal(sig(elements(at)[0]!), 'span.name');
  assert.equal(elements(at)[0]!.attrs['data-renamable'], 'true');
  const editing = row(true);
  const [input, ...rest] = elements(editing);
  assert.equal(input!.tag, 'input');
  assert.deepEqual(classes(input!), ['track-rename']);
  assert.equal(input!.attrs['data-testid'], 'track-rename-trk_a');
  assert.equal(input!.attrs.value, 'Kick');
  assert.ok(!('data-part-of' in input!.attrs), 'the input is the app\'s, not the mockup\'s name');
  assert.deepEqual(rest.map((el) => classes(el).join(' ')), ['msr m', 'msr s', 'msr-box', 'msr-box', 'msr-box']);
});

test('the count: "N tracks · M clips" in English with plurals, and in both Chinese catalogs', () => {
  const count = en['tracklist.count'];
  assert.equal(count({ tracks: 1, clips: 1 }), '1 track · 1 clip');
  assert.equal(count({ tracks: 7, clips: 17 }), '7 tracks · 17 clips');
  assert.equal(count({ tracks: 0, clips: 0 }), '0 tracks · 0 clips');
  assert.equal(count({ tracks: 2, clips: 1 }), '2 tracks · 1 clip');
  assert.equal(zhHant['tracklist.count']({ tracks: 7, clips: 17 }), '7 條音軌 · 17 個片段');
  assert.equal(zhHans['tracklist.count']({ tracks: 7, clips: 17 }), '7 条音轨 · 17 个片段');
  assert.equal(zhHant['tracklist.count']({ tracks: 1, clips: 1 }), '1 條音軌 · 1 個片段');
});

test('the rendered count is the mockup\'s .cnt for its seven tracks and seventeen clips, with the id track-count', () => {
  for (const [locale, lang] of [
    ['en', 'en'],
    ['zh-Hant', 'zh-TW'],
  ] as const) {
    const cnt = find(render(mockupEntities(), { locale, clips: 17 }), byClass('cnt'));
    const mCnt = find(mockupHeaders(lang), byClass('cnt'));
    assert.equal(cnt.tag, 'span');
    assert.equal(cnt.attrs['data-part'], 'track-count');
    assert.equal(cnt.attrs['data-testid'], 'track-count');
    assert.equal(text(cnt), text(mCnt), locale);
  }
  assert.equal(text(find(render([track('trk_a')], { clips: 1 }), byClass('cnt'))), '1 track · 1 clip');
  assert.equal(text(find(render([], { clips: 0 }), byClass('cnt'))), '0 tracks · 0 clips');
  assert.equal(text(find(render([track('trk_a')], { locale: 'zh-Hans', clips: 1 }), byClass('cnt'))), '1 条音轨 · 1 个片段');
});

// ---- m5b-ui-ghosts (UI redesign 4.2): the proposed track's header is th()
// for the mockup's ghost track (Pad, step 1); a header carries its track's
// ghosts: the dashed ring on M or S (th()'s .msr.ghost), and, as added
// elements the mockup has no markup for, the gain readout with both values
// and both names on a rename.

function renderGhosts(tracks: TrackEntity[], ghosts: readonly Ghost[], locale?: Locale): Element {
  const snap = snapshotWith(tracks);
  const pinned: number[] = [];
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={FULL}>
      <GhostContext.Provider value={{ ghosts, outline: null, pin: (step) => void pinned.push(step) }}>
        <TrackList client={fakeClient(snap)} realtime={null} timeline={null} layout={createLayoutStore({ storage: null })} selectedTrackId={null} onSelectTrack={() => undefined} />
      </GhostContext.Provider>
    </CapabilitiesContext.Provider>
  );
  return withLocale(locale, () => parse(renderToStaticMarkup(node)));
}

const PAD: Ghost = { kind: 'track-add', step: 1, trackId: 'trk_pad', name: 'Pad', channels: 2, key: 'ghost' };

test('a proposed track\'s header is th() for the ghost track: .th.ghost, "+", the step badge, the name, "proposed track" and the summary', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const root = renderGhosts(mockupEntities(), [PAD], locale);
    const all = headers(root);
    assert.equal(all.length, 8);
    const app = all[7]!;
    const mockup = find(parse(loadMockup(lang).th(MOCKUP.T[7]!, 7)), byClass('th'));
    assert.equal(sig(app), sig(mockup));
    assert.equal(styleOf(app, '--c'), 'var(--ai)');
    const tree = (el: Element): string[] => elements(el).flatMap((child) => [sig(child), ...tree(child).map((s) => `  ${s}`)]);
    assert.deepEqual(ported(app).flatMap((child) => [sig(child), ...tree(child).map((s) => `  ${s}`)]), elements(mockup).flatMap((child) => [sig(child), ...tree(child).map((s) => `  ${s}`)]), locale);
    assert.equal(text(find(app, byClass('idx'))), '+');
    const r1 = elements(find(app, byClass('r1')));
    const m1 = elements(find(mockup, byClass('r1')));
    assert.equal(text(r1[0]!), '1');
    assert.equal(styleOf(r1[0]!, 'margin-right'), styleOf(m1[0]!, 'margin-right'));
    assert.equal(text(r1[1]!), 'Pad');
    // The wording table (11.1) says preview where the mockup says proposed.
    assert.equal(text(r1[2]!), locale === 'en' ? text(m1[2]!) : zhHant['ghost.proposed'], locale);
    for (const property of ['color', 'font-size', 'white-space']) assert.equal(styleOf(r1[2]!, property), styleOf(m1[2]!, property), property);
    assert.equal(text(find(app, byClass('r2'))), text(find(mockup, byClass('r2'))).trim(), locale);
    // The ids: track-ghost and its colour, number and name, as th() gives them.
    const mockIds = findAll(mockup, byAttr('data-part')).map((el) => el.attrs['data-part']!).sort();
    assert.deepEqual(ids(root).filter((id) => /ghost/.test(id)), mockIds);
  }
  // A second proposed track takes ghost-2.
  const two = renderGhosts([track('trk_a')], [PAD, { kind: 'track-add', step: 4, trackId: 'trk_two', name: 'Two', channels: 1, key: 'ghost-2' }]);
  assert.deepEqual(headers(two).filter((h) => classes(h).includes('ghost')).map((h) => h.attrs['data-part-key']), ['ghost', 'ghost-2']);
  assert.match(text(headers(two)[2]!), /mono/);
});

test('a header\'s ghosts: the dashed ring on M for a mute change (th()\'s .msr.m.ghost), on S for solo, the gain with both values, both names', () => {
  const fxIndex = MOCKUP.T.findIndex((t) => t.gUnmute);
  const tracks = mockupEntities();
  const fx = tracks[fxIndex]!;
  const bg = tracks[5]!;
  const root = renderGhosts(tracks, [
    { kind: 'mute', step: 5, trackId: fx.id, before: true, after: false },
    { kind: 'solo', step: 6, trackId: bg.id, before: false, after: true },
    { kind: 'gain', step: 3, trackId: bg.id, before: -9000, after: -6000 },
    { kind: 'rename', step: 7, trackId: tracks[0]!.id, before: 'Kick', after: 'Kick In' },
  ]);
  const all = headers(root);
  const mute = find(all[fxIndex]!, byAttr('data-part-of', 'mute'));
  const mockMute = find(mockupHeader(fxIndex), (el) => classes(el).includes('m'));
  assert.deepEqual(classes(mute).sort(), classes(mockMute).sort());
  assert.ok(classes(find(all[5]!, byAttr('data-part-of', 'solo'))).includes('ghost'));
  // 4.2's "-9.0 → -6.0": both values without their unit, so the readout fits
  // (shell.css lets its cell grow; ghosts.spec.ts checks it clears the pan).
  const gain = find(all[5]!, byAttr('data-part-of', 'gain'));
  assert.equal(text(gain), '-9.0 → -6.0');
  assert.equal(text(find(gain, byClass('ghost-to'))), '→ -6.0');
  // Both names, each in its own element, so shell.css lets the old one give way first.
  const name = find(all[0]!, byAttr('data-part-of', 'name'));
  assert.equal(text(name), 'Kick → Kick In');
  assert.equal(name.attrs.title, 'Kick → Kick In');
  const pair = find(name, byClass('ghost-rename'));
  assert.deepEqual(elements(pair).map(sig), ['span.ghost-was', 'span.ghost-arrow', 'span.ghost-name']);
  assert.equal(text(find(pair, byClass('ghost-was'))), 'Kick');
  assert.equal(text(find(pair, byClass('ghost-name'))), 'Kick In');
  // No ghost of another track leaks: Snare's header is th() as before.
  assert.ok(!findAll(all[1]!, (el) => classes(el).some((c) => /ghost/.test(c))).length);
});

test('a removed track\'s header dims (an added class) and carries its step badge and ghost attributes', () => {
  const tracks = mockupEntities();
  const fx = tracks[6]!;
  const root = renderGhosts(tracks, [{ kind: 'track-remove', step: 7, trackId: fx.id }]);
  const header = headers(root)[6]!;
  assert.ok(classes(header).includes('ghost-removed'));
  assert.equal(header.attrs['data-ghost'], '7');
  const r1 = elements(find(header, byClass('r1')));
  assert.equal(sig(r1[0]!), 'span.stepn');
  assert.equal(text(r1[0]!), '7');
  // The other headers are untouched.
  assert.ok(headers(root).slice(0, 6).every((h) => !classes(h).includes('ghost-removed') && h.attrs['data-ghost'] === undefined));
});


// m6a-ui-automation (UI redesign 3.0, 3.2 "Automation lanes", 3.5): R is the
// document's and W the arm state's; the arrow opens the lanes' headers, which
// stand after every .th so the mockup's parity holds.
const TRK = 'track:trk_a';
const ARMED: ArmedTarget = { target: { ref: TRK, param: 'pan' }, mode: 'touch', trim: false };
const tid = (root: Element, id: string) => find(root, byAttr('data-testid', id));

test('R: lit while a lane reads, unlit while none does, aria-disabled with the reason without a lane; W: lit while armed', () => {
  const reading = render([track('trk_a')], { lanes: [lane('l1', TRK, 'gain')], armed: [ARMED] });
  const r = tid(reading, 'track-read-trk_a');
  assert.deepEqual(classes(r).sort(), ['msr', 'on', 'rd']);
  assert.equal(r.attrs['aria-pressed'], 'true');
  assert.ok(!('aria-disabled' in r.attrs));
  const w = tid(reading, 'track-write-trk_a');
  assert.deepEqual(classes(w).sort(), ['msr', 'on']);
  assert.equal(w.attrs['aria-pressed'], 'true');
  const off = tid(render([track('trk_a')], { lanes: [lane('l1', TRK, 'gain', [], false)] }), 'track-read-trk_a');
  assert.equal(off.attrs['aria-pressed'], 'false');
  assert.ok(!('aria-disabled' in off.attrs));
  const none = render([track('trk_a')]);
  assert.equal(tid(none, 'track-read-trk_a').attrs['aria-disabled'], 'true');
  assert.equal(tid(none, 'track-read-trk_a').attrs.title, en['automation.reason.noLane']);
  assert.equal(tid(none, 'track-write-trk_a').attrs['aria-pressed'], 'false');
});

test('the arrow opens one header per lane row, after every .th, named and titled with the precision', () => {
  const tracks = [track('trk_a'), track('trk_b')];
  const shut = render(tracks);
  const arrow = tid(shut, 'track-lanes-trk_a');
  assert.equal(arrow.tag, 'button');
  assert.equal(arrow.attrs['aria-expanded'], 'false');
  assert.ok(!('data-part-of' in arrow.attrs), 'the mockup draws no arrow');
  assert.equal(findAll(shut, byClass('lane-head')).length, 0);
  const open = render(tracks, { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain')] });
  assert.equal(tid(open, 'track-lanes-trk_a').attrs['aria-expanded'], 'true');
  const column = elements(find(open, byClass('track-list-column'))).flatMap((el) => (classes(el).includes('alane-heads') ? elements(el) : [el]));
  // m5c-ui-clips-automation: the add row (.lane-add) follows the track's lane heads.
  assert.deepEqual(column.map((el) => classes(el)[0]), ['th', 'th', 'lane-head', 'lane-head', 'lane-add']);
  const heads = findAll(open, byClass('lane-head'));
  const params = heads.map((head) => find(head, byClass('param')));
  assert.deepEqual(params.map(text), ['Volume', 'Pan']);
  assert.deepEqual(heads.map((el) => el.attrs['data-testid']), ['lane-head-track:trk_a/gain', 'lane-head-track:trk_a/pan']);
  for (const param of params) assert.ok(param.attrs.title!.includes('sample-accurate') && param.attrs.title!.includes(text(param)), param.attrs.title);
  const bare = render(tracks, { open: ['trk_a'], caps: { ...FULL, features: { ...FULL.features, automation: false } } });
  assert.deepEqual(findAll(bare, byClass('param')).map((el) => text(el)), ['Volume', 'Pan']);
});

test('without the lanes neither R, W, the arrow nor a lane row is in the DOM and both boxes stay; without the write passes W alone goes', () => {
  const bare = render([track('trk_a')], { caps: withoutAutomation(FULL, 'lanes'), open: ['trk_a'] });
  assert.equal(findAll(bare, (el) => /read|write|lane/.test(`${el.attrs['data-testid'] ?? ''} ${el.attrs['data-part-of'] ?? ''}`)).length, 0);
  const r1 = elements(find(bare, byClass('r1')));
  assert.equal(r1.length, 6);
  for (const box of r1.slice(4)) {
    assertEmptyBox(box, 'R and W');
    assert.deepEqual(classes(box), ['msr-box']);
  }
  const noWrite = elements(find(render([track('trk_a')], { caps: withoutAutomation(FULL, 'writePasses') }), byClass('r1')));
  assert.equal(noWrite[4]!.attrs['data-part-of'], 'read');
  assertEmptyBox(noWrite[5]!, 'W');
});

// m6b-midi-model: no MIDI UI yet, so an instrument track's header is a track's.
test('an instrument track has the header of any track', () => {
  const rendered = (t: TrackEntity) => headers(render([track('trk_a'), t]))[1]!;
  const keys = rendered(instrument('trk_b'));
  assert.deepEqual(keys, rendered(track('trk_b')));
  assert.equal(text(find(keys, byClass('name'))), 'trk_b');
});

// ---- m6b-ui-take-lanes (UI redesign 3.5; the arrange mockup's takes-a,
// docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/mockup.html):
// takes() writes, for the track with lanes, `.th .r2 > .cfg + button.pickbtn
// [aria-expanded]` (the grid icon, "N 次", the chevron) and, open, one
// `.tk-head[.on]` per lane (`i.col + span.n + div.b > span + small +
// button.msr.s[data-aud] + button.use[.on]`) and the `.tk-foot` with two
// `button.pickbtn`. The listen button (`button.msr.s[data-aud]`, the speaker)
// is where takes-a draws it and plays the take without choosing it (3.5 (f)):
// lit while the engine says that take is heard. The rows sit after every
// .th in the app, as the automation lanes' heads do, inside one .take-lanes
// per track placed under its header.

const TAKES_A = (() => {
  const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8');
  const fn = source.slice(source.indexOf('function takes(id,swipe)'), source.indexOf('const TKA='));
  return {
    pickbtn: /<button class="pickbtn" data-a="tog" aria-expanded="\$\{open\}"[^>]*>\$\{ic\('grid','i s'\)\}\$\{N\} 次<svg class="i s"/.test(fn),
    head: /<div class="tk-head \$\{used\?'on':''\}"[^>]*><i class="col"><\/i><span class="n">\$\{i\+1\}<\/span><div class="b"><span>第 \$\{i\+1\} 次<\/span><small>/.test(fn),
    use: /<button class="use \$\{w===i\?'on':''\}"[^>]*>\$\{w===i\?'已選用'/.test(fn),
    listen: /<small>[^<]*<\/small><button class="msr s \$\{aud===i\?'on':''\}" data-aud="\$\{i\}"[^>]*>\$\{ic\('spk','i s'\)\}<\/button><button class="use /.test(fn),
    foot: fn.includes('<div class="tk-foot"><button class="pickbtn">只保留選用的</button><button class="pickbtn">拆成音軌</button></div>'),
  };
})();

function takesSnapshot(): Snapshot {
  const at = (c: ClipEntity, over: Partial<ClipEntity>): ClipEntity => ({ ...c, ...over });
  return snapshotOf(
    ['trk_a', 'trk_v'],
    [track('trk_a'), { ...track('trk_v'), name: 'Vox', channels: 1 }],
    [media('med_t', '400000')],
    [
      clip('clp_a', 'trk_a', 'med_t', '0', '0', '96000'),
      at(clip('clp_t', 'trk_v', 'med_t', '96000', '0', '96000'), { muted: true }),
      at(clip('clp_t_2', 'trk_v', 'med_t', '96000', '96000', '96000'), { muted: true, lane: 1 }),
      at(clip('clp_t_3', 'trk_v', 'med_t', '96000', '192000', '96000'), { lane: 2 }),
    ],
  );
}

function renderTakes(options: { open?: boolean; caps?: Capabilities | null; locale?: Locale; heard?: string | null; heardTake?: HeardTake | null } = {}): Element {
  const snap = takesSnapshot();
  const layout = createLayoutStore({ storage: null });
  if (options.open !== false) layout.dispatch({ type: 'takeLanes', sessionId: 'ses_1', trackId: 'trk_v', open: true });
  const caps = options.caps === undefined ? FULL : options.caps;
  const node: ReactNode = (
    <CapabilitiesContext.Provider value={caps}>
      <HeardContext.Provider value={options.heard ?? null}>
        <HeardTakeContext.Provider value={options.heardTake ?? null}>
          <RecordContext.Provider value={recordHost(snap, caps)}>
            <AutomationContext.Provider value={automationHost(snap, caps)}>
              <TrackList client={fakeClient(snap)} realtime={null} timeline={null} layout={layout} sessionId="ses_1" selectedTrackId="trk_v" onSelectTrack={() => undefined} />
            </AutomationContext.Provider>
          </RecordContext.Provider>
        </HeardTakeContext.Provider>
      </HeardContext.Provider>
    </CapabilitiesContext.Provider>
  );
  return withLocale(options.locale, () => parse(renderToStaticMarkup(node)));
}

const takeHeader = (root: Element) => find(root, byAttr('data-testid', 'track-header-trk_v'));

test('the mockup\'s takes() draws the markup this port follows (guard on the reference)', () => {
  assert.deepEqual(TAKES_A, { pickbtn: true, head: true, use: true, listen: true, foot: true });
});

test('the header of a track with lanes carries takes-a\'s button after its mono or stereo label, with the count and aria-expanded', () => {
  const open = renderTakes();
  const r2 = elements(find(takeHeader(open), byClass('r2')));
  // takes-a's second row: the label, the button, the gain and the meter, and
  // no pan, so the meter keeps a well beside the button (UI redesign 3.5).
  assert.deepEqual(r2.map((el) => `${el.tag}.${classes(el).join('.')}`), ['span.cfg', 'button.pickbtn', 'span.db.num', 'span.hmeter']);
  const button = r2[1]!;
  assert.equal(button.attrs['aria-expanded'], 'true');
  assert.equal(button.attrs['data-testid'], 'track-takes-trk_v');
  // In English the number alone, named "3 takes"; the chevron, without the grid icon.
  assert.equal(text(button), '3');
  assert.equal(button.attrs['aria-label'], '3 takes');
  assert.equal(findAll(button, (el) => el.tag === 'svg').length, 1, 'the chevron');
  assert.ok(button.attrs.title, 'titled');
  assert.equal(find(takeHeader(renderTakes({ open: false })), byClass('pickbtn')).attrs['aria-expanded'], 'false');
  assert.equal(findAll(find(open, byAttr('data-testid', 'track-header-trk_a')), byClass('pickbtn')).length, 0, 'no lanes, no button');
});

test('the take lanes follow takes-a\'s markup: one .tk-head per lane in use, with the listen button before Use, and the .tk-foot, after every .th', () => {
  const root = renderTakes();
  const column = elements(find(root, byClass('track-list-column')));
  assert.deepEqual(column.map((el) => classes(el)[0]), ['th', 'th', 'take-lanes']);
  const block = column[2]!;
  assert.equal(block.attrs['data-testid'], 'take-lanes-trk_v');
  const rows = elements(block);
  assert.deepEqual(rows.map((el) => classes(el).join('.')), ['tk-head', 'tk-head', 'tk-head.on', 'tk-foot']);
  for (const [i, head] of rows.slice(0, 3).entries()) {
    assert.equal(styleOf(head, '--c'), `var(${trackColourVar('trk_v')})`);
    assert.deepEqual(elements(head).map((el) => `${el.tag}.${classes(el).join('.')}`), ['i.col', 'span.n', 'div.b']);
    assert.equal(text(elements(head)[1]!), String(i + 1));
    const b = elements(elements(head)[2]!);
    assert.deepEqual(b.map((el) => `${el.tag}${classes(el).length ? '.' : ''}${classes(el).join('.')}`), ['span', 'small', 'button.msr.s', i === 2 ? 'button.use.on' : 'button.use']);
    assert.equal(text(b[0]!), `Take ${i + 1}`);
    assert.equal(text(b[3]!), i === 2 ? 'Used' : 'Use');
  }
  // The length in the info line's length format: the passes are 2 bars long.
  assert.deepEqual(rows.slice(0, 3).map((head) => text(find(head, (el) => el.tag === 'small'))), ['1.0.0.0', '1.0.0.0', '1.0.0.0']);
  const foot = rows[3]!;
  assert.deepEqual(elements(foot).map((el) => `${el.tag}.${classes(el).join('.')}`), ['button.pickbtn', 'button.pickbtn']);
  assert.deepEqual(elements(foot).map(text), ['Keep chosen', 'Takes to tracks']);
  // A take's name and the foot's commands shorten with an ellipsis, their whole text in the title.
  assert.deepEqual(elements(foot).map((el) => el.attrs.title), ['Keep chosen', 'Takes to tracks']);
  assert.deepEqual(rows.slice(0, 3).map((head) => elements(elements(head)[2]!)[0]!.attrs.title), ['Take 1', 'Take 2', 'Take 3']);
  // The header leaves the rows' height free below it.
  assert.equal(styleOf(takeHeader(root), 'margin-bottom'), `${3 * 40 + 26}px`);
});

const listenButtons = (root: Element) => findAll(root, (el) => /^take-listen-/.test(el.attrs['data-testid'] ?? ''));

test('a take lane\'s listen button is takes-a\'s speaker, a toggle named for its take, lit only while the engine says that take is heard', () => {
  const root = renderTakes();
  const heads = findAll(root, byClass('tk-head'));
  assert.equal(heads.length, 3);
  for (const [i, head] of heads.entries()) {
    const buttons = findAll(head, byClass('msr'));
    assert.equal(buttons.length, 1);
    const listen = buttons[0]!;
    assert.equal(listen.tag, 'button');
    assert.equal(listen.attrs.type, 'button');
    assert.deepEqual(classes(listen), ['msr', 's'], 'not lit: nothing is listened to');
    assert.equal(listen.attrs['data-testid'], `take-listen-trk_v-${i}`);
    assert.equal(listen.attrs['aria-label'], `Listen to take ${i + 1}`);
    // A toggle a screen reader hears change, reachable and enabled.
    assert.equal(listen.attrs['aria-pressed'], 'false');
    assert.equal(listen.attrs['aria-disabled'], undefined);
    assert.equal(listen.attrs.disabled, undefined);
    assert.equal(listen.attrs.tabindex, undefined, 'in the tab order, as any button');
    assert.equal(listen.attrs.title, `Listen to take ${i + 1}\nHear this take without choosing it`);
    // takes-a's ic('spk','i s'): the small icon, hidden from assistive technology.
    const icons = findAll(listen, (el) => el.tag === 'svg');
    assert.equal(icons.length, 1);
    assert.deepEqual(classes(icons[0]!), ['i', 's']);
    assert.equal(icons[0]!.attrs['aria-hidden'], 'true');
    assert.equal(text(listen), '');
  }

  // The take the engine says is heard: lit and pressed, the others not. Use and
  // the head's `on` stay the chosen take's (lane 2): listening chooses nothing.
  const heard = renderTakes({ heardTake: { trackId: 'trk_v', lane: 0 } });
  const lit = listenButtons(heard);
  assert.deepEqual(lit.map((el) => classes(el).join('.')), ['msr.s.on', 'msr.s', 'msr.s']);
  assert.deepEqual(lit.map((el) => el.attrs['aria-pressed']), ['true', 'false', 'false']);
  assert.equal(lit[0]!.attrs['aria-label'], 'Listen to take 1', 'the name does not change with the state');
  assert.equal(lit[0]!.attrs.title, 'Listen to take 1\nHeard without being chosen: press again or Esc to stop', 'the key is written by formatChord');
  assert.deepEqual(findAll(heard, byClass('tk-head')).map((el) => classes(el).join('.')), ['tk-head', 'tk-head', 'tk-head.on']);
  assert.deepEqual(findAll(heard, byClass('use')).map((el) => text(el)), ['Use', 'Use', 'Used']);
  // A take of another track heard lights nothing here.
  assert.deepEqual(listenButtons(renderTakes({ heardTake: { trackId: 'trk_a', lane: 0 } })).map((el) => classes(el).join('.')), ['msr.s', 'msr.s', 'msr.s']);
});

test('the listen button is disabled with the edit guard\'s reason while a proposal is heard, and absent without audition.take', () => {
  const guarded = listenButtons(renderTakes({ heard: 'prop_1' }));
  assert.equal(guarded.length, 3);
  for (const listen of guarded) {
    assert.equal(listen.attrs['aria-disabled'], 'true');
    assert.equal(listen.attrs.disabled, undefined, 'still reachable');
    assert.equal(listen.attrs.title, en['guard.structural']);
  }
  // An engine without the method, without audition.hear or without the feature: no button, Use at the row's end.
  const without = (method: string): Capabilities => ({ ...FULL, methods: (FULL.methods ?? []).filter((m) => m !== method) });
  for (const caps of [without('audition.take'), without('audition.hear'), { ...FULL, features: { ...FULL.features, auditionTake: false } }]) {
    const root = renderTakes({ caps });
    assert.equal(listenButtons(root).length, 0);
    assert.deepEqual(elements(find(find(root, byClass('tk-head')), byClass('b'))).map((el) => el.tag), ['span', 'small', 'button']);
    assert.equal(findAll(root, byClass('tk-head')).length, 3, 'the lanes are there');
  }
  // Closed, no listen button.
  assert.equal(listenButtons(renderTakes({ open: false })).length, 0);
});

test('the listen button\'s words in Chinese', () => {
  const hant = listenButtons(renderTakes({ locale: 'zh-Hant', heardTake: { trackId: 'trk_v', lane: 1 } }));
  assert.deepEqual(hant.map((el) => el.attrs['aria-label']), ['試聽第 1 次', '試聽第 2 次', '試聽第 3 次']);
  assert.equal(hant[0]!.attrs.title, `試聽第 1 次\n${zhHant['takes.listenHint']}`);
  assert.equal(hant[1]!.attrs.title, '試聽第 2 次\n正在試聽、尚未選用：再按一次或按 Esc 停止');
  const hans = listenButtons(renderTakes({ locale: 'zh-Hans' }));
  assert.equal(hans[0]!.attrs['aria-label'], '试听第 1 次');
  assert.equal(hans[0]!.attrs.title, `试听第 1 次\n${zhHans['takes.listenHint']}`);
});

test('closed, no row is in the DOM and the header keeps its own height', () => {
  const root = renderTakes({ open: false });
  assert.equal(findAll(root, byClass('take-lanes')).length, 0);
  assert.equal(findAll(root, byClass('tk-head')).length, 0);
  assert.equal(styleOf(takeHeader(root), 'margin-bottom'), undefined);
});

test('in Traditional Chinese the words are takes-a\'s', () => {
  const root = renderTakes({ locale: 'zh-Hant' });
  assert.equal(text(find(takeHeader(root), byClass('pickbtn'))), '3 次');
  assert.equal(find(takeHeader(root), byClass('pickbtn')).attrs['aria-label'], '3 次');
  assert.deepEqual(findAll(root, byClass('tk-head')).map((head) => text(elements(elements(head)[2]!)[0]!)), ['第 1 次', '第 2 次', '第 3 次']);
  assert.deepEqual(findAll(root, byClass('use')).map(text), ['選用', '選用', '已選用']);
  assert.deepEqual(elements(find(root, byClass('tk-foot'))).map(text), ['只保留選用的', '拆成音軌']);
  const hans = renderTakes({ locale: 'zh-Hans' });
  assert.deepEqual(elements(find(hans, byClass('tk-foot'))).map(text), ['只保留选用的', '拆成音轨']);
});

test('without features.clipLanes, or without clip.set_mute, nothing of the take lanes is rendered and no box is held (UI redesign 11.2)', () => {
  const noLanes = { ...FULL, features: { ...FULL.features, clipLanes: false } };
  const noMute = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'clip.set_mute') };
  for (const caps of [noLanes, noMute]) {
    const root = renderTakes({ caps });
    assert.equal(findAll(root, (el) => /pickbtn|take-lanes|tk-head|tk-foot|use/.test(classes(el).join(' '))).length, 0);
    assert.deepEqual(elements(find(takeHeader(root), byClass('r2'))).map((el) => classes(el)[0]), ['cfg', 'db', 'pan', 'hmeter']);
    assert.equal(styleOf(takeHeader(root), 'margin-bottom'), undefined);
  }
});

test('Keep the chosen one leaves with clip.remove or clip.set_lane, Takes to tracks with track.add, clip.move or clip.set_lane', () => {
  const without = (...ops: string[]) => ({ ...FULL, commands: (FULL.commands ?? []).filter((c) => !ops.includes(c)) });
  const foot = (caps: Capabilities) => elements(find(renderTakes({ caps }), byClass('tk-foot'))).map(text);
  assert.deepEqual(foot(without('clip.remove')), ['Takes to tracks']);
  assert.deepEqual(foot(without('track.add')), ['Keep chosen']);
  assert.deepEqual(foot(without('clip.set_lane')), []);
});

test('while a proposal is heard the edit guard disables Use and the foot\'s buttons with its reason; the lanes still open and close', () => {
  const root = renderTakes({ heard: 'br_1' });
  for (const button of [...findAll(root, byClass('use')), ...elements(find(root, byClass('tk-foot')))]) {
    assert.ok('disabled' in button.attrs, text(button));
    assert.ok(button.attrs.title && button.attrs.title.length > 0);
  }
  assert.ok(!('disabled' in find(takeHeader(root), byClass('pickbtn')).attrs));
});

// m5c-ui-clips-automation (UI redesign 11.1, "Rows and the lane header";
// automation-a): each lane header is .lane-head with i.col, a spacer and .lb:
// .l1 holds the parameter's button (its name and a chevron, a menu), its own
// R and the close button; .l2 "At cursor <b>value</b>" and at the right the
// point count, and while armed the mode's write. R is aria-disabled with its
// reason without a lane, disabled under the edit guard, absent without
// automation.set_read. The add row ends the track's rows.
test('a lane header follows automation-a\'s .lane-head: i.col, a spacer, .lb with .l1 and .l2', () => {
  const open = render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain', [['0', 0], ['96000', -6000], ['192000', -6000]])] });
  const [gain, pan] = findAll(open, byClass('lane-head'));
  const mockup = find(automationHeadersMarkup(), byClass('lane-head'));
  assert.deepEqual(elements(gain!).map(sig), elements(mockup).map(sig));
  assert.equal(styleOf(gain!, '--c'), `var(${trackColourVar('trk_a')})`);
  const l1 = find(gain!, byClass('l1'));
  const mockL1 = find(mockup, byClass('l1'));
  assert.deepEqual(elements(l1).map((el) => [el.tag === 'span' ? 'button' : el.tag, classes(el).filter((c) => c !== 'on')]), elements(mockL1).map((el) => ['button', classes(el).filter((c) => c !== 'on')]));
  const param = find(l1, byClass('param'));
  assert.equal(param.attrs['aria-haspopup'], 'menu');
  assert.deepEqual(elements(param).map((el) => el.tag), ['svg'], 'the name, then the chevron');
  const close = find(l1, byClass('x'));
  assert.equal(close.attrs['aria-label'], 'Close the Volume lane');
  assert.deepEqual(elements(close).map((el) => el.tag), ['svg']);
  const l2 = find(gain!, byClass('l2'));
  // The mockup's words "At cursor" are a text node; the app wraps them in span.at so that
  // they, not the value, give way in a long locale at the smallest width (i18n-fit).
  assert.deepEqual(elements(l2).filter((el) => !classes(el).includes('at')).map(sig), elements(find(mockup, byClass('l2'))).map(sig));
  assert.equal(text(find(l2, byClass('at'))), 'At cursor');
  const words = (row: ReturnType<typeof find>) => elements(row).map(text).join(' ');
  assert.equal(words(l2), 'At cursor 0.0 dB 3 points');
  assert.equal(find(l2, (el) => el.tag === 'b').attrs['data-testid'], 'lane-value-track:trk_a/gain');
  // No lane yet: the track's own value and no point.
  assert.equal(words(find(pan!, byClass('l2'))), 'At cursor C 0 points');
  assert.ok(!('data-part' in gain!.attrs) && findAll(gain!, byAttr('data-part')).length === 0, 'new parts carry no data-part');
  // The zh-TW words are the mockup's.
  const zh = find(render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain')], locale: 'zh-Hant' }), byClass('l2'));
  assert.ok(words(zh).startsWith('游標處 '));
  assert.ok(text(zh).endsWith('0 個點'));
});

test('a lane\'s R: its own lane\'s read, one per lane; aria-disabled without a lane; absent without automation.set_read', () => {
  const open = render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain', [], false)] });
  const gainR = tid(open, 'lane-read-track:trk_a/gain');
  assert.equal(gainR.tag, 'button');
  assert.deepEqual(classes(gainR).sort(), ['msr', 'rd']);
  assert.equal(gainR.attrs['aria-pressed'], 'false');
  const panR = tid(open, 'lane-read-track:trk_a/pan');
  assert.equal(panR.attrs['aria-disabled'], 'true');
  assert.equal(panR.attrs.title, en['automation.reason.noLane']);
  const reading = tid(render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain')] }), 'lane-read-track:trk_a/gain');
  assert.deepEqual(classes(reading).sort(), ['msr', 'on', 'rd']);
  const caps: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'automation.set_read') };
  const none = render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain')], caps });
  assert.equal(findAll(none, (el) => /^lane-read-/.test(el.attrs['data-testid'] ?? '')).length, 0);
});

test('while armed a lane header says the mode\'s write; the add row is button.lane-add with the plus and its words', () => {
  const armed = render([track('trk_a')], { open: ['trk_a'], lanes: [lane('l1', TRK, 'gain')], armed: [{ target: { ref: TRK, param: 'gain' }, mode: 'latch', trim: false }] });
  const tag = find(find(armed, byClass('l2')), byClass('armed'));
  assert.equal(text(tag), 'Latch write');
  assert.deepEqual(findAll(render([track('trk_a')], { open: ['trk_a'] }), byClass('armed')), []);
  const add = tid(armed, 'lane-add-trk_a');
  const mockAdd = find(automationHeadersMarkup(), byClass('lane-add'));
  assert.equal(sig(add), sig(mockAdd));
  // Volume and Pan shown and no send: nothing to add (the fix round's test below).
  assert.equal(add.attrs['aria-disabled'], 'true');
  // The mockup's words are a text node; the app wraps them in a span so that they shorten in a long locale.
  assert.deepEqual(elements(add).map((el) => el.tag), [...elements(mockAdd).map((el) => el.tag), 'span']);
  assert.equal(text(add), 'Add automation lane');
  assert.equal(text(tid(render([track('trk_a')], { open: ['trk_a'], locale: 'zh-Hant' }), 'lane-add-trk_a')), text(mockAdd));
  // Without automation.add_lane the add row is still a row (the rows' height) and its button is absent.
  const caps: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'automation.add_lane') };
  assert.equal(findAll(render([track('trk_a')], { open: ['trk_a'], caps }), (el) => el.attrs['data-testid'] === 'lane-add-trk_a').length, 0);
});

test('the stored rows decide which lane heads show, in their order', () => {
  const snap = withLanes(snapshotWith([track('trk_a')]), [lane('l1', TRK, 'gain')]);
  const layout = createLayoutStore({ storage: null });
  layout.dispatch({ type: 'automationLanes', sessionId: 'ses_1', trackId: 'trk_a' });
  layout.dispatch({ type: 'automationRows', sessionId: 'ses_1', trackId: 'trk_a', keys: ['track:trk_a/pan'] });
  const node = (
    <CapabilitiesContext.Provider value={FULL}>
      <RecordContext.Provider value={recordHost(snap, FULL)}>
        <AutomationContext.Provider value={automationHost(snap, FULL)}>
          <TrackList client={fakeClient(snap)} realtime={null} timeline={null} layout={layout} sessionId="ses_1" selectedTrackId={null} onSelectTrack={() => undefined} />
        </AutomationContext.Provider>
      </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  const root = parse(renderToStaticMarkup(node));
  assert.deepEqual(findAll(root, byClass('lane-head')).map((el) => el.attrs['data-testid']), ['lane-head-track:trk_a/pan']);
});

// Fix round 1 of m5c-ui-clips-automation (UI redesign 11.1, "Which rows a
// track shows"): Add lists what the track does not show, and with nothing
// left it is aria-disabled "Every parameter is shown" (its reason as its
// tooltip, as a disabled button of the event display's), opening no menu.
test('the add row is aria-disabled "Every parameter is shown" with nothing left to add, and enabled once a row is closed', () => {
  // A track without sends shows Volume and Pan: nothing is left.
  const full = tid(render([track('trk_a')], { open: ['trk_a'] }), 'lane-add-trk_a');
  assert.equal(full.attrs['aria-disabled'], 'true');
  assert.equal(full.attrs.title, en['automationRows.allShown']);
  assert.equal(en['automationRows.allShown'], 'Every parameter is shown');
  assert.ok(!('aria-haspopup' in full.attrs), 'it opens no menu');
  // Pan closed: Add offers it.
  const snap = withLanes(snapshotWith([track('trk_a')]), []);
  const layout = createLayoutStore({ storage: null });
  layout.dispatch({ type: 'automationLanes', sessionId: 'ses_1', trackId: 'trk_a' });
  layout.dispatch({ type: 'automationRows', sessionId: 'ses_1', trackId: 'trk_a', keys: ['track:trk_a/gain'] });
  const node = (
    <CapabilitiesContext.Provider value={FULL}>
      <RecordContext.Provider value={recordHost(snap, FULL)}>
        <AutomationContext.Provider value={automationHost(snap, FULL)}>
          <TrackList client={fakeClient(snap)} realtime={null} timeline={null} layout={layout} sessionId="ses_1" selectedTrackId={null} onSelectTrack={() => undefined} />
        </AutomationContext.Provider>
      </RecordContext.Provider>
    </CapabilitiesContext.Provider>
  );
  const open = tid(parse(renderToStaticMarkup(node)), 'lane-add-trk_a');
  assert.ok(!('aria-disabled' in open.attrs));
  assert.equal(open.attrs['aria-haspopup'], 'menu');
});

// 11.1, "The lane header and the rows" and "Styles": the arrow keeps its
// behaviour and place and takes automation-a's .aut look, its size, radius,
// colour and hover; shell.css names the tokens whose values are the
// mockup's literals.
test('the lanes arrow takes automation-a\'s .aut size, radius, colour and hover', () => {
  const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  const declarations = (css: string, selector: string): Record<string, string> => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(match, `a rule for ${selector}`);
    return Object.fromEntries(
      match[1]!
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]),
    );
  };
  const tokens = read('app/renderer/tokens.css');
  const tokenPx = (value: string): string => {
    const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    assert.ok(name, `${value} names a token`);
    const raw = new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)![1]!.trim();
    return /^calc\((\d+(?:\.\d+)?px) \* var\(--scale\)\)$/.exec(raw)?.[1] ?? raw;
  };
  const aut = declarations(ARRANGE_HTML, '.th .idx .aut');
  const autHover = declarations(ARRANGE_HTML, '.th .idx .aut:hover');
  const shell = read('app/renderer/shell.css');
  const arrow = declarations(shell, '.lanes-arrow');
  // button. matches the generic button hover's weight, which it follows.
  const hover = declarations(shell, 'button.lanes-arrow:hover');
  for (const property of ['width', 'height', 'border-radius']) assert.equal(tokenPx(arrow[property] ?? ''), aut[property], property);
  // The generic button's min-height (--control-h) would stretch it past .aut's height.
  assert.equal(arrow['min-height'], '0');
  // The mockup's --tx-3 reads under 4.5:1: --tx-hint (m5c-ui-feedback-window, 11.1 "Contrast and size").
  assert.equal(arrow.color, aut.color.replace('var(--tx-3)', 'var(--tx-hint)'));
  assert.equal(hover.background, autHover.background);
  assert.equal(hover.color, autHover.color);
});

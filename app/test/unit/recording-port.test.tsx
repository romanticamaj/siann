// The recording parts, ported from the mockup's markup (m5b-ui-recording; UI
// redesign 10.9, 3.0, 3.1, 3.3, 3.5; 10.11, 16 and 17): the expectations come
// from mockup.html's own script (support/mockup.ts: th(), strip(), ic() and
// the left zone's block of the template) and from the fidelity manifest, not
// from the code under test.
//
// - track-N-record: th()'s fourth .msr of .r1, `.msr.r` holding an <i> (the
//   dot), lit (.on, aria-pressed) while the track is armed;
// - strip-N-record: the third .msr of strip()'s second .btns (after the boxes
//   of R and W), the same markup;
// - inspector-record and inspector-monitor: the third and fourth .msr of
//   .i-btns, the monitor a `.msr` holding ic('mon','s'), .on while the mode
//   is not off, the mode in its tooltip;
// - transport-record: the mockup's `.tbtn.rec` holding ic('rec'), fifth in
//   .tgroup[transport-buttons], aria-pressed while recording;
// - the In row: sec('Routing')'s first .irow (a span, then .pick with the
//   input's name and ic('chev','s')) inside the box held for the section;
// - against capabilities without features.recording none of them is in the
//   DOM and each box stays (msr-box, transport-hold-tbtn) where 3.0 still
//   holds; the Inspector leaves them out (m5c-ui-channel-inspector, 11.2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { Mixer } from '../../src/renderer/mixer/Mixer';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { TrackEntity } from '../../src/renderer/model/document';
import { parseEngineStatus, type EngineStatus } from '../../src/renderer/model/engine-status';
import type { GestureController } from '../../src/renderer/model/gesture-controller';
import { LoopClickController, TransportStateStore } from '../../src/renderer/model/loop-click';
import { structuralBlocked } from '../../src/renderer/model/edit-guard';
import type { MeterLegend } from '../../src/renderer/model/meter-frames';
import type { PendingTake } from '../../src/renderer/model/pending-takes';
import type { ReadModel, Snapshot } from '../../src/renderer/model/read-model';
import type { RealtimeClient } from '../../src/renderer/model/realtime-client';
import { RecordController, RecordStore, type RecordState } from '../../src/renderer/model/record';
import { SessionClient, type ClientState, type EventMessage } from '../../src/renderer/model/session-client';
import { TransportController } from '../../src/renderer/model/transport';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { HeardContext } from '../../src/renderer/plans/heard-context';
import { Inspector } from '../../src/renderer/shell/Inspector';
import { PendingTakes } from '../../src/renderer/shell/Recording';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import { RecordContext, type RecordHost } from '../../src/renderer/shell/record-context';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { Transport } from '../../src/renderer/shell/Transport';
import { TrackList } from '../../src/renderer/timeline/TrackList';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, text, type Element } from './support/mockup';
import { snapshotOf, track } from './support/timeline';
import { shape, TRACK_IO } from './support/io-mockup';

// The app's own classes and the state classes the mockup's script sets.
const ioSkip = (c: string) => c.startsWith('pick-') || c === 'idle' || c === 'on';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as Capabilities;
const FULL = read('capabilities-full.json');
const REDUCED = read('capabilities-reduced.json');
const MANIFEST = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'fidelity', 'manifest.json'), 'utf8')) as { gates: Record<string, string> };
const MOCKUP = loadMockup('en');
const SECTION_RECORD_PATH = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'audio-setup', 'mockup.html'), 'utf8');
const LEGEND: MeterLegend = { epoch: '1', entities: ['master', 'track:trk_a', 'track:trk_b'] };

const DEVICE = { id: 'fake', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 256, outputLatencyFrames: 256, input: { id: 'fake', channels: 2, latencyFrames: 256 } };
const WITH_INPUT = parseEngineStatus({ device: DEVICE, xruns: '0' });

const vox = (): TrackEntity => ({ ...track('trk_a'), name: 'Vox Lead', channels: 1, input: { port: 0, channels: 1 } });
const keys = (): TrackEntity => ({ ...track('trk_b'), name: 'Keys', monitor: 'input' } as TrackEntity);

function host(snapshot: Snapshot, caps: Capabilities | null, state: RecordState | null, status: EngineStatus | null = WITH_INPUT, blocked?: () => boolean, pendingTakes: readonly PendingTake[] = []): RecordHost {
  const events = new Map<string, Set<(event: EventMessage) => void>>();
  const clientState = { status: 'connected', capabilities: caps, connections: 1, syncCount: 1, pendingTakes } as unknown as ClientState;
  const client = {
    request: async () => ({}),
    execute: async () => ({}),
    getState: () => clientState,
    subscribe: () => () => undefined,
    onEvent: (type: string, fn: (event: EventMessage) => void) => {
      if (!events.has(type)) events.set(type, new Set());
      events.get(type)!.add(fn);
      return () => void events.get(type)!.delete(fn);
    },
  };
  const store = new RecordStore(client);
  if (state) store.apply(state);
  const statusSource = { getSnapshot: () => status, subscribe: () => () => undefined };
  const controller = new RecordController({
    client,
    model: { getSnapshot: () => snapshot },
    store,
    status: statusSource,
    capabilities: () => capabilitySelector(caps),
    toasts: { push: () => 0 },
    locale: () => 'en',
    schedule: () => () => undefined,
    ...(blocked ? { blocked } : {}),
  });
  return { controller, status: statusSource };
}

function fakeClient(snap: Snapshot, caps: Capabilities | null) {
  const model = {
    getSnapshot: () => snap,
    getView: () => ({ snapshot: snap, gesture: null, overlaid: null }),
    select: (ref: string) => snap.entities[ref],
    subscribe: () => () => undefined,
  };
  return { model, getState: () => ({ status: 'connected', legend: LEGEND, capabilities: caps }), subscribe: () => () => undefined, execute: async () => undefined } as unknown as SessionClient;
}

interface Options {
  caps?: Capabilities;
  state?: RecordState | null;
  status?: EngineStatus | null;
  // The side heard (HeardContext; the edit guard holds while it is a branch).
  heard?: string;
}

const ARMED: RecordState = { recording: false, committing: false, armed: ['trk_a'], loop: null, takes: [] };

function renderZones(options: Options = {}): { headers: Element; mixer: Element; inspector: Element } {
  const caps = options.caps ?? FULL;
  const tracks = [vox(), keys()];
  const snap = snapshotOf(tracks.map((t) => t.id), tracks, [], []);
  const client = fakeClient(snap, caps);
  const heard = options.heard ?? null;
  const recordHost = host(snap, caps, options.state === undefined ? ARMED : options.state, options.status === undefined ? WITH_INPUT : options.status, () => structuralBlocked(heard));
  const wrap = (node: ReactNode) =>
    parse(
      renderToStaticMarkup(
        <CapabilitiesContext.Provider value={caps}>
          <RecordContext.Provider value={recordHost}>
            <HeardContext.Provider value={heard}>{node}</HeardContext.Provider>
          </RecordContext.Provider>
        </CapabilitiesContext.Provider>,
      ),
    );
  return {
    headers: wrap(<TrackList client={client} realtime={null} timeline={null} layout={createLayoutStore({ storage: null })} selectedTrackId="trk_a" onSelectTrack={() => undefined} />),
    mixer: wrap(<Mixer client={client} gestures={{} as unknown as GestureController} realtime={{ subscribe: () => () => undefined } as unknown as RealtimeClient} selectedTrackId="trk_a" />),
    inspector: wrap(<Inspector client={client} gestures={{} as unknown as GestureController} trackId="trk_a" sections={{ routing: true }} />),
  };
}

function sessionClient(): SessionClient {
  return new SessionClient({
    createSocket: () => {
      throw new Error('no socket');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
    model: { getSnapshot: () => null, subscribe: () => () => undefined } as unknown as ReadModel,
  });
}

function renderTransport(options: Options = {}): Element {
  const caps = options.caps ?? FULL;
  const session = sessionClient();
  const status = options.status === undefined ? WITH_INPUT : options.status;
  const loopClick = new LoopClickController({
    client: session,
    model: session.model,
    state: new TransportStateStore(session),
    deviceReady: () => status?.device != null,
    capabilities: () => capabilitySelector(caps),
    toasts: new ToastStore({ schedule: () => () => undefined }),
    locale: () => 'en',
  });
  const transport = new TransportController({ client: session, playing: () => false, toasts: new ToastStore({ schedule: () => () => undefined }), locale: () => 'en' });
  const snap = snapshotOf(['trk_a'], [vox()], [], []);
  const heard = options.heard ?? null;
  const recordHost = host(snap, caps, options.state === undefined ? ARMED : options.state, status, () => structuralBlocked(heard));
  return parse(
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={caps}>
        <RecordContext.Provider value={recordHost}>
          <HeardContext.Provider value={heard}>
            <Transport client={session} realtime={null} engineStatus={{ getSnapshot: () => status, subscribe: () => () => undefined }} layout={createLayoutStore({ storage: null })} commands={new CommandRegistry()} transport={transport} loopClick={loopClick} onStudioSetup={() => undefined} />
          </HeardContext.Provider>
        </RecordContext.Provider>
      </CapabilitiesContext.Provider>,
    ),
  );
}

const byTestId = (id: string) => byAttr('data-testid', id);
const mockupHeader = () => find(parse(MOCKUP.th(MOCKUP.T.find((t) => t.sel)!, MOCKUP.T.findIndex((t) => t.sel))), byClass('th'));
const mockupStrip = () => find(parse(MOCKUP.strip(MOCKUP.T.find((t) => t.sel)!, MOCKUP.T.findIndex((t) => t.sel))), byClass('strip'));
const mockupZone = () => find(parse(MOCKUP.leftzone), byClass('leftzone'));
const svgOf = (markup: string) => find(parse(markup), (el) => el.tag === 'svg');

// The markup of a record enable as the mockup writes it: .msr.r holding one <i>, nothing else.
function assertRecordButton(el: Element, mockup: Element, what: string): void {
  assert.deepEqual(classes(el).filter((c) => c !== 'on').sort(), classes(mockup).filter((c) => c !== 'on').sort(), `${what}: .msr.r`);
  assert.deepEqual(elements(el).map(sig), elements(mockup).map(sig), `${what}: the dot`);
  assert.equal(text(el), '', `${what}: no text`);
}

function assertEmptyBox(el: Element, what: string): void {
  assert.deepEqual(el.children, [], `${what}: nothing in it`);
  assert.equal(el.attrs['aria-hidden'], 'true', `${what}: aria-hidden`);
  for (const name of ['role', 'tabindex', 'data-part', 'data-part-of', 'data-testid']) assert.ok(!(name in el.attrs), `${what}: no ${name}`);
}

test('the gate of m5b-ui-recording reports', () => {
  assert.equal(MANIFEST.gates['m5b-ui-recording'], 'report');
});

test('track-N-record is th()\'s fourth .msr of .r1, lit while armed', () => {
  const { headers } = renderZones();
  const header = find(headers, byTestId('track-header-trk_a'));
  const r1 = find(header, byClass('r1'));
  const mR1 = find(mockupHeader(), byClass('r1'));
  const record = elements(r1).filter((el) => classes(el).includes('msr'))[2]!;
  const mRecord = elements(mR1).filter((el) => classes(el).includes('msr'))[2]!;
  assert.equal(mRecord.attrs['data-part']?.endsWith('-record'), true, 'the mockup\'s third .msr is the record button');
  assertRecordButton(record, mRecord, 'header');
  assert.equal(record.attrs['data-testid'], 'track-record-trk_a');
  assert.equal(record.attrs['data-part-of'], 'record');
  assert.equal(record.tag, 'button');
  assert.ok(classes(record).includes('on'), 'armed: lit');
  assert.equal(record.attrs['aria-pressed'], 'true');
  // Read and write stay empty boxes after it.
  const after = elements(r1).slice(elements(r1).indexOf(record) + 1);
  assert.equal(after.length, 2);
  after.forEach((el, i) => assertEmptyBox(el, `header box ${i}`));
  const other = find(headers, byTestId('track-record-trk_b'));
  assert.ok(!classes(other).includes('on'));
  assert.equal(other.attrs['aria-pressed'], 'false');
});

test('strip-N-record is the third .msr of strip()\'s second .btns, after the boxes of R and W', () => {
  const { mixer } = renderZones();
  const strip = find(mixer, (el) => el.attrs['data-testid'] === 'mixer-strip-trk_a');
  // The row of R, W and record: the strip's last .btns (m6a-ui-automation's id; no automation host here, so R and W are boxes).
  const row = findAll(strip, byClass('btns')).at(-1)!;
  assert.ok(row.attrs['data-part-of'] === 'automation' && !('aria-hidden' in row.attrs));
  const mRow = find(mockupStrip(), (el) => (el.attrs['data-part'] ?? '').endsWith('-automation'));
  assert.equal(elements(row).length, elements(mRow).length, 'R, W and record');
  assertEmptyBox(elements(row)[0]!, 'R');
  assertEmptyBox(elements(row)[1]!, 'W');
  const record = elements(row)[2]!;
  assertRecordButton(record, elements(mRow)[2]!, 'strip');
  assert.equal(record.attrs['data-testid'], 'strip-record-trk_a');
  assert.equal(record.attrs['data-part-of'], 'record');
  assert.ok(classes(record).includes('on'));
});

test('inspector-record and inspector-monitor are the third and fourth .msr of .i-btns; the monitor holds ic(\'mon\',\'s\')', () => {
  const { inspector } = renderZones();
  const buttons = find(inspector, byClass('i-btns'));
  const mButtons = find(mockupZone(), byClass('i-btns'));
  const record = elements(buttons)[2]!;
  const monitor = elements(buttons)[3]!;
  const mRecord = elements(mButtons)[2]!;
  const mMonitor = elements(mButtons)[3]!;
  assert.equal(mRecord.attrs['data-part'], 'inspector-record');
  assert.equal(mMonitor.attrs['data-part'], 'inspector-monitor');
  assertRecordButton(record, mRecord, 'inspector');
  assert.equal(record.attrs['data-part'], 'inspector-record');
  assert.ok(classes(record).includes('on'));
  // The monitor: the mockup's .msr with its icon, and no class the mockup lacks
  // (its lit rule selects [data-part="inspector-monitor"].on).
  assert.equal(monitor.attrs['data-part'], 'inspector-monitor');
  assert.equal(monitor.tag, 'button');
  assert.deepEqual(classes(monitor).filter((c) => c !== 'on'), classes(mMonitor));
  assert.deepEqual(elements(monitor).map(sig), elements(mMonitor).map(sig), 'svg.i.s');
  const appSvg = elements(monitor)[0]!;
  const mSvg = svgOf(MOCKUP.ic('mon', 's'));
  assert.deepEqual(elements(appSvg).map((p) => p.attrs.d), elements(mSvg).map((p) => p.attrs.d), 'the mon paths');
  // Vox Lead's monitor is off: not lit; its tooltip names the mode.
  assert.ok(!classes(monitor).includes('on'));
  assert.equal(monitor.attrs['aria-pressed'], 'false');
  assert.ok((monitor.attrs.title ?? '').includes(translator('en')('monitor.mode.off')));
  // Without the automation host read and write are left out (11.2); e landed with m5b-ui-editor-channel.
  assert.equal(elements(buttons).length, 5);
  assert.equal(elements(buttons)[4]!.attrs['data-part'], 'inspector-edit');
});

test('a monitored track\'s monitor is lit with its mode in the tooltip', () => {
  const caps = FULL;
  const tracks = [vox(), keys()];
  const snap = snapshotOf(tracks.map((t) => t.id), tracks, [], []);
  const markup = parse(
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={caps}>
        <RecordContext.Provider value={host(snap, caps, ARMED)}>
          <Inspector client={fakeClient(snap, caps)} gestures={{} as unknown as GestureController} trackId="trk_b" />
        </RecordContext.Provider>
      </CapabilitiesContext.Provider>,
    ),
  );
  const monitor = find(markup, byAttr('data-part', 'inspector-monitor'));
  const mMonitor = find(mockupZone(), byAttr('data-part', 'inspector-monitor'));
  assert.ok(classes(monitor).includes('on'));
  assert.deepEqual(classes(monitor).filter((c) => c !== 'on'), classes(mMonitor));
  assert.equal(monitor.attrs['aria-pressed'], 'true');
  assert.ok((monitor.attrs.title ?? '').includes(translator('en')('monitor.mode.input')));
});

test('the In row is sec(\'Routing\')\'s first .irow: track-io\'s button.pick with the port\'s number and name, a listbox popup (m5c-ui-io-names)', () => {
  const { inspector } = renderZones();
  // m5b-ui-sends-buses ported the section around it: the In row, then the Out row.
  const routing = find(find(inspector, byAttr('data-part', 'inspector-routing')), byClass('sec-b'));
  const rows = elements(routing);
  // m5c-ui-record-path: the monitoring latency's .mini after them; m5c-ui-io-names: the level row under In.
  assert.equal(rows.length, 4, 'the In row, its level row, the Out row and the monitoring latency');
  const row = rows[0]!;
  assert.equal(row.attrs['data-testid'], 'inspector-in-row');
  const mRow = findAll(find(parse(TRACK_IO), byClass('sec-b')), byClass('irow'))[0]!;
  assert.equal(shape(row, ioSkip), shape(mRow, ioSkip), 'span, then button.pick > span.nm > (span.pn, span)');
  assert.equal(text(elements(row)[0]!), 'In', 'the label In');
  const pick = elements(row)[1]!;
  assert.equal(pick.tag, 'button');
  assert.equal(pick.attrs['data-testid'], 'inspector-input');
  assert.equal(pick.attrs['aria-haspopup'], 'listbox');
  assert.equal(pick.attrs['aria-expanded'], 'false');
  assert.equal(pick.attrs['aria-label'], translator('en')('input.select', { track: 'Vox Lead' }));
  // Vox Lead's input, port 0, mono: its number and, without a device name, the default name.
  assert.equal(text(find(pick, byClass('pn'))), '1');
  assert.equal(text(find(pick, byAttr('data-testid', 'inspector-input-name'))), 'Input 1');
  const chev = find(pick, (el) => el.tag === 'svg');
  assert.equal(sig(chev), sig(svgOf(MOCKUP.ic('chev', 's'))));
  assert.equal(findAll(inspector, (el) => el.tag === 'select').filter((el) => el.attrs['data-testid'] === 'inspector-input').length, 0, 'no native list');
});

test('the level row under In is record-path\'s .irow.meter: idle while the track is not armed, the armed track\'s input:<trackId> when armed (m5c-ui-io-names)', () => {
  const armed = find(renderZones().inspector, byClass('meter'));
  const mMeter = find(parse(TRACK_IO), byClass('meter'));
  assert.equal(shape(armed, ioSkip), shape(mMeter, ioSkip), 'small, then span.lvl > i, u');
  assert.ok(classes(armed).includes('irow'));
  const bar = find(armed, byClass('lvl'));
  assert.equal(bar.attrs['data-ref'], 'input:trk_a');
  assert.ok(!classes(bar).includes('idle'));
  assert.equal(armed.attrs['data-testid'], 'inspector-input-level');
  const idle = find(renderZones({ state: { ...ARMED, armed: [] } }).inspector, byClass('meter'));
  assert.ok(classes(find(idle, byClass('lvl'))).includes('idle'), 'no bar while not armed');
  assert.equal(text(find(idle, (el) => el.tag === 'small')), '', 'no figure');
  assert.equal(find(idle, byClass('lvl')).attrs['data-ref'], undefined, 'reads nothing');
});

test('with no input open In is .pick.unset that opens Studio Setup, and .mini names the track\'s setting; nothing to choose (m5c-ui-io-names)', () => {
  const noInput = parseEngineStatus({ device: { ...DEVICE, input: null }, xruns: '0' });
  const { inspector } = renderZones({ status: noInput });
  const routing = find(find(inspector, byAttr('data-part', 'inspector-routing')), byClass('sec-b'));
  const pick = find(routing, byAttr('data-testid', 'inspector-input'));
  assert.equal(pick.tag, 'button');
  assert.ok(classes(pick).includes('unset'));
  assert.equal(pick.attrs['aria-haspopup'], undefined, 'it opens a dialog, not a list');
  assert.equal(text(pick), 'No input device open');
  const mUnset = findAll(parse(TRACK_IO), byClass('unset'))[0]!;
  assert.equal(shape(pick, ioSkip), shape(mUnset, ioSkip));
  const mini = find(routing, byClass('mini'));
  assert.equal(text(mini), 'This track is set to Input 1');
  assert.equal(findAll(routing, byClass('meter')).length, 0, 'no level row');
  // A track without an input: no .mini.
  // Without Studio Setup on the engine the label is not a button.
  const bare = renderZones({ status: noInput, caps: { ...FULL, methods: (FULL.methods ?? []).filter((m) => m !== 'engine.select_device') } }).inspector;
  const label = find(bare, byAttr('data-testid', 'inspector-input'));
  assert.equal(label.tag, 'span');
  assert.ok(classes(label).includes('unset'));
});

test('transport-record is the mockup\'s .tbtn.rec holding ic(\'rec\'), fifth in the transport buttons', () => {
  const root = renderTransport();
  const group = find(root, byAttr('data-part', 'transport-buttons'));
  const record = elements(group)[4]!;
  assert.equal(record.attrs['data-part'], 'transport-record');
  assert.equal(record.tag, 'button');
  assert.deepEqual(classes(record).sort(), ['rec', 'tbtn']);
  const appSvg = elements(record)[0]!;
  const mSvg = svgOf(MOCKUP.ic('rec'));
  assert.equal(sig(appSvg), sig(mSvg));
  assert.deepEqual(elements(appSvg).map((c) => c.tag), elements(mSvg).map((c) => c.tag));
  assert.equal(record.attrs['aria-pressed'], 'false');
  // Armed with an input: enabled; its tooltip names it.
  assert.ok(!('disabled' in record.attrs) && !('aria-disabled' in record.attrs));
  // Recording: pressed.
  const recording = elements(find(renderTransport({ state: { recording: true, committing: false, armed: ['trk_a'], loop: null, takes: [] } }), byAttr('data-part', 'transport-buttons')))[4]!;
  assert.equal(recording.attrs['aria-pressed'], 'true');
});

test('Record is aria-disabled with the reason: nothing armed; no input open; no device; each opens its card (m5c-ui-record-path: no Studio Setup hint)', () => {
  const t = translator('en');
  const nothing = find(renderTransport({ state: { recording: false, committing: false, armed: [], loop: null, takes: [] } }), byAttr('data-part', 'transport-record'));
  assert.equal(nothing.attrs['aria-disabled'], 'true');
  assert.equal(nothing.attrs.title, t('record.reason.nothingArmed'));
  const noInput = find(renderTransport({ status: parseEngineStatus({ device: { ...DEVICE, input: null } }) }), byAttr('data-part', 'transport-record'));
  assert.equal(noInput.attrs['aria-disabled'], 'true');
  assert.equal(noInput.attrs.title, t('record.reason.noInput'));
  const noDevice = find(renderTransport({ status: parseEngineStatus({ device: null }) }), byAttr('data-part', 'transport-record'));
  assert.equal(noDevice.attrs['aria-disabled'], 'true');
  assert.equal(noDevice.attrs.title, t('record.reason.noDevice'));
  // A card case: the button says it opens a dialog, shut until pressed.
  for (const button of [nothing, noInput, noDevice]) {
    assert.equal(button.attrs['aria-haspopup'], 'dialog');
    assert.equal(button.attrs['aria-expanded'], 'false');
  }
  // While a proposal is heard (the guard) the tooltip stays alone: no card.
  const guarded = find(renderTransport({ heard: 'prp_1' }), byAttr('data-part', 'transport-record'));
  assert.equal(guarded.attrs['aria-expanded'], undefined);
});

test('record enable on a track without an input is aria-disabled with the reason, and says it opens a dialog (m5c-ui-record-path)', () => {
  const caps = FULL;
  const tracks = [vox(), { ...keys(), input: undefined } as TrackEntity];
  const snap = snapshotOf(tracks.map((t) => t.id), tracks, [], []);
  const markup = parse(
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={caps}>
        <RecordContext.Provider value={host(snap, caps, { recording: false, committing: false, armed: [], loop: null, takes: [] })}>
          <Inspector client={fakeClient(snap, caps)} gestures={{} as unknown as GestureController} trackId="trk_b" />
        </RecordContext.Provider>
      </CapabilitiesContext.Provider>,
    ),
  );
  const record = find(markup, byAttr('data-part', 'inspector-record'));
  assert.equal(record.attrs['aria-disabled'], 'true');
  assert.equal(record.attrs['aria-haspopup'], 'dialog');
  assert.equal(record.attrs['aria-expanded'], 'false');
  assert.equal(record.attrs['data-record-of'], 'trk_b');
  // A track that can arm has no popup.
  const { inspector } = renderZones();
  const armable = find(inspector, byAttr('data-part', 'inspector-record'));
  assert.equal(armable.attrs['aria-haspopup'], undefined);
  // The monitor has its menu.
  assert.equal(find(markup, byAttr('data-part', 'inspector-monitor')).attrs['aria-haspopup'], 'menu');
});

function inspectorOf(trackId: string, options: { caps?: Capabilities; status?: EngineStatus | null; state?: RecordState; noSetup?: boolean } = {}): Element {
  const caps = options.caps ?? FULL;
  const tracks = [vox(), keys(), { ...track('trk_c'), name: 'Auto', monitor: 'auto' } as TrackEntity];
  const snap = snapshotOf(tracks.map((t) => t.id), tracks, [], []);
  const status = options.status === undefined ? parseEngineStatus({ device: DEVICE, xruns: '0', monitorRoundTripFrames: 512 }) : options.status;
  return parse(
    renderToStaticMarkup(
      <CapabilitiesContext.Provider value={caps}>
        <RecordContext.Provider value={{ ...host(snap, caps, options.state ?? ARMED, status), ...(options.noSetup ? {} : { onStudioSetup: () => undefined }) }}>
          <Inspector client={fakeClient(snap, caps)} gestures={{} as unknown as GestureController} trackId={trackId} sections={{ routing: true }} />
        </RecordContext.Provider>
      </CapabilitiesContext.Provider>,
    ),
  );
}

test('the monitoring latency is the Routing section\'s last row: the mockup\'s .mini with the figure and Adjust buffer while the track monitors', () => {
  const t = translator('en');
  const routing = find(find(inspectorOf('trk_b'), byAttr('data-part', 'inspector-routing')), byClass('sec-b'));
  const row = elements(routing).at(-1)!;
  assert.equal(row.attrs['data-testid'], 'monitor-latency');
  assert.deepEqual(classes(row).sort(), ['mini', 'monitor-latency']);
  // The mockup: <div class="mini"><span>監聽延遲 <b class="num">5.3 ms</b></span><a>調整緩衝區</a></div>.
  assert.match(SECTION_RECORD_PATH, /<div class="mini" id="d-lat"[^>]*><span>監聽延遲 <b class="num"[^>]*>[^<]*<\/b><\/span><a data-goto="studio-setup">調整緩衝區<\/a><\/div>/);
  assert.deepEqual(elements(row).map((el) => el.tag), ['span', 'button']);
  const span = elements(row)[0]!;
  assert.equal(text(span), `${t('monitor.latency')} 10.7 ms`);
  assert.deepEqual(elements(span).map(sig), ['b.num']);
  assert.equal(text(elements(span)[0]!), '10.7 ms');
  assert.equal(text(elements(row)[1]!), t('monitor.adjustBuffer'));
  assert.equal(row.attrs['aria-hidden'], undefined);
  // One line under the pickers at the Inspector's width: English says "Latency" on the row and the whole term in the tooltip.
  assert.equal(t('monitor.latency'), 'Latency');
  assert.equal(span.attrs.title, t('monitor.latency.hint'));
  assert.match(t('monitor.latency.hint'), /^Monitoring latency/);
  assert.equal(translator('zh-Hant')('monitor.latency'), '監聽延遲');
  // Auto while armed monitors too.
  const auto = elements(find(find(inspectorOf('trk_c', { state: { ...ARMED, armed: ['trk_c'] } }), byAttr('data-part', 'inspector-routing')), byClass('sec-b'))).at(-1)!;
  assert.equal(text(elements(auto)[0]!), `${t('monitor.latency')} 10.7 ms`);
});

test('on an engine without Studio Setup the latency row is the figure alone: no Adjust buffer that does nothing', () => {
  const t = translator('en');
  const row = elements(find(find(inspectorOf('trk_b', { noSetup: true }), byAttr('data-part', 'inspector-routing')), byClass('sec-b'))).at(-1)!;
  assert.equal(row.attrs['data-testid'], 'monitor-latency');
  assert.deepEqual(elements(row).map((el) => el.tag), ['span']);
  assert.equal(text(row), `${t('monitor.latency')} 10.7 ms`);
  // Its hidden box holds the same words, so the same line.
  const hidden = elements(find(find(inspectorOf('trk_a', { noSetup: true }), byAttr('data-part', 'inspector-routing')), byClass('sec-b'))).at(-1)!;
  assert.equal(elements(hidden).length, 1);
  assert.equal(elements(elements(find(find(inspectorOf('trk_a'), byAttr('data-part', 'inspector-routing')), byClass('sec-b'))).at(-1)!).length, 2);
});

test('while the track does not monitor, or the engine has no figure, the row keeps its box, empty and hidden from assistive technology; without features.monitoring it is absent', () => {
  for (const [trackId, options] of [['trk_a', {}], ['trk_c', {}], ['trk_b', { status: parseEngineStatus({ device: DEVICE, xruns: '0', monitorRoundTripFrames: null }) }]] as const) {
    const row = elements(find(find(inspectorOf(trackId, options), byAttr('data-part', 'inspector-routing')), byClass('sec-b'))).at(-1)!;
    assert.equal(row.attrs['data-testid'], 'monitor-latency', trackId);
    assert.equal(row.attrs['aria-hidden'], 'true', trackId);
    assert.equal(findAll(row, (el) => el.tag === 'button').length, 0, `${trackId}: nothing to press`);
    assert.match(row.attrs.style ?? '', /visibility:hidden/);
  }
  const without = { ...FULL, features: { ...FULL.features, monitoring: false } };
  assert.deepEqual(findAll(inspectorOf('trk_b', { caps: without }), byAttr('data-testid', 'monitor-latency')), []);
});

test('against capabilities without features.recording none of the parts is in the DOM and every box stays', () => {
  const zones = renderZones({ caps: REDUCED });
  for (const [name, root] of Object.entries(zones)) {
    assert.deepEqual(findAll(root, (el) => /-record$|^inspector-monitor$/.test(el.attrs['data-part'] ?? '') || el.attrs['data-part-of'] === 'record'), [], name);
    assert.deepEqual(findAll(root, (el) => el.tag === 'select'), [], `${name}: no input selector`);
  }
  const r1 = find(find(zones.headers, byTestId('track-header-trk_a')), byClass('r1'));
  assert.equal(elements(r1).filter((el) => classes(el).includes('msr-box')).length >= 3, true, 'the boxes of record, read and write');
  const buttons = find(zones.inspector, byClass('i-btns'));
  // The Inspector leaves the parts out (11.2); e (m5b-ui-editor-channel) needs no engine method.
  assert.equal(findAll(buttons, byClass('msr-box')).length, 0);
  assert.equal(elements(buttons).at(-1)!.attrs['data-part'], 'inspector-edit');
  assert.equal(findAll(zones.inspector, byClass('inspector-hold')).length, 0);
  // The reduced fixture has no transport at all; the full one without recording keeps it.
  const transport = renderTransport({ caps: { ...FULL, features: { ...FULL.features, recording: false } } });
  const group = find(transport, byAttr('data-part', 'transport-buttons'));
  const box = elements(group)[4]!;
  assert.deepEqual(classes(box).sort(), ['transport-hold', 'transport-hold-tbtn']);
  assertEmptyBox(box, 'the Record box');
  assert.deepEqual(findAll(transport, byAttr('data-part', 'transport-record')), []);
});

test('an engine without track.set_monitor or features.monitoring has no monitor; it is left out', () => {
  const caps = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'track.set_monitor') };
  const { inspector } = renderZones({ caps });
  assert.deepEqual(findAll(inspector, byAttr('data-part', 'inspector-monitor')), []);
  const buttons = find(inspector, byClass('i-btns'));
  assert.ok(elements(buttons)[2]!.attrs['data-part'] === 'inspector-record');
  assert.equal(elements(buttons)[3]!.attrs['data-part'], 'inspector-edit', 'the monitor takes no space (11.2)');
});

test('while a proposal is heard Record, the In selector, the monitor and Keep are disabled with the guard\'s reason; record enable and Discard are not (4.5 C5; 10.11, 22)', () => {
  const t = translator('en');
  const reason = t('guard.structural');
  const { headers, mixer, inspector } = renderZones({ heard: 'prop_1' });
  const record = find(renderTransport({ heard: 'prop_1' }), byAttr('data-part', 'transport-record'));
  assert.equal(record.attrs['aria-disabled'], 'true', 'Record');
  assert.equal(record.attrs.title, reason);
  const select = find(inspector, byTestId('inspector-input'));
  assert.ok('disabled' in select.attrs, 'the In selector');
  assert.equal(select.attrs.title, reason);
  const monitor = find(inspector, byAttr('data-part', 'inspector-monitor'));
  assert.ok('disabled' in monitor.attrs, 'the monitor');
  assert.equal(monitor.attrs.title, reason);
  // Record enable is engine state: it arms and disarms as before, on the header, the strip and the Inspector.
  for (const [what, root, id] of [['header', headers, 'track-record-trk_a'], ['strip', mixer, 'strip-record-trk_a']] as const) {
    const enable = find(root, byTestId(id));
    assert.ok(!('aria-disabled' in enable.attrs) && !('disabled' in enable.attrs), what);
  }
  assert.ok(!('aria-disabled' in find(inspector, byAttr('data-part', 'inspector-record')).attrs), 'inspector');
  // A recording that runs can be stopped.
  const running = find(renderTransport({ heard: 'prop_1', state: { recording: true, committing: false, armed: ['trk_a'], loop: null, takes: [] } }), byAttr('data-part', 'transport-record'));
  assert.ok(!('aria-disabled' in running.attrs) && !('disabled' in running.attrs));
  assert.equal(running.attrs['aria-pressed'], 'true');
  // With main heard nothing is held.
  const main = renderZones({ heard: 'main' });
  assert.ok(!('disabled' in find(main.inspector, byTestId('inspector-input')).attrs));
  assert.ok(!('disabled' in find(main.inspector, byAttr('data-part', 'inspector-monitor')).attrs));
  assert.ok(!('aria-disabled' in find(renderTransport({ heard: 'main' }), byAttr('data-part', 'transport-record')).attrs));

  // The pending takes: Keep commits onto main and is held; Discard moves the files to the trash and is not.
  const pending: PendingTake[] = [{ takeId: 'take_a1', trackId: 'trk_a', channels: 1, sampleRate: 48000, startFrame: '0', endedBy: 'device', overflows: '0' }];
  const snap = snapshotOf(['trk_a'], [vox()], [], []);
  const renderPending = (heard: string) => {
    const recordHost = host(snap, FULL, { recording: false, committing: false, armed: [], loop: null, takes: [] }, WITH_INPUT, () => structuralBlocked(heard), pending);
    const client = { model: { getSnapshot: () => snap }, getState: () => ({ connections: 1 }), subscribe: () => () => undefined } as unknown as SessionClient;
    return parse(
      renderToStaticMarkup(
        <HeardContext.Provider value={heard}>
          <PendingTakes controller={recordHost.controller} client={client} />
        </HeardContext.Provider>,
      ),
    );
  };
  const held = renderPending('prop_1');
  const keep = find(held, byTestId('pending-take-keep-take_a1'));
  assert.ok('disabled' in keep.attrs, 'Keep');
  assert.equal(keep.attrs.title, reason);
  assert.ok(!('disabled' in find(held, byTestId('pending-take-discard-take_a1')).attrs), 'Discard');
  assert.ok(!('disabled' in find(renderPending('main'), byTestId('pending-take-keep-take_a1')).attrs), 'Keep with main heard');
});

test('while a recording commits Record and the In selector of its track are aria-disabled with the reason, and enabled after (m6b-ui-loop-record; 3.0)', () => {
  const t = translator('en');
  const take = { takeId: 'take_1', trackId: 'trk_a', startFrame: '0', durableFrames: '48000', pass: 1, firstPass: 1, endedBy: 'stop', overflows: '0' };
  const committing: RecordState = { recording: false, committing: true, armed: ['trk_a'], loop: null, takes: [take] };
  const record = find(renderTransport({ state: committing }), byAttr('data-part', 'transport-record'));
  assert.equal(record.attrs['aria-disabled'], 'true');
  assert.ok(!('disabled' in record.attrs), 'it works in this build, not in this state');
  assert.equal(record.attrs.title, t('record.reason.committing'));
  const select = find(renderZones({ state: committing }).inspector, byTestId('inspector-input'));
  assert.equal(select.attrs['aria-disabled'], 'true');
  assert.ok(!('disabled' in select.attrs));
  assert.equal(select.attrs.title, t('input.reason.committing'));
  // Record enable stays free.
  assert.ok(!('aria-disabled' in find(renderZones({ state: committing }).headers, byTestId('track-record-trk_a')).attrs));
  // Another track's take does not hold this one's input.
  const other = find(renderZones({ state: { ...committing, takes: [{ ...take, trackId: 'trk_b' }] } }).inspector, byTestId('inspector-input'));
  assert.ok(!('aria-disabled' in other.attrs) && !('title' in other.attrs));
  // The revision arrived.
  const done: RecordState = { ...committing, committing: false };
  assert.ok(!('aria-disabled' in find(renderTransport({ state: done }), byAttr('data-part', 'transport-record')).attrs));
  const after = find(renderZones({ state: done }).inspector, byTestId('inspector-input'));
  assert.ok(!('aria-disabled' in after.attrs) && !('title' in after.attrs));
});

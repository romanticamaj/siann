// The Meter tab (m5b-ui-meter, m5c-ui-media-meter; UI redesign UR-14, 2.1,
// 3.0, 5.3, 11.1 "The Meter tab"; the mix-ai mockup's meter section): the
// right zone's third tab, its panel ported from the mockup's markup:
//
//   div.meter-panel
//     div.agent                    b the master's name, span.st "post-fader ·
//                                  click not included", the options gear
//     div.mp
//       div
//         div.bigmeter             .scale (the strips' signed labels at the
//                                  taper's positions), div.ch x2 (the canvas
//                                  paints them over the tab's height)
//         button.btn.small         the peak value (Peak, span.num); a click resets it
//       div.mv
//         div                      Short-term (3 s), .big value + LUFS, .lbar
//                                  (the bar and the target's line), .lticks
//         div.pair                 Momentary and Integrated (.mid)
//         div                      Target: select.field, .delta
//         label.chkrow             reset when playback starts (with meter.reset_loudness)
//         button.btn.small         Reset integrated loudness and peaks (with meter.reset_loudness)
//     canvas.meter-panel-canvas
//
// Every value (peak, loudness, the bar, the target's line, the line under
// the target) is written from the animation frame, never through React.
// Without features.loudness the tab is absent and its box an empty
// span.tab-meter-empty (UI redesign 3.0), and a stored Meter tab shows Plans.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { LoopClickController, TransportStateStore } from '../../src/renderer/model/loop-click';
import { MeterStore } from '../../src/renderer/model/meter-store';
import { PlanStore } from '../../src/renderer/model/plan-store';
import type { ReadModel } from '../../src/renderer/model/read-model';
import type { RealtimeClient } from '../../src/renderer/model/realtime-client';
import { LoudnessStore } from '../../src/renderer/model/loudness-store';
import { SessionClient } from '../../src/renderer/model/session-client';
import { TransportController } from '../../src/renderer/model/transport';
import { UndoHistory } from '../../src/renderer/model/undo-history';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { LAYOUT_KEY } from '../../src/renderer/shell/layout';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import { MeterPanel } from '../../src/renderer/shell/MeterPanel';
import { MeterSettingsStore } from '../../src/renderer/model/meter-settings';
import { Shell } from '../../src/renderer/shell/Shell';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { FakeSocket, until } from './support/fakes';
import { find, findAll, mockupRightZone, parse, sig, textOf, type Node } from './support/mockup-plan';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const SRC = path.resolve(__dirname, '..', '..', '..', 'src', 'renderer');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const WITHOUT_LOUDNESS: Capabilities = { ...FULL, features: { ...FULL.features, loudness: false } };
const WITHOUT_RESET: Capabilities = { ...FULL, methods: (FULL.methods ?? []).filter((m) => m !== 'meter.reset_loudness') };

const partOf = (n: Node) => n.attrs['data-part'];

function offlineClient(): SessionClient {
  const model = { getSnapshot: () => null, subscribe: () => () => undefined, select: () => undefined } as unknown as ReadModel;
  return new SessionClient({
    createSocket: () => {
      throw new Error('no socket in this test');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
    model,
  });
}

function fakeRealtime(): RealtimeClient {
  const loudness = new LoudnessStore();
  return {
    legend: () => ({ epoch: '1', entities: ['master'] }),
    latest: () => null,
    frameCount: () => 0,
    subscribe: () => () => undefined,
    subscribeLoudness: () => () => undefined,
    loudness,
  } as unknown as RealtimeClient;
}

function panel(caps: Capabilities = FULL, settings = new MeterSettingsStore(null)): string {
  const realtime = fakeRealtime();
  return renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <MeterPanel client={offlineClient()} realtime={realtime} store={new MeterStore(realtime)} settings={settings} />
    </CapabilitiesContext.Provider>,
  );
}

function shell(caps: Capabilities, stored: string | null = null): Node {
  const client = offlineClient();
  const plans = new PlanStore();
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const model = client.model;
  const loopClick = new LoopClickController({
    client,
    model,
    state: new TransportStateStore(client),
    deviceReady: () => false,
    capabilities: () => capabilitySelector(caps),
    toasts,
    locale: () => 'en',
  });
  const storage = { getItem: (key: string) => (key === LAYOUT_KEY ? stored : null), setItem: () => undefined };
  const markup = renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <Shell
        client={client}
        plans={plans}
        engineStatus={{ getSnapshot: () => null, subscribe: () => () => undefined }}
        store={createLayoutStore({ storage })}
        commands={new CommandRegistry()}
        platform="other"
        phase="online"
        toasts={toasts}
        realtime={null}
        transport={new TransportController({ client, playing: () => false, toasts, locale: () => 'en' })}
        loopClick={loopClick}
        history={new UndoHistory(client)}
        left={<p>left</p>}
        project={<p>project</p>}
        lower={<p>lower</p>}
        right={<p data-testid="the-plans">plans</p>}
        rightMeter={<p data-testid="the-meter">meter</p>}
      />
    </CapabilitiesContext.Provider>,
  );
  const zone = find(parse(markup), (n) => n.attrs['data-region'] === 'right-zone');
  assert.ok(zone, 'the right zone');
  return zone;
}

test('with features.loudness the tab row holds the mockup\'s Meter tab: button.tab[tab-meter], the bars icon and the catalog label', () => {
  const mock = find(parse(mockupRightZone('en')), (n) => partOf(n) === 'tab-meter')!;
  assert.equal(sig(mock), 'span.tab[tab-meter]');
  assert.deepEqual(mock.children.map((c) => [c.tag, c.classes.join('.'), c.attrs['data-icon']]), [['svg', 'i.s', 'bars']]);
  const zone = shell(FULL);
  const head = find(zone, (n) => partOf(n) === 'right-tabs')!;
  // (No hearing switch is passed to this Shell.)
  assert.deepEqual(head.children.map(sig), ['button.tab.on[tab-plans]', 'button.tab[tab-media]', 'button.tab[tab-meter]']);
  const tab = find(zone, (n) => partOf(n) === 'tab-meter')!;
  assert.equal(tab.attrs['data-testid'], 'tab-right-meter');
  assert.equal(tab.attrs.role, 'tab');
  assert.equal(tab.attrs['aria-selected'], 'false');
  assert.deepEqual(tab.children.map((c) => [c.tag, c.classes.join('.')]), [['svg', 'i.s']]);
  // The bars icon is the mockup's drawing.
  assert.deepEqual(tab.children[0]!.children.map((c) => c.attrs.d), ['M4 13V7M8 13V3M12 13V9']);
  assert.equal(textOf(tab), 'Meter');
  for (const [lang, word] of [['zh-TW', '電平表']] as const) {
    assert.equal(textOf(find(parse(mockupRightZone(lang)), (n) => partOf(n) === 'tab-meter')!), word, `the mockup's ${lang} label`);
  }
  // The Plans tab is selected, the zone shows its body.
  assert.ok(find(zone, (n) => n.attrs['data-testid'] === 'the-plans'));
  assert.equal(find(zone, (n) => n.attrs['data-testid'] === 'the-meter'), undefined);
});

test('a stored Meter tab is selected and the zone shows the Meter panel; without features.loudness it shows Plans', () => {
  const stored = JSON.stringify({ tabs: { right: 'meter' } });
  const zone = shell(FULL, stored);
  const tab = find(zone, (n) => partOf(n) === 'tab-meter')!;
  assert.deepEqual(tab.classes, ['tab', 'on']);
  assert.equal(tab.attrs['aria-selected'], 'true');
  assert.deepEqual(find(zone, (n) => partOf(n) === 'tab-plans')!.classes, ['tab']);
  assert.ok(find(zone, (n) => n.attrs['data-testid'] === 'the-meter'));
  assert.equal(find(zone, (n) => n.attrs['data-testid'] === 'the-plans'), undefined);
  const fallback = shell(WITHOUT_LOUDNESS, stored);
  assert.ok(find(fallback, (n) => n.attrs['data-testid'] === 'the-plans'), 'Plans while the engine has no loudness');
  assert.deepEqual(find(fallback, (n) => partOf(n) === 'tab-plans')!.classes, ['tab', 'on']);
});

test('without features.loudness the Meter tab is absent and its box is an empty span.tab-meter-empty', () => {
  const zone = shell(WITHOUT_LOUDNESS);
  assert.equal(find(zone, (n) => partOf(n) === 'tab-meter'), undefined);
  const head = find(zone, (n) => partOf(n) === 'right-tabs')!;
  assert.deepEqual(head.children.map(sig), ['button.tab.on[tab-plans]', 'button.tab[tab-media]', 'span.tab-meter-empty']);
  const box = head.children[2]!;
  assert.equal(box.attrs['aria-hidden'], 'true');
  for (const attr of ['role', 'tabindex', 'data-part', 'data-testid', 'title', 'aria-label']) assert.ok(!(attr in box.attrs), attr);
  assert.equal(textOf(box), '');
  assert.equal(box.children.length, 0);
});

// The mix-ai mockup's meter section (the reference of 11.2).
const MIX_AI = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html');
function mockupMeter(): Node {
  const source = fs.readFileSync(MIX_AI, 'utf8').replace(/\r\n/g, '\n');
  const at = source.indexOf('<section data-module="meter">');
  return parse(source.slice(at, source.indexOf('</section>', at)));
}
const root = (markup: string) => find(parse(markup), (n) => n.classes.includes('meter-panel'))!;
const byTestId = (node: Node, id: string) => find(node, (n) => n.attrs['data-testid'] === id);

test('the Meter panel is the mockup\'s: .agent, then .mp with the big meter and the peak beside .mv', () => {
  const mock = mockupMeter();
  const mp = find(mock, (n) => n.classes.includes('mp'))!;
  const panelRoot = root(panel());
  assert.equal(panelRoot.attrs['data-testid'], 'meter-panel');
  assert.deepEqual(panelRoot.children.map(sig), ['div.agent', 'div.mp', 'canvas.meter-panel-canvas']);
  const agent = panelRoot.children[0]!;
  assert.deepEqual(agent.children.map(sig).slice(0, 2), find(mock, (n) => n.classes.includes('agent'))!.children.map(sig));
  assert.equal(textOf(agent.children[0]!), 'Master');
  assert.equal(textOf(agent.children[1]!), 'post-fader · click not included');
  const gear = agent.children[2]!;
  assert.equal(sig(gear), 'button.iconbtn');
  assert.equal(gear.attrs['data-testid'], 'meter-options');
  assert.equal(gear.attrs['aria-haspopup'], 'menu');
  assert.equal(gear.attrs['aria-label'], 'Meter options');
  const ours = panelRoot.children[1]!;
  assert.deepEqual(ours.children.map(sig), mp.children.map(sig));
  const [left, mv] = ours.children as [Node, Node];
  assert.deepEqual(left.children.map(sig), mp.children[0]!.children.map(sig));
  const big = left.children[0]!;
  assert.equal(big.attrs['data-testid'], 'meter-panel-master');
  assert.deepEqual(big.children.map(sig), ['div.scale', 'div.ch', 'div.ch']);
  assert.deepEqual(big.children[0]!.children.map(textOf), ['+6', '0', '-6', '-12', '-24', '-40', '-60']);
  const peak = left.children[1]!;
  assert.equal(peak.attrs['data-testid'], 'meter-panel-peak');
  assert.equal(peak.attrs['aria-label'], 'Master peak; click to reset');
  assert.deepEqual(peak.children.map(sig), ['span', 'span.num']);
  assert.equal(textOf(peak.children[0]!), 'Peak');
  assert.equal(textOf(peak.children[1]!), '', 'written by the surface');
  assert.deepEqual(mv.children.map(sig), mp.children[1]!.children.map(sig));
  // Every colour of the panel is a token.
  for (const el of findAll(panelRoot, (n) => 'style' in n.attrs)) assert.doesNotMatch(el.attrs.style!, /#|rgb|\d+px/, el.attrs.style);
});

test('the loudness column: short-term large with its bar and ticks, momentary and integrated, the target, the option and the reset', () => {
  const mv = find(root(panel()), (n) => n.classes.includes('mv'))!;
  const [short, pair, target, option, reset] = mv.children as [Node, Node, Node, Node, Node];
  assert.deepEqual(short.children.map(sig), ['div.k', 'div.big', 'div.lbar', 'div.lticks']);
  assert.equal(textOf(short.children[0]!), 'Short-term (3 s)');
  const value = byTestId(short, 'loudness-short-term')!;
  assert.equal(textOf(value), '', 'written by the surface, not React');
  assert.equal(textOf(find(short.children[1]!, (n) => n.tag === 'small')!), 'LUFS');
  assert.deepEqual(short.children[2]!.children.map((n) => [n.tag, n.attrs['data-testid']]), [['i', 'meter-short-bar'], ['u', 'meter-target-line']]);
  assert.deepEqual(short.children[3]!.children.map(textOf), ['-30', '-24', '-18', '-12', '-6', '0']);
  assert.deepEqual(pair.children.map((d) => [textOf(d.children[0]!), d.children[1]!.attrs['data-testid'], textOf(d.children[1]!)]), [
    ['Momentary (0.4 s)', 'loudness-momentary', ''],
    ['Integrated (whole song)', 'loudness-integrated', ''],
  ]);
  assert.deepEqual(target.children.map(sig), ['div.k', 'select.field', 'div.delta']);
  assert.equal(textOf(target.children[0]!), 'Target');
  const select = target.children[1]!;
  assert.equal(select.attrs['data-testid'], 'meter-target');
  assert.equal(select.attrs['aria-label'], 'Loudness target');
  assert.deepEqual(select.children.map((o) => [o.attrs.value, textOf(o)]), [
    ['-14', '-14 LUFS (streaming)'],
    ['-16', '-16 LUFS (podcasts)'],
    ['-23', '-23 LUFS (broadcast, EBU R128)'],
  ]);
  assert.ok('selected' in select.children[0]!.attrs, '-14 by default');
  assert.equal(target.children[2]!.attrs['data-testid'], 'meter-delta');
  assert.equal(textOf(target.children[2]!), '', 'written by the surface');
  const box = find(option, (n) => n.tag === 'input')!;
  assert.equal(box.attrs.type, 'checkbox');
  assert.equal(box.attrs['data-testid'], 'meter-reset-on-play');
  assert.ok('checked' in box.attrs, 'on by default');
  assert.equal(textOf(option), 'Reset when playback starts');
  assert.equal(reset.attrs['data-testid'], 'meter-reset-loudness');
  assert.equal(reset.attrs.type, 'button');
  assert.equal(textOf(reset), 'Reset integrated loudness and peaks');
});

test('the kept settings show: a kept target is selected and a kept "off" unticks the option', () => {
  const settings = new MeterSettingsStore(null);
  settings.set({ target: -23, resetOnPlay: false });
  const mv = find(root(panel(FULL, settings)), (n) => n.classes.includes('mv'))!;
  const select = byTestId(mv, 'meter-target')!;
  assert.ok('selected' in select.children[2]!.attrs);
  assert.ok(!('checked' in byTestId(mv, 'meter-reset-on-play')!.attrs));
});

test('the option and the reset exist only when the engine lists meter.reset_loudness', () => {
  const mv = find(root(panel(WITHOUT_RESET)), (n) => n.classes.includes('mv'))!;
  assert.deepEqual(mv.children.map(sig), ['div', 'div.pair', 'div']);
  assert.equal(byTestId(mv, 'meter-reset-on-play'), undefined);
  assert.equal(byTestId(mv, 'meter-reset-loudness'), undefined);
});

test('the panel uses the tab\'s height: the big meter is no fixed height', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  const rule = /\.meter-panel \.bigmeter\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, '.meter-panel .bigmeter');
  assert.doesNotMatch(rule![1]!, /(^|;)\s*height\s*:/, 'no fixed height');
  assert.match(css, /\.meter-panel \.mp\s*\{[^}]*flex:\s*1/);
});

test('resetLoudness sends meter.reset_loudness {} once', async () => {
  const sockets: FakeSocket[] = [];
  const client = new SessionClient({
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      socket.handler = (message) => {
        if (message.type === 'auth') {
          queueMicrotask(() => socket.deliver({ type: 'auth', ok: true, sessionId: 'ses_0000000000000001', revision: 'r1', seq: '1', meters: null }));
          return;
        }
        if (message.method === 'engine.capabilities') queueMicrotask(() => socket.deliver({ requestId: message.requestId, ok: true, result: FULL as unknown as Record<string, unknown> }));
        if (message.method === 'meter.reset_loudness') queueMicrotask(() => socket.deliver({ requestId: message.requestId, ok: true, result: {} }));
      };
      sockets.push(socket);
      return socket;
    },
    currentEndpoint: async () => ({ port: 1, token: 'tok' }),
    schedule: () => () => undefined,
  });
  client.connect({ port: 1, token: 'tok' });
  sockets[0]!.onopen?.();
  await until(() => client.getState().status === 'connected', 'connected');
  await client.resetLoudness();
  const sent = sockets[0]!.requests('meter.reset_loudness');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.params, {});
});

test('no loudness value passes through React state: the panel and the loudness row read no store while rendering', () => {
  for (const file of [path.join(SRC, 'shell', 'dsp-load.ts'), path.join(SRC, 'shell', 'DspPanel.tsx'), path.join(SRC, 'model', 'loudness-target.ts')]) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /useState\(|useSyncExternalStore\(|useReducer\(/, path.basename(file));
  }
  // The panel keeps its settings and the menu's open state in React; no value of a meter does.
  const meterPanel = fs.readFileSync(path.join(SRC, 'shell', 'MeterPanel.tsx'), 'utf8');
  assert.doesNotMatch(meterPanel, /useSyncExternalStore\(\s*realtime|loudness\.read\(|store\.read\(/);
  const strip = fs.readFileSync(path.join(SRC, 'mixer', 'Strip.tsx'), 'utf8');
  const loudness = strip.slice(strip.indexOf('function LoudnessValue'), strip.indexOf('}', strip.indexOf('return <span', strip.indexOf('function LoudnessValue'))));
  assert.ok(loudness.length > 0, 'Strip.tsx has LoudnessValue');
  assert.doesNotMatch(loudness, /useState|useSyncExternalStore/);
});

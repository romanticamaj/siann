// The DSP panel (m5c-ui-media-meter; UI redesign 11.1, "The DSP panel"; the
// mix-ai mockup's meter section, .menu.dsp): the top bar's DSP load is a
// button that opens a small panel under it with the Average and Peak rows
// (a bar and a percentage from engine.status load), the dropout count, the
// line "device · buffer N · latency X ms" and Audio settings... (Studio
// Setup; absent where it is unavailable). The values are written through
// refs on each poll, never through React (5.6). The top bar's bar is the
// warning colour above 80 % average load and the error colour once the
// xruns rose above the count last seen with the panel open.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import type { EngineLoad } from '../../src/renderer/model/engine-status';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { bindDspPanel, DspPanelView, dspDeviceLine } from '../../src/renderer/shell/DspPanel';
import { bindDspDropouts, dspState, XrunLatch } from '../../src/renderer/shell/dsp-load';
import { find, findAll, parse, sig, textOf, type Node } from './support/mockup-plan';

const en = translator('en');
const MIX_AI = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html');

function mockupPanel(): Node {
  const source = fs.readFileSync(MIX_AI, 'utf8').replace(/\r\n/g, '\n');
  const at = source.indexOf('<div class="menu dsp">');
  return find(parse(source.slice(at, source.indexOf('</section>', at))), (n) => n.classes.includes('dsp'))!;
}

const STATUS = parseEngineStatus({
  device: { id: 'asio:scarlett', sampleRate: 48000, bufferFrames: 128, inputLatencyFrames: 64, outputLatencyFrames: 190 },
  deviceError: null,
  xruns: '3',
});

function view(onSetup: (() => void) | null = () => undefined): Node {
  const markup = renderToStaticMarkup(<DspPanelView status={STATUS} deviceName="Scarlett 4i4" t={en} onSetup={onSetup ?? undefined} />);
  return find(parse(markup), (n) => n.classes.includes('dsp'))!;
}

test('the panel is the mockup\'s .menu.dsp: the head, Average, Peak, the dropouts, a rule, the device line and Audio settings...', () => {
  const mock = mockupPanel();
  const ours = view();
  assert.deepEqual(ours.classes, ['menu', 'dsp']);
  assert.equal(ours.attrs['data-testid'], 'dsp-panel');
  assert.equal(ours.attrs.role, 'dialog');
  assert.deepEqual(ours.children.map((n) => n.tag), mock.children.map((n) => n.tag));
  assert.deepEqual(ours.children.slice(0, 4).map(sig), mock.children.slice(0, 4).map(sig));
  const [head, average, peak, dropouts] = ours.children as [Node, Node, Node, Node];
  assert.equal(textOf(head), 'Audio processing load');
  for (const [row, label, id] of [
    [average, 'Average', 'dsp-average'],
    [peak, 'Peak', 'dsp-peak'],
  ] as const) {
    assert.deepEqual(row.children.map(sig), ['span', 'span.bar', 'span.num'], label);
    assert.equal(textOf(row.children[0]!), label);
    assert.equal(row.children[2]!.attrs['data-testid'], id);
    assert.equal(textOf(row.children[2]!), '', `${label}: written through refs`);
  }
  assert.equal(textOf(dropouts.children[0]!), 'Dropouts');
  assert.equal(textOf(dropouts.children[1]!), '3');
  assert.equal(dropouts.children[1]!.attrs['data-testid'], 'dsp-dropouts');
  assert.equal(textOf(ours.children[5]!), 'Scarlett 4i4 · buffer 128 · latency 5.3 ms');
  const setup = ours.children[6]!;
  assert.equal(sig(setup), 'button.btn.small');
  assert.equal(setup.attrs['data-testid'], 'dsp-audio-settings');
  assert.equal(textOf(setup), 'Audio settings…');
  for (const el of findAll(ours, (n) => 'style' in n.attrs)) assert.doesNotMatch(el.attrs.style!, /#|rgb|\d+px/, el.attrs.style);
});

test('without Studio Setup there is no Audio settings button; without a device no device line', () => {
  const ours = view(null);
  assert.equal(find(ours, (n) => n.attrs['data-testid'] === 'dsp-audio-settings'), undefined);
  assert.equal(dspDeviceLine(null, en, 'x'), null);
  assert.equal(dspDeviceLine(parseEngineStatus({ device: null, deviceError: null, xruns: null }), en, 'x'), null);
  assert.equal(dspDeviceLine(STATUS, translator('zh-Hant'), 'Scarlett 4i4'), 'Scarlett 4i4 · 緩衝 128 · 延遲 5.3 ms');
});

test('Audio settings... opens Studio Setup and closes the panel', () => {
  const calls: string[] = [];
  const tree = DspPanelView({ status: STATUS, deviceName: 'Scarlett 4i4', t: en, onSetup: () => calls.push('setup'), onClose: () => calls.push('close') });
  const elements: ReactElement<Record<string, unknown>>[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<Record<string, unknown>>;
    elements.push(el);
    walk(el.props.children as ReactNode);
  };
  walk(tree);
  (elements.find((el) => el.props['data-testid'] === 'dsp-audio-settings')!.props.onClick as () => void)();
  assert.deepEqual(calls, ['close', 'setup']);
});

test('the panel\'s values are written from the load channel on each poll, not through React', () => {
  let value: EngineLoad | null = null;
  const listeners = new Set<() => void>();
  const source = { getLoad: () => value, subscribeLoad: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)) };
  const el = () => ({ style: { width: '' }, textContent: null as string | null });
  const targets = { averageBar: el(), averageNum: el(), peakBar: el(), peakNum: el() };
  const off = bindDspPanel(source, targets);
  assert.deepEqual([targets.averageBar.style.width, targets.averageNum.textContent, targets.peakNum.textContent], ['0%', '0%', '0%']);
  value = { average: 0.123, peak: 0.31 };
  for (const l of [...listeners]) l();
  assert.deepEqual([targets.averageBar.style.width, targets.averageNum.textContent, targets.peakBar.style.width, targets.peakNum.textContent], ['12.3%', '12%', '31.0%', '31%']);
  off();
  assert.equal(listeners.size, 0);
  const sourceText = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'shell', 'DspPanel.tsx'), 'utf8');
  assert.doesNotMatch(sourceText, /getLoad\(\)\s*\?\.|useSyncExternalStore\([^)]*Load/);
});

test('the top bar\'s state: warn above 80 % average, err once the dropouts rose since the panel was last open', () => {
  assert.equal(dspState(0.5, false), null);
  assert.equal(dspState(0.8, false), null);
  assert.equal(dspState(0.81, false), 'warn');
  assert.equal(dspState(0.1, true), 'err');
  assert.equal(dspState(0.95, true), 'err');
  const latch = new XrunLatch();
  assert.equal(latch.observe('2'), false, 'the first count seen is the baseline');
  assert.equal(latch.observe('2'), false);
  assert.equal(latch.observe('3'), true, 'a dropout latches');
  assert.equal(latch.observe('3'), true, 'and stays');
  latch.acknowledge();
  assert.equal(latch.observe('3'), false, 'opening the panel clears it');
  assert.equal(latch.observe(null), false);
  assert.equal(latch.observe('4'), true);
  // A new engine (the count restarts lower) is a new baseline.
  latch.acknowledge();
  assert.equal(latch.observe('0'), false);
  assert.equal(latch.observe('1'), true);
});

// The wiring of the latch to the panel and to the button's data-state
// (bindDspDropouts, which TopBar's DspLoad calls for the status poll, the
// panel opening and the panel closing; UI redesign 11.1, "The DSP panel": the
// error colour comes from the count rising "above the count last seen with
// the panel open"). A count that rises while the panel is open is seen there,
// so closing the panel leaves no error colour for it.
test('the dropouts\' wiring: a rise while closed colours the bar, the panel acknowledges on opening, while open and on closing', () => {
  let xruns: string | null = '2';
  let average = 0.1;
  const listeners = new Set<() => void>();
  const source = {
    getSnapshot: () => ({ xruns }),
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    getLoad: () => ({ average, peak: average }),
  };
  const attrs = new Map<string, string>();
  const root = { setAttribute: (name: string, value: string) => void attrs.set(name, value), removeAttribute: (name: string) => void attrs.delete(name) };
  const poll = (count: string | null) => {
    xruns = count;
    for (const l of [...listeners]) l();
  };
  const state = () => attrs.get('data-state') ?? null;
  const dropouts = bindDspDropouts(source, root);
  assert.equal(state(), null, 'the first count seen is the baseline');
  poll('3');
  assert.equal(state(), 'err', 'a rise while the panel is closed');
  assert.equal(dropouts.latched(), true);
  dropouts.panel(true);
  assert.equal(state(), null, 'opening the panel acknowledges it');
  poll('5');
  assert.equal(state(), null, 'a rise while the panel is open is seen there');
  assert.equal(dropouts.latched(), false);
  dropouts.panel(false);
  assert.equal(state(), null, 'closing the panel acknowledges what rose while it was open');
  poll('5');
  assert.equal(state(), null, 'the count last seen with the panel open is the baseline');
  poll('6');
  assert.equal(state(), 'err', 'a rise after the panel closed');
  // The warning colour of a high load shows under an acknowledged latch.
  average = 0.9;
  dropouts.panel(true);
  assert.equal(state(), 'warn');
  dropouts.panel(false);
  assert.equal(state(), 'warn');
  poll(null);
  assert.equal(state(), 'warn', 'a status without a count changes nothing');
  dropouts.off();
  assert.equal(listeners.size, 0);
  poll('99');
  assert.equal(state(), 'warn', 'unbound');
});

// DspLoad opens and closes its panel through that binding only, so no path
// (the button, Escape, a press outside, Audio settings…) closes the panel
// without acknowledging.
test('TopBar\'s DspLoad opens and closes the panel through the dropouts\' binding', () => {
  const sourceText = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'shell', 'TopBar.tsx'), 'utf8');
  const body = sourceText.slice(sourceText.indexOf('function DspLoad('), sourceText.indexOf('function OpenDspPanel('));
  assert.match(body, /bindDspDropouts\(/);
  const sets = body.match(/setOpen\([^)]*\)/g) ?? [];
  assert.deepEqual(sets, ['setOpen(next)'], 'one place sets the panel\'s state');
  assert.match(body, /dropouts\.current\?\.panel\(next\);\s*setOpen\(next\);/);
  assert.doesNotMatch(body, /\.acknowledge\(|\.observe\(|writeDspState/, 'the latch is driven by the binding only');
});

// The dropouts' count as the mockup writes it (meter, the DSP panel: "0 次"):
// a count with its counter word in Chinese, the bare count in English.
test('the dropouts\' count carries the catalog\'s counter word: "3 次" in Chinese, "3" in English', () => {
  const count = (locale: 'en' | 'zh-Hant' | 'zh-Hans', status: typeof STATUS | null) => {
    const root = parse(renderToStaticMarkup(<DspPanelView status={status} deviceName="Scarlett 4i4" t={translator(locale)} />));
    return textOf(find(root, (n) => n.attrs['data-testid'] === 'dsp-dropouts')!);
  };
  assert.equal(count('en', STATUS), '3');
  assert.equal(count('zh-Hant', STATUS), '3 次');
  assert.equal(count('zh-Hans', STATUS), '3 次');
  assert.equal(count('zh-Hant', null), '0 次', 'no status yet');
  assert.equal(count('en', null), '0');
});

// The DSP load is a button since m5c-ui-media-meter. It holds the room of the
// mockup's span.dsp and no more (no padding, no border, the span's margin):
// the top bar's budget at 1361 px has none over (e2e shell-layout measures
// it). Its hover box is drawn around it by a shadow, which takes no room.
test('button.dsp takes the span\'s room in the top bar: no padding, its hover box drawn, not laid out', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  const rule = /(?:^|\n)button\.dsp \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'button.dsp has its rule');
  const decl = (body: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:\\s*([^;]+);`).exec(body)?.[1]?.trim();
  assert.equal(decl(rule![1]!, 'padding'), '0');
  assert.equal(decl(rule![1]!, 'border'), '0');
  assert.equal(decl(rule![1]!, 'margin'), undefined, 'the margin is the mockup\'s .dsp margin');
  const hover = /(?:^|\n)button\.dsp:hover, button\.dsp\[aria-expanded="true"\] \{([^}]*)\}/.exec(css);
  assert.ok(hover, 'the hover rule');
  assert.equal(decl(hover![1]!, 'box-shadow'), '0 0 0 var(--space-half) var(--bg-4)');
});

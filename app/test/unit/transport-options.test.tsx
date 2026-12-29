// The record options in the bar (m5c-ui-transport; UI redesign 11.1, 2A and
// 2B, the transport's decisions of 2026-12-22; 11.2), against the markup of
// transport-a in docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/
// mockup.html (transportBar(), mode 'a' and the collapsed mode):
//
//   .tgroup (the click group): the metronome, then
//     button.tbtn.wide  count-in  "預備 2" / "Count 2", <i class="caret">, .lit while on
//     button.tbtn.wide  pre-roll  "預捲 1" / "Pre 1",   <i class="caret">, .lit while on
//     button.tbtn       punch in  (icon), .reclit while on, I in its tooltip
//     button.tbtn       punch out (icon), .reclit while on, O in its tooltip
//     button.tbtn.wide  the collapsed button, aria-haspopup=dialog, the count of
//                       options on (CSS shows it at 1360 px and less instead of the four)
//
// A toggle whose method the engine does not list is absent and keeps no box
// (11.2). The line under the top bar is text with role=status in .shell-banner,
// first, only while an option is on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { tipWithKey } from '../../src/renderer/keys/chord-label';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { LocatorsEntity } from '../../src/renderer/model/document';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { LoopClickController, TransportStateStore, type TransportState } from '../../src/renderer/model/loop-click';
import type { ReadModel, Snapshot } from '../../src/renderer/model/read-model';
import { recordIdle, recordLine } from '../../src/renderer/model/record-line';
import { SessionClient } from '../../src/renderer/model/session-client';
import { TransportController } from '../../src/renderer/model/transport';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import { RecordContext } from '../../src/renderer/shell/record-context';
import { RecordBarsPopover, RecordLine } from '../../src/renderer/shell/Recording';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { Transport } from '../../src/renderer/shell/Transport';
import { byAttr, byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';
import { recordHost } from './support/record-host';
import { sampleSnapshot } from './support/timeline';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const WITH_DEVICE = parseEngineStatus({ device: { id: 'fake', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 256, outputLatencyFrames: 256 }, xruns: '0' });

function without(methods: string[], features: string[]): Capabilities {
  return {
    ...FULL,
    methods: FULL.methods!.filter((m) => !methods.includes(m)),
    features: Object.fromEntries(Object.entries(FULL.features!).filter(([name]) => !features.includes(name))),
  };
}

const NO_PUNCH = without(['transport.set_punch'], ['punch']);
const NO_COUNT = without(['transport.set_count_in'], ['countIn']);
const NO_PREROLL = without(['transport.set_preroll'], ['preroll']);
const NONE = without(['transport.set_punch', 'transport.set_count_in', 'transport.set_preroll'], ['punch', 'countIn', 'preroll']);

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

function withLocators(snapshot: Snapshot): Snapshot {
  const locators: LocatorsEntity = { schema: 'siann.entity.locators.v1', id: 'locators', left: String(8 * 96000), right: String(12 * 96000) };
  return { ...snapshot, locators };
}

interface On {
  countIn?: boolean;
  preroll?: boolean;
  punchIn?: boolean;
  punchOut?: boolean;
}

function state(on: On): TransportState {
  return {
    cycle: false,
    click: { enabled: false, gainMilliDb: -12000 },
    punch: { in: on.punchIn ?? false, out: on.punchOut ?? false },
    preroll: { enabled: on.preroll ?? false, bars: 1 },
    countIn: { enabled: on.countIn ?? false, bars: 2 },
  };
}

function harness(caps: Capabilities, on: On, snapshot: Snapshot = withLocators(sampleSnapshot())) {
  const model = { getSnapshot: () => snapshot, subscribe: () => () => undefined } as unknown as ReadModel;
  const session = new SessionClient({
    createSocket: () => {
      throw new Error('no socket in this test');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
    model,
  });
  const store = new TransportStateStore(session);
  store.apply(state(on));
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const loopClick = new LoopClickController({ client: session, model, state: store, deviceReady: () => true, capabilities: () => capabilitySelector(caps), toasts, locale: () => 'en' });
  const transport = new TransportController({ client: session, playing: () => false, toasts, locale: () => 'en' });
  return { session, loopClick, transport, snapshot };
}

function render(caps: Capabilities, on: On, locale: Locale = 'en'): Element {
  const { session, loopClick, transport, snapshot } = harness(caps, on);
  installLocaleStore(fixedLocale(locale));
  try {
    return parse(
      renderToStaticMarkup(
        <CapabilitiesContext.Provider value={caps}>
          <RecordContext.Provider value={recordHost(snapshot, caps, { recording: false, committing: false, armed: ['trk_a'], loop: null, takes: [] })}>
            <Transport
              client={session}
              realtime={null}
              engineStatus={{ getSnapshot: () => WITH_DEVICE, subscribe: () => () => undefined }}
              layout={createLayoutStore({ storage: null })}
              commands={new CommandRegistry()}
              transport={transport}
              loopClick={loopClick}
              onStudioSetup={() => undefined}
            />
          </RecordContext.Provider>
        </CapabilitiesContext.Provider>,
      ),
    );
  } finally {
    installLocaleStore(fixedLocale('en'));
  }
}

const byTestId = (id: string) => byAttr('data-testid', id);
const has = (root: Element, id: string) => findAll(root, byTestId(id)).length > 0;
const clickGroup = (root: Element) => find(root, byAttr('data-part', 'transport-click'));
const ownText = (el: Element) => text(el).trim();
const ALL_ON: On = { countIn: true, preroll: true, punchIn: true, punchOut: true };

test('the mockup draws the options as these classes: .tbtn.wide with a caret, .tbtn for the punch, .reclit and .lit while on', () => {
  // transportBar()'s mode 'a', as the port reads it.
  assert.match(HTML, /<button class="tbtn wide \$\{st\.count\?'lit':''\}" data-a="count" data-m="count"[^>]*>預備 \$\{st\.countBars\}<i class="caret"><\/i><\/button>/);
  assert.match(HTML, /<button class="tbtn wide \$\{st\.pre\?'lit':''\}" data-a="pre" data-m="pre"[^>]*>預捲 \$\{st\.preBars\}<i class="caret"><\/i><\/button>/);
  assert.match(HTML, /<button class="tbtn \$\{st\.pin\?'reclit':''\}" data-a="pin" title="插入錄音起點（I）[^"]*">\$\{ic\('punchin'\)\}<\/button>/);
  assert.match(HTML, /<button class="tbtn \$\{st\.pout\?'reclit':''\}" data-a="pout" title="插入錄音終點（O）[^"]*">\$\{ic\('punchout'\)\}<\/button>/);
  assert.match(HTML, /<button class="tbtn wide" data-a="all" aria-haspopup="dialog" title="錄音選項">/);
});

test('count-in, pre-roll, punch in and punch out are toggles in the click group, after the metronome', () => {
  const root = render(FULL, ALL_ON);
  const group = clickGroup(root);
  assert.ok(classes(group).includes('tgroup'));
  const kids = elements(group).filter((el) => el.tag === 'button');
  assert.deepEqual(
    kids.map((el) => el.attrs['data-testid']),
    ['transport-metronome', 'record-toggle-count-in', 'record-toggle-preroll', 'record-toggle-punch-in', 'record-toggle-punch-out', 'record-options-button'],
  );
  const t = translator('en');
  const count = find(group, byTestId('record-toggle-count-in'));
  const pre = find(group, byTestId('record-toggle-preroll'));
  for (const [el, label, name] of [
    [count, 'Count 2', 'Count-in: 2 bars'],
    [pre, 'Pre 1', 'Pre-roll: 1 bar'],
  ] as const) {
    assert.deepEqual(classes(el).sort(), ['lit', 'record-toggle', 'tbtn', 'wide'], label);
    assert.equal(el.attrs['aria-pressed'], 'true', label);
    assert.equal(el.attrs.type, 'button');
    assert.equal(ownText(el), label);
    assert.equal(el.attrs.title, name);
    assert.equal(el.attrs['aria-label'], name);
    const caret = find(el, byClass('caret'));
    assert.equal(caret.tag, 'i');
    assert.equal(caret.attrs['aria-hidden'], 'true');
  }
  for (const [id, key, command] of [
    ['record-toggle-punch-in', 'record.toggle.punchIn', 'transport.punchIn'],
    ['record-toggle-punch-out', 'record.toggle.punchOut', 'transport.punchOut'],
  ] as const) {
    const el = find(group, byTestId(id));
    assert.deepEqual(classes(el).sort(), ['reclit', 'record-toggle', 'tbtn'], id);
    assert.equal(el.attrs['aria-pressed'], 'true', id);
    assert.equal(el.attrs.title, tipWithKey(t, t(key), command), id);
    assert.match(el.attrs.title!, command === 'transport.punchIn' ? /\(I\)|I\b/ : /\(O\)|O\b/);
    assert.equal(el.attrs['aria-label'], t(command === 'transport.punchIn' ? 'record.option.punchIn' : 'record.option.punchOut'));
    assert.equal(find(el, (e) => e.tag === 'svg').tag, 'svg');
    assert.equal(ownText(el), '');
  }
});

test('off, the toggles are neither lit nor pressed', () => {
  const group = clickGroup(render(FULL, {}));
  for (const id of ['record-toggle-count-in', 'record-toggle-preroll', 'record-toggle-punch-in', 'record-toggle-punch-out']) {
    const el = find(group, byTestId(id));
    assert.equal(el.attrs['aria-pressed'], 'false', id);
    assert.ok(!classes(el).includes('lit') && !classes(el).includes('reclit'), id);
  }
});

test('Chinese keeps the mockup\'s 預備 2 and 預捲 1, and the full names', () => {
  const group = clickGroup(render(FULL, ALL_ON, 'zh-Hant'));
  assert.equal(ownText(find(group, byTestId('record-toggle-count-in'))), '預備 2');
  assert.equal(ownText(find(group, byTestId('record-toggle-preroll'))), '預捲 1');
  assert.equal(find(group, byTestId('record-toggle-count-in')).attrs['aria-label'], '預備拍：2 小節');
  assert.equal(find(group, byTestId('record-toggle-preroll')).attrs.title, '預捲：1 小節');
  const hans = clickGroup(render(FULL, ALL_ON, 'zh-Hans'));
  assert.equal(ownText(find(hans, byTestId('record-toggle-count-in'))), '预备 2');
  assert.equal(ownText(find(hans, byTestId('record-toggle-preroll'))), '预卷 1');
});

test('the collapsed button: .tbtn.wide with aria-haspopup=dialog, naming how many options are on', () => {
  const t = translator('en');
  for (const [on, n] of [
    [ALL_ON, 4],
    [{ countIn: true, punchIn: true }, 2],
    [{}, 0],
  ] as const) {
    const button = find(clickGroup(render(FULL, on)), byTestId('record-options-button'));
    assert.deepEqual(classes(button).sort(), ['record-options-all', 'tbtn', 'wide']);
    assert.equal(button.attrs['aria-haspopup'], 'dialog');
    const badges = findAll(button, byClass('rec-count'));
    if (n === 0) assert.equal(badges.length, 0);
    else assert.equal(text(badges[0]!), String(n));
    assert.ok(text(button).startsWith(t('record.options')), text(button));
    assert.equal(button.attrs.title, n === 0 ? t('record.options') : t('record.optionsCount', { count: n }));
  }
});

test('a toggle whose method the engine does not list is absent and keeps no box (11.2)', () => {
  const ids = (caps: Capabilities) =>
    elements(clickGroup(render(caps, ALL_ON)))
      .map((el) => el.attrs['data-testid'] ?? classes(el).join('.'))
      .filter(Boolean);
  assert.deepEqual(ids(NO_PUNCH), ['transport-metronome', 'record-toggle-count-in', 'record-toggle-preroll', 'record-options-button']);
  assert.deepEqual(ids(NO_COUNT), ['transport-metronome', 'record-toggle-preroll', 'record-toggle-punch-in', 'record-toggle-punch-out', 'record-options-button']);
  assert.deepEqual(ids(NO_PREROLL), ['transport-metronome', 'record-toggle-count-in', 'record-toggle-punch-in', 'record-toggle-punch-out', 'record-options-button']);
  assert.deepEqual(ids(NONE), ['transport-metronome']);
  // No hold or empty element stands in for an absent toggle.
  for (const caps of [NO_PUNCH, NO_COUNT, NO_PREROLL, NONE]) {
    const group = clickGroup(render(caps, ALL_ON));
    assert.equal(findAll(group, (el) => el.attrs['aria-hidden'] === 'true' && el.tag !== 'i' && el.tag !== 'svg').length, 0);
  }
});

function renderLine(on: On, locale: Locale = 'en', snapshot: Snapshot = withLocators(sampleSnapshot())): string {
  const { session, loopClick } = harness(FULL, on, snapshot);
  installLocaleStore(fixedLocale(locale));
  try {
    return renderToStaticMarkup(
      <CapabilitiesContext.Provider value={FULL}>
        <RecordLine client={session} loopClick={loopClick} />
      </CapabilitiesContext.Provider>,
    );
  } finally {
    installLocaleStore(fixedLocale('en'));
  }
}

test('the line is text with role=status, the lead in --tx-2 and the options in a <b>, only while an option is on', () => {
  const t = translator('en');
  const on = { countIn: true, punchIn: true };
  const markup = renderLine(on);
  const root = find(parse(markup), byClass('record-line'));
  assert.equal(root.tag, 'div');
  assert.equal(root.attrs.role, 'status');
  assert.equal(root.attrs['data-testid'], 'record-line');
  assert.equal(text(root), 'Record: count-in 2 bars, punch in (starts at 9.1.1.0)');
  assert.equal(text(root), recordLine(state(on), { left: 8n * 96000n, right: 12n * 96000n }, [], 48000, t));
  assert.equal(text(find(root, (el) => el.tag === 'b')), 'count-in 2 bars, punch in (starts at 9.1.1.0)');
  assert.equal(findAll(root, (el) => el.tag === 'button' || el.tag === 'input').length, 0, 'not a control');
  assert.equal(renderLine({}), '');
  assert.equal(text(find(parse(renderLine(on, 'zh-Hant')), byClass('record-line'))), '按下錄音：預備拍 2 小節、插入起點（9.1.1.0 開始錄）');
});

test('the line is rendered first in .shell-banner, before the connection banner', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'shell', 'Shell.tsx'), 'utf8');
  const banner = source.slice(source.indexOf('<div className="shell-banner">'));
  assert.ok(banner.length > 0);
  const line = banner.indexOf('<RecordLine ');
  // The disconnect banner (ConnectionBanner.tsx, m5c-ui-feedback-window).
  const connection = banner.indexOf('<ShellConnectionBanner');
  assert.ok(line > 0 && line < connection, 'RecordLine before the connection banner');
});

test('Record\'s tooltip carries the line, or the idle sentence when none is on', () => {
  const t = translator('en');
  const tip = tipWithKey(t, t('transport.record'), 'transport.record');
  const onTitle = find(render(FULL, { countIn: true }), byTestId('transport-record')).attrs.title;
  assert.equal(onTitle, `${tip}\n${recordLine(state({ countIn: true }), null, [], 48000, t)}`);
  const idleTitle = find(render(FULL, {}), byTestId('transport-record')).attrs.title;
  assert.equal(idleTitle, `${tip}\n${recordIdle(t)}`);
});

test('the bars popover reuses the options panel\'s bar field', () => {
  // A source check: the popover's field is BarsField, as the panel's are.
  const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'shell', 'Recording.tsx'), 'utf8');
  const pop = source.slice(source.indexOf('export function RecordBarsPopover'));
  assert.ok(pop.length > 0 && /<BarsField /.test(pop.slice(0, pop.indexOf('\nexport '))));
  assert.match(pop, /className="pop record-bars-pop"/);
  assert.ok(has(render(FULL, ALL_ON), 'transport-record'));
});

function renderBars(which: 'countIn' | 'preroll', locale: Locale = 'en'): Element {
  const { loopClick } = harness(FULL, { countIn: true, preroll: false });
  installLocaleStore(fixedLocale(locale));
  try {
    return parse(renderToStaticMarkup(<RecordBarsPopover loopClick={loopClick} which={which} x={0} y={0} onClose={() => undefined} />));
  } finally {
    installLocaleStore(fixedLocale('en'));
  }
}

test('the bars popover is bars()\'s markup: .pop > .frow (label with the switch, span with input.input.mono and span.hint), then div.hint', () => {
  // The mockup's bars(), as the port reads it (transport-a-state2).
  assert.match(
    HTML,
    /function bars\(key,label,lab2\)\{pop\.innerHTML=`<div class="frow" style="grid-template-columns:1fr auto;margin:0"><label style="display:flex;gap:8px;align-items:center;color:var\(--tx-1\)"><input type="checkbox"[^>]*>\$\{label\}<\/label><span style="display:flex;gap:6px;align-items:center"><input class="input mono" type="number" min="1" max="8"[^>]*style="width:54px"><span class="hint">小節<\/span><\/span><\/div><div class="hint" style="margin-top:8px">\$\{lab2\}<\/div>`\}/,
  );
  const t = translator('en');
  for (const which of ['countIn', 'preroll'] as const) {
    const root = elements(renderBars(which))[0]!;
    assert.deepEqual(classes(root).sort(), ['pop', 'record-bars-pop'], which);
    const kids = elements(root);
    assert.deepEqual(
      kids.map((el) => [el.tag, classes(el).join(' ')]),
      [
        ['div', 'frow'],
        ['div', 'hint'],
      ],
      which,
    );
    const row = elements(kids[0]!);
    assert.deepEqual(
      row.map((el) => el.tag),
      ['label', 'span'],
      which,
    );
    const label = row[0]!;
    assert.deepEqual(elements(label).map((el) => [el.tag, el.attrs.type]), [['input', 'checkbox']], which);
    assert.equal(text(label), t(which === 'countIn' ? 'record.option.countIn' : 'record.option.preroll'));
    const field = elements(row[1]!);
    assert.deepEqual(
      field.map((el) => [el.tag, classes(el).join(' ')]),
      [
        ['input', 'input mono'],
        ['span', 'hint'],
      ],
      which,
    );
    assert.equal(field[0]!.attrs.type, 'number');
    assert.equal(field[0]!.attrs.min, '1');
    assert.equal(field[0]!.attrs.max, '8');
    assert.equal(field[0]!.attrs['data-testid'], 'record-bars-input');
    assert.equal(field[0]!.attrs.value, which === 'countIn' ? '2' : '1');
    assert.equal(text(field[1]!), t('record.option.barsUnit'));
    assert.equal(text(kids[1]!), t(which === 'countIn' ? 'record.toggle.countInHint' : 'record.toggle.prerollHint'));
  }
  assert.equal(text(elements(elements(elements(renderBars('countIn', 'zh-Hant'))[0]!)[0]!)[1]!), '小節');
});

// shell.css's rules as selectors and property names (comments dropped; a
// rule inside @media is read as its own).
const SHELL_CSS = path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css');

function cssRules(): Array<{ selectors: string[]; props: string[] }> {
  const body = fs.readFileSync(SHELL_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Array<{ selectors: string[]; props: string[] }> = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({
      selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
      props: m[2]!
        .split(';')
        .map((d) => d.split(':')[0]!.trim())
        .filter(Boolean),
    });
  }
  return out;
}

test('the bars popover\'s rule holds only what the shared .pop does not draw: fixed where it opened, and its width', () => {
  const rules = cssRules().filter((rule) => rule.selectors.includes('.record-bars-pop'));
  assert.equal(rules.length, 1, 'one rule for .record-bars-pop');
  assert.deepEqual([...rules[0]!.props].sort(), ['max-width', 'position']);
});

test('the bars popover\'s .frow, .input and .hint are the mockup\'s, styled under .record-bars-pop only (11.1, adding a track)', () => {
  const selectors = cssRules().flatMap((rule) => rule.selectors).filter((s) => s.includes('.record-bars-pop') && s !== '.record-bars-pop');
  for (const part of ['.frow', '.frow > label', '.frow > span', '.input', '.input:focus', '.hint', '> .hint']) {
    assert.ok(selectors.includes(`.record-bars-pop ${part}`), `.record-bars-pop ${part}: ${selectors.join(' | ')}`);
  }
  assert.deepEqual(
    selectors.filter((s) => !s.startsWith('.record-bars-pop ')),
    [],
  );
  // The M5b panel's field classes are not the popover's.
  const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'shell', 'Recording.tsx'), 'utf8');
  const pop = source.slice(source.indexOf('export function RecordBarsPopover'), source.indexOf('function usePopupDismiss'));
  assert.doesNotMatch(pop, /record-option|record-bars-(?:name|unit|hint)/);
});

test('the transport\'s classes no report lists are styled under the module\'s root, never alone (11.1, adding a track)', () => {
  const MODULE = /\.(?:tbtn\.wide|caret|reclit|rec-count|record-toggle|record-options-all)\b|transport-metronome/;
  const selectors = cssRules().flatMap((rule) => rule.selectors).filter((s) => MODULE.test(s));
  assert.ok(selectors.length >= 6, selectors.join(' | '));
  assert.deepEqual(
    // (`.transport:has(...)`: the module's root in a state, as the time format's collapse;
    // `.topbar[data-tight] .transport`: the module's root in a bar that takes the 1360 px
    // step by what fits, top-bar-fit.ts.)
    selectors.filter((s) => !/^(?:\.topbar\[data-tight\] )?\.transport(?::has\([^)]*\))? /.test(s)),
    [],
  );
});

test('the metronome carries the mockup\'s caret (transport-a, data-m=click), aria-hidden', () => {
  assert.match(HTML, /<button class="tbtn \$\{st\.click\?'lit':''\}" data-a="click" data-m="click"[^>]*>\$\{ic\('metro'\)\}<i class="caret"><\/i><\/button>/);
  const metro = find(clickGroup(render(FULL, {})), byTestId('transport-metronome'));
  const kids = elements(metro);
  assert.deepEqual(
    kids.map((el) => el.tag),
    ['svg', 'i'],
  );
  assert.deepEqual(classes(kids[1]!), ['caret']);
  assert.equal(kids[1]!.attrs['aria-hidden'], 'true');
});

test('a locator value reads bar.beat in its cell and bar.beat.sixteenth.tick in its name and tooltip (UI redesign 11.1)', () => {
  const root = render(FULL, {});
  const left = find(root, byTestId('locator-left'));
  const right = find(root, byTestId('locator-right'));
  const t = translator('en');
  // The cell keeps bar.beat: transport-a's 9.1.1.0 does not fit the bar at 1361 px.
  assert.equal(text(left), '9.1');
  assert.equal(text(right), '13.1');
  // The whole position, as the field opens with it and the line says it.
  assert.equal(left.attrs['aria-label'], `${t('transport.leftLocator')} 9.1.1.0`);
  assert.equal(right.attrs['aria-label'], `${t('transport.rightLocator')} 13.1.1.0`);
  assert.equal(left.attrs.title, `${t('transport.leftLocator')}\n9.1.1.0`);
  assert.equal(right.attrs.title, `${t('transport.rightLocator')}\n13.1.1.0`);
});

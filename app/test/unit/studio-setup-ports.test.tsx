// Studio Setup's port columns (m5c-ui-io-names; UI redesign 11.1, "Names,
// pairs and levels"; UX review audio-setup/report.md, module 2,
// audio-setup-a; the mockup's setupHTML() and rowsHTML()):
//
// - `.ports > .pcol` twice, inputs then outputs, each `.pcol-h` (h3, the
//   channel count, the right-hand note) over `.plist`;
// - each `.pgrp` (`.linked` for a linked pair) holds `button.link
//   [aria-pressed]` when it can link, then one `.prow` (a linked pair, a lone
//   channel) or two; a `.prow` is span, `.n`, `.d` (the driver's name),
//   `input.pname` (the user's name, the default as placeholder), `.tail`;
// - an input row's tail is its `.lvl` (`.two` on a linked pair); an output
//   row's is the main output mark on a pair's first row, the master's `.lvl
//   .short.two` beside the mark that plays, and `button.test`;
// - the parts whose engine feature is missing are absent and take no space;
// - a name edit goes to the names store, never to the engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';

import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import { IoNamesStore, type IoView } from '../../src/renderer/model/io-names-store';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { PortColumns, testToneOf, type PortActions } from '../../src/renderer/shell/StudioSetupPorts';
import { byAttr, byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';
import { rowsHTML, shape } from './support/io-mockup';
import { IO_CAPS, settle } from './support/io-client';

const ACTIONS: PortActions = { rename: () => undefined, link: () => undefined, unlink: () => undefined, main: () => undefined, test: () => undefined };

const VIEW: IoView = {
  loaded: true,
  inputId: 'ASIO/Scarlett',
  outputId: 'ASIO/Scarlett',
  inputCount: 6,
  outputCount: 4,
  inputNames: ['Mic 1', 'Inst 2', 'Line 3', 'Line 4', 'Loop 5', 'Loop 6'],
  outputNames: ['Out 1', 'Out 2', 'Out 3', 'Out 4'],
  inputs: { names: { '0': 'Vox mic', '2': 'Keys' }, pairs: [2] },
  outputs: { names: { '0': 'Monitors' }, pairs: [0, 2] },
};

function render(node: ReactNode, caps: Capabilities = IO_CAPS, locale: Locale = 'en'): Element {
  const before = localeStore();
  installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(<CapabilitiesContext.Provider value={caps}>{node}</CapabilitiesContext.Provider>));
  } finally {
    installLocaleStore(before);
  }
}

const columns = (view: IoView = VIEW, options: { caps?: Capabilities; main?: number | null; recording?: boolean; locale?: Locale } = {}) =>
  find(render(<PortColumns view={view} mainFirst={options.main === undefined ? 0 : options.main} recording={options.recording ?? false} actions={ACTIONS} />, options.caps, options.locale), byClass('ports'));

// The app's own classes and the state classes the mockup's script sets later.
const skip = (c: string) => c.startsWith('io-') || c === 'idle' || c === 'on' || c === 'quiet';

test('.ports holds two .pcol, inputs then outputs, each .pcol-h over .plist', () => {
  const ports = columns();
  const cols = elements(ports);
  assert.deepEqual(cols.map((c) => classes(c).filter((k) => !skip(k))), [['pcol'], ['pcol']]);
  for (const col of cols) assert.deepEqual(elements(col).map((el) => classes(el)[0]), ['pcol-h', 'plist']);
  const [inputs, outputs] = cols.map((c) => elements(c)[0]!);
  assert.deepEqual(elements(inputs!).map((el) => el.tag), ['h3', 'span', 'span']);
  assert.equal(text(elements(inputs!)[0]!), 'Inputs');
  assert.equal(text(elements(inputs!)[1]!), '6 channels');
  assert.equal(text(elements(inputs!)[2]!), 'Live level');
  assert.ok(classes(elements(inputs!)[2]!).includes('r'));
  assert.equal(text(elements(outputs!)[0]!), 'Outputs');
  assert.equal(text(elements(outputs!)[1]!), '4 channels');
  assert.equal(text(elements(outputs!)[2]!), 'Names are kept on this computer only');
  // zh-TW: the mockup's words.
  const zh = elements(columns(VIEW, { locale: 'zh-Hant' }));
  assert.deepEqual(elements(elements(zh[0]!)[0]!).map(text), ['輸入', '6 個聲道', '即時音量']);
  assert.deepEqual(elements(elements(zh[1]!)[0]!).map(text), ['輸出', '4 個聲道', '名稱只存在這台電腦']);
});

test('the input rows are rowsHTML()\'s: unlinked pairs two rows under a link button, a linked pair one row with a two-bar level', () => {
  const list = find(elements(columns())[0]!, byClass('plist'));
  const mockup = parse(
    rowsHTML(
      [
        { ch: [1], d: 'Mic 1', name: 'Vox mic', base: 0.5 },
        { ch: [2], d: 'Inst 2', name: '', base: 0.5 },
        { ch: [3, 4], d: 'Line', name: 'Keys', base: 0.5 },
        { ch: [5], d: 'Loop 5', name: '', base: 0.5 },
        { ch: [6], d: 'Loop 6', name: '', base: 0.5 },
      ],
      'in',
    ),
  );
  assert.deepEqual(elements(list).map((g) => shape(g, skip)), elements(mockup).map((g) => shape(g, skip)));
  const groups = elements(list);
  assert.deepEqual(groups.map((g) => classes(g).includes('linked')), [false, true, false]);
  assert.deepEqual(groups.map((g) => find(g, byClass('link')).attrs['aria-pressed']), ['false', 'true', 'false']);
  const rows = findAll(list, byClass('prow'));
  assert.deepEqual(rows.map((r) => text(find(r, byClass('n')))), ['1', '2', '3/4', '5', '6']);
  assert.deepEqual(rows.map((r) => text(find(r, byClass('d')))), ['Mic 1', 'Inst 2', 'Line', 'Loop 5', 'Loop 6']);
  const fields = rows.map((r) => find(r, byClass('pname')));
  assert.deepEqual(fields.map((f) => f.attrs.value), ['Vox mic', '', 'Keys', '', '']);
  assert.deepEqual(fields.map((f) => f.attrs.placeholder), ['Input 1', 'Input 2', 'Stereo In 3/4', 'Input 5', 'Input 6']);
  assert.equal(fields[0]!.attrs['aria-label'], 'Name of input 1');
  // React writes the attributes' DOM spelling (spellCheck, maxLength); HTML ignores their case.
  const attr = (el: Element, name: string) => Object.entries(el.attrs).find(([k]) => k.toLowerCase() === name)?.[1];
  assert.equal(attr(fields[0]!, 'spellcheck'), 'false');
  assert.equal(attr(fields[0]!, 'maxlength'), '64');
  // Each level reads the device's channel, device_input:<0-based>.
  assert.deepEqual(rows.map((r) => find(r, byClass('lvl')).attrs['data-ref']), ['device_input:0', 'device_input:1', 'device_input:2', 'device_input:4', 'device_input:5']);
  assert.ok(classes(find(rows[2]!, byClass('lvl'))).includes('two'));
  // The engine meters each channel mono: a linked pair's second bar reads its second channel.
  assert.deepEqual(rows.map((r) => find(r, byClass('lvl')).attrs['data-pair']), [undefined, undefined, 'device_input:3', undefined, undefined]);
});

test('the output rows: the mark on each pair\'s first row, the master\'s short level beside the mark that plays, Test on every row', () => {
  const list = find(elements(columns(VIEW, { main: 0 }))[1]!, byClass('plist'));
  const mockup = parse(rowsHTML([{ ch: [1, 2], d: 'Out', name: 'Monitors', main: true }, { ch: [3, 4], d: 'Out', name: '' }], 'out'));
  const rows = findAll(list, byClass('prow'));
  assert.equal(rows.length, 2);
  // The playing pair: the mockup's tail, .mainmark, .lvl.short.two, button.btn0.test (the mark a pressed button here, 11.1).
  const tail = (el: Element) => elements(find(el, byClass('tail'))).map((c) => classes(c).filter((k) => !skip(k)).sort().join('.'));
  assert.deepEqual(tail(rows[0]!), tail(findAll(mockup, byClass('prow'))[0]!));
  const mark = find(rows[0]!, byClass('mainmark'));
  assert.equal(mark.tag, 'button');
  assert.equal(mark.attrs['aria-pressed'], 'true');
  assert.equal(text(mark), 'Main output');
  assert.equal(find(rows[0]!, byClass('lvl')).attrs['data-ref'], 'master');
  // Another pair: a quiet button that sets it.
  const set = find(rows[1]!, byClass('mainmark'));
  assert.equal(set.attrs['aria-pressed'], 'false');
  assert.equal(text(set), 'Set as main output');
  assert.equal(findAll(rows[1]!, byClass('lvl')).length, 0, 'no other output has a level');
  assert.equal(text(find(rows[1]!, byClass('test'))), 'Test');
  // A fallback: the mark is on the pair that plays.
  const fallback = findAll(find(elements(columns(VIEW, { main: 2 }))[1]!, byClass('plist')), byClass('mainmark'));
  assert.deepEqual(fallback.map((m) => m.attrs['aria-pressed']), ['false', 'true']);
  // zh-TW: 主輸出 and 測試.
  const zh = find(elements(columns(VIEW, { locale: 'zh-Hant' }))[1]!, byClass('plist'));
  assert.equal(text(find(zh, byClass('mainmark'))), '主輸出');
  assert.equal(text(find(zh, byClass('test'))), '測試');
});

test('Test sends two channels on a linked row and one on a row of an unlinked pair or a lone channel', () => {
  const unlinked: IoView = { ...VIEW, outputCount: 3, outputs: { names: {}, pairs: [] } };
  const rows = findAll(find(elements(columns(unlinked))[1]!, byClass('plist')), byClass('prow'));
  assert.deepEqual(rows.map((r) => find(r, byClass('test')).attrs['data-testid']), ['io-test-0', 'io-test-1', 'io-test-2']);
  assert.deepEqual(testToneOf([0, 1]), { first: 0, channels: 2 });
  assert.deepEqual(testToneOf([2]), { first: 2, channels: 1 });
  assert.deepEqual(testToneOf([3]), { first: 3, channels: 1 });
});

test('while recording Test and the main output button are disabled with the reason', () => {
  const t = translator('en');
  const list = find(elements(columns(VIEW, { recording: true }))[1]!, byClass('plist'));
  for (const button of [...findAll(list, byClass('test')), find(findAll(list, byClass('prow'))[1]!, byClass('mainmark'))]) {
    assert.ok('disabled' in button.attrs, text(button));
    assert.equal(button.attrs.title, t('io.recordingReason'));
  }
  // The pressed mark is not a control to block.
  const playing = find(list, (el) => classes(el).includes('mainmark') && el.attrs['aria-pressed'] === 'true');
  assert.ok(!('disabled' in playing.attrs));
});

test('without features.inputMeters no level and no "Live level"; without testTone no Test; without mainOutput no mark and no master level', () => {
  const noMeters = columns(VIEW, { caps: { ...IO_CAPS, features: { testTone: true, mainOutput: true } } });
  assert.equal(findAll(elements(noMeters)[0]!, byClass('lvl')).length, 0);
  assert.equal(findAll(elements(elements(noMeters)[0]!)[0]!, byClass('r')).length, 0, 'no empty note either');
  // The master's level is the graph's meter, not an input meter: it stays.
  assert.equal(findAll(elements(noMeters)[1]!, byClass('lvl')).length, 1);
  const noTone = columns(VIEW, { caps: { ...IO_CAPS, features: { inputMeters: true, mainOutput: true } } });
  assert.equal(findAll(noTone, byClass('test')).length, 0);
  const noMain = columns(VIEW, { caps: { ...IO_CAPS, features: { inputMeters: true, testTone: true } } });
  assert.equal(findAll(noMain, byClass('mainmark')).length, 0);
  assert.equal(findAll(elements(noMain)[1]!, byClass('lvl')).length, 0);
  // Tails without a part keep no empty element.
  for (const row of findAll(elements(noMain)[1]!, byClass('prow'))) assert.deepEqual(elements(find(row, byClass('tail'))).map((el) => classes(el)[0]), ['btn0']);
});

test('no input open: the input column says so in the mockup\'s words and lists nothing', () => {
  const none = columns({ ...VIEW, inputId: null, inputCount: null, inputNames: null, inputs: undefined });
  const inputs = elements(none)[0]!;
  assert.equal(findAll(inputs, byClass('prow')).length, 0);
  assert.equal(text(elements(elements(inputs)[0]!)[1]!), '', 'no channel count');
  assert.equal(findAll(elements(inputs)[0]!, byClass('r')).length, 0);
  const empty = find(inputs, byClass('io-none'));
  assert.equal(text(empty), 'No input device is open, so nothing can be recorded.Choose one in Input device above.');
  const zh = elements(columns({ ...VIEW, inputId: null, inputCount: null, inputNames: null, inputs: undefined }, { locale: 'zh-Hant' }))[0]!;
  assert.equal(text(find(zh, byClass('io-none'))), '沒有開啟輸入裝置，所以不能錄音。在上方的「輸入裝置」選一個。');
});

test('a name edit goes to the names store and the shell\'s record, never to the engine', async () => {
  const keeps: unknown[] = [];
  const status = { getSnapshot: () => null, subscribe: () => () => undefined };
  const list = { getSnapshot: () => ({ devices: null, last: null }), subscribe: () => () => undefined };
  const store = new IoNamesStore({ status, list, bridge: { load: async () => ({}), keep: async (id, entry) => void keeps.push([id, entry]) } });
  await settle();
  // No device: nothing to name, nothing kept.
  store.rename('inputs', 0, 'Vox');
  assert.deepEqual(keeps, []);
  // The store takes no client: it cannot reach the engine.
  assert.equal((store as unknown as { client?: unknown }).client, undefined);
  assert.equal(IoNamesStore.length, 1, 'one options object');
  assert.ok(!('execute' in store));
  // The fields render with the store's names.
  assert.ok(byAttr('data-testid', 'io-name-in-0')(find(columns(), byAttr('data-testid', 'io-name-in-0'))));
});

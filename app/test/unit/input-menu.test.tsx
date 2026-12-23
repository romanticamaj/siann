// The input picker's menu (m5c-ui-io-names; UI redesign 11.1, "Names, pairs
// and levels", one input picker; UX review audio-setup/report.md, module 3,
// track-io; the mockup's menuHTML()): `.pop.menu[role=listbox]` with the
// header (the open input device's name, "Live level"), the track's own width
// first, then the other, each `.gh` over `[role=option]` rows (`span.pn`, the
// name, `.lvl`), then No input and Studio Setup…. One choice calls onChoose
// once; the keys are the record-path card's (listKey).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';

import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import type { IoView } from '../../src/renderer/model/io-names-store';
import { InputMenuView, inputMenuOptions, chooseOption, type InputMenuViewProps } from '../../src/renderer/shell/InputMenu';
import { listKey } from '../../src/renderer/shell/RecordCard';
import { byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';
import { menuHTML, shape } from './support/io-mockup';

const VIEW: IoView = {
  loaded: true,
  inputId: 'ASIO/Scarlett',
  outputId: 'ASIO/Scarlett',
  inputCount: 4,
  outputCount: 2,
  inputNames: ['Mic 1', 'Inst 2', 'Line 3', 'Line 4'],
  outputNames: null,
  inputs: { names: { '0': 'Vox mic', '2': 'Keys' }, pairs: [2] },
};

function render(node: ReactNode, locale: Locale = 'en'): Element {
  const before = localeStore();
  installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return parse(renderToStaticMarkup(<>{node}</>));
  } finally {
    installLocaleStore(before);
  }
}

const base: InputMenuViewProps = { id: 'in-menu', label: 'Vox Lead’s input', width: 1, current: { port: 0, channels: 1 }, view: VIEW, deviceName: 'Scarlett 4i4', levels: true, active: 0, studioSetup: true, onChoose: () => undefined, onStudioSetup: () => undefined, onActive: () => undefined };
const menu = (props: Partial<InputMenuViewProps> = {}, locale: Locale = 'en') => find(render(<InputMenuView {...base} {...props} />, locale), byClass('menu'));
const skip = (c: string) => c.startsWith('input-') || c === 'act' || c === 'idle' || c === 'pop';

test('the menu is menuHTML()\'s: header, a group heading over its options, No input, Studio Setup…', () => {
  const app = menu();
  assert.equal(app.attrs.role, 'listbox');
  assert.equal(app.attrs['aria-label'], 'Vox Lead’s input');
  assert.ok(classes(app).includes('pop') && classes(app).includes('input-menu'));
  const mockup = elements(parse(`<div>${menuHTML()}</div>`))[0]!;
  // The same sequence of parts (the mockup lists six mono and two stereo ports; this device four and two).
  const kinds = (root: Element) => elements(root).map((el) => (el.tag === 'hr' ? 'hr' : el.attrs.role === 'option' ? (classes(el).includes('dimmed') ? 'none' : 'option') : classes(el).includes('gh') ? 'gh' : classes(el).join('.')));
  const squash = (list: string[]) => list.filter((k, i) => k !== 'option' || list[i - 1] !== 'option');
  assert.deepEqual(squash(kinds(app)), squash(kinds(mockup)));
  const option = find(app, (el) => el.attrs.role === 'option');
  const mOption = find(mockup, (el) => el.attrs.role === 'option');
  assert.equal(shape(option, skip), shape(mOption, skip));
  assert.equal(option.attrs.tabindex, '-1');
  const header = elements(app)[0]!;
  assert.deepEqual(elements(header).map(text), ['Scarlett 4i4 inputs', 'Live level']);
  assert.equal(shape(header, skip), shape(elements(mockup)[0]!, skip));
  // zh-TW: the mockup's header, groups and items.
  const zh = menu({}, 'zh-Hant');
  assert.deepEqual(elements(elements(zh)[0]!).map(text), ['Scarlett 4i4 的輸入', '即時音量']);
  assert.deepEqual(findAll(zh, byClass('gh')).slice(1).map(text), ['單聲道', '立體聲']);
  assert.equal(text(find(zh, byClass('dimmed'))), '無輸入');
  const setup = find(zh, byClass('mi'));
  assert.deepEqual(elements(setup).map(text), ['工作室設定…', '改名稱、配立體聲']);
});

test('the options: number, name and level; the track\'s width first; the current one aria-selected', () => {
  const app = menu();
  const options = findAll(app, (el) => el.attrs.role === 'option' && !classes(el).includes('dimmed'));
  assert.deepEqual(options.map((o) => text(find(o, byClass('pn')))), ['1', '2', '3', '4', '1/2', '3/4']);
  assert.deepEqual(options.map((o) => text(elements(o)[1]!)), ['Vox mic', 'Inst 2', 'Keys L', 'Keys R', 'Vox mic + Inst 2', 'Keys']);
  assert.deepEqual(options.map((o) => find(o, byClass('lvl')).attrs['data-ref']), ['device_input:0', 'device_input:1', 'device_input:2', 'device_input:3', 'device_input:0', 'device_input:2']);
  assert.ok(classes(find(options[5]!, byClass('lvl'))).includes('two'));
  // device_input:<n> is mono: a stereo option's second bar reads its second channel.
  assert.deepEqual(options.map((o) => find(o, byClass('lvl')).attrs['data-pair']), [undefined, undefined, undefined, undefined, 'device_input:1', 'device_input:3']);
  assert.deepEqual(options.map((o) => o.attrs['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false']);
  // A stereo track: stereo first.
  const stereo = findAll(menu({ width: 2, current: { port: 2, channels: 2 } }), (el) => el.attrs.role === 'option' && !classes(el).includes('dimmed'));
  assert.deepEqual(stereo.map((o) => text(find(o, byClass('pn')))), ['1/2', '3/4', '1', '2', '3', '4']);
  assert.equal(stereo[1]!.attrs['aria-selected'], 'true');
  // No input selected when the track has none.
  assert.equal(find(menu({ current: null }), byClass('dimmed')).attrs['aria-selected'], 'true');
  // The roving focus: the active option is .act.
  assert.ok(classes(findAll(menu({ active: 2 }), (el) => el.attrs.role === 'option')[2]!).includes('act'));
});

test('without features.inputMeters: no level and no "Live level"; without Studio Setup: no item and no rule before it', () => {
  const quiet = menu({ levels: false });
  assert.equal(findAll(quiet, byClass('lvl')).length, 0);
  assert.deepEqual(elements(elements(quiet)[0]!).map(text), ['Scarlett 4i4 inputs']);
  const bare = menu({ studioSetup: false });
  assert.equal(findAll(bare, byClass('mi')).length, 0);
  assert.equal(elements(bare).at(-1)!.attrs.role, 'option', 'No input is last');
  assert.equal(findAll(bare, (el) => el.tag === 'hr').length, 1);
});

test('the option list, its keys, and one choice calls onChoose once', () => {
  const t = translator('en');
  const options = inputMenuOptions(VIEW, 2, t);
  assert.deepEqual(options.map((o) => o.number), ['1/2', '3/4', '1', '2', '3', '4', '']);
  assert.equal(options.at(-1)!.port, null);
  assert.equal(listKey('ArrowDown', 0, options.length), 1);
  assert.equal(listKey('End', 0, options.length), options.length - 1);
  assert.equal(listKey('Enter', 3, options.length), 'choose');
  assert.equal(listKey('Escape', 3, options.length), 'close');
  const chosen: unknown[] = [];
  chooseOption(options, 1, (port) => chosen.push(port));
  assert.deepEqual([...chosen], [{ port: 2, channels: 2 }]);
  chooseOption(options, options.length - 1, (port) => chosen.push(port));
  assert.deepEqual([...chosen], [{ port: 2, channels: 2 }, null]);
  chooseOption(options, 99, (port) => chosen.push(port));
  assert.equal(chosen.length, 2, 'out of range chooses nothing');
});

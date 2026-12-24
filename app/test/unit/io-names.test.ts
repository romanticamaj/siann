// The names of inputs and outputs (m5c-ui-io-names; UI redesign 11.1, "Names,
// pairs and levels"; the UX review's audio-setup/report.md, module 2, and its
// mockup's rowsHTML() and menuHTML()). Pure functions over the channel count,
// the driver's channel names and the entry kept for the device:
//
// - the rows Studio Setup lists: a linked pair is one row ("3/4"), an
//   unlinked pair two rows under one link button, the last channel of an odd
//   count one row without a link button; output pairs start linked, input
//   channels unlinked;
// - linking takes the first channel's name, else the second's (the common
//   stem when both are the split names); unlinking a named pair gives
//   "{name} L" and "{name} R";
// - a port reads as its number then its name: the user's, else the pair's
//   with L or R, else the driver's (a stereo port: the stem, else both joined
//   by " + "), else the numbered default; with no input open, the defaults;
// - the menu's groups, the track's own width first;
// - no function builds a command: a name never changes the document.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { en } from '../../src/renderer/i18n/en';
import { zhHans } from '../../src/renderer/i18n/zh-Hans';
import { zhHant } from '../../src/renderer/i18n/zh-Hant';
import { translator } from '../../src/renderer/i18n/t';
import * as io from '../../src/renderer/model/io-names';
import { MAX_PORT_NAME, parseIoEntry } from '../../src/main/audio-choice';
import { linkedPairs, linkPair, menuGroups, portGroups, portName, portNumber, renamePort, unlinkPair, type IoSide } from '../../src/renderer/model/io-names';

const t = translator('en');
const DRIVER_IN = ['In 1', 'In 2', 'In 3', 'In 4', 'In 5', 'In 6'];
const FAKE_OUT = ['Fake Out 1', 'Fake Out 2', 'Fake Out 3', 'Fake Out 4'];

const shape = (groups: ReturnType<typeof portGroups>) => groups.map((g) => ({ first: g.first, linked: g.linked, canLink: g.canLink, rows: g.rows.map((r) => r.number) }));

test('inputs start unlinked: each pair is two rows under a link button, an odd last channel one row without one', () => {
  assert.deepEqual(linkedPairs('inputs', 6), []);
  assert.deepEqual(shape(portGroups('inputs', 6, DRIVER_IN, undefined, t)), [
    { first: 0, linked: false, canLink: true, rows: ['1', '2'] },
    { first: 2, linked: false, canLink: true, rows: ['3', '4'] },
    { first: 4, linked: false, canLink: true, rows: ['5', '6'] },
  ]);
  assert.deepEqual(shape(portGroups('inputs', 5, DRIVER_IN, undefined, t)).at(-1), { first: 4, linked: false, canLink: false, rows: ['5'] });
  assert.deepEqual(shape(portGroups('inputs', 1, null, undefined, t)), [{ first: 0, linked: false, canLink: false, rows: ['1'] }]);
  assert.deepEqual(portGroups('inputs', 0, null, undefined, t), []);
  const row = portGroups('inputs', 6, DRIVER_IN, undefined, t)[1]!.rows[1]!;
  assert.deepEqual(row, { channels: [3], number: '4', driver: 'In 4', name: '', placeholder: 'Input 4' });
});

test('outputs start linked: one row per pair with the driver names\' stem, the stereo placeholder and no name', () => {
  assert.deepEqual(linkedPairs('outputs', 4), [0, 2]);
  assert.deepEqual(linkedPairs('outputs', 3), [0]);
  const groups = portGroups('outputs', 4, FAKE_OUT, undefined, t);
  assert.deepEqual(shape(groups), [
    { first: 0, linked: true, canLink: true, rows: ['1/2'] },
    { first: 2, linked: true, canLink: true, rows: ['3/4'] },
  ]);
  assert.deepEqual(groups[1]!.rows[0], { channels: [2, 3], number: '3/4', driver: 'Fake Out', name: '', placeholder: 'Stereo Out 3/4' });
  assert.deepEqual(shape(portGroups('outputs', 3, null, undefined, t)), [
    { first: 0, linked: true, canLink: true, rows: ['1/2'] },
    { first: 2, linked: false, canLink: false, rows: ['3'] },
  ]);
  // Driver names that do not share a stem are joined.
  assert.equal(portGroups('outputs', 2, ['Left', 'Right'], undefined, t)[0]!.rows[0]!.driver, 'Left + Right');
  assert.equal(portGroups('outputs', 2, null, undefined, t)[0]!.rows[0]!.driver, '');
});

test('a kept entry links and names: its pairs replace the side\'s default, and an explicit empty list unlinks every output', () => {
  const inputs: IoSide = { names: { '0': 'Vox mic', '2': 'Keys' }, pairs: [2] };
  const groups = portGroups('inputs', 6, DRIVER_IN, inputs, t);
  assert.deepEqual(shape(groups), [
    { first: 0, linked: false, canLink: true, rows: ['1', '2'] },
    { first: 2, linked: true, canLink: true, rows: ['3/4'] },
    { first: 4, linked: false, canLink: true, rows: ['5', '6'] },
  ]);
  assert.equal(groups[0]!.rows[0]!.name, 'Vox mic');
  assert.equal(groups[1]!.rows[0]!.name, 'Keys');
  assert.equal(groups[1]!.rows[0]!.placeholder, 'Stereo In 3/4');
  assert.deepEqual(linkedPairs('outputs', 4, { names: {}, pairs: [] }), []);
  assert.deepEqual(linkedPairs('outputs', 4, { names: {}, pairs: [2] }), [2]);
  // A kept pair past the channels the device opened is not a pair here.
  assert.deepEqual(linkedPairs('inputs', 2, { names: {}, pairs: [0, 2] }), [0]);
});

test('linking takes the first channel\'s name, else the second\'s, or the stem of split names; unlinking splits a named pair', () => {
  assert.deepEqual(linkPair('inputs', 6, { names: { '2': 'Keys L', '3': 'Keys R' } }, 2, t), { names: { '2': 'Keys' }, pairs: [2] });
  assert.deepEqual(linkPair('inputs', 6, { names: { '3': 'Synth' } }, 2, t), { names: { '2': 'Synth' }, pairs: [2] });
  assert.deepEqual(linkPair('inputs', 6, { names: { '2': 'A', '3': 'B', '0': 'Vox' } }, 2, t), { names: { '0': 'Vox', '2': 'A' }, pairs: [2] });
  assert.deepEqual(linkPair('inputs', 6, undefined, 4, t), { names: {}, pairs: [4] });
  assert.deepEqual(unlinkPair('inputs', 6, { names: { '2': 'Keys' }, pairs: [2] }, 2, t), { names: { '2': 'Keys L', '3': 'Keys R' }, pairs: [] });
  assert.deepEqual(unlinkPair('inputs', 6, { names: { '2': '鍵盤' }, pairs: [2] }, 2, translator('zh-Hant')), { names: { '2': '鍵盤 左', '3': '鍵盤 右' }, pairs: [] });
  assert.deepEqual(unlinkPair('inputs', 6, { names: {}, pairs: [2, 4] }, 2, t), { names: {}, pairs: [4] });
  // Outputs start linked: unlinking one pair keeps the others linked, explicitly.
  assert.deepEqual(unlinkPair('outputs', 4, undefined, 0, t), { names: {}, pairs: [2] });
  assert.deepEqual(linkPair('outputs', 4, { names: {}, pairs: [2] }, 0, t), { names: {}, pairs: [0, 2] });
  // The main pair stays as it was.
  assert.deepEqual(unlinkPair('outputs', 4, { names: {}, main: 2 }, 2, t), { names: {}, pairs: [0], main: 2 });
  // Split names in zh link back to their stem.
  assert.deepEqual(linkPair('inputs', 6, { names: { '2': '鍵盤 左', '3': '鍵盤 右' } }, 2, translator('zh-Hant')), { names: { '2': '鍵盤' }, pairs: [2] });
});

test('a rename trims, and an empty name removes the channel\'s name', () => {
  assert.deepEqual(renamePort(undefined, 0, '  Vox  '), { names: { '0': 'Vox' } });
  assert.deepEqual(renamePort({ names: { '0': 'Vox', '1': 'DI' }, pairs: [] }, 0, '   '), { names: { '1': 'DI' }, pairs: [] });
  assert.deepEqual(renamePort({ names: {}, main: 2 }, 2, 'Phones'), { names: { '2': 'Phones' }, main: 2 });
});

// The shell keeps a name only when it is trimmed, at most 64 characters and
// free of control characters, and refuses the device's whole entry otherwise
// (parseIoEntry): every name the module makes passes that rule.
test('every name the module makes is one the shell keeps: no control character, at most 64 characters, a split name included', () => {
  const kept = (side: IoSide) => parseIoEntry({ inputs: side });
  assert.equal(io.PORT_NAME_MAX, MAX_PORT_NAME, 'the renderer\'s limit is the shell\'s');
  const tabbed = renamePort(undefined, 0, ' Vox\tmic\u0007\n ');
  assert.deepEqual(tabbed, { names: { '0': 'Vox mic' } });
  assert.notEqual(kept(tabbed), null);
  const long = 'n'.repeat(70);
  assert.equal(renamePort(undefined, 0, long).names['0'], 'n'.repeat(MAX_PORT_NAME));
  assert.equal([...renamePort(undefined, 0, '鍵'.repeat(70)).names['0']!].length, MAX_PORT_NAME);
  assert.deepEqual(renamePort({ names: { '0': 'Vox' } }, 0, '\t\n'), { names: {} }, 'only control characters: no name');
  for (const [locale, tr] of [['en', t], ['zh-Hant', translator('zh-Hant')], ['zh-Hans', translator('zh-Hans')]] as const) {
    const name = 'k'.repeat(MAX_PORT_NAME);
    const split = unlinkPair('inputs', 2, linkPair('inputs', 2, renamePort(undefined, 0, name), 0, tr), 0, tr);
    for (const channel of ['0', '1']) assert.ok([...split.names[channel]!].length <= MAX_PORT_NAME, `${locale}: ${[...split.names[channel]!].length}`);
    assert.equal(split.names['0'], tr('io.left', { name: 'k'.repeat(MAX_PORT_NAME - [...tr('io.left', { name: '' })].length) }));
    assert.notEqual(kept(split), null, locale);
    // Linking again finds the stem the split kept.
    assert.equal(linkPair('inputs', 2, split, 0, tr).names['0'], 'k'.repeat(MAX_PORT_NAME - [...tr('io.left', { name: '' })].length));
  }
});

test('a port\'s number: "1" for a mono port, "3/4" for a stereo pair', () => {
  assert.equal(portNumber({ port: 0, channels: 1 }), '1');
  assert.equal(portNumber({ port: 2, channels: 2 }), '3/4');
});

test('a port\'s name: the user\'s, else the pair\'s with L or R, else the driver\'s, else the numbered default', () => {
  const side: IoSide = { names: { '0': 'Vox mic', '2': 'Keys' }, pairs: [2] };
  const naming = { open: 6, driver: DRIVER_IN, side };
  const name = (port: number, channels: 1 | 2) => portName({ port, channels }, naming, t);
  assert.equal(name(0, 1), 'Vox mic', 'the user\'s name');
  assert.equal(name(1, 1), 'In 2', 'the driver\'s');
  assert.equal(name(2, 1), 'Keys L', 'a mono port of a linked pair');
  assert.equal(name(3, 1), 'Keys R');
  assert.equal(name(2, 2), 'Keys', 'the linked pair\'s name');
  assert.equal(name(4, 2), 'In', 'two driver names without their trailing numbers');
  assert.equal(name(0, 2), 'Vox mic + In 2', 'an unlinked pair joins its channels\' names');
  // No driver names: the defaults.
  assert.equal(portName({ port: 4, channels: 1 }, { open: 6, driver: null }, t), 'Input 5');
  assert.equal(portName({ port: 4, channels: 2 }, { open: 6, driver: null }, t), 'Stereo In 5/6');
  // A linked pair without a name: its mono ports read the driver's names.
  assert.equal(portName({ port: 2, channels: 1 }, { open: 6, driver: DRIVER_IN, side: { names: {}, pairs: [2] } }, t), 'In 3');
  // Driver names that differ are joined by " + ".
  assert.equal(portName({ port: 0, channels: 2 }, { open: 2, driver: ['Mic', 'Line'] }, t), 'Mic + Line');
  // Split user names on an unlinked pair read as their stem.
  assert.equal(portName({ port: 2, channels: 2 }, { open: 6, driver: DRIVER_IN, side: { names: { '2': 'Keys L', '3': 'Keys R' } } }, t), 'Keys');
  // No input open: the numbered defaults, whatever is kept.
  assert.equal(portName({ port: 0, channels: 1 }, { open: null, driver: DRIVER_IN, side }, t), 'Input 1');
  assert.equal(portName({ port: 2, channels: 2 }, { open: null, driver: DRIVER_IN, side }, t), 'Stereo In 3/4');
});

test('the defaults and the split names are each catalog\'s words', () => {
  for (const [locale, catalog] of [['en', en], ['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
    const tl = translator(locale);
    const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
    assert.equal(portName({ port: 4, channels: 1 }, { open: 6, driver: null }, tl), fill(catalog['io.in'], { n: '5' }), locale);
    assert.equal(portName({ port: 4, channels: 2 }, { open: 6, driver: null }, tl), fill(catalog['io.inPair'], { first: '5', second: '6' }), locale);
    assert.equal(portName({ port: 3, channels: 1 }, { open: 6, driver: null, side: { names: { '2': 'K' }, pairs: [2] } }, tl), fill(catalog['io.right'], { name: 'K' }), locale);
    assert.equal(portGroups('outputs', 2, null, undefined, tl)[0]!.rows[0]!.placeholder, fill(catalog['io.outPair'], { first: '1', second: '2' }), locale);
    assert.equal(portGroups('outputs', 3, null, undefined, tl)[1]!.rows[0]!.placeholder, fill(catalog['io.out'], { n: '3' }), locale);
  }
  assert.equal(zhHant['io.left'], '{name} 左');
  assert.equal(zhHant['io.right'], '{name} 右');
  assert.equal(en['io.left'], '{name} L');
});

test('the menu\'s groups: the track\'s own width first, then the other, every mono port and every stereo pair', () => {
  const ports = (groups: ReturnType<typeof menuGroups>) => groups.map((g) => [g.width, g.ports.map((p) => portNumber(p))]);
  assert.deepEqual(ports(menuGroups(1, 4)), [[1, ['1', '2', '3', '4']], [2, ['1/2', '3/4']]]);
  assert.deepEqual(ports(menuGroups(2, 4)), [[2, ['1/2', '3/4']], [1, ['1', '2', '3', '4']]]);
  assert.deepEqual(ports(menuGroups(2, 1)), [[1, ['1']]], 'an empty group is left out');
  assert.deepEqual(menuGroups(1, null), []);
});

test('no function of the module builds a command: a name never changes the document', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'src', 'renderer', 'model', 'io-names.ts'), 'utf8');
  assert.doesNotMatch(source, /\bop\s*:|execute\s*\(|command|track\.set_input/);
  // What they return is the kept entry or words, never an object with an op.
  const results: unknown[] = [linkPair('inputs', 2, undefined, 0, t), unlinkPair('outputs', 2, undefined, 0, t), renamePort(undefined, 0, 'x'), portGroups('inputs', 2, null, undefined, t), menuGroups(1, 2)];
  assert.ok(!JSON.stringify(results).includes('"op"'));
  assert.ok(Object.keys(io).length > 0);
});

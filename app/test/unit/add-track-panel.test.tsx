// The panel that adds tracks (m5c-ui-add-track; UI redesign 11.1, 5A): its
// markup against the accepted mockup, section add-track-a of
// docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/mockup.html: a
// .pop[role=dialog] of .frow rows with the .segc switches, the selects, the
// name with the default name as its placeholder and the count with its line.
// What a bus or an engine without a command does not have is absent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { COMMIT_CHORD, currentPlatform, formatChord } from '../../src/renderer/keys/chord-label';
import type { BusEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { AddTrackPanelView, type AddTrackGates } from '../../src/renderer/timeline/AddTrackPanel';
import type { AddTrackChoice } from '../../src/renderer/timeline/add-track';
import { byAttr, byClass, classes, elements, find, findAll, parse, text, type Element } from './support/mockup';
import { snapshotOf, track } from './support/timeline';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const at = HTML.indexOf('<div class="pop" id="atPop"');
const MOCKUP = find(parse(HTML.slice(at, HTML.indexOf('<div class="menu" id="atMenu"', at))), byClass('pop'));

const ALL: AddTrackGates = { audio: true, bus: true, input: true, output: true, busOutput: true };
const drums: BusEntity = { schema: 'siann.entity.bus.v1', id: 'bus_1', name: 'Drum Bus', channels: 2, gainMilliDb: 0, pan: 0, mute: false, solo: false };
const base = snapshotOf(['trk_a'], [{ ...track('trk_a'), input: { port: 0, channels: 1 } }], [], []);
const SNAPSHOT: Snapshot = { ...base, entities: { ...base.entities, 'bus:bus_1': drums }, buses: [drums], busOrder: ['bus_1'] };
const choice = (patch: Partial<AddTrackChoice> = {}): AddTrackChoice => ({ kind: 'audio', channels: 1, output: null, name: '', count: 1, after: null, ...patch });

function render(patch: Partial<AddTrackChoice> = {}, options: { gates?: Partial<AddTrackGates>; open?: number | null; locale?: 'en' | 'zh-Hant' } = {}): Element {
  return find(
    parse(
      renderToStaticMarkup(
        <AddTrackPanelView
          t={translator(options.locale ?? 'zh-Hant')}
          snapshot={SNAPSHOT}
          choice={choice(patch)}
          open={options.open === undefined ? 4 : options.open}
          gates={{ ...ALL, ...options.gates }}
          onChange={() => undefined}
          onAdd={() => undefined}
          onClose={() => undefined}
        />,
      ),
    ),
    byClass('pop'),
  );
}

const rows = (root: Element) => findAll(root, byClass('frow'));
const label = (row: Element) => text(elements(row)[0]!);
const row = (root: Element, name: string) => rows(root).find((r) => label(r) === name)!;
const buttons = (el: Element) => findAll(el, (e) => e.tag === 'button');
const pressed = (el: Element) => buttons(el).filter((b) => b.attrs['aria-pressed'] === 'true').map(text);
const options = (root: Element, name: string) => findAll(row(root, name), (e) => e.tag === 'option').map(text);

test('the panel is the mockup\'s .pop dialog with its six rows in order and their controls', () => {
  const app = render();
  assert.equal(app.attrs.role, 'dialog');
  assert.equal(app.attrs['aria-label'], MOCKUP.attrs['aria-label']);
  assert.deepEqual(rows(app).map(label), rows(MOCKUP).map(label));
  assert.deepEqual(rows(app).map(label), ['類型', '聲道', '輸入', '輸出', '名稱', '數量']);
  for (const name of ['類型', '聲道']) {
    const mine = find(row(app, name), byClass('segc'));
    const theirs = find(row(MOCKUP, name), byClass('segc'));
    assert.deepEqual(buttons(mine).map(text), buttons(theirs).map(text), name);
    assert.deepEqual(buttons(mine).map((b) => b.attrs['aria-pressed']), buttons(theirs).map((b) => b.attrs['aria-pressed']), name);
  }
  assert.equal(findAll(row(app, '輸出'), (e) => e.tag === 'select' && classes(e).includes('pick')).length, 1, '輸出');
  // m5c-ui-io-names: the input is the shared input picker, a button.pick that opens track-io's listbox (11.1).
  const picker = find(row(app, '輸入'), (e) => e.tag === 'button' && classes(e).includes('pick'));
  assert.equal(picker.attrs['aria-haspopup'], 'listbox');
  assert.equal(picker.attrs['data-testid'], 'add-track-input');
  assert.equal(findAll(row(app, '輸入'), (e) => e.tag === 'select').length, 0, 'no native list: it cannot show levels');
  assert.equal(findAll(row(app, '名稱'), (e) => e.tag === 'input' && classes(e).includes('input')).length, 1);
  const count = find(row(app, '數量'), (e) => e.tag === 'input');
  assert.deepEqual([count.attrs.type, count.attrs.min, count.attrs.max, count.attrs.value], ['number', '1', '16', '1']);
});

test('the foot: the keys, Cancel and the add button, in the mockup\'s words', () => {
  const foot = render().children.filter((c): c is Element => typeof c !== 'string').at(-1)!;
  const theirs = elements(MOCKUP).at(-1)!;
  // The mockup writes Windows' Enter; a Mac has its own sign for it.
  assert.equal(text(find(foot, byClass('hint'))), text(find(theirs, byClass('hint'))).replace('Enter', formatChord(COMMIT_CHORD, currentPlatform())));
  assert.deepEqual(buttons(foot).map(text), buttons(theirs).map(text));
  assert.ok(buttons(foot).every((b) => !classes(b).includes('primary')), 'the shared .btn.primary is violet, the agent\'s colour');
});

test('each control is labelled by its row', () => {
  const app = render();
  for (const control of findAll(app, (e) => e.tag === 'select' || e.tag === 'input')) assert.ok(control.attrs['aria-label'] || control.attrs['aria-labelledby'], control.attrs['data-testid']);
  for (const group of findAll(app, byClass('segc'))) assert.equal(group.attrs.role, 'group');
});

test('the input shown is the first free one of the chosen width, by number and name; none without an open input (m5c-ui-io-names)', () => {
  const picked = (root: Element, name = '輸入') => {
    const button = find(row(root, name), byAttr('data-testid', 'add-track-input'));
    return [text(findAll(button, byClass('pn'))[0] ?? { tag: 'x', attrs: {}, children: [] }), text(find(button, byClass('pick-name')))];
  };
  assert.deepEqual(picked(render()), ['2', '輸入 2'], 'input 1 is the first track\'s');
  // Input 1 is the first track's, so the first free pair is 3/4.
  assert.deepEqual(picked(render({ channels: 2 })), ['3/4', '立體聲輸入 3/4']);
  assert.deepEqual(picked(render({ input: null })), ['', '無輸入']);
  assert.deepEqual(picked(render({}, { open: null })), ['', '無輸入']);
  assert.deepEqual(picked(render({}, { locale: 'en' }), 'Input'), ['2', 'Input 2']);
});

test('the outputs are the master and the buses; the default name is the name\'s placeholder', () => {
  const app = render();
  assert.deepEqual(options(app, '輸出'), ['主輸出', 'Drum Bus']);
  assert.equal(find(row(app, '名稱'), (e) => e.tag === 'input').attrs.placeholder, '音訊 1');
  assert.equal(find(row(render({ kind: 'bus' }), '名稱'), (e) => e.tag === 'input').attrs.placeholder, '匯流排 1');
});

test('several tracks: the inputs they take beside the count, and their number on the button', () => {
  const app = render({ channels: 2, count: 2 });
  assert.equal(text(find(row(app, '數量'), byClass('hint'))), '輸入依序遞增：3/4');
  assert.equal(buttons(app).map(text).at(-1), '新增 2 條音軌');
  assert.equal(buttons(render({ count: 2 }, { locale: 'en' })).map(text).at(-1), 'Add 2 tracks');
  assert.equal(findAll(row(render(), '數量'), byClass('hint')).map(text).join(''), '');
});

test('a bus has no channels and no input; its button says so', () => {
  const app = render({ kind: 'bus', count: 3 });
  assert.deepEqual(rows(app).map(label), ['類型', '輸出', '名稱', '數量']);
  assert.deepEqual(pressed(row(app, '類型')), ['匯流排']);
  assert.equal(buttons(app).map(text).at(-1), '新增匯流排');
  assert.equal(findAll(row(app, '數量'), byClass('hint')).map(text).join(''), '');
});

test('without bus.add, track.set_input or track.set_output their part is absent', () => {
  const app = render({}, { gates: { bus: false, input: false, output: false } });
  assert.deepEqual(rows(app).map(label), ['聲道', '名稱', '數量'], 'one type: no switch');
  assert.equal(find(app, byAttr('role', 'dialog')).tag, 'div');
});

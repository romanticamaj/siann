// The export dialog and its question as markup (m5c-ui-export; UI redesign
// 11.1 and 11.2): the structure is the accepted mockup's (UX review,
// arrange/mockup.html, #exDlg and the "already exists" dialog of section 12),
// read from that file, so the expectation does not come from the component.
// Then each state: a refused name, a range that cannot be exported, queued,
// rendering with and without progress, done, failed, and the keys.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale } from '../../src/renderer/i18n/locale';
import { translator } from '../../src/renderer/i18n/t';
import type { ExportView } from '../../src/renderer/model/export-controller';
import { dialogKeyDown } from '../../src/renderer/shell/dialog-keys';
import { ExistsDialogView, ExportDialogView } from '../../src/renderer/shell/ExportDialog';
import { byClass, find, findAll, MOCKUP_FILE, parse, sig, text, type Element } from './support/mockup';

const MOCKUP = fs.readFileSync(path.resolve(path.dirname(MOCKUP_FILE), '..', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');
const IDLE: ExportView = {
  open: true,
  name: 'Night-Drive-mix-1',
  nameError: null,
  choice: 'whole',
  asking: null,
  busy: false,
  gone: false,
  job: { state: 'idle', name: '', progress: null, result: null, error: null },
};
// 120 BPM, 48 kHz: the mockup's 1.1.1 to 17.1.1 and 9.1.1 to 13.1.1.
const PROJECT = {
  bundle: 'D:\\Music\\Night Drive.siann',
  sampleRate: 48000,
  tempo: [{ ticks: '0', milliBpm: 120000 }],
  ranges: { whole: { start: 0n, frames: 1536000n }, locators: { start: 768000n, frames: 384000n } },
} as const;

type Job = Partial<ExportView['job']>;

function dialog(view: Partial<Omit<ExportView, 'job'>> & { job?: Job } = {}, options: { locale?: Locale; platform?: 'mac' | 'other'; ranges?: Parameters<typeof ExportDialogView>[0]['ranges'] } = {}): Element {
  const nothing = () => undefined;
  const locale = options.locale ?? 'en';
  const full: ExportView = { ...IDLE, ...view, job: { ...IDLE.job, ...view.job } };
  return parse(
    renderToStaticMarkup(
      <ExportDialogView view={full} {...PROJECT} ranges={options.ranges ?? PROJECT.ranges} locale={locale} t={translator(locale)} platform={options.platform ?? 'other'} onName={nothing} onChoice={nothing} onConfirm={nothing} onCancel={nothing} onShow={nothing} />,
    ),
  );
}

// What the dialogs' key handler does with a key, in order.
function dialogKey(key: string, nativeEvent: { isComposing?: boolean; keyCode?: number } = {}, tagName = 'INPUT'): string[] {
  const did: string[] = [];
  dialogKeyDown({ key, nativeEvent, target: { tagName }, stopPropagation: () => did.push('stop'), preventDefault: () => did.push('prevent') }, () => did.push('cancel'), () => did.push('confirm'));
  return did;
}

const only = (root: Element): Element => find(root, byClass('dlg'));
const button = (root: Element, kind: string) => find(root, (el) => el.tag === 'button' && byClass(kind)(el));
const disabled = (el: Element) => 'disabled' in el.attrs;
// The tags and classes below an element, in order.
const shape = (el: Element): unknown[] => el.children.filter((c): c is Element => typeof c !== 'string').map((c) => [sig(c), ...shape(c)]);

function mockupDialog(from: string): Element {
  const at = MOCKUP.lastIndexOf('<div class="dlg"', MOCKUP.indexOf(from));
  assert.ok(at >= 0, from);
  let depth = 0;
  for (const m of MOCKUP.slice(at).matchAll(/<(\/?)div\b/g)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return only(parse(MOCKUP.slice(at, at + m.index! + '</div>'.length)));
  }
  throw new Error(`no end of the dialog at ${from}`);
}

test('the dialog has the mockup\'s structure, with the refused name\'s line in its place', () => {
  const t = translator('zh-Hant');
  const ours = only(dialog({ name: '夜車 mix', nameError: 'export.nameChars' }, { locale: 'zh-Hant' }));
  const theirs = mockupDialog('id="exName"');
  // The mockup's field turns .bad by script.
  assert.deepEqual(JSON.parse(JSON.stringify(shape(ours)).replace('input.bad.input', 'input.input')), shape(theirs));
  // The same words, the mockup's demo values aside.
  const labels = (root: Element) => findAll(root, byClass('frow')).map((row) => text(row.children.find((c) => typeof c !== 'string')!));
  assert.deepEqual(labels(ours), labels(theirs));
  assert.equal(text(find(ours, (el) => el.tag === 'h3')), text(find(theirs, (el) => el.tag === 'h3')));
  assert.equal(text(button(ours, 'primary')), text(button(theirs, 'primary')));
  assert.equal(text(button(ours, 'quiet')), text(button(theirs, 'quiet')));
  assert.equal(t('export.nameChars'), '檔名只能用英數字、點、底線和連字號（引擎的限制）。');
});

test('four rows: the name with .wav, two ranges with from, to and length, the fixed format, the file', () => {
  const root = only(dialog());
  assert.equal(findAll(root, byClass('frow')).length, 4);
  assert.equal(find(root, byClass('input')).attrs.value, 'Night-Drive-mix-1');
  const small = findAll(root, (el) => el.tag === 'small').map(text);
  assert.deepEqual(small, ['1.1.000 – 17.1.000 · 0:32.000', '9.1.000 – 13.1.000 · 0:08.000']);
  assert.match(text(find(root, byClass('ro'))), /WAV · 48 kHz · Stereo/);
  assert.ok(text(root).includes('D:\\Music\\Night Drive.siann\\renders\\Night-Drive-mix-1.wav'));
  assert.equal(disabled(button(root, 'primary')), false);
});

test('a refused name is explained, its field marked, and Export disabled', () => {
  const root = only(dialog({ name: 'my mix', nameError: 'export.nameChars' }));
  const field = find(root, byClass('input'));
  assert.ok(byClass('bad')(field));
  assert.equal(field.attrs['aria-invalid'], 'true');
  assert.ok(text(root).includes(translator('en')('export.nameChars')));
  assert.equal(disabled(button(root, 'primary')), true);
});

test('without locators the second range is disabled and says why; without clips so is Export', () => {
  const t = translator('en');
  const radios = (root: Element) => findAll(root, (el) => el.tag === 'input' && el.attrs.type === 'radio');
  const none = only(dialog({}, { ranges: { whole: PROJECT.ranges.whole, locators: null } }));
  assert.deepEqual(radios(none).map(disabled), [false, true]);
  assert.ok(text(none).includes(t('export.noLocators')));
  assert.equal(disabled(button(none, 'primary')), false);
  const empty = only(dialog({}, { ranges: { whole: null, locators: PROJECT.ranges.locators } }));
  assert.ok(text(empty).includes(t('export.noClips')));
  assert.equal(disabled(button(empty, 'primary')), true);
});

test('queued and rendering: the bar without a percentage, the state in words, nothing to press', () => {
  const t = translator('en');
  for (const [state, words] of [['queued', t('export.queued')], ['running', t('export.rendering')]] as const) {
    const root = only(dialog({ busy: true, job: { state, name: 'mix' } }));
    assert.ok(byClass('wait')(find(root, byClass('prog'))), state);
    assert.ok(text(root).includes(words), state);
    assert.ok(!text(root).includes('%'), state);
    for (const el of findAll(root, (e) => e.tag === 'button' || e.tag === 'input')) assert.ok(disabled(el), `${state} ${sig(el)}`);
  }
  const known = only(dialog({ busy: true, job: { state: 'running', name: 'mix', progress: 0.25 } }));
  const bar = find(known, byClass('prog'));
  assert.ok(!byClass('wait')(bar));
  assert.equal(bar.attrs['aria-valuenow'], '25');
  assert.ok(text(known).includes('25%'));
});

test('done: the length and the size, Show in File Manager (Finder on macOS) and Close', () => {
  const job: Job = { state: 'done', name: 'mix', result: { frames: '1536000', sampleRate: 48000, channels: 2 } };
  const root = only(dialog({ name: 'mix', job }));
  assert.ok(text(root).includes('Done · 0:32 · 12.3 MB'), text(root));
  assert.equal(text(button(root, 'primary')), translator('en')('export.show'));
  assert.equal(text(button(root, 'quiet')), translator('en')('export.close'));
  assert.equal(text(button(only(dialog({ name: 'mix', job }, { platform: 'mac' })), 'primary')), 'Show in Finder');
  assert.equal(text(button(only(dialog({ name: 'mix', job }, { locale: 'zh-Hant' })), 'primary')), '在檔案總管中顯示');
  assert.ok(text(only(dialog({ name: 'mix', job, gone: true }))).includes(translator('en')('export.gone')));
});

test('failed: the code and what it means, and Export again', () => {
  const job: Job = { state: 'failed', name: 'mix', error: { code: 'media_missing', message: 'media med_seed has no file' } };
  assert.ok(text(only(dialog({ job }))).includes('media_missing: media med_seed has no file'));
  const zh = only(dialog({ job }, { locale: 'zh-Hant' }));
  assert.ok(text(zh).includes(`media_missing: ${translator('zh-Hant')('error.media_missing')}`));
  assert.equal(disabled(button(zh, 'primary')), false);
});

test('an existing file: the mockup\'s question, Cancel, the next free name as the default, Replace', () => {
  const nothing = () => undefined;
  const t = translator('zh-Hant');
  const root = only(parse(renderToStaticMarkup(<ExistsDialogView asking={{ name: 'Night-Drive-mix-1', next: 'mix-2' }} t={t} onCancel={nothing} onNext={nothing} onReplace={nothing} />)));
  const theirs = mockupDialog('取代之後，舊的檔案無法復原。');
  assert.deepEqual(shape(root), shape(theirs));
  const words = (el: Element) => findAll(el, (e) => e.tag === 'button' || e.tag === 'p' || e.tag === 'h3').map(text);
  assert.deepEqual(words(root), words(theirs));
});

test('the dialogs keep every key from the window\'s commands, and Escape cancels', () => {
  assert.deepEqual(dialogKey('Escape'), ['stop', 'prevent', 'cancel']);
  assert.deepEqual(dialogKey('Delete'), ['stop']);
});

test('Enter is the primary button, unless a button has the focus', () => {
  assert.deepEqual(dialogKey('Enter'), ['stop', 'prevent', 'confirm']);
  assert.deepEqual(dialogKey('Enter', {}, 'BUTTON'), ['stop']);
});

// The Escape is taken from the browser too, or it would close the <dialog> itself.
test('the Enter and the Escape of an input-method composition neither confirm nor cancel', () => {
  for (const native of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.deepEqual(dialogKey('Enter', native), ['stop']);
    assert.deepEqual(dialogKey('Escape', native), ['stop', 'prevent']);
  }
});

test('the export dialog leaves a composition\'s keys to the input method', () => {
  const did: string[] = [];
  const nothing = () => undefined;
  const element = ExportDialogView({ view: IDLE, ...PROJECT, locale: 'en', t: translator('en'), platform: 'other', onName: nothing, onChoice: nothing, onConfirm: () => did.push('confirm'), onCancel: () => did.push('cancel'), onShow: nothing });
  const press = (key: string, isComposing: boolean) => element.props.onKeyDown({ key, target: { tagName: 'INPUT' }, nativeEvent: { isComposing }, stopPropagation: nothing, preventDefault: nothing });
  press('Enter', true);
  press('Escape', true);
  assert.deepEqual(did, []);
  press('Enter', false);
  press('Escape', false);
  assert.deepEqual(did, ['confirm', 'cancel']);
});

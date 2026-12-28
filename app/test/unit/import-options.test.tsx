// The import options (m5c-ui-media-meter; UI redesign 11.1, "Import
// options"; the mix-ai mockup's dialogs, 匯入選項): after files are chosen
// with the Media tab's Import or dropped on the tab, a .dlg asks where they
// go: the media list only; on the selected audio track from the transport's
// position, one after another (disabled with its reason without a selected
// audio track); each file on a new track named after it, all at the
// transport's position. "Remember my choice" keeps the option in
// localStorage (siann.import.v1) and skips the dialog, except when the kept
// option cannot apply; the Project menu's Import Audio Files... always shows
// it with the kept option selected and the box ticked. Enter imports, Escape
// cancels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { ImportOptionsDialogView, type ImportOptionsDialogViewProps } from '../../src/renderer/media/ImportOptionsDialog';
import { IMPORT_KEY, ImportOptions, modeAvailable, parseImportChoice, type ImportContext } from '../../src/renderer/model/import-options';
import type { ImportMode, ImportTarget } from '../../src/renderer/model/media-import';
import { byAttr, byClass, find, findAll, parse, text } from './support/mockup';

const en = translator('en');

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const WITH_TRACK: ImportContext = { track: { id: 'trk_v', name: 'Vox BG' }, position: 4800n, canPlace: true, canAddTrack: true };
const NO_TRACK: ImportContext = { ...WITH_TRACK, track: null };

function setup(context: ImportContext = WITH_TRACK, storage = new MemoryStorage()) {
  const imports: Array<{ paths: readonly string[]; mode: ImportMode; target?: ImportTarget }> = [];
  let ctx = context;
  const options = new ImportOptions({
    storage,
    importer: {
      import: async (paths, mode, target) => {
        imports.push({ paths, mode, ...(target ? { target } : {}) });
      },
    },
    context: () => ctx,
  });
  return { options, imports, storage, setContext: (next: ImportContext) => (ctx = next) };
}

const PATHS = ['C:/a/vox_double_take2.wav', 'C:/a/gtr_L.wav', 'C:/a/gtr_R.wav'];

test('the choice is kept as siann.import.v1; a bad or absent value is no choice', () => {
  assert.equal(IMPORT_KEY, 'siann.import.v1');
  assert.deepEqual(parseImportChoice(JSON.stringify({ mode: 'tracks', remember: true })), { mode: 'tracks', remember: true });
  assert.deepEqual(parseImportChoice(JSON.stringify({ mode: 'track', remember: false })), { mode: 'track', remember: false });
  for (const bad of [null, '', '{', '[]', JSON.stringify({ mode: 'all', remember: true }), JSON.stringify({ mode: 'list', remember: 'yes' })]) assert.equal(parseImportChoice(bad), null, String(bad));
});

test('which options apply: the list always, the selected track only with one, new tracks only with track.add', () => {
  assert.equal(modeAvailable('list', NO_TRACK), true);
  assert.equal(modeAvailable('track', WITH_TRACK), true);
  assert.equal(modeAvailable('track', NO_TRACK), false);
  assert.equal(modeAvailable('tracks', NO_TRACK), true);
  assert.equal(modeAvailable('tracks', { ...NO_TRACK, canAddTrack: false }), false);
  assert.equal(modeAvailable('track', { ...WITH_TRACK, canPlace: false }), false);
});

test('a request opens the dialog on the media list; confirming imports with the target and closes it', async () => {
  const { options, imports, storage } = setup();
  options.request(PATHS);
  const view = options.getSnapshot();
  assert.equal(view.open, true);
  assert.deepEqual(view.names, ['vox_double_take2.wav', 'gtr_L.wav', 'gtr_R.wav']);
  assert.equal(view.mode, 'list');
  assert.equal(view.remember, false);
  options.setMode('track');
  options.confirm();
  assert.equal(options.getSnapshot().open, false);
  assert.deepEqual(imports, [{ paths: PATHS, mode: 'track', target: { trackId: 'trk_v', position: 4800n } }]);
  assert.equal(storage.getItem(IMPORT_KEY), null, 'not remembered');
  // An option that does not apply cannot be chosen.
  const other = setup(NO_TRACK);
  other.options.request(PATHS);
  other.options.setMode('track');
  assert.equal(other.options.getSnapshot().mode, 'list');
});

test('Cancel imports nothing', () => {
  const { options, imports } = setup();
  options.request(PATHS);
  options.cancel();
  assert.equal(options.getSnapshot().open, false);
  assert.deepEqual(imports, []);
});

test('Remember keeps the option in the injected storage and skips the dialog next time, unless it cannot apply', () => {
  const { options, imports, storage, setContext } = setup();
  options.request(PATHS);
  options.setMode('tracks');
  options.setRemember(true);
  options.confirm();
  assert.deepEqual(JSON.parse(storage.getItem(IMPORT_KEY)!), { mode: 'tracks', remember: true });
  options.request(['C:/b/next.wav']);
  assert.equal(options.getSnapshot().open, false, 'no dialog');
  assert.deepEqual(imports.at(-1), { paths: ['C:/b/next.wav'], mode: 'tracks', target: { trackId: 'trk_v', position: 4800n } });
  // A kept "selected track" with no track selected asks again.
  storage.setItem(IMPORT_KEY, JSON.stringify({ mode: 'track', remember: true }));
  setContext(NO_TRACK);
  options.request(['C:/b/again.wav']);
  assert.equal(options.getSnapshot().open, true);
  assert.equal(options.getSnapshot().mode, 'list', 'the kept option does not apply');
  assert.equal(options.getSnapshot().remember, true);
  options.setRemember(false);
  options.confirm();
  assert.equal(storage.getItem(IMPORT_KEY), null, 'unticking forgets the choice');
});

test('the Project menu\'s Import Audio Files... always asks, with the kept option selected and the box ticked', () => {
  const storage = new MemoryStorage();
  storage.setItem(IMPORT_KEY, JSON.stringify({ mode: 'tracks', remember: true }));
  const { options } = setup(WITH_TRACK, storage);
  options.request(PATHS, { ask: true });
  assert.equal(options.getSnapshot().open, true);
  assert.equal(options.getSnapshot().mode, 'tracks');
  assert.equal(options.getSnapshot().remember, true);
});

// The dialog's markup: the accepted design's .dlg (m5c-ui-export's shared
// classes), the dialogs mockup's three options and the remember box.
function viewProps(overrides: Partial<ImportOptionsDialogViewProps> = {}): ImportOptionsDialogViewProps {
  const nothing = () => undefined;
  return {
    view: { open: true, paths: PATHS, names: ['vox_double_take2.wav', 'gtr_L.wav', 'gtr_R.wav'], mode: 'list', remember: false, context: WITH_TRACK },
    formats: ['wav', 'flac'],
    sessionRate: 48000,
    t: en,
    onMode: nothing,
    onRemember: nothing,
    onConfirm: nothing,
    onCancel: nothing,
    ...overrides,
  };
}

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  const out: ReactElement<Record<string, unknown>>[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<Record<string, unknown>>;
    out.push(el);
    walk(el.props.children as ReactNode);
  };
  walk(node);
  return out;
}

test('the dialog: the title counts the files, names them, three options, the formats hint, the remember box, Cancel and Import', () => {
  const root = parse(renderToStaticMarkup(<ImportOptionsDialogView {...viewProps()} />));
  const dialog = find(root, (el) => el.tag === 'dialog')!;
  assert.deepEqual(dialog.attrs.class, 'dlg import-options');
  assert.equal(dialog.attrs['data-testid'], 'import-dialog');
  assert.equal(text(find(dialog, (el) => el.tag === 'h3')!), 'Import 3 audio files');
  assert.equal(text(find(dialog, byAttr('data-testid', 'import-names'))!), 'vox_double_take2.wav, gtr_L.wav, gtr_R.wav');
  // The names are primary text (the mockup's <p style="color:var(--tx-1)">), not a hint; the formats line is the hint.
  assert.equal(find(dialog, byAttr('data-testid', 'import-names'))!.attrs.class, undefined);
  assert.equal(find(dialog, byAttr('data-testid', 'import-hint'))!.attrs.class, 'hint');
  const radios = findAll(dialog, (el) => el.tag === 'input' && el.attrs.type === 'radio');
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map((r) => r.attrs['data-testid']), ['import-mode-list', 'import-mode-track', 'import-mode-tracks']);
  assert.ok('checked' in radios[0]!.attrs);
  const labels = findAll(find(dialog, byClass('radio'))!, (el) => el.tag === 'label').map(text);
  assert.deepEqual(labels, ['Media list only', 'On the selected track (Vox BG), one after another from the cursor', 'Each file on a new track, all from the cursor']);
  assert.equal(text(find(dialog, byAttr('data-testid', 'import-hint'))!), 'Files at another sample rate are converted to 48 kHz. Supported: WAV, FLAC.');
  const remember = find(dialog, byAttr('data-testid', 'import-remember'))!;
  assert.equal(remember.attrs.type, 'checkbox');
  assert.equal(text(find(dialog, byClass('chkrow'))!), 'Remember my choice and do not ask again');
  const buttons = findAll(find(dialog, byClass('ft'))!, (el) => el.tag === 'button');
  assert.deepEqual(buttons.map((b) => [b.attrs.class, text(b)]), [['btn quiet', 'Cancel'], ['btn primary', 'Import']]);
  // A single file reads in the singular.
  const one = parse(renderToStaticMarkup(<ImportOptionsDialogView {...viewProps({ view: { ...viewProps().view, paths: [PATHS[0]!], names: ['vox_double_take2.wav'] } })} />));
  assert.equal(text(find(one, (el) => el.tag === 'h3')!), 'Import 1 audio file');
});

test('without a selected audio track the second option is disabled with its reason', () => {
  const root = parse(renderToStaticMarkup(<ImportOptionsDialogView {...viewProps({ view: { ...viewProps().view, context: NO_TRACK } })} />));
  const radio = find(root, byAttr('data-testid', 'import-mode-track'))!;
  assert.ok('disabled' in radio.attrs);
  assert.equal(text(find(root, byAttr('data-testid', 'import-mode-track-reason'))!), 'Select an audio track first');
  assert.ok(!('disabled' in find(root, byAttr('data-testid', 'import-mode-tracks'))!.attrs));
});

test('Enter imports and Escape cancels; the radios and the box report their choice', () => {
  const calls: string[] = [];
  const tree = ImportOptionsDialogView(
    viewProps({ onConfirm: () => calls.push('confirm'), onCancel: () => calls.push('cancel'), onMode: (m) => calls.push(`mode ${m}`), onRemember: (r) => calls.push(`remember ${r}`) }),
  );
  const dialog = elements(tree).find((el) => el.type === 'dialog')!;
  const key = (k: string, tag = 'INPUT') =>
    (dialog.props.onKeyDown as (e: unknown) => void)({ key: k, target: { tagName: tag }, nativeEvent: {}, stopPropagation: () => undefined, preventDefault: () => undefined });
  key('Enter');
  key('Escape');
  const radio = elements(tree).find((el) => el.props['data-testid'] === 'import-mode-tracks')!;
  (radio.props.onChange as () => void)();
  const box = elements(tree).find((el) => el.props['data-testid'] === 'import-remember')!;
  (box.props.onChange as (e: unknown) => void)({ target: { checked: true } });
  assert.deepEqual(calls, ['confirm', 'cancel', 'mode tracks', 'remember true']);
});

// 11.2: a part whose engine feature is missing is left out, never shown
// disabled without a reason. Without clip.place only the media list is
// offered; without track.add "each file on a new track" is left out. The
// selected-track option without a selected track stays, disabled with its
// reason (a state the user can change).
test('an option whose command the engine does not list is left out', () => {
  const ids = (context: ImportContext) =>
    findAll(parse(renderToStaticMarkup(<ImportOptionsDialogView {...viewProps({ view: { ...viewProps().view, context } })} />)), (el) => el.tag === 'input' && el.attrs.type === 'radio').map((r) => r.attrs['data-testid']);
  assert.deepEqual(ids({ ...WITH_TRACK, canPlace: false }), ['import-mode-list']);
  assert.deepEqual(ids({ ...NO_TRACK, canPlace: false, canAddTrack: false }), ['import-mode-list']);
  assert.deepEqual(ids({ ...WITH_TRACK, canAddTrack: false }), ['import-mode-list', 'import-mode-track']);
  assert.deepEqual(ids({ ...NO_TRACK, canAddTrack: false }), ['import-mode-list', 'import-mode-track']);
  assert.deepEqual(ids(NO_TRACK), ['import-mode-list', 'import-mode-track', 'import-mode-tracks']);
});

// 11.1 "Styles": the feature's rules sit under its own roots and the shared
// .dlg rules (ui/layout.css, accepted for m5c-ui-export) are not changed from
// shell.css. Every import-options rule is under .import-options, so the
// export dialog's radios, hints and body keep the shared look; .chkrow is
// drawn under the Meter tab's and the import dialog's roots only.
test('shell.css scopes the import options under .import-options and .chkrow under its two roots', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1]!.split(',').map((x) => x.trim().replace(/\s+/g, ' ')));
  for (const loose of ['.dlg > .bd > p.hint', '.dlg > .bd > .radio', '.dlg .radio label input:disabled', '.dlg .chkrow', '.chkrow', '.dlg .radio label', '.dlg .radio small']) {
    assert.ok(!selectors.includes(loose), `${loose} restyles every dialog`);
  }
  for (const selector of selectors.filter((s) => s.includes('.chkrow'))) assert.match(selector, /^(\.meter-panel |\.import-options )/, selector);
  // No rule of the dialog starts at the shared .dlg: its root is .import-options alone, as
  // test/mockup-fidelity.test.js wants of a review mockup's unlisted class (.hint).
  assert.deepEqual(selectors.filter((s) => /^\.dlg\b/.test(s) && /\.radio label|\.radio small|> \.bd > |import-/.test(s)), []);
  for (const scoped of ['.import-options > .bd > p', '.import-options > .bd > p:not(.hint)', '.import-options > .bd > .radio', '.import-options .radio label input:disabled', '.import-options .radio label', '.import-options .chkrow', '.meter-panel .chkrow']) {
    assert.ok(selectors.includes(scoped), scoped);
  }
  const names = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === '.import-options > .bd > p:not(.hint)');
  assert.match(names?.[2] ?? '', /color:\s*var\(--tx-1\)/);
  // The reason of an unavailable option is a sentence: the UI font, not the number font the shared .radio small takes.
  const small = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.split(',').some((x) => x.trim().replace(/\s+/g, ' ') === '.import-options .radio small'));
  assert.match(small?.[2] ?? '', /font-family:\s*var\(--font-ui\)/);
});

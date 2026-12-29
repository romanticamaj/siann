// Ctrl+K's dialog (m5c-ui-feedback-window; UI redesign 3.2 and 11.1; the
// arrange mockup's dialogs, section 12): the shared dialog (`dialog.dlg`,
// h3, `.bd`, `.ft`) with the stepper, the strip of the selection and its
// copies, the sentence of where they go, the overlap warning in the warn
// colour and the verb on the button with the count.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { RepeatDialogView } from '../../src/renderer/timeline/RepeatDialog';
import { onPlatform } from './support/platform';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const PREVIEW = { count: 3, first: '17.1.1', last: '27.3.1', overlap: null };

test('the dialog is the shared .dlg: the title names the clip, the labelled row, the strip, the sentence and the button with the count', () => {
  installLocaleStore(fixedLocale('en'));
  const dialog = () => renderToStaticMarkup(<RepeatDialogView text="3" preview={PREVIEW} names={['Chorus A']} trackName={() => ''} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />);
  // The footer's keys are written for the window's platform (keys/chord-label.ts): Return is Apple's glyph on a Mac.
  assert.ok(onPlatform('mac', dialog).includes('<span class="hint start">\u21a9 repeats · Esc cancels</span>'));
  const html = onPlatform('other', dialog);
  assert.match(html, /^<dialog class="dlg repeat-dialog" data-testid="repeat-dialog" aria-labelledby="repeat-dialog-title">/);
  // The arrange mockup's dialogs: <h3>重複「Chorus A · take 3」</h3>, the clip by its title (fix round 2).
  assert.ok(html.includes('<h3 id="repeat-dialog-title">Repeat “Chorus A”</h3>'), html);
  // Its .frow: the label <span>份數</span>, then a span holding .stepper and .hint.
  assert.match(html, /<div class="frow"><span>Number of copies<\/span><span><span class="stepper">/);
  assert.match(html, /<span class="stepper"><button type="button" aria-label="Fewer" data-testid="repeat-less">−<\/button><input[^>]*data-testid="repeat-count"[^>]*value="3"[^>]*\/><button type="button" aria-label="More" data-testid="repeat-more">\+<\/button><\/span><span class="hint">1 to 64 · Up and Down change it<\/span>/);
  // The strip: the selection, then one box per copy.
  assert.match(html, /<div class="strip" aria-hidden="true"><i><\/i><i class="new"><\/i><i class="new"><\/i><i class="new"><\/i><\/div>/);
  assert.ok(html.includes('<p data-testid="repeat-range">Adds <b>3</b> copies right after the selection: <b class="mono">17.1.1</b> to <b class="mono">27.3.1</b></p>'), html);
  assert.ok(!html.includes('repeat-warning'));
  assert.match(html, /<div class="ft"><span class="hint start">Enter repeats · Esc cancels<\/span><button type="button" class="btn quiet" data-testid="repeat-cancel">Cancel<\/button><button type="button" class="btn primary" data-testid="repeat-ok">Repeat 3 times<\/button><\/div>/);
});

test('the title in Chinese names the clip; several clips are counted', () => {
  installLocaleStore(fixedLocale('zh-Hant'));
  const one = renderToStaticMarkup(<RepeatDialogView text="3" preview={PREVIEW} names={['Chorus A']} trackName={() => ''} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />);
  assert.ok(one.includes('<h3 id="repeat-dialog-title">重複「Chorus A」</h3>'), one);
  assert.ok(one.includes('<span>份數</span>'), one);
  installLocaleStore(fixedLocale('en'));
  const two = renderToStaticMarkup(<RepeatDialogView text="3" preview={PREVIEW} names={['Chorus A', 'Verse']} trackName={() => ''} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />);
  assert.ok(two.includes('<h3 id="repeat-dialog-title">Repeat 2 clips</h3>'), two);
});

test('an overlap is warned about with the track and where the other clip starts', () => {
  installLocaleStore(fixedLocale('zh-Hant'));
  const html = renderToStaticMarkup(
    <RepeatDialogView names={['Chorus A']} text="3" preview={{ ...PREVIEW, overlap: { trackId: 'trk_a', at: '19.1.1' } }} trackName={() => 'Vox'} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />,
  );
  assert.ok(html.includes(`<p class="hint warn" data-testid="repeat-warning" role="status">${translator('zh-Hant')('repeat.overlap', { track: 'Vox', at: '19.1.1' })}</p>`), html);
  assert.ok(html.includes('重複 3 份'));
});

test('a count out of range disables the button and shows no range', () => {
  installLocaleStore(fixedLocale('en'));
  const html = renderToStaticMarkup(<RepeatDialogView names={['Chorus A']} text="99" preview={null} trackName={() => ''} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />);
  assert.match(html, /data-testid="repeat-ok" disabled="">Repeat<\/button>/);
  assert.match(html, /aria-invalid="true"/);
  assert.ok(!html.includes('repeat-range'));
});

test('the strip draws at most a row of copies', () => {
  installLocaleStore(fixedLocale('en'));
  const html = renderToStaticMarkup(<RepeatDialogView names={['Chorus A']} text="64" preview={{ ...PREVIEW, count: 64 }} trackName={() => ''} onText={() => undefined} onStep={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} />);
  assert.equal((html.match(/<i class="new"><\/i>/g) ?? []).length, 16);
  assert.ok(html.includes('<i class="more">+48</i>'));
});

// The missing recent project (m5c-ui-feedback-window; UI redesign 11.1; the
// arrange mockup's dialogs, section 12): a question in the shared dialog's
// markup, "Cannot find “<name>”", where it last was and why it may be gone,
// then Remove from list (at the start), Cancel and Locate folder… as the
// primary button. Enter or a double click on a missing row opens it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { enterAction } from '../../src/renderer/model/recent-list';
import { MissingProjectView } from '../../src/renderer/shell/StartView';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const ROW = { path: 'F:\\backup\\siann\\Old Song.siann', name: 'Old Song', folder: 'F:\\backup\\siann', openedAt: null, missing: true };

test('the question names the project and its last folder; Remove from list, Cancel, Locate folder…', () => {
  installLocaleStore(fixedLocale('en'));
  const html = renderToStaticMarkup(<MissingProjectView row={ROW} onRemove={() => undefined} onCancel={() => undefined} onLocate={() => undefined} />);
  assert.match(html, /^<dialog class="dlg ask missing-project" data-testid="missing-project" role="alertdialog"/);
  assert.ok(html.includes('<h3 id="missing-project-title">Cannot find “Old Song”</h3>'));
  assert.ok(html.includes('It was last at <b class="mono">F:\\backup\\siann</b>. The disk may not be connected, or the folder was moved.'), html);
  assert.match(
    html,
    /<div class="ft"><button type="button" class="btn quiet" style="margin-right:auto" data-testid="missing-project-0">Remove from list<\/button><button type="button" class="btn quiet" data-testid="missing-project-1">Cancel<\/button><button type="button" class="btn primary" data-testid="missing-project-2" data-default="true">Locate folder…<\/button><\/div>/,
  );
});

// Fix round 2: Remove from list carries the mockup's own margin-right:auto,
// not a class "start" (which the start view's .start-view .start would draw as
// its two-column card).
test('no button of the question carries the class start', () => {
  installLocaleStore(fixedLocale('en'));
  const html = renderToStaticMarkup(<MissingProjectView row={ROW} onRemove={() => undefined} onCancel={() => undefined} onLocate={() => undefined} />);
  assert.ok(!/class="[^"]*\bstart\b/.test(html), html);
});

test('the question in Chinese', () => {
  installLocaleStore(fixedLocale('zh-Hant'));
  const html = renderToStaticMarkup(<MissingProjectView row={ROW} onRemove={() => undefined} onCancel={() => undefined} onLocate={() => undefined} />);
  const t = translator('zh-Hant');
  assert.ok(html.includes(t('missing.title', { name: 'Old Song' })));
  assert.equal(t('missing.title', { name: 'Old Song' }), '找不到「Old Song」');
  assert.ok(html.includes('>尋找資料夾…<'));
  assert.ok(html.includes('>從清單移除<'));
});

test('Enter or a double click on a missing row opens the question', () => {
  assert.equal(enterAction({ ...ROW, missing: true }), 'missing');
  assert.equal(enterAction({ ...ROW, missing: false }), 'open');
});

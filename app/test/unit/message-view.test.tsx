// The messages and the Messages list (m5c-ui-feedback-window; UI redesign
// 11.1; mix-ai mockup feedback-a and feedback-b, report section 8): the
// rendered structure against the mockup's markup. A message is
// `div.toast` with `--k` naming its kind's token, the kind's icon
// (`svg.i.ic`), `span.tx` with the small line in `small`, the action as
// `button.btn.small` or an empty span, and `button.x`. The three quiet kinds
// are `role=status`, an error `role=alert`. The list is the shared `.menu`
// with its `.mh` heading, newest first, each row with its kind, words and
// 24-hour time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import { MessageView, Toasts } from '../../src/renderer/shell/Toasts';
import { MessageList } from '../../src/renderer/shell/MessageList';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const noTimers = (): (() => void) => () => undefined;

function store(now = Date.UTC(2026, 11, 29, 6, 36)): ToastStore {
  return new ToastStore({ schedule: noTimers, now: () => now });
}

test('a message is the mockup\'s div.toast: --k, the icon, span.tx with small, the action and button.x', () => {
  installLocaleStore(fixedLocale('en'));
  const s = store();
  s.push('Applied 4 changes', undefined, { kind: 'done', action: { label: () => 'Undo', run: () => undefined } });
  const html = renderToStaticMarkup(<MessageView store={s} message={s.getSnapshot()[0]!} />);
  assert.match(html, /^<div class="toast" style="--k:var\(--toast-ok\)" role="status" data-testid="toast" data-kind="done">/);
  assert.match(html, /<svg class="i ic"[^>]*>/);
  assert.match(html, /<span class="tx" data-testid="toast-message">Applied 4 changes<\/span>/);
  assert.match(html, /<button type="button" class="btn small" data-testid="toast-action">Undo<\/button>/);
  assert.match(html, /<button type="button" class="x" aria-label="Close message"[^>]*><svg class="i"/);
});

test('each kind names its token and its icon; without an action the slot is an empty span', () => {
  installLocaleStore(fixedLocale('en'));
  const expected = {
    assistant: ['--toast-info', 'M8 2'],
    done: ['--toast-ok', 'M3.5 8.5'],
    notice: ['--toast-warn', 'M8 2.5 14 13'],
    error: ['--toast-err', 'M8 2.5 14 13'],
  } as const;
  for (const kind of ['assistant', 'done', 'notice', 'error'] as const) {
    const s = store();
    s.push('words', undefined, { kind });
    const html = renderToStaticMarkup(<MessageView store={s} message={s.getSnapshot()[0]!} />);
    assert.ok(html.includes(`style="--k:var(${expected[kind][0]})"`), `${kind}: ${html}`);
    assert.ok(html.includes(expected[kind][1]), `${kind}'s icon`);
    assert.match(html, /<\/span><span><\/span><button type="button" class="x"/, 'an empty span holds the action\'s column');
  }
});

test('the three quiet kinds are role=status, an error role=alert, and the small line follows the words', () => {
  installLocaleStore(fixedLocale('en'));
  for (const kind of ['assistant', 'done', 'notice'] as const) {
    const s = store();
    s.push('quiet', undefined, { kind });
    assert.match(renderToStaticMarkup(<MessageView store={s} message={s.getSnapshot()[0]!} />), /role="status"/);
  }
  const s = store();
  s.push('Cannot import demo-take.mp3', undefined, { kind: 'error', detail: 'Only WAV and FLAC are supported. Code invalid_params' });
  const html = renderToStaticMarkup(<MessageView store={s} message={s.getSnapshot()[0]!} />);
  assert.match(html, /role="alert"/);
  assert.match(html, /<span class="tx" data-testid="toast-message">Cannot import demo-take.mp3<small>Only WAV and FLAC are supported. Code invalid_params<\/small><\/span>/);
});

test('a message with a reword and a detail follows the language', () => {
  installLocaleStore(fixedLocale('zh-Hant'));
  const s = store();
  const line = (locale: Locale) => translator(locale)('toast.engineBack');
  s.push(line('en'), line, { kind: 'done', detail: (locale: Locale) => translator(locale)('toast.detailsInAbout') });
  const html = renderToStaticMarkup(<MessageView store={s} message={s.getSnapshot()[0]!} />);
  assert.ok(html.includes(translator('zh-Hant')('toast.engineBack')));
  assert.ok(html.includes(`<small>${translator('zh-Hant')('toast.detailsInAbout')}</small>`));
});

test('the surface is div.toasts with the shown messages and, past four errors, one line that opens the list', () => {
  installLocaleStore(fixedLocale('en'));
  const s = store();
  for (const n of [1, 2, 3, 4, 5]) s.push(`e${n}`, undefined, { kind: 'error' });
  const html = renderToStaticMarkup(<Toasts store={s} />);
  assert.match(html, /^<div class="toasts" data-testid="toasts" aria-label="Messages">/);
  assert.equal((html.match(/class="toast"/g) ?? []).length, 4);
  assert.ok(!html.includes('>e1<'));
  assert.match(html, /<button type="button" class="toast-fold" data-testid="toast-fold">1 more error: open Recent messages<\/button>/);
});

test('the list is the shared .menu with its .mh, newest first, each row with its kind and 24-hour time', () => {
  installLocaleStore(fixedLocale('zh-Hant'));
  let now = Date.UTC(2026, 11, 29, 6, 31);
  const s = new ToastStore({ schedule: noTimers, now: () => now });
  s.push('mix-assistant 送來 2 份計畫', undefined, { kind: 'assistant' });
  now = Date.UTC(2026, 11, 29, 6, 36);
  s.push('無法匯入 demo-take.mp3', undefined, { kind: 'error', detail: '目前只支援 WAV 與 FLAC。' });
  s.openList();
  const html = renderToStaticMarkup(<MessageList store={s} timeZone="UTC" />);
  assert.match(html, /^<div class="menu message-list" data-testid="message-list" role="dialog" aria-label="最近的訊息">/);
  assert.match(html, /<div class="mh">最近的訊息<\/div>/);
  const rows = [...html.matchAll(/<div class="mi msg" role="listitem" data-kind="(\w+)">(.*?)<\/div>/g)].map((m) => [m[1], m[2]!.replace(/<svg.*?<\/svg>/, '')]);
  assert.deepEqual(rows, [
    ['error', '<span>無法匯入 demo-take.mp3：目前只支援 WAV 與 FLAC。</span><small>14:36</small>'.replace('14:36', '06:36')],
    ['assistant', '<span>mix-assistant 送來 2 份計畫</span><small>06:31</small>'],
  ]);
});

test('an empty list says so, and a closed list renders nothing', () => {
  installLocaleStore(fixedLocale('en'));
  const s = store();
  assert.equal(renderToStaticMarkup(<MessageList store={s} />), '');
  s.openList();
  assert.match(renderToStaticMarkup(<MessageList store={s} />), /No messages yet/);
});

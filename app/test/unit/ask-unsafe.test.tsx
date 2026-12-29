// The questions' buttons that cannot be undone (m5c-ui-feedback-window; UI
// redesign 11.1, "What is asked"): Enter on such a button does nothing, so
// each real question marks it data-unsafe, which askKeyDown reads. The three
// questions besides the export's Replace: Stop and close (closing or leaving
// while recording), the device change while recording, and allowing a
// plugin. Each renders the dialog the app shows, not a hand-written list.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { LeaveQuestion } from '../../src/renderer/model/close-question';
import { askKeyDown } from '../../src/renderer/shell/dialog-keys';
import { LeaveDialog } from '../../src/renderer/shell/LeaveDialog';
import { setupConfirmButtons } from '../../src/renderer/shell/StudioSetup';
import { AllowDialog, allowKeyDown } from '../../src/renderer/mixer/AllowDialog';
import { DiscardTakeView } from '../../src/renderer/shell/Recording';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

function button(html: string, testId: string): string {
  const found = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html);
  assert.ok(found, `${testId} in ${html}`);
  return found[0];
}

function enterOn(target: { tagName: string; unsafe: boolean }) {
  let prevented = false;
  return {
    event: {
      key: 'Enter',
      target: { tagName: target.tagName, hasAttribute: (name: string) => target.unsafe && name === 'data-unsafe' },
      nativeEvent: {},
      stopPropagation: () => undefined,
      preventDefault: () => {
        prevented = true;
      },
    },
    prevented: () => prevented,
  };
}

test('Stop and close, in the question while recording, cannot be undone: data-unsafe', () => {
  installLocaleStore(fixedLocale('en'));
  for (const action of ['close', 'new', 'open', 'recent', 'window'] as const) {
    const question = new LeaveQuestion();
    void question.ask(action);
    const html = renderToStaticMarkup(<LeaveDialog question={question} />);
    assert.ok(button(html, 'leave-dialog-stop').includes('data-unsafe="true"'), action);
    assert.ok(!button(html, 'leave-dialog-keep').includes('data-unsafe'), action);
    assert.ok(button(html, 'leave-dialog-keep').includes('data-default="true"'), action);
  }
});

// The arrange mockup's question (dialogs.png): div.ft > button.btn.primary
// "繼續錄音", then button.btn "停止並關閉"; the body names the track and, in
// b.mono, how long it has recorded.
test('the close question is the mockup\'s: Keep recording (primary) first, then Stop and close; the body names the track and the time in b.mono', () => {
  const recorded = { getSnapshot: () => ({ names: 'Vox Lead', count: 1, time: '0:42' }), subscribe: () => () => undefined };
  const expected = {
    en: { title: 'Recording: close the project?', body: 'Vox Lead has recorded <b class="mono">0:42</b>. Closing stops the recording first, and what was recorded is kept in the project.', keep: 'Keep recording', stop: 'Stop and close' },
    'zh-Hant': { title: '正在錄音，要關閉專案嗎？', body: 'Vox Lead 已經錄了 <b class="mono">0:42</b>。關閉前會先停止，這一段錄音會保留在專案裡。', keep: '繼續錄音', stop: '停止並關閉' },
  } as const;
  for (const [locale, words] of Object.entries(expected) as Array<[Locale, (typeof expected)['en']]>) {
    installLocaleStore(fixedLocale(locale));
    try {
      const question = new LeaveQuestion();
      void question.ask('close');
      const html = renderToStaticMarkup(<LeaveDialog question={question} recorded={recorded} />);
      assert.ok(html.includes(`<h3 id="leave-dialog-title">${words.title}</h3><div class="bd"><p id="leave-dialog-body">${words.body}</p></div>`), html);
      assert.ok(
        html.includes(`<div class="ft"><button type="button" class="btn primary" data-testid="leave-dialog-keep" data-default="true">${words.keep}</button><button type="button" class="btn" data-testid="leave-dialog-stop" data-unsafe="true">${words.stop}</button></div>`),
        html,
      );
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
  // Nothing to name (a take being committed): the plain sentence, no b.
  installLocaleStore(fixedLocale('en'));
  const question = new LeaveQuestion();
  void question.ask('close');
  const plain = renderToStaticMarkup(<LeaveDialog question={question} />);
  assert.ok(plain.includes('<p id="leave-dialog-body">The recording stops first, and what was recorded so far is kept in the project.</p>'), plain);
});

test('the device choice while recording cannot be undone; Keep recording is the safe one', () => {
  const t = translator('en');
  const buttons = setupConfirmButtons(t, { confirm: async () => true, cancel: () => undefined });
  assert.equal(buttons[0]?.label, t('setup.confirm.ok'));
  assert.equal(buttons[0]?.unsafe, true);
  assert.equal(buttons[1]?.safe, true);
  assert.ok(!buttons[1]?.unsafe);
});

test('Allow, in the plugin question, cannot be undone: data-unsafe, and Enter on it does nothing', () => {
  installLocaleStore(fixedLocale('en'));
  const html = renderToStaticMarkup(<AllowDialog name="Vox Comp" path="C:\\VST3\\Vox.vst3" confirmLabel="Allow" onConfirm={() => undefined} onCancel={() => undefined} />);
  assert.ok(button(html, 'allow-ok').includes('data-unsafe="true"'));
  assert.ok(!button(html, 'allow-cancel').includes('data-unsafe'));
  let cancelled = 0;
  let confirmed = 0;
  const onUnsafe = enterOn({ tagName: 'BUTTON', unsafe: true });
  allowKeyDown(onUnsafe.event, () => cancelled++);
  assert.equal(onUnsafe.prevented(), true);
  assert.equal(cancelled + confirmed, 0);
  // Enter on the dialog itself is the safe answer, Cancel.
  const onDialog = enterOn({ tagName: 'DIALOG', unsafe: false });
  allowKeyDown(onDialog.event, () => cancelled++);
  assert.equal(cancelled, 1);
});

test('askKeyDown: Enter on a data-unsafe button is held back, on a safe button left to the browser', () => {
  const unsafe = enterOn({ tagName: 'BUTTON', unsafe: true });
  let safe = 0;
  askKeyDown(unsafe.event, () => safe++);
  assert.equal(unsafe.prevented(), true);
  assert.equal(safe, 0);
  const plain = enterOn({ tagName: 'BUTTON', unsafe: false });
  askKeyDown(plain.event, () => safe++);
  assert.equal(plain.prevented(), false);
  assert.equal(translator('zh-Hant')('leave.keep').length > 0, true);
});

// Fix round 2 (UI redesign 11.1, "What is asked": discarding a pending take):
// a pending take's Discard asks first, in the shared question. The body says
// its audio goes to the trash and Undo cannot bring it back; Cancel is the
// default and Escape's answer; Discard take is data-unsafe, so Enter never
// presses it, whatever has the focus.
test('discarding a pending take is asked: the consequence, Cancel the default, Discard take data-unsafe', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    const t = translator(locale);
    const html = renderToStaticMarkup(<DiscardTakeView track="Keys" onDiscard={() => undefined} onCancel={() => undefined} />);
    assert.match(html, /^<dialog class="dlg ask" data-testid="discard-take" role="alertdialog"/);
    assert.ok(html.includes(`<h3 id="discard-take-title">${t('pending.ask.title', { track: 'Keys' })}</h3>`), html);
    assert.ok(html.includes(`<p id="discard-take-body">${t('pending.ask.body').replace(/'/g, '&#x27;')}</p>`), html);
    assert.ok(button(html, 'discard-take-0').includes('data-default="true"'), locale);
    assert.ok(!button(html, 'discard-take-0').includes('data-unsafe'), locale);
    assert.ok(button(html, 'discard-take-1').includes('data-unsafe="true"'), locale);
    assert.ok(button(html, 'discard-take-1').includes('class="btn danger"'), locale);
  }
  assert.equal(translator('en')('pending.ask.title', { track: 'Keys' }), 'Discard the take on “Keys”?');
  assert.match(translator('en')('pending.ask.body'), /trash/);
  assert.match(translator('en')('pending.ask.body'), /Undo cannot bring it back/);
});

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
    assert.ok(button(html, 'leave-dialog-0').includes('data-unsafe="true"'), action);
    assert.ok(!button(html, 'leave-dialog-1').includes('data-unsafe'), action);
    assert.ok(button(html, 'leave-dialog-1').includes('data-default="true"'), action);
  }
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

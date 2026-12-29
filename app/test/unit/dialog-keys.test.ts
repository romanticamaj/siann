// The keys of a question (m5c-ui-feedback-window; UI redesign 11.1, "What is
// asked"; both reports' dialogs): every key stays in the dialog; Escape is the
// safe answer; Enter anywhere in the dialog but on another button presses the
// safe button; Enter on the button that cannot be undone does nothing, and
// Space or a click presses it (the browser's own button keys); a key of an
// input-method composition is the input method's.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { askKeyDown } from '../../src/renderer/shell/dialog-keys';

function press(key: string, target: { tagName: string; unsafe?: boolean }, composing = false) {
  const did: string[] = [];
  askKeyDown(
    {
      key,
      target: { tagName: target.tagName, hasAttribute: (name: string) => name === 'data-unsafe' && target.unsafe === true },
      nativeEvent: composing ? { isComposing: true, keyCode: 229 } : {},
      stopPropagation: () => did.push('stop'),
      preventDefault: () => did.push('prevent'),
    },
    () => did.push('safe'),
  );
  return did;
}

test('Enter on the dialog, or on a field, presses the safe button', () => {
  assert.deepEqual(press('Enter', { tagName: 'DIALOG' }), ['stop', 'prevent', 'safe']);
  assert.deepEqual(press('Enter', { tagName: 'DIV' }), ['stop', 'prevent', 'safe']);
});

test('Enter on the button that cannot be undone does nothing', () => {
  assert.deepEqual(press('Enter', { tagName: 'BUTTON', unsafe: true }), ['stop', 'prevent']);
});

test('Enter on another button is that button\'s own (the browser presses it)', () => {
  assert.deepEqual(press('Enter', { tagName: 'BUTTON' }), ['stop']);
});

test('Space on the unsafe button is left to the browser, which presses it', () => {
  assert.deepEqual(press(' ', { tagName: 'BUTTON', unsafe: true }), ['stop']);
});

test('Escape is the safe answer', () => {
  assert.deepEqual(press('Escape', { tagName: 'BUTTON', unsafe: true }), ['stop', 'prevent', 'safe']);
  assert.deepEqual(press('Escape', { tagName: 'DIALOG' }), ['stop', 'prevent', 'safe']);
});

test('the keys of an input-method composition neither answer nor close', () => {
  assert.deepEqual(press('Enter', { tagName: 'DIALOG' }, true), ['stop']);
  assert.deepEqual(press('Escape', { tagName: 'DIALOG' }, true), ['stop', 'prevent']);
});

test('every other key stays in the dialog and does nothing', () => {
  assert.deepEqual(press('Delete', { tagName: 'DIALOG' }), ['stop']);
  assert.deepEqual(press('z', { tagName: 'BUTTON' }), ['stop']);
});

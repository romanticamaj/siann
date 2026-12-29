// Chinese text is at least 11 px (m5c-ui-feedback-window; UI redesign 11.1
// "Contrast and size", 11.2): a canvas draws a name in its own small size,
// unless it holds Han characters and that size is under --fs-cjk-min.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hanFont, hanSize } from '../../src/renderer/i18n/han-font';
import { TOKENS } from '../../src/renderer/tokens';

test('Han text under --fs-cjk-min is drawn at it; other text keeps its size', () => {
  assert.equal(TOKENS['fs-cjk-min'], '11px');
  assert.equal(hanSize('Vox Lead', TOKENS['fs-micro']), TOKENS['fs-micro']);
  assert.equal(hanSize('主唱', TOKENS['fs-micro']), TOKENS['fs-cjk-min']);
  assert.equal(hanSize('主唱', TOKENS['fs-8h']), TOKENS['fs-cjk-min']);
  // Already 11 px or more: unchanged.
  assert.equal(hanSize('主唱', TOKENS['fs-body']), TOKENS['fs-body']);
  assert.equal(hanFont('600', '主唱', TOKENS['fs-micro'], 'Inter'), `600 ${TOKENS['fs-cjk-min']} Inter`);
  assert.equal(hanFont('600', 'Kick', TOKENS['fs-micro'], 'Inter'), `600 ${TOKENS['fs-micro']} Inter`);
});

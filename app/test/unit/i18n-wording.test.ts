// The wording table (m5c-ui-feedback-window; mix-ai report, section 9; UI
// redesign 11.1 "Words" and the glossary of 6.5): the words it replaces are
// found nowhere in the three catalogs, outside the keys the spec names (a
// recorded take is discarded, not a plan; a lease or a composer request
// expires, not a plan; the branch chip; what only Details or About's
// diagnostics show). No value outside those keys interpolates a revision. The
// words that replace them are there.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { en, type Catalog } from '../../src/renderer/i18n/en';
import { zhHans } from '../../src/renderer/i18n/zh-Hans';
import { zhHant } from '../../src/renderer/i18n/zh-Hant';

type Key = keyof Catalog;

// The keys 11.1 lets keep a replaced word.
const ALLOWED: readonly RegExp[] = [/^pending\./, /^error\.lease_expired$/, /^composer\.state\.expired$/, /^chip\./, /^plans\.technical/, /^about\.diag/, /^status\.(session|head|tracks|clips|syncs|connections)$/];

const allowed = (key: string) => ALLOWED.some((re) => re.test(key));

// A message's words: a string as it is, a function message's source (its templates).
function words(catalog: Catalog, key: Key): string {
  const message = catalog[key] as unknown;
  return typeof message === 'string' ? message : String(message);
}

const BANNED: ReadonlyArray<readonly [string, Catalog, readonly RegExp[]]> = [
  ['en', en, [/\bapprov/i, /\bmerg(e|ed|es|ing)\b/i, /\bdiscard/i, /\bstale\b/i, /\bproposals?\b/i, /\bghosts?\b/i, /\bengine (is )?(connected|disconnected)\b/i]],
  ['zh-Hant', zhHant, [/核准/, /合併/, /捨棄/, /過期/, /主線/, /提案/, /幽靈/, /引擎已連線/, /引擎已中斷/, /代理/]],
  ['zh-Hans', zhHans, [/批准/, /核准/, /合并/, /放弃/, /丢弃/, /过期/, /主线/, /提案/, /幽灵/, /引擎已连接/, /引擎已断开/, /代理/, /智能体/]],
];

for (const [name, catalog, banned] of BANNED) {
  test(`the replaced words are nowhere in the ${name} catalog outside the keys 11.1 names`, () => {
    const found: string[] = [];
    for (const key of Object.keys(catalog) as Key[]) {
      if (allowed(key)) continue;
      // `{agent}` is a placeholder, not the word.
      const text = words(catalog, key).replace(/\{agent\}/g, '');
      for (const re of banned) if (re.test(text)) found.push(`${key}: ${re} in ${JSON.stringify(text.slice(0, 120))}`);
    }
    assert.deepEqual(found, []);
  });
}

test('no value outside the allowed keys interpolates a revision', () => {
  const found: string[] = [];
  for (const [name, catalog] of BANNED) {
    for (const key of Object.keys(catalog) as Key[]) {
      if (allowed(key)) continue;
      if (/\{revision\}|\brevision\b\s*[,}]/.test(words(catalog, key))) found.push(`${name} ${key}`);
    }
  }
  assert.deepEqual(found, []);
});

test('the words of the table are there: apply, reject, preview, needs update, AI assistant, the engine stopped responding, bus', () => {
  const all = (catalog: Catalog) => (Object.keys(catalog) as Key[]).map((key) => words(catalog, key)).join('\n');
  const hant = all(zhHant);
  for (const word of ['套用', '拒絕', '預覽', '需要更新', 'AI 助手', '音訊引擎停止回應', '匯流排', '第一次使用，需要你允許', 'A 原本', 'B 變更後']) assert.ok(hant.includes(word), `zh-Hant: ${word}`);
  const hans = all(zhHans);
  for (const word of ['应用', '拒绝', '预览', '需要更新', 'AI 助手', '音频引擎停止响应', '总线', '第一次使用，需要你允许']) assert.ok(hans.includes(word), `zh-Hans: ${word}`);
  const english = all(en);
  for (const word of ['Apply', 'Reject', 'Preview', 'Needs update', 'AI assistant', 'The audio engine stopped responding', 'First use: needs your permission']) assert.ok(english.includes(word), `en: ${word}`);
});

test('the engine\'s connection in the status bar is the table\'s', () => {
  assert.equal(en['status.engineDisconnected'], 'The audio engine stopped responding');
  assert.equal(zhHant['status.engineDisconnected'], '音訊引擎停止回應');
  assert.equal(zhHans['status.engineDisconnected'], '音频引擎停止响应');
  assert.equal(zhHant['status.engineConnected'], '音訊引擎就緒');
  assert.equal(en['status.engineConnected'], 'Audio engine ready');
});

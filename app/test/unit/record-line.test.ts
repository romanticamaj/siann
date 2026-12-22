// The line that says what pressing Record will do (m5c-ui-transport; UI
// redesign 11.1, the transport's decisions of 2026-12-22, "The line that says
// what Record will do has its own row"; arrange/mockup.html, transport-a's
// recline). It names the record options that are on, in the order a take
// goes through them (count-in, pre-roll, punch in, punch out), the punch's
// positions from the locators in the info line's form (9.1.1.0), and is null
// while none is on: then there is no row, and Record's tooltip says the idle
// sentence. The spec's own examples are the expectations:
//   "Record: count-in 2 bars, punch in (starts at 9.1.1.0)"
//   "按下錄音：預備拍 2 小節、插入起點（9.1.1.0 開始錄）"

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { TempoPoint } from '../../src/renderer/model/document';
import type { TransportState } from '../../src/renderer/model/loop-click';
import { optionsCount, recordIdle, recordLine, recordLineParts } from '../../src/renderer/model/record-line';
import type { LocatorRange } from '../../src/renderer/timeline/locators';

const RATE = 48000;
const TEMPO: TempoPoint[] = [];
// 120 BPM at 48 kHz: a bar is 96000 frames, so 9.1.1.0 to 13.1.1.0.
const LOCATORS: LocatorRange = { left: 8n * 96000n, right: 12n * 96000n };

interface On {
  readonly countIn: boolean;
  readonly preroll: boolean;
  readonly punchIn: boolean;
  readonly punchOut: boolean;
}

function state(on: On, countBars = 2, preBars = 1): TransportState {
  return {
    cycle: false,
    click: { enabled: false, gainMilliDb: -12000 },
    punch: { in: on.punchIn, out: on.punchOut },
    preroll: { enabled: on.preroll, bars: preBars },
    countIn: { enabled: on.countIn, bars: countBars },
  };
}

function combinations(): On[] {
  const all: On[] = [];
  for (let mask = 0; mask < 16; mask++) {
    all.push({ countIn: (mask & 1) !== 0, preroll: (mask & 2) !== 0, punchIn: (mask & 4) !== 0, punchOut: (mask & 8) !== 0 });
  }
  return all;
}

// What the line says, written out from the spec's sentences, independent of the code.
const WORDS = {
  en: {
    lead: 'Record: ',
    sep: ', ',
    countIn: (bars: number) => `count-in ${bars} ${bars === 1 ? 'bar' : 'bars'}`,
    preroll: (bars: number) => `pre-roll ${bars} ${bars === 1 ? 'bar' : 'bars'}`,
    punchIn: (at: string | null) => (at ? `punch in (starts at ${at})` : 'punch in'),
    punchOut: (at: string | null) => (at ? `punch out (stops at ${at})` : 'punch out'),
    idle: 'Record: starts at once at the project cursor',
  },
  'zh-Hant': {
    lead: '按下錄音：',
    sep: '、',
    countIn: (bars: number) => `預備拍 ${bars} 小節`,
    preroll: (bars: number) => `預捲 ${bars} 小節`,
    punchIn: (at: string | null) => (at ? `插入起點（${at} 開始錄）` : '插入起點'),
    punchOut: (at: string | null) => (at ? `插入終點（${at} 停止錄）` : '插入終點'),
    idle: '按下錄音：從游標位置立刻開始',
  },
} as const;

function expected(locale: 'en' | 'zh-Hant', on: On, locators: LocatorRange | null): string | null {
  const w = WORDS[locale];
  const pieces: string[] = [];
  if (on.countIn) pieces.push(w.countIn(2));
  if (on.preroll) pieces.push(w.preroll(1));
  if (on.punchIn) pieces.push(w.punchIn(locators ? '9.1.1.0' : null));
  if (on.punchOut) pieces.push(w.punchOut(locators ? '13.1.1.0' : null));
  return pieces.length === 0 ? null : `${w.lead}${pieces.join(w.sep)}`;
}

test('the spec\'s two examples, word for word', () => {
  const on = { countIn: true, preroll: false, punchIn: true, punchOut: false };
  assert.equal(recordLine(state(on), LOCATORS, TEMPO, RATE, translator('en')), 'Record: count-in 2 bars, punch in (starts at 9.1.1.0)');
  assert.equal(recordLine(state(on), LOCATORS, TEMPO, RATE, translator('zh-Hant')), '按下錄音：預備拍 2 小節、插入起點（9.1.1.0 開始錄）');
});

test('all sixteen combinations of count-in, pre-roll, punch in and punch out, with and without locators, in en and zh-Hant', () => {
  for (const locale of ['en', 'zh-Hant'] as const) {
    const t = translator(locale);
    for (const on of combinations()) {
      for (const locators of [LOCATORS, null]) {
        assert.equal(recordLine(state(on), locators, TEMPO, RATE, t), expected(locale, on, locators), `${locale} ${JSON.stringify(on)} ${locators ? 'with' : 'without'} locators`);
      }
    }
  }
});

test('null while no option is on, and while the engine has said nothing', () => {
  const none = { countIn: false, preroll: false, punchIn: false, punchOut: false };
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    assert.equal(recordLine(state(none), LOCATORS, TEMPO, RATE, translator(locale)), null);
    assert.equal(recordLine(null, LOCATORS, TEMPO, RATE, translator(locale)), null);
  }
  // An engine before m5b-engine-punch-count-in: the fields are absent.
  assert.equal(recordLine({ cycle: true, click: { enabled: true, gainMilliDb: 0 } }, LOCATORS, TEMPO, RATE, translator('en')), null);
});

test('one bar and several bars', () => {
  const t = translator('en');
  const count = { countIn: true, preroll: false, punchIn: false, punchOut: false };
  const pre = { countIn: false, preroll: true, punchIn: false, punchOut: false };
  assert.equal(recordLine(state(count, 1), null, TEMPO, RATE, t), 'Record: count-in 1 bar');
  assert.equal(recordLine(state(count, 8), null, TEMPO, RATE, t), 'Record: count-in 8 bars');
  assert.equal(recordLine(state(pre, 2, 1), null, TEMPO, RATE, t), 'Record: pre-roll 1 bar');
  assert.equal(recordLine(state(pre, 2, 3), null, TEMPO, RATE, t), 'Record: pre-roll 3 bars');
  assert.equal(recordLine(state(count, 1), null, TEMPO, RATE, translator('zh-Hant')), '按下錄音：預備拍 1 小節');
  assert.equal(recordLine(state(pre, 2, 4), null, TEMPO, RATE, translator('zh-Hans')), '按下录音：预卷 4 小节');
});

test('the punch positions follow the tempo map', () => {
  // 60 BPM from bar 3: a bar is 192000 frames there. The left locator two bars later is 5.1.1.0.
  const tempo: TempoPoint[] = [
    { ticks: '0', milliBpm: 120000 },
    { ticks: String(2 * 7680), milliBpm: 60000 },
  ];
  const locators: LocatorRange = { left: 2n * 96000n + 2n * 192000n, right: 2n * 96000n + 3n * 192000n };
  const on = { countIn: false, preroll: false, punchIn: true, punchOut: true };
  assert.equal(recordLine(state(on), locators, tempo, RATE, translator('en')), 'Record: punch in (starts at 5.1.1.0), punch out (stops at 6.1.1.0)');
});

test('the parts: the lead in the secondary colour, the options in the primary one', () => {
  const on = { countIn: true, preroll: true, punchIn: false, punchOut: false };
  assert.deepEqual(recordLineParts(state(on), LOCATORS, TEMPO, RATE, translator('en')), { lead: 'Record: ', options: 'count-in 2 bars, pre-roll 1 bar' });
  assert.equal(recordLineParts(state({ countIn: false, preroll: false, punchIn: false, punchOut: false }), LOCATORS, TEMPO, RATE, translator('en')), null);
});

test('the idle sentence, Record\'s tooltip while no option is on', () => {
  assert.equal(recordIdle(translator('en')), WORDS.en.idle);
  assert.equal(recordIdle(translator('zh-Hant')), WORDS['zh-Hant'].idle);
  assert.equal(recordIdle(translator('zh-Hans')), '按下录音：从游标位置立刻开始');
});

test('optionsCount names how many of the four are on, for the collapsed button', () => {
  for (const on of combinations()) {
    const n = [on.countIn, on.preroll, on.punchIn, on.punchOut].filter(Boolean).length;
    assert.equal(optionsCount(state(on)), n, JSON.stringify(on));
  }
  assert.equal(optionsCount(null), 0);
  assert.equal(optionsCount({ cycle: true, click: { enabled: true, gainMilliDb: 0 } }), 0);
});

// Catalog completeness (m5-ui-i18n; UI redesign spec 6.3). tsc enforces the
// key set: zh-Hant.ts and zh-Hans.ts declare `const x: Catalog = {...}`, so a
// missing key or an extra key is a compile error (checked by hand when this
// test was written: deleting 'status.engineConnected' from zhHant gives TS2741, adding
// 'status.extra' gives TS2353). This test adds what types cannot see: no empty
// value, every placeholder of the English message kept, no value identical to
// the English one unless allow-listed, no character of the other script, and
// a pseudo-locale that pads English by at least 40 % and keeps placeholders.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { en, type Catalog } from '../../src/renderer/i18n/en';
import { pseudoCatalog } from '../../src/renderer/i18n/pseudo';
import { zhHans } from '../../src/renderer/i18n/zh-Hans';
import { zhHant } from '../../src/renderer/i18n/zh-Hant';

type Key = keyof Catalog;
const KEYS = Object.keys(en) as Key[];

// Values that are the same in every locale on purpose.
// The click level is a number and dB, the same symbol in every locale (spec 6.2).
const SAME_AS_ENGLISH: ReadonlySet<Key> = new Set<Key>([
  'app.title',
  // About's title, the product's name as the mix-ai dialogs mockup has it (m5c-ui-feedback-window).
  'about.title',
  // A send's menu header "{track} → {bus}", the mockup's arrow in every locale (m5c-ui-sends).
  'send.menu.title',
  'transport.clickLevelValue',
  // The status bar's units, the mockup's in every locale (m5-ui-alignment-chrome).
  'status.sampleRate',
  'status.latencyValue',
  // The saved mark, a bullet (m5b-ui-project).
  'session.unsavedMark',
  // The driver kind's own name (m5c-ui-device-choice).
  'setup.kind.asio',
  // A buffer size's estimated round trip and a list option "<size> · <round trip>", figures and the mockup's separator (m5c-ui-setup-complete).
  'setup.estimate',
  'setup.bufferOption',
  // The agent's transport is the protocol's name, MCP in every locale (the mockup's).
  'agent.transport.mcp',
  // The card's "author · time" and the A/B keys: the mockup's separator and letters in every locale (m5c-ui-plans).
  'plans.meta',
  'plans.keyA',
  'plans.keyB',
  // The DSP load's label and the loudness units: the mockup's, in every locale (m5b-ui-meter).
  'topbar.dsp',
  'strip.loudnessShortTerm',
  'meter.lufs',
  // A triplet grid in the grid field, "1/8T": the DAW notation in every locale (m5c-ui-toolbar-ruler).
  'grid.tripletValue',
]);

// The parameters each function message is called with. Strings are sentinels
// that must come back in every locale; numbers must come back as digits.
const SENTINELS: Partial<Record<Key, Record<string, string | number>>> = {
  // m5c-ui-feedback-window: the folded errors, the removals' counts, Repeat's range and button, the bar's saved words.
  'toast.fold': { count: 7 },
  'toast.planApplied': { count: 7, title: '\u2068Lift\u2069' },
  'toast.planAppliedSteps': { count: 7 },
  'removed.tracks': { count: 7 },
  'removed.clipCount': { count: 7 },
  'removed.laneCount': { count: 7 },
  'removed.clips': { count: 7 },
  'repeat.range': { count: 7, first: 'FIRST', last: 'LAST' },
  'repeat.ok': { count: 7 },
  'repeat.titleClips': { count: 7 },
  'savedBar.lastSaved': { time: 'TIME', count: 7 },
  'savedBar.changesSinceOpen': { count: 7 },
  // m5c-ui-start-projects: the recent list's count and the saved state's change counts.
  'start.count': { count: 7 },
  'saved.lastSaved': { name: 'NAME', time: 'TIME', count: 7 },
  'saved.changesSinceOpen': { name: 'NAME', count: 7 },
  'plans.steps': { count: 7 },
  // m5c-ui-plans: the listening note, the rest of a partial apply, the returned changes and the preview banner.
  'plans.noteSome': { count: 7 },
  'plans.rest': { count: 7, author: 'Zq' },
  'history.returned': { count: 7, author: 'Zq' },
  'banner.preview': { name: 'Zq', count: 5, total: 7 },
  // The history's count (m5c-ui-plans, plans-a).
  'plans.historyCount': { count: 7 },
  'toast.planArrived': { steps: 7 },
  'addTrack.add': { count: 7 },
  'tracklist.count': { tracks: 7, clips: 17 },
  'media.whoUsed': { name: 'NAME', count: 7 },
  'import.title': { count: 7 },
  // m5c-ui-transport: the record options' full names, the line's pieces and the collapsed button.
  'record.toggle.countInName': { bars: 7 },
  'record.toggle.prerollName': { bars: 7 },
  'record.line.countIn': { bars: 7 },
  'record.line.preroll': { bars: 7 },
  'record.optionsCount': { count: 7 },
  'takes.count': { n: 7 },
  'takes.countShort': { n: 7 },
  'takes.opened': { n: 7, take: 5 },
  // m5c-ui-io-names: a column's channel count.
  'io.channels': { count: 7 },
  'takes.openedNone': { n: 7 },
  'takes.openedOn': { track: 'Zq', n: 7, take: 5 },
  'takes.openedOnNone': { track: 'Zq', n: 7 },
  // m5c-ui-clips-automation: the clip menu's head, the drag's words and a lane's point count.
  'clipMenu.count': { count: 7 },
  'drag.bars': { count: 7 },
  'drag.beats': { count: 7 },
  'drag.sixteenths': { count: 7 },
  'automationRows.points': { count: 7 },
  // m5c-ui-channel-inspector: the pending count, and the empty state's counts and length.
  'inspector.summary.pending': { count: 7 },
  'inspector.empty.counts': { tracks: 7, buses: 5 },
  'inspector.empty.lengthValue': { bars: 7, time: '0:32' },
};

// Simplified / Traditional pairs (spec 6.3 and the glossary of 6.5).
const PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['轨', '軌'],
  ['声', '聲'],
  ['发', '發'],
  ['独', '獨'],
  ['静', '靜'],
  ['环', '環'],
  ['设', '設'],
  ['档', '檔'],
  ['录', '錄'],
  ['监', '監'],
  ['检', '檢'],
  ['应', '應'],
];
const SIMPLIFIED_ONLY = PAIRS.map(([s]) => s);
const TRADITIONAL_ONLY = PAIRS.map(([, t]) => t);

const CHINESE: ReadonlyArray<readonly [string, Catalog, readonly string[]]> = [
  ['zh-Hant', zhHant, SIMPLIFIED_ONLY],
  ['zh-Hans', zhHans, TRADITIONAL_ONLY],
];

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}

// What a message renders as for the checks: the template of a string message,
// the output of a function message called with its sentinels.
function rendered(catalog: Catalog, key: Key): string {
  const message = catalog[key] as unknown;
  if (typeof message === 'string') return message;
  if (typeof message !== 'function') throw new Error(`${key}: neither a string nor a function`);
  const params = SENTINELS[key];
  if (!params) throw new Error(`${key} is a function message: add its parameters to SENTINELS`);
  return (message as (p: Record<string, string | number>) => string)(params);
}

test('every catalog has the English key set at runtime too', () => {
  for (const [name, catalog] of [...CHINESE, ['pseudo', pseudoCatalog(en)] as const]) {
    assert.deepEqual(Object.keys(catalog).sort(), [...KEYS].sort(), name);
  }
});

// m5b-ui-meter (acceptance 5): the DSP load, the master's loudness row, the
// Meter tab and its panel. The Chinese terms are provisional until the
// zh-glossary-m5b gate; the tab's label is the mockup's (電平表).
test('the DSP load, the loudness row and the Meter tab have their strings in the three catalogs', () => {
  const keys = ['topbar.dsp', 'topbar.dspLoad', 'topbar.dspPeak', 'strip.loudnessShortTerm', 'tab.meter', 'meter.master', 'meter.momentary04', 'meter.shortTerm3', 'meter.integratedSong', 'meter.lufs', 'meter.peak', 'meter.resetAll', 'meter.masterPeak'];
  for (const [name, catalog] of [['en', en] as const, ...CHINESE]) {
    for (const key of keys) assert.ok(key in catalog, `${name} ${key}`);
  }
  assert.equal(en['topbar.dsp'], 'DSP');
  assert.equal(en['strip.loudnessShortTerm'], 'LUFS-S');
  assert.equal(en['tab.meter'], 'Meter');
  assert.equal((zhHant as Record<string, unknown>)['tab.meter'], '電平表');
  assert.deepEqual(placeholders(en['topbar.dspPeak']), ['percent']);
});

// m5c-ui-transport (acceptance 1, 2 and 4; UI redesign 11.1, the transport's
// decisions of 2026-12-22): the short toggles, their full names, the line's
// pieces and its idle sentence, the collapsed button, the punch tooltips and
// the locator fields, in the three catalogs, in the spec's and the mockup's words.
test('the transport\'s record options, the line and the locator fields have their strings in the three catalogs', () => {
  const keys = [
    'record.toggle.countIn', 'record.toggle.preroll', 'record.toggle.countInName', 'record.toggle.prerollName', 'record.toggle.punchIn', 'record.toggle.punchOut',
    'record.toggle.countInHint', 'record.toggle.prerollHint', 'record.optionsCount',
    'record.line.lead', 'record.line.separator', 'record.line.countIn', 'record.line.preroll', 'record.line.punchIn', 'record.line.punchInAt', 'record.line.punchOut', 'record.line.punchOutAt', 'record.line.idle',
    'transport.positionClick', 'transport.tempoClick', 'transport.leftLocator', 'transport.rightLocator', 'transport.leftLocatorField', 'transport.rightLocatorField', 'transport.locatorInvalid', 'transport.tempoInvalid',
  ];
  for (const [name, catalog] of [['en', en] as const, ...CHINESE]) {
    for (const key of keys) assert.ok(key in catalog, `${name} ${key}`);
  }
  const say = (catalog: Catalog, key: string, params?: Record<string, string | number>): string => {
    const message = (catalog as unknown as Record<string, unknown>)[key];
    if (typeof message === 'function') return (message as (p: unknown) => string)(params);
    return String(message).replace(/\{(\w+)\}/g, (whole, name: string) => (params && name in params ? String(params[name]) : whole));
  };
  // English: short in the bar, the full name as tooltip and accessible name.
  assert.equal(say(en, 'record.toggle.countIn', { bars: 2 }), 'Count 2');
  assert.equal(say(en, 'record.toggle.preroll', { bars: 1 }), 'Pre 1');
  assert.equal(say(en, 'record.toggle.countInName', { bars: 2 }), 'Count-in: 2 bars');
  assert.equal(say(en, 'record.toggle.prerollName', { bars: 1 }), 'Pre-roll: 1 bar');
  // Chinese keeps the mockup's labels.
  assert.equal(say(zhHant, 'record.toggle.countIn', { bars: 2 }), '預備 2');
  assert.equal(say(zhHant, 'record.toggle.preroll', { bars: 1 }), '預捲 1');
  assert.equal(say(zhHans, 'record.toggle.countIn', { bars: 2 }), '预备 2');
  assert.equal(say(zhHans, 'record.toggle.preroll', { bars: 1 }), '预卷 1');
  assert.equal(say(zhHant, 'record.line.lead'), '按下錄音：');
  assert.equal(say(zhHant, 'record.line.idle'), '按下錄音：從游標位置立刻開始');
  assert.equal(say(zhHant, 'record.toggle.punchIn'), '插入錄音起點：到左定位點才開始錄');
  assert.equal(say(zhHant, 'record.toggle.punchOut'), '插入錄音終點：到右定位點停止錄');
  for (const key of ['record.line.punchInAt', 'record.line.punchOutAt']) {
    for (const catalog of [en, zhHant, zhHans]) assert.deepEqual(placeholders(say(catalog, key)), ['position'], key);
  }
});

// m5c-ui-device-choice (acceptance 5): the mockup's words, and the strings of
// the dialog it replaces gone.
test('Studio Setup has its strings in the three catalogs, in the mockup\'s words', () => {
  const words: Record<string, string> = {
    'setup.title': '工作室設定',
    'setup.sub': '音訊',
    'setup.driver': '驅動程式',
    'setup.device': '裝置',
    'setup.output': '輸出裝置',
    'setup.input': '輸入裝置',
    'setup.noInput': '無（只播放，不能錄音）',
    'setup.kind.shared': 'Windows 音訊',
    'setup.kind.exclusive': '獨佔模式',
    'setup.kind.lowLatency': '低延遲模式',
    'setup.hint.asio': '音訊介面原廠驅動程式，延遲最低。錄音建議使用。',
    'setup.state.running': '執行中',
    'setup.state.opening': '正在開啟…',
    'setup.state.failed': '無法開啟',
    'setup.state.none': '沒有裝置',
    'setup.refused.title': '無法開啟「{device}」',
    'setup.details': '詳細資訊',
    'setup.retry': '重試',
    'setup.sampleRate': '取樣率',
    'setup.buffer': '緩衝區大小',
    'setup.roundTrip': '往返延遲',
    'setup.done': '完成',
  };
  for (const [key, text] of Object.entries(words)) {
    assert.equal(zhHant[key as Key], text, key);
    assert.ok(key in en && key in zhHans, key);
  }
  for (const [name, catalog] of [['en', en] as const, ...CHINESE]) {
    for (const gone of ['setup.apply', 'setup.devices', 'setup.type', 'setup.inputs', 'setup.latencyValue', 'setup.srcActive']) assert.ok(!(gone in catalog), `${name} ${gone}`);
  }
});

// m5c-ui-record-path: the record path's words, the mockup's (audio-setup,
// record-path) where 11.1 keeps them, and the Studio Setup name on the cards.
test('the record path\'s cards, monitor menu, notice and latency row have their strings in the three catalogs, in the mockup\'s words', () => {
  const words: Record<string, string> = {
    'record.card.title': '還不能錄音',
    'record.card.studioSetup': '開啟工作室設定',
    'record.card.nothingArmed': '沒有啟用錄音的音軌。',
    'record.card.arm': '啟用「{track}」的錄音',
    'record.card.trackInputTitle': '「{track}」還沒有輸入',
    'record.card.trackInput': '選一個輸入，就會同時啟用錄音。',
    'monitor.menu.off': '關閉',
    'monitor.menu.auto': '自動',
    'monitor.menu.autoHint': '停止和錄音時聽輸入，播放時聽已錄的',
    'monitor.menu.always': '永遠聽輸入',
    'monitor.notice.title': '開始監聽「{track}」',
    'monitor.notice.text': '輸入的聲音會送到輸出。用喇叭收麥克風時可能產生回授（尖銳的嘯叫），建議改用耳機。',
    'monitor.notice.ok': '知道了',
    'monitor.notice.never': '不再提醒',
    'monitor.latency': '監聽延遲',
    'monitor.adjustBuffer': '調整緩衝區',
  };
  for (const [key, text] of Object.entries(words)) {
    assert.equal(zhHant[key as Key], text, key);
    assert.ok(key in en && key in zhHans, key);
  }
  assert.ok(zhHant['record.card.noDevice'].startsWith('沒有執行中的音訊裝置'));
  // The cards name the window Studio Setup, never the report's 音訊設定 or 選擇輸入裝置 (11.1).
  for (const [name, catalog] of CHINESE) {
    for (const key of Object.keys(catalog).filter((k) => k.startsWith('record.card.'))) assert.ok(!/音訊設定|音频设置|選擇輸入裝置/.test(catalog[key as Key] as string), `${name} ${key}`);
  }
  assert.equal(en['record.card.studioSetup'], 'Open Studio Setup');
  assert.match(en['record.card.noInput'], /\{device\}/);
});

// m5c-ui-export: the mockup's own words (UX review, arrange, menu-export).
test('the export dialog and the File items have the accepted Chinese wording', () => {
  const said = { 'export.title': '匯出音訊混音', 'export.name': '檔名', 'export.range': '範圍', 'export.whole': '整個專案', 'export.locators': '左右定位點之間', 'export.format': '格式', 'export.formatFixed': '此版本固定', 'export.saveTo': '儲存到', 'export.go': '匯出', 'export.show': '在檔案總管中顯示', 'menu.renameProject': '重新命名專案…' } as const;
  for (const [key, words] of Object.entries(said)) assert.equal(zhHant[key as keyof typeof said], words, key);
  // The glossary (UI redesign 6.5): a locator is 定位點 in zh-Hant and 定位器 in zh-Hans.
  for (const key of ['export.locators', 'export.noLocators'] as const) {
    assert.match(String(zhHant[key]), /左右定位點/, `zh-Hant ${key}`);
    assert.match(String(zhHans[key]), /左右定位器/, `zh-Hans ${key}`);
  }
});

test('no catalog value is empty', () => {
  for (const [name, catalog] of [['en', en] as const, ...CHINESE]) {
    for (const key of KEYS) assert.notEqual(rendered(catalog, key).trim(), '', `${name} ${key}`);
  }
});

test('every placeholder of the English message is in both Chinese messages', () => {
  for (const key of KEYS) {
    const english = en[key] as unknown;
    for (const [name, catalog] of CHINESE) {
      if (typeof english === 'string') {
        assert.equal(typeof catalog[key], 'string', `${name} ${key}: English is a string`);
        assert.deepEqual(placeholders(catalog[key] as string), placeholders(english), `${name} ${key}`);
      } else {
        const params = SENTINELS[key]!;
        const out = rendered(catalog, key);
        for (const value of Object.values(params)) assert.ok(out.includes(String(value)), `${name} ${key} drops ${value}: ${out}`);
      }
    }
  }
});

test('no Chinese value equals the English one unless allow-listed', () => {
  for (const key of KEYS) {
    for (const [name, catalog] of CHINESE) {
      const same = rendered(catalog, key) === rendered(en, key);
      assert.equal(same, SAME_AS_ENGLISH.has(key), `${name} ${key}: ${same ? 'equals English' : 'allow-listed but differs'}`);
    }
  }
});

test('no catalog uses a character of the other Chinese script', () => {
  for (const [name, catalog, forbidden] of CHINESE) {
    for (const key of KEYS) {
      const text = rendered(catalog, key);
      const found = forbidden.filter((c) => text.includes(c));
      assert.deepEqual(found, [], `${name} ${key}: ${text}`);
    }
  }
});

test('the check itself catches each failure (fixture catalogs)', () => {
  const zhBad: Record<string, unknown> = { ...zhHant, 'status.engineConnected': '', 'strip.gainLabel': '音量', 'plans.details': en['plans.details'], 'status.tracks': '音轨' };
  assert.equal(rendered(zhBad as Catalog, 'status.engineConnected').trim(), '');
  assert.notDeepEqual(placeholders(zhBad['strip.gainLabel'] as string), placeholders(en['strip.gainLabel']));
  assert.equal(rendered(zhBad as Catalog, 'plans.details'), rendered(en, 'plans.details'));
  assert.ok(SIMPLIFIED_ONLY.some((c) => (zhBad['status.tracks'] as string).includes(c)));
});

test('the pseudo-locale pads every English string by at least 40 % and keeps its placeholders', () => {
  const pseudo = pseudoCatalog(en);
  for (const key of KEYS) {
    const english = rendered(en, key);
    const padded = rendered(pseudo, key);
    assert.ok(padded.length >= Math.ceil(english.length * 1.4), `${key}: ${JSON.stringify(padded)} vs ${JSON.stringify(english)}`);
    assert.deepEqual(placeholders(padded), placeholders(english), key);
    if (typeof en[key] !== 'string') {
      for (const value of Object.values(SENTINELS[key]!)) assert.ok(padded.includes(String(value)), key);
    }
  }
});

test('the locator, cycle and metronome words are in every catalog (m5-ui-loop-click)', () => {
  const keys = [
    'transport.cycle',
    'transport.metronome',
    'transport.click',
    'transport.clickLevel',
    'transport.locators',
    'transport.toLeftLocator',
    'transport.toRightLocator',
    'transport.setLeftLocator',
    'transport.setRightLocator',
    'transport.noDeviceCycle',
    'transport.noDeviceClick',
  ] as const;
  for (const key of keys) {
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
  // The glossary (UI redesign 6.5): cycle, locator, metronome.
  assert.equal((zhHant as Record<string, unknown>)['transport.cycle'], '循環');
  assert.equal(zhHans['transport.cycle'], '循环');
  assert.equal((zhHant as Record<string, unknown>)['transport.metronome'], '節拍器');
  assert.equal(zhHans['transport.metronome'], '节拍器');
  assert.match(String(zhHant['transport.toLeftLocator']), /左定位點/);
  assert.match(String(zhHans['transport.toLeftLocator']), /左定位器/);
  // The level reads in dB in every locale.
  for (const catalog of [en, zhHant, zhHans]) assert.equal(catalog['transport.clickLevelValue'], '{db} dB');
});

test('the toolbar and info line words are in every catalog, the mockup\'s in en and zh-TW (m5-ui-port-toolbar)', () => {
  const keys = ['snap.typeGrid', 'toolbar.autoScrollTitle', 'info.volume'] as const;
  for (const key of keys) {
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
  // The mockup's L() and its ZH table: Snap, Grid, the grid types, the info line's labels.
  const mockup: Array<[Key, string, string]> = [
    ['snap.toggle', 'Snap', '貼齊'],
    ['snap.typeGrid', 'Grid', '格線'],
    ['grid.adapt', 'Adapt to Zoom', '依縮放調整'],
    ['info.start', 'Start', '起點'],
    ['info.end', 'End', '終點'],
    ['info.length', 'Length', '長度'],
    ['info.offset', 'Offset', '偏移'],
    ['info.volume', 'Volume', '音量'],
  ];
  for (const [key, english, traditional] of mockup) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], traditional, key);
  }
  // The key is added by tipWithKey from the preset (UI redesign 3.6), never written in the string.
  assert.equal(en['toolbar.autoScrollTitle'], 'Auto-Scroll');
  // The old toolbar's words are gone: no Delete clip button, the gain field is the volume field.
  for (const gone of ['timeline.deleteClip', 'timeline.mediaPool', 'info.gain']) assert.ok(!(gone in en), gone);
});

// m5-ui-port-cleanup (acceptance 2): no catalog string is left that only the
// markup before the port used. Every key of en.ts is named by the renderer: as
// a quoted literal (a t('key') call, or a key table such as GRID_LABELS), or
// through one of the dynamic prefixes below, each of which a renderer source
// builds with a template (`zone.${zone}`).
const DYNAMIC_PREFIXES = ['zone.', 'planStatus.', 'diff.kind.', 'actionReason.', 'agent.tool.', 'command.', 'start.reason.', 'start.refused.'] as const;

test('every key of en.ts is used by the renderer', () => {
  const renderer = path.resolve(__dirname, '..', '..', '..', 'src', 'renderer');
  const catalogs = new Set(['en.ts', 'zh-Hant.ts', 'zh-Hans.ts'].map((name) => path.join(renderer, 'i18n', name)));
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.tsx?$/.test(entry.name) && !catalogs.has(full) ? [full] : [];
    });
  const text = walk(renderer)
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');
  for (const prefix of DYNAMIC_PREFIXES) assert.ok(text.includes(`t(\`${prefix}\${`), `a renderer source builds ${prefix}<name>`);
  const quoted = (key: string) => text.includes(`'${key}'`) || text.includes(`"${key}"`) || text.includes(`\`${key}\``);
  const unused = KEYS.filter((key) => !quoted(key) && !DYNAMIC_PREFIXES.some((prefix) => key.startsWith(prefix)));
  assert.ok(KEYS.length > 300, `${KEYS.length} keys`);
  assert.deepEqual(unused, [], 'catalog keys no renderer source names: delete them from every catalog');
});

// The Plans tab names the other side once (the review of 2026-12-28; UI
// redesign 11.1, "Words"): "AI assistant" / "AI 助手" in its heading, its
// composer, its empty agent row and the refusals the composer shows, never
// "agent" / "代理" / "智能体" beside it.
test('the Plans tab says AI assistant / AI 助手, never agent / 代理 / 智能体', () => {
  const keys = ['connect.title', 'connect.body', 'composer.placeholderNone', 'composer.label', 'composer.noAgent', 'composer.requests', 'agent.none', 'error.agent_busy', 'error.agent_not_connected'] as const;
  for (const key of keys) {
    assert.match(en[key] as string, /AI assistant/, `en ${key}`);
    assert.doesNotMatch(en[key] as string, /\bagents?\b/i, `en ${key}`);
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.match(catalog[key] as string, /AI 助手/, `${name} ${key}`);
      assert.doesNotMatch(catalog[key] as string, /代理|智能体/, `${name} ${key}`);
    }
  }
});

test("the agent row's words and the titled toast are in every catalog, the mockup's in en and zh-TW (m5b-ui-plan-metadata)", () => {
  const keys = ['agent.connected', 'agent.disconnected', 'agent.idle', 'agent.none', 'agent.tool.other', 'agent.tool.submit_plan', 'toast.planArrivedTitled'] as const;
  for (const key of keys) {
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
  assert.equal(en['agent.transport.mcp'], 'MCP');
  assert.equal(en['agent.none'], 'No AI assistant connected');
  // The mockup's "connected · idle" and its zh-TW words.
  assert.equal(`${en['agent.connected']} · ${en['agent.idle']}`, 'connected · idle');
  assert.equal(`${zhHant['agent.connected']} · ${zhHant['agent.idle']}`, '已連線 · 閒置');
  assert.equal(zhHans['agent.connected'], '已连接');
  for (const catalog of [en, zhHant, zhHans]) {
    assert.deepEqual(placeholders(catalog['toast.planArrivedTitled'] as string), ['title']);
  }
});

// m5c-ui-plans (UI redesign 11.1, "AI plans"): the Plans tab speaks plans-a's
// words. No string of the tab says Approve, Merge, Proposal or Main, in any
// catalog; the card's states, buttons and connect block are plans-a's.
const PLANS_PREFIXES = ['plans.', 'planStatus.', 'history.', 'connect.', 'banner.'] as const;
const OLD_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['en', /\b(approve|approved|merge|proposal|main)\b/i],
  ['zh-Hant', /核准|合併|提案|主線/],
  ['zh-Hans', /批准|合并|提案|主线/],
];

test('the Plans strings no longer say Approve, Merge, Proposal or Main (m5c-ui-plans)', () => {
  const keys = KEYS.filter((key) => PLANS_PREFIXES.some((prefix) => key.startsWith(prefix)));
  assert.ok(keys.length > 60, `${keys.length} keys`);
  for (const [[name, words], catalog] of OLD_WORDS.map((w, i) => [w, [en, zhHant, zhHans][i]!] as const)) {
    for (const key of keys) {
      const text = rendered(catalog, key);
      assert.doesNotMatch(text, words, `${name} ${key}: ${text}`);
    }
  }
});

// m5c-ui-plans, the landing review of 2026-12-25 (UI redesign 4.3): the words
// drawn around the card are the card's. The status bar's side, the top bar's
// chip, the agent row's last action and the audition refusal say original,
// changed, project, plan and apply, never approve, merge, proposal or main,
// in any catalog.
const AROUND_THE_CARD = (key: Key): boolean =>
  key.startsWith('status.hear') || key.startsWith('chip.') || key.startsWith('agent.tool.') || key === 'error.audition_budget_exceeded';
const OLD_WORD_FORMS: ReadonlyArray<readonly [string, Catalog, RegExp]> = [
  ['en', en, /\b(approv\w*|merg\w*|proposal\w*|main)\b/i],
  ['zh-Hant', zhHant, /核准|批准|合併|提案|主線|\bmain\b/i],
  ['zh-Hans', zhHans, /批准|核准|合并|提案|主线|\bmain\b/i],
];

test('the status bar, the chip and the agent row never say approve, merge, proposal or main (m5c-ui-plans)', () => {
  const keys = KEYS.filter(AROUND_THE_CARD);
  for (const key of ['status.hearMain', 'status.hearProposal', 'chip.main', 'chip.mainTitle', 'agent.tool.approve_plan', 'agent.tool.propose_plan', 'agent.tool.merge_proposal', 'agent.tool.discard_proposal', 'agent.tool.audition_plan'] as const) {
    assert.ok(keys.includes(key), key);
  }
  for (const [name, catalog, words] of OLD_WORD_FORMS) {
    for (const key of keys) {
      const message = catalog[key] as unknown;
      const text = typeof message === 'string' ? message : rendered(catalog, key);
      assert.doesNotMatch(text, words, `${name} ${key}: ${text}`);
    }
  }
  // The card's own words: A is the original, B the changed version; the chip says "now", in a word
  // no wider than the mockup's "main" (the top bar's budget at 1361 px; e2e shell-layout measures it).
  assert.equal(en['status.hearMain'], en['plans.sideA'].toLowerCase());
  assert.equal(en['status.hearProposal'], en['plans.sideB'].toLowerCase());
  assert.equal(zhHant['status.hearMain'], zhHant['plans.sideA']);
  assert.equal(zhHant['status.hearProposal'], zhHant['plans.sideB']);
  assert.equal(en['chip.main'], 'Now');
  assert.equal((zhHant as Record<string, unknown>)['chip.main'], '目前');
  assert.equal(zhHans['chip.main'], '当前');
});

test("the card's states, buttons and connect block are plans-a's words in en and zh-TW (m5c-ui-plans)", () => {
  const words: Array<[Key, string, string]> = [
    ['planStatus.waiting', 'Waiting for you', '待你決定'],
    ['planStatus.listening', 'Listening', '試聽中'],
    ['planStatus.needsUpdate', 'Needs update', '需要更新'],
    ['planStatus.applied', 'Applied', '已套用'],
    ['planStatus.rejected', 'Rejected', '已拒絕'],
    ['planStatus.undone', 'Undone', '已還原'],
    ['plans.history', 'History', '紀錄'],
    ['plans.rejectAsk', 'Reject…', '拒絕…'],
    ['plans.undo', 'Undo this plan', '還原這份計畫'],
    ['connect.copy', 'Copy connection settings', '複製連線設定'],
    ['plans.stopListening', 'Stop listening', '停止試聽'],
  ];
  for (const [key, english, hant] of words) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], hant, key);
    assert.equal(typeof zhHans[key], 'string', key);
  }
  assert.equal(rendered(zhHant, 'plans.rest').includes('Zq'), true);
});

// m6a-ui-tools (UI redesign 3.2, 6.5): the four tools in the glossary's words
// (選取 / 範圍 / 分割 / 黏合 / 擦除 / 縮放 / 靜音 / 繪製 / 播放), the range
// operations and the mute commands, and the Play tool's reason without a
// device, in the three catalogs.
test('the words of the Range Selection, Zoom, Mute and Play tools, the range operations and clip mute are in every catalog (m6a-ui-tools)', () => {
  const words: Array<[Key, string, string, string]> = [
    ['tool.range', 'Range Selection', '範圍', '范围'],
    ['tool.zoom', 'Zoom', '縮放', '缩放'],
    ['tool.mute', 'Mute', '靜音', '静音'],
    ['tool.play', 'Play', '播放', '播放'],
    ['command.edit.splitRange', 'Split Range', '分割範圍', '拆分范围'],
    ['command.edit.crop', 'Crop', '裁切', '裁剪'],
    ['command.edit.deleteTime', 'Delete Time', '刪除時間', '删除时间'],
    ['command.edit.cutTime', 'Cut Time', '剪下時間', '剪切时间'],
    ['command.edit.insertSilence', 'Insert Silence', '插入靜音', '插入静音'],
    ['command.edit.muteClips', 'Mute', '靜音', '静音'],
    ['command.edit.unmuteClips', 'Unmute', '取消靜音', '取消静音'],
    ['command.edit.toggleMuteClips', 'Toggle Mute', '切換靜音', '切换静音'],
  ];
  for (const [key, english, traditional, simplified] of words) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], traditional, key);
    assert.equal(zhHans[key], simplified, key);
  }
  const keys: Key[] = [
    'command.tool.range',
    'command.tool.zoom',
    'command.tool.mute',
    'command.tool.play',
    'command.tool.previous',
    'command.tool.next',
    'tool.playNoDevice',
  ];
  for (const [name, catalog] of [['en', en] as const, ['zh-Hant', zhHant] as const, ['zh-Hans', zhHans] as const]) {
    for (const key of keys) assert.ok(typeof catalog[key] === 'string' && (catalog[key] as string).length > 0, `${name} ${key}`);
  }
  // The Play tool's tooltip without a device names the reason, as the transport's does.
  assert.match(en['tool.playNoDevice'], /audio device/);
  assert.match(zhHant['tool.playNoDevice'], /音訊裝置/);
  assert.match(zhHans['tool.playNoDevice'], /音频设备/);
});

test('the words of glue, erase, the snap types, the repeat dialog and the info line\'s editing are in every catalog (m5b-ui-edit-more)', () => {
  const words: Array<[Key, string, string, string]> = [
    ['tool.glue', 'Glue', '黏合', '粘合'],
    ['tool.erase', 'Erase', '擦除', '擦除'],
    ['snap.type', 'Snap type', '貼齊類型', '吸附类型'],
    ['snap.typeGridRelative', 'Grid Relative', '相對格線', '相对网格'],
    ['snap.typeEvents', 'Events', '事件', '事件'],
    ['snap.typeCursor', 'Magnetic Cursor', '磁性游標', '磁性光标'],
    ['repeat.title', 'Repeat', '重複', '重复'],
    ['repeat.confirm', 'Repeat', '重複', '重复'],
  ];
  for (const [key, english, traditional, simplified] of words) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], traditional, key);
    assert.equal(zhHans[key], simplified, key);
  }
  const keys: Key[] = [
    'repeat.count',
    'info.editHint',
    'glue.refused.no_next',
    'glue.refused.gap',
    'glue.refused.other_media',
    'glue.refused.source_not_continuous',
    'glue.refused.other_track',
    'glue.refused.selection',
  ];
  for (const key of keys) {
    assert.equal(typeof en[key], 'string', key);
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
  // The snap field's word for Grid stays the mockup's.
  assert.equal((zhHant as Record<string, unknown>)['snap.typeGrid'], '格線');
});

// m5b-ui-media: the Media tab replaced the Pool, so the pool.* strings are
// gone and every media.* string is in the three catalogs, translated, with
// the mockup's tab label in en and zh-TW.
test('the Media tab and import words are in every catalog and the Pool\'s are gone (m5b-ui-media)', () => {
  const keys = Object.keys(en).filter((key) => key.startsWith('media.')) as Key[];
  for (const key of [
    'media.tab', 'media.search', 'media.import', 'media.remove', 'media.whoUsed', 'media.dropTitle', 'media.noMatch',
    'media.colName', 'media.colLength', 'media.colChannels', 'media.colUses',
    'media.open', 'media.menu', 'media.rename', 'media.importing', 'media.failed.other', 'media.refusedFormats',
  ]) assert.ok(keys.includes(key as Key), key);
  const same = new Set<string>();
  for (const key of keys) {
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.ok(['string', 'function'].includes(typeof catalog[key]), `${name} ${key}`);
      if (!same.has(key)) assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
  assert.equal(en['media.tab'], 'Media');
  assert.equal((zhHant as Record<string, unknown>)['media.tab'], '媒體');
  for (const catalog of [en, zhHant, zhHans]) {
    assert.ok(!Object.keys(catalog).some((key) => key.startsWith('pool.')), 'no pool.* key');
    assert.match(String(catalog['media.failed.other']), /\{name\}/);
    assert.match(String(catalog['media.refusedFormats']), /\{name\}/);
  }
});

// m5b-ui-fades: the info line's two fade labels are the mockup's in en and
// zh-TW (mockup.html: 'Fade In', 'Fade Out', 淡入, 淡出; glossary 6.5 gives
// the same two words in zh-Hans), and a clip.set_fade step has its words in
// the three catalogs, translated, with the clip and the lengths as placeholders.
test('the fade fields and the fade step words are in every catalog, the mockup\'s in en and zh-TW (m5b-ui-fades)', () => {
  const words: Array<[Key, string, string, string]> = [
    ['info.fadeIn', 'Fade In', '淡入', '淡入'],
    ['info.fadeOut', 'Fade Out', '淡出', '淡出'],
  ];
  for (const [key, english, traditional, simplified] of words) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], traditional, key);
    assert.equal(zhHans[key], simplified, key);
  }
  const steps: Array<[Key, string[]]> = [
    ['step.setFadeIn', ['clip', 'length']],
    ['step.setFadeOut', ['clip', 'length']],
    ['step.setFades', ['clip', 'fadeIn', 'fadeOut']],
    ['step.removeFadeIn', ['clip']],
    ['step.removeFadeOut', ['clip']],
    ['step.removeFades', ['clip']],
    ['step.setFadeInRemoveOut', ['clip', 'length']],
    ['step.removeFadeInSetOut', ['clip', 'length']],
  ];
  for (const [key, placeholders] of steps) {
    for (const [name, catalog] of [['en', en], ['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      for (const p of placeholders) assert.ok(String(catalog[key]).includes(`{${p}}`), `${name} ${key} has {${p}}`);
      if (name !== 'en') assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
  }
});

test("the marker track's words and the marker step words are in every catalog, the mockup's in en and zh-TW (m5b-ui-markers)", () => {
  // The marker head's label: the mockup's L('Markers'), and the glossary's 标记 (UI redesign 6.5).
  assert.equal(en['markers.label'], 'Markers');
  assert.equal((zhHant as Record<string, unknown>)['markers.label'], '標記');
  assert.equal(zhHans['markers.label'], '标记');
  const keys: Array<[Key, string[]]> = [
    ['markers.rename', ['marker']],
    ['step.addMarker', ['name', 'time']],
    ['step.addMarkerUnnamed', ['time']],
    ['step.addCycleMarker', ['name', 'time', 'end']],
    ['step.addCycleMarkerUnnamed', ['time', 'end']],
    ['step.moveMarker', ['marker', 'time']],
    ['step.resizeMarker', ['marker', 'time', 'end']],
    ['step.renameMarker', ['marker', 'name']],
    ['step.removeMarker', ['marker']],
    ['step.aMarker', []],
    ['step.markerNamed', ['name']],
    ['step.positionMarker', ['number']],
    ['step.positionMarkerNamed', ['number', 'name']],
    ['step.cycleMarker', ['number']],
    ['step.cycleMarkerNamed', ['number', 'name']],
  ];
  for (const [key, placeholders] of keys) {
    for (const [name, catalog] of [['en', en], ['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.equal(typeof catalog[key], 'string', `${name} ${key}`);
      for (const p of placeholders) assert.ok(String(catalog[key]).includes(`{${p}}`), `${name} ${key} has {${p}}`);
      if (name !== 'en') assert.notEqual(catalog[key], en[key], `${name} ${key} is translated`);
    }
    // Each wording names the marker in the glossary's word, unless its {marker} does.
    if (placeholders.includes('marker')) continue;
    assert.ok(String(zhHant[key]).includes('標記'), `zh-Hant ${key}`);
    assert.ok(String(zhHans[key]).includes('标记'), `zh-Hans ${key}`);
  }
});

test('the take lanes\' words are in every catalog, takes-a\'s in zh-Hant and the glossary\'s in all three (m6b-ui-take-lanes)', () => {
  const words: Array<[Key, string, string, string]> = [
    ['takes.use', 'Use', '選用', '选用'],
    ['takes.used', 'Used', '已選用', '已选用'],
    ['takes.keep', 'Keep chosen', '只保留選用的', '只保留选用的'],
    ['takes.toTracks', 'Takes to tracks', '拆成音軌', '拆成音轨'],
    ['takes.take', 'Take {n}', '第 {n} 次', '第 {n} 次'],
    ['takes.menuTitle', 'Which take to use', '這一段要用哪一次', '这一段要用哪一次'],
    ['takes.showLanes', 'Show take lanes', '顯示分次軌', '显示分次轨'],
  ];
  for (const [key, english, traditional, simplified] of words) {
    assert.equal(en[key], english, key);
    assert.equal(zhHant[key], traditional, key);
    assert.equal(zhHans[key], simplified, key);
  }
  assert.equal(en['takes.count']({ n: 1 }), '1 take');
  assert.equal(en['takes.count']({ n: 4 }), '4 takes');
  assert.equal(zhHant['takes.count']({ n: 4 }), '4 次');
  assert.equal(zhHans['takes.count']({ n: 4 }), '4 次');
  // The header's button shows takes-a's "N 次" in Chinese and the number alone
  // in English, so the header keeps its meter (UI redesign 3.5); its accessible
  // name is takes.count.
  assert.equal(en['takes.countShort']({ n: 4 }), '4');
  assert.equal(zhHant['takes.countShort']({ n: 4 }), '4 次');
  assert.equal(zhHans['takes.countShort']({ n: 4 }), '4 次');
  // The message when the lanes open by themselves: takes-a's status line in
  // zh-Hant, word for word, and the track's name first when several open.
  assert.equal(zhHant['takes.opened']({ n: 4, take: 4 }), '循環錄了 4 次，目前聽到第 4 次');
  assert.equal(zhHans['takes.opened']({ n: 4, take: 4 }), '循环录了 4 次，目前听到第 4 次');
  assert.equal(en['takes.opened']({ n: 4, take: 4 }), 'Loop recorded 4 takes; take 4 is heard');
  assert.equal(en['takes.openedNone']({ n: 4 }), 'Loop recorded 4 takes; none is heard');
  assert.equal(zhHant['takes.openedNone']({ n: 4 }), '循環錄了 4 次，目前沒有選用任何一次');
  assert.equal(zhHant['takes.openedOn']({ track: 'Vox', n: 4, take: 2 }), 'Vox：循環錄了 4 次，目前聽到第 2 次');
  assert.equal(en['takes.openedOn']({ track: 'Vox', n: 4, take: 2 }), 'Vox: loop recorded 4 takes; take 2 is heard');
  const keys: Key[] = ['takes.toggle', 'takes.trackName', 'command.take.previous', 'command.take.next', 'glue.refused.other_lane'];
  for (const [name, catalog] of [['en', en] as const, ['zh-Hant', zhHant] as const, ['zh-Hans', zhHans] as const]) {
    for (const key of keys) assert.ok(typeof catalog[key] === 'string' && (catalog[key] as string).length > 0, `${name} ${key}`);
  }
});

// m5c-ui-io-names: the port columns', the input picker's and the slot's words,
// the mockup's (audio-setup, audio-setup-a and track-io) where 11.1 keeps
// them, and the window's name, Studio Setup, for the menu's last item.
test('the names, pairs and levels have their strings in the three catalogs, in the mockup\'s words', () => {
  const words: Record<string, string> = {
    'io.in': '輸入 {n}',
    'io.inPair': '立體聲輸入 {first}/{second}',
    'io.out': '輸出 {n}',
    'io.outPair': '立體聲輸出 {first}/{second}',
    'io.left': '{name} 左',
    'io.right': '{name} 右',
    'io.inputs': '輸入',
    'io.outputs': '輸出',
    'io.live': '即時音量',
    'io.kept': '名稱只存在這台電腦',
    'io.noInput': '沒有開啟輸入裝置，所以不能錄音。',
    'io.noInputHint': '在上方的「輸入裝置」選一個。',
    'io.nameOf': '輸入 {n} 的名稱',
    'io.nameOfOut': '輸出 {n} 的名稱',
    'io.link': '把 {first} 和 {second} 配成立體聲',
    'io.linkTitle': '配成立體聲',
    'io.unlink': '{pair} 立體聲配對',
    'io.unlinkTitle': '立體聲：按一下拆成兩個單聲道',
    'io.test': '測試',
    'io.main': '主輸出',
    'io.menuHead': '{device} 的輸入',
    'io.studioSetup': '工作室設定…',
    'io.studioSetupHint': '改名稱、配立體聲',
    'io.unset': '尚未開啟輸入裝置',
    'io.setTo': '音軌原本設定的是「{input}」',
    'io.slotIn': '入',
    'io.slotOut': '出',
  };
  for (const [key, text] of Object.entries(words)) {
    assert.equal(zhHant[key as Key], text, key);
    assert.ok(key in en && key in zhHans, key);
  }
  assert.equal((zhHant['io.channels'] as (p: { count: number }) => string)({ count: 6 }), '6 個聲道');
  assert.equal((en['io.channels'] as (p: { count: number }) => string)({ count: 1 }), '1 channel');
  assert.equal((en['io.channels'] as (p: { count: number }) => string)({ count: 6 }), '6 channels');
  for (const key of ['io.setMain', 'io.recordingReason', 'io.slotNoDevice']) assert.ok(key in en && key in zhHant && key in zhHans, key);
  // The menu names the window Studio Setup, never the mockup's 音訊設定 (11.1).
  for (const [name, catalog] of CHINESE) for (const key of Object.keys(catalog).filter((k) => k.startsWith('io.'))) assert.ok(!/音訊設定|音频设置/.test(catalog[key as Key] as string), `${name} ${key}`);
  assert.equal(en['io.studioSetup'], 'Studio Setup…');
  assert.equal(en['io.left'], '{name} L');
  assert.equal(en['io.right'], '{name} R');
});

// m5c-ui-media-meter (UI redesign 11.1): the Media tab's footer, filter and
// drop zone, the import options, the failure sentences per code, the Meter
// tab's loudness column and options, the DSP panel and the three new key
// commands, in the three catalogs and translated; the rate column is gone and
// no failure sentence shows the engine's code.
test('the Media and Meter tabs\' and the DSP panel\'s words are in every catalog (m5c-ui-media-meter)', () => {
  const keys = [
    'media.importFiles', 'media.filterAll', 'media.filterUnused', 'media.colWaveform', 'media.unused', 'media.monoBadge', 'media.stereoBadge',
    'media.selectFile', 'media.whoUsed', 'media.whoUnused', 'media.insert', 'media.renameAction', 'media.dropTitle', 'media.dropBody', 'media.dropRate',
    'media.failed.unsupported_media', 'media.failed.decode_failed', 'media.failed.too_large', 'media.failed.not_found', 'media.failed.io_error',
    'media.failed.cancelled', 'media.failed.other', 'media.refusedFormats', 'media.placeFailedFiles', 'media.listAnd',
    'import.title', 'import.list', 'import.track', 'import.trackReason', 'import.tracks', 'import.hint', 'import.remember', 'import.cancel', 'import.confirm',
    'meter.head', 'meter.options', 'meter.shortTerm3', 'meter.momentary04', 'meter.integratedSong', 'meter.target', 'meter.targetLabel',
    'meter.target14', 'meter.target16', 'meter.target23', 'meter.resetOnPlay', 'meter.resetAll', 'meter.deltaOver', 'meter.deltaAt', 'meter.deltaUnder',
    'meter.holdHead', 'meter.holdTimed', 'meter.holdReset', 'meter.targetHead',
    'dsp.head', 'dsp.average', 'dsp.peak', 'dsp.dropouts', 'dsp.dropoutCount', 'dsp.device', 'dsp.settings',
    'command.media.insert', 'command.media.rename', 'command.media.import',
  ] as const;
  for (const key of keys) {
    assert.ok(['string', 'function'].includes(typeof (en as Record<string, unknown>)[key]), key);
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      const value = (catalog as Record<string, unknown>)[key];
      assert.ok(['string', 'function'].includes(typeof value), `${name} ${key}`);
      assert.notEqual(value, (en as Record<string, unknown>)[key], `${name} ${key} is translated`);
    }
  }
  for (const catalog of [en, zhHant, zhHans] as Array<Record<string, unknown>>) {
    assert.ok(!('media.colRate' in catalog) && !('media.rate' in catalog), 'the rate column is gone');
    for (const key of Object.keys(catalog).filter((k) => k.startsWith('media.failed.'))) assert.doesNotMatch(String(catalog[key]), /\{code\}/, key);
  }
  // The mockup's words in zh-TW.
  assert.equal((zhHant as Record<string, unknown>)['media.unused'], '未用');
  assert.equal((zhHant as Record<string, unknown>)['media.monoBadge'], '單');
  assert.equal((zhHant as Record<string, unknown>)['media.stereoBadge'], '立');
  assert.equal((zhHant as Record<string, unknown>)['dsp.head'], '音訊處理負載');
  assert.equal((zhHant as Record<string, unknown>)['meter.resetOnPlay'], '開始播放時自動重設');
});

// m5c-ui-inserts (UI redesign 11.1, "Inserts and the plugin picker", D5): the
// picker and the slots say "Allow" (允許 / 允许) everywhere; "Approve" (核准)
// is the plans' word and appears under no picker.* or inserts.* key. The words
// of inserts-a and inserts-states are the mockup's in zh-Hant.
test('the picker and the slots say Allow, never Approve, in every catalog (m5c-ui-inserts)', () => {
  const catalogs: ReadonlyArray<readonly [string, Catalog]> = [['en', en], ['zh-Hant', zhHant], ['zh-Hans', zhHans]];
  for (const [name, catalog] of catalogs) {
    for (const key of Object.keys(catalog).filter((k) => k.startsWith('picker.') || k.startsWith('inserts.'))) {
      const value = catalog[key as Key];
      const text = typeof value === 'function' ? (value as (p: Record<string, number>) => string)({ count: 2, n: 2 }) : value;
      assert.ok(!/Approve|approve|核准|批准/.test(text), `${name} ${key}: ${text}`);
    }
  }
  assert.equal(en['picker.allowInsert'], 'Allow and insert');
  assert.equal(zhHant['picker.allowInsert'], '允許並插入');
  assert.equal(zhHans['picker.allowInsert'], '允许并插入');
  const words: Readonly<Record<string, string>> = {
    'picker.recent': '最近使用',
    'picker.all': '全部外掛',
    'picker.need': '第一次使用，需要你允許',
    'picker.keySelect': '選擇',
    'picker.keyInsert': '插入並開啟編輯器',
    'picker.keyClose': '關閉',
    'picker.reading': '正在讀取這台電腦的外掛清單…',
    'picker.noneTitle': '找不到任何外掛',
    'picker.retry': '再試一次',
    'picker.back': '回到清單',
    'inserts.menu.openEditor': '開啟編輯器',
    'inserts.menu.editorHint': '雙擊',
    'inserts.menu.bypass': '旁通',
    'inserts.menu.bypassHint': '點圓點',
    'inserts.menu.replace': '更換外掛…',
    'inserts.menu.remove': '移除',
    'inserts.menu.another': '改用別的外掛…',
    'inserts.menu.removeSlot': '移除這一格',
    'inserts.word.missing': '找不到',
  };
  for (const [key, text] of Object.entries(words)) {
    assert.equal(zhHant[key as Key], text, key);
    assert.ok(key in en && key in zhHans, key);
  }
});

// m5c-ui-channel-inspector (UI redesign 11.1 "The Channel zone and the
// Inspector"): the summaries, the hints, the empty state and the Channel
// zone's empty slots, inspector-a's and channel-a's words in zh-TW.
test('the Inspector\'s summaries and empty state and the Channel zone\'s slots are in every catalog, the mockups\' words in zh-TW (m5c-ui-channel-inspector)', () => {
  const keys = [
    'inspector.summary.none', 'inspector.summary.pending', 'inspector.inserts.hint', 'inspector.sends.hint',
    'inspector.empty.title', 'inspector.empty.sentence', 'inspector.empty.project', 'inspector.empty.tracks', 'inspector.empty.length',
    'inspector.empty.tempo', 'inspector.empty.rate', 'inspector.empty.counts', 'inspector.empty.lengthValue', 'inspector.empty.addTrack',
    'inspector.empty.muteSolo', 'inspector.empty.recordEnable', 'inspector.empty.keyCommands', 'inspector.empty.helpMenu',
    'channel.addInsert', 'channel.addSend',
  ] as const;
  for (const key of keys) {
    assert.ok(['string', 'function'].includes(typeof (en as Record<string, unknown>)[key]), key);
    for (const [name, catalog] of [['zh-Hant', zhHant], ['zh-Hans', zhHans]] as const) {
      assert.ok(['string', 'function'].includes(typeof (catalog as Record<string, unknown>)[key]), `${name} ${key}`);
      assert.notEqual(rendered(catalog, key), rendered(en, key), `${name} ${key} is translated`);
    }
  }
  const zh = (key: Key) => rendered(zhHant, key);
  // inspector-a's words (arrange/mockup.html, #inspA, #inspB, #inspEmpty).
  assert.equal(zh('inspector.summary.none'), '沒有');
  assert.equal(zhHant['inspector.summary.pending']({ count: 1 }), '1 個待審核');
  assert.equal(zh('inspector.inserts.hint'), '還沒有插入效果。');
  assert.equal(zh('inspector.sends.hint'), '還沒有傳送。');
  assert.equal(zh('inspector.empty.title'), '沒有選取音軌');
  assert.equal(zh('inspector.empty.sentence'), '點一條音軌，這裡會顯示它的音量、路由、效果與記事。');
  assert.deepEqual(['project', 'tracks', 'length', 'tempo', 'rate'].map((k) => zh(`inspector.empty.${k}` as Key)), ['專案', '音軌', '長度', '速度', '取樣率']);
  assert.equal(zhHant['inspector.empty.counts']({ tracks: 7, buses: 1 }), '7 條 · 1 個匯流排');
  assert.equal(zhHant['inspector.empty.lengthValue']({ bars: 16, time: '0:32' }), '16 小節 · 0:32');
  assert.equal(zh('inspector.empty.addTrack'), '新增音軌');
  assert.deepEqual(['muteSolo', 'recordEnable', 'keyCommands', 'helpMenu'].map((k) => zh(`inspector.empty.${k}` as Key)), ['靜音 / 獨奏', '錄音待命', '按鍵指令一覽', '說明選單']);
  // channel-a's empty slots.
  assert.equal(zh('channel.addInsert'), '＋ 插入效果');
  assert.equal(zh('channel.addSend'), '＋ 傳送');
  // English plurals: a count never says "1 tracks".
  assert.equal(en['inspector.empty.counts']({ tracks: 1, buses: 1 }), '1 track · 1 bus');
  assert.equal(en['inspector.empty.counts']({ tracks: 7, buses: 0 }), '7 tracks · 0 buses');
  assert.equal(en['inspector.empty.lengthValue']({ bars: 1, time: '0:02' }), '1 bar · 0:02');
  // The foot's Track tab is gone with the foot (6A).
  assert.ok(!('tab.track' in en), 'tab.track is gone');
});

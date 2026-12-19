// What a lane header's title says of its target's precision (m6a-precision,
// m6a-ui-automation; protocol-plugins-v0.md, "Automation precision"): gain,
// pan and level as features.automation.precision.builtin says; a slot by the
// sampleAccurateParameters its own instance reports in engine.status, block
// accurate without an instance; the name alone on an engine that does not say.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { translator } from '../../src/renderer/i18n/t';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { accurateSlots, laneName, laneTitle, precisionOf } from '../../src/renderer/timeline/lane-precision';

const FULL = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures', 'capabilities-full.json'), 'utf8')) as Capabilities;
const status = (sampleAccurateParameters: unknown) =>
  parseEngineStatus({ device: null, plugins: [{ slotId: 'slt_1', trackId: 'trk_a', format: 'clap', uid: 'x', state: 'running', capabilities: sampleAccurateParameters === undefined ? null : { sampleAccurateParameters } }] });
const SLOT = { ref: 'plugin_slot:slt_1', param: '7' };

test('gain, pan and level are sample-accurate as the engine\'s builtin precision says', () => {
  for (const target of [{ ref: 'track:trk_a', param: 'gain' }, { ref: 'track:trk_a', param: 'pan' }, { ref: 'send:s', param: 'level' }]) {
    assert.equal(precisionOf(target, FULL, null), 'sample');
    assert.equal(precisionOf(target, { ...FULL, features: { automation: { precision: { builtin: 'block' } } } }, null), 'block');
  }
});

test('a slot\'s precision is its instance\'s, block-accurate when engine.status has none', () => {
  assert.equal(precisionOf(SLOT, FULL, status(true)), 'sample');
  assert.equal(precisionOf(SLOT, FULL, status(false)), 'block', 'the format\'s row does not stand for the instance');
  assert.equal(precisionOf(SLOT, FULL, status(undefined)), 'block', 'a missing plugin');
  assert.equal(precisionOf(SLOT, FULL, null), 'block');
  assert.equal(precisionOf({ ...SLOT, ref: 'plugin_slot:other' }, FULL, status(true)), 'block');
});

test('an engine without features.automation.precision says nothing', () => {
  for (const caps of [null, { ...FULL, features: {} }, { ...FULL, features: { automation: true } }]) {
    assert.equal(precisionOf({ ref: 'track:trk_a', param: 'gain' }, caps, null), null);
    assert.equal(precisionOf(SLOT, caps, status(true)), null);
  }
});

test('the title is the name and the precision in the three catalogs, the name alone when unknown', () => {
  const words = { en: ['Volume', 'sample-accurate', 'block-accurate'], 'zh-Hant': ['音量', '取樣精確', '區塊精確'], 'zh-Hans': ['音量', '采样精确', '块精确'] } as const;
  for (const [locale, [volume, sample, block]] of Object.entries(words)) {
    const t = translator(locale as 'en');
    assert.equal(laneName({ kind: 'gain' }, t), volume);
    const title = laneTitle(volume, 'sample', t);
    assert.ok(title.includes(volume) && title.includes(sample) && !title.includes(block), title);
    assert.ok(laneTitle(volume, 'block', t).includes(block));
    assert.equal(laneTitle(volume, null, t), volume);
    assert.ok(laneName({ kind: 'level', bus: 'Verb' }, t).includes('Verb'));
    const slot = laneName({ kind: 'slot', slot: 'Comp', param: '7' }, t);
    assert.ok(slot.includes('Comp') && slot.includes('7'));
  }
});

test('the sample-accurate slots compare by value, so a poll that changes nothing else is the same', () => {
  assert.equal(accurateSlots(null), '');
  assert.equal(accurateSlots(status(false)), '');
  assert.notEqual(accurateSlots(status(true)), '');
  assert.equal(accurateSlots(status(true)), accurateSlots(status(true)));
});

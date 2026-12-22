// The monitoring latency (m5c-ui-record-path; UI redesign 11.1): engine.status's
// monitorRoundTripFrames, in session frames (protocol-engine-v0.md,
// "Monitoring"), as milliseconds at the session rate with one decimal, in the
// status bar's latency form; nothing while the track does not monitor or the
// engine has no figure.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { Locale } from '../../src/renderer/i18n/locale';
import { monitorLatency } from '../../src/renderer/model/monitor-latency';
import { isMonitoring } from '../../src/renderer/model/record';

test('frames become milliseconds at the session rate, one decimal, in status.latencyValue\'s form', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as Locale[]) {
    const t = translator(locale);
    // 512 / 48000 s = 10.666... ms.
    assert.equal(monitorLatency(512, 48000, true, t), t('status.latencyValue', { ms: '10.7' }), locale);
  }
  const t = translator('en');
  assert.equal(monitorLatency(512, 48000, true, t), '10.7 ms');
  assert.equal(monitorLatency(256, 44100, true, t), '5.8 ms');
  assert.equal(monitorLatency(0, 48000, true, t), '0.0 ms');
  assert.equal(monitorLatency(512, 96000, true, t), '5.3 ms', 'the session rate, not the device\'s');
});

test('nothing while the track does not monitor, or the figure is null', () => {
  const t = translator('en');
  assert.equal(monitorLatency(512, 48000, false, t), null);
  assert.equal(monitorLatency(null, 48000, true, t), null);
  assert.equal(monitorLatency(512, 0, true, t), null, 'no session rate');
  // A track monitors with input, or with auto while it is armed.
  assert.deepEqual([isMonitoring('off', true), isMonitoring('input', false), isMonitoring('auto', false), isMonitoring('auto', true)], [false, true, false, true]);
});

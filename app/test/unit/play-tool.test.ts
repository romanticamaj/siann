// The Play tool (m6a-ui-tools; UI redesign 3.2, "The Play tool"): a press on a
// clip plays from the frame under the pointer (transport.locate there, then
// transport.play); the release, a cancelled pointer or the window losing
// focus sends transport.stop and then transport.locate back to where the
// project cursor was. A press on empty space, without a device, while playing
// or recording, or while the previous press has not finished sends nothing.
// Runs against a fake transport that records the calls in order and settles
// each one by hand (no timers).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { PlayToolController, type PlayToolTransport } from '../../src/renderer/model/play-tool';
import { transportAvailability } from '../../src/renderer/shell/Transport';

function fake(options: { cursor?: string | null; playing?: boolean; recording?: boolean; available?: boolean } = {}) {
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  const state = { cursor: options.cursor === undefined ? '4800' : options.cursor, playing: options.playing ?? false, recording: options.recording ?? false, available: options.available ?? true, hold: false };
  const call = (name: string) => {
    calls.push(name);
    if (!state.hold) return Promise.resolve();
    return new Promise<void>((resolve) => pending.push(resolve));
  };
  const transport: PlayToolTransport = {
    locate: (frames) => call(`locate ${frames}`),
    play: () => call('play'),
    stop: () => call('stop'),
    cursor: () => state.cursor,
    playing: () => state.playing,
    recording: () => state.recording,
    available: () => state.available,
  };
  return {
    transport,
    calls,
    state,
    settle: async () => {
      while (pending.length > 0) pending.shift()!();
      await flush();
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

test('a press locates to the frame and plays; the release stops and locates back to the cursor before the press', async () => {
  const f = fake({ cursor: '4800' });
  const tool = new PlayToolController(f.transport);
  assert.equal(tool.press(96_000n), true);
  await flush();
  assert.deepEqual(f.calls, ['locate 96000', 'play']);
  assert.equal(tool.active(), true);
  await tool.release();
  assert.deepEqual(f.calls, ['locate 96000', 'play', 'stop', 'locate 4800']);
  assert.equal(tool.active(), false);
  // A release with nothing held sends nothing.
  await tool.release();
  assert.equal(f.calls.length, 4);
});

test('a release before the press has settled waits for it, then stops and locates back', async () => {
  const f = fake({ cursor: '0' });
  f.state.hold = true;
  const tool = new PlayToolController(f.transport);
  tool.press(1000n);
  const released = tool.release();
  await flush();
  assert.deepEqual(f.calls, ['locate 1000'], 'play waits for the locate');
  await f.settle();
  await f.settle();
  await f.settle();
  await f.settle();
  await released;
  assert.deepEqual(f.calls, ['locate 1000', 'play', 'stop', 'locate 0']);
});

test('a press on empty space, without a device, while playing or while recording sends nothing', async () => {
  for (const options of [{ available: false }, { playing: true }, { recording: true }]) {
    const f = fake(options);
    const tool = new PlayToolController(f.transport);
    assert.equal(tool.press(1000n), false, JSON.stringify(options));
    await tool.release();
    assert.deepEqual(f.calls, [], JSON.stringify(options));
  }
  const f = fake();
  const tool = new PlayToolController(f.transport);
  assert.equal(tool.press(null), false);
  await tool.release();
  assert.deepEqual(f.calls, []);
});

test('a second press before the first has finished is ignored', async () => {
  const f = fake({ cursor: '100' });
  f.state.hold = true;
  const tool = new PlayToolController(f.transport);
  assert.equal(tool.press(1000n), true);
  assert.equal(tool.press(2000n), false);
  const released = tool.release();
  assert.equal(tool.press(3000n), false, 'still finishing the first');
  for (let i = 0; i < 4; i += 1) await f.settle();
  await released;
  assert.deepEqual(f.calls, ['locate 1000', 'play', 'stop', 'locate 100']);
  // Finished: a new press plays again.
  f.state.hold = false;
  assert.equal(tool.press(5000n), true);
  await tool.release();
  assert.deepEqual(f.calls.slice(4), ['locate 5000', 'play', 'stop', 'locate 100']);
});

test('without a cursor to return to, the release stops and does not locate', async () => {
  const f = fake({ cursor: null });
  const tool = new PlayToolController(f.transport);
  tool.press(1000n);
  await tool.release();
  assert.deepEqual(f.calls, ['locate 1000', 'play', 'stop']);
});

// UI redesign 11.1 (m5c-ui-record-path): the Play tool's tooltip without a
// device is the catalog's sentence, with no engine code in front of it.
test('without a device the Play tool\'s tooltip carries no engine code', () => {
  const status = parseEngineStatus({ device: null, deviceError: { code: 'device_open_failed', message: 'open failed' }, xruns: '0' });
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    const availability = transportAvailability(status, t, true, 'tool.playNoDevice');
    assert.equal(availability.enabled, false);
    assert.equal(availability.reason, t('tool.playNoDevice'), locale);
    assert.ok(!availability.reason!.includes('device_open_failed'), locale);
  }
});

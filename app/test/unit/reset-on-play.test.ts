// Reset on play (m5c-ui-media-meter; UI redesign 11.1, "The Meter tab" (c)):
// when the transport goes from stopped to playing, with "reset when playback
// starts" on and meter.reset_loudness listed, the client sends
// meter.reset_loudness once and clears the peak and hold lines. A frame that
// says playing again sends nothing; off, or without the method, nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { watchResetOnPlay } from '../../src/renderer/model/reset-on-play';

function setup(options: { on?: boolean; listed?: boolean } = {}) {
  let playing = false;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  let on = options.on ?? true;
  const off = watchResetOnPlay({
    source: { subscribe: (l) => (listeners.add(l), () => listeners.delete(l)), playing: () => playing },
    enabled: () => on,
    listed: () => options.listed ?? true,
    resetLoudness: () => calls.push('meter.reset_loudness'),
    clearPeaks: () => calls.push('clear'),
  });
  const frame = (next: boolean) => {
    playing = next;
    for (const l of [...listeners]) l();
  };
  return { frame, calls, off, listeners, setOn: (v: boolean) => (on = v) };
}

test('a stopped-to-playing edge sends meter.reset_loudness once and clears the peaks', () => {
  const { frame, calls } = setup();
  frame(false);
  assert.deepEqual(calls, []);
  frame(true);
  frame(true);
  frame(true);
  assert.deepEqual(calls, ['meter.reset_loudness', 'clear']);
  frame(false);
  frame(true);
  assert.deepEqual(calls, ['meter.reset_loudness', 'clear', 'meter.reset_loudness', 'clear']);
});

test('nothing when the option is off or the engine does not list meter.reset_loudness', () => {
  const off = setup({ on: false });
  off.frame(true);
  assert.deepEqual(off.calls, []);
  const unlisted = setup({ listed: false });
  unlisted.frame(true);
  assert.deepEqual(unlisted.calls, []);
  // Turned on while playing: the next start resets, not the current one.
  const later = setup({ on: false });
  later.frame(true);
  later.setOn(true);
  later.frame(true);
  assert.deepEqual(later.calls, []);
  later.frame(false);
  later.frame(true);
  assert.deepEqual(later.calls, ['meter.reset_loudness', 'clear']);
});

test('playing when the watch starts is no edge; unwatching stops listening', () => {
  let playing = true;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const off = watchResetOnPlay({
    source: { subscribe: (l) => (listeners.add(l), () => listeners.delete(l)), playing: () => playing },
    enabled: () => true,
    listed: () => true,
    resetLoudness: () => calls.push('reset'),
    clearPeaks: () => calls.push('clear'),
  });
  for (const l of [...listeners]) l();
  assert.deepEqual(calls, []);
  off();
  assert.equal(listeners.size, 0);
  playing = false;
});

// The walkthrough's count-in latch (model/heard-latch.ts): armed with a meter,
// a playhead position and a level, it turns on for a frame that carries the
// meter at or above the level while its playhead stands at the position, and
// stays on; frames elsewhere, of another epoch or without the meter do not
// turn it on; arm() starts again and disarm() stops listening.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { HeardLatch, type HeardLatchSource } from '../../src/renderer/model/heard-latch';
import type { MeterFrame, MeterLegend } from '../../src/renderer/model/meter-frames';

class Source implements HeardLatchSource {
  listeners = new Set<() => void>();
  frame: MeterFrame | null = null;
  current: MeterLegend | null = { epoch: '2', entities: ['master', 'input:trk_4'] };

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  playhead(): MeterFrame | null {
    return this.frame;
  }
  legend(): MeterLegend | null {
    return this.current;
  }
  send(at: string, peak: number | null, epoch = '2'): void {
    const entries = peak === null ? [] : [{ entityIndex: 1, channels: 2, peak: [peak / 2, peak], rms: [0, 0] }];
    this.frame = { epoch, engineTimestampMicros: '0', playheadSamples: at, playing: true, entries };
    for (const listener of [...this.listeners]) listener();
  }
}

const LEVEL = 0.01; // -40 dB

test('the latch is null until armed and only listens while armed', () => {
  const source = new Source();
  const latch = new HeardLatch(source);
  assert.equal(latch.read(), null);
  assert.equal(source.listeners.size, 0);
  latch.arm('input:trk_4', '96000', LEVEL);
  latch.arm('input:trk_4', '96000', LEVEL);
  assert.equal(source.listeners.size, 1);
  latch.disarm();
  assert.equal(source.listeners.size, 0);
  assert.equal(latch.read(), null);
});

test('a loud frame at the position turns the latch on, and it stays on as the playhead moves on', () => {
  const source = new Source();
  const latch = new HeardLatch(source);
  latch.arm('input:trk_4', '96000', LEVEL);
  source.send('96000', 0.001);
  assert.deepEqual(latch.read(), { heard: false, frames: 1, framesAt: 1, loudestAt: 0.001 });
  source.send('96000', 0.2);
  source.send('96512', 0);
  source.send('97024', 0);
  assert.deepEqual(latch.read(), { heard: true, frames: 4, framesAt: 2, loudestAt: 0.2 });
});

test('loud frames elsewhere, of another epoch or without the meter leave it off', () => {
  const source = new Source();
  const latch = new HeardLatch(source);
  latch.arm('input:trk_4', '96000', LEVEL);
  source.send('96512', 0.5);
  source.send('96000', 0.5, '1');
  source.send('96000', null);
  assert.deepEqual(latch.read(), { heard: false, frames: 3, framesAt: 2, loudestAt: 0 });
  latch.arm('input:trk_9', '96000', LEVEL);
  source.send('96000', 0.5);
  assert.equal(latch.read()!.heard, false);
});

test('arm() starts again', () => {
  const source = new Source();
  const latch = new HeardLatch(source);
  latch.arm('input:trk_4', '0', LEVEL);
  source.send('0', 0.5);
  assert.equal(latch.read()!.heard, true);
  latch.arm('input:trk_4', '0', LEVEL);
  assert.deepEqual(latch.read(), { heard: false, frames: 0, framesAt: 0, loudestAt: 0 });
});

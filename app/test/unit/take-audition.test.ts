// Take audition (UI redesign 3.5 (f); architecture spec, Protocol v0 item 47):
// the listen button's pure logic. The gate needs audition.take, audition.hear
// and features.auditionTake; a press is one request, audition.take for a take
// that is not heard and audition.hear main for the one that is; Escape's
// request exists only while a take is heard. The take heard is what the engine
// said (audition.changed, session.inspect), parsed strictly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { parseHeardTake } from '../../src/renderer/model/plan-store';
import { isHeardTake, listenRequest, stopRequest, takeAuditionGate } from '../../src/renderer/timeline/take-audition';

const FULL = JSON.parse(fs.readFileSync(path.join(path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures'), 'capabilities-full.json'), 'utf8')) as Capabilities;

test('the gate: audition.take, audition.hear and features.auditionTake, all three', () => {
  assert.equal(takeAuditionGate(capabilitySelector(FULL)), true, 'the full engine');
  const without = (method: string): Capabilities => ({ ...FULL, methods: (FULL.methods ?? []).filter((m) => m !== method) });
  assert.equal(takeAuditionGate(capabilitySelector(without('audition.take'))), false);
  assert.equal(takeAuditionGate(capabilitySelector(without('audition.hear'))), false);
  assert.equal(takeAuditionGate(capabilitySelector({ ...FULL, features: { ...FULL.features, auditionTake: false } })), false);
  assert.equal(takeAuditionGate(capabilitySelector(null)), false);
});

test('a press hears the take, and a press on the take heard hears main', () => {
  assert.deepEqual(listenRequest(null, 'trk_v', 1), { method: 'audition.take', params: { trackId: 'trk_v', lane: 1 } });
  // Another lane, or the same lane of another track, moves the audition: one request.
  assert.deepEqual(listenRequest({ trackId: 'trk_v', lane: 2 }, 'trk_v', 1), { method: 'audition.take', params: { trackId: 'trk_v', lane: 1 } });
  assert.deepEqual(listenRequest({ trackId: 'trk_w', lane: 1 }, 'trk_v', 1), { method: 'audition.take', params: { trackId: 'trk_v', lane: 1 } });
  assert.deepEqual(listenRequest({ trackId: 'trk_v', lane: 1 }, 'trk_v', 1), { method: 'audition.hear', params: { side: 'main' } });
  assert.equal(isHeardTake({ trackId: 'trk_v', lane: 1 }, 'trk_v', 1), true);
  assert.equal(isHeardTake({ trackId: 'trk_v', lane: 1 }, 'trk_v', 0), false);
  assert.equal(isHeardTake({ trackId: 'trk_v', lane: 1 }, 'trk_w', 1), false);
  assert.equal(isHeardTake(null, 'trk_v', 1), false);
});

test('Escape stops a take that is heard and is nothing otherwise', () => {
  assert.deepEqual(stopRequest({ trackId: 'trk_v', lane: 0 }), { method: 'audition.hear', params: { side: 'main' } });
  assert.equal(stopRequest(null), null);
});

test('the take heard is read strictly: a track id and a lane from 0 to 255', () => {
  assert.deepEqual(parseHeardTake({ trackId: 'trk_v', lane: 0 }), { trackId: 'trk_v', lane: 0 });
  assert.deepEqual(parseHeardTake({ trackId: 'trk_v', lane: 255, heard: 'take' }), { trackId: 'trk_v', lane: 255 });
  for (const bad of [null, undefined, 'take', {}, { trackId: 'trk_v' }, { lane: 1 }, { trackId: '', lane: 1 }, { trackId: 7, lane: 1 }, { trackId: 'trk_v', lane: '1' }, { trackId: 'trk_v', lane: 1.5 }, { trackId: 'trk_v', lane: -1 }, { trackId: 'trk_v', lane: 256 }]) {
    assert.equal(parseHeardTake(bad), null, JSON.stringify(bad));
  }
});

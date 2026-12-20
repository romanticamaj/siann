// The export dialog's pure half (m5c-ui-export; UI redesign 11.1): the name
// rule of render.start (protocol-core-v0.md), the proposed and the next free
// name, the two ranges in frames, and the params sent. The engine renders
// from 0 to the end of the last clip, muted ones included (documentEnd,
// native/libs/engine/src/offline.cpp); the e2e checks the same numbers
// against a rendered WAV.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ClipEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { defaultExportName, exportNameError, exportRanges, formatLength, nextFreeName, renderBytes, renderFolder, renderParams } from '../../src/renderer/model/export';
import { TICKS_PER_QUARTER } from '../../src/renderer/timeline/musical-time';
import { clip, media, sampleSnapshot, snapshotOf, track } from './support/timeline';

const taken = (...names: string[]) => async (name: string) => names.includes(name);

function withLocators(snapshot: Snapshot, left: string, right: string): Snapshot {
  return { ...snapshot, locators: { schema: 'siann.entity.locators.v1', id: 'locators', left, right } };
}

test('a name is what the engine accepts: letters, digits, dot, underscore and hyphen, 1 to 64', () => {
  for (const name of ['mix', 'Night-Drive-mix-1', 'a.b_c-9', 'x'.repeat(64), '...']) assert.equal(exportNameError(name), null, name);
  for (const name of ['', '.', '..']) assert.equal(exportNameError(name), 'export.nameEmpty', name);
  assert.equal(exportNameError('x'.repeat(65)), 'export.nameLong');
  for (const name of ['my mix', '夜車 mix', 'a/b', 'a\\b', 'a:b', 'mix\n', 'é']) assert.equal(exportNameError(name), 'export.nameChars', name);
  // What cannot be accepted at any length says so first.
  assert.equal(exportNameError('夜'.repeat(65)), 'export.nameChars');
});

test('the proposed name comes from the project\'s, with the first free number', async () => {
  assert.equal(await defaultExportName('Night Drive', taken()), 'Night-Drive-mix-1');
  assert.equal(await defaultExportName('Night Drive', taken('Night-Drive-mix-1', 'Night-Drive-mix-2')), 'Night-Drive-mix-3');
  assert.equal(await defaultExportName('夜車', taken()), 'mix-1');
  assert.equal(await defaultExportName('', taken()), 'mix-1');
  assert.equal(await defaultExportName('夜車 demo (v2)', taken()), 'demo-v2-mix-1');
  const long = await defaultExportName('a'.repeat(200), taken());
  assert.ok(long.length <= 64 && long.endsWith('-mix-1') && exportNameError(long) === null, long);
});

test('the next free name counts on from the name\'s own number', async () => {
  assert.equal(await nextFreeName('mix', taken('mix')), 'mix-2');
  assert.equal(await nextFreeName('mix-2', taken('mix-2')), 'mix-3');
  assert.equal(await nextFreeName('mix', taken('mix', 'mix-2', 'mix-3')), 'mix-4');
  assert.equal(await nextFreeName('x'.repeat(64), taken('x'.repeat(64))), `${'x'.repeat(62)}-2`);
  // It ends even when every name is taken.
  await nextFreeName('mix', async () => true);
});

test('the whole project ends at the last clip; a muted clip counts, the locators are their own range', () => {
  assert.deepEqual(exportRanges(sampleSnapshot()), { whole: { start: 0n, frames: 72000n }, locators: null });
  // The e2e's bundle: one second at 0 and one at 2 s, muted, 48 kHz: 144000 frames.
  const muted: ClipEntity = { ...clip('clp_b', 'trk_a', 'med', '96000', '0', '48000'), muted: true };
  const song = snapshotOf(['trk_a'], [track('trk_a')], [media('med', '48000')], [clip('clp_a', 'trk_a', 'med', '0', '0', '48000'), muted]);
  assert.deepEqual(exportRanges(withLocators(song, '24000', '72000')), { whole: { start: 0n, frames: 144000n }, locators: { start: 24000n, frames: 48000n } });
});

test('a clip placed in the music domain ends where the tempo puts it', () => {
  // Two quarters in, at 120 BPM: one second.
  const placed: ClipEntity = { ...clip('clp_m', 'trk_a', 'med', '0', '0', '48000'), position: { domain: 'music', value: String(2 * TICKS_PER_QUARTER) } };
  const song = snapshotOf(['trk_a'], [track('trk_a')], [media('med', '48000')], [placed]);
  assert.deepEqual(exportRanges(song).whole, { start: 0n, frames: 96000n });
});

test('no clips: nothing to export; locators without a length, or no session: no range', () => {
  assert.equal(exportRanges(snapshotOf(['trk_a'], [track('trk_a')], [], [])).whole, null);
  assert.equal(exportRanges(withLocators(sampleSnapshot(), '4800', '4800')).locators, null);
  assert.equal(exportRanges(withLocators(sampleSnapshot(), '9600', '4800')).locators, null);
  assert.deepEqual(exportRanges(null), { whole: null, locators: null });
});

test('the whole project sends the name only; the locators send start and frames as decimal strings, exact above 2^53', () => {
  assert.deepEqual(renderParams('mix', 'whole', { start: 0n, frames: 72000n }), { name: 'mix' });
  assert.deepEqual(renderParams('mix', 'locators', { start: 24000n, frames: 48000n }), { name: 'mix', start: '24000', frames: '48000' });
  const far = exportRanges(withLocators(sampleSnapshot(), '9007199254740993', '9007199254741995')).locators!;
  assert.deepEqual(renderParams('mix', 'locators', far), { name: 'mix', start: '9007199254740993', frames: '1002' });
});

test('a length reads m:ss, with milliseconds in a range; the file\'s size is 32-bit float', () => {
  assert.equal(formatLength(1536000n, 48000, true), '0:32.000');
  assert.equal(formatLength(1536000n, 48000, false), '0:32');
  assert.equal(formatLength(48000n * 3725n + 24000n, 48000, true), '62:05.500');
  assert.equal(renderBytes({ frames: '48000', channels: 2 }), 384000);
});

test('the folder shown is the bundle\'s renders, in the platform\'s own separator', () => {
  assert.equal(renderFolder('D:\\Music\\Night Drive.siann'), 'D:\\Music\\Night Drive.siann\\renders\\');
  assert.equal(renderFolder('/Users/a/Night Drive.siann'), '/Users/a/Night Drive.siann/renders/');
});

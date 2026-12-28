// The picker's recently used plugins (m5c-ui-inserts; UI redesign 11.1,
// "Inserts and the plugin picker", D3): kept per computer in localStorage
// siann.plugins.recent.v1 as {format, path}, newest first, five at most. The
// stored value is untrusted (another version, a hand edit): what does not
// parse is dropped. Storage is injected and guarded as the layout store's: a
// storage that throws leaves the list working in memory. recentOf keeps only
// the installs the registry still lists.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRecentPlugins, parseRecent, RECENT_KEY, RECENT_MAX } from '../../src/renderer/mixer/plugin-recent';
import type { RegistryEntry } from '../../src/renderer/model/plugin-actions';

function memory(initial: string | null = null) {
  const data = new Map<string, string>();
  if (initial !== null) data.set(RECENT_KEY, initial);
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

const entry = (path: string, approved = true, format = 'clap'): RegistryEntry => ({ format, path, uid: `uid:${path}`, name: path.split('/').pop()!, approved });

test('the key and the cap are the design\'s', () => {
  assert.equal(RECENT_KEY, 'siann.plugins.recent.v1');
  assert.equal(RECENT_MAX, 5);
});

test('parseRecent drops what is not a list of {format, path}, and duplicates', () => {
  assert.deepEqual(parseRecent(null), []);
  assert.deepEqual(parseRecent(''), []);
  assert.deepEqual(parseRecent('{not json'), []);
  assert.deepEqual(parseRecent('{"format":"clap","path":"/a"}'), [], 'an object, not a list');
  assert.deepEqual(parseRecent('[1, "x", null, {"format": 3, "path": "/a"}, {"format": "clap"}, {"format": "clap", "path": ""}]'), []);
  assert.deepEqual(parseRecent('[{"format":"clap","path":"/a","extra":1},{"format":"clap","path":"/a"},{"format":"vst3","path":"/a"}]'), [
    { format: 'clap', path: '/a' },
    { format: 'vst3', path: '/a' },
  ]);
  const many = JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ format: 'clap', path: `/p${i}` })));
  assert.equal(parseRecent(many).length, RECENT_MAX, 'five at most');
});

test('record puts an install first, moves one already there to the front, keeps five, and writes the key', () => {
  const storage = memory();
  const recent = createRecentPlugins({ storage });
  assert.deepEqual(recent.list(), []);
  for (const p of ['/a', '/b', '/c']) recent.record(entry(p));
  assert.deepEqual(recent.list().map((r) => r.path), ['/c', '/b', '/a'], 'newest first');
  recent.record(entry('/a'));
  assert.deepEqual(recent.list().map((r) => r.path), ['/a', '/c', '/b'], 'moved to the front, not repeated');
  for (const p of ['/d', '/e', '/f']) recent.record(entry(p));
  assert.deepEqual(recent.list().map((r) => r.path), ['/f', '/e', '/d', '/a', '/c']);
  assert.deepEqual(JSON.parse(storage.data.get(RECENT_KEY)!), recent.list().map((r) => ({ format: r.format, path: r.path })));
  // Read back by another store on the same storage.
  assert.deepEqual(createRecentPlugins({ storage }).list(), recent.list());
});

test('a storage that throws, or none, leaves the list working in memory', () => {
  const throwing = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  for (const storage of [throwing, null]) {
    const recent = createRecentPlugins({ storage });
    assert.deepEqual(recent.list(), []);
    recent.record(entry('/a'));
    assert.deepEqual(recent.list().map((r) => r.path), ['/a']);
  }
});

test('recentOf gives the registry\'s installs in recent order and drops those it no longer lists', () => {
  const recent = createRecentPlugins({ storage: memory(JSON.stringify([
    { format: 'clap', path: '/gone' },
    { format: 'clap', path: '/b' },
    { format: 'vst3', path: '/a' },
    { format: 'clap', path: '/a' },
  ])) });
  const installs = [entry('/a'), entry('/b', false), entry('/c')];
  const got = recent.recentOf(installs);
  assert.deepEqual(got.map((e) => e.path), ['/b', '/a'], 'the vst3 /a and /gone are not in the registry');
  assert.equal(got[0], installs[1], 'the registry\'s own entry, its approval included');
});

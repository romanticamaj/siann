// The shell's record of projects and its launch choice (m5b-ui-project,
// m5c-ui-start-projects; architecture spec, "Process model", "Session at
// launch"): the recent list in <userData>/recent-projects.json
// (siann.recent.v2: at most ten {path, openedAt} entries, newest first,
// deduplicated, a missing one kept and reported, the folder of the last New;
// a v1 file read with null times), the bundle the engine is launched on
// (SIANN_SESSION_DIR, else the last bundle, else the adopted M0 default, else
// the scratch bundle with the start view), the new project's target (the path
// the shell makes from a folder and a name, whether it exists, the first free
// name, the reason a name cannot be a folder name) and the form's default
// folder. Pure, over an in-memory file system that records every write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import {
  NAME_MAX,
  RECENT_FILE,
  RECENT_MAX,
  RECENT_SCHEMA,
  SCRATCH_BUNDLE,
  addRecent,
  bundleName,
  defaultFolder,
  forgetRecent,
  launchSession,
  nameReason,
  newTarget,
  parseRecent,
  recentState,
  serializeRecent,
  writeRecord,
  type ProjectsFs,
  type RecentEntry,
} from '../../src/main/projects';

const ROOT = path.resolve('/siann-projects-test');
const at = (...parts: string[]) => path.join(ROOT, ...parts);
const T0 = new Date('2026-12-24T09:30:00.000Z');
const entry = (bundle: string, openedAt: string | null = null): RecentEntry => ({ path: bundle, openedAt });

// The file system the shell gives projects.ts: reads, one kind of write, and
// questions. It has no delete and no rename, and records every write.
class MemoryFs implements ProjectsFs {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly writes: string[] = [];
  readText(file: string): string | null {
    return this.files.get(file) ?? null;
  }
  writeText(file: string, text: string): void {
    this.writes.push(file);
    this.files.set(file, text);
  }
  isFile(file: string): boolean {
    return this.files.has(file);
  }
  isDirectory(dir: string): boolean {
    return this.dirs.has(dir) || [...this.files.keys()].some((file) => file.startsWith(dir + path.sep));
  }
  exists(target: string): boolean {
    return this.isFile(target) || this.isDirectory(target);
  }
  // A bundle on disk is a directory with a session.json.
  bundle(dir: string): string {
    this.files.set(path.join(dir, 'session.json'), '{}');
    return dir;
  }
}

test('the recent list adds newest first with the time it was opened, deduplicates and keeps ten', () => {
  let list: RecentEntry[] = [];
  for (let i = 1; i <= 12; i += 1) list = addRecent(list, at(`p${i}.siann`), new Date(T0.getTime() + i * 1000));
  assert.equal(RECENT_MAX, 10);
  assert.equal(list.length, 10);
  assert.deepEqual(list[0], entry(at('p12.siann'), '2026-12-24T09:30:12.000Z'));
  assert.equal(list[9]!.path, at('p3.siann'));
  // Opened again: it moves to the front, once, with the new time.
  list = addRecent(list, at('p5.siann'), T0);
  assert.deepEqual(list[0], entry(at('p5.siann'), T0.toISOString()));
  assert.equal(list.filter((e) => e.path === at('p5.siann')).length, 1);
  assert.equal(list.length, 10);
  // The same folder written another way is one entry.
  list = addRecent(list, `${at('p7.siann')}${path.sep}`, T0);
  assert.equal(list[0]!.path, at('p7.siann'));
  assert.equal(list.filter((e) => e.path === at('p7.siann')).length, 1);
  // The scratch bundle is never added.
  assert.deepEqual(addRecent(list, at('user', SCRATCH_BUNDLE), T0, at('user', SCRATCH_BUNDLE)), list);
});

test('forgetRecent removes one entry and nothing else', () => {
  const list = [entry(at('a.siann'), T0.toISOString()), entry(at('b.siann')), entry(at('c.siann'))];
  assert.deepEqual(forgetRecent(list, at('b.siann')), [list[0], list[2]]);
  assert.deepEqual(forgetRecent(list, `${at('b.siann')}${path.sep}`), [list[0], list[2]], 'the same folder written another way');
  assert.deepEqual(forgetRecent(list, at('other.siann')), list, 'an entry the record does not hold');
});

test('the v2 record round-trips; a malformed file, another schema and relative or non-string entries are ignored', () => {
  const record = { recent: [entry(at('b.siann'), T0.toISOString()), entry(at('a.siann'))], folder: at('Music') };
  const text = serializeRecent(record);
  assert.deepEqual(JSON.parse(text), {
    schema: RECENT_SCHEMA,
    recent: [
      { path: at('b.siann'), openedAt: T0.toISOString() },
      { path: at('a.siann'), openedAt: null },
    ],
    folder: at('Music'),
  });
  assert.equal(RECENT_SCHEMA, 'siann.recent.v2');
  assert.deepEqual(parseRecent(text), record);
  // Without a folder, the key is absent.
  assert.deepEqual(JSON.parse(serializeRecent({ recent: [], folder: null })), { schema: RECENT_SCHEMA, recent: [] });
  const none = { recent: [], folder: null };
  assert.deepEqual(parseRecent(null), none);
  assert.deepEqual(parseRecent('{not json'), none);
  assert.deepEqual(parseRecent(JSON.stringify({ schema: 'siann.recent.v0', recent: [at('a.siann')] })), none);
  assert.deepEqual(parseRecent(JSON.stringify({ schema: RECENT_SCHEMA, recent: 'x' })), none);
  const mixed = [{ path: at('a.siann'), openedAt: 'yesterday' }, { path: 'relative.siann', openedAt: null }, 7, null, { path: at('a.siann'), openedAt: null }, { openedAt: null }];
  assert.deepEqual(parseRecent(JSON.stringify({ schema: RECENT_SCHEMA, recent: mixed, folder: 'relative' })), { recent: [entry(at('a.siann'))], folder: null }, 'a time that is no ISO instant reads as none');
  // More than ten in the file: the first ten.
  const many = Array.from({ length: 14 }, (_, i) => ({ path: at(`m${i}.siann`), openedAt: null }));
  assert.equal(parseRecent(JSON.stringify({ schema: RECENT_SCHEMA, recent: many })).recent.length, 10);
});

test('a v1 file is read with every time null and written back as v2', () => {
  const v1 = JSON.stringify({ schema: 'siann.recent.v1', recent: [at('b.siann'), at('a.siann'), 'relative', at('b.siann')] });
  const record = parseRecent(v1);
  assert.deepEqual(record, { recent: [entry(at('b.siann')), entry(at('a.siann'))], folder: null });
  assert.equal(JSON.parse(serializeRecent(record)).schema, RECENT_SCHEMA);
});

test('a missing entry is kept and reported missing; a bundle is named by its folder', () => {
  const fs = new MemoryFs();
  const kept = fs.bundle(at('Music', 'Kept.siann'));
  const list = [entry(at('Music', 'Gone.siann'), T0.toISOString()), entry(kept)];
  assert.deepEqual(recentState(list, fs), [
    { path: at('Music', 'Gone.siann'), name: 'Gone', folder: at('Music'), openedAt: T0.toISOString(), missing: true },
    { path: kept, name: 'Kept', folder: at('Music'), openedAt: null, missing: false },
  ]);
  assert.equal(bundleName(at('Night Drive.siann')), 'Night Drive');
  assert.equal(bundleName(at('Folder')), 'Folder');
});

test('launchSession: SIANN_SESSION_DIR wins, with no start view and the record untouched', () => {
  const fs = new MemoryFs();
  fs.writeText(at('user', RECENT_FILE), serializeRecent({ recent: [entry(fs.bundle(at('Last.siann')))], folder: null }));
  fs.writes.length = 0;
  const choice = launchSession({ sessionDir: at('tests'), userData: at('user'), fs });
  assert.deepEqual(choice, { bundle: at('tests', 'Untitled.siann'), startView: false, record: { recent: [entry(at('Last.siann'))], folder: null }, write: false });
  assert.deepEqual(fs.writes, []);
});

test('launchSession: the bundle opened last, when its session.json exists; a missing entry stays in the record', () => {
  const fs = new MemoryFs();
  const last = fs.bundle(at('Last.siann'));
  const older = fs.bundle(at('Older.siann'));
  const record = { recent: [entry(last, T0.toISOString()), entry(at('Gone.siann')), entry(older)], folder: at('Music') };
  fs.writeText(at('user', RECENT_FILE), serializeRecent(record));
  assert.deepEqual(launchSession({ userData: at('user'), fs }), { bundle: last, startView: false, record, write: false });
});

test('launchSession: no record but the M0 default exists: it is adopted as the last bundle', () => {
  const fs = new MemoryFs();
  const old = fs.bundle(at('user', 'sessions', 'Untitled.siann'));
  assert.deepEqual(launchSession({ userData: at('user'), fs }), { bundle: old, startView: false, record: { recent: [entry(old)], folder: null }, write: true });
  // A record, even an empty one, means the default was seen before: not adopted again.
  fs.writeText(at('user', RECENT_FILE), serializeRecent({ recent: [], folder: null }));
  assert.deepEqual(launchSession({ userData: at('user'), fs }), { bundle: at('user', SCRATCH_BUNDLE), startView: true, record: { recent: [], folder: null }, write: false });
});

test('launchSession: no bundle, or the last one missing: the scratch bundle with the start view, which still lists it', () => {
  const fs = new MemoryFs();
  assert.equal(SCRATCH_BUNDLE, 'start.siann');
  assert.deepEqual(launchSession({ userData: at('user'), fs }), { bundle: at('user', 'start.siann'), startView: true, record: { recent: [], folder: null }, write: false });
  // The last bundle deleted: the start view, even though an older one exists; the record keeps it, reported missing.
  const older = fs.bundle(at('Older.siann'));
  const record = { recent: [entry(at('Deleted.siann'), T0.toISOString()), entry(older)], folder: null };
  fs.writeText(at('user', RECENT_FILE), serializeRecent(record));
  const choice = launchSession({ userData: at('user'), fs });
  assert.deepEqual(choice, { bundle: at('user', 'start.siann'), startView: true, record, write: false });
  assert.deepEqual(
    recentState(choice.record.recent, fs).map((e) => [e.name, e.missing]),
    [
      ['Deleted', true],
      ['Older', false],
    ],
  );
});

test('a name a folder cannot carry is refused with its reason', () => {
  assert.equal(NAME_MAX, 64);
  assert.equal(nameReason('Night Drive'), null);
  assert.equal(nameReason('未命名專案 3'), null);
  assert.equal(nameReason('a'.repeat(64)), null);
  assert.equal(nameReason(''), 'empty');
  assert.equal(nameReason('   '), 'empty');
  assert.equal(nameReason('a'.repeat(65)), 'long');
  assert.equal(nameReason('tab\there'), 'control');
  assert.equal(nameReason('bell\u0007'), 'control');
  for (const ch of ['<', '>', ':', '"', '/', '\\', '|', '?', '*']) assert.equal(nameReason(`a${ch}b`), 'character', ch);
  assert.equal(nameReason('Song.'), 'trailing');
  assert.equal(nameReason('Song '), 'trailing');
  // Windows device names, in any case and with an extension, on every platform.
  for (const device of ['CON', 'prn', 'Aux', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9', 'con.mix']) assert.equal(nameReason(device), 'device', device);
  assert.equal(nameReason('Console'), null);
  assert.equal(nameReason('COM10'), null);
});

test('newTarget: the path the shell makes, whether it exists, and the first free name', () => {
  const fs = new MemoryFs();
  const music = at('Music');
  fs.dirs.add(music);
  assert.deepEqual(newTarget({ folder: music, name: 'Night Drive' }, fs), { folder: music, path: path.join(music, 'Night Drive.siann'), exists: false, free: 'Night Drive', reason: null });
  fs.bundle(path.join(music, 'Night Drive.siann'));
  // Anything at the path counts: a bundle, an empty folder, a file.
  fs.dirs.add(path.join(music, 'Night Drive 2.siann'));
  fs.files.set(path.join(music, 'Night Drive 3.siann'), 'x');
  assert.deepEqual(newTarget({ folder: music, name: 'Night Drive' }, fs), { folder: music, path: path.join(music, 'Night Drive.siann'), exists: true, free: 'Night Drive 4', reason: null });
  // The default name: the first free N from 1.
  assert.equal(newTarget({ folder: music, name: 'Untitled Project', numbered: true }, fs)!.free, 'Untitled Project 1');
  fs.bundle(path.join(music, 'Untitled Project 1.siann'));
  fs.bundle(path.join(music, 'Untitled Project 2.siann'));
  assert.equal(newTarget({ folder: music, name: 'Untitled Project', numbered: true }, fs)!.free, 'Untitled Project 3');
  // A name a folder cannot carry: its reason, no path checked, no free name.
  assert.deepEqual(newTarget({ folder: music, name: 'a/b' }, fs), { folder: music, path: null, exists: false, free: null, reason: 'character' });
  assert.deepEqual(newTarget({ folder: music, name: 'CON' }, fs), { folder: music, path: null, exists: false, free: null, reason: 'device' });
  // A folder that is not absolute is no target.
  assert.equal(newTarget({ folder: 'relative', name: 'Song' }, fs), null);
  assert.equal(newTarget({ folder: music, name: 7 as unknown as string }, fs), null);
});

test('the default folder: the kept folder while it is a directory, else Documents, for which SIANN_PROJECTS_DIR stands in', () => {
  const fs = new MemoryFs();
  const kept = at('Kept');
  const documents = at('Documents');
  assert.equal(defaultFolder({ kept, documents }, fs), documents, 'the kept folder is gone');
  assert.equal(defaultFolder({ kept, documents, override: at('Tests') }, fs), at('Tests'), 'a test never reaches the real Documents');
  fs.dirs.add(kept);
  assert.equal(defaultFolder({ kept, documents }, fs), kept);
  assert.equal(defaultFolder({ kept, documents, override: at('Tests') }, fs), kept, 'a folder chosen in a test is kept as for a person');
  assert.equal(defaultFolder({ kept: null, documents }, fs), documents);
});

test('nothing on disk is deleted or overwritten: the only file the record ever writes is recent-projects.json', () => {
  const fs = new MemoryFs();
  const music = at('Music');
  const a = fs.bundle(path.join(music, 'A.siann'));
  const b = fs.bundle(path.join(music, 'B.siann'));
  const before = new Map(fs.files);
  const choice = launchSession({ userData: at('user'), fs });
  let record = choice.record;
  record = { ...record, recent: addRecent(record.recent, a, T0) };
  writeRecord(at('user'), record, fs);
  record = { ...record, recent: addRecent(record.recent, b, T0) };
  writeRecord(at('user'), record, fs);
  record = { ...record, recent: forgetRecent(record.recent, a) };
  writeRecord(at('user'), record, fs);
  record = { ...record, recent: forgetRecent(record.recent, path.join(music, 'Missing.siann')) };
  writeRecord(at('user'), record, fs);
  newTarget({ folder: music, name: 'A' }, fs);
  assert.deepEqual([...new Set(fs.writes)], [at('user', RECENT_FILE)]);
  for (const [file, text] of before) assert.equal(fs.files.get(file), text, file);
  assert.equal(JSON.parse(fs.files.get(at('user', RECENT_FILE))!).recent.length, 1);
  // The interface has nothing that removes or moves a file.
  const keys: Array<keyof ProjectsFs> = ['readText', 'writeText', 'isFile', 'isDirectory', 'exists'];
  assert.deepEqual(Object.getOwnPropertyNames(MemoryFs.prototype).filter((k) => k !== 'constructor' && k !== 'bundle').sort(), [...keys].sort());
});

// Which paths the shell takes from the renderer (m5c-ui-start-projects; UI
// redesign 11.1, "Paths from the renderer"; architecture spec, "Session at
// launch"). The renderer is not trusted with a path: a share or a Windows
// device path is refused before any file system call, by the forms the
// engine refuses (native/libs/model/src/document.cpp isShareOrDevicePath and
// its table in plugin_slot_test.cpp; docs/schemas/protocol-engine-v0.md,
// session.create `path`), the new project's folder is the default or one
// this run's Browse… returned, and a bundle is reported opened only when the
// shell issued its path (a new target, the Open dialog, a recent entry).
// Pure, over a file system that counts its calls.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import { ProjectAccess } from '../../src/main/project-access';
import { isBundlePath, isShareOrDevicePath, newTarget, parseRecent, recentState, RECENT_SCHEMA, type ProjectsFs, type RecentEntry } from '../../src/main/projects';

const ROOT = path.resolve('/siann-access-test');
const at = (...parts: string[]) => path.join(ROOT, ...parts);
const entry = (bundle: string): RecentEntry => ({ path: bundle, openedAt: null });

// Every question the shell asks of the disk is counted: a refused path asks none.
class CountingFs implements ProjectsFs {
  readonly asked: string[] = [];
  readonly present = new Set<string>();
  readText(file: string): string | null {
    this.asked.push(file);
    return null;
  }
  writeText(file: string): void {
    this.asked.push(file);
  }
  isFile(file: string): boolean {
    this.asked.push(file);
    return this.present.has(file);
  }
  isDirectory(dir: string): boolean {
    this.asked.push(dir);
    return this.present.has(dir);
  }
  exists(target: string): boolean {
    this.asked.push(target);
    return this.present.has(target);
  }
}

// The forms the engine refuses on every platform: two leading separators,
// whichever they are, and the NT object namespace.
const SHARES = [
  '\\\\server\\share\\Songs',
  '//server/share/Songs',
  '\\\\?\\UNC\\server\\share\\Songs',
  '//?/UNC/server/share/Songs',
  '\\\\?\\C:\\Songs',
  '\\\\.\\pipe\\x',
  '\\\\.\\C:\\Songs',
  '/\\server\\share\\Songs',
  '\\/?\\UNC\\server\\Songs',
  '\\\\server/share/Songs',
  '\\??\\C:\\Songs',
  '\\??/UNC/server/share/Songs',
];
// On Windows also a device prefix with a separator missing, which resolves on the current drive.
const WINDOWS_DEVICES = ['\\.\\pipe\\x', '\\?\\C:\\Songs', '/?/UNC/server/Songs', '\\..\\Songs', '\\.', '/.'];

test('a share or a device path is told from a local one, whichever separators it mixes', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    for (const share of SHARES) assert.equal(isShareOrDevicePath(share, platform), true, `${platform} ${share}`);
    for (const local of ['C:\\Users\\a\\Music', 'C:/Users/a/Music', '/home/a/Music', '/Library/Audio', 'Songs', 'C:\\a\\\\b']) {
      assert.equal(isShareOrDevicePath(local, platform), false, `${platform} ${local}`);
    }
  }
  for (const device of WINDOWS_DEVICES) assert.equal(isShareOrDevicePath(device, 'win32'), true, device);
  // Elsewhere /./x and /../x are ordinary local paths.
  assert.equal(isShareOrDevicePath('/./Songs', 'linux'), false);
});

test('a share or a device path is no bundle path, and on Windows a bundle path has a drive', () => {
  for (const share of SHARES) assert.equal(isBundlePath(share), false, share);
  for (const device of WINDOWS_DEVICES) assert.equal(isBundlePath(device, 'win32'), false, device);
  assert.equal(isBundlePath('\\Songs\\a.siann', 'win32'), false, 'rooted on the current drive');
  assert.equal(isBundlePath(at('a.siann')), true);
  assert.equal(isBundlePath('relative.siann'), false);
  assert.equal(isBundlePath(`${at('a')}\0.siann`), false);
});

test('the record drops a share or a device path, entry and folder, and none is ever asked of the disk', () => {
  const fs = new CountingFs();
  const recent = [...SHARES.map((share) => ({ path: `${share}\\a.siann`, openedAt: null })), { path: at('a.siann'), openedAt: null }];
  const record = parseRecent(JSON.stringify({ schema: RECENT_SCHEMA, recent, folder: SHARES[0] }));
  assert.deepEqual(record, { recent: [entry(at('a.siann'))], folder: null });
  const v1 = parseRecent(JSON.stringify({ schema: 'siann.recent.v1', recent: [SHARES[0], SHARES[2], at('b.siann')] }));
  assert.deepEqual(v1, { recent: [entry(at('b.siann'))], folder: null });
  recentState(record.recent, fs);
  assert.deepEqual(fs.asked, [path.join(at('a.siann'), 'session.json')]);
});

test('newTarget refuses a share or a device folder before any file system call', () => {
  const fs = new CountingFs();
  for (const share of SHARES) assert.equal(newTarget({ folder: share, name: 'Song' }, fs), null, share);
  assert.deepEqual(fs.asked, []);
});

test('a new project goes in the default folder or one this run\'s Browse… returned, and nowhere else', () => {
  const fs = new CountingFs();
  const access = new ProjectAccess(fs);
  const documents = at('Documents');
  const other = at('Elsewhere');
  assert.equal(access.newTarget({ folder: documents, name: 'Song' }, documents)?.path, path.join(documents, 'Song.siann'));
  fs.asked.length = 0;
  // A folder the renderer made up: refused, and the disk is not asked what is there.
  assert.equal(access.newTarget({ folder: other, name: 'Song' }, documents), null);
  assert.equal(access.newTarget({ folder: path.dirname(documents), name: 'Documents' }, documents), null);
  assert.equal(access.newTarget({ folder: 7, name: 'Song' }, documents), null);
  assert.deepEqual(fs.asked, []);
  // Browse… returned it: allowed from then on, the default too.
  assert.equal(access.chosenFolder(other), other);
  assert.equal(access.newTarget({ folder: other, name: 'Song' }, documents)?.path, path.join(other, 'Song.siann'));
  assert.equal(access.newTarget({ folder: documents, name: 'Song' }, documents)?.folder, documents);
  // A trailing separator names the same folder.
  assert.equal(access.newTarget({ folder: other + path.sep, name: 'Song' }, documents)?.folder, other);
  // Another instance (another run) knows nothing of it.
  assert.equal(new ProjectAccess(fs).newTarget({ folder: other, name: 'Song' }, documents), null);
});

test('Browse… and Open refuse a share, a device path, a relative path and a cancel, and grant nothing for them', () => {
  const fs = new CountingFs();
  const access = new ProjectAccess(fs);
  const documents = at('Documents');
  for (const bad of [...SHARES, 'relative', '', undefined, null, 7]) {
    assert.equal(access.chosenFolder(bad), null, String(bad));
    assert.equal(access.chosenBundle(bad), null, String(bad));
    assert.equal(access.newTarget({ folder: bad, name: 'Song' }, documents), null, String(bad));
    assert.equal(access.opened(bad, false, []), null, String(bad));
  }
  assert.deepEqual(fs.asked, []);
  // Browse… opens where it last answered, else at the default.
  assert.equal(access.browseFrom(documents), documents);
  access.chosenFolder(at('Elsewhere'));
  assert.equal(access.browseFrom(documents), at('Elsewhere'));
});

test('a bundle is opened only at a path the shell issued: a new target, the Open dialog or a recent entry', () => {
  const fs = new CountingFs();
  const access = new ProjectAccess(fs);
  const documents = at('Documents');
  const made = access.newTarget({ folder: documents, name: 'Song' }, documents)!.path!;
  const picked = at('Old', 'Picked.siann');
  const listed = at('Old', 'Listed.siann');
  const invented = at('Invented', 'x.siann');
  fs.asked.length = 0;
  // Never issued: refused, whatever the renderer says of it.
  assert.equal(access.opened(invented, true, [entry(listed)]), null);
  assert.equal(access.opened(invented, false, [entry(listed)]), null);
  // A new target the engine created: the folder of the next New is its folder.
  assert.deepEqual(access.opened(made, true, []), { bundle: made, folder: documents });
  // The same path opened later is no New: the folder stays as it is.
  assert.deepEqual(access.opened(made, false, []), { bundle: made, folder: null });
  // The Open dialog's and a recent entry: opened, and never a folder for New, even claimed created.
  assert.equal(access.chosenBundle(picked), picked);
  assert.deepEqual(access.opened(picked, true, []), { bundle: picked, folder: null });
  assert.deepEqual(access.opened(listed, true, [entry(listed)]), { bundle: listed, folder: null });
  assert.equal(access.opened(listed, false, []), null, 'no longer in the record');
  // A name with no path, or a taken one, issues nothing new.
  assert.equal(access.newTarget({ folder: documents, name: 'a/b' }, documents)?.path, null);
  assert.deepEqual(fs.asked, [], 'opened asks nothing of the disk');
});

test('issued paths compare as the file system does: without case on Windows and macOS', () => {
  const documents = at('Documents');
  for (const platform of ['win32', 'darwin'] as const) {
    const access = new ProjectAccess(new CountingFs(), platform);
    const made = access.newTarget({ folder: documents.toUpperCase(), name: 'Song' }, documents)!.path!;
    assert.notEqual(access.opened(made.toLowerCase(), true, []), null, platform);
  }
  const access = new ProjectAccess(new CountingFs(), 'linux');
  assert.equal(access.newTarget({ folder: documents.toUpperCase(), name: 'Song' }, documents), null);
  const made = access.newTarget({ folder: documents, name: 'Song' }, documents)!.path!;
  assert.equal(access.opened(made.toUpperCase(), true, []), null);
});

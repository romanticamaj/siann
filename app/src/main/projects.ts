// The shell's record of projects and its launch choice (m5b-ui-project,
// m5c-ui-start-projects; architecture spec, "Process model", "Session at
// launch"). Pure over an injected file system, so the unit tests need no disk.
// The file system has no delete and no rename: the record is the only file
// written here, and nothing on disk is removed or overwritten for a project.
//
// The record is <userData>/recent-projects.json, {"schema": "siann.recent.v2",
// "recent": [{"path": <absolute bundle path>, "openedAt": <ISO time or
// null>}, ...], "folder": <absolute folder>}: at most RECENT_MAX entries,
// newest first, deduplicated; the first is the bundle opened last; "folder"
// is the folder of the last New (absent until then). A v1 file
// ({"recent": [<path>, ...]}) is read with every time null. A malformed file,
// another schema and an entry that is not an absolute path are ignored. An
// entry whose session.json is gone stays in the record and is reported
// missing: only Remove from list (forgetRecent) and the limit remove one.
//
// The bundle the engine is launched on, in this order: SIANN_SESSION_DIR
// (tests) gives <dir>/Untitled.siann and no start view; else the bundle opened
// last, when its session.json exists; else, with no record at all, the M0
// default <userData>/sessions/Untitled.siann when it exists, adopted as the
// last bundle; else the scratch bundle <userData>/start.siann with the
// renderer's start view. The scratch bundle is never recent.

import * as path from 'node:path';

export const RECENT_SCHEMA = 'siann.recent.v2';
const RECENT_V1 = 'siann.recent.v1';
export const RECENT_MAX = 10;
export const RECENT_FILE = 'recent-projects.json';
export const SCRATCH_BUNDLE = 'start.siann';
// The longest project name the form takes, in UTF-16 code units.
export const NAME_MAX = 64;
// The bundle the shell passed before m5b-ui-project, under userData.
const M0_BUNDLE = path.join('sessions', 'Untitled.siann');
const SESSION_FILE = 'session.json';
const BUNDLE_SUFFIX = '.siann';
// The highest N the free name tries ("name N").
const FREE_MAX = 999;

export interface ProjectsFs {
  // The file's text, or null when it cannot be read.
  readText(file: string): string | null;
  writeText(file: string, text: string): void;
  isFile(file: string): boolean;
  isDirectory(dir: string): boolean;
  // Anything at the path: a file, a folder, a link.
  exists(target: string): boolean;
}

export interface RecentEntry {
  readonly path: string;
  // When it was last opened or created (ISO 8601), null when unknown (v1).
  readonly openedAt: string | null;
}

export interface RecentRecord {
  readonly recent: readonly RecentEntry[];
  // The folder of the last New, null until then.
  readonly folder: string | null;
}

// One row of the start view's list and the menus (window.siann.project.state()).
export interface RecentState {
  readonly path: string;
  readonly name: string;
  readonly folder: string;
  readonly openedAt: string | null;
  readonly missing: boolean;
}

export interface LaunchChoice {
  readonly bundle: string;
  // The renderer shows the start view (the bundle is the scratch one).
  readonly startView: boolean;
  // The record as it stands after the choice.
  readonly record: RecentRecord;
  // The record must be written (the M0 bundle adopted).
  readonly write: boolean;
}

export type NameReason = 'empty' | 'long' | 'control' | 'character' | 'trailing' | 'device';

export interface NewTarget {
  readonly folder: string;
  // <folder>/<name>.siann, null when the name cannot be a folder name.
  readonly path: string | null;
  // Something is at the path already.
  readonly exists: boolean;
  // The name to offer: the name itself when free, else the first free
  // "name N" (from 2; from 1 for the numbered default); null with a reason.
  readonly free: string | null;
  readonly reason: NameReason | null;
}

// The path as one entry: resolved, without a trailing separator.
export function normal(bundle: string): string {
  const resolved = path.resolve(bundle);
  const root = path.parse(resolved).root;
  return resolved.length > root.length ? resolved.replace(/[\\/]+$/, '') : resolved;
}

// Windows and macOS file systems compare names without case by default.
export function same(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase();
}

const SEPARATOR = /[\\/]/;

// A share or a Windows device namespace, whichever separators it mixes: two
// leading separators (\\server\share, //server, \\?\UNC\..., \\?\C:\...,
// \\.\pipe\...) and the NT object namespace (\??\...); on Windows also one
// leading separator before a segment of dots or question marks (\.\pipe,
// \?\C:), a device prefix with a separator missing. The engine's rule for
// the paths it is given (native/libs/model, isShareOrDevicePath; Protocol v0
// item 21), applied here to the text alone, before any file system call.
export function isShareOrDevicePath(value: string, platform: NodeJS.Platform = process.platform): boolean {
  const separator = (i: number) => i < value.length && SEPARATOR.test(value[i]!);
  if (separator(0) && separator(1)) return true;
  if (separator(0) && value[1] === '?' && value[2] === '?' && separator(3)) return true;
  if (platform === 'win32' && separator(0)) {
    const first = value.slice(1).split(SEPARATOR)[0]!;
    if (first.length > 0 && /^[.?]+$/.test(first)) return true;
  }
  return false;
}

// A path the shell stores, stats or hands to the engine: absolute, local (no
// share, no device path), and on Windows on a named drive.
export function isBundlePath(value: unknown, platform: NodeJS.Platform = process.platform): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return false;
  if (isShareOrDevicePath(value, platform)) return false;
  // \Songs is absolute for Node on Windows, on whichever drive is current: not a path to keep.
  if (platform === 'win32' && path.sep === '\\' && !/^[A-Za-z]:[\\/]/.test(value)) return false;
  return path.isAbsolute(value);
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value) && !Number.isNaN(Date.parse(value));
}

// The bundle at the front, once, opened `now`; at most RECENT_MAX. The scratch
// bundle, when named, is never added.
export function addRecent(list: readonly RecentEntry[], bundle: string, now: Date, scratch?: string, platform: NodeJS.Platform = process.platform): RecentEntry[] {
  const entry = normal(bundle);
  if (scratch !== undefined && same(entry, normal(scratch), platform)) return [...list];
  return [{ path: entry, openedAt: now.toISOString() }, ...list.filter((other) => !same(other.path, entry, platform))].slice(0, RECENT_MAX);
}

// Remove from list: the one entry, nothing on disk.
export function forgetRecent(list: readonly RecentEntry[], bundle: string, platform: NodeJS.Platform = process.platform): RecentEntry[] {
  const entry = normal(bundle);
  return list.filter((other) => !same(other.path, entry, platform));
}

export function parseRecent(text: string | null, platform: NodeJS.Platform = process.platform): RecentRecord {
  const none: RecentRecord = { recent: [], folder: null };
  if (text === null) return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return none;
  }
  if (parsed === null || typeof parsed !== 'object') return none;
  const record = parsed as { schema?: unknown; recent?: unknown; folder?: unknown };
  const v1 = record.schema === RECENT_V1;
  if ((!v1 && record.schema !== RECENT_SCHEMA) || !Array.isArray(record.recent)) return none;
  const out: RecentEntry[] = [];
  for (const raw of record.recent) {
    const value = v1 ? raw : raw !== null && typeof raw === 'object' ? (raw as { path?: unknown }).path : undefined;
    if (!isBundlePath(value, platform)) continue;
    const bundle = normal(value);
    if (out.some((other) => same(other.path, bundle, platform))) continue;
    const openedAt = v1 ? null : (raw as { openedAt?: unknown }).openedAt;
    out.push({ path: bundle, openedAt: isInstant(openedAt) ? openedAt : null });
  }
  const folder = !v1 && isBundlePath(record.folder, platform) ? normal(record.folder) : null;
  return { recent: out.slice(0, RECENT_MAX), folder };
}

export function serializeRecent(record: RecentRecord): string {
  const body = { schema: RECENT_SCHEMA, recent: record.recent.map((e) => ({ path: e.path, openedAt: e.openedAt })), ...(record.folder ? { folder: record.folder } : {}) };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export function writeRecord(userData: string, record: RecentRecord, fs: Pick<ProjectsFs, 'writeText'>): void {
  fs.writeText(recentFile(userData), serializeRecent(record));
}

export function bundleExists(bundle: string, fs: Pick<ProjectsFs, 'isFile'>): boolean {
  return fs.isFile(path.join(bundle, SESSION_FILE));
}

// The rows the renderer lists: every entry, the gone ones marked missing.
export function recentState(list: readonly RecentEntry[], fs: Pick<ProjectsFs, 'isFile'>): RecentState[] {
  return list.map((e) => ({ path: e.path, name: bundleName(e.path), folder: path.dirname(e.path), openedAt: e.openedAt, missing: !bundleExists(e.path, fs) }));
}

// "Night Drive" for .../Night Drive.siann.
export function bundleName(bundle: string): string {
  const base = path.basename(bundle);
  return base.toLowerCase().endsWith(BUNDLE_SUFFIX) && base.length > BUNDLE_SUFFIX.length ? base.slice(0, -BUNDLE_SUFFIX.length) : base;
}

export function recentFile(userData: string): string {
  return path.join(userData, RECENT_FILE);
}

export function scratchBundle(userData: string): string {
  return path.join(userData, SCRATCH_BUNDLE);
}

const RESERVED = /[<>:"/\\|?*]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// Why `name` cannot be a folder name on any of the three platforms, or null.
export function nameReason(name: string): NameReason | null {
  if (name.trim() === '') return 'empty';
  if (name.length > NAME_MAX) return 'long';
  if (CONTROL.test(name)) return 'control';
  if (RESERVED.test(name)) return 'character';
  if (/[. ]$/.test(name)) return 'trailing';
  if (DEVICE.test(name)) return 'device';
  return null;
}

// The new project's target: the shell makes the path, so the renderer never
// builds one. Null when the folder is not an absolute local path (a share
// or a device path is refused before the disk is asked) or the name no string.
export function newTarget(request: { folder: unknown; name: unknown; numbered?: boolean }, fs: Pick<ProjectsFs, 'exists'>, platform: NodeJS.Platform = process.platform): NewTarget | null {
  if (!isBundlePath(request.folder, platform) || typeof request.name !== 'string') return null;
  const folder = normal(request.folder);
  const name = request.name;
  const reason = nameReason(name);
  if (reason !== null) return { folder, path: null, exists: false, free: null, reason };
  const at = (candidate: string) => path.join(folder, `${candidate}${BUNDLE_SUFFIX}`);
  const target = at(name);
  const exists = fs.exists(target);
  let free: string | null = name;
  if (request.numbered || exists) {
    free = null;
    for (let n = request.numbered ? 1 : 2; n <= FREE_MAX; n += 1) {
      const candidate = `${name} ${n}`;
      if (candidate.length > NAME_MAX) break;
      if (!fs.exists(at(candidate))) {
        free = candidate;
        break;
      }
    }
  }
  return { folder, path: target, exists, free, reason: null };
}

// The form's folder: the folder of the last New while it is a directory, else
// Documents (`override`, SIANN_PROJECTS_DIR, stands in for it in tests).
export function defaultFolder(options: { kept: string | null; documents: string; override?: string }, fs: Pick<ProjectsFs, 'isDirectory'>): string {
  if (options.kept && fs.isDirectory(options.kept)) return options.kept;
  return options.override ?? options.documents;
}

export function launchSession(options: { sessionDir?: string; userData: string; fs: ProjectsFs; platform?: NodeJS.Platform }): LaunchChoice {
  const { fs, userData } = options;
  const platform = options.platform ?? process.platform;
  const text = fs.readText(recentFile(userData));
  const record = parseRecent(text, platform);
  if (options.sessionDir) {
    return { bundle: path.join(options.sessionDir, 'Untitled.siann'), startView: false, record, write: false };
  }
  const last = record.recent[0];
  if (last !== undefined && bundleExists(last.path, fs)) return { bundle: last.path, startView: false, record, write: false };
  if (text === null) {
    const old = path.join(userData, M0_BUNDLE);
    if (bundleExists(old, fs)) return { bundle: old, startView: false, record: { recent: [{ path: old, openedAt: null }], folder: null }, write: true };
  }
  return { bundle: scratchBundle(userData), startView: true, record, write: false };
}

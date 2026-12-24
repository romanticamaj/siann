// Which paths the shell takes from the renderer (m5c-ui-start-projects; UI
// redesign 11.1, "Paths from the renderer"). The renderer shows paths and
// hands them back; it is not trusted to make one. A new project's folder is
// the default folder or one this run's Browse… returned; a bundle is reported
// opened only at a path the shell issued (a new project's target, the Open
// dialog's answer, an entry of the record); and the folder kept for the next
// New is only ever the folder of such a target. A share or a Windows device
// path is refused everywhere, before any file system call (projects.ts,
// isBundlePath). Pure: main.ts holds one instance for the run.

import * as path from 'node:path';

import { isBundlePath, newTarget, normal, same, type NewTarget, type ProjectsFs, type RecentEntry } from './projects';

// The new targets remembered: the form asks for one per keystroke, and Create
// reports the one it asked for last.
const TARGETS_MAX = 32;

export interface Opened {
  readonly bundle: string;
  // The folder to keep for the next New: a created target's, else null (unchanged).
  readonly folder: string | null;
}

export class ProjectAccess {
  readonly #fs: Pick<ProjectsFs, 'exists'>;
  readonly #platform: NodeJS.Platform;
  // Folders Browse… returned in this run, the last one last.
  readonly #folders: string[] = [];
  // Bundles the Open dialog returned in this run.
  readonly #bundles: string[] = [];
  // Paths newTarget made in this run, the newest last.
  #targets: string[] = [];

  constructor(fs: Pick<ProjectsFs, 'exists'>, platform: NodeJS.Platform = process.platform) {
    this.#fs = fs;
    this.#platform = platform;
  }

  #has(list: readonly string[], value: string): boolean {
    return list.some((other) => same(other, value, this.#platform));
  }

  // Where Browse… opens: the folder it answered last, else the default.
  browseFrom(defaultFolder: string): string {
    return this.#folders[this.#folders.length - 1] ?? defaultFolder;
  }

  // Browse…'s answer: the folder, allowed for a new project from now on; null when it is no local folder.
  chosenFolder(chosen: unknown): string | null {
    if (!isBundlePath(chosen, this.#platform)) return null;
    const folder = normal(chosen);
    const at = this.#folders.findIndex((other) => same(other, folder, this.#platform));
    if (at >= 0) this.#folders.splice(at, 1);
    this.#folders.push(folder);
    return folder;
  }

  // The Open dialog's answer: the bundle, which may be reported opened; null when it is no local path.
  chosenBundle(chosen: unknown): string | null {
    if (!isBundlePath(chosen, this.#platform)) return null;
    const bundle = normal(chosen);
    if (!this.#has(this.#bundles, bundle)) this.#bundles.push(bundle);
    return bundle;
  }

  // The form's name in a folder. Null, with the disk not asked, unless the
  // folder is the default or one Browse… returned.
  newTarget(request: { folder: unknown; name: unknown; numbered?: boolean }, defaultFolder: string): NewTarget | null {
    if (!isBundlePath(request.folder, this.#platform)) return null;
    const folder = normal(request.folder);
    if (!same(folder, normal(defaultFolder), this.#platform) && !this.#has(this.#folders, folder)) return null;
    const target = newTarget(request, this.#fs, this.#platform);
    if (target && target.path !== null && !target.exists) {
      this.#targets = [...this.#targets.filter((other) => !same(other, target.path!, this.#platform)), target.path].slice(-TARGETS_MAX);
    }
    return target;
  }

  // The renderer reports the engine created or opened `bundle`. Null unless
  // the shell issued the path; `folder` only for a created new target.
  opened(bundle: unknown, created: unknown, recent: readonly RecentEntry[]): Opened | null {
    if (!isBundlePath(bundle, this.#platform)) return null;
    const entry = normal(bundle);
    const target = this.#has(this.#targets, entry);
    if (!target && !this.#has(this.#bundles, entry) && !recent.some((other) => same(other.path, entry, this.#platform))) return null;
    return { bundle: entry, folder: target && created === true ? path.dirname(entry) : null };
  }
}

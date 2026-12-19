// The shell's half of the export (m5c-ui-export; architecture spec, "Process
// model"): whether a render's file exists, and what the file manager shows.
// The renderer sends a render's name or "project", never a path; the path is
// made here, under the bundle the engine serves and only for a name the
// engine accepts (protocol-core-v0.md, render.start), so it cannot leave the
// bundle. Pure over an injected file system, for the tests.

import * as path from 'node:path';

export interface ExportsFs {
  exists(file: string): boolean;
}

const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

// <bundle>/renders/<name>.wav, or null.
export function renderFile(bundle: string | null, name: unknown): string | null {
  if (bundle === null || typeof name !== 'string' || !NAME_RE.test(name) || name === '.' || name === '..') return null;
  return path.join(bundle, 'renders', `${name}.wav`);
}

// Null when there is no bundle to look in, or the name is not one.
export function renderExists(bundle: string | null, name: unknown, fs: ExportsFs): boolean | null {
  const file = renderFile(bundle, name);
  return file === null ? null : fs.exists(file);
}

// The path shell.showItemInFolder gets: the open bundle or one of its renders, when it exists.
export function showTarget(bundle: string | null, target: unknown, fs: ExportsFs): string | null {
  if (typeof target !== 'object' || target === null) return null;
  const { kind, name } = target as { kind?: unknown; name?: unknown };
  const file = kind === 'project' ? bundle : kind === 'render' ? renderFile(bundle, name) : null;
  return file !== null && fs.exists(file) ? file : null;
}

// The picker's recently used plugins (m5c-ui-inserts; UI redesign 11.1,
// "Inserts and the plugin picker", D3): kept per computer in one localStorage
// key (siann.plugins.recent.v1) as a list of {format, path}, newest first, at
// most five. An insert that succeeded records its install. The stored value
// is untrusted: whatever does not parse is dropped. Storage is injected and
// every access is guarded, as the layout store's: a private window, blocked
// site data or a full quota leave the list working in memory, unsaved.
//
// Framework-free; the picker (mixer/picker.ts) reads it.

import type { RegistryEntry } from '../model/plugin-actions';

export const RECENT_KEY = 'siann.plugins.recent.v1';
export const RECENT_MAX = 5;

export interface RecentEntry {
  readonly format: string;
  readonly path: string;
}

export interface RecentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface RecentPlugins {
  // Newest first.
  list(): readonly RecentEntry[];
  record(install: RecentEntry): void;
  // The registry's own entries for the recent installs it still lists, newest first.
  recentOf(installs: readonly RegistryEntry[]): RegistryEntry[];
}

const same = (a: RecentEntry, b: RecentEntry) => a.format === b.format && a.path === b.path;

export function parseRecent(raw: string | null): RecentEntry[] {
  if (raw === null || raw === '') return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const out: RecentEntry[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue;
    const { format, path } = item as Record<string, unknown>;
    if (typeof format !== 'string' || format === '' || typeof path !== 'string' || path === '') continue;
    const entry = Object.freeze({ format, path });
    if (out.some((e) => same(e, entry))) continue;
    out.push(entry);
    if (out.length === RECENT_MAX) break;
  }
  return out;
}

export function createRecentPlugins(options: { storage: RecentStorage | null }): RecentPlugins {
  const { storage } = options;
  let stored: string | null = null;
  try {
    stored = storage?.getItem(RECENT_KEY) ?? null;
  } catch {
    stored = null;
  }
  let entries: readonly RecentEntry[] = Object.freeze(parseRecent(stored));
  return {
    list: () => entries,
    record(install) {
      const entry = Object.freeze({ format: install.format, path: install.path });
      entries = Object.freeze([entry, ...entries.filter((e) => !same(e, entry))].slice(0, RECENT_MAX));
      try {
        storage?.setItem(RECENT_KEY, JSON.stringify(entries));
      } catch {
        // Kept in memory only.
      }
    },
    recentOf(installs) {
      return entries.map((e) => installs.find((i) => same(i, e))).filter((i): i is RegistryEntry => i !== undefined);
    },
  };
}

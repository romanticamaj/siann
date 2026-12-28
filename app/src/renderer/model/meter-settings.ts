// The Meter tab's settings (m5c-ui-media-meter; UI redesign 11.1, "The Meter
// tab"): the loudness target (-14, -16 or -23 LUFS), whether the integrated
// loudness and the peaks reset when playback starts, and how long a peak
// line holds (1.5 s, or until reset). Kept on this computer: localStorage
// under siann.meter.v1, read once, written on every change; a missing or bad
// field falls back to its default.

export const METER_KEY = 'siann.meter.v1';

export const TARGETS = [-14, -16, -23] as const;
export type LoudnessTarget = (typeof TARGETS)[number];
export type HoldMode = 'timed' | 'reset';

export interface MeterSettings {
  readonly target: LoudnessTarget;
  readonly resetOnPlay: boolean;
  readonly hold: HoldMode;
}

export const DEFAULT_METER_SETTINGS: MeterSettings = Object.freeze({ target: -14, resetOnPlay: true, hold: 'timed' });

export function parseMeterSettings(raw: string | null): MeterSettings {
  if (!raw) return DEFAULT_METER_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_METER_SETTINGS;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_METER_SETTINGS;
  const { target, resetOnPlay, hold } = value as Record<string, unknown>;
  return {
    target: (TARGETS as readonly unknown[]).includes(target) ? (target as LoudnessTarget) : DEFAULT_METER_SETTINGS.target,
    resetOnPlay: typeof resetOnPlay === 'boolean' ? resetOnPlay : DEFAULT_METER_SETTINGS.resetOnPlay,
    hold: hold === 'timed' || hold === 'reset' ? hold : DEFAULT_METER_SETTINGS.hold,
  };
}

export function serialiseMeterSettings(settings: MeterSettings): string {
  return JSON.stringify({ target: settings.target, resetOnPlay: settings.resetOnPlay, hold: settings.hold });
}

export interface MeterStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class MeterSettingsStore {
  readonly #storage: MeterStorage | null;
  readonly #listeners = new Set<() => void>();
  #settings: MeterSettings;

  constructor(storage: MeterStorage | null) {
    this.#storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(METER_KEY) ?? null;
    } catch {
      raw = null;
    }
    this.#settings = parseMeterSettings(raw);
  }

  getSnapshot = (): MeterSettings => this.#settings;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  set(change: Partial<MeterSettings>): void {
    const next = parseMeterSettings(serialiseMeterSettings({ ...this.#settings, ...change }));
    const now = this.#settings;
    if (next.target === now.target && next.resetOnPlay === now.resetOnPlay && next.hold === now.hold) return;
    this.#settings = next;
    try {
      this.#storage?.setItem(METER_KEY, serialiseMeterSettings(next));
    } catch {
      // Storage refused: the change holds for this window only.
    }
    for (const listener of [...this.#listeners]) listener();
  }
}

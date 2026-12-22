// The monitoring latency the Inspector shows under Routing while the selected
// track monitors (m5c-ui-record-path; UI redesign 11.1): engine.status's
// monitorRoundTripFrames, in session frames, as milliseconds at the session
// rate with one decimal, in the status bar's latency form
// (status.latencyValue). Null while the track does not monitor or the engine
// has no figure (no input open). Framework-free.

import type { T } from '../i18n/t';

export function monitorLatency(frames: number | null, sampleRate: number, monitoring: boolean, t: T): string | null {
  if (!monitoring || frames === null || !Number.isFinite(frames) || frames < 0 || !(sampleRate > 0)) return null;
  return t('status.latencyValue', { ms: ((frames / sampleRate) * 1000).toFixed(1) });
}

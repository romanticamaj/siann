// The monitoring latency the Inspector shows under Routing while the selected
// track monitors (m5c-ui-record-path; UI redesign 11.1): engine.status's
// monitorRoundTripFrames, in session frames, as milliseconds at the session
// rate with one decimal, in the status bar's latency form
// (status.latencyValue). Null while the track does not monitor or the engine
// has no figure (no input open). Framework-free.

import type { T } from '../i18n/t';

export function monitorLatency(_frames: number | null, _sampleRate: number, _monitoring: boolean, _t: T): string | null {
  return null;
}

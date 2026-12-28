// Take audition (UI redesign 3.5 (f); architecture spec, "Proposal audition
// (A/B)" and Protocol v0 item 47): a take lane's listen button plays that take
// in place of the track's chosen one without choosing it. The engine does it
// (audition.take): no revision, no plan, the document unchanged. A press is
// one request: audition.take for a take that is not heard, audition.hear main
// for the one that is; Escape sends the latter while a take is heard. What is
// heard comes from the engine (audition.changed, session.inspect, through the
// PlanStore), never from the press. Framework-free.

import type { CapabilitySelector } from '../model/capabilities';
import type { HeardTake } from '../model/plan-store';

export interface AuditionRequest {
  readonly method: 'audition.take' | 'audition.hear';
  readonly params: Record<string, unknown>;
}

// The listen button exists only on an engine that can play a take and stop it.
export function takeAuditionGate(can: CapabilitySelector): boolean {
  return can.has('audition.take') && can.has('audition.hear') && can.feature('auditionTake');
}

export function isHeardTake(heard: HeardTake | null, trackId: string, lane: number): boolean {
  return heard !== null && heard.trackId === trackId && heard.lane === lane;
}

const HEAR_MAIN: AuditionRequest = Object.freeze({ method: 'audition.hear', params: Object.freeze({ side: 'main' }) });

// A press on a lane's listen button.
export function listenRequest(heard: HeardTake | null, trackId: string, lane: number): AuditionRequest {
  return isHeardTake(heard, trackId, lane) ? HEAR_MAIN : { method: 'audition.take', params: { trackId, lane } };
}

// Escape: main is heard again; nothing while no take is heard.
export function stopRequest(heard: HeardTake | null): AuditionRequest | null {
  return heard === null ? null : HEAR_MAIN;
}

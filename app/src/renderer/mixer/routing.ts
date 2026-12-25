// Output routing and the capability gates of the buses, the sends and the
// rack switches (m5b-ui-sends-buses; UI redesign 3.0, 3.4; 10.11, 25).
//
// An output selector lists the master first, then the buses in busOrder: on
// a track every bus, on a bus every other bus. On a bus's menu a bus whose
// output already reaches the owner, directly or through other buses, would
// close a loop (m5c-ui-sends; 3.4, 11.1): its choice carries the name of the
// bus it outputs to, the reason's target, and the menu disables it. The
// engine's routing_cycle stays the rule, for a change from elsewhere that
// closes the loop first. A track's choices never loop: nothing routes into a
// track.
//
// The gates (3.0): bus strips, the bus menu items and every output selector
// need features.buses (an output selector also its command); the sends
// racks and the Inspector's Sends section need features.sends and send.add
// (and buses to send to). A rack switch is rendered only where its rack can
// be; a stored rack the engine cannot show reads as none lit. Framework-free.

import type { CapabilitySelector } from '../model/capabilities';
import type { BusEntity, TrackEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { RACKS, type Rack } from '../shell/layout';
import { pluginsListed } from './inserts';

export type OutputOwner = { readonly kind: 'track'; readonly id: string } | { readonly kind: 'bus'; readonly id: string };

// A choice of a selector: a bus, or the master (busId null, its name the
// catalog's). loop: the name of the bus this one outputs to when choosing it
// would close a loop, else null.
export interface OutputChoice {
  readonly busId: string | null;
  readonly name: string | null;
  readonly loop: string | null;
}

const MASTER: OutputChoice = Object.freeze({ busId: null, name: null, loop: null });

const busOf = (snapshot: Snapshot, id: string) => snapshot.entities[`bus:${id}`] as BusEntity | undefined;

// Whether the output chain from a bus reaches the owner (a missing bus or a
// chain that loops elsewhere ends the walk).
function reaches(snapshot: Snapshot, from: string, owner: string): boolean {
  const seen = new Set<string>();
  let at: string | null = from;
  while (at !== null && !seen.has(at)) {
    if (at === owner) return true;
    seen.add(at);
    at = busOf(snapshot, at)?.output?.busId ?? null;
  }
  return false;
}

export function outputChoices(snapshot: Snapshot, owner: OutputOwner): OutputChoice[] {
  const buses = snapshot.busOrder
    .filter((id) => !(owner.kind === 'bus' && id === owner.id))
    .map((id) => busOf(snapshot, id))
    .filter((bus): bus is BusEntity => bus !== undefined)
    .map((bus) => {
      const target = bus.output?.busId ?? null;
      const loop = owner.kind === 'bus' && target !== null && reaches(snapshot, target, owner.id) ? (busOf(snapshot, target)?.name ?? target) : null;
      return { busId: bus.id, name: bus.name, loop };
    });
  return [MASTER, ...buses];
}

// The bus the owner outputs to, or null for the master.
export function outputOf(snapshot: Snapshot, owner: OutputOwner): string | null {
  const entity = snapshot.entities[`${owner.kind}:${owner.id}`] as TrackEntity | BusEntity | undefined;
  return entity?.output?.busId ?? null;
}

export function busesListed(can: CapabilitySelector): boolean {
  return can.feature('buses');
}

export function routingListed(can: CapabilitySelector): boolean {
  return busesListed(can) && can.command('track.set_output');
}

export function sendsListed(can: CapabilitySelector): boolean {
  return busesListed(can) && can.feature('sends') && can.command('send.add');
}

export type RackAvailability = Readonly<Record<Rack, boolean>>;

export function availableRacks(can: CapabilitySelector): RackAvailability {
  return { routing: routingListed(can), inserts: pluginsListed(can), sends: sendsListed(can) };
}

// The racks the strips show (m5c-ui-mixconsole; UI redesign 3.4): the lit
// ones the engine can show, in the fixed order Routing, Inserts, Sends
// whatever order they were lit in; none, an empty list (no rack row).
export function shownRacks(stored: readonly Rack[], available: RackAvailability): Rack[] {
  return RACKS.filter((rack) => stored.includes(rack) && available[rack]);
}

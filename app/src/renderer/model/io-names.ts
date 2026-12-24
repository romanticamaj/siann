// The names of a device's inputs and outputs (m5c-ui-io-names; UI redesign
// 11.1, "Names, pairs and levels"; the UX review's audio-setup/report.md,
// module 2, and its mockup's rowsHTML() and menuHTML()). Pure functions over
// a side's channel count, the driver's channel names (engine.devices
// inputChannelNames / outputChannelNames) and the entry the shell keeps for
// the device (architecture spec, "Process model", the record's `io` object).
//
// - A pair starts on an even 0-based channel (1/2, 3/4, ...); the last
//   channel of an odd count is alone. Output pairs start linked, input
//   channels unlinked; a kept `pairs` list replaces the default.
// - Linking takes the first channel's name, else the second's, or the stem
//   of the split names; unlinking a named pair gives "{name} L" and
//   "{name} R" (the catalog's io.left and io.right).
// - A port reads as its number ("1", "3/4") then its name: the user's; for a
//   mono port of a linked pair the pair's name with L or R; else the
//   driver's (a stereo port: the two names without their trailing numbers
//   when those agree, else both joined by " + "); else the numbered default.
//   With no input open the names are the numbered defaults.
// - A name is one the shell keeps (main/audio-choice.ts, parseIoEntry):
//   trimmed, at most 64 characters, without control characters. The shell
//   refuses a device's whole entry for one name that is not, so every name
//   made here follows the rule: a typed or pasted name is cleaned, and a
//   split name shortens its stem to leave room for L or R.
// - A name never changes the document: nothing here builds a request.

import type { T } from '../i18n/t';
import { inputPorts, type InputPort } from './input-ports';

export type Side = 'inputs' | 'outputs';

export interface IoSide {
  readonly names: Readonly<Record<string, string>>;
  readonly pairs?: readonly number[];
  readonly main?: number;
}

export interface IoEntry {
  readonly inputs?: IoSide;
  readonly outputs?: IoSide;
}

export type DriverNames = ReadonlyArray<string | null> | null;

export interface PortRow {
  // The 0-based channels the row stands for: one, or a linked pair's two.
  readonly channels: readonly number[];
  readonly number: string;
  readonly driver: string;
  readonly name: string;
  readonly placeholder: string;
}

export interface PortGroup {
  // The group's first channel (0-based).
  readonly first: number;
  readonly linked: boolean;
  // A link button: a pair (linked or not); a lone last channel has none.
  readonly canLink: boolean;
  readonly rows: readonly PortRow[];
}

// What a port's name is made of: the open input's channel count (null with
// none open), the driver's names and the kept side.
export interface PortNaming {
  readonly open: number | null;
  readonly driver: DriverNames;
  readonly side?: IoSide | undefined;
}

// The shell's rule for a kept name (MAX_PORT_NAME and CONTROL of main/audio-choice.ts).
export const PORT_NAME_MAX = 64;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]+/g;
const clip = (name: string, max: number) => [...name].slice(0, Math.max(0, max)).join('').trimEnd();

// A typed or pasted name as the shell keeps it: control characters become a space, trimmed, 64 characters.
export function cleanPortName(name: string): string {
  return clip(name.replace(CONTROLS, ' ').trim(), PORT_NAME_MAX);
}

const count = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

// The linked pairs' first channels.
export function linkedPairs(side: Side, channels: number, kept?: IoSide): number[] {
  const n = count(channels);
  const all: number[] = [];
  for (let first = 0; first + 1 < n; first += 2) all.push(first);
  if (kept?.pairs) return all.filter((first) => kept.pairs!.includes(first));
  return side === 'outputs' ? all : [];
}

const isLinked = (side: Side, channels: number, kept: IoSide | undefined, first: number) => linkedPairs(side, channels, kept).includes(first);

export function portNumber(port: { readonly port: number; readonly channels: number }): string {
  return port.channels === 2 ? `${port.port + 1}/${port.port + 2}` : String(port.port + 1);
}

const stripNumber = (name: string) => name.replace(/\s*\d+$/, '');

// Two names as one: their common stem when both carry a trailing number, else joined.
function joined(a: string, b: string): string {
  if (!a || !b) return a || b;
  const stem = stripNumber(a);
  if (stem && stem !== a && stem === stripNumber(b)) return stem;
  return `${a} + ${b}`;
}

const driverOf = (driver: DriverNames, channel: number) => driver?.[channel] ?? '';
const nameOf = (side: IoSide | undefined, channel: number) => side?.names[String(channel)] ?? '';

// The stem of split names ("Keys L", "Keys R" -> "Keys"), or null.
function splitStem(left: string, right: string, t: T): string | null {
  for (const [l, r] of [
    [t('io.left', { name: '\u0000' }), t('io.right', { name: '\u0000' })],
    [t('io.left', { name: '\u0000' }).replace(/\s/g, ''), t('io.right', { name: '\u0000' }).replace(/\s/g, '')],
  ] as const) {
    const [lp, ls] = l.split('\u0000') as [string, string];
    const [rp, rs] = r.split('\u0000') as [string, string];
    if (left.startsWith(lp) && left.endsWith(ls) && right.startsWith(rp) && right.endsWith(rs)) {
      const a = left.slice(lp.length, left.length - ls.length);
      const b = right.slice(rp.length, right.length - rs.length);
      if (a && a === b) return a;
    }
  }
  return null;
}

function defaultName(side: Side, channels: readonly number[], t: T): string {
  const first = String(channels[0]! + 1);
  if (channels.length === 2) return t(side === 'inputs' ? 'io.inPair' : 'io.outPair', { first, second: String(channels[0]! + 2) });
  return t(side === 'inputs' ? 'io.in' : 'io.out', { n: first });
}

function row(side: Side, channels: readonly number[], driver: DriverNames, kept: IoSide | undefined, t: T): PortRow {
  const pair = channels.length === 2;
  return {
    channels,
    number: pair ? `${channels[0]! + 1}/${channels[1]! + 1}` : String(channels[0]! + 1),
    driver: pair ? joined(driverOf(driver, channels[0]!), driverOf(driver, channels[1]!)) : driverOf(driver, channels[0]!),
    name: nameOf(kept, channels[0]!),
    placeholder: defaultName(side, channels, t),
  };
}

// The rows Studio Setup lists for a side.
export function portGroups(side: Side, channels: number, driver: DriverNames, kept: IoSide | undefined, t: T): PortGroup[] {
  const n = count(channels);
  const groups: PortGroup[] = [];
  for (let first = 0; first < n; first += 2) {
    if (first + 1 >= n) {
      groups.push({ first, linked: false, canLink: false, rows: [row(side, [first], driver, kept, t)] });
    } else if (isLinked(side, n, kept, first)) {
      groups.push({ first, linked: true, canLink: true, rows: [row(side, [first, first + 1], driver, kept, t)] });
    } else {
      groups.push({ first, linked: false, canLink: true, rows: [row(side, [first], driver, kept, t), row(side, [first + 1], driver, kept, t)] });
    }
  }
  return groups;
}

function withNames(kept: IoSide | undefined, names: Record<string, string>, pairs: number[] | undefined): IoSide {
  return { names, ...(pairs !== undefined ? { pairs } : kept?.pairs ? { pairs: [...kept.pairs] } : {}), ...(kept?.main !== undefined ? { main: kept.main } : {}) };
}

// Links the pair at `first`: one name, the first channel's, else the second's, or the split names' stem.
export function linkPair(side: Side, channels: number, kept: IoSide | undefined, first: number, t: T): IoSide {
  const names: Record<string, string> = { ...kept?.names };
  const a = names[String(first)] ?? '';
  const b = names[String(first + 1)] ?? '';
  const name = (a && b && splitStem(a, b, t)) || a || b;
  delete names[String(first + 1)];
  if (name) names[String(first)] = name;
  else delete names[String(first)];
  const pairs = [...new Set([...linkedPairs(side, channels, kept), first])].sort((x, y) => x - y);
  return withNames(kept, names, pairs);
}

// Unlinks the pair at `first`: a named pair's name becomes "{name} L" and "{name} R".
export function unlinkPair(side: Side, channels: number, kept: IoSide | undefined, first: number, t: T): IoSide {
  const names: Record<string, string> = { ...kept?.names };
  const name = names[String(first)];
  if (name) {
    // The stem leaves room for the longer of the two marks within the shell's 64 characters.
    const marks = Math.max([...t('io.left', { name: '' })].length, [...t('io.right', { name: '' })].length);
    const stem = clip(name, PORT_NAME_MAX - marks);
    names[String(first)] = t('io.left', { name: stem });
    names[String(first + 1)] = t('io.right', { name: stem });
  }
  const pairs = linkedPairs(side, channels, kept).filter((p) => p !== first);
  return withNames(kept, names, pairs);
}

// A channel's name, cleaned to the shell's rule; an empty name removes it.
export function renamePort(kept: IoSide | undefined, channel: number, name: string): IoSide {
  const names: Record<string, string> = { ...kept?.names };
  const trimmed = cleanPortName(name);
  if (trimmed) names[String(channel)] = trimmed;
  else delete names[String(channel)];
  return withNames(kept, names, undefined);
}

// The main pair kept for a side.
export function withMain(kept: IoSide | undefined, first: number): IoSide {
  return { names: { ...kept?.names }, ...(kept?.pairs ? { pairs: [...kept.pairs] } : {}), main: first };
}

// A mono channel's own name: the user's, the linked pair's with L or R, the driver's.
function monoName(naming: PortNaming, channel: number, t: T): string {
  const first = channel - (channel % 2);
  if (naming.open !== null && isLinked('inputs', naming.open, naming.side, first)) {
    const pair = nameOf(naming.side, first);
    if (pair) return t(channel === first ? 'io.left' : 'io.right', { name: pair });
  } else {
    const own = nameOf(naming.side, channel);
    if (own) return own;
  }
  return driverOf(naming.driver, channel);
}

// A port's name as the picker, the slot and the card show it.
export function portName(port: { readonly port: number; readonly channels: number }, naming: PortNaming, t: T): string {
  const channels = port.channels === 2 ? [port.port, port.port + 1] : [port.port];
  if (naming.open === null) return defaultName('inputs', channels, t);
  if (port.channels !== 2) return monoName(naming, port.port, t) || defaultName('inputs', channels, t);
  const linked = port.port % 2 === 0 && isLinked('inputs', naming.open, naming.side, port.port);
  const own = nameOf(naming.side, port.port);
  if (linked && own) return own;
  const left = nameOf(naming.side, port.port);
  const right = nameOf(naming.side, port.port + 1);
  if (left && right) {
    const stem = splitStem(left, right, t);
    if (stem) return stem;
  }
  const a = left || driverOf(naming.driver, port.port);
  const b = right || driverOf(naming.driver, port.port + 1);
  if (!left && !right) return joined(a, b) || defaultName('inputs', channels, t);
  return a && b ? `${a} + ${b}` : a || b || defaultName('inputs', channels, t);
}

export interface MenuGroup {
  readonly width: 1 | 2;
  readonly ports: readonly InputPort[];
}

// The menu's groups: the track's own width first, then the other; an empty group left out.
export function menuGroups(width: 1 | 2, open: number | null): MenuGroup[] {
  if (open === null) return [];
  const ports = inputPorts(open);
  const of = (w: 1 | 2): MenuGroup => ({ width: w, ports: ports.filter((p) => p.channels === w) });
  return [of(width), of(width === 1 ? 2 : 1)].filter((g) => g.ports.length > 0);
}

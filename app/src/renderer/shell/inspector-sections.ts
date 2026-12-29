// The Inspector's sections as pure logic (m5c-ui-channel-inspector; UI
// redesign 11.1 "The Channel zone and the Inspector" (e), (f), (i); the
// arrange report's inspector-a, section 6):
//
// - sectionOpen: whether a section is open. What a user opened or closed is
//   stored per section in siann.layout.v1 (shell/layout.ts) and wins; with
//   nothing stored the automatic rule decides: Inserts and Sends open when
//   they hold something, Agent changes while the track has a pending change,
//   Routing, Automation and Notepad shut.
// - summaryOf: the text at the right of a shut head (and an open one):
//   Routing "Input → Output" (or the one name when the other row is left
//   out), Inserts and Sends the count or "None", Automation the read state
//   and, with write passes, the write mode ("Read · Touch"), Notepad the
//   note's first line, Agent changes "N pending". `whole` marks a figure: a
//   count never shortens (11.2), a name ellipsizes with its text in a
//   tooltip.
// - projectSummary: the facts the empty Inspector shows (inspector-a's
//   #inspEmpty): the project's name, its track and bus counts, its length
//   from the last clip's end in bars and m:ss, the first tempo and the rate.

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import type { WriteMode } from '../model/automation';
import type { ClipEntity } from '../model/document';
import type { Snapshot } from '../model/read-model';
import { khz } from '../model/studio-setup';
import { framesToTicks, ticksToFrames, TICKS_PER_BAR } from '../timeline/musical-time';
import { formatTempo } from '../timeline/transport-time';
import type { InspectorSection, InspectorSections } from './layout';

// What the automatic rule reads of the selected track.
export interface SectionCounts {
  readonly inserts: number;
  readonly sends: number;
  readonly pending: number;
}

export function sectionOpen(section: InspectorSection, stored: InspectorSections, counts: SectionCounts): boolean {
  const kept = stored[section];
  if (kept !== undefined) return kept;
  if (section === 'inserts') return counts.inserts > 0;
  if (section === 'sends') return counts.sends > 0;
  if (section === 'agentChanges') return counts.pending > 0;
  return false;
}

// A note's first line, trimmed: CR LF and a lone CR end a line as LF does.
export function firstLine(notes: string | undefined): string {
  if (!notes) return '';
  return notes.split(/\r\n|\r|\n/, 1)[0]!.trim();
}

export interface Summary {
  readonly text: string;
  // A figure (a count): never shortened.
  readonly whole: boolean;
}

export type SummaryInput =
  | { readonly section: 'routing'; readonly input: string | null; readonly output: string | null }
  | { readonly section: 'inserts' | 'sends'; readonly count: number }
  | { readonly section: 'automation'; readonly read: boolean; readonly mode: WriteMode | null }
  | { readonly section: 'notepad'; readonly notes: string | undefined }
  | { readonly section: 'agentChanges'; readonly pending: number };

const MODE_LABELS: Readonly<Record<WriteMode, MessageKey>> = {
  write: 'automation.mode.write',
  touch: 'automation.mode.touch',
  latch: 'automation.mode.latch',
};

// The arrow and the middle dot are symbols, the same in every catalog.
const ARROW = ' → ';
const DOT = ' · ';

export function summaryOf(input: SummaryInput, t: T): Summary | null {
  switch (input.section) {
    case 'routing': {
      const parts = [input.input, input.output].filter((p): p is string => p !== null && p !== '');
      return parts.length === 0 ? null : { text: parts.join(ARROW), whole: false };
    }
    case 'inserts':
    case 'sends':
      return { text: input.count > 0 ? String(input.count) : t('inspector.summary.none'), whole: true };
    case 'automation': {
      const read = t(input.read ? 'automation.read' : 'automation.off');
      return { text: input.mode ? `${read}${DOT}${t(MODE_LABELS[input.mode])}` : read, whole: false };
    }
    case 'notepad': {
      const line = firstLine(input.notes);
      return line === '' ? null : { text: line, whole: false };
    }
    case 'agentChanges':
      return { text: t('inspector.summary.pending', { count: input.pending }), whole: true };
  }
}

export interface ProjectSummary {
  readonly name: string;
  readonly tracks: number;
  readonly buses: number;
  readonly bars: number;
  // m:ss, whole seconds.
  readonly time: string;
  // The first tempo, as the transport writes it (120.00).
  readonly tempo: string;
  // The rate in kHz, as the status bar writes it (48, 44.1).
  readonly khz: string;
}

const DEFAULT_RATE = 48000;
const DEFAULT_MILLI_BPM = 120000;

type Tempo = NonNullable<Snapshot['root']>['tempo'];

// A clip's end in frames: an audio position counts in frames, a musical one in
// ticks through the tempo map; the length is frames.
function clipEnd(clip: ClipEntity, tempo: Tempo, rate: number): number {
  const at = Number(clip.position.value);
  const start = Number.isFinite(at) ? at : 0;
  const length = Number(clip.length);
  return (clip.position.domain === 'music' ? ticksToFrames(start, tempo, rate) : start) + (Number.isFinite(length) ? length : 0);
}

export function projectSummary(snapshot: Snapshot | null): ProjectSummary | null {
  if (!snapshot) return null;
  const root = snapshot.root;
  const rate = root?.sampleRate && root.sampleRate > 0 ? root.sampleRate : DEFAULT_RATE;
  const tempo = root?.tempo ?? [];
  const end = snapshot.clips.reduce((last, clip) => Math.max(last, clipEnd(clip, tempo, rate)), 0);
  const ticks = end > 0 ? framesToTicks(end, tempo, rate) : 0;
  const seconds = Math.floor(end / rate);
  const first = [...tempo].sort((a, b) => Number(a.ticks) - Number(b.ticks))[0];
  return {
    name: root?.name ?? '',
    tracks: snapshot.trackOrder.length,
    buses: snapshot.busOrder.length,
    bars: Math.ceil(ticks / TICKS_PER_BAR),
    time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    tempo: formatTempo(first?.milliBpm ?? DEFAULT_MILLI_BPM),
    khz: khz(rate),
  };
}

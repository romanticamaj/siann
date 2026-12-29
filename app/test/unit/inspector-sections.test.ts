// The Inspector's sections as pure logic (m5c-ui-channel-inspector; UI
// redesign 11.1, "The Channel zone and the Inspector", (e), (f), (i); the
// arrange report's inspector-a): whether a section is open (the stored value
// wins, else the automatic rule), the summary at the right of a head, and the
// project's facts the empty Inspector shows. The expectations are the
// decisions' words and inspector-a's demo data, not the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import type { RootEntity } from '../../src/renderer/model/document';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { firstLine, projectSummary, sectionOpen, summaryOf } from '../../src/renderer/shell/inspector-sections';
import { INSPECTOR_SECTIONS } from '../../src/renderer/shell/layout';
import { bus } from './support/buses';
import { clip, snapshotOf, track } from './support/timeline';

const en = translator('en');
const zh = translator('zh-Hant');

test('sectionOpen: a stored value wins; nothing stored is the automatic rule (f)', () => {
  const none = { inserts: 0, sends: 0, pending: 0 };
  const full = { inserts: 2, sends: 1, pending: 1 };
  // Automatic: Inserts and Sends open when they hold something, Agent changes while pending, the rest shut.
  assert.equal(sectionOpen('inserts', {}, none), false);
  assert.equal(sectionOpen('inserts', {}, full), true);
  assert.equal(sectionOpen('inserts', {}, { ...none, inserts: 1 }), true, 'one insert');
  assert.equal(sectionOpen('sends', {}, none), false);
  assert.equal(sectionOpen('sends', {}, { ...none, sends: 1 }), true, 'one send');
  assert.equal(sectionOpen('agentChanges', {}, none), false);
  assert.equal(sectionOpen('agentChanges', {}, { ...none, pending: 1 }), true);
  for (const section of ['routing', 'automation', 'notepad'] as const) assert.equal(sectionOpen(section, {}, full), false, `${section}: shut`);
  // The stored value wins both ways, for every section.
  for (const section of INSPECTOR_SECTIONS) {
    assert.equal(sectionOpen(section, { [section]: true }, none), true, `${section}: true`);
    assert.equal(sectionOpen(section, { [section]: false }, full), false, `${section}: false`);
  }
  // Another section's value does not decide this one.
  assert.equal(sectionOpen('sends', { inserts: false }, full), true);
});

test('firstLine: a stored note\'s first line, CR LF and a lone CR read as line ends', () => {
  assert.equal(firstLine('Double the chorus vocal at bar 17.\nKeep the breath before the bridge.'), 'Double the chorus vocal at bar 17.');
  assert.equal(firstLine('one\r\ntwo'), 'one');
  assert.equal(firstLine('one\rtwo'), 'one');
  assert.equal(firstLine('only'), 'only');
  assert.equal(firstLine('  padded  \nnext'), 'padded');
  assert.equal(firstLine(''), '');
  assert.equal(firstLine(undefined), '');
});

test('summaryOf: routing, inserts, sends, automation, notepad and agent changes, a count never shortened', () => {
  // Routing: "Input 1 -> Main out" from the I/O names (inspector-a: 輸入 1 → 主輸出).
  assert.deepEqual(summaryOf({ section: 'routing', input: 'Mono In 1', output: 'Master' }, en), { text: 'Mono In 1 → Master', whole: false });
  assert.deepEqual(summaryOf({ section: 'routing', input: null, output: 'Verb' }, en), { text: 'Verb', whole: false }, 'no In row');
  assert.deepEqual(summaryOf({ section: 'routing', input: 'In 3', output: null }, en), { text: 'In 3', whole: false }, 'no Out row');
  assert.equal(summaryOf({ section: 'routing', input: null, output: null }, en), null);
  // Inserts and Sends: the count, or "None"; a figure, so whole (11.2).
  assert.deepEqual(summaryOf({ section: 'inserts', count: 2 }, en), { text: '2', whole: true });
  assert.deepEqual(summaryOf({ section: 'sends', count: 1 }, en), { text: '1', whole: true });
  assert.deepEqual(summaryOf({ section: 'inserts', count: 0 }, en), { text: 'None', whole: true });
  assert.deepEqual(summaryOf({ section: 'sends', count: 0 }, zh), { text: '沒有', whole: true }, 'inspector-a: 沒有');
  // Automation: the read state, then the write mode where the engine has write passes (inspector-a: 讀取 · 觸控).
  assert.deepEqual(summaryOf({ section: 'automation', read: true, mode: 'touch' }, en), { text: 'Read · Touch', whole: false });
  assert.deepEqual(summaryOf({ section: 'automation', read: true, mode: 'touch' }, zh), { text: '讀取 · 觸控', whole: false });
  assert.deepEqual(summaryOf({ section: 'automation', read: false, mode: 'latch' }, en), { text: 'Off · Latch', whole: false });
  assert.deepEqual(summaryOf({ section: 'automation', read: true, mode: null }, en), { text: 'Read', whole: false }, 'without write passes');
  // Notepad: the first line; an empty note has no summary.
  assert.deepEqual(summaryOf({ section: 'notepad', notes: 'Double at 17.\r\nBreath.' }, en), { text: 'Double at 17.', whole: false });
  assert.equal(summaryOf({ section: 'notepad', notes: '' }, en), null);
  assert.equal(summaryOf({ section: 'notepad', notes: undefined }, en), null);
  // Agent changes: how many are pending (inspector-a: 1 個待審核).
  assert.deepEqual(summaryOf({ section: 'agentChanges', pending: 1 }, en), { text: '1 pending', whole: true });
  assert.deepEqual(summaryOf({ section: 'agentChanges', pending: 3 }, zh), { text: '3 個待審核', whole: true });
});

const at = (frames: number) => String(frames);

test('projectSummary: the name, track and bus counts, the length from the last clip\'s end, the tempo and the rate', () => {
  // inspector-a's Night Drive: 7 tracks, 1 bus, 16 bars, 0:32 at 120 BPM, 48 kHz.
  const ids = ['t1', 't2', 't3', 't4', 't5', 't6', 't7'];
  const bars16 = 48000 * 32; // 16 bars of 4/4 at 120 BPM: 32 s
  const base = snapshotOf(ids, ids.map(track), [], [clip('c1', 't1', 'm1', at(0), '0', at(48000)), clip('c2', 't3', 'm1', at(bars16 - 96000), '0', at(96000))]);
  const root: RootEntity = { ...base.root!, name: 'Night Drive', tempo: [{ ticks: '0', milliBpm: 120000 }] };
  const snapshot: Snapshot = { ...base, root, buses: [bus('bus_v', 'Verb')], busOrder: ['bus_v'] };
  assert.deepEqual(projectSummary(snapshot), { name: 'Night Drive', tracks: 7, buses: 1, bars: 16, time: '0:32', tempo: '120.00', khz: '48' });
  // A clip that ends inside a bar counts that bar; the time is whole seconds.
  const partial: Snapshot = { ...snapshot, clips: [clip('c3', 't1', 'm1', at(0), '0', at(48000 * 33 + 100))] };
  assert.deepEqual(projectSummary(partial), { name: 'Night Drive', tracks: 7, buses: 1, bars: 17, time: '0:33', tempo: '120.00', khz: '48' });
  // Longer than a minute, at 44.1 kHz and 90 BPM.
  const slow: Snapshot = {
    ...snapshot,
    root: { ...root, sampleRate: 44100, tempo: [{ ticks: '0', milliBpm: 90000 }] },
    clips: [clip('c4', 't2', 'm1', at(44100 * 60), '0', at(44100 * 15))],
  };
  const s = projectSummary(slow)!;
  assert.equal(s.time, '1:15');
  assert.equal(s.khz, '44.1');
  assert.equal(s.tempo, '90.00');
  assert.equal(s.bars, Math.ceil(75 / (4 * (60 / 90))));
});

test('projectSummary: an empty session, and no session', () => {
  const empty = snapshotOf([], [], [], []);
  assert.deepEqual(projectSummary(empty), { name: 'Song', tracks: 0, buses: 0, bars: 0, time: '0:00', tempo: '120.00', khz: '48' });
  assert.equal(projectSummary(null), null);
});

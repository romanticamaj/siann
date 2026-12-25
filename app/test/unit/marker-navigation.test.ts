// The marker keys (m5b-ui-markers; UI redesign 3.1, 3.6, UR-9): Shift+3..9
// and Num 3..9 go to position markers 3 to 9, never to a cycle marker of the
// same number (the engine numbers each kind from 1); Shift+N and Shift+B go
// to the next and the previous marker from the project cursor over both
// kinds, a cycle marker by its start, in position order (UI redesign 3.2, the
// docs commit of this feature); nothing past the ends.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nextMarker, positionMarkerByNumber, previousMarker } from '../../src/renderer/timeline/markers';
import { translator } from '../../src/renderer/i18n/t';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { goToList, markerMenuHeader, markerMenuItems } from '../../src/renderer/timeline/marker-menu';
import { marker, snapshotOf, withMarkers } from './support/timeline';

function session() {
  return withMarkers(snapshotOf([], [], [], []), [
    marker('mk_a', 1, '0', 'Intro'),
    marker('mk_b', 2, '384000', 'Verse'),
    marker('mk_c', 3, '768000', 'Chorus'),
    marker('mk_d', 9, '1536000', 'Outro'),
    // A cycle marker 3 elsewhere, and one starting between the position markers.
    marker('mk_y', 3, '100000', 'Loop', '50000'),
    marker('mk_z', 1, '500000', 'Fill', '96000'),
  ]);
}

test('positionMarkerByNumber: the position marker with that number, never a cycle marker; null when none', () => {
  const s = session();
  assert.equal(positionMarkerByNumber(s, 3)?.id, 'mk_c', 'the position marker 3, not the cycle marker 3');
  assert.equal(positionMarkerByNumber(s, 9)?.id, 'mk_d');
  assert.equal(positionMarkerByNumber(s, 4), null);
  assert.equal(positionMarkerByNumber(s, 7), null);
  assert.equal(positionMarkerByNumber(withMarkers(snapshotOf([], [], [], []), [marker('mk_y', 3, '100000', 'Loop', '50000')]), 3), null);
});

test('next and previous: both kinds in position order (a cycle marker by its start), strictly after or before the cursor', () => {
  const s = session();
  // Starts: 0, 100000 (cycle), 384000, 500000 (cycle), 768000, 1536000.
  assert.equal(nextMarker(s, 0n), 100000n);
  assert.equal(nextMarker(s, 100000n), 384000n);
  assert.equal(nextMarker(s, 400000n), 500000n);
  assert.equal(nextMarker(s, 768000n), 1536000n);
  assert.equal(previousMarker(s, 1536000n), 768000n);
  assert.equal(previousMarker(s, 600000n), 500000n);
  assert.equal(previousMarker(s, 384000n), 100000n);
  assert.equal(previousMarker(s, 50n), 0n);
});

test('null at the ends and in a session without markers', () => {
  const s = session();
  assert.equal(nextMarker(s, 1536000n), null);
  assert.equal(nextMarker(s, 9_999_999n), null);
  assert.equal(previousMarker(s, 0n), null);
  const empty = snapshotOf([], [], [], []);
  assert.equal(nextMarker(empty, 0n), null);
  assert.equal(previousMarker(empty, 100n), null);
  assert.equal(positionMarkerByNumber(empty, 3), null);
});

// m5c-ui-toolbar-ruler (UI redesign 11.1, "The marker head and its menus";
// ruler-markers' Go to list and marker menu). At 120 BPM a bar is 96000
// frames: 384000 is bar 5, 768000 bar 9, 1536000 bar 17.
const en = translator('en');
const zh = translator('zh-Hant');

test('Go to lists the position markers in position order with bar.beat, then the cycle markers', () => {
  const unnamed = withMarkers(session(), [...session().markers, marker('mk_e', 4, '1176000', '')]);
  const list = goToList(unnamed, en, 'other');
  assert.deepEqual(list.position.map((e) => e.markerId), ['mk_a', 'mk_b', 'mk_c', 'mk_e', 'mk_d']);
  assert.deepEqual(list.position.map((e) => e.position), ['1.1', '5.1', '9.1', '13.1', '17.1']);
  assert.deepEqual(list.position.map((e) => e.label), ['1  Intro', '2  Verse', '3  Chorus', '4  (unnamed)', '9  Outro']);
  // The key of marker.goTo3 to 9 from the preset, and none for 1 and 2.
  assert.deepEqual(list.position.map((e) => e.key), ['', '', 'Shift+3', 'Shift+4', 'Shift+9']);
  assert.deepEqual(list.position.map((e) => e.frame), [0n, 384000n, 768000n, 1176000n, 1536000n]);
  // Cycle markers second, in position order, each setting the locators.
  assert.deepEqual(list.cycle.map((e) => e.markerId), ['mk_y', 'mk_z']);
  assert.deepEqual(list.cycle.map((e) => e.label), ['3  Loop', '1  Fill']);
  assert.deepEqual(list.cycle.map((e) => e.range), [{ left: 100000n, right: 150000n }, { left: 500000n, right: 596000n }]);
  assert.equal(goToList(unnamed, zh, 'other').position[3]!.label, '4  （未命名）');
  for (const entry of [...list.position, ...list.cycle]) assert.doesNotMatch(entry.position, /\.\d{3}/, 'no tick count');
  assert.deepEqual(goToList(snapshotOf([], [], [], []), en, 'other'), { position: [], cycle: [] });
});

test('the marker menu by kind: Rename, Move cursor, the range items for a cycle marker, Delete', () => {
  const s = session();
  const position = s.markers.find((m) => m.id === 'mk_c')!;
  const cycle = s.markers.find((m) => m.id === 'mk_y')!;
  const gates = { locate: true, locators: true };
  const pos = markerMenuItems(position, { guard: null, gates }, en, 'other');
  assert.deepEqual(pos.map((i) => i.id), ['rename', 'locate', 'delete']);
  assert.deepEqual(pos.map((i) => i.group), [0, 0, 1]);
  assert.deepEqual(pos.map((i) => en(i.label)), ['Rename', 'Move cursor to marker', 'Delete marker']);
  assert.deepEqual(pos.map((i) => i.key), ['Double-click', '', 'Delete']);
  const cyc = markerMenuItems(cycle, { guard: null, gates }, en, 'other');
  assert.deepEqual(cyc.map((i) => i.id), ['rename', 'locate', 'locators', 'zoom', 'delete']);
  assert.deepEqual(cyc.map((i) => en(i.label)), ['Rename', 'Move cursor to marker', 'Set locators to this range', 'Zoom to this range', 'Delete marker']);
  assert.equal(markerMenuHeader(position, en), 'Marker 3  Chorus');
  assert.equal(markerMenuHeader(cycle, en), 'Cycle marker 3  Loop');
  assert.equal(markerMenuHeader(cycle, zh), '循環標記 3  Loop');
  // Without the transport's locate or the locators, those items are absent.
  assert.deepEqual(markerMenuItems(cycle, { guard: null, gates: { locate: false, locators: false } }, en, 'other').map((i) => i.id), ['rename', 'zoom', 'delete']);
});

test('the edit guard greys Rename and Delete with its reason; the view items stay', () => {
  const cycle = session().markers.find((m) => m.id === 'mk_y')!;
  const reason = en(GUARD_REASON);
  const items = markerMenuItems(cycle, { guard: reason, gates: { locate: true, locators: true } }, en, 'other');
  assert.deepEqual(items.filter((i) => i.disabled).map((i) => i.id), ['rename', 'delete']);
  assert.ok(items.filter((i) => i.disabled).every((i) => i.reason === reason));
  assert.ok(items.filter((i) => !i.disabled).every((i) => i.reason === null));
});

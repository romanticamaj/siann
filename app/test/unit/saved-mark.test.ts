// The saved mark (m5b-ui-project; UI redesign UR-4): the renderer's. Its
// baseline is the head revision at the window's first sync, at every session
// epoch (session.opened, model/session-client.ts) and the revision
// session.save answers; the mark shows while the head differs from it. A
// session reopened with journaled, unsaved revisions therefore starts
// unmarked (docs/harness/follow-ups.md).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SavedMark, type SavedMarkClient } from '../../src/renderer/model/project';

function fakeClient() {
  const listeners = new Set<() => void>();
  let state: { epoch: number; syncCount: number; sessionId: string | null } = { epoch: 0, syncCount: 0, sessionId: 'ses_0' };
  let revision: string | null = null;
  const client: SavedMarkClient = {
    getState: () => state,
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    model: {
      getSnapshot: () => (revision === null ? null : { revision }),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    },
  };
  const emit = () => [...listeners].forEach((l) => l());
  return {
    client,
    // A sync lands at `head`.
    sync(head: string) {
      revision = head;
      state = { ...state, syncCount: state.syncCount + 1 };
      emit();
    },
    // A delta moves the head.
    head(next: string) {
      revision = next;
      emit();
    },
    // session.opened: an epoch, and the client names the opened session (a new
    // one unless the client named it already: `sessionId`).
    epoch(sessionId: string = `ses_${state.epoch + 1}`) {
      state = { ...state, epoch: state.epoch + 1, sessionId };
      emit();
    },
    // A new connection's auth reply names `sessionId`: no epoch (session-client.ts).
    auth(sessionId: string) {
      state = { ...state, sessionId };
      emit();
    },
  };
}

test('the first sync is the baseline; an edit marks; Save\'s revision clears', () => {
  const engine = fakeClient();
  const mark = new SavedMark(engine.client);
  assert.equal(mark.getSnapshot(), false, 'nothing synced: no mark');
  engine.sync('r9');
  assert.equal(mark.getSnapshot(), false, 'a session reopened at r9 with unsaved revisions starts unmarked');
  let told = 0;
  mark.subscribe(() => (told += 1));
  engine.head('r10');
  assert.equal(mark.getSnapshot(), true);
  assert.equal(told, 1);
  mark.saved('r10');
  assert.equal(mark.getSnapshot(), false);
  engine.head('r11');
  assert.equal(mark.getSnapshot(), true);
  // Back to the saved revision (an undo): no mark.
  engine.head('r10');
  assert.equal(mark.getSnapshot(), false);
});

test('a resync of the same session keeps the baseline (an engine restart)', () => {
  const engine = fakeClient();
  const mark = new SavedMark(engine.client);
  engine.sync('r3');
  engine.head('r4');
  engine.sync('r4');
  assert.equal(mark.getSnapshot(), true, 'the restart re-synced at the unsaved head: still marked');
});

test('each epoch takes the opened session\'s first sync as its baseline', () => {
  const engine = fakeClient();
  const mark = new SavedMark(engine.client);
  engine.sync('r3');
  engine.head('r4');
  assert.equal(mark.getSnapshot(), true);
  // Open: the epoch comes before the new session's sync.
  engine.epoch();
  assert.equal(mark.getSnapshot(), false, 'between the epoch and its sync nothing is marked');
  engine.sync('r12');
  assert.equal(mark.getSnapshot(), false, 'the opened session starts unmarked');
  engine.head('r13');
  assert.equal(mark.getSnapshot(), true);
  mark.destroy();
});

test('the saved revision is the baseline: the status bar names it, never an unsaved head', () => {
  const engine = fakeClient();
  const mark = new SavedMark(engine.client);
  assert.equal(mark.savedRevision(), null, 'nothing synced: no saved revision');
  engine.sync('r3');
  assert.equal(mark.savedRevision(), 'r3');
  engine.head('r4');
  assert.equal(mark.getSnapshot(), true);
  assert.equal(mark.savedRevision(), 'r3', 'marked: the saved revision stays the baseline');
  let told = 0;
  mark.subscribe(() => (told += 1));
  // The head moved on while Save ran: still marked, but the baseline moved, and the listeners hear it.
  mark.saved('r2');
  assert.equal(mark.getSnapshot(), true);
  assert.equal(mark.savedRevision(), 'r2');
  assert.equal(told, 1);
  mark.saved('r2');
  assert.equal(told, 1, 'the same baseline again: nothing changed');
  mark.saved('r4');
  assert.equal(mark.savedRevision(), 'r4');
  assert.equal(mark.getSnapshot(), false);
  engine.epoch();
  assert.equal(mark.savedRevision(), null, 'between the epoch and its sync there is no saved revision');
  engine.sync('r12');
  assert.equal(mark.savedRevision(), 'r12');
  mark.destroy();
});

// m5c-ui-start-projects (UI redesign 11.1, the saved state in words): the
// time of the last Save in this run, from an injected clock, and the changes
// since the baseline (the head's revision number minus the baseline's), both
// reset at an epoch.
test('savedAt comes from the injected clock at saved(); the changes count is the head minus the baseline; both reset at an epoch', () => {
  const engine = fakeClient();
  let now = new Date('2026-12-24T06:32:00.000Z');
  const mark = new SavedMark(engine.client, () => now);
  assert.equal(mark.savedAt(), null);
  assert.equal(mark.changes(), null, 'nothing synced');
  engine.sync('r9');
  assert.equal(mark.savedAt(), null, 'no save in this run yet');
  assert.equal(mark.changes(), 0);
  engine.head('r12');
  assert.equal(mark.changes(), 3);
  mark.saved('r12');
  assert.deepEqual(mark.savedAt(), new Date('2026-12-24T06:32:00.000Z'));
  assert.equal(mark.changes(), 0);
  now = new Date('2026-12-24T07:00:00.000Z');
  engine.head('r14');
  assert.equal(mark.changes(), 2);
  assert.deepEqual(mark.savedAt(), new Date('2026-12-24T06:32:00.000Z'), 'an edit does not move the time');
  // An undo below the baseline: not a positive count.
  engine.head('r11');
  assert.equal(mark.changes(), -1);
  // A revision that is not rN: no count.
  engine.head('x');
  assert.equal(mark.changes(), null);
  engine.epoch();
  assert.equal(mark.savedAt(), null);
  assert.equal(mark.changes(), null);
  engine.sync('r40');
  assert.equal(mark.changes(), 0);
  mark.destroy();
});

// What the session client does when a project is created or opened (read
// from model/session-client.ts and traced in the running app): the engine
// publishes one session.opened, the first event that names the new session;
// the client adopts the id and counts one epoch in the same update, then
// syncs. The create's Save is sent once the client names the new session
// (ProjectController's `served`), so it answers after the epoch, before or
// after the sync. A Save belongs to the session the client names when it
// answers; the time is dropped when an epoch names another session.
test('a create: one epoch, the sync and the Save in either order; the Save\'s time stays until another session is opened', () => {
  const engine = fakeClient();
  const now = new Date('2026-12-24T06:32:00.000Z');
  const mark = new SavedMark(engine.client, () => now);
  engine.sync('r3');
  mark.saved('r3');
  // New Project: session.opened, then the Save before the sync lands.
  engine.epoch('ses_a');
  assert.equal(mark.savedAt(), null, 'the scratch session\'s Save is not the new project\'s');
  mark.saved('r1');
  engine.sync('r1');
  assert.deepEqual(mark.savedAt(), now);
  assert.equal(mark.getSnapshot(), false);
  // An epoch that names the session the Save was made in (a session.opened
  // reaching a connection whose auth reply already named it) keeps the time.
  engine.epoch('ses_a');
  engine.sync('r1');
  assert.deepEqual(mark.savedAt(), now, 'the project did not change');
  // Edits, a resync and a reconnect that names a restarted engine's session keep it too.
  engine.head('r2');
  engine.sync('r2');
  engine.auth('ses_a2');
  assert.deepEqual(mark.savedAt(), now);
  // Another project: dropped.
  engine.epoch('ses_b');
  assert.equal(mark.savedAt(), null);
  // The sync first, then the Save.
  engine.sync('r1');
  mark.saved('r1');
  assert.deepEqual(mark.savedAt(), now);
  mark.destroy();
});

test('a Save of the project before, answered while the next one is being opened, is dropped at its epoch; a refused open keeps the open project\'s', () => {
  const engine = fakeClient();
  const now = new Date('2026-12-24T06:32:00.000Z');
  const mark = new SavedMark(engine.client, () => now);
  engine.sync('r3');
  // Open is refused (session_locked): no epoch, the project is still the open one.
  mark.saved('r3');
  assert.deepEqual(mark.savedAt(), now);
  // Save, then Open at once: session.save answers for the old session after
  // session.open was sent and before its session.opened is read.
  mark.saved('r3');
  engine.epoch('ses_next');
  assert.equal(mark.savedAt(), null);
  // The auth reply of a new connection named the opened session before any
  // epoch; the Save made in it survives the session.opened that follows.
  engine.auth('ses_c');
  mark.saved('r1');
  engine.epoch('ses_c');
  engine.sync('r1');
  assert.deepEqual(mark.savedAt(), now);
  mark.destroy();
});

// The project menu's first line is read when the top bar renders, and the
// create's Save can answer after the opened session's first sync, when the
// menu may already be open: the baseline and the mark do not change then
// (the head is the saved revision already), only the time does, and the
// listeners must hear it (start-projects.spec.ts (f) read "No changes since
// it was opened" for good on a slow machine).
test('a Save that changes only the time tells the listeners, and the stamp the top bar renders on changes', () => {
  const engine = fakeClient();
  let now = new Date('2026-12-24T06:32:00.000Z');
  const mark = new SavedMark(engine.client, () => now);
  engine.epoch('ses_a');
  engine.sync('r1');
  let told = 0;
  mark.subscribe(() => (told += 1));
  const before = mark.stamp();
  assert.equal(mark.stamp(), before, 'the same string while nothing changed');
  mark.saved('r1');
  assert.equal(told, 1, 'the baseline was r1 already: the time alone changed');
  assert.notEqual(mark.stamp(), before);
  assert.equal(mark.getSnapshot(), false);
  // A second Save a minute later moves the time again.
  const first = mark.stamp();
  now = new Date('2026-12-24T06:33:00.000Z');
  mark.saved('r1');
  assert.equal(told, 2);
  assert.notEqual(mark.stamp(), first);
  // The count of changes is in the stamp too: the line names it.
  const saved = mark.stamp();
  engine.head('r2');
  const one = mark.stamp();
  engine.head('r3');
  assert.notEqual(one, saved);
  assert.notEqual(mark.stamp(), one);
  mark.destroy();
});

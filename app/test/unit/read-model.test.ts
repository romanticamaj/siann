// The renderer's read model (spec, "Frontend": a read model keyed by revision
// that never owns session truth; "Gestures": a recompile never snaps a held
// fader back). Replays fixtures/protocol/read-model-sequence.json, whose hashes
// come from the bridge's src/hash, not from the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ClipEntity, FetchedEntity, MediaEntity, PluginSlotEntity, SessionChanged, SyncChunk, TrackEntity } from '../../src/renderer/model/document';
import { parseRef } from '../../src/renderer/model/document';
import { ReadModel, ReadModelError, type Snapshot } from '../../src/renderer/model/read-model';
import { readFixture } from './support/fixtures';
import { sequence } from './support/sequence';

const seq = sequence();
const chunks = seq.sync as unknown as SyncChunk[];
const step = (i: number) => ({
  event: seq.steps[i]!.event as unknown as SessionChanged,
  fetched: seq.steps[i]!.fetch.result.entities as unknown as FetchedEntity[],
  documentHash: seq.steps[i]!.documentHash,
  document: seq.steps[i]!.document,
});

function ids(rows: ReadonlyArray<{ id: string }>): string[] {
  return rows.map((r) => r.id);
}

function track(snapshot: Snapshot, id: string): TrackEntity {
  const entity = snapshot.entities[`track:${id}`];
  assert.ok(entity, `track:${id} is in the snapshot`);
  return entity as TrackEntity;
}

test('(a) fromSync builds one snapshot at the pinned revision with ordered tables', async () => {
  const model = new ReadModel();
  assert.equal(model.getSnapshot(), null);
  const snapshot = await model.fromSync(chunks);
  assert.equal(snapshot.revision, seq.base.revision);
  assert.equal(snapshot.seq, seq.base.seq);
  assert.equal(snapshot.documentHash, seq.base.documentHash);
  const doc = seq.base.document;
  assert.deepEqual(snapshot.root, doc.root);
  assert.deepEqual(ids(snapshot.media), ids(doc.media));
  assert.deepEqual(ids(snapshot.tracks), ['trk_1', 'trk_2']);
  assert.deepEqual(ids(snapshot.clips), ['clp_1', 'clp_2']);
  assert.deepEqual(ids(snapshot.pluginSlots), ['slt_1']);
  assert.deepEqual(snapshot.trackOrder, ['trk_2', 'trk_1']);
  assert.deepEqual(Object.keys(snapshot.entities).sort(), [
    'clip:clp_1', 'clip:clp_2', 'media:med_1', 'plugin_slot:slt_1', 'root:root', 'track:trk_1', 'track:trk_2',
  ]);
  assert.deepEqual(snapshot.entities['plugin_slot:slt_1'], doc.pluginSlots[0]);
});

test('(a) getSnapshot keeps its identity until the next apply, then changes it (useSyncExternalStore)', async () => {
  const model = new ReadModel();
  const notified: number[] = [];
  const unsubscribe = model.subscribe(() => notified.push(1));
  const first = await model.fromSync(chunks);
  assert.equal(model.getSnapshot(), first);
  assert.equal(model.getSnapshot(), model.getSnapshot());
  assert.equal(notified.length, 1);
  const s = step(0);
  const second = await model.applyChanged(s.event, s.fetched);
  assert.notEqual(second, first);
  assert.equal(model.getSnapshot(), second);
  assert.equal(notified.length, 2);
  // The old snapshot is untouched: snapshots are keyed by revision.
  assert.equal(first.revision, seq.base.revision);
  assert.equal(first.entities['track:trk_3'], undefined);
  unsubscribe();
  await model.applyChanged(step(1).event, step(1).fetched);
  assert.equal(notified.length, 2, 'an unsubscribed listener is not called');
});

test('(a) a sync whose chunks do not hash to its documentHash is rejected and replaces nothing', async () => {
  const model = new ReadModel();
  const forged = structuredClone(chunks);
  (forged[1]!.chunk.tracks![0] as { name: string }).name = 'Forged';
  await assert.rejects(model.fromSync(forged), (e: unknown) => e instanceof ReadModelError && e.code === 'hash_mismatch');
  assert.equal(model.getSnapshot(), null);
  // Chunks of different revisions are not one sync.
  const mixed = structuredClone(chunks);
  (mixed[2] as { revision: string }).revision = 'r99';
  await assert.rejects(model.fromSync(mixed), (e: unknown) => e instanceof ReadModelError && e.code === 'sync_inconsistent');
});

test('(b) applyChanged adds, modifies and removes, and takes revision, seq and documentHash from the event', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) {
    const s = step(i);
    const snapshot = await model.applyChanged(s.event, s.fetched);
    assert.equal(snapshot.revision, s.event.revision, `step ${i}`);
    assert.equal(snapshot.seq, s.event.seq, `step ${i}`);
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    assert.deepEqual(ids(snapshot.tracks), ids(s.document.tracks), `step ${i}`);
    assert.deepEqual(snapshot.trackOrder, s.document.root.trackOrder, `step ${i}`);
    assert.deepEqual(snapshot.root, s.document.root, `step ${i}`);
    assert.deepEqual(snapshot.clips, s.document.clips, `step ${i}`);
  }
  const last = model.getSnapshot()!;
  assert.equal(last.entities['track:trk_3'], undefined, 'the removed track is dropped');
  assert.equal((last.entities['clip:clp_1'] as ClipEntity).gainMilliDb, -6000);
});

test('(b) an entity fetched missing: true is dropped; a delta that does not match the event hash is refused', async () => {
  const model = new ReadModel();
  const base = await model.fromSync(chunks);
  const s = step(0);
  // The fetch says the added track no longer exists at that revision: dropped,
  // so the recomputed hash no longer matches the event and nothing applies.
  const missing = s.fetched.map((f) => (f.ref === 'track:trk_3' ? { ref: f.ref, missing: true as const } : f));
  await assert.rejects(model.applyChanged(s.event, missing), (e: unknown) => e instanceof ReadModelError && e.code === 'hash_mismatch');
  assert.equal(model.getSnapshot(), base);
  // A missing entity whose absence is the truth: an event that names a track
  // the fetch reports missing, with the hash of the document without it.
  const dropEvent: SessionChanged = {
    ...step(1).event,
    seq: s.event.seq,
    revision: 'r4',
    documentHash: seq.base.documentHash,
    changedIds: [{ ref: 'track:trk_9', change: 'modified' }],
  };
  const dropped = await model.applyChanged(dropEvent, [{ ref: 'track:trk_9', missing: true }]);
  assert.equal(dropped.entities['track:trk_9'], undefined);
  assert.equal(dropped.revision, 'r4');
  // A fetch that leaves out a changed ref is refused.
  const other = new ReadModel();
  const otherBase = await other.fromSync(chunks);
  await assert.rejects(other.applyChanged(s.event, s.fetched.slice(0, 1)), (e: unknown) => e instanceof ReadModelError && e.code === 'incomplete_fetch');
  assert.equal(other.getSnapshot(), otherBase);
  // Without a snapshot there is nothing to apply a delta to.
  await assert.rejects(new ReadModel().applyChanged(s.event, s.fetched), (e: unknown) => e instanceof ReadModelError && e.code === 'no_snapshot');
});

test('(c) a gesture overlay changes the derived view only, never the committed snapshot', async () => {
  const model = new ReadModel();
  const committed = await model.fromSync(chunks);
  const viewBefore = model.getView();
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-12000);
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, -12000);
  assert.notEqual(model.getView(), viewBefore, 'the view changes with the overlay');
  assert.equal(model.getView(), model.getView());
  assert.equal(model.getSnapshot(), committed);
  assert.equal(track(committed, 'trk_1').gainMilliDb, 0);
  assert.equal(committed.documentHash, seq.base.documentHash);
  // Other entities and fields read through unchanged.
  assert.equal((model.select('track:trk_2') as TrackEntity).gainMilliDb, -3000);
  assert.equal((model.select('track:trk_1') as TrackEntity).pan, 0);
});

test('(c) a held fader survives a recompile; an ended gesture stays until its entity changes', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-9000);
  // A commit that modifies the gestured track while the fader is held: the
  // overlay stays (spec, "Gestures": a recompile never snaps a held fader back).
  const held: SessionChanged = {
    ...step(1).event,
    seq: '8',
    revision: 'r4',
    changedIds: [{ ref: 'track:trk_1', change: 'modified' }],
  };
  const renamed = { ...(seq.base.document.tracks[0] as object), name: 'Drums 2' };
  const renamedHash = await hashWith(model.getSnapshot()!, 'track:trk_1', renamed);
  await model.applyChanged({ ...held, documentHash: renamedHash }, [{ ref: 'track:trk_1', entity: renamed }]);
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, -9000);
  assert.equal((model.select('track:trk_1') as TrackEntity).name, 'Drums 2');

  assert.equal(model.endGesture(), -9000);
  assert.throws(() => model.setGesture(-1), (e: unknown) => e instanceof ReadModelError && e.code === 'no_gesture');
  // A session.changed that does not touch the track keeps the ended overlay.
  const s = step(1);
  const clipEvent: SessionChanged = { ...s.event, seq: '9', revision: 'r5' };
  const clipEntity = { ...(seq.base.document.clips[0] as object), gainMilliDb: -6000 };
  await model.applyChanged(
    { ...clipEvent, documentHash: await hashWith(model.getSnapshot()!, 'clip:clp_1', clipEntity) },
    [{ ref: 'clip:clp_1', entity: clipEntity }],
  );
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, -9000);
  // The commit of the gesture modifies the track: the overlay is dropped and
  // the committed value shows.
  const committedTrack = { ...renamed, gainMilliDb: -9000 };
  await model.applyChanged(
    {
      ...clipEvent,
      seq: '10',
      revision: 'r6',
      changedIds: [{ ref: 'track:trk_1', change: 'modified' }],
      documentHash: await hashWith(model.getSnapshot()!, 'track:trk_1', committedTrack),
    },
    [{ ref: 'track:trk_1', entity: committedTrack }],
  );
  assert.equal(model.getView().gesture, null);
  assert.equal(track(model.getSnapshot()!, 'trk_1').gainMilliDb, -9000);
});

test('(c) a session.sync drops an ended gesture; a held one stays only within the same session', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks, 'ses_a');
  // An ended gesture whose commit was lost in a gap (or rejected): the sync's
  // snapshot is the engine's truth and already holds any commit, so the
  // overlay goes and the synced value shows.
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-9000);
  assert.equal(model.endGesture(), -9000);
  await model.fromSync(chunks, 'ses_a');
  assert.equal(model.getView().gesture, null);
  assert.equal(model.getView().overlaid, null);
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, 0);

  // A held fader survives a resync of the same session (the user still has it).
  model.beginGesture('track:trk_1', 'gainMilliDb');
  model.setGesture(-7000);
  await model.fromSync(chunks, 'ses_a');
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, -7000);
  assert.equal(model.getView().gesture?.ended, false);
  // Another session (session.opened, an engine restart): the held gesture
  // belongs to an engine that is gone, so it goes too.
  await model.fromSync(chunks, 'ses_b');
  assert.equal(model.getView().gesture, null);
  assert.equal((model.select('track:trk_1') as TrackEntity).gainMilliDb, 0);
  // A sync of an unnamed session is not known to be the same one.
  model.beginGesture('track:trk_2', 'pan');
  model.setGesture(4000);
  await model.fromSync(chunks);
  assert.equal(model.getView().gesture, null);
  assert.equal((model.select('track:trk_2') as TrackEntity).pan, 0);
});

test('(c) cancelGesture drops the overlay at once', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  model.beginGesture('track:trk_2', 'pan');
  model.setGesture(5000);
  assert.equal((model.select('track:trk_2') as TrackEntity).pan, 5000);
  model.cancelGesture();
  assert.equal((model.select('track:trk_2') as TrackEntity).pan, 0);
  assert.equal(model.getView().gesture, null);
});

test('(d) structural changes are never optimistic: only protocol events change entities', async () => {
  const model = new ReadModel();
  const snapshot = await model.fromSync(chunks);
  // Snapshots and their entities are frozen.
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.entities));
  assert.ok(Object.isFrozen(snapshot.tracks));
  assert.ok(Object.isFrozen(snapshot.entities['track:trk_1']));
  assert.ok(Object.isFrozen(snapshot.root!.trackOrder));
  assert.throws(() => {
    (snapshot.entities as Record<string, unknown>)['track:trk_x'] = {};
  });
  assert.throws(() => {
    (snapshot.entities['track:trk_1'] as { name: string }).name = 'x';
  });
  // Only continuous parameters take an overlay: no structural or discrete field.
  for (const field of ['mute', 'solo', 'name', 'inserts', 'trackId', 'position']) {
    assert.throws(() => model.beginGesture('track:trk_1', field as 'pan'), (e: unknown) => e instanceof ReadModelError && e.code === 'not_continuous');
  }
  assert.throws(() => model.beginGesture('track:trk_nope', 'gainMilliDb'), (e: unknown) => e instanceof ReadModelError && e.code === 'not_found');
  assert.throws(() => model.beginGesture('root:root', 'gainMilliDb'), (e: unknown) => e instanceof ReadModelError && e.code === 'not_continuous');
  // Clip gain is structural (it changes the track's flattened clip list; the
  // engine's parameter channel holds only track gain, pan and mute).
  for (const field of ['gainMilliDb', 'pan']) {
    assert.throws(() => model.beginGesture('clip:clp_1', field as 'pan'), (e: unknown) => e instanceof ReadModelError && e.code === 'not_continuous');
  }
  assert.equal(model.getView().gesture, null);
  model.beginGesture('track:trk_2', 'gainMilliDb');
  assert.throws(() => model.beginGesture('track:trk_1', 'pan'), (e: unknown) => e instanceof ReadModelError && e.code === 'gesture_open');
  assert.throws(() => model.setGesture(Number.NaN), (e: unknown) => e instanceof ReadModelError && e.code === 'invalid_value');
  model.cancelGesture();
  // The public surface: entities change only through fromSync (a session.sync)
  // and applyChanged (a session.changed with its session.fetch answer).
  const methods = Object.getOwnPropertyNames(ReadModel.prototype).filter((n) => n !== 'constructor').sort();
  assert.deepEqual(methods, [
    'applyChanged', 'beginGesture', 'cancelGesture', 'endGesture', 'fromSync', 'getSnapshot', 'getView',
    // An open write pass's value over the target (m6a-ui-automation): shown, never in the entities.
    'hold', 'releaseHeld', 'select',
    'setGesture', 'subscribe',
  ]);
  assert.equal(model.getSnapshot(), snapshot);
});

test('parseRef reads "<type>:<id>" for every entity type and rejects anything else', () => {
  assert.deepEqual(parseRef('root:root'), { type: 'root', id: 'root' });
  assert.deepEqual(parseRef('plugin_slot:slt_1'), { type: 'plugin_slot', id: 'slt_1' });
  assert.deepEqual(parseRef('clip:clp-1'), { type: 'clip', id: 'clp-1' });
  for (const bad of ['track', 'track:', ':x', 'folder:f1', 'track:a b', 'Track:t1']) assert.equal(parseRef(bad), null, bad);
});

// The document hash of a snapshot with one entity replaced, through the
// fixture-verified hash module (hash.test.ts holds it to the shared vectors).
async function hashWith(snapshot: Snapshot, ref: string, entity: unknown): Promise<string> {
  const { documentHash, entityHash } = await import('../../src/renderer/model/hash');
  const leaves = [];
  for (const [key, value] of Object.entries(snapshot.entities)) {
    const parsed = parseRef(key)!;
    leaves.push({ type: parsed.type, id: parsed.id, entityHash: await entityHash(key === ref ? entity : value) });
  }
  return documentHash(leaves);
}

// m5-ui-engine-loop-click: the singleton locators entity. Before this the
// model's parseRef refused locators:locators (invalid_ref), so the shell broke
// as soon as any client set the locators.
test('(e) locators:locators parses, syncs as one object and follows session.changed', async () => {
  assert.deepEqual(parseRef('locators:locators'), { type: 'locators', id: 'locators' });

  // The base session, its steps, then set, change and remove the locators.
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  assert.equal(model.getSnapshot()!.locators, null);
  const expected = [
    { left: '96000', right: '480000' },
    { left: '48000', right: '480000' },
    null,
  ];
  seq.locators.steps.forEach((s, i) => assert.equal(s.event.changedIds[0]!.ref, 'locators:locators', `step ${i}`));
  for (let i = 0; i < seq.locators.steps.length; i += 1) {
    const s = seq.locators.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    const want = expected[i];
    if (want) {
      assert.equal(snapshot.locators?.left, want.left, `step ${i}`);
      assert.equal(snapshot.locators?.right, want.right, `step ${i}`);
      assert.equal(snapshot.entities['locators:locators'], snapshot.locators);
    } else {
      assert.equal(snapshot.locators, null, `step ${i}`);
      assert.equal(snapshot.entities['locators:locators'], undefined);
    }
  }

  // A sync that holds the locators, as the last chunk's single object.
  const synced = await new ReadModel().fromSync(seq.locators.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.locators.steps[0]!.documentHash);
  assert.deepEqual(synced.locators, { schema: 'siann.entity.locators.v1', id: 'locators', left: '96000', right: '480000' });
  assert.ok(Object.keys(synced.entities).includes('locators:locators'));
});

// m5b-engine-record: a track carrying its input ({port, channels}) syncs and
// hashes like any other (fixtures/model/session-document-v2-input.json, hashed
// by the bridge's src/hash).
test('a track with an input syncs and keeps its input', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; documentHash: string }>(
    'model',
    'session-document-v2-input.json',
  );
  const doc = fixture.document as unknown as SyncChunk['chunk'];
  const count = 1 + doc.media!.length + doc.tracks!.length + doc.clips!.length + (doc.pluginSlots?.length ?? 0) +
    (doc.locators ? 1 : 0);
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: count,
    meters: null,
    chunk: doc,
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const vox = snapshot.entities['track:trk-vox'] as TrackEntity;
  assert.deepEqual(vox.input, { port: 3, channels: 1 });
  assert.equal((snapshot.entities['track:trk_bass'] as TrackEntity).input, undefined);
});

// m5b-engine-project-media: the media entity's optional name. A sync of the
// documents with and without it hashes to the generator's document hashes
// (scripts/generate-model-fixtures.js), and the name reaches the snapshot.
interface ModelFixture {
  readonly document: {
    readonly root: SyncChunk['chunk']['root'];
    readonly media: readonly MediaEntity[];
    readonly tracks: SyncChunk['chunk']['tracks'];
    readonly clips: SyncChunk['chunk']['clips'];
    readonly pluginSlots: SyncChunk['chunk']['pluginSlots'];
    readonly locators: SyncChunk['chunk']['locators'];
  };
  readonly entityHashes: readonly unknown[];
  readonly documentHash: string;
}

function syncOf(fixture: ModelFixture): SyncChunk[] {
  const { document } = fixture;
  return [{
    revision: 'r9',
    seq: '9',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: {
      root: document.root,
      media: document.media,
      tracks: document.tracks,
      clips: document.clips,
      pluginSlots: document.pluginSlots,
      locators: document.locators,
    },
    next: null,
  }];
}

test('a media entity with or without a name is accepted and hashes as the fixtures say', async () => {
  const named = readFixture<ModelFixture>('model', 'session-document-v2-media-name.json');
  const plain = readFixture<ModelFixture>('model', 'session-document-v2.json');
  const withName = await new ReadModel().fromSync(syncOf(named));
  assert.equal(withName.documentHash, named.documentHash);
  assert.deepEqual(withName.media.map((m) => m.name), ['kick.wav', 'Loop 聲 44k.flac']);
  const without = await new ReadModel().fromSync(syncOf(plain));
  assert.equal(without.documentHash, plain.documentHash);
  assert.deepEqual(without.media.map((m) => m.name), [undefined, undefined]);
  assert.ok(without.media.every((m) => !Object.prototype.hasOwnProperty.call(m, 'name')));
});

// m5b-engine-master: the singleton master entity (present only while the master
// gain is not 0 dB). Without it in the model, parseRef refused master:master
// (invalid_ref) and the shell broke as soon as an agent set the master gain, as
// it did for the locators.
test('(e) master:master parses, syncs as one object and follows session.changed', async () => {
  assert.deepEqual(parseRef('master:master'), { type: 'master', id: 'master' });

  // The base session, its steps, the locators steps, then set, change and remove the master.
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of seq.locators.steps) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.equal(model.getSnapshot()!.master, null);
  const expected = [-6000, -3000, null];
  seq.master.steps.forEach((s, i) => assert.equal(s.event.changedIds[0]!.ref, 'master:master', `step ${i}`));
  for (let i = 0; i < seq.master.steps.length; i += 1) {
    const s = seq.master.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    const want = expected[i];
    if (want !== null && want !== undefined) {
      assert.equal(snapshot.master?.gainMilliDb, want, `step ${i}`);
      assert.equal(snapshot.entities['master:master'], snapshot.master);
    } else {
      assert.equal(snapshot.master, null, `step ${i}`);
      assert.equal(snapshot.entities['master:master'], undefined);
    }
  }

  // A sync that holds the master, as the last chunk's single object.
  const synced = await new ReadModel().fromSync(seq.master.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.master.steps[0]!.documentHash);
  assert.deepEqual(synced.master, { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: -6000 });
  assert.ok(Object.keys(synced.entities).includes('master:master'));

  // Both singletons, the master in a chunk after the locators.
  const both = await new ReadModel().fromSync(seq.master.both.sync as unknown as SyncChunk[]);
  assert.equal(both.documentHash, seq.master.both.documentHash);
  assert.equal(both.master?.gainMilliDb, -6000);
  assert.equal(both.locators?.left, '96000');
});

// The model fixture with the master hashes as the bridge says.
test('the master model fixture syncs with its document hash', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v2-master.json',
  );
  const doc = fixture.document as unknown as SyncChunk['chunk'];
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: doc,
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.equal(snapshot.master?.gainMilliDb, -6000);
});

// m5b-engine-buses-sends: bus:<id> and send:<id> refs, the buses and sends tables
// of a sync chunk, and their deltas. Without them parseRef refused the refs
// (invalid_ref) and a sync of a document with a bus failed its hash check.
test('(f) bus and send refs parse, sync as tables and follow session.changed', async () => {
  assert.deepEqual(parseRef('bus:b1'), { type: 'bus', id: 'b1' });
  assert.deepEqual(parseRef('send:s1'), { type: 'send', id: 's1' });

  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of [...seq.locators.steps, ...seq.master.steps]) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.deepEqual(model.getSnapshot()!.buses, []);
  assert.deepEqual(model.getSnapshot()!.sends, []);
  const gains = [0, -6000, null];
  for (let i = 0; i < seq.buses.steps.length; i += 1) {
    const s = seq.buses.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    const want = gains[i];
    if (want === null || want === undefined) {
      assert.deepEqual(snapshot.buses, [], `step ${i}`);
      assert.deepEqual(snapshot.sends, [], `step ${i}`);
      assert.deepEqual(snapshot.busOrder, []);
    } else {
      assert.equal(snapshot.buses.length, 1);
      assert.equal(snapshot.buses[0]!.gainMilliDb, want, `step ${i}`);
      assert.equal(snapshot.sends[0]!.busId, 'b1');
      assert.deepEqual(snapshot.busOrder, ['b1']);
      assert.equal(snapshot.entities['bus:b1'], snapshot.buses[0]);
    }
  }

  const synced = await new ReadModel().fromSync(seq.buses.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.buses.steps[0]!.documentHash);
  assert.equal(synced.buses[0]!.id, 'b1');
  assert.equal(synced.sends[0]!.trackId, 'trk_1');
});

// The v3 model fixture with buses, sends and a bus's slot hashes as the bridge says.
test('the buses model fixture syncs with its document hash', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v3-buses.json',
  );
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.deepEqual(snapshot.buses.map((b) => b.id), ['bus-drums', 'bus_fx']);
  assert.deepEqual(snapshot.busOrder, ['bus_fx', 'bus-drums']);
  assert.equal(snapshot.buses[0]!.output?.busId, 'bus_fx');
  assert.equal(snapshot.pluginSlots.find((s) => s.id === 'slt_comp')!.busId, 'bus-drums');
});

// m5b-engine-clip-fades: the fades model fixture hashes as the bridge says, and
// the fade deltas apply (the hash returns to the earlier value when removed).
test('the fades model fixture syncs with its document hash and types its fades', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v2-fades.json',
  );
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const clip = (id: string) => snapshot.entities[`clip:${id}`] as ClipEntity;
  const fadeIn: ClipEntity['fadeIn'] = clip('clp_1').fadeIn;
  assert.deepEqual(fadeIn, { length: '480', curve: 'linear' });
  assert.deepEqual(clip('clp_1').fadeOut, { length: '960', curve: 'equal_power' });
  assert.equal(clip('clp_2').fadeOut, undefined);
  assert.equal(clip('clp_3').fadeIn, undefined);
});

test('(f) clip fades follow session.changed and their removal restores the hash', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  const apply = (s: (typeof seq.steps)[number]) =>
    model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  for (const s of [...seq.steps, ...seq.locators.steps, ...seq.master.steps]) await apply(s);
  assert.equal(model.getSnapshot()!.documentHash, seq.fades.before.documentHash);
  const set = await apply(seq.fades.steps[0]!);
  assert.equal(set.documentHash, seq.fades.steps[0]!.documentHash);
  const faded = set.entities['clip:clp_1'] as ClipEntity;
  assert.deepEqual(faded.fadeIn, { length: '480', curve: 'linear' });
  assert.equal(faded.fadeOut?.curve, 'equal_power');
  const removed = await apply(seq.fades.steps[1]!);
  assert.equal(removed.documentHash, seq.fades.before.documentHash);
  assert.equal((removed.entities['clip:clp_1'] as ClipEntity).fadeIn, undefined);
});

// m5b-engine-track-notes: a track carrying notes syncs and hashes as the bridge
// says (fixtures/model/session-document-v2-notes.json), and the notes deltas apply
// (notes "" removes the field and the hash returns to the earlier value).
test('the notes model fixture syncs with its document hash and types the notes', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v2-notes.json',
  );
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const notes: TrackEntity['notes'] = track(snapshot, 'trk-vox').notes;
  assert.equal(notes, 'Lead vocal: comp takes 2 and 5.\nDouble the chorus\t(聲部 B), keep the breaths.\n');
  assert.equal(track(snapshot, 'trk_bass').notes, undefined);
});

test('(h) track notes follow session.changed and their removal restores the hash', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  const apply = (s: (typeof seq.steps)[number]) =>
    model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  for (const s of [...seq.steps, ...seq.locators.steps, ...seq.master.steps]) await apply(s);
  assert.equal(model.getSnapshot()!.documentHash, seq.notes.before.documentHash);
  const set = await apply(seq.notes.steps[0]!);
  assert.equal(set.documentHash, seq.notes.steps[0]!.documentHash);
  assert.equal(track(set, 'trk_1').notes, seq.notes.text);
  const removed = await apply(seq.notes.steps[1]!);
  assert.equal(removed.documentHash, seq.notes.before.documentHash);
  assert.equal(track(removed, 'trk_1').notes, undefined);
});

// m6a-engine-clip-mute: the mute model fixture syncs and hashes as the bridge
// says, and the mute deltas apply (unmuting removes the field and the hash
// returns to the earlier value).
test('the mute model fixture syncs with its document hash and types the flag', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v4-mute.json',
  );
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const clip = (id: string) => snapshot.entities[`clip:${id}`] as ClipEntity;
  const muted: ClipEntity['muted'] = clip('clp_1').muted;
  assert.equal(muted, true);
  assert.equal(clip('clp_2').muted, undefined);
});

test('(i) clip mute follows session.changed and unmuting restores the hash', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  const apply = (s: (typeof seq.steps)[number]) =>
    model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  for (const s of [...seq.steps, ...seq.locators.steps, ...seq.master.steps]) await apply(s);
  assert.equal(model.getSnapshot()!.documentHash, seq.mute.before.documentHash);
  const set = await apply(seq.mute.steps[0]!);
  assert.equal(set.documentHash, seq.mute.steps[0]!.documentHash);
  assert.equal((set.entities['clip:clp_1'] as ClipEntity).muted, true);
  const removed = await apply(seq.mute.steps[1]!);
  assert.equal(removed.documentHash, seq.mute.before.documentHash);
  assert.equal((removed.entities['clip:clp_1'] as ClipEntity).muted, undefined);
});

// m6b-clip-lane: the clip lane model fixture syncs and hashes as the bridge says,
// and the lane deltas apply (lane 0 removes the field and the hash returns).
test('the clip lane model fixture syncs with its document hash and types the lane', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v5-clip-lane.json',
  );
  const chunk = {
    revision: 'r7',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const clip = (id: string) => snapshot.entities[`clip:${id}`] as ClipEntity;
  const lane: ClipEntity['lane'] = clip('clp_1').lane;
  assert.equal(lane, 2);
  assert.equal(clip('clp_2').lane, undefined);
});

test('(j) a take lane follows session.changed and lane 0 restores the hash', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  const apply = (s: (typeof seq.steps)[number]) =>
    model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  for (const s of [...seq.steps, ...seq.locators.steps, ...seq.master.steps]) await apply(s);
  assert.equal(model.getSnapshot()!.documentHash, seq.clipLane.before.documentHash);
  const set = await apply(seq.clipLane.steps[0]!);
  assert.equal(set.documentHash, seq.clipLane.steps[0]!.documentHash);
  assert.equal((set.entities['clip:clp_1'] as ClipEntity).lane, 2);
  const removed = await apply(seq.clipLane.steps[1]!);
  assert.equal(removed.documentHash, seq.clipLane.before.documentHash);
  assert.equal((removed.entities['clip:clp_1'] as ClipEntity).lane, undefined);
});

// m5b-ui-inserts-master: the master fader is a gesture on master:master
// (docs/schemas/protocol-gestures-v0.md: the master target always exists).
// While the entity is absent (0 dB) the overlay stands on a synthetic entity
// at 0; an unrelated delta keeps a held master gesture; the commit that adds
// or removes master:master drops the ended overlay.
const gainOf = (entity: unknown) => (entity as { gainMilliDb: number } | undefined)?.gainMilliDb;

test('(g) a master gesture begins while master:master is absent, overlays a synthetic entity and survives unrelated deltas', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  assert.equal(model.getSnapshot()!.master, null);
  model.beginGesture('master:master', 'gainMilliDb');
  assert.equal(model.getView().gesture?.ref, 'master:master');
  assert.equal(model.select('master:master'), undefined, 'no value yet: nothing to overlay');
  model.setGesture(-4500);
  assert.deepEqual(model.select('master:master'), { schema: 'siann.entity.master.v1', id: 'master', gainMilliDb: -4500 });
  assert.equal(model.getSnapshot()!.master, null, 'the snapshot is untouched');
  // The locators steps change nothing of the master: the held gesture stays.
  for (const s of seq.locators.steps) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.equal(model.getView().gesture?.ref, 'master:master');
  assert.equal(gainOf(model.select('master:master')), -4500);
  // Ended, the overlay waits for its commit, which adds master:master and drops it.
  assert.equal(model.endGesture(), -4500);
  assert.equal(gainOf(model.select('master:master')), -4500);
  const added = seq.master.steps[0]!;
  await model.applyChanged(added.event as unknown as SessionChanged, added.fetch.result.entities as unknown as FetchedEntity[]);
  assert.equal(model.getView().gesture, null);
  assert.equal(gainOf(model.select('master:master')), -6000);
});

test('(g) the commit that removes master:master drops an ended master overlay, and a sync keeps a held one', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of [...seq.locators.steps, ...seq.master.steps.slice(0, 2)]) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.equal(model.getSnapshot()!.master?.gainMilliDb, -3000);
  model.beginGesture('master:master', 'gainMilliDb');
  model.setGesture(0);
  model.endGesture();
  const removed = seq.master.steps[2]!;
  await model.applyChanged(removed.event as unknown as SessionChanged, removed.fetch.result.entities as unknown as FetchedEntity[]);
  assert.equal(model.getView().gesture, null);
  assert.equal(model.select('master:master'), undefined);
  // A held master gesture survives a sync of the same session with the master absent.
  const fresh = new ReadModel();
  await fresh.fromSync(chunks, 'ses_1');
  fresh.beginGesture('master:master', 'gainMilliDb');
  fresh.setGesture(-1000);
  await fresh.fromSync(chunks, 'ses_1');
  assert.equal(fresh.getView().gesture?.ref, 'master:master');
  assert.equal(gainOf(fresh.select('master:master')), -1000);
  // Pan is no master parameter.
  fresh.cancelGesture();
  assert.throws(() => fresh.beginGesture('master:master', 'pan'), (e: unknown) => e instanceof ReadModelError && e.code === 'not_continuous');
});

// m5b-engine-markers: marker:<id> refs, the markers table of a sync chunk, and
// its deltas. Without them parseRef refused the refs (invalid_ref) and a sync of
// a document with a marker failed its hash check.
test('(i) marker refs parse, sync as a table and follow session.changed', async () => {
  assert.deepEqual(parseRef('marker:mk_1'), { type: 'marker', id: 'mk_1' });
  assert.deepEqual(parseRef('marker:mk-2'), { type: 'marker', id: 'mk-2' });

  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of [...seq.locators.steps, ...seq.master.steps, ...seq.buses.steps]) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.deepEqual(model.getSnapshot()!.markers, []);
  const expected: Array<Array<[string, string, string | undefined, string]>> = [
    [['mk_pos', '0', undefined, 'Intro']],
    [['mk_cyc', '96000', '48000', ''], ['mk_pos', '0', undefined, 'Intro']],
    [['mk_cyc', '144000', '96000', ''], ['mk_pos', '0', undefined, 'Intro']],
    [['mk_cyc', '144000', '96000', 'Chorus 聲'], ['mk_pos', '0', undefined, 'Intro']],
    [['mk_pos', '0', undefined, 'Intro']],
  ];
  for (let i = 0; i < seq.markers.steps.length; i += 1) {
    const s = seq.markers.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    // The document hash is the engine's (the generator's src/hash).
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    assert.deepEqual(
      snapshot.markers.map((m) => [m.id, m.position, m.length, m.name]),
      expected[i],
      `step ${i}`,
    );
    for (const m of snapshot.markers) assert.equal(snapshot.entities[`marker:${m.id}`], m);
  }
  assert.equal(model.getSnapshot()!.entities['marker:mk_cyc'], undefined);

  const synced = await new ReadModel().fromSync(seq.markers.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.markers.steps[1]!.documentHash);
  assert.deepEqual(synced.markers.map((m) => m.id), ['mk_cyc', 'mk_pos']);
  assert.equal(synced.markers[0]!.number, 1);
  assert.equal(synced.markers[1]!.number, 1);
});

// The v4 model fixture with markers hashes as the bridge says.
test('the markers model fixture syncs with its document hash', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v4-markers.json',
  );
  const chunk = {
    revision: 'r9',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.deepEqual(snapshot.markers.map((m) => m.id), ['mrk-blank', 'mrk_loop', 'mrk_verse']);
  assert.equal(snapshot.markers[1]!.length, '192000');
  assert.equal(snapshot.markers[0]!.name, '');
});

// m6a-lanes: the v5 model fixture with automation lanes hashes as the bridge
// says, so a session with lanes syncs (nothing draws them yet).
test('the automation lanes model fixture syncs with its document hash', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v5-lanes.json',
  );
  const chunk = {
    revision: 'r9',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.deepEqual(snapshot.automationLanes.map((l) => l.id), [
    'aut-bass-pan', 'aut_drums_bus_pan', 'aut_drums_gain', 'aut_fx_gain', 'aut_master', 'aut_vox_send',
  ]);
  assert.equal(snapshot.automationLanes[1]!.read, false);
  assert.deepEqual(parseRef('automation_lane:aut_master'), { type: 'automation_lane', id: 'aut_master' });
});

// m6b-midi-model: the v6 model fixture hashes as the bridge says, so a session
// with an instrument track and MIDI clips syncs (nothing draws the clips yet).
test('a session with an instrument track and MIDI clips syncs', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v6-midi.json',
  );
  const chunk = {
    revision: 'r9',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.deepEqual(snapshot.midiClips.map((c) => [c.id, c.trackId, c.lane, c.muted, c.events.length]), [
    ['mcl-take', 'trk_keys', 2, true, 0],
    ['mcl_chords', 'trk_keys', undefined, undefined, 9],
  ]);
  assert.equal(snapshot.entities['midi_clip:mcl_chords'], snapshot.midiClips[1]);
  // The instrument track is listed with the others; its MIDI clips are no audio clips.
  assert.equal(snapshot.trackOrder.at(-1), 'trk_keys');
  assert.equal(track(snapshot, 'trk_keys').kind, 'instrument');
  assert.deepEqual(track(snapshot, 'trk_keys').midiInput, { port: 0, channel: 0 });
  assert.ok(snapshot.tracks.filter((t) => t.id !== 'trk_keys').every((t) => t.kind === 'audio'));
  assert.ok(snapshot.clips.every((c) => c.trackId !== 'trk_keys'));
  assert.deepEqual(parseRef('midi_clip:mcl-take'), { type: 'midi_clip', id: 'mcl-take' });
});

test('MIDI clips and an instrument track follow session.changed', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of [...seq.locators.steps, ...seq.master.steps, ...seq.buses.steps, ...seq.markers.steps]) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  assert.equal(model.getSnapshot()!.documentHash, seq.midi.before.documentHash);
  const expected: string[][] = [[], [], ['mcl_1'], ['mcl_1', 'mcl_2'], ['mcl_1', 'mcl_2'], ['mcl_1'], []];
  assert.equal(seq.midi.steps.length, expected.length);
  for (let i = 0; i < seq.midi.steps.length; i += 1) {
    const s = seq.midi.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    assert.deepEqual(ids(snapshot.midiClips), expected[i], `step ${i}`);
  }
  assert.equal(model.getSnapshot()!.entities['track:trk_keys'], undefined);
  assert.equal(model.getSnapshot()!.documentHash, seq.midi.before.documentHash);
  const synced = await new ReadModel().fromSync(seq.midi.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.midi.steps[4]!.documentHash);
  assert.deepEqual(ids(synced.midiClips), ['mcl_1', 'mcl_2']);
});

// m6c-groups-vca: the v7 model fixture hashes as the bridge says, so a session
// with VCAs and groups syncs; their refs parse.
test('a session with VCAs and groups syncs', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v7-groups.json',
  );
  const chunk = {
    revision: 'r9',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  assert.deepEqual(snapshot.vcas.map((v) => [v.id, v.gainMilliDb, v.mute]), [
    ['vca-1', -6000, false],
    ['vca_spare', -2147483648, true],
  ]);
  assert.deepEqual(snapshot.groups.map((g) => [g.id, g.members, g.vcaId]), [
    ['grp-keys', ['track:trk_keys'], undefined],
    ['grp_drums', ['bus:bus-drums', 'track:trk_bass', 'track:trk_drums'], 'vca-1'],
  ]);
  assert.equal(snapshot.entities['vca:vca-1'], snapshot.vcas[0]);
  assert.equal(snapshot.entities['group:grp_drums'], snapshot.groups[1]);
  assert.deepEqual(parseRef('vca:vca-1'), { type: 'vca', id: 'vca-1' });
  assert.deepEqual(parseRef('group:grp_drums'), { type: 'group', id: 'grp_drums' });
});

test('VCAs and groups follow session.changed; a VCA edit touches the VCA alone', async () => {
  const model = new ReadModel();
  await model.fromSync(chunks);
  for (let i = 0; i < seq.steps.length; i += 1) await model.applyChanged(step(i).event, step(i).fetched);
  for (const s of [...seq.locators.steps, ...seq.master.steps, ...seq.buses.steps, ...seq.markers.steps, ...seq.midi.steps]) {
    await model.applyChanged(s.event as unknown as SessionChanged, s.fetch.result.entities as unknown as FetchedEntity[]);
  }
  const before = model.getSnapshot()!;
  const snapshots: Snapshot[] = [];
  for (let i = 0; i < seq.groups.steps.length; i += 1) {
    const s = seq.groups.steps[i]!;
    const snapshot = await model.applyChanged(
      s.event as unknown as SessionChanged,
      s.fetch.result.entities as unknown as FetchedEntity[],
    );
    assert.equal(snapshot.documentHash, s.documentHash, `step ${i}`);
    snapshots.push(snapshot);
  }
  assert.deepEqual(ids(before.vcas), []);
  assert.deepEqual(ids(snapshots[0]!.vcas), ['vca_1']);
  assert.deepEqual(ids(snapshots[1]!.groups), ['grp_1']);
  // vca.set_gain: the VCA changes, every track entity is the same object.
  assert.equal(snapshots[2]!.vcas[0]!.gainMilliDb, -6000);
  assert.equal(snapshots[2]!.entities['track:trk_1'], snapshots[1]!.entities['track:trk_1']);
  assert.equal(snapshots[2]!.entities['track:trk_2'], snapshots[1]!.entities['track:trk_2']);
  // group.set_mute: both members, the group unchanged.
  assert.equal(track(snapshots[3]!, 'trk_1').mute, true);
  assert.equal(track(snapshots[3]!, 'trk_2').mute, true);
  assert.equal(snapshots[3]!.entities['group:grp_1'], snapshots[2]!.entities['group:grp_1']);
  // track.remove of a member: the group holds the other one.
  assert.deepEqual(snapshots[4]!.groups[0]!.members, ['track:trk_2']);
  const synced = await new ReadModel().fromSync(seq.groups.sync as unknown as SyncChunk[]);
  assert.equal(synced.documentHash, seq.groups.steps[3]!.documentHash);
  assert.deepEqual(ids(synced.vcas), ['vca_1']);
  assert.deepEqual(ids(synced.groups), ['grp_1']);
});

// m5b-ui-sends-buses (protocol-gestures-v0.md): a bus fader's gain and a
// send's level take a gesture overlay, as a track's gain does, and a bus's pan
// since m6a-write-passes; no send field but the level does.
test('(j) a gesture overlay on a bus gain and on a send level; select() shows it, the snapshot stays', async () => {
  const model = new ReadModel();
  await model.fromSync(seq.buses.sync as unknown as SyncChunk[], 'ses_1');
  const committedBus = model.getSnapshot()!.entities['bus:b1'] as unknown as { gainMilliDb: number };
  model.beginGesture('bus:b1', 'gainMilliDb');
  model.setGesture(-7000);
  assert.equal(gainOf(model.select('bus:b1')), -7000);
  assert.equal(gainOf(model.getSnapshot()!.buses[0]), committedBus.gainMilliDb, 'the snapshot is untouched');
  model.cancelGesture();
  model.beginGesture('send:s1', 'levelMilliDb');
  model.setGesture(-15000);
  assert.equal((model.select('send:s1') as unknown as { levelMilliDb: number }).levelMilliDb, -15000);
  assert.equal((model.select('bus:b1') as unknown as { gainMilliDb: number }).gainMilliDb, committedBus.gainMilliDb, 'the bus shows its committed gain');
  model.cancelGesture();
  for (const [ref, field] of [['send:s1', 'gainMilliDb'], ['send:s1', 'pan'], ['track:trk_1', 'levelMilliDb']] as const) {
    assert.throws(() => model.beginGesture(ref, field), (e: unknown) => e instanceof ReadModelError && e.code === 'not_continuous', `${ref} ${field}`);
  }
});

// m6c-sidechain: a slot's sidechain ({trackId} or {busId}) syncs with the fixture's
// document hash and is typed on the slot.
test('a session whose slots carry a sidechain syncs and types the source', async () => {
  const fixture = readFixture<{ document: Record<string, unknown>; entityHashes: readonly unknown[]; documentHash: string }>(
    'model',
    'session-document-v7-sidechain.json',
  );
  const chunk = {
    revision: 'r9',
    seq: '0',
    documentHash: fixture.documentHash,
    entities: fixture.entityHashes.length,
    meters: null,
    chunk: fixture.document as unknown as SyncChunk['chunk'],
    next: null,
  } as unknown as SyncChunk;
  const snapshot = await new ReadModel().fromSync([chunk]);
  assert.equal(snapshot.documentHash, fixture.documentHash);
  const slot = (id: string) => snapshot.entities[`plugin_slot:${id}`] as PluginSlotEntity;
  const key: PluginSlotEntity['sidechain'] = slot('slt_comp').sidechain;
  assert.deepEqual(key, { trackId: 'trk-vox' });
  assert.deepEqual(slot('slt_eq').sidechain, { busId: 'bus_fx' });
});

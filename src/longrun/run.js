'use strict';

// The long recording run (m6b-hour-run; architecture spec, "Production-level
// criteria" and "Recording"; docs/schemas/long-record-report-v1.md): records up to 16
// tracks through the protocol, commits an edit every 10 s, kills siann-engine,
// restarts it on the bundle, accepts the pending takes and returns the report with
// its verdict (src/longrun/verdict.js).
//
// The engine clients and the clock are injected, so the unit tests run an hour's
// logic in milliseconds.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RuntimeError } = require('../runtime/client');
const { verdict } = require('./verdict');
const { checkReadable } = require('./wav');

const REPORT_SCHEMA = 'siann.long_record_report.v1';
const JOURNAL_SCHEMA = 'siann.journal_record.v1';
const EDIT_EVERY_MS = 10000;
const PING_EVERY_MS = 100;
const POSITION_TIMEOUT_MS = 30000;

const realClock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  timer: (ms) => {
    let handle;
    const done = new Promise((resolve) => { handle = setTimeout(resolve, ms); });
    return { done, cancel: () => clearTimeout(handle) };
  },
};

const round = (value, digits) => Number(value.toFixed(digits));

function machine() {
  const cpus = os.cpus();
  return { platform: process.platform, release: os.release(), arch: process.arch, cpu: cpus.length ? cpus[0].model.trim() : 'unknown',
    cpus: cpus.length, memoryBytes: os.totalmem(), node: process.version };
}

// The session at `bundle` on the opened device, its tracks with inputs, armed.
async function setUp(client, options, report) {
  const { device, input, tracks, bundle } = options;
  report.engine = await client.request('engine.about');
  const opened = await client.request('engine.select_device', { id: device, inputId: input });
  const channels = opened.input ? opened.input.channels : 0;
  if (!channels) throw new RuntimeError('no_input', `${input} opened no input channel`);
  const created = await client.request('session.create', { path: bundle });
  report.acknowledged.push({ id: created.revision, kind: 'setup', found: null });
  report.device = (await client.request('engine.status')).device;

  const trackIds = Array.from({ length: tracks }, (_, i) => `trk_long_${String(i + 1).padStart(2, '0')}`);
  for (const [i, trackId] of trackIds.entries()) {
    const { revision } = await client.request('command.execute', { commands: [
      { op: 'track.add', trackId, name: `Long ${i + 1}`, channels: 1 },
      { op: 'track.set_input', trackId, input: { port: i % channels, channels: 1 } },
    ] });
    report.acknowledged.push({ id: revision.id, kind: 'setup', found: null });
  }
  for (const trackId of trackIds) await client.request('record.arm', { trackId, armed: true });
  return trackIds;
}

// The recording stopped without being asked to: which takes ended, and why.
async function recordingEnded(client, trackId) {
  const state = await client.request('record.arm', { trackId, armed: true });
  const takes = state.takes.map((take) => `${take.takeId} by ${take.endedBy || 'nothing'}`).join(', ');
  return new RuntimeError('recording_ended', `the recording ended before the run did: ${takes || 'no takes'}`);
}

// Pings and edits until endMs after `start`. A ping is skipped while one is out, so a
// late reply is one long reply and not a queue of them. Throws the first failure.
// Resolves with settle(), which awaits what is still out, and countPing(), which counts
// a reply still out with the time it has waited.
async function keepBusy(client, { trackIds, start, endMs, clock, report }) {
  let failure = null;
  let pingSentAt = null; // while a reply is out
  let ended = false;
  let nextPing = 0;
  let nextEdit = EDIT_EVERY_MS;
  const out = new Set();

  const send = (work) => {
    const sent = work().catch((error) => { failure = failure || error; }).finally(() => out.delete(sent));
    out.add(sent);
  };
  const countPing = () => {
    if (pingSentAt !== null) report.maxStatusReplyMs = Math.max(report.maxStatusReplyMs, round(clock.now() - pingSentAt, 3));
  };
  const ping = async () => {
    pingSentAt = clock.now();
    const status = await client.request('engine.status');
    countPing();
    pingSentAt = null;
    report.statusPings += 1;
    for (const counter of ['xruns', 'underruns', 'srcUnderruns']) report[counter] = Number(status[counter]);
    if (!status.recording && !ended) throw await recordingEnded(client, trackIds[0]);
  };
  const edit = async (n) => {
    const { revision } = await client.request('command.execute', { commands: [
      { op: 'track.set_notes', trackId: trackIds[n % trackIds.length], notes: `Long run edit ${n}` }] });
    report.acknowledged.push({ id: revision.id, kind: 'edit', found: null });
  };

  for (;;) {
    const elapsed = clock.now() - start;
    if (failure) throw failure;
    if (elapsed >= endMs) break;
    if (elapsed >= nextEdit) {
      const n = Math.floor(elapsed / EDIT_EVERY_MS);
      send(() => edit(n));
      nextEdit = (n + 1) * EDIT_EVERY_MS;
    }
    if (elapsed >= nextPing) {
      if (pingSentAt === null) send(ping);
      nextPing = (Math.floor(elapsed / PING_EVERY_MS) + 1) * PING_EVERY_MS;
    }
    await clock.sleep(Math.max(0, Math.min(nextPing, nextEdit, endMs) - (clock.now() - start)));
  }
  ended = true;
  // The caller settles before a clean stop; a kill does not wait.
  return { settle: () => Promise.all(out).then(() => { if (failure) throw failure; }), countPing };
}

// The transport position. While recording, the request changes nothing. An engine that
// is alive but does not answer ends the run instead of hanging it.
async function readPosition(client, clock) {
  const timeout = clock.timer(POSITION_TIMEOUT_MS);
  try {
    const reply = await Promise.race([
      client.request('transport.record', { enabled: true }),
      timeout.done.then(() => {
        throw new RuntimeError('engine_stalled', `the engine did not answer the position within ${POSITION_TIMEOUT_MS / 1000} s`);
      }),
    ]);
    return Number(reply.position);
  } finally {
    timeout.cancel();
  }
}

// Records, then kills or stops. Returns the position just before either, and after a
// stop the takes as the record state lists them.
async function record(client, options, { clock, log, report, trackIds }) {
  const started = await client.request('transport.record', { enabled: true });
  if (!started.recording) throw new RuntimeError('not_recording', 'transport.record began no recording');
  const start = clock.now();
  const killing = options.mode === 'kill';
  log(`recording ${trackIds.length} tracks`);
  const { settle, countPing } = await keepBusy(client, { trackIds, start, endMs: (killing ? options.killAt : options.seconds) * 1000, clock, report });

  if (!killing) await settle();
  // The kill, or the stop, follows the reply with nothing in between.
  const askedAt = clock.now();
  const position = await readPosition(client, clock);
  if (killing) {
    const gone = client.kill();
    const killedAt = clock.now();
    countPing();
    report.killReplyMs = round(killedAt - askedAt, 3);
    report.recordedSeconds = round((killedAt - start) / 1000, 3);
    await gone;
    log(`killed the engine at ${report.recordedSeconds} s`);
    return { position };
  }

  // The position this answers is past the recording's end: the engine closes the takes
  // one after the other first, and playback goes on.
  report.recordedSeconds = round((clock.now() - start) / 1000, 3);
  await client.request('transport.record', { enabled: false });
  log('stopped; waiting for the commit');
  for (;;) {
    // Arming an armed track changes nothing and answers the record state.
    const state = await client.request('record.arm', { trackId: trackIds[0], armed: true });
    if (!state.recording && !state.committing) return { position, stopped: state.takes };
    await clock.sleep(PING_EVERY_MS);
  }
}

// The head document and the pending takes, every chunk of one session.sync.
async function sync(client) {
  const head = { clips: [], media: [] };
  let cursor;
  do {
    const reply = await client.request('session.sync', cursor ? { cursor } : {});
    if (!cursor) Object.assign(head, { revision: reply.revision, pendingTakes: reply.pendingTakes });
    if (reply.chunk.root) head.root = reply.chunk.root;
    head.clips.push(...(reply.chunk.clips || []));
    head.media.push(...(reply.chunk.media || []));
    cursor = reply.next;
  } while (cursor);
  return head;
}

// The ids on main: the head's chain of first parents in journal.ndjson.
function mainHistory(bundle, head) {
  const parents = new Map();
  for (const line of fs.readFileSync(path.join(bundle, 'journal.ndjson'), 'utf8').split('\n')) {
    if (line === '') continue;
    const value = JSON.parse(line);
    if (value.schema !== JOURNAL_SCHEMA) throw new RuntimeError('bad_journal', `journal.ndjson holds a record of schema ${value.schema}`);
    parents.set(value.revision.id, value.revision.parents);
  }
  const main = new Set();
  for (let id = head; id !== undefined && parents.has(id) && !main.has(id); [id] = parents.get(id)) main.add(id);
  return main;
}

// Marks each acknowledged revision found when the engine still serves it and it is on main.
async function probeRevisions(client, bundle, head, acknowledged) {
  const main = mainHistory(bundle, head);
  for (const revision of acknowledged) {
    try {
      await client.request('session.fetch', { refs: ['root:root'], revision: revision.id });
      revision.found = main.has(revision.id);
    } catch (error) {
      if (error.code !== 'revision_unavailable') throw error;
      revision.found = false;
    }
  }
}

// Accepts one pending take; a take the engine cannot recover is reported, not thrown.
async function acceptTake(client, take) {
  try {
    const { jobId } = await client.request('record.recover_take', { takeId: take.takeId, accept: true });
    return { revision: (await client.waitJob(jobId)).result.revision.id };
  } catch (error) {
    if (client.failure) throw error; // the engine is gone
    return { error: `${error.code}: ${error.message}` };
  }
}

function takeReport(take, { captured, sampleRate, accepted, head, bundle }) {
  const clips = head.clips.filter((clip) => clip.mediaId === `med_${take.takeId}`);
  const recovered = clips.reduce((sum, clip) => sum + Number(clip.length), 0);
  const out = { takeId: take.takeId, trackId: take.trackId, sampleRate, startFrame: Number(take.startFrame),
    capturedAtKill: captured, recovered, lost: Math.max(0, captured - recovered), readable: false, ...accepted };
  if (take.durableFrames !== undefined) out.durableFrames = Number(take.durableFrames);
  if (take.endedBy !== undefined) out.endedBy = take.endedBy;
  if (take.overflows !== undefined) out.overflows = Number(take.overflows);
  if (out.error) return out;
  try {
    const media = head.media.find((one) => one.id === `med_${take.takeId}`);
    if (!media || clips.length === 0) throw new Error('the document has no clip of this take');
    checkReadable(path.join(bundle, 'media', `${media.contentHash.replace(/^sha256:/, '')}.${media.format}`),
      clips.map((clip) => Number(clip.sourceStart) + Number(clip.length)));
    out.readable = true;
  } catch (error) {
    out.error = error.message;
  }
  return out;
}

// The bundle in a new engine process: the revisions, the takes, their clips and files.
async function inspect(client, options, { report, recorded, log }) {
  const { bundle } = options;
  const head = await sync(client);
  report.pendingTakes = head.pendingTakes.length;
  await probeRevisions(client, bundle, head.revision, report.acknowledged);

  if (recorded.stopped) {
    // The session is new, so the recording began at frame 0 and the position is its length.
    report.takes = recorded.stopped.map((take) => takeReport(take,
      { captured: recorded.position, sampleRate: head.root.sampleRate, head, bundle }));
  } else {
    const accepted = new Map();
    for (const take of head.pendingTakes) accepted.set(take, await acceptTake(client, take));
    log(`accepted ${head.pendingTakes.length} pending takes`);
    const after = await sync(client);
    report.takes = head.pendingTakes.map((take) => takeReport(take, { captured: recorded.position - Number(take.startFrame),
      sampleRate: take.sampleRate, accepted: accepted.get(take), head: after, bundle }));
  }
  report.takes.sort((a, b) => a.trackId.localeCompare(b.trackId) || a.startFrame - b.startFrame);
  report.overflows = report.takes.reduce((sum, take) => sum + (take.overflows || 0), 0);
}

// Runs fn with a started client and stops it, whatever fn does (stopping a killed one
// is harmless).
async function withClient(createClient, launch, fn) {
  const client = createClient(launch);
  try {
    await client.start();
    return await fn(client);
  } finally {
    await client.stop();
  }
}

// options: device, input, seconds, tracks, mode ("kill" or "stop"), killAt and seed
// (null without one), bundle (absolute, not there yet). Resolves with the report,
// whatever happens: a run that cannot finish has `error` and a failing verdict.
async function longRecordRun(options, { createClient, clock = realClock, log = () => {} }) {
  const { device, seconds, tracks, mode, killAt, seed, bundle } = options;
  const args = ['--device', device];
  const report = { schema: REPORT_SCHEMA, startedAt: new Date().toISOString(), finishedAt: null, machine: machine(), engine: null,
    device: null, bundle, mode, seed, killAt, seconds, tracks, recordedSeconds: null, killReplyMs: null, pendingTakes: null,
    takes: [], acknowledged: [], xruns: 0, underruns: 0, srcUnderruns: 0, overflows: 0, statusPings: 0, maxStatusReplyMs: 0 };
  try {
    const recorded = await withClient(createClient, { session: null, args }, async (client) => {
      const trackIds = await setUp(client, options, report);
      return record(client, options, { clock, log, report, trackIds });
    });
    await withClient(createClient, { session: bundle, args }, (client) => inspect(client, options, { report, recorded, log }));
  } catch (error) {
    report.error = { code: error.code || 'internal_error', message: error.message };
  }
  report.finishedAt = new Date().toISOString();
  report.verdict = verdict(report);
  return report;
}

module.exports = { REPORT_SCHEMA, longRecordRun };

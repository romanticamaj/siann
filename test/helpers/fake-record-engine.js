'use strict';

// A virtual clock and a fake recording engine for the long run's unit tests
// (m6b-hour-run): the clients src/longrun/run.js drives, over one bundle on disk,
// with every time read from the virtual clock. It is not the engine:
// test/long-record-engine.test.js runs the real one.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { RuntimeError } = require('../../src/runtime/client');

// now() in ms and sleep(ms). Timers fire in order of time, one per turn of the event
// loop, so everything a timer woke has settled before the next one.
function virtualClock() {
  let now = 0;
  let order = 0;
  let running = false;
  const timers = [];
  const pump = () => {
    if (timers.length === 0) { running = false; return; }
    timers.sort((a, b) => a.at - b.at || a.order - b.order);
    const timer = timers.shift();
    now = timer.at;
    timer.resolve();
    setImmediate(pump);
  };
  return {
    now: () => now,
    sleep: (ms) => new Promise((resolve) => {
      order += 1;
      timers.push({ at: now + ms, order, resolve });
      if (!running) { running = true; setImmediate(pump); }
    }),
    // A cancelled timer is gone: it does not move the clock.
    timer: (ms) => {
      const entry = {};
      const done = new Promise((resolve) => {
        order += 1;
        Object.assign(entry, { at: now + ms, order, resolve });
        timers.push(entry);
        if (!running) { running = true; setImmediate(pump); }
      });
      return { done, cancel: () => { const i = timers.indexOf(entry); if (i >= 0) timers.splice(i, 1); } };
    },
  };
}

// A mono float32 WAV of `frames` frames whose header claims `claimed`.
function floatWav(sampleRate, frames, claimed = frames) {
  const bytes = Buffer.alloc(44 + frames * 4);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + claimed * 4, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(3, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 4, 28);
  bytes.writeUInt16LE(4, 32);
  bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(claimed * 4, 40);
  return bytes;
}

// options: sampleRate, channels (the input's), lost (frames the kill costs a take),
// recordOffset (a take begins at the playhead, 0, and lands this far before it),
// stopTake(take) (what a clean stop changes of a take: its frames, its endedBy),
// statusDelay(n) (ms the n-th engine.status takes), overflowOn (a track whose take an
// overflow ended and continued), endAfter (ms after which the recording ends by
// itself), dieAfter (ms after which the engine is gone), stallAfter (ms after which it
// answers no transport.record), dropLastRevision and
// offMain (what the restart finds of the last edit), truncate (a take whose file is
// short).
class FakeRecordEngine {
  constructor(clock, options = {}) {
    this.clock = clock;
    this.options = { sampleRate: 1000, channels: 2, lost: 300, recordOffset: 20, statusDelay: () => 1, stopTake: () => ({}), ...options };
    this.log = []; // {at, client, method, params}; launches, kills and stops too
    this.revisions = [];
    this.doc = { root: {}, tracks: [], clips: [], media: [] };
    this.takes = [];
    this.pending = [];
    this.armed = [];
    this.recordingSince = null;
    this.committingPolls = 0;
    this.statuses = 0;
    this.clients = 0;
  }

  createClient({ session, args }) {
    this.clients += 1;
    return new FakeRecordClient(this, this.clients, session, args);
  }

  calls(method) {
    return this.log.filter((entry) => entry.method === method);
  }

  commit(diff) {
    const id = `r${this.revisions.length + 1}`;
    this.revisions.push({ id, parents: this.revisions.length ? [this.revisions.at(-1).id] : [], diff });
    this.writeJournal();
    return id;
  }

  writeJournal() {
    fs.writeFileSync(path.join(this.bundle, 'journal.ndjson'), this.revisions.map((revision, i) => `${JSON.stringify({
      schema: 'siann.journal_record.v1', seq: String(i + 1), revision })}\n`).join(''));
  }

  position() {
    return Math.round(((this.clock.now() - this.recordingSince) / 1000) * this.options.sampleRate);
  }

  // The takes of the recording with the frames each holds on disk.
  endRecording(frames) {
    const { overflowOn, recordOffset, sampleRate } = this.options;
    const takes = [];
    for (const trackId of this.armed) {
      const take = { takeId: `take_${trackId}`, trackId, channels: 1, sampleRate, startFrame: String(-recordOffset), frames };
      if (trackId === overflowOn) {
        takes.push({ ...take, frames: 4000, endedBy: 'overflow', overflows: '12' });
        takes.push({ ...take, takeId: `${take.takeId}_b`, startFrame: String(5000 - recordOffset), frames: frames - 5000 });
      } else {
        takes.push(take);
      }
    }
    this.recordingSince = null;
    return takes;
  }

  place(take) {
    const { sampleRate, truncate } = this.options;
    const short = take.takeId === truncate ? 10 : 0;
    const bytes = floatWav(sampleRate, take.frames - short, take.frames);
    const hex = crypto.createHash('sha256').update(take.takeId).update(bytes).digest('hex');
    fs.mkdirSync(path.join(this.bundle, 'media'), { recursive: true });
    fs.writeFileSync(path.join(this.bundle, 'media', `${hex}.wav`), bytes);
    this.doc.media.push({ id: `med_${take.takeId}`, contentHash: `sha256:${hex}`, format: 'wav', channels: 1,
      sampleRate, frames: String(take.frames) });
    this.doc.clips.push({ id: `clp_${take.takeId}`, trackId: take.trackId, mediaId: `med_${take.takeId}`,
      sourceStart: '0', length: String(take.frames) });
  }

  onKill() {
    if (this.recordingSince !== null) {
      this.pending = this.endRecording(this.position() - this.options.lost);
    }
    this.armed = [];
    if (this.options.dropLastRevision) { this.revisions.pop(); this.writeJournal(); }
    if (this.options.offMain) { // the last edit is there, but the head's parents pass it by
      const last = this.revisions.at(-1);
      this.revisions.push({ id: `r${this.revisions.length + 1}`, parents: last.parents });
      this.writeJournal();
    }
  }
}

class FakeRecordClient {
  constructor(engine, number, session, args) {
    Object.assign(this, { engine, number, session, args, dead: false });
  }

  note(method, params = {}) {
    this.engine.log.push({ at: this.engine.clock.now(), client: this.number, method, params });
  }

  async start() {
    this.note('(start)', { session: this.session, args: this.args });
  }

  async kill() {
    this.note('(kill)');
    this.dead = true;
    this.engine.onKill();
  }

  async stop() {
    if (!this.dead) this.note('(stop)');
    this.dead = true;
  }

  async request(method, params = {}) {
    const { engine } = this;
    const { dieAfter, endAfter, stallAfter, statusDelay } = engine.options;
    if (dieAfter !== undefined && engine.clock.now() >= dieAfter) this.dead = true;
    if (this.dead) throw new RuntimeError('engine_exited', 'the fake engine is gone');
    this.note(method, params);
    if (method === 'engine.status') {
      engine.statuses += 1;
      await engine.clock.sleep(statusDelay(engine.statuses));
      if (this.dead) throw new RuntimeError('engine_exited', 'the fake engine is gone');
    }
    if (endAfter !== undefined && engine.recordingSince !== null && engine.position() >= endAfter) {
      engine.takes = engine.endRecording(endAfter).map((take) => ({ ...take, endedBy: 'device' }));
    }
    if (method === 'transport.record' && stallAfter !== undefined && engine.recordingSince !== null
      && engine.position() >= stallAfter) await new Promise(() => {});
    const handler = this[method];
    if (!handler) throw new RuntimeError('unknown_method', method);
    return handler.call(this, params, engine);
  }

  async waitJob(jobId) {
    this.note('(waitJob)', { jobId });
    const { engine } = this;
    const take = engine.pending.find((t) => `job_${t.takeId}` === jobId);
    engine.pending = engine.pending.filter((t) => t !== take);
    engine.place(take);
    return { jobId, state: 'done', result: { takeId: take.takeId, revision: { id: engine.commit() } } };
  }

  'engine.about'() { return { name: 'siann-engine', version: 'fake' }; }

  'engine.select_device'(params, engine) {
    engine.device = { id: params.id, sampleRate: engine.options.sampleRate, bufferFrames: 256,
      input: { id: params.inputId, channels: engine.options.channels } };
    return engine.device;
  }

  'session.create'(params, engine) {
    engine.bundle = params.path;
    fs.mkdirSync(params.path);
    engine.doc.root = { id: 'root', sampleRate: engine.options.sampleRate };
    return { sessionId: 'ses_1', revision: engine.commit() };
  }

  'engine.status'(params, engine) {
    return { device: engine.device, recording: engine.recordingSince !== null, xruns: '3', underruns: '2', srcUnderruns: '1' };
  }

  'command.execute'({ commands }, engine) {
    for (const command of commands) {
      if (command.op === 'track.add') engine.doc.tracks.push({ id: command.trackId });
    }
    return { revision: { id: engine.commit() } };
  }

  recordState(engine) {
    const committing = engine.committingPolls > 0;
    return { recording: engine.recordingSince !== null, committing, armed: engine.armed,
      takes: engine.takes.map(({ frames, ...take }) => ({ ...take, durableFrames: String(frames), overflows: take.overflows || '0',
        endedBy: take.endedBy || 'stop' })) };
  }

  'record.arm'({ trackId }, engine) {
    if (engine.recordingSince !== null) throw new RuntimeError('invalid_state', 'recording');
    if (!engine.armed.includes(trackId)) engine.armed.push(trackId);
    const state = this.recordState(engine);
    if (engine.committingPolls > 0) {
      engine.committingPolls -= 1;
      if (engine.committingPolls === 0) {
        for (const take of engine.takes) engine.place(take);
        engine.commit();
      }
    }
    return state;
  }

  'transport.record'({ enabled }, engine) {
    if (enabled && engine.recordingSince === null) engine.recordingSince = engine.clock.now();
    const position = String(engine.recordingSince === null ? 0 : engine.position());
    if (!enabled) {
      engine.takes = engine.endRecording(Number(position)).map((take) => ({ ...take, ...engine.options.stopTake(take) }));
      engine.committingPolls = 3;
    }
    return { playing: true, recording: engine.recordingSince !== null, position, armed: engine.armed };
  }

  // Two chunks: the clips come with the second one.
  'session.sync'({ cursor }, engine) {
    const { root, tracks, clips, media } = engine.doc;
    return { revision: engine.revisions.at(-1).id, next: cursor ? null : 'sync_1:1',
      pendingTakes: [...engine.pending].reverse().map(({ frames, ...take }) => take),
      chunk: cursor ? { tracks: [], clips, media: [] } : { root, tracks, clips: [], media } };
  }

  'session.fetch'({ revision }, engine) {
    if (!engine.revisions.some((r) => r.id === revision)) throw new RuntimeError('revision_unavailable', revision);
    return { revision, entities: [{ ref: 'root:root', entity: engine.doc.root }] };
  }

  'record.recover_take'({ takeId, accept }, engine) {
    if (!accept || !engine.pending.some((take) => take.takeId === takeId)) throw new RuntimeError('take_not_found', takeId);
    return { jobId: `job_${takeId}`, kind: 'record.recover_take', state: 'queued' };
  }
}

module.exports = { FakeRecordEngine, virtualClock };

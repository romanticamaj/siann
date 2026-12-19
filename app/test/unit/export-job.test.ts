// A render as the dialog follows it (m5c-ui-export): render.start once, then
// job.status polled on the injected scheduler until the job is done or
// failed. The client stub refuses any other method, so an export that sent a
// command would fail here: a render commits no revision. No timer, no clock.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Exporter, EXPORT_POLL_MS, type ExportJobView } from '../../src/renderer/model/export-job';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { FakeScheduler, settle } from './support/fakes';

const RESULT = { path: '/x/renders/mix.wav', frames: '144000', sampleRate: 48000, channels: 2, contentHash: 'sha256:0' };

function setUp(answers: { start?: unknown; status?: unknown[] }) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const scheduler = new FakeScheduler();
  const statuses = [...(answers.status ?? [])];
  const client = {
    request(method: string, params: Record<string, unknown>): Promise<unknown> {
      sent.push({ method, params });
      if (method !== 'render.start' && method !== 'job.status') assert.fail(`an export sends no ${method}`);
      const answer = method === 'render.start' ? (answers.start ?? { jobId: 'job_1', kind: 'render', state: 'queued' }) : statuses.shift();
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  const exporter = new Exporter({ client, schedule: scheduler.schedule });
  const seen: ExportJobView[] = [];
  exporter.subscribe(() => seen.push(exporter.getSnapshot()));
  const poll = async () => {
    await settle();
    scheduler.fire(EXPORT_POLL_MS);
    await settle();
  };
  return { exporter, scheduler, sent, seen, poll };
}

test('queued, rendering, done: one render.start, then job.status each poll', async () => {
  const { exporter, scheduler, sent, seen, poll } = setUp({ status: [{ state: 'queued' }, { state: 'running' }, { state: 'done', result: RESULT }] });
  assert.equal(exporter.getSnapshot().state, 'idle');
  exporter.start({ name: 'mix' });
  assert.equal(exporter.getSnapshot().state, 'queued');
  // One export at a time.
  exporter.start({ name: 'other' });
  for (let i = 0; i < 3; i += 1) await poll();
  assert.deepEqual(sent, [
    { method: 'render.start', params: { name: 'mix' } },
    ...Array.from({ length: 3 }, () => ({ method: 'job.status', params: { jobId: 'job_1' } })),
  ]);
  assert.deepEqual([...new Set(seen.map((v) => v.state))], ['queued', 'running', 'done']);
  assert.equal(exporter.getSnapshot().name, 'mix');
  assert.equal(exporter.getSnapshot().result?.frames, '144000');
  assert.equal(scheduler.pending().length, 0, 'the polling ends with the job');
});

test('no progress in job.status: null; framesDone and framesTotal: their ratio', async () => {
  const { exporter, poll } = setUp({ status: [{ state: 'running' }, { state: 'running', progress: { framesDone: '36000', framesTotal: '144000' } }] });
  exporter.start({ name: 'mix' });
  await poll();
  assert.equal(exporter.getSnapshot().progress, null);
  await poll();
  assert.equal(exporter.getSnapshot().progress, 0.25);
});

test('a failed job, a refused render.start and a lost engine end failed, with the code and the message', async () => {
  const failed = setUp({ status: [{ state: 'failed', error: { code: 'media_missing', message: 'media med_seed has no file' } }] });
  failed.exporter.start({ name: 'mix' });
  await failed.poll();
  assert.equal(failed.exporter.getSnapshot().state, 'failed');
  assert.deepEqual(failed.exporter.getSnapshot().error, { code: 'media_missing', message: 'media med_seed has no file' });

  const refused = setUp({ start: new ProtocolError('invalid_params', 'name must match') });
  refused.exporter.start({ name: 'mix' });
  await settle();
  assert.deepEqual(refused.exporter.getSnapshot().error, { code: 'invalid_params', message: 'name must match' });
  // A failed export can be tried again.
  refused.exporter.start({ name: 'mix' });
  assert.equal(refused.exporter.getSnapshot().state, 'queued');

  const lost = setUp({ status: [new ProtocolError('disconnected', 'the engine went away')] });
  lost.exporter.start({ name: 'mix' });
  await lost.poll();
  assert.equal(lost.exporter.getSnapshot().error?.code, 'disconnected');

  const odd = setUp({ start: {} });
  odd.exporter.start({ name: 'mix' });
  await settle();
  assert.equal(odd.exporter.getSnapshot().error?.code, 'invalid_response');
});

test('a reset drops a job still running: a late answer changes nothing', async () => {
  const { exporter, scheduler } = setUp({ status: [{ state: 'done', result: RESULT }] });
  exporter.start({ name: 'mix' });
  await settle();
  exporter.reset();
  assert.equal(exporter.getSnapshot().state, 'idle');
  assert.equal(scheduler.pending().length, 0);
  // Reset while render.start is unanswered.
  exporter.start({ name: 'mix' });
  exporter.reset();
  await settle();
  assert.equal(exporter.getSnapshot().state, 'idle');
  assert.equal(scheduler.pending().length, 0);
});

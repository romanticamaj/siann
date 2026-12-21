// What the export dialog does (m5c-ui-export; UI redesign 11.1), without a
// DOM: the name checked as it is typed, an existing file asked about before
// render.start is sent, Replace and "Save as <next>", the failure kept in
// the dialog for another try, no closing while the job runs, and the shell
// given a name, never a path.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { ExportController } from '../../src/renderer/model/export-controller';
import { Exporter, EXPORT_POLL_MS } from '../../src/renderer/model/export-job';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { FakeScheduler, settle } from './support/fakes';
import { sampleSnapshot, snapshotOf, track } from './support/timeline';

const FULL: Capabilities = { methods: ['render.start', 'job.status'], features: { render: true } };
const DONE = { state: 'done', result: { path: '/x', frames: '72000', sampleRate: 48000, channels: 2 } };

function setUp(options: { files?: string[]; status?: unknown; snapshot?: Snapshot; exists?: boolean | null; show?: boolean } = {}) {
  const files = new Set(options.files ?? []);
  const shown: unknown[] = [];
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const scheduler = new FakeScheduler();
  const client = {
    request: async (method: string, params: Record<string, unknown>) => {
      sent.push({ method, params });
      return method === 'render.start' ? { jobId: 'job_1' } : (options.status ?? DONE);
    },
  };
  let open = true;
  const controller = new ExportController({
    exporter: new Exporter({ client, schedule: scheduler.schedule }),
    shell: {
      exists: async (name) => (options.exists !== undefined ? options.exists : files.has(name)),
      show: async (target) => {
        shown.push(target);
        return options.show ?? true;
      },
    },
    snapshot: () => options.snapshot ?? sampleSnapshot(),
    projectOpen: () => open,
  });
  const starts = () => sent.filter((s) => s.method === 'render.start').map((s) => s.params);
  const poll = async () => {
    await settle();
    scheduler.fire(EXPORT_POLL_MS);
    await settle();
  };
  return { controller, poll, shown, starts, close: () => (open = false) };
}

test('it opens with the proposed name and the whole project', async () => {
  const { controller } = setUp({ files: ['Song-mix-1'] });
  await controller.open();
  const view = controller.getSnapshot();
  assert.equal(view.open, true);
  assert.equal(view.name, 'Song-mix-2');
  assert.equal(view.choice, 'whole');
  assert.equal(view.nameError, null);
});

test('a name the engine does not accept is explained while typed, and Export sends nothing', async () => {
  const { controller, starts } = setUp();
  await controller.open();
  controller.setName('夜車 mix');
  assert.equal(controller.getSnapshot().nameError, 'export.nameChars');
  await controller.confirm();
  assert.deepEqual(starts(), []);
  controller.setName('night');
  assert.equal(controller.getSnapshot().nameError, null);
  await controller.confirm();
  assert.deepEqual(starts(), [{ name: 'night' }]);
});

test('an existing file is asked about before render.start: cancel sends nothing, the next name is free, Replace writes it', async () => {
  const { controller, starts } = setUp({ files: ['mix', 'mix-2'] });
  await controller.open();
  controller.setName('mix');
  await controller.confirm();
  assert.deepEqual(controller.getSnapshot().asking, { name: 'mix', next: 'mix-3' });
  assert.deepEqual(starts(), []);
  controller.cancelReplace();
  assert.equal(controller.getSnapshot().asking, null);
  assert.equal(controller.getSnapshot().open, true, 'back in the export dialog');
  assert.deepEqual(starts(), []);
  await controller.confirm();
  controller.saveAsNext();
  assert.equal(controller.getSnapshot().name, 'mix-3');
  assert.equal(controller.getSnapshot().asking, null);
  assert.deepEqual(starts(), [{ name: 'mix-3' }]);

  const other = setUp({ files: ['mix'] });
  await other.controller.open();
  other.controller.setName('mix');
  await other.controller.confirm();
  other.controller.replace();
  assert.deepEqual(other.starts(), [{ name: 'mix' }]);
});

test('while the job runs nothing is edited and Cancel keeps the dialog; then the file is shown by its name', async () => {
  const { controller, poll, shown } = setUp();
  await controller.open();
  controller.setName('mix');
  await controller.confirm();
  assert.equal(controller.getSnapshot().busy, true);
  controller.cancel();
  controller.setName('other');
  controller.setChoice('locators');
  assert.equal(controller.getSnapshot().open, true);
  assert.equal(controller.getSnapshot().name, 'mix');
  assert.equal(controller.getSnapshot().choice, 'whole');
  await poll();
  assert.equal(controller.getSnapshot().job.state, 'done');
  assert.equal(controller.getSnapshot().busy, false);
  await controller.show();
  assert.deepEqual(shown, [{ kind: 'render', name: 'mix' }]);
  controller.cancel();
  assert.equal(controller.getSnapshot().open, false);
  // The next opening starts afresh.
  await controller.open();
  assert.equal(controller.getSnapshot().job.state, 'idle');
});

test('a file that is gone by then says so', async () => {
  const { controller, poll } = setUp({ show: false });
  await controller.open();
  await controller.confirm();
  await poll();
  await controller.show();
  assert.equal(controller.getSnapshot().gone, true);
});

test('a failure stays in the dialog, and Export tries again; a new name clears it', async () => {
  const { controller, poll, starts } = setUp({ status: { state: 'failed', error: { code: 'media_missing', message: 'm' } } });
  await controller.open();
  await controller.confirm();
  await poll();
  assert.equal(controller.getSnapshot().job.error?.code, 'media_missing');
  assert.equal(controller.getSnapshot().busy, false);
  await controller.confirm();
  assert.equal(starts().length, 2);
  await poll();
  controller.setName('again');
  assert.equal(controller.getSnapshot().job.state, 'idle');
});

test('a project without clips, and locators that are not set, export nothing', async () => {
  const empty = setUp({ snapshot: snapshotOf(['trk_a'], [track('trk_a')], [], []) });
  await empty.controller.open();
  await empty.controller.confirm();
  assert.deepEqual(empty.starts(), []);
  const song = setUp();
  await song.controller.open();
  song.controller.setChoice('locators');
  await song.controller.confirm();
  assert.deepEqual(song.starts(), []);
});

test('when the shell cannot tell whether the file exists, nothing is written', async () => {
  const { controller, starts } = setUp({ exists: null });
  await controller.open();
  controller.setName('mix');
  await controller.confirm();
  assert.deepEqual(starts(), []);
  assert.equal(controller.getSnapshot().job.state, 'failed');
});

test('the command opens the dialog where the engine renders and a project is open; another session closes it', async () => {
  const { controller, close } = setUp();
  const commands = new CommandRegistry();
  let caps: Capabilities = FULL;
  const off = controller.bind(commands, () => capabilitySelector(caps));
  for (const without of [{ ...FULL, features: { render: false } }, { ...FULL, methods: ['render.start'] }, { ...FULL, methods: ['job.status'] }]) {
    caps = without;
    assert.equal(commands.run('window', 'project.exportAudio'), false);
  }
  caps = FULL;
  assert.equal(commands.run('window', 'project.exportAudio'), true);
  await settle();
  assert.equal(controller.getSnapshot().open, true);
  controller.sessionChanged();
  assert.equal(controller.getSnapshot().open, false);
  close();
  assert.equal(commands.run('window', 'project.exportAudio'), false, 'no project');
  off();
});

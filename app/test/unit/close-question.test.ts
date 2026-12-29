// Closing or leaving a project while it records (m5c-ui-feedback-window; UI
// redesign 11.1, "What is asked"; the arrange mockup's dialogs): the question
// "Recording: close the project?" with Keep recording as the primary and
// default answer and Stop and close, asked for Close Project, New, Open, a
// recent project and the window's close. Not recording, nothing is asked.
// Stop and close stops the recording, waits for its take, then goes on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import { translator } from '../../src/renderer/i18n/t';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import { closeQuestionWords, guardLeave, type LeaveAction } from '../../src/renderer/model/close-question';
import { ProjectController, type ShellPort, type ShellProjectState } from '../../src/renderer/model/project';

const LOCALES = ['en', 'zh-Hant', 'zh-Hans'] as const;
const ACTIONS: LeaveAction[] = ['close', 'new', 'open', 'recent', 'window'];

test('the question: the title asks, the body says what is kept, Keep recording and a verb for the other answer', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    for (const action of ACTIONS) {
      const words = closeQuestionWords(action, t);
      assert.match(words.title, /[?？]$/, `${locale} ${action}`);
      assert.equal(words.keep, t('leave.keep'));
      assert.ok(words.body.length > 0);
      assert.ok(words.stop.length > 0 && words.stop !== words.keep);
    }
  }
  const en = translator('en');
  assert.deepEqual(closeQuestionWords('close', en), { title: 'Recording: close the project?', body: 'The recording stops first, and what was recorded so far is kept in the project.', keep: 'Keep recording', stop: 'Stop and close' });
  assert.equal(closeQuestionWords('window', en).stop, 'Stop and close');
  assert.equal(closeQuestionWords('open', en).stop, 'Stop and open');
  assert.equal(closeQuestionWords('new', en).stop, 'Stop and create');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).title, '正在錄音，要關閉專案嗎？');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).keep, '繼續錄音');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).stop, '停止並關閉');
});

test('guardLeave: not recording goes on without a question', async () => {
  const asked: LeaveAction[] = [];
  const ok = await guardLeave({ busy: () => false, ask: async (a) => (asked.push(a), 'stop'), stopAndWait: async () => true }, 'close');
  assert.equal(ok, true);
  assert.deepEqual(asked, []);
});

test('guardLeave: Keep recording stays; Stop and close stops, waits for the take and goes on', async () => {
  const did: string[] = [];
  const keep = await guardLeave({ busy: () => true, ask: async (a) => (did.push(`ask:${a}`), 'keep'), stopAndWait: async () => (did.push('stop'), true) }, 'open');
  assert.equal(keep, false);
  assert.deepEqual(did, ['ask:open']);
  const stop = await guardLeave({ busy: () => true, ask: async () => 'stop', stopAndWait: async () => (did.push('stop'), true) }, 'open');
  assert.equal(stop, true);
  assert.deepEqual(did, ['ask:open', 'stop']);
  // A stop that does not end the recording goes nowhere.
  assert.equal(await guardLeave({ busy: () => true, ask: async () => 'stop', stopAndWait: async () => false }, 'close'), false);
});

const MUSIC = path.resolve('/music');
const B = path.join(MUSIC, 'B.siann');
const GONE = path.join(MUSIC, 'Gone.siann');
const MOVED = path.resolve('/moved/Gone.siann');
const ALL = capabilitySelector({ methods: ['session.create', 'session.open', 'session.save', 'command.execute'], commands: [] });

function rig(busy: boolean, answer: boolean, openPath: string | null = B) {
  const sent: string[] = [];
  const asked: LeaveAction[] = [];
  const forgotten: string[] = [];
  let state: ShellProjectState = {
    current: path.join(MUSIC, 'A.siann'),
    startView: false,
    folder: MUSIC,
    recent: [
      { path: B, name: 'B', folder: MUSIC, openedAt: null, missing: false },
      { path: GONE, name: 'Gone', folder: MUSIC, openedAt: null, missing: true },
    ],
  };
  const listeners: Array<(s: ShellProjectState) => void> = [];
  const shell: ShellPort = {
    state: async () => state,
    chooseFolder: async () => null,
    newTarget: async () => null,
    chooseOpen: async () => openPath,
    opened: () => undefined,
    forget: async (bundle) => {
      forgotten.push(bundle);
      state = { ...state, recent: state.recent.filter((r) => r.path !== bundle) };
      for (const l of listeners) l(state);
    },
    show: async () => true,
    scratch: async () => ({ path: path.resolve('/scratch.siann'), exists: true }),
    closed: () => undefined,
    onChange: (l) => listeners.push(l),
  };
  const project = new ProjectController({
    client: { request: async (method) => (sent.push(method), { sessionId: 'ses_1', revision: 'r2' }) },
    shell,
    locale: () => 'en',
    recordingBusy: () => busy,
    askToLeave: async (action) => (asked.push(action), answer),
  });
  const commands = new CommandRegistry();
  project.bind(commands, () => ALL);
  return { project, commands, sent, asked, forgotten };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('while recording, Close Project, New, Open and a recent project ask first, and are not blocked', async () => {
  for (const [id, action] of [['project.close', 'close'], ['project.new', 'new'], ['project.open', 'open'], ['project.openRecent.1', 'recent']] as const) {
    const kept = rig(true, false);
    await kept.project.start();
    assert.equal(kept.project.closeBlocked(), null, 'no reason to wait: the question is asked instead');
    assert.equal(kept.commands.run('window', id), true, id);
    await flush();
    assert.deepEqual(kept.asked, [action]);
    assert.deepEqual(kept.sent, [], `${id}: Keep recording sends nothing`);
    const stopped = rig(true, true);
    await stopped.project.start();
    stopped.commands.run('window', id);
    await flush();
    await flush();
    assert.ok(stopped.sent.includes('session.open'), `${id}: Stop and close goes on (${stopped.sent})`);
  }
});

test('not recording, nothing is asked', async () => {
  const r = rig(false, false);
  await r.project.start();
  r.commands.run('window', 'project.close');
  await flush();
  assert.deepEqual(r.asked, []);
  assert.deepEqual(r.sent, ['session.open']);
});

// The missing recent project (11.1; the arrange report, section 12): Locate
// folder… opens the folder dialog, opens the folder chosen and forgets the
// entry that was not found.
test('Locate folder… opens the chosen folder and forgets the missing entry', async () => {
  const r = rig(false, false, MOVED);
  await r.project.start();
  assert.equal(await r.project.locate(GONE), true);
  assert.deepEqual(r.sent, ['session.open']);
  assert.deepEqual(r.forgotten, [GONE]);
  const cancelled = rig(false, false, null);
  await cancelled.project.start();
  assert.equal(await cancelled.project.locate(GONE), false);
  assert.deepEqual(cancelled.sent, []);
  assert.deepEqual(cancelled.forgotten, []);
});

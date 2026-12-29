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
import { closeQuestionWords, guardLeave, recordedNow, RecordedWatch, type LeaveAction } from '../../src/renderer/model/close-question';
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
  assert.deepEqual(closeQuestionWords('close', en), { title: 'Recording: close the project?', body: 'The recording stops first, and what was recorded so far is kept in the project.', time: null, keep: 'Keep recording', stop: 'Stop and close' });
  assert.equal(closeQuestionWords('window', en).stop, 'Stop and close');
  assert.equal(closeQuestionWords('open', en).stop, 'Stop and open');
  assert.equal(closeQuestionWords('new', en).stop, 'Stop and create');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).title, '正在錄音，要關閉專案嗎？');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).keep, '繼續錄音');
  assert.equal(closeQuestionWords('close', translator('zh-Hant')).stop, '停止並關閉');
});

// The arrange mockup's question: "Vox Lead 已經錄了 0:42。關閉前會先停止，這一段錄音會保留
// 在專案裡。" The body names the track that records and how long it has
// recorded, the time apart so that the dialog draws it as the mockup's
// b.mono.
test('the body names the track and the recorded time, in each language and for each way of leaving', () => {
  const one = { names: 'Vox Lead', count: 1, time: '0:42' };
  const en = translator('en');
  const hant = translator('zh-Hant');
  const hans = translator('zh-Hans');
  assert.equal(closeQuestionWords('close', en, one).body, 'Vox Lead has recorded 0:42. Closing stops the recording first, and what was recorded is kept in the project.');
  assert.equal(closeQuestionWords('window', en, one).body, closeQuestionWords('close', en, one).body);
  assert.equal(closeQuestionWords('new', en, one).body, 'Vox Lead has recorded 0:42. Creating a new project stops the recording first, and what was recorded is kept in the project.');
  assert.equal(closeQuestionWords('open', en, one).body, 'Vox Lead has recorded 0:42. Opening another project stops the recording first, and what was recorded is kept in the project.');
  assert.equal(closeQuestionWords('recent', en, one).body, closeQuestionWords('open', en, one).body);
  assert.equal(closeQuestionWords('close', hant, one).body, 'Vox Lead 已經錄了 0:42。關閉前會先停止，這一段錄音會保留在專案裡。');
  assert.equal(closeQuestionWords('new', hant, one).body, 'Vox Lead 已經錄了 0:42。建立新專案前會先停止，這一段錄音會保留在專案裡。');
  assert.equal(closeQuestionWords('open', hant, one).body, 'Vox Lead 已經錄了 0:42。開啟其他專案前會先停止，這一段錄音會保留在專案裡。');
  assert.equal(closeQuestionWords('close', hans, one).body, 'Vox Lead 已经录了 0:42。关闭前会先停止，这一段录音会保留在工程里。');
  // Two tracks: the verb agrees in English.
  const two = { names: 'Vox Lead and Guitar', count: 2, time: '1:05' };
  assert.equal(closeQuestionWords('close', en, two).body, 'Vox Lead and Guitar have recorded 1:05. Closing stops the recording first, and what was recorded is kept in the project.');
  // The time apart, for the mockup's b.mono: before + value + after is the body.
  for (const t of [en, hant, hans]) {
    for (const action of ACTIONS) {
      const words = closeQuestionWords(action, t, one);
      assert.ok(words.time, action);
      assert.equal(words.time.value, '0:42');
      assert.equal(words.time.before + words.time.value + words.time.after, words.body);
    }
  }
  // A track named like the time does not move the split.
  const odd = closeQuestionWords('close', en, { names: '0:42', count: 1, time: '0:42' });
  assert.equal(odd.time!.before, '0:42 has recorded ');
});

test('recordedNow: the tracks with a take, by name, and the longest recorded time of the running recording', () => {
  const names: Record<string, string> = { trk_vox: 'Vox Lead', trk_gtr: 'Guitar', trk_bass: 'Bass' };
  const nameOf = (id: string) => names[id] ?? null;
  const take = (trackId: string, durableFrames: string) => ({ trackId, durableFrames });
  // 42.9 s at 48 kHz reads 0:42 (whole seconds, never rounded up).
  assert.deepEqual(recordedNow({ recording: true, armed: ['trk_vox'], takes: [take('trk_vox', '2059200')] }, nameOf, 48_000, 'en'), { names: 'Vox Lead', count: 1, time: '0:42' });
  // Two tracks: the list in the locale's words, the longer time; a track's takes add up (a recording that went on after an overflow).
  const state = { recording: true, armed: ['trk_vox', 'trk_gtr'], takes: [take('trk_vox', '48000'), take('trk_gtr', '2880000'), take('trk_gtr', '240000')] };
  assert.deepEqual(recordedNow(state, nameOf, 48_000, 'en'), { names: 'Vox Lead and Guitar', count: 2, time: '1:05' });
  assert.equal(recordedNow(state, nameOf, 48_000, 'zh-Hant')!.names, 'Vox Lead和Guitar');
  // Before the first checkpoint there is no take yet: the armed tracks, 0:00.
  assert.deepEqual(recordedNow({ recording: true, armed: ['trk_bass'], takes: [] }, nameOf, 44_100, 'en'), { names: 'Bass', count: 1, time: '0:00' });
  // Not recording (a take being committed), no rate, or no track known by name: nothing to name.
  assert.equal(recordedNow({ recording: false, armed: ['trk_vox'], takes: [take('trk_vox', '48000')] }, nameOf, 48_000, 'en'), null);
  assert.equal(recordedNow({ recording: true, armed: ['trk_vox'], takes: [] }, nameOf, null, 'en'), null);
  assert.equal(recordedNow({ recording: true, armed: ['trk_gone'], takes: [] }, nameOf, 48_000, 'en'), null);
  assert.equal(recordedNow(null, nameOf, 48_000, 'en'), null);
});

test('RecordedWatch: the same answer is the same object, so the dialog renders once per second of recording', () => {
  let frames = 48_000;
  const listeners = new Set<() => void>();
  const watch = new RecordedWatch(
    () => recordedNow({ recording: true, armed: ['t'], takes: [{ trackId: 't', durableFrames: String(frames) }] }, () => 'Vox Lead', 48_000, 'en'),
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  );
  const first = watch.getSnapshot();
  assert.deepEqual(first, { names: 'Vox Lead', count: 1, time: '0:01' });
  frames += 100;
  assert.equal(watch.getSnapshot(), first);
  frames = 96_000;
  assert.deepEqual(watch.getSnapshot(), { names: 'Vox Lead', count: 1, time: '0:02' });
  let told = 0;
  const off = watch.subscribe(() => told++);
  for (const listener of [...listeners]) listener();
  assert.equal(told, 1);
  off();
  assert.equal(listeners.size, 0);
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

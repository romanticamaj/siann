// The microphone permission (m5c-ui-status-first-run; architecture spec,
// "Process model", Permissions): the shell, not the renderer, reads and asks
// macOS through systemPreferences, and opens the Privacy pane of System
// Settings. Pure over an injected systemPreferences, shell and platform;
// every handler answers only the window's own page, as the other handlers.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MICROPHONE_SETTINGS_URL, microphoneHandlers, microphoneStatus, type MicrophoneDeps } from '../../src/main/microphone';

function deps(platform: NodeJS.Platform, status: string, answer = true) {
  const log: string[] = [];
  let current = status;
  const d: MicrophoneDeps = {
    platform,
    systemPreferences: {
      getMediaAccessStatus: (type) => {
        log.push(`status ${type}`);
        return current;
      },
      askForMediaAccess: async (type) => {
        log.push(`ask ${type}`);
        current = answer ? 'granted' : 'denied';
        return answer;
      },
    },
    shell: {
      openExternal: async (url) => {
        log.push(`open ${url}`);
      },
    },
  };
  return { d, log };
}

test('the status maps macOS\'s answers, and is granted off macOS without asking the system', () => {
  for (const [given, expected] of [
    ['granted', 'granted'],
    ['denied', 'denied'],
    ['restricted', 'restricted'],
    ['not-determined', 'not-determined'],
    ['unknown', 'not-determined'],
  ] as const) {
    assert.equal(microphoneStatus(deps('darwin', given).d), expected, given);
  }
  for (const platform of ['win32', 'linux'] as const) {
    const { d, log } = deps(platform, 'denied');
    assert.equal(microphoneStatus(d), 'granted');
    assert.deepEqual(log, []);
  }
});

test('ask asks once, only while not determined, and answers the status after it', async () => {
  const trusted = () => true;
  const fresh = deps('darwin', 'not-determined', false);
  const handlers = microphoneHandlers(fresh.d, trusted);
  assert.equal(await handlers.ask({}), 'denied');
  assert.equal(await handlers.ask({}), 'denied');
  assert.equal(fresh.log.filter((l) => l.startsWith('ask')).length, 1, 'once');
  const granted = deps('darwin', 'granted');
  assert.equal(await microphoneHandlers(granted.d, trusted).ask({}), 'granted');
  assert.ok(!granted.log.some((l) => l.startsWith('ask')), 'a decided status is not asked');
  const win = deps('win32', 'denied');
  assert.equal(await microphoneHandlers(win.d, trusted).ask({}), 'granted');
  assert.deepEqual(win.log, []);
});

test('the settings open at the microphone\'s Privacy pane, on macOS only', async () => {
  assert.equal(MICROPHONE_SETTINGS_URL, 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  const mac = deps('darwin', 'denied');
  await microphoneHandlers(mac.d, () => true).openSettings({});
  assert.deepEqual(mac.log, [`open ${MICROPHONE_SETTINGS_URL}`]);
  const win = deps('win32', 'denied');
  await microphoneHandlers(win.d, () => true).openSettings({});
  assert.deepEqual(win.log, []);
});

test('a sender other than the window\'s page gets nothing, and nothing is asked or opened for it', async () => {
  const { d, log } = deps('darwin', 'not-determined');
  const handlers = microphoneHandlers(d, () => false);
  assert.equal(handlers.status({}), null);
  assert.equal(await handlers.ask({}), null);
  await handlers.openSettings({});
  assert.deepEqual(log, []);
});

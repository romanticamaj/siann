// Audio MIDI Setup (m5c-ui-setup-complete; UI redesign 11.1; architecture
// spec, "Frontend"): CoreAudio has no engine control panel, so on macOS
// Studio Setup's button asks the shell to open the system's Audio MIDI Setup.
// The handler is pure over an injected platform and opener; it answers only
// the window's own page, as microphone.ts does, and opens nothing elsewhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AUDIO_MIDI_SETUP_BUNDLE, audioMidiSetupHandler } from '../../src/main/audio-midi-setup';

function opener() {
  const opened: string[] = [];
  return { opened, open: async (bundle: string) => void opened.push(bundle) };
}

test('on macOS the handler opens Audio MIDI Setup by its bundle id, and answers true', async () => {
  assert.equal(AUDIO_MIDI_SETUP_BUNDLE, 'com.apple.audio.AudioMIDISetup');
  const o = opener();
  const handler = audioMidiSetupHandler({ platform: 'darwin', open: o.open }, () => true);
  assert.equal(await handler({}), true);
  assert.deepEqual(o.opened, [AUDIO_MIDI_SETUP_BUNDLE]);
});

test('off macOS nothing is opened', async () => {
  for (const platform of ['win32', 'linux'] as const) {
    const o = opener();
    assert.equal(await audioMidiSetupHandler({ platform, open: o.open }, () => true)({}), false);
    assert.deepEqual(o.opened, []);
  }
});

test('a sender other than the window\'s page opens nothing', async () => {
  const o = opener();
  assert.equal(await audioMidiSetupHandler({ platform: 'darwin', open: o.open }, () => false)({}), false);
  assert.deepEqual(o.opened, []);
});

test('an opener that fails answers false and throws nothing', async () => {
  const handler = audioMidiSetupHandler({ platform: 'darwin', open: async () => Promise.reject(new Error('no such application')) }, () => true);
  assert.equal(await handler({}), false);
});

// The shell's record of the audio device (m5c-ui-device-choice; architecture
// spec, "Process model"): <userData>/audio-device.json. Pure over an injected
// file system, as projects.ts; the atomic write is a temporary file renamed
// over the old one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import { AUDIO_CHOICE_SCHEMA, audioChoiceFile, parseAudioChoice, readAudioChoice, writeAudioChoice, type AudioChoiceFs } from '../../src/main/audio-choice';

function memory(files: Record<string, string> = {}): AudioChoiceFs & { files: Record<string, string>; log: string[] } {
  const log: string[] = [];
  return {
    files,
    log,
    readText: (file) => files[file] ?? null,
    writeText: (file, text) => {
      log.push(`write ${path.basename(file)}`);
      files[file] = text;
    },
    rename: (from, to) => {
      log.push(`rename ${path.basename(from)} ${path.basename(to)}`);
      files[to] = files[from]!;
      delete files[from];
    },
  };
}

const USER = path.resolve('user-data');
const FILE = path.join(USER, 'audio-device.json');

test('the record is <userData>/audio-device.json, {schema, output, input}, and reads back as written', () => {
  assert.equal(audioChoiceFile(USER), FILE);
  for (const choice of [{ output: 'ASIO/Scarlett', input: 'ASIO/Scarlett' }, { output: 'Windows Audio/喇叭', input: null }]) {
    const fs = memory();
    assert.equal(writeAudioChoice(USER, choice, fs), true);
    assert.deepEqual(JSON.parse(fs.files[FILE]!), { schema: AUDIO_CHOICE_SCHEMA, ...choice });
    assert.deepEqual(readAudioChoice(USER, fs), choice);
  }
});

test('the write is atomic: a temporary file beside it, then a rename over it', () => {
  const fs = memory({ [FILE]: 'old' });
  writeAudioChoice(USER, { output: 'a', input: null }, fs);
  assert.deepEqual(fs.log, ['write audio-device.json.tmp', 'rename audio-device.json.tmp audio-device.json']);
  assert.deepEqual(Object.keys(fs.files), [FILE]);
  // A disk that refuses loses the record, not the session.
  const full = { ...memory(), writeText: () => { throw new Error('full'); } };
  assert.equal(writeAudioChoice(USER, { output: 'a', input: null }, full), false);
});

test('no file, a malformed one, another schema and a wrong type read as no choice', () => {
  assert.equal(readAudioChoice(USER, memory()), null);
  const schema = AUDIO_CHOICE_SCHEMA;
  for (const text of ['{', 'null', '[]', '{}', JSON.stringify({ schema: 'x', output: 'a', input: null }), JSON.stringify({ schema, output: 7, input: null }), JSON.stringify({ schema, output: '', input: null }), JSON.stringify({ schema, output: 'a', input: 7 }), JSON.stringify({ schema, output: 'a', input: '' }), JSON.stringify({ schema, output: 'a' })]) {
    assert.equal(readAudioChoice(USER, memory({ [FILE]: text })), null, text);
  }
});

test('what the renderer sends is checked the same way: two fields, nothing else kept', () => {
  assert.deepEqual(parseAudioChoice({ output: 'a', input: 'b', more: 1 }), { output: 'a', input: 'b' });
  for (const bad of [null, 'a', { output: 'a' }, { output: 'a', input: 1 }, { input: 'a' }]) assert.equal(parseAudioChoice(bad), null);
  assert.equal(writeAudioChoice(USER, { output: 7 } as never, memory()), false);
});

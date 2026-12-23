// The shell's record of the audio device (m5c-ui-device-choice; architecture
// spec, "Process model"): <userData>/audio-device.json. Pure over an injected
// file system, as projects.ts; the atomic write is a temporary file renamed
// over the old one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';

import { AUDIO_CHOICE_SCHEMA, MAX_AUDIO_IO, MAX_AUDIO_SETTINGS, MAX_PORT_NAME, audioChoiceFile, keepAudioIo, keepAudioSettings, parseAudioChoice, parseAudioIo, parseAudioSettings, parseIoEntry, readAudioChoice, readAudioRecord, writeAudioChoice, type AudioChoiceFs } from '../../src/main/audio-choice';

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
    assert.deepEqual(readAudioChoice(USER, fs), { ...choice, settings: {} });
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

// m5c-ui-setup-complete (architecture spec, "Process model", the kept audio
// device): the record remembers a rate and a buffer size per output device,
// in an optional `settings` object; a file without it reads as before, a
// malformed entry is ignored and the choice kept, at most 32 entries are
// kept (the oldest dropped), and every write keeps the rest of the record.

test('settings are read and written per device, beside the choice, and the choice keeps them', () => {
  const fs = memory();
  assert.equal(writeAudioChoice(USER, { output: 'fake', input: 'fake' }, fs), true);
  assert.equal(keepAudioSettings(USER, 'fake', { sampleRate: 44100, bufferFrames: 128 }, fs), true);
  assert.deepEqual(JSON.parse(fs.files[FILE]!), { schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: 'fake', settings: { fake: { sampleRate: 44100, bufferFrames: 128 } } });
  assert.deepEqual(readAudioChoice(USER, fs), { output: 'fake', input: 'fake', settings: { fake: { sampleRate: 44100, bufferFrames: 128 } } });
  // A new choice keeps what is remembered; a value alone is fine; null forgets the device.
  writeAudioChoice(USER, { output: 'ASIO/A', input: 'ASIO/A' }, fs);
  keepAudioSettings(USER, 'ASIO/A', { bufferFrames: 64 }, fs);
  assert.deepEqual(readAudioChoice(USER, fs)!.settings, { fake: { sampleRate: 44100, bufferFrames: 128 }, 'ASIO/A': { bufferFrames: 64 } });
  keepAudioSettings(USER, 'fake', null, fs);
  assert.deepEqual(JSON.parse(fs.files[FILE]!), { schema: AUDIO_CHOICE_SCHEMA, output: 'ASIO/A', input: 'ASIO/A', settings: { 'ASIO/A': { bufferFrames: 64 } } });
  keepAudioSettings(USER, 'ASIO/A', null, fs);
  assert.deepEqual(JSON.parse(fs.files[FILE]!), { schema: AUDIO_CHOICE_SCHEMA, output: 'ASIO/A', input: 'ASIO/A' }, 'no empty settings object');
});

test('a v1 file without settings reads as before, with none remembered', () => {
  const fs = memory({ [FILE]: JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: null }) });
  assert.deepEqual(readAudioChoice(USER, fs), { output: 'fake', input: null, settings: {} });
  assert.deepEqual(readAudioRecord(USER, fs), { output: 'fake', input: null, settings: {} });
});

test('a malformed entry is ignored and the choice kept; a malformed settings object is no settings', () => {
  const settings = {
    good: { sampleRate: 48000 },
    zero: { bufferFrames: 0 },
    fraction: { bufferFrames: 128.5 },
    text: { sampleRate: '48000' },
    empty: {},
    list: [128],
    none: null,
    mixed: { sampleRate: 96000, bufferFrames: -1 },
  };
  const fs = memory({ [FILE]: JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: 'fake', settings }) });
  assert.deepEqual(readAudioChoice(USER, fs), { output: 'fake', input: 'fake', settings: { good: { sampleRate: 48000 } } });
  for (const bad of [null, 7, 'x', [1, 2]]) {
    const other = memory({ [FILE]: JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: null, settings: bad }) });
    assert.deepEqual(readAudioChoice(USER, other), { output: 'fake', input: null, settings: {} }, JSON.stringify(bad));
  }
  // Unknown fields of an entry are not kept.
  assert.deepEqual(parseAudioSettings({ a: { bufferFrames: 256, colour: 'red' } }), { a: { bufferFrames: 256 } });
  // What the renderer sends is checked the same way: a malformed value writes nothing.
  const write = memory();
  writeAudioChoice(USER, { output: 'fake', input: null }, write);
  for (const bad of [{}, { sampleRate: 0 }, { bufferFrames: 'x' }, 'x', 7]) assert.equal(keepAudioSettings(USER, 'fake', bad as never, write), false, JSON.stringify(bad));
  assert.equal(keepAudioSettings(USER, '', { bufferFrames: 128 }, write), false);
  assert.deepEqual(readAudioChoice(USER, write)!.settings, {});
});

test('at most 32 devices are remembered: the oldest is dropped, and a device written again is the newest', () => {
  assert.equal(MAX_AUDIO_SETTINGS, 32);
  const fs = memory();
  writeAudioChoice(USER, { output: 'fake', input: null }, fs);
  for (let i = 0; i < 32; i += 1) keepAudioSettings(USER, `d${i}`, { bufferFrames: 64 + i }, fs);
  keepAudioSettings(USER, 'd0', { bufferFrames: 512 }, fs);
  keepAudioSettings(USER, 'd32', { bufferFrames: 1024 }, fs);
  const ids = Object.keys(readAudioChoice(USER, fs)!.settings);
  assert.equal(ids.length, 32);
  assert.ok(!ids.includes('d1'), 'the oldest went');
  assert.deepEqual(ids.slice(-2), ['d0', 'd32']);
  // A file with more than 32 keeps its last 32 when read.
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x${i}`, { bufferFrames: 64 }]));
  assert.deepEqual(Object.keys(parseAudioSettings(many)), Object.keys(many).slice(8));
});

test('settings without a kept choice are kept, and the record says there is no choice', () => {
  const fs = memory();
  assert.equal(keepAudioSettings(USER, 'Windows Audio/Speakers', { bufferFrames: 480 }, fs), true);
  assert.deepEqual(JSON.parse(fs.files[FILE]!), { schema: AUDIO_CHOICE_SCHEMA, settings: { 'Windows Audio/Speakers': { bufferFrames: 480 } } });
  assert.equal(readAudioChoice(USER, fs), null);
  assert.deepEqual(readAudioRecord(USER, fs), { output: null, input: null, settings: { 'Windows Audio/Speakers': { bufferFrames: 480 } } });
  // The choice written later keeps them.
  writeAudioChoice(USER, { output: 'fake', input: null }, fs);
  assert.deepEqual(readAudioChoice(USER, fs)!.settings, { 'Windows Audio/Speakers': { bufferFrames: 480 } });
  assert.equal(readAudioRecord(USER, memory()), null);
  assert.equal(readAudioRecord(USER, memory({ [FILE]: JSON.stringify({ schema: 'x', settings: {} }) })), null);
});

test('a settings write is atomic too', () => {
  const fs = memory();
  writeAudioChoice(USER, { output: 'fake', input: null }, fs);
  fs.log.length = 0;
  keepAudioSettings(USER, 'fake', { bufferFrames: 128 }, fs);
  assert.deepEqual(fs.log, ['write audio-device.json.tmp', 'rename audio-device.json.tmp audio-device.json']);
  const full = { ...memory(), writeText: () => { throw new Error('full'); } };
  assert.equal(keepAudioSettings(USER, 'fake', { bufferFrames: 128 }, full), false);
});

// m5c-ui-io-names (architecture spec, "Process model", the kept audio device;
// UI redesign 11.1, "Names, pairs and levels"): the record also keeps the
// names of a device's channels, its linked pairs and its main output pair, in
// an optional `io` object keyed by device id. A name is trimmed, at most 64
// characters, without control characters, and an empty name removes it; at
// most 32 devices are kept, the oldest dropped; a malformed entry is ignored
// without losing the choice or the settings; every write keeps the rest.

const SCARLETT = { inputs: { names: { '0': 'Vox mic', '1': 'Guitar DI' }, pairs: [2] }, outputs: { names: { '0': 'Monitors', '2': 'Phones' }, pairs: [0, 2], main: 2 } };

test('the io object is read and written per device, beside the choice and the settings', () => {
  const fs = memory();
  writeAudioChoice(USER, { output: 'ASIO/Scarlett', input: 'ASIO/Scarlett' }, fs);
  keepAudioSettings(USER, 'ASIO/Scarlett', { bufferFrames: 128 }, fs);
  assert.equal(keepAudioIo(USER, 'ASIO/Scarlett', SCARLETT, fs), true);
  const file = JSON.parse(fs.files[FILE]!);
  assert.deepEqual(file, { schema: AUDIO_CHOICE_SCHEMA, output: 'ASIO/Scarlett', input: 'ASIO/Scarlett', settings: { 'ASIO/Scarlett': { bufferFrames: 128 } }, io: { 'ASIO/Scarlett': SCARLETT } });
  assert.deepEqual(readAudioRecord(USER, fs), { output: 'ASIO/Scarlett', input: 'ASIO/Scarlett', settings: { 'ASIO/Scarlett': { bufferFrames: 128 } }, io: { 'ASIO/Scarlett': SCARLETT } });
  // A later choice or settings write keeps the names; null forgets one device's.
  writeAudioChoice(USER, { output: 'fake', input: 'fake' }, fs);
  keepAudioSettings(USER, 'fake', { sampleRate: 44100 }, fs);
  keepAudioIo(USER, 'fake', { inputs: { names: { '1': 'Loop' } } }, fs);
  assert.deepEqual(readAudioRecord(USER, fs)!.io, { 'ASIO/Scarlett': SCARLETT, fake: { inputs: { names: { '1': 'Loop' } } } });
  keepAudioIo(USER, 'ASIO/Scarlett', null, fs);
  assert.deepEqual(JSON.parse(fs.files[FILE]!).io, { fake: { inputs: { names: { '1': 'Loop' } } } });
  assert.deepEqual(JSON.parse(fs.files[FILE]!).settings, { 'ASIO/Scarlett': { bufferFrames: 128 }, fake: { sampleRate: 44100 } });
  keepAudioIo(USER, 'fake', null, fs);
  assert.equal('io' in JSON.parse(fs.files[FILE]!), false, 'no empty io object');
  // Names stand without a choice too.
  const bare = memory();
  keepAudioIo(USER, 'fake', { outputs: { names: { '0': 'Main' } } }, bare);
  assert.deepEqual(readAudioRecord(USER, bare), { output: null, input: null, settings: {}, io: { fake: { outputs: { names: { '0': 'Main' } } } } });
  assert.equal(readAudioChoice(USER, bare), null);
});

test('a name is trimmed and at most 64 characters; control characters are refused; an empty name removes it', () => {
  assert.equal(MAX_PORT_NAME, 64);
  assert.deepEqual(parseIoEntry({ inputs: { names: { '0': '  Vox  ', '1': '', '2': '   ' } } }), { inputs: { names: { '0': 'Vox' } } });
  const long = 'é'.repeat(64);
  assert.deepEqual(parseIoEntry({ outputs: { names: { '0': `  ${long} ` } } }), { outputs: { names: { '0': long } } });
  assert.equal(parseIoEntry({ outputs: { names: { '0': `${long}x` } } }), null, '65 characters');
  // Characters, not UTF-16 units: 64 astral letters fit.
  assert.deepEqual(parseIoEntry({ inputs: { names: { '0': '𝄞'.repeat(64) } } }), { inputs: { names: { '0': '𝄞'.repeat(64) } } });
  for (const bad of ['a\nb', 'a\tb', 'a\u0000', 'a\u007fb', 'a\u0085b']) assert.equal(parseIoEntry({ inputs: { names: { '0': bad } } }), null, JSON.stringify(bad));
  // What the renderer sends is checked the same way: a bad name writes nothing.
  const fs = memory();
  writeAudioChoice(USER, { output: 'fake', input: 'fake' }, fs);
  assert.equal(keepAudioIo(USER, 'fake', { inputs: { names: { '0': 'a\nb' } } }, fs), false);
  assert.equal(keepAudioIo(USER, '', { inputs: { names: { '0': 'a' } } }, fs), false);
  assert.equal(keepAudioIo(USER, 'fake', 'x' as never, fs), false);
  assert.equal(readAudioRecord(USER, fs)!.io, undefined);
  // An entry whose names are all empty is no entry: the device is forgotten.
  keepAudioIo(USER, 'fake', { inputs: { names: { '0': 'Vox' } } }, fs);
  keepAudioIo(USER, 'fake', { inputs: { names: { '0': '  ' } } }, fs);
  assert.equal('io' in JSON.parse(fs.files[FILE]!), false);
});

test('a malformed io entry is ignored without losing the choice or the settings', () => {
  const io = {
    good: { outputs: { names: { '0': 'Main' }, pairs: [0], main: 0 } },
    oddPair: { outputs: { names: {}, pairs: [1] } },
    oddMain: { outputs: { names: {}, main: 3 } },
    inputMain: { inputs: { names: {}, main: 0 } },
    badKey: { inputs: { names: { x: 'Vox' } } },
    negative: { inputs: { names: { '-1': 'Vox' } } },
    number: { inputs: { names: { '0': 7 } } },
    pairsText: { inputs: { names: {}, pairs: '0' } },
    list: [1],
    none: null,
    side: { inputs: 'x' },
  };
  const fs = memory({ [FILE]: JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: 'fake', settings: { fake: { bufferFrames: 128 } }, io }) });
  assert.deepEqual(readAudioRecord(USER, fs), { output: 'fake', input: 'fake', settings: { fake: { bufferFrames: 128 } }, io: { good: io.good } });
  assert.deepEqual(readAudioChoice(USER, fs), { output: 'fake', input: 'fake', settings: { fake: { bufferFrames: 128 } } });
  for (const bad of [null, 7, 'x', [1]]) {
    const other = memory({ [FILE]: JSON.stringify({ schema: AUDIO_CHOICE_SCHEMA, output: 'fake', input: null, io: bad }) });
    assert.deepEqual(readAudioRecord(USER, other), { output: 'fake', input: null, settings: {} }, JSON.stringify(bad));
  }
  // Unknown fields are not kept; pairs are kept sorted and once.
  assert.deepEqual(parseIoEntry({ outputs: { names: {}, pairs: [2, 0, 2], colour: 'red' }, more: 1 }), { outputs: { names: {}, pairs: [0, 2] } });
});

test('at most 32 devices keep names: the oldest is dropped, and a device written again is the newest', () => {
  assert.equal(MAX_AUDIO_IO, 32);
  const fs = memory();
  for (let i = 0; i < 32; i += 1) keepAudioIo(USER, `d${i}`, { inputs: { names: { '0': `n${i}` } } }, fs);
  keepAudioIo(USER, 'd0', { inputs: { names: { '0': 'again' } } }, fs);
  keepAudioIo(USER, 'd32', { inputs: { names: { '0': 'new' } } }, fs);
  const ids = Object.keys(readAudioRecord(USER, fs)!.io!);
  assert.equal(ids.length, 32);
  assert.ok(!ids.includes('d1'), 'the oldest went');
  assert.deepEqual(ids.slice(-2), ['d0', 'd32']);
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x${i}`, { inputs: { names: { '0': 'a' } } }]));
  assert.deepEqual(Object.keys(parseAudioIo(many)), Object.keys(many).slice(8));
});

test('an io write is atomic too', () => {
  const fs = memory();
  writeAudioChoice(USER, { output: 'fake', input: null }, fs);
  fs.log.length = 0;
  keepAudioIo(USER, 'fake', { inputs: { names: { '0': 'Vox' } } }, fs);
  assert.deepEqual(fs.log, ['write audio-device.json.tmp', 'rename audio-device.json.tmp audio-device.json']);
  const full = { ...memory(), writeText: () => { throw new Error('full'); } };
  assert.equal(keepAudioIo(USER, 'fake', { inputs: { names: { '0': 'Vox' } } }, full), false);
});

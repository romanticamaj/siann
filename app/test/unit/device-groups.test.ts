// Studio Setup's lists (m5c-ui-device-choice; UI redesign 11.1; UX review
// audio-setup/report.md, module 1): engine.devices grouped by driver kind,
// the output and input lists of a kind, what a kind opens when it is chosen,
// the first start's input, and the name of a device that is not listed. The
// lists are support/devices.ts's, in the protocol document's form.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { en } from '../../src/renderer/i18n/en';
import { currentDevice, defaultInput, deviceKinds, deviceName, firstOfKind, kindOf, parseDevices } from '../../src/renderer/model/device-groups';
import { EXCLUSIVE, FAKE, LOW, MAC, ONLY_FAKE, row, SHARED, WINDOWS } from './support/devices';

test('the devices parse with their channel counts, null where unknown', () => {
  const listed = [FAKE({ current: true }), row(SHARED, 'Speakers'), row(SHARED, 'Microphone', { outputChannels: 0 })];
  const devices = parseDevices({ devices: listed });
  assert.deepEqual(devices.map((d) => [d.id, d.inputChannels, d.outputChannels, d.current]), [
    ['fake', 2, 2, true],
    ['Windows Audio/Speakers', null, null, false],
    ['Windows Audio/Microphone', null, 0, false],
  ]);
  // A listing without the details (m5c-engine-device-info) reads as none known.
  assert.deepEqual(devices.map((d) => [d.sampleRates, d.bufferSizes, d.hasControlPanel]), [
    [null, null, null],
    [null, null, null],
    [null, null, null],
  ]);
  // m5c-ui-setup-complete: the running entry's rates, sizes and control panel.
  const details = { isDefaultInput: true, sampleRates: [44100, 48000], bufferSizes: [64, 128, 256], inputChannelNames: null, outputChannelNames: ['L', 'R'], hasControlPanel: true };
  const [first] = parseDevices({ devices: [{ ...listed[0]!, ...details }] });
  assert.deepEqual([first!.sampleRates, first!.bufferSizes, first!.hasControlPanel], [[44100, 48000], [64, 128, 256], true]);
  assert.equal(parseDevices({ devices: [{ ...listed[0]!, hasControlPanel: false }] })[0]!.hasControlPanel, false);
  // A list that is not all positive integers is not known.
  for (const bad of [[0, 48000], [48000.5], ['48000'], 'x', 7, [], null]) {
    const [parsed] = parseDevices({ devices: [{ ...listed[0]!, sampleRates: bad, bufferSizes: bad, hasControlPanel: 'yes' }] });
    assert.deepEqual([parsed!.sampleRates, parsed!.bufferSizes, parsed!.hasControlPanel], [null, null, null], JSON.stringify(bad));
  }
  assert.deepEqual(parseDevices({ devices: [{ id: 7 }, null, 'x'] }), []);
  assert.deepEqual(parseDevices(null), []);
});

test('Windows: ASIO first, then the three Windows audio kinds, each with a label and one line from the catalog', () => {
  const kinds = deviceKinds(parseDevices(WINDOWS));
  assert.deepEqual(kinds.map((k) => k.type), ['ASIO', SHARED, EXCLUSIVE, LOW]);
  assert.deepEqual(kinds.map((k) => k.joint), [true, false, false, false]);
  for (const kind of kinds) {
    assert.ok(kind.label !== null && kind.label in en, kind.type);
    assert.ok(kind.hint !== null && kind.hint in en, kind.type);
    assert.doesNotMatch(en[kind.hint] as string, /\n/);
  }
  // A kind with no entry is absent: no ASIO driver, no ASIO.
  const withoutAsio = deviceKinds(parseDevices({ devices: WINDOWS.devices.filter((d) => d.type !== 'ASIO') }));
  assert.deepEqual(withoutAsio.map((k) => k.type), [SHARED, EXCLUSIVE, LOW]);
  // An unknown kind comes last, under its own name and without a line.
  const unknown = deviceKinds(parseDevices({ devices: [row('DirectSound', 'Speakers'), ...WINDOWS.devices] })).at(-1)!;
  assert.deepEqual([unknown.type, unknown.label, unknown.hint], ['DirectSound', null, null]);
  // A kind that only records cannot play: it is no choice.
  assert.deepEqual(deviceKinds(parseDevices({ devices: [row('X', 'Mic', { outputChannels: 0 })] })), []);
});

test('macOS and the fake device: one kind; the fake device is left out beside real ones unless it runs', () => {
  assert.deepEqual(deviceKinds(parseDevices(MAC)).map((k) => k.type), ['CoreAudio']);
  assert.deepEqual(deviceKinds(parseDevices(ONLY_FAKE)).map((k) => k.type), ['fake']);
  const running = { devices: MAC.devices.map((d) => ({ ...d, current: d.id === 'fake' })) };
  assert.deepEqual(deviceKinds(parseDevices(running)).map((k) => k.type), ['CoreAudio', 'fake']);
});

test('the lists of a kind: outputs that can play; inputs with the input-only entries first', () => {
  const [asio, shared] = deviceKinds(parseDevices(WINDOWS));
  assert.deepEqual(asio!.outputs.map((d) => d.name), ['Focusrite USB ASIO', 'Realtek ASIO']);
  assert.deepEqual(shared!.outputs.map((d) => d.name), ['Monitor (HDMI)', 'Speakers (Realtek)']);
  assert.deepEqual(shared!.inputs.map((d) => d.name), ['Microphone (Realtek)', 'Line In (Realtek)', 'Monitor (HDMI)', 'Speakers (Realtek)']);
  // An output known to have no inputs is no input.
  const known = deviceKinds(parseDevices({ devices: [row('CoreAudio', 'Speakers', { inputChannels: 0, outputChannels: 2 })] }))[0]!;
  assert.deepEqual(known.inputs, []);
});

test('choosing a kind opens its default output, else its first, with its first input-only device; ASIO is its own input', () => {
  const devices = parseDevices(WINDOWS);
  const kinds = deviceKinds(devices);
  assert.deepEqual(firstOfKind(kinds[0]!), { output: 'ASIO/Focusrite USB ASIO', input: 'ASIO/Focusrite USB ASIO' });
  assert.deepEqual(firstOfKind(kinds[2]!), { output: `${EXCLUSIVE}/Speakers (Realtek)`, input: `${EXCLUSIVE}/Microphone (Realtek)` });
  const plain = deviceKinds(parseDevices({ devices: [row('ALSA', 'One'), row('ALSA', 'Two')] }))[0]!;
  assert.deepEqual(firstOfKind(plain), { output: 'ALSA/One', input: null });
  assert.equal(kindOf(kinds, `${LOW}/Monitor (HDMI)`)?.type, LOW);
  assert.equal(kindOf(kinds, 'gone'), null);
});

test('the first start\'s input: a default input-only entry of the kind, the output itself, the first input-only entry, none', () => {
  const input = (rows: ReturnType<typeof row>[], output: string) => defaultInput(parseDevices({ devices: rows }), output);
  const speakers = row(SHARED, 'Speakers');
  const mic = row(SHARED, 'Mic', { outputChannels: 0 });
  const line = row(SHARED, 'Line', { outputChannels: 0, isDefault: true });
  assert.equal(input([speakers, mic, line], speakers.id), line.id);
  assert.equal(input([{ ...speakers, inputChannels: 2 }, mic], speakers.id), speakers.id);
  assert.equal(input([{ ...speakers, inputChannels: 2 }, mic, line], speakers.id), line.id);
  assert.equal(input([row('ASIO', 'A')], 'ASIO/A'), 'ASIO/A');
  assert.equal(input([speakers, mic], speakers.id), mic.id);
  // Never an input of another kind, and an output that may have inputs is not guessed.
  assert.equal(input([speakers, row(EXCLUSIVE, 'Mic', { outputChannels: 0 })], speakers.id), null);
  assert.equal(input([speakers], 'gone'), null);
});

test('a device is named by its name, and one that is not listed by its id without the kind', () => {
  const devices = parseDevices(WINDOWS);
  assert.equal(deviceName('ASIO/Realtek ASIO', devices), 'Realtek ASIO');
  assert.equal(deviceName('Windows Audio/USB / Mic', devices), 'USB / Mic');
  assert.equal(deviceName('fake', []), 'fake');
  assert.equal(currentDevice(devices)?.name, 'Speakers (Realtek)');
  assert.equal(currentDevice([]), null);
});

// m5c-ui-io-names: the driver's channel names, on the open input's entry and
// the running entry (protocol-engine-v0.md, engine.devices); null where the
// engine gives none, and a channel without a name kept as null in its place.
test('the channel names are read, null where absent, a nameless channel kept as null', () => {
  const [entry] = parseDevices({ devices: [{ ...FAKE({ current: true }), inputChannelNames: ['Fake In 1', 'Fake In 2'], outputChannelNames: ['Fake Out 1', null, 7] }] });
  assert.deepEqual(entry!.inputChannelNames, ['Fake In 1', 'Fake In 2']);
  assert.deepEqual(entry!.outputChannelNames, ['Fake Out 1', null, null]);
  const [plain] = parseDevices({ devices: [FAKE({ current: true })] });
  assert.equal(plain!.inputChannelNames, null);
  assert.equal(plain!.outputChannelNames, null);
  for (const bad of [null, 'x', 7, {}]) assert.equal(parseDevices({ devices: [{ ...FAKE(), inputChannelNames: bad }] })[0]!.inputChannelNames, null, JSON.stringify(bad));
});

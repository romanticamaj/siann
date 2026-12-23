// The device lists of m5c-ui-device-choice's tests, in engine.devices' form
// (docs/schemas/protocol-engine-v0.md, "engine.devices"): what a desktop build
// lists on Windows (the four JUCE types, each with its own default), on macOS
// (CoreAudio) and what every build lists (the fake device).

export interface DeviceRow {
  id: string;
  type: string;
  name: string;
  isDefault: boolean;
  current: boolean;
  inputChannels: number | null;
  outputChannels: number | null;
  // m5c-engine-device-info's details of the running entry (m5c-ui-setup-complete).
  sampleRates?: number[] | null;
  bufferSizes?: number[] | null;
  hasControlPanel?: boolean | null;
}

export const row = (type: string, name: string, patch: Partial<DeviceRow> = {}): DeviceRow => ({
  id: type === 'fake' ? 'fake' : `${type}/${name}`,
  type,
  name,
  isDefault: false,
  current: false,
  inputChannels: null,
  outputChannels: null,
  ...patch,
});

export const FAKE = (patch: Partial<DeviceRow> = {}) => row('fake', 'fake', { inputChannels: 2, outputChannels: 2, ...patch });

export const SHARED = 'Windows Audio';
export const EXCLUSIVE = 'Windows Audio (Exclusive Mode)';
export const LOW = 'Windows Audio (Low Latency Mode)';

const wasapi = (type: string, current: boolean) => [
  row(type, 'Monitor (HDMI)'),
  row(type, 'Speakers (Realtek)', { isDefault: true, current, outputChannels: current ? 2 : null }),
  row(type, 'Microphone (Realtek)', { outputChannels: 0 }),
  row(type, 'Line In (Realtek)', { outputChannels: 0 }),
];

// The engine's default output runs, without an input.
export const WINDOWS: { devices: DeviceRow[] } = {
  devices: [FAKE(), ...wasapi(SHARED, true), ...wasapi(EXCLUSIVE, false), ...wasapi(LOW, false), row('ASIO', 'Focusrite USB ASIO', { isDefault: true }), row('ASIO', 'Realtek ASIO')],
};

export const MAC: { devices: DeviceRow[] } = {
  devices: [
    FAKE(),
    row('CoreAudio', 'MacBook Pro Speakers', { isDefault: true, current: true, outputChannels: 2 }),
    row('CoreAudio', 'Scarlett 4i4'),
    row('CoreAudio', 'MacBook Pro Microphone', { outputChannels: 0 }),
  ],
};

export const ONLY_FAKE: { devices: DeviceRow[] } = { devices: [FAKE({ current: true })] };

// What a running device of each kind reports (m5c-engine-device-info,
// m5c-ui-setup-complete): an ASIO driver with a control panel, Windows audio
// (one size, JUCE's; the rate is Windows'), exclusive mode with more sizes than
// a row holds, low latency mode, CoreAudio and the fake device.
export const DETAILS: Readonly<Record<string, Pick<DeviceRow, 'sampleRates' | 'bufferSizes' | 'hasControlPanel'>>> = {
  ASIO: { sampleRates: [44100, 48000, 88200, 96000], bufferSizes: [32, 64, 128, 256, 512, 1024], hasControlPanel: true },
  [SHARED]: { sampleRates: [44100, 48000], bufferSizes: [480], hasControlPanel: false },
  [EXCLUSIVE]: { sampleRates: [44100, 48000, 96000], bufferSizes: [64, 96, 128, 160, 192, 256, 320, 480, 960], hasControlPanel: false },
  [LOW]: { sampleRates: [48000], bufferSizes: [128, 256, 480], hasControlPanel: false },
  CoreAudio: { sampleRates: [44100, 48000, 96000], bufferSizes: [32, 64, 128, 256, 512, 1024], hasControlPanel: false },
  fake: { sampleRates: [44100, 48000, 96000], bufferSizes: [64, 128, 256, 512, 1024], hasControlPanel: false },
};

// The list with the details on the entry of `id`, which runs (engine.devices of an open device).
export const runningIn = (list: { devices: DeviceRow[] }, id: string, details: Partial<DeviceRow> = {}): { devices: DeviceRow[] } => ({
  devices: list.devices.map((d) => (d.id === id ? { ...d, current: true, ...DETAILS[d.type], ...details } : { ...d, current: false })),
});

// engine.status' device of a running `id` with the open input `inputId`; the
// latency is one buffer each way, as the fake device's.
export const statusOf = (id: string, inputId: string | null, patch: Record<string, unknown> = {}, values: { sampleRate?: number; bufferFrames?: number } = {}) => ({
  device: {
    id,
    sampleRate: values.sampleRate ?? 48000,
    bufferFrames: values.bufferFrames ?? 256,
    inputLatencyFrames: inputId === null ? 0 : (values.bufferFrames ?? 256),
    outputLatencyFrames: values.bufferFrames ?? 256,
    input: inputId === null ? null : { id: inputId, channels: 2, latencyFrames: values.bufferFrames ?? 256 },
  },
  deviceError: null,
  xruns: '0',
  recording: false,
  armed: [],
  ...patch,
});

export const NO_DEVICE = { device: null, deviceError: { code: 'device_open_failed', message: 'held' }, xruns: '0', recording: false, armed: [] };

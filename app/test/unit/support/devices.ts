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

// engine.status' device of a running `id` with the open input `inputId`.
export const statusOf = (id: string, inputId: string | null, patch: Record<string, unknown> = {}) => ({
  device: {
    id,
    sampleRate: 48000,
    bufferFrames: 256,
    inputLatencyFrames: inputId === null ? 0 : 256,
    outputLatencyFrames: 256,
    input: inputId === null ? null : { id: inputId, channels: 2, latencyFrames: 256 },
  },
  deviceError: null,
  xruns: '0',
  recording: false,
  armed: [],
  ...patch,
});

export const NO_DEVICE = { device: null, deviceError: { code: 'device_open_failed', message: 'held' }, xruns: '0', recording: false, armed: [] };

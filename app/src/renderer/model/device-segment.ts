// The status bar's device segment (m5c-ui-status-first-run; UI redesign 11.1;
// audio-setup report, module 4, the accepted mockup's `status-bar` rows): one
// pure function from engine.status, the device list (model/device-list.ts),
// the project's sample rate and the macOS deferred input to what the segment
// shows.
//
// - running: "kind · name · kHz / buffer · round trip ms", the kind in the
//   catalog's words (the type for a kind without words; shown once when it is
//   the name), the name from engine.devices (else the id's), and the tags:
//   No input when the device opened none (not on a joint device such as ASIO,
//   nor while macOS's input waits for the first record enable), and the
//   project's rate when the device runs another (the engine converts). More
//   than zero xruns is a warning with the larger-buffer hint.
// - lost (device_lost): the device's name, disconnected, reconnecting; warn.
// - none (no_device, no_audio_backend, or an engine.devices list that is
//   empty): no audio device; err.
// - media (a media code: the project's audio, not the device): err.
// - failed (device_open_failed and any other code): cannot open; err.
//
// No engine code is ever part of what it shows: the code and the engine's
// message are Studio Setup's Details.
//
// The tooltip is the whole line as text (the bar shortens the device's name
// in a small window, UI redesign 11.2), then what a click does.

import type { T } from '../i18n/t';
import { currentDevice, kindLabelKey, type AudioDevice } from './device-groups';
import type { EngineStatus } from './engine-status';

// The list the segment reads: engine.devices (null until read) and the last
// entry the engine marked current, which keeps a lost device's name.
export interface DeviceListView {
  readonly devices: readonly AudioDevice[] | null;
  readonly last: AudioDevice | null;
}

export type SegmentState = 'running' | 'lost' | 'failed' | 'none' | 'media';

export interface DeviceSegment {
  readonly state: SegmentState;
  readonly tone: 'warn' | 'err' | null;
  // The dot's classes beside "dot", or null (running has none).
  readonly dot: 'warn pulse' | 'err' | null;
  // running: the text before the figures, the figures, and the tags. `kind`
  // is the start of the lead that names the kind ("Windows audio · "), or
  // empty: a small window leaves it out.
  readonly lead: string;
  readonly kind: string;
  readonly rate: string;
  readonly buffer: string;
  readonly latency: string;
  readonly tags: readonly string[];
  // The other states: the bold title and the rest after " · ".
  readonly title: string;
  readonly rest: string;
  // The xruns (running only), whether they are dropouts, and the hint.
  readonly xruns: string;
  readonly dropouts: boolean;
  readonly hint: string;
  readonly tooltip: string;
}

// The codes of no device at all, and of the project's media (protocol-engine-v0.md, engine.status deviceError).
export const NONE_CODES: ReadonlySet<string> = new Set(['no_device', 'no_audio_backend']);
export const MEDIA_CODES: ReadonlySet<string> = new Set(['media_missing', 'media_hash_mismatch', 'media_mismatch', 'unsupported_media', 'decode_failed', 'too_large', 'load_failed']);

const khz = (rate: number) => String(Math.round(rate) / 1000);
const nameInId = (id: string) => id.slice(id.indexOf('/') + 1);
const typeInId = (id: string) => (id.indexOf('/') > 0 ? id.slice(0, id.indexOf('/')) : '');

// The device's words: its listed entry, else the id's type and name.
function described(id: string, list: DeviceListView): { type: string; name: string } {
  const entry = list.devices?.find((d) => d.id === id);
  return entry ? { type: entry.type, name: entry.name } : { type: typeInId(id), name: nameInId(id) };
}

// The name of the device that is not running: the entry still marked current, else the last one seen.
function missingName(list: DeviceListView, t: T): string {
  const entry = (list.devices ? currentDevice(list.devices) : null) ?? list.last;
  return entry?.name ?? t('status.theDevice');
}

const EMPTY = { lead: '', kind: '', rate: '', buffer: '', latency: '', tags: [] as readonly string[], xruns: '', dropouts: false, hint: '' };

export function deviceSegment(status: EngineStatus, list: DeviceListView, sessionRate: number | null, pendingInput: boolean, t: T): DeviceSegment {
  const segment = describe(status, list, sessionRate, pendingInput, t);
  const line = segment.state === 'running' ? [`${segment.lead}${segment.rate} / ${segment.buffer}`, segment.latency, ...segment.tags].join(' · ') : `${segment.title} · ${segment.rest}`;
  return { ...segment, tooltip: `${line}\n${t('status.openSetup')}` };
}

function describe(status: EngineStatus, list: DeviceListView, sessionRate: number | null, pendingInput: boolean, t: T): DeviceSegment {
  const tooltip = '';
  const device = status.device;
  const code = status.deviceError?.code ?? null;
  const emptyList = list.devices !== null && list.devices.length === 0;
  if (emptyList || (!device && code !== null && NONE_CODES.has(code)) || (!device && code === null)) {
    return { ...EMPTY, state: 'none', tone: 'err', dot: 'err', title: t('status.none.title'), rest: t('status.none.rest'), tooltip };
  }
  if (!device) {
    if (MEDIA_CODES.has(code!)) return { ...EMPTY, state: 'media', tone: 'err', dot: 'err', title: t('status.media.title'), rest: t('status.media.rest'), tooltip };
    const name = missingName(list, t);
    if (code === 'device_lost') return { ...EMPTY, state: 'lost', tone: 'warn', dot: 'warn pulse', title: t('status.lost.title', { device: name }), rest: t('status.lost.rest'), tooltip };
    return { ...EMPTY, state: 'failed', tone: 'err', dot: 'err', title: t('status.failed.title', { device: name }), rest: t('status.failed.rest'), tooltip };
  }
  const { type, name } = described(device.id, list);
  const labelKey = kindLabelKey(type);
  const kind = labelKey ? t(labelKey) : type;
  const kindLead = kind && kind !== name ? `${kind} · ` : '';
  const lead = `${kindLead}${name} · `;
  const tags: string[] = [];
  if (device.input === null && type !== 'ASIO' && !pendingInput) tags.push(t('status.tag.noInput'));
  if (sessionRate !== null && sessionRate > 0 && sessionRate !== device.sampleRate) tags.push(t('status.tag.converting', { khz: khz(sessionRate) }));
  const xruns = status.xruns ?? '0';
  const dropouts = /^[1-9]\d*$/.test(xruns);
  const roundTrip = ((device.inputLatencyFrames + device.outputLatencyFrames) * 1000) / device.sampleRate;
  return {
    state: 'running',
    tone: null,
    dot: null,
    lead,
    kind: kindLead,
    rate: t('status.sampleRate', { khz: khz(device.sampleRate) }),
    buffer: String(device.bufferFrames),
    latency: t('status.latencyValue', { ms: roundTrip.toFixed(1) }),
    tags,
    title: '',
    rest: '',
    xruns,
    dropouts,
    hint: dropouts ? t('status.xrunsHint') : '',
    tooltip,
  };
}

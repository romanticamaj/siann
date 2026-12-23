// Studio Setup (m5c-ui-device-choice; UI redesign 11.1, 11.2; UX review
// audio-setup/mockup.html, setupHTML(); Protocol engine v0, engine.devices,
// engine.select_device, engine.status): a choice is one engine.select_device
// at once, the controls locked while it opens; a refusal goes back to the
// device that ran, with both names and the reason in words and the engine's
// message behind Details; choosing while recording asks first. The rendered
// structure is the mockup's, without the parts whose engine feature is
// missing. Absent on an engine that does not list engine.devices and
// engine.select_device (UI redesign 3.0).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { DeviceSelection } from '../../src/renderer/model/device-groups';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { StudioSetupController, chooseInSetup, noticeLine, panelAction, setupBanner, setupFields, setupPhase, stepValue, studioSetupAvailable } from '../../src/renderer/model/studio-setup';
import type { DeviceSettings } from '../../src/renderer/model/device-settings';
import { DeviceListStore } from '../../src/renderer/model/device-list';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { StudioSetup } from '../../src/renderer/shell/StudioSetup';
import { EXCLUSIVE, MAC, NO_DEVICE, ONLY_FAKE, runningIn, SHARED, statusOf, WINDOWS, type DeviceRow } from './support/devices';

const CAPS: Capabilities = { methods: ['engine.devices', 'engine.select_device', 'engine.status'] };
const SPEAKERS = `${SHARED}/Speakers (Realtek)`;
const MONITOR = `${SHARED}/Monitor (HDMI)`;
const MIC = `${SHARED}/Microphone (Realtek)`;
const ASIO = 'ASIO/Focusrite USB ASIO';
const t = translator('en');

interface Options {
  devices?: { devices: DeviceRow[] };
  status?: unknown;
  refuse?: (params: { id: string; inputId?: string; sampleRate?: number; bufferFrames?: number }, call: number) => ProtocolError | null;
  recording?: boolean;
  silent?: boolean;
  // macOS: the input asks for the microphone first.
  mac?: boolean;
  // The engine's capabilities the dialog renders with.
  caps?: Capabilities;
  // The remembered values per device (m5c-ui-setup-complete).
  settings?: Record<string, DeviceSettings>;
  // The device opens at another size than asked.
  rounds?: (asked: number) => number;
  // The platform the dialog renders for.
  platform?: 'win' | 'mac' | 'other';
  // A refused selection with a rate or a size: the host could not reopen what ran (item 44).
  noReturn?: boolean;
}

// A fake engine: a selection moves `current` and engine.status, as the host does.
function rig(options: Options = {}) {
  let devices: { devices: DeviceRow[] } = options.devices ?? WINDOWS;
  let status: unknown = options.status ?? statusOf(SPEAKERS, MIC);
  let snapshot = parseEngineStatus(status);
  const selects: Array<Record<string, unknown>> = [];
  const methods: string[] = [];
  const kept: DeviceSelection[] = [];
  const memory: Record<string, DeviceSettings> = { ...options.settings };
  const listeners = new Set<() => void>();
  const source = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const microphone = { asked: 0, answer: true };
  let gate: Promise<void> | null = null;
  const client = {
    request: async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      methods.push(method);
      if (method === 'engine.devices') return devices;
      if (method === 'engine.status') return status;
      if (method === 'engine.open_control_panel') return { opened: true };
      assert.equal(method, 'engine.select_device');
      selects.push(params);
      if (gate) await gate;
      const chosen = params as { id: string; inputId?: string; sampleRate?: number; bufferFrames?: number };
      const refusal = options.refuse?.(chosen, selects.length);
      if (refusal) {
        // Protocol v0 item 44: refused with a rate or a size, the host has already
        // gone back to what ran (its rate and size included); without them, closed.
        const withValues = chosen.sampleRate !== undefined || chosen.bufferFrames !== undefined;
        if (!withValues || options.noReturn || !(status as { device?: unknown }).device) status = NO_DEVICE;
        throw refusal;
      }
      const bufferFrames = chosen.bufferFrames === undefined ? undefined : (options.rounds?.(chosen.bufferFrames) ?? chosen.bufferFrames);
      status = statusOf(chosen.id, options.silent ? null : (chosen.inputId ?? null), {}, { ...(chosen.sampleRate ? { sampleRate: chosen.sampleRate } : {}), ...(bufferFrames ? { bufferFrames } : {}) });
      devices = { devices: devices.devices.map((d) => ({ ...d, current: d.id === chosen.id })) };
      return (status as { device: unknown }).device;
    },
  };
  const controller = new StudioSetupController({
    client,
    status: { ...source, refresh: async () => void (snapshot = parseEngineStatus(status)) },
    recording: () => options.recording === true,
    keep: (choice) => kept.push(choice),
    settings: {
      of: (id) => memory[id] ?? {},
      keep: (id, values) => {
        if (values === null) delete memory[id];
        else memory[id] = values;
      },
    },
    ...(options.mac
      ? {
          microphone: async () => {
            microphone.asked += 1;
            return microphone.answer;
          },
        }
      : {}),
  });
  return {
    controller,
    selects,
    methods,
    kept,
    memory,
    source,
    microphone,
    // engine.status changes by itself (a device lost, the engine's own retry).
    setStatus(next: unknown) {
      status = next;
      snapshot = parseEngineStatus(next);
      for (const listener of [...listeners]) listener();
    },
    setDevices(next: { devices: DeviceRow[] }) {
      devices = next;
    },
    phase: () => setupPhase(controller.getSnapshot(), snapshot),
    // Holds the next selection until the returned function is called.
    hold() {
      let open: () => void = () => undefined;
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
    html: (extra: { sessionRate?: number; onAudioMidiSetup?: () => void } = {}) =>
      renderToStaticMarkup(
        <CapabilitiesContext.Provider value={options.caps ?? CAPS}>
          <StudioSetup
            open={false}
            controller={controller}
            engineStatus={source}
            sessionRate={extra.sessionRate ?? 48000}
            onClose={() => undefined}
            {...(options.platform ? { platform: options.platform } : {})}
            {...(extra.onAudioMidiSetup ? { onAudioMidiSetup: extra.onAudioMidiSetup } : {})}
          />
        </CapabilitiesContext.Provider>,
      ),
  };
}

const refused = (code = 'device_open_failed', message = 'ASIO driver could not be started') => new ProtocolError(code, message);
const escaped = (text: string) => text.replace(/[()]/g, '\\$&');

test('engine.status carries the open input (m5b-engine-record): id, channels and latency', () => {
  assert.deepEqual(parseEngineStatus(statusOf('fake', 'fake'))!.device!.input, { id: 'fake', channels: 2, latencyFrames: 256 });
  assert.equal(parseEngineStatus(statusOf('fake', null))!.device!.input, null);
});

test('a choice is one engine.select_device; it opens, then runs, and is kept', async () => {
  const r = rig();
  await r.controller.load();
  assert.equal(r.phase(), 'running');
  const release = r.hold();
  const done = r.controller.choose({ output: MONITOR, input: MIC });
  assert.equal(r.phase(), 'opening');
  assert.deepEqual(r.controller.getSnapshot().opening, { output: MONITOR, input: MIC });
  // Locked: a second choice sends nothing.
  assert.equal(await r.controller.choose({ output: ASIO, input: ASIO }), false);
  release();
  assert.equal(await done, true);
  assert.equal(r.phase(), 'running');
  assert.deepEqual(r.selects, [{ id: MONITOR, inputId: MIC }]);
  assert.deepEqual(r.kept, [{ output: MONITOR, input: MIC }]);
  assert.equal(r.controller.getSnapshot().banner, null);
  // "None" sends no inputId.
  await r.controller.choose({ output: MONITOR, input: null });
  assert.deepEqual(r.selects.at(-1), { id: MONITOR });
  assert.deepEqual(r.kept.at(-1), { output: MONITOR, input: null });
});

test('choosing a driver kind opens its default output with its first input', async () => {
  const r = rig();
  await r.controller.load();
  await r.controller.chooseKind('ASIO');
  await r.controller.chooseKind(EXCLUSIVE);
  await r.controller.chooseKind('not a kind');
  assert.deepEqual(r.selects, [
    { id: ASIO, inputId: ASIO },
    { id: `${EXCLUSIVE}/Speakers (Realtek)`, inputId: `${EXCLUSIVE}/Microphone (Realtek)` },
  ]);
});

test('a new output keeps the input, a new input keeps the output; a joint device is both', async () => {
  const r = rig();
  await r.controller.load();
  await r.controller.chooseOutput(MONITOR);
  await r.controller.chooseInput(null);
  await r.controller.chooseOutput(ASIO);
  assert.deepEqual(r.selects, [{ id: MONITOR, inputId: MIC }, { id: MONITOR }, { id: ASIO, inputId: ASIO }]);
});

test('a refusal goes back to the device that ran, names both, keeps nothing, and Retry asks again', async () => {
  let held = true;
  const r = rig({ refuse: (p) => (held && p.id === ASIO ? refused() : null) });
  await r.controller.load();
  assert.equal(await r.controller.choose({ output: ASIO, input: ASIO }), false);
  // The previous device is the current entry (engine.status may say `default`, which select_device answers not_found).
  assert.deepEqual(r.selects, [{ id: ASIO, inputId: ASIO }, { id: SPEAKERS, inputId: MIC }]);
  assert.deepEqual(r.controller.getSnapshot().banner, {
    kind: 'refused',
    device: 'Focusrite USB ASIO',
    returned: 'Speakers (Realtek)',
    code: 'device_open_failed',
    message: 'ASIO driver could not be started',
    retry: { output: ASIO, input: ASIO },
    statusKey: `${SPEAKERS}|`,
  });
  assert.equal(r.phase(), 'running');
  assert.deepEqual(r.kept, []);
  const html = r.html();
  const banner = html.slice(html.indexOf('class="banner err"'), html.indexOf('class="setup-f"'));
  assert.ok(banner.includes(t('setup.refused.title', { device: 'Focusrite USB ASIO' })));
  assert.ok(banner.includes(t('setup.refused.returned', { device: 'Speakers (Realtek)' })));
  assert.ok(banner.includes(t('setup.reason.inUse')));
  // The engine's message is behind Details, and only there.
  assert.equal(html.split('device_open_failed').length, 2);
  assert.match(banner, /<details[^>]*><summary>[^<]+<\/summary><code>device_open_failed: ASIO driver could not be started<\/code><\/details>/);
  held = false;
  assert.equal(await r.controller.retry(), true);
  assert.deepEqual(r.selects.at(-1), { id: ASIO, inputId: ASIO });
  assert.equal(r.controller.getSnapshot().banner, null, 'a success clears the banner');
});

test('the start view\'s Use it opens Studio Setup before it chooses, so the opening, a refusal and the return are seen there', async () => {
  const r = rig({ refuse: (p) => (p.id === ASIO ? refused() : null) });
  await r.controller.load();
  let open = false;
  const seen: boolean[] = [];
  r.controller.subscribe(() => {
    if (r.controller.getSnapshot().opening) seen.push(open);
  });
  const use = chooseInSetup(() => (open = true), r.controller);
  assert.equal(await use({ output: ASIO, input: ASIO }), false);
  assert.equal(open, true, 'Studio Setup is open');
  assert.ok(seen.length > 0 && seen.every(Boolean), 'the window was open while the device opened');
  // The refusal and the device it returned to are in the open window.
  const banner = r.controller.getSnapshot().banner;
  assert.equal(banner?.kind === 'refused' && banner.device, 'Focusrite USB ASIO');
  assert.equal(banner?.kind === 'refused' && banner.returned, 'Speakers (Realtek)');
  assert.deepEqual(r.selects, [{ id: ASIO, inputId: ASIO }, { id: SPEAKERS, inputId: MIC }]);
});

test('a refused input is named, and another code has its catalog text', async () => {
  const r = rig({ refuse: (_p, call) => (call === 1 ? refused('invalid_params', 'a backend pairs devices of its own type') : null) });
  await r.controller.load();
  await r.controller.choose({ output: SPEAKERS, input: `${SHARED}/Line In (Realtek)` });
  const banner = r.controller.getSnapshot().banner;
  assert.equal(banner?.kind === 'refused' && banner.device, 'Line In (Realtek)');
  assert.ok(r.html().includes(t('setup.reason.sentence', { reason: t('error.invalid_params') })));
});

test('with no device before it nothing is sent back, and nothing says so; neither when going back fails', async () => {
  const r = rig({ status: NO_DEVICE, refuse: () => refused() });
  await r.controller.load();
  assert.equal(r.phase(), 'failed');
  assert.equal(await r.controller.choose({ output: ASIO, input: ASIO }), false);
  assert.equal(r.selects.length, 1);
  assert.equal(r.phase(), 'failed');
  assert.ok(!r.html().includes('Switched back'));
  const both = rig({ refuse: () => refused() });
  await both.controller.load();
  await both.controller.choose({ output: ASIO, input: ASIO });
  assert.equal(both.selects.length, 2);
  const banner = both.controller.getSnapshot().banner;
  assert.equal(banner?.kind === 'refused' && banner.returned, null);
});

test('an input that opens no channel: the output runs, it is said, and "None" is what is kept', async () => {
  const r = rig({ silent: true });
  await r.controller.load();
  assert.equal(await r.controller.choose({ output: MONITOR, input: MIC }), true);
  const banner = r.controller.getSnapshot().banner;
  assert.equal(banner?.kind === 'notice' && banner.notice.reason, 'silent');
  assert.deepEqual(r.kept, [{ output: MONITOR, input: null }]);
});

test('choosing while recording asks first: cancel sends nothing, confirm sends the one request', async () => {
  const r = rig({ recording: true });
  await r.controller.load();
  assert.equal(await r.controller.choose({ output: ASIO, input: ASIO }), false);
  assert.deepEqual(r.selects, []);
  assert.deepEqual(r.controller.getSnapshot().confirm, { output: ASIO, input: ASIO });
  assert.equal(r.phase(), 'running');
  // The lists still show what runs.
  assert.match(r.html(), new RegExp(`<option value="${escaped(SPEAKERS)}" selected="">`));
  r.controller.cancel();
  assert.equal(r.controller.getSnapshot().confirm, null);
  assert.deepEqual(r.selects, []);
  await r.controller.choose({ output: ASIO, input: ASIO });
  assert.equal(await r.controller.confirm(), true);
  assert.deepEqual(r.selects, [{ id: ASIO, inputId: ASIO }]);
  assert.equal(r.controller.getSnapshot().confirm, null);
});

test('a start-up selection locks the dialog, and its notice stays until a choice succeeds', async () => {
  const r = rig();
  await r.controller.load();
  r.controller.hold(true);
  assert.equal(r.phase(), 'opening');
  assert.equal(await r.controller.choose({ output: ASIO, input: ASIO }), false);
  r.controller.hold(false);
  const notice = { reason: 'missing', role: 'output', device: 'Scarlett 4i4', used: 'Speakers (Realtek)' } as const;
  r.controller.notice(notice);
  const html = r.html();
  assert.match(html, /class="banner warn" role="status"/);
  assert.ok(html.includes(t('setup.notice.missing', { device: 'Scarlett 4i4' })));
  assert.equal(noticeLine(notice, t), '“Scarlett 4i4” is not connected. Using “Speakers (Realtek)” instead.');
  await r.controller.choose({ output: MONITOR, input: MIC });
  assert.equal(r.controller.getSnapshot().banner, null);
  // A new engine connection starts without the old notice.
  r.controller.notice(notice);
  r.controller.clearNotice();
  assert.equal(r.controller.getSnapshot().banner, null);
});

// ---- the rendered structure against the mockup's setupHTML()

const MOCKUP = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'audio-setup', 'mockup.html');

test('the classes are setupHTML()\'s, in its order, and the parts without an engine feature are not there', async () => {
  const source = fs.readFileSync(MOCKUP, 'utf8');
  const setup = source.slice(source.indexOf('function setupHTML(s)'), source.indexOf('function statusHTML(s)'));
  const r = rig();
  await r.controller.load();
  r.controller.notice({ reason: 'missing', role: 'output', device: 'X', used: 'Y' });
  const html = r.html();
  for (const name of ['setup-h', 'sub', 'setup-dev', 'line', 'seg', 'hint', 'sel', 'state', 'dot', 'banner', 'acts', 'setup-f', 'ff', 'lab', 'big', 'done']) {
    assert.match(setup, new RegExp(`class="[^"]*\\b${name}\\b`), `the mockup draws .${name}`);
    if (name !== 'acts') assert.match(html, new RegExp(`class="[^"]*\\b${name}\\b`), `the dialog has .${name}`);
  }
  const at = ['setup-h', 'setup-dev', 'banner warn', 'setup-f'].map((name) => html.indexOf(`class="${name}"`));
  assert.ok(at.every((i) => i >= 0), JSON.stringify(at));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  for (const absent of ['ports', 'plist', 'prow', 'pname', 'lvl', 'test', 'scale']) assert.doesNotMatch(html, new RegExp(`class="[^"]*\\b${absent}\\b`), absent);
  assert.doesNotMatch(html, /setup-apply|<table|control panel/i);
});

test('Windows: a driver radiogroup with one checked kind and its line; two lists by name, None first', async () => {
  const r = rig();
  await r.controller.load();
  const html = r.html();
  assert.match(html, /role="radiogroup"/);
  assert.deepEqual([...html.matchAll(/role="radio"[^>]*aria-checked="(true|false)"[^>]*tabindex="(-?\d)"[^>]*>([^<]*)</gi)].map((m) => [m[1], m[2], m[3]]), [
    ['false', '-1', t('setup.kind.asio')],
    ['true', '0', t('setup.kind.shared')],
    ['false', '-1', t('setup.kind.exclusive')],
    ['false', '-1', t('setup.kind.lowLatency')],
  ]);
  assert.ok(html.includes(t('setup.hint.shared')));
  const options = (id: string) => {
    const from = html.indexOf(`data-testid="${id}"`);
    return [...html.slice(from, html.indexOf('</select>', from)).matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1]);
  };
  assert.deepEqual(options('setup-output'), ['Monitor (HDMI)', 'Speakers (Realtek)']);
  assert.deepEqual(options('setup-input'), [t('setup.noInput'), 'Microphone (Realtek)', 'Line In (Realtek)', 'Monitor (HDMI)', 'Speakers (Realtek)']);
});

test('ASIO has one device list; macOS and the fake device have no driver row', async () => {
  const asio = rig({ devices: { devices: WINDOWS.devices.map((d) => ({ ...d, current: d.id === ASIO })) }, status: statusOf(ASIO, ASIO) });
  await asio.controller.load();
  const html = asio.html();
  assert.ok(html.includes(`>${t('setup.device')}<`));
  assert.doesNotMatch(html, /setup-input/);
  for (const devices of [MAC, ONLY_FAKE]) {
    const r = rig({ devices, status: statusOf('default', null) });
    await r.controller.load();
    assert.doesNotMatch(r.html(), /radiogroup/);
    assert.match(r.html(), /setup-output/);
    assert.match(r.html(), /setup-input/);
  }
});

test('no text of the dialog is a device id', async () => {
  for (const devices of [WINDOWS, MAC]) {
    const r = rig({ devices });
    await r.controller.load();
    const texts = [...r.html().matchAll(/>([^<]+)</g)].map((m) => m[1]!);
    const ids = devices.devices.filter((d) => d.id.includes('/')).map((d) => d.id);
    assert.deepEqual(texts.filter((text) => ids.some((id) => text.includes(id))), []);
    assert.doesNotMatch(r.html(), /title="[^"]*\/[^"]*"/);
  }
});

test('while a device opens every control is disabled and the state says so; Done and the close button stay', async () => {
  const r = rig();
  await r.controller.load();
  const release = r.hold();
  const done = r.controller.choose({ output: MONITOR, input: MIC });
  const html = r.html();
  assert.ok(html.includes(t('setup.state.opening')));
  const controls = [...html.matchAll(/<(?:select|button)[^>]*>/g)].map((m) => m[0]);
  assert.ok(controls.length >= 8);
  for (const control of controls) assert.equal(/ disabled=""/.test(control), !/setup-close|setup-x/.test(control), control);
  // The figures would be the previous device's.
  assert.equal([...html.matchAll(/class="(?:fig|big)">—</g)].length, 3);
  // The choice is shown while it opens.
  assert.match(html, new RegExp(`<option value="${escaped(MONITOR)}" selected="">`));
  release();
  await done;
  assert.ok(r.html().includes(t('setup.state.running')));
});

test('with no device running the output list asks for one, so the failed device can be chosen again', async () => {
  const r = rig({ devices: ONLY_FAKE, status: NO_DEVICE });
  await r.controller.load();
  const html = r.html();
  assert.match(html, new RegExp(`<option value="" disabled="" hidden="" selected="">${t('setup.choose')}</option>`));
  assert.ok(html.includes(t('setup.state.failed')));
  assert.equal(r.phase(), 'failed');
  // An input chosen first takes the output the engine is trying.
  await r.controller.chooseInput('fake');
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake' }]);
  const empty = rig({ devices: { devices: [] }, status: NO_DEVICE });
  await empty.controller.load();
  assert.equal(empty.phase(), 'none');
  assert.ok(empty.html().includes(t('setup.noneFound')));
});

test('rate, buffer and round trip are figures: kHz, samples and ms, and never "frames"', () => {
  const status = parseEngineStatus({ device: { id: 'x', sampleRate: 44100, bufferFrames: 256, inputLatencyFrames: 441, outputLatencyFrames: 882, input: null } });
  assert.deepEqual(setupFields(status, 48000, t), {
    rate: '44.1 kHz',
    rateNote: t('setup.rateDiffers', { khz: '48' }),
    buffer: '256',
    roundTrip: '30.0 ms',
    parts: t('setup.latencyParts', { input: '10.0', output: '20.0' }),
    slow: true,
  });
  assert.equal(setupFields(status, 44100, t)!.rateNote, t('setup.rateSame'));
  assert.equal(setupFields(status, null, t)!.rateNote, '', 'no session rate known: no claim');
  assert.equal(setupFields(parseEngineStatus(statusOf('x', null)), 48000, t)!.slow, false);
  assert.equal(setupFields(parseEngineStatus(NO_DEVICE), 48000, t), null);
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) assert.doesNotMatch(JSON.stringify(setupFields(status, 48000, translator(locale))), /frame|取樣框|帧/);
});

test('on an engine without features.deviceConfig the footer holds figures and Done, and no control of the second phase', async () => {
  const r = rig();
  await r.controller.load();
  const html = r.html();
  const foot = html.slice(html.indexOf('class="setup-f"'));
  assert.doesNotMatch(foot, /<select|<input|role="radio"/);
  assert.equal([...foot.matchAll(/<button/g)].length, 1, 'Done only');
  assert.ok(foot.includes('10.7 ms'));
});

test('absent on an engine without engine.devices and engine.select_device', () => {
  assert.equal(studioSetupAvailable(capabilitySelector(CAPS)), true);
  assert.equal(studioSetupAvailable(capabilitySelector({ methods: ['engine.devices'] })), false);
  assert.equal(studioSetupAvailable(capabilitySelector({ methods: ['engine.select_device'] })), false);
  const r = rig();
  for (const value of [{ methods: ['engine.devices'] }, null]) {
    const markup = renderToStaticMarkup(
      <CapabilitiesContext.Provider value={value}>
        <StudioSetup open controller={r.controller} engineStatus={r.source} sessionRate={48000} onClose={() => undefined} />
      </CapabilitiesContext.Provider>,
    );
    assert.equal(markup, '');
  }
});

test('a choice sends device methods only: no id reaches a command or the session', async () => {
  const r = rig();
  await r.controller.load();
  await r.controller.choose({ output: ASIO, input: ASIO });
  assert.deepEqual([...new Set(r.methods)].sort(), ['engine.devices', 'engine.select_device']);
});

// ---- m5c-ui-status-first-run: lost, cannot open, none, a media code and the
// microphone (UI redesign 11.1; audio-setup mockup `setup-lost`, `setup-busy`,
// `setup-none`, `setup-mac`).

const LOST = { device: null, deviceError: { code: 'device_lost', message: 'the device was unplugged' }, xruns: '0', recording: false, armed: [] };

test('lost: a warning banner with Retry now and Use <default output>; the device coming back removes it', async () => {
  const r = rig({ devices: { devices: WINDOWS.devices.map((d) => ({ ...d, current: d.id === ASIO })) }, status: statusOf(ASIO, ASIO) });
  await r.controller.load();
  r.setStatus(LOST);
  assert.equal(r.phase(), 'lost');
  const banner = setupBanner(r.controller.getSnapshot(), r.source.getSnapshot());
  assert.deepEqual(banner, { kind: 'lost', device: 'Focusrite USB ASIO', retry: { output: ASIO, input: ASIO }, fallback: { device: 'Speakers (Realtek)', choice: { output: SPEAKERS, input: MIC } } });
  const html = r.html();
  const shown = html.slice(html.indexOf('class="banner warn"'), html.indexOf('class="setup-f"'));
  assert.match(shown, /^class="banner warn" role="alert"/);
  assert.ok(shown.includes(t('setup.lost.title', { device: 'Focusrite USB ASIO' })), shown);
  assert.ok(shown.includes(t('setup.lost.text')), shown);
  assert.ok(shown.includes(`>${t('setup.retryNow')}</button>`), shown);
  assert.ok(shown.includes(`>${t('setup.useDevice', { device: 'Speakers (Realtek)' })}</button>`), shown);
  assert.ok(!html.includes('device_lost'), 'no code outside Details, and a loss has no Details');
  assert.ok(html.includes(t('setup.state.lost')));
  // Retry now is a choice of the user: through choose, kept on success.
  assert.equal(await r.controller.retry(), true);
  assert.deepEqual(r.selects.at(-1), { id: ASIO, inputId: ASIO });
  assert.deepEqual(r.kept.at(-1), { output: ASIO, input: ASIO });
  r.setStatus(LOST);
  assert.equal(await r.controller.useFallback(), true);
  assert.deepEqual(r.selects.at(-1), { id: SPEAKERS, inputId: MIC });
  assert.deepEqual(r.kept.at(-1), { output: SPEAKERS, input: MIC });
  // The engine reopens the device by itself: no banner.
  r.setStatus(LOST);
  r.setStatus(statusOf(ASIO, ASIO));
  assert.equal(setupBanner(r.controller.getSnapshot(), r.source.getSnapshot()), null);
  assert.ok(!r.html().includes('class="banner'));
});

test('cannot open: an error banner with Retry and Use another, the engine\'s code and message only behind Details', async () => {
  const r = rig({ devices: { devices: WINDOWS.devices.map((d) => ({ ...d, current: d.id === ASIO })) }, status: statusOf(ASIO, ASIO) });
  await r.controller.load();
  r.setStatus({ ...NO_DEVICE, deviceError: { code: 'device_open_failed', message: 'in use by another application' } });
  assert.equal(r.phase(), 'failed');
  const html = r.html();
  const shown = html.slice(html.indexOf('class="banner err"'), html.indexOf('class="setup-f"'));
  assert.ok(shown.includes(t('setup.refused.title', { device: 'Focusrite USB ASIO' })), shown);
  assert.ok(shown.includes(t('setup.reason.inUse')), shown);
  assert.match(shown, /<details><summary>[^<]+<\/summary><code>device_open_failed: in use by another application<\/code><\/details>/);
  assert.equal(html.split('device_open_failed').length, 2, 'the code is in Details only');
  assert.ok(shown.includes(`>${t('setup.retry')}</button>`), shown);
  assert.ok(shown.includes(`>${t('setup.useDevice', { device: 'Speakers (Realtek)' })}</button>`), shown);
  // A refused banner of a Retry outranks the status's until the next status change.
  const held = rig({ devices: { devices: WINDOWS.devices.map((d) => ({ ...d, current: d.id === ASIO })) }, status: statusOf(ASIO, ASIO), refuse: (p) => (p.id === ASIO ? refused('device_open_failed', 'still held') : null) });
  await held.controller.load();
  held.setStatus(NO_DEVICE);
  assert.equal(await held.controller.retry(), false);
  assert.equal(setupBanner(held.controller.getSnapshot(), held.source.getSnapshot())?.kind, 'refused');
  held.setStatus(statusOf(ASIO, ASIO));
  assert.equal(setupBanner(held.controller.getSnapshot(), held.source.getSnapshot()), null, 'the device came back');
});

test('none: the empty state with the two checks and Rescan, which reads the list again', async () => {
  const r = rig({ devices: { devices: [] }, status: { ...NO_DEVICE, deviceError: { code: 'no_device', message: 'none' } } });
  await r.controller.load();
  assert.equal(r.phase(), 'none');
  const html = r.html();
  assert.match(html, new RegExp(`<div class="ports"><div class="empty" data-testid="setup-empty"><b>${t('setup.noneFound')}</b><ul><li>${t('setup.none.check1')}</li><li>[^<]+</li></ul><button type="button" class="strong" data-testid="setup-rescan">${t('setup.rescan')}</button></div></div>`));
  assert.ok(!html.includes('no_device'));
  const before = r.methods.filter((m) => m === 'engine.devices').length;
  r.setDevices(ONLY_FAKE);
  await r.controller.rescan();
  assert.equal(r.methods.filter((m) => m === 'engine.devices').length, before + 1);
  assert.notEqual(r.phase(), 'none');
  // The engine runs the fake device but the computer lists nothing: none as well.
  const empty = rig({ devices: { devices: [] }, status: statusOf('fake', null) });
  await empty.controller.load();
  assert.equal(empty.phase(), 'none');
});

test('a media code: the catalog\'s sentence, the code and message behind Details, and no Retry', async () => {
  const r = rig({ status: { ...NO_DEVICE, deviceError: { code: 'media_missing', message: 'media/trk_a.wav' } } });
  await r.controller.load();
  const html = r.html();
  const shown = html.slice(html.indexOf('class="banner err"'), html.indexOf('class="setup-f"'));
  assert.ok(shown.includes(t('status.media.title').replace(/'/g, '&#x27;')), shown);
  assert.ok(shown.includes(t('setup.media.media_missing')), shown);
  assert.match(shown, /<code>media_missing: media\/trk_a\.wav<\/code><\/details>/);
  assert.ok(!shown.includes('<button'), 'no Retry');
});

test('the lists follow the device list store while the dialog is open', async () => {
  let rows: DeviceRow[] = ONLY_FAKE.devices;
  const client = { request: async () => ({ devices: rows }) };
  const list = new DeviceListStore({ client });
  const controller = new StudioSetupController({ client, list, status: { getSnapshot: () => parseEngineStatus(statusOf('fake', null)), subscribe: () => () => undefined }, recording: () => false });
  await controller.load();
  assert.deepEqual(controller.getSnapshot().devices.map((d) => d.id), ['fake']);
  rows = [...ONLY_FAKE.devices, { ...ONLY_FAKE.devices[0]!, id: 'fake/USB', name: 'USB', current: false }];
  await list.refresh();
  assert.deepEqual(controller.getSnapshot().devices.map((d) => d.id), ['fake', 'fake/USB']);
});

test('macOS: choosing an input asks for the microphone first; a refusal opens the output alone, raises the microphone banner and keeps the chosen input', async () => {
  const r = rig({ devices: MAC, status: statusOf('CoreAudio/MacBook Pro Speakers', null), mac: true });
  await r.controller.load();
  r.microphone.answer = false;
  await r.controller.choose({ output: 'CoreAudio/MacBook Pro Speakers', input: 'CoreAudio/MacBook Pro Microphone' });
  assert.equal(r.microphone.asked, 1);
  assert.deepEqual(r.selects, [{ id: 'CoreAudio/MacBook Pro Speakers' }]);
  // The record keeps what the user chose, input included: the engine opened the
  // output alone this time, and the input opens at the start after access is
  // granted in System Settings (UI redesign 11.1).
  assert.deepEqual(r.kept, [{ output: 'CoreAudio/MacBook Pro Speakers', input: 'CoreAudio/MacBook Pro Microphone' }]);
  const banner = r.controller.getSnapshot().banner;
  assert.equal(banner?.kind === 'notice' && banner.notice.reason, 'microphone');
  const html = r.html();
  assert.match(html, /class="banner warn" role="status"/);
  assert.ok(html.includes(t('setup.mic.title')));
  assert.ok(html.includes(`data-testid="setup-mic-settings">${t('setup.mic.open')}</button>`));
  // Granted: the input opens; an output without input asks nothing.
  r.microphone.answer = true;
  await r.controller.choose({ output: 'CoreAudio/MacBook Pro Speakers', input: 'CoreAudio/MacBook Pro Microphone' });
  assert.deepEqual(r.selects.at(-1), { id: 'CoreAudio/MacBook Pro Speakers', inputId: 'CoreAudio/MacBook Pro Microphone' });
  await r.controller.choose({ output: 'CoreAudio/Scarlett 4i4', input: null });
  assert.equal(r.microphone.asked, 2);
  // Windows never asks.
  const win = rig();
  await win.controller.load();
  await win.controller.choose({ output: MONITOR, input: MIC });
  assert.equal(win.microphone.asked, 0);
});

// ---- m5c-ui-setup-complete: rate, buffer and the control panel (UI redesign
// 11.1, the second phase's list; audio-setup-a's setupHTML() footer and
// setup-options; Protocol engine v0, engine.select_device {sampleRate,
// bufferFrames}, engine.open_control_panel, features.deviceConfig and
// features.deviceControlPanel).

const CONFIG: Capabilities = { methods: [...CAPS.methods!, 'engine.open_control_panel'], features: { deviceConfig: true, deviceControlPanel: true } };
const FAKE_RUNNING = () => ({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', 'fake'), caps: CONFIG });
const ASIO_RUNNING = () => ({ devices: runningIn(WINDOWS, ASIO), status: statusOf(ASIO, ASIO), caps: CONFIG });

test('choosing a size or a rate is one engine.select_device with the device, the input and both values; locked while it opens; kept on success', async () => {
  const r = rig(FAKE_RUNNING());
  await r.controller.load();
  const release = r.hold();
  const done = r.controller.chooseBuffer(128);
  assert.equal(r.phase(), 'opening');
  assert.deepEqual(r.controller.getSnapshot().opening, { output: 'fake', input: 'fake', sampleRate: 48000, bufferFrames: 128 });
  // Locked: every radio and list disabled, and another choice sends nothing.
  const busy = r.html();
  for (const control of [...busy.matchAll(/<(?:select|button)[^>]*>/g)].map((m) => m[0])) assert.equal(/ disabled=""/.test(control), !/setup-close|setup-x/.test(control), control);
  assert.match(busy, /role="radio"[^>]*aria-checked="true"[^>]*>128</, 'the size being opened is shown');
  assert.equal(await r.controller.chooseRate(44100), false);
  release();
  assert.equal(await done, true);
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 128 }]);
  assert.deepEqual(r.kept, [{ output: 'fake', input: 'fake' }]);
  assert.deepEqual(r.memory, { fake: { sampleRate: 48000, bufferFrames: 128 } });
  assert.equal(await r.controller.chooseRate(44100), true);
  assert.deepEqual(r.selects.at(-1), { id: 'fake', inputId: 'fake', sampleRate: 44100, bufferFrames: 128 });
  assert.deepEqual(r.memory, { fake: { sampleRate: 44100, bufferFrames: 128 } });
  // What runs already: nothing is sent.
  assert.equal(await r.controller.chooseBuffer(128), false);
  assert.equal(r.selects.length, 2);
});

test('a fixed value is never sent nor remembered: Windows audio\'s rate and its one size', async () => {
  const r = rig({ devices: runningIn(WINDOWS, SPEAKERS), status: statusOf(SPEAKERS, MIC, {}, { bufferFrames: 480 }), caps: CONFIG });
  await r.controller.load();
  assert.equal(await r.controller.chooseRate(44100), false);
  assert.equal(await r.controller.chooseBuffer(256), false);
  assert.deepEqual(r.selects, []);
  // Exclusive mode lists its own: the rate and the size are sent.
  const exclusive = `${EXCLUSIVE}/Speakers (Realtek)`;
  const x = rig({ devices: runningIn(WINDOWS, exclusive), status: statusOf(exclusive, null, {}, { bufferFrames: 480 }), caps: CONFIG });
  await x.controller.load();
  await x.controller.chooseBuffer(128);
  assert.deepEqual(x.selects, [{ id: exclusive, sampleRate: 48000, bufferFrames: 128 }]);
});

test('a size the driver rounds is remembered as it opened, and the one asked is not', async () => {
  const r = rig({ ...FAKE_RUNNING(), rounds: () => 512 });
  await r.controller.load();
  await r.controller.chooseBuffer(1024);
  assert.deepEqual(r.memory, { fake: { sampleRate: 48000 } });
});

test('a refused value on the running device: the host has gone back to what ran (item 44), so nothing more is sent, nothing is forgotten, and the banner names the value', async () => {
  const r = rig({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', 'fake', {}, { bufferFrames: 128 }), caps: CONFIG, settings: { fake: { sampleRate: 48000, bufferFrames: 128 } }, refuse: (p) => (p.bufferFrames === 1024 || p.sampleRate === 96000 ? refused('device_open_failed', 'size not supported') : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseBuffer(1024), false);
  // A bare selection of the same device would reset it to the launch defaults.
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 1024 }]);
  assert.deepEqual(r.memory, { fake: { sampleRate: 48000, bufferFrames: 128 } }, 'the values that work stay remembered');
  assert.deepEqual(r.kept, []);
  assert.equal(r.phase(), 'running');
  assert.equal(r.source.getSnapshot()?.device?.bufferFrames, 128);
  const banner = r.controller.getSnapshot().banner;
  assert.ok(banner?.kind === 'refused');
  assert.deepEqual(banner.value, { bufferFrames: 1024 });
  assert.equal(banner.returned, 'fake');
  const html = r.html();
  const shown = html.slice(html.indexOf('class="banner err"'), html.indexOf('class="setup-f"'));
  const q = (text: string) => text.replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  assert.ok(shown.includes(q(t('setup.refused.buffer', { device: 'fake', size: '1024' }))), shown);
  assert.ok(shown.includes(q(t('setup.refused.kept', { device: 'fake' }))), shown);
  assert.ok(shown.includes(t('setup.reason.value')), shown);
  assert.ok(!shown.includes(q(t('setup.refused.title', { device: 'fake' }))), shown);
  assert.ok(!shown.includes(t('setup.reason.inUse')), 'not another program: the value');
  // A rate: the same, and the banner says the rate.
  assert.equal(await r.controller.chooseRate(96000), false);
  assert.deepEqual(r.selects.at(-1), { id: 'fake', inputId: 'fake', sampleRate: 96000, bufferFrames: 128 });
  assert.equal(r.selects.length, 2);
  assert.deepEqual(r.memory, { fake: { sampleRate: 48000, bufferFrames: 128 } });
  const rate = r.controller.getSnapshot().banner;
  assert.ok(rate?.kind === 'refused');
  assert.deepEqual(rate.value, { sampleRate: 96000 });
  assert.ok(r.html().includes(q(t('setup.refused.rate', { device: 'fake', khz: '96' }))));
});

test('a refused value the host could not go back from: nothing is sent, the backoff retries what ran, and the banner says nothing runs', async () => {
  const r = rig({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', 'fake', {}, { bufferFrames: 128 }), caps: CONFIG, settings: { fake: { bufferFrames: 128 } }, noReturn: true, refuse: (p) => (p.bufferFrames === 1024 ? refused('device_open_failed', 'size not supported') : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseBuffer(1024), false);
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 1024 }]);
  assert.deepEqual(r.memory, { fake: { bufferFrames: 128 } });
  const banner = r.controller.getSnapshot().banner;
  assert.ok(banner?.kind === 'refused');
  assert.equal(banner.returned, null);
});

test('a device choice whose remembered values are refused: once more without them; opened, they are dropped and the device runs', async () => {
  const r = rig({ ...ASIO_RUNNING(), settings: { [SPEAKERS]: { bufferFrames: 2048 } }, refuse: (p) => (p.bufferFrames === 2048 ? refused('device_open_failed', 'size not supported') : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseOutput(SPEAKERS), true);
  assert.deepEqual(r.selects, [{ id: SPEAKERS, bufferFrames: 2048 }, { id: SPEAKERS }]);
  assert.deepEqual(r.memory, {}, 'the values were the cause');
  assert.equal(r.controller.getSnapshot().banner, null);
  assert.equal(r.source.getSnapshot()?.device?.id, SPEAKERS);
});

test('refused with and without the values: the values are kept and the previous device returns with its own', async () => {
  const r = rig({ ...ASIO_RUNNING(), settings: { [ASIO]: { bufferFrames: 64 }, [SPEAKERS]: { bufferFrames: 480 } }, refuse: (p) => (p.id === SPEAKERS ? refused() : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseOutput(SPEAKERS), false);
  assert.deepEqual(r.selects, [{ id: SPEAKERS, bufferFrames: 480 }, { id: SPEAKERS }, { id: ASIO, inputId: ASIO, bufferFrames: 64 }]);
  assert.deepEqual(r.memory, { [ASIO]: { bufferFrames: 64 }, [SPEAKERS]: { bufferFrames: 480 } });
});

// Retry is a choice of the user, so what it opens is kept (UI redesign 11.1);
// the values it carries are still the remembered ones, not values the user
// chose: refused again while the bare selection opens, they are dropped and
// the device stays open with no refusal (architecture spec, "Frontend").
test('Retry after a choice refused with and without its remembered values: the device now free but the value still refused, it runs, is kept, the value is dropped and no banner stays', async () => {
  let busy = true;
  const r = rig({ ...ASIO_RUNNING(), settings: { [SPEAKERS]: { bufferFrames: 2048 } }, refuse: (p) => (p.id === SPEAKERS && (busy || p.bufferFrames === 2048) ? refused('device_open_failed', busy ? 'held by another application' : 'size not supported') : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseOutput(SPEAKERS), false);
  assert.deepEqual(r.selects, [{ id: SPEAKERS, bufferFrames: 2048 }, { id: SPEAKERS }, { id: ASIO, inputId: ASIO }]);
  assert.deepEqual(r.memory, { [SPEAKERS]: { bufferFrames: 2048 } }, 'the device was the cause: the values stay');
  const first = r.controller.getSnapshot().banner;
  assert.ok(first?.kind === 'refused');
  assert.deepEqual(first.retry, { output: SPEAKERS, input: null }, 'Retry is the device choice; its values are read from the record again');
  assert.equal(first.value, undefined);
  busy = false;
  r.selects.length = 0;
  assert.equal(await r.controller.retry(), true);
  assert.deepEqual(r.selects, [{ id: SPEAKERS, bufferFrames: 2048 }, { id: SPEAKERS }]);
  assert.deepEqual(r.kept, [{ output: SPEAKERS, input: null }]);
  assert.deepEqual(r.memory, {}, 'the value was the cause');
  assert.equal(r.controller.getSnapshot().banner, null);
  assert.equal(r.source.getSnapshot()?.device?.id, SPEAKERS);
  assert.ok(!r.html().includes('class="banner err"'));
});

test('Retry on a start-up notice sends the device with its remembered values as remembered, whatever the notice carries', async () => {
  const r = rig({ ...ASIO_RUNNING(), settings: { [SPEAKERS]: { bufferFrames: 2048 } }, refuse: (p) => (p.bufferFrames === 2048 ? refused('device_open_failed', 'size not supported') : null) });
  await r.controller.load();
  r.controller.notice({ reason: 'refused', role: 'output', device: 'Speakers (Realtek)', used: 'Focusrite USB ASIO', code: 'device_open_failed', message: 'held by another application', retry: { output: SPEAKERS, input: null, bufferFrames: 2048 } });
  assert.equal(await r.controller.retry(), true);
  assert.deepEqual(r.selects, [{ id: SPEAKERS, bufferFrames: 2048 }, { id: SPEAKERS }]);
  assert.deepEqual(r.kept, [{ output: SPEAKERS, input: null }]);
  assert.deepEqual(r.memory, {});
  assert.equal(r.controller.getSnapshot().banner, null);
});

test('Retry of a refused value the user chose asks that value again, as the user\'s', async () => {
  let refuse = true;
  const r = rig({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', 'fake', {}, { bufferFrames: 128 }), caps: CONFIG, settings: { fake: { bufferFrames: 128 } }, refuse: (p) => (refuse && p.bufferFrames === 1024 ? refused('device_open_failed', 'size not supported') : null) });
  await r.controller.load();
  assert.equal(await r.controller.chooseBuffer(1024), false);
  assert.equal(await r.controller.retry(), false);
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 1024 }, { id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 1024 }], 'refused again on the running device: nothing more is sent');
  const again = r.controller.getSnapshot().banner;
  assert.ok(again?.kind === 'refused');
  assert.deepEqual(again.value, { bufferFrames: 1024 });
  assert.deepEqual(r.memory, { fake: { bufferFrames: 128 } });
  refuse = false;
  assert.equal(await r.controller.retry(), true);
  assert.deepEqual(r.memory, { fake: { sampleRate: 48000, bufferFrames: 1024 } });
});

test('a media code drops nothing and sends nothing more; choosing a size while recording asks first', async () => {
  const r = rig({ ...FAKE_RUNNING(), settings: { fake: { bufferFrames: 128 } }, refuse: () => refused('media_missing', 'media/a.wav') });
  await r.controller.load();
  await r.controller.chooseBuffer(512);
  assert.deepEqual(r.selects[0], { id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 512 });
  assert.ok(!r.selects.slice(1).some((p) => p.bufferFrames === undefined && p.id === 'fake' && p.inputId === 'fake'), JSON.stringify(r.selects));
  assert.deepEqual(r.memory, { fake: { bufferFrames: 128 } });
  const recording = rig({ ...FAKE_RUNNING(), recording: true });
  await recording.controller.load();
  assert.equal(await recording.controller.chooseBuffer(512), false);
  assert.deepEqual(recording.selects, []);
  assert.deepEqual(recording.controller.getSnapshot().confirm, { output: 'fake', input: 'fake', sampleRate: 48000, bufferFrames: 512 });
  assert.equal(await recording.controller.confirm(), true);
  assert.deepEqual(recording.selects, [{ id: 'fake', inputId: 'fake', sampleRate: 48000, bufferFrames: 512 }]);
});

test('changing the input or the device carries that device\'s remembered values', async () => {
  const r = rig({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', null), caps: CONFIG, settings: { fake: { bufferFrames: 512 } } });
  await r.controller.load();
  await r.controller.chooseInput('fake');
  assert.deepEqual(r.selects, [{ id: 'fake', inputId: 'fake', bufferFrames: 512 }]);
  const w = rig({ ...ASIO_RUNNING(), settings: { [`${EXCLUSIVE}/Speakers (Realtek)`]: { sampleRate: 96000, bufferFrames: 160 } } });
  await w.controller.load();
  await w.controller.chooseKind(EXCLUSIVE);
  assert.deepEqual(w.selects, [{ id: `${EXCLUSIVE}/Speakers (Realtek)`, inputId: `${EXCLUSIVE}/Microphone (Realtek)`, sampleRate: 96000, bufferFrames: 160 }]);
});

test('a size changed in the control panel becomes the remembered one once the engine says the devices changed', async () => {
  const r = rig({ ...ASIO_RUNNING(), settings: { [ASIO]: { bufferFrames: 256 } } });
  await r.controller.load();
  await r.controller.openControlPanel();
  assert.ok(r.methods.includes('engine.open_control_panel'));
  // The panel closed without a change: nothing.
  r.setStatus(statusOf(ASIO, ASIO));
  assert.deepEqual(r.memory, { [ASIO]: { bufferFrames: 256 } });
  // The host reopened the driver at the panel's size (engine.devices_changed, then engine.status).
  r.setStatus(statusOf(ASIO, ASIO, {}, { bufferFrames: 512 }));
  assert.deepEqual(r.memory, { [ASIO]: { sampleRate: 48000, bufferFrames: 512 } });
  // Only once: a later change is not the panel's.
  r.setStatus(statusOf(ASIO, ASIO, {}, { bufferFrames: 1024 }));
  assert.deepEqual(r.memory[ASIO], { sampleRate: 48000, bufferFrames: 512 });
});

const between = (html: string, from: string, to: string) => html.slice(html.indexOf(from), to ? html.indexOf(to, html.indexOf(from)) : undefined);

test('the footer is setupHTML()\'s: .ff with select.sel, .seg radios, .scale, .big; the project\'s rate marked', async () => {
  const source = fs.readFileSync(MOCKUP, 'utf8');
  const setup = source.slice(source.indexOf('function setupHTML(s)'), source.indexOf('function statusHTML(s)'));
  const r = rig(FAKE_RUNNING());
  await r.controller.load();
  const html = r.html();
  const foot = between(html, 'class="setup-f"', '');
  for (const name of ['ff', 'sel', 'seg', 'scale', 'big']) {
    assert.match(setup, new RegExp(`class="[^"]*\\b${name}\\b`), `the mockup draws .${name}`);
    assert.match(foot, new RegExp(`class="[^"]*\\b${name}\\b`), `the footer has .${name}`);
  }
  // The rate: a list of the device's rates, the project's marked.
  const rate = between(foot, 'data-testid="setup-rate"', 'data-testid="setup-buffer"');
  assert.match(rate, /<select[^>]*class="sel"/);
  assert.deepEqual([...rate.matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1]), ['44.1 kHz', t('setup.projectRate', { khz: '48' }), '96 kHz']);
  assert.match(rate, /<option value="48000" selected="">/);
  assert.ok(rate.includes(t('setup.rateSame')));
  // The buffer: a radio group of the five sizes, each with its round trip, above the scale.
  const buffer = between(foot, 'data-testid="setup-buffer"', 'data-testid="setup-roundtrip"');
  assert.match(buffer, /<span class="seg" role="radiogroup" aria-labelledby="setup-buffer-label">/);
  const radios = [...buffer.matchAll(/<button[^>]*role="radio"[^>]*>(\d+)</g)].map((m) => m[0]);
  assert.deepEqual(radios.map((b) => /aria-checked="true"/.test(b)), [false, false, true, false, false]);
  assert.deepEqual(radios.map((b) => />(\d+)<$/.exec(b)![1]), ['64', '128', '256', '512', '1024']);
  assert.deepEqual(radios.map((b) => /tabindex="(-?\d)"/.exec(b)![1]), ['-1', '-1', '0', '-1', '-1']);
  // The open size is measured, the others are estimates (≈).
  assert.ok(radios[2]!.includes(`title="${t('setup.bufferRadio', { size: '256', ms: '10.7 ms' })}"`), radios[2]);
  assert.ok(radios[0]!.includes(`title="${t('setup.bufferRadio', { size: '64', ms: t('setup.estimate', { ms: '2.7' }) })}"`), radios[0]);
  assert.ok(radios[0]!.includes('aria-label='), 'the round trip is in the accessible name');
  assert.match(buffer, new RegExp(`<div class="scale"><span>${escaped(t('setup.scale.low'))}</span><span>${escaped(t('setup.scale.stable'))}</span></div>`));
  // The round trip: the big figure, not yet the warning colour.
  assert.match(foot, /class="big">10\.7 ms</);
});

test('above 15 ms the round trip turns to the warning colour; a rate other than the project\'s says SIANN converts', async () => {
  const r = rig({ ...FAKE_RUNNING(), status: statusOf('fake', 'fake', {}, { sampleRate: 44100, bufferFrames: 1024 }) });
  await r.controller.load();
  const html = r.html();
  assert.match(html, /class="big warn">46\.4 ms</);
  assert.ok(html.includes(t('setup.rateDiffers', { khz: '48' })));
  assert.match(html, /<option value="44100" selected="">44\.1 kHz</);
  // Only the big figure: the radios' figures carry no warning class.
  assert.equal([...html.matchAll(/warn/g)].length, 1);
});

test('more than six sizes are a list whose options carry the round trip', async () => {
  const exclusive = `${EXCLUSIVE}/Speakers (Realtek)`;
  const r = rig({ devices: runningIn(WINDOWS, exclusive), status: statusOf(exclusive, null, {}, { bufferFrames: 480 }), caps: CONFIG });
  await r.controller.load();
  const buffer = between(r.html(), 'data-testid="setup-buffer"', 'data-testid="setup-roundtrip"');
  assert.doesNotMatch(buffer, /role="radio"/);
  assert.match(buffer, /<select[^>]*class="sel"[^>]*aria-labelledby="setup-buffer-label"/);
  const options = [...buffer.matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.equal(options.length, 9);
  assert.equal(options[7], t('setup.bufferOption', { size: '480', ms: '10.0 ms' }));
  assert.equal(options[6], t('setup.bufferOption', { size: '320', ms: t('setup.estimate', { ms: '3.3' }) }));
  // 480 + 2 x (128 - 480) frames is not positive: the size without a figure.
  assert.equal(options[2], '128');
  assert.match(buffer, /class="scale"/);
});

test('Windows audio: the rate and the size read-only, with who sets them', async () => {
  const r = rig({ devices: runningIn(WINDOWS, SPEAKERS), status: statusOf(SPEAKERS, MIC, {}, { bufferFrames: 480 }), caps: CONFIG, platform: 'win' });
  await r.controller.load();
  const foot = between(r.html(), 'class="setup-f"', '');
  const fixed = [...foot.matchAll(/<select[^>]*class="sel"[^>]*disabled=""[^>]*><option[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(fixed, [t('setup.fixed', { value: '48 kHz', by: t('setup.fixedBy.windows') }), t('setup.fixed', { value: '480', by: t('setup.fixedBy.windows') })]);
  assert.doesNotMatch(foot, /role="radio"|class="scale"/);
});

test('without features.deviceConfig, or while no device runs, rate and buffer are figures', async () => {
  const old = rig({ devices: runningIn(ONLY_FAKE, 'fake'), status: statusOf('fake', 'fake') });
  await old.controller.load();
  assert.doesNotMatch(between(old.html(), 'class="setup-f"', ''), /<select|role="radio"/);
  const none = rig({ devices: ONLY_FAKE, status: NO_DEVICE, caps: CONFIG });
  await none.controller.load();
  assert.equal([...none.html().matchAll(/class="(?:fig|big)">—</g)].length, 3);
});

test('the Control Panel: only with the running entry\'s panel and the engine\'s capability; it sends engine.open_control_panel', async () => {
  const panel = (html: string) => /data-testid="setup-panel"/.test(html);
  const r = rig({ ...ASIO_RUNNING(), platform: 'win' });
  await r.controller.load();
  const html = r.html();
  assert.ok(panel(html));
  // On the device line, after the list and before the state, as the mockup draws it.
  const line = between(html, 'id="setup-output"', 'data-testid="setup-state"');
  assert.match(line, new RegExp(`<button type="button" data-testid="setup-panel">${escaped(t('setup.controlPanel'))}</button>`));
  for (const caps of [CAPS, { ...CONFIG, features: { deviceConfig: true } }, { ...CONFIG, methods: CAPS.methods! }]) {
    const without = rig({ ...ASIO_RUNNING(), caps, platform: 'win' });
    await without.controller.load();
    assert.ok(!panel(without.html()), JSON.stringify(caps));
  }
  const noPanel = rig({ devices: runningIn(WINDOWS, ASIO, { hasControlPanel: false }), status: statusOf(ASIO, ASIO), caps: CONFIG, platform: 'win' });
  await noPanel.controller.load();
  assert.ok(!panel(noPanel.html()));
  const fake = rig({ ...FAKE_RUNNING(), platform: 'win' });
  await fake.controller.load();
  assert.ok(!panel(fake.html()), 'the fake device has none');
  // Pressed: one request, and the panel's values wait for devices_changed.
  const action = panelAction({ platform: 'win', device: r.controller.getSnapshot().devices.find((d) => d.current) ?? null, can: capabilitySelector(CONFIG), controller: r.controller });
  assert.equal(action?.label, 'setup.controlPanel');
  action!.run();
  await r.controller.settled();
  assert.deepEqual(r.methods.filter((m) => m === 'engine.open_control_panel'), ['engine.open_control_panel']);
});

test('macOS: the button is "Audio MIDI Setup…" and calls the shell, with or without an engine panel', async () => {
  let opened = 0;
  const onAudioMidiSetup = () => void (opened += 1);
  const r = rig({ devices: runningIn(MAC, 'CoreAudio/MacBook Pro Speakers'), status: statusOf('CoreAudio/MacBook Pro Speakers', null), caps: CONFIG, platform: 'mac' });
  await r.controller.load();
  assert.match(r.html({ onAudioMidiSetup }), new RegExp(`data-testid="setup-panel">${escaped(t('setup.audioMidiSetup'))}</button>`));
  // A plain browser tab has no shell: no button.
  assert.doesNotMatch(r.html(), /setup-panel/);
  const action = panelAction({ platform: 'mac', device: null, can: capabilitySelector(CAPS), controller: r.controller, onAudioMidiSetup });
  assert.equal(action?.label, 'setup.audioMidiSetup');
  action!.run();
  assert.equal(opened, 1);
  assert.ok(!r.methods.includes('engine.open_control_panel'));
});

test('the arrow keys move the size\'s choice as a radio group does', () => {
  const values = [64, 128, 256, 512, 1024];
  assert.equal(stepValue(values, 256, 'ArrowRight'), 512);
  assert.equal(stepValue(values, 256, 'ArrowDown'), 512);
  assert.equal(stepValue(values, 256, 'ArrowLeft'), 128);
  assert.equal(stepValue(values, 1024, 'ArrowRight'), 64);
  assert.equal(stepValue(values, 64, 'ArrowUp'), 1024);
  assert.equal(stepValue(values, 256, 'Enter'), null);
});

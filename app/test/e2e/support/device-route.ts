// A Windows computer's audio devices over the real engine (m5c-ui-device-choice):
// the fake device is the only one a test engine can open, so the page's session
// socket is routed (Playwright's routeWebSocket) and engine.devices,
// engine.select_device and the device of engine.status are answered here, from
// the list the unit tests use (test/unit/support/devices.ts). Everything else
// goes to the engine and back unchanged. A selection can be held (the opening
// state) or refused. The page is reloaded, since a route applies to sockets
// made after it. Setting `lost` makes engine.status say device_lost, as a
// device unplugged while it ran (m5c-ui-status-first-run); clearing it brings
// the device back. Setting `xruns` makes engine.status report that count in
// place of the engine's own (a loaded computer's engine counts real ones, so
// a test that measures the status bar sets "0", and one that measures the
// dropouts sets a count).
//
// m5c-ui-setup-complete: the running entry carries its kind's details
// (sampleRates, bufferSizes, hasControlPanel: test/unit/support/devices.ts
// DETAILS), a selection's sampleRate and bufferFrames are what engine.status
// then reports (a rate Windows audio sets itself is not asked, as item 44
// says), engine.open_control_panel is answered and counted, and
// engine.capabilities lists it with features.deviceConfig and
// features.deviceControlPanel, as a desktop build on Windows does. A selection
// `refuseValue` matches is refused with device_open_failed and the device that
// ran keeps running, as the host goes back to it after a rate or a size the
// driver does not take (item 44).

import { expect, type Page } from '@playwright/test';

import { DETAILS, statusOf, WINDOWS, type DeviceRow } from '../../unit/support/devices';

interface Selection {
  id: string;
  inputId?: string;
  sampleRate?: number;
  bufferFrames?: number;
}

export interface DeviceRoute {
  // The engine.select_device requests, in order.
  readonly selects: Selection[];
  // The engine.open_control_panel requests.
  panels: number;
  // Ids whose open is refused with device_open_failed.
  readonly refused: Set<string>;
  // A selection this matches is refused, and what ran runs on (the host's return).
  refuseValue: ((selection: Selection) => boolean) | null;
  // Holds the next selection until the returned function is called.
  hold(): () => void;
  // engine.status says device_lost while true.
  lost: boolean;
  // engine.status' xruns, in place of the engine's own; null leaves them.
  xruns: string | null;
}

export async function routeDevices(page: Page, running: { id: string; inputId: string | null }, list: readonly DeviceRow[] = WINDOWS.devices): Promise<DeviceRoute> {
  let current: { id: string; inputId: string | null; sampleRate?: number; bufferFrames?: number } | null = running;
  const typeOf = (id: string) => list.find((d) => d.id === id)?.type ?? '';
  // What engine.status says of the device that runs: the values it was opened with, else 48 kHz and its kind's first size.
  const statusNow = () => {
    if (!current) return null;
    const sizes = DETAILS[typeOf(current.id)]?.bufferSizes ?? null;
    const bufferFrames = current.bufferFrames ?? (sizes && sizes.length === 1 ? sizes[0]! : 256);
    return statusOf(current.id, current.inputId, {}, { sampleRate: current.sampleRate ?? 48000, bufferFrames }).device;
  };
  let gate: Promise<void> | null = null;
  const selects: DeviceRoute['selects'] = [];
  const refused = new Set<string>();
  const route: DeviceRoute = {
    selects,
    panels: 0,
    refused,
    refuseValue: null,
    lost: false,
    xruns: null,
    hold() {
      let open: () => void = () => undefined;
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
  };
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:\d+\/$/, (ws) => {
    const server = ws.connectToServer();
    const statuses = new Set<string>();
    const capabilities = new Set<string>();
    ws.onMessage(async (frame) => {
      const message = JSON.parse(String(frame)) as { requestId?: string; method?: string; params?: Selection };
      const answer = (body: Record<string, unknown>) => ws.send(JSON.stringify({ requestId: message.requestId, ...body }));
      if (message.method === 'engine.devices') {
        const runs = current && !route.lost ? current.id : null;
        answer({ ok: true, result: { devices: list.map((d) => ({ ...d, current: d.id === current?.id, ...(d.id === runs ? DETAILS[d.type] : {}) })) } });
      } else if (message.method === 'engine.open_control_panel') {
        route.panels += 1;
        answer({ ok: true, result: { opened: true } });
      } else if (message.method === 'engine.select_device') {
        const params = message.params!;
        selects.push({ ...params });
        if (gate) await gate;
        if (route.refuseValue?.(params)) {
          answer({ ok: false, error: { code: 'device_open_failed', message: 'the driver does not support this setting' } });
          return;
        }
        if (refused.has(params.id) || refused.has(params.inputId ?? '')) {
          current = null;
          answer({ ok: false, error: { code: 'device_open_failed', message: 'the driver reported that the device is in use' } });
          return;
        }
        // Windows audio converts rates itself: a sampleRate is not asked of it.
        const rate = typeOf(params.id) === 'Windows Audio' ? undefined : params.sampleRate;
        current = { id: params.id, inputId: params.inputId ?? null, ...(rate !== undefined ? { sampleRate: rate } : {}), ...(params.bufferFrames !== undefined ? { bufferFrames: params.bufferFrames } : {}) };
        route.lost = false;
        answer({ ok: true, result: statusNow() });
      } else {
        if (message.method === 'engine.status' && message.requestId) statuses.add(message.requestId);
        if (message.method === 'engine.capabilities' && message.requestId) capabilities.add(message.requestId);
        server.send(frame);
      }
    });
    server.onMessage((frame) => {
      const message = JSON.parse(String(frame)) as { requestId?: string; result?: Record<string, unknown> };
      if (message.requestId && capabilities.delete(message.requestId) && message.result) {
        const result = message.result as { methods?: string[]; features?: Record<string, unknown> };
        const methods = [...new Set([...(result.methods ?? []), 'engine.open_control_panel'])];
        return ws.send(JSON.stringify({ ...message, result: { ...result, methods, features: { ...result.features, deviceConfig: true, deviceControlPanel: true } } }));
      }
      if (!message.requestId || !statuses.delete(message.requestId) || !message.result) return ws.send(frame);
      const device = current && !route.lost ? statusNow() : null;
      const deviceError = device ? null : route.lost ? { code: 'device_lost', message: 'the device was disconnected' } : { code: 'device_open_failed', message: 'held' };
      ws.send(JSON.stringify({ ...message, result: { ...message.result, device, deviceError, ...(route.xruns !== null ? { xruns: route.xruns } : {}) } }));
    });
  });
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  return route;
}

// A Windows computer's audio devices over the real engine (m5c-ui-device-choice):
// the fake device is the only one a test engine can open, so the page's session
// socket is routed (Playwright's routeWebSocket) and engine.devices,
// engine.select_device and the device of engine.status are answered here, from
// the list the unit tests use (test/unit/support/devices.ts). Everything else
// goes to the engine and back unchanged. A selection can be held (the opening
// state) or refused. The page is reloaded, since a route applies to sockets
// made after it. Setting `lost` makes engine.status say device_lost, as a
// device unplugged while it ran (m5c-ui-status-first-run); clearing it brings
// the device back.

import { expect, type Page } from '@playwright/test';

import { statusOf, WINDOWS, type DeviceRow } from '../../unit/support/devices';

export interface DeviceRoute {
  // The engine.select_device requests, in order.
  readonly selects: Array<{ id: string; inputId?: string }>;
  // Ids whose open is refused with device_open_failed.
  readonly refused: Set<string>;
  // Holds the next selection until the returned function is called.
  hold(): () => void;
  // engine.status says device_lost while true.
  lost: boolean;
}

export async function routeDevices(page: Page, running: { id: string; inputId: string | null }, list: readonly DeviceRow[] = WINDOWS.devices): Promise<DeviceRoute> {
  let current: { id: string; inputId: string | null } | null = running;
  let gate: Promise<void> | null = null;
  const selects: DeviceRoute['selects'] = [];
  const refused = new Set<string>();
  const route: DeviceRoute = {
    selects,
    refused,
    lost: false,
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
    ws.onMessage(async (frame) => {
      const message = JSON.parse(String(frame)) as { requestId?: string; method?: string; params?: { id: string; inputId?: string } };
      const answer = (body: Record<string, unknown>) => ws.send(JSON.stringify({ requestId: message.requestId, ...body }));
      if (message.method === 'engine.devices') {
        answer({ ok: true, result: { devices: list.map((d) => ({ ...d, current: d.id === current?.id })) } });
      } else if (message.method === 'engine.select_device') {
        const params = message.params!;
        selects.push({ ...params });
        if (gate) await gate;
        if (refused.has(params.id) || refused.has(params.inputId ?? '')) {
          current = null;
          answer({ ok: false, error: { code: 'device_open_failed', message: 'the driver reported that the device is in use' } });
          return;
        }
        current = { id: params.id, inputId: params.inputId ?? null };
        route.lost = false;
        answer({ ok: true, result: statusOf(current.id, current.inputId).device });
      } else {
        if (message.method === 'engine.status' && message.requestId) statuses.add(message.requestId);
        server.send(frame);
      }
    });
    server.onMessage((frame) => {
      const message = JSON.parse(String(frame)) as { requestId?: string; result?: Record<string, unknown> };
      if (!message.requestId || !statuses.delete(message.requestId) || !message.result) return ws.send(frame);
      const device = current && !route.lost ? statusOf(current.id, current.inputId).device : null;
      const deviceError = device ? null : route.lost ? { code: 'device_lost', message: 'the device was disconnected' } : { code: 'device_open_failed', message: 'held' };
      ws.send(JSON.stringify({ ...message, result: { ...message.result, device, deviceError } }));
    });
  });
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  return route;
}

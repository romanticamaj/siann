// The automation controller for the zones (m6a-ui-automation): the track
// headers, the strips and the Inspector read R and W through it. Null where
// the app has none (a test that renders a zone alone): no automation control
// is rendered then and each box stays empty, as on an engine without
// features.automationLanes (UI redesign 3.0).

import { createContext, useContext, useSyncExternalStore } from 'react';

import type { AutomationController } from '../model/automation-control';

export const AutomationContext = createContext<AutomationController | null>(null);

export function useAutomationHost(): AutomationController | null {
  return useContext(AutomationContext);
}

// A value of the controller, re-read whenever the document, the arm state or
// the write choice changes; a primitive, so an unchanged value commits nothing.
export function useAutomationValue<T extends string | number | boolean>(host: AutomationController, read: (controller: AutomationController) => T): T {
  return useSyncExternalStore(
    (listener) => host.subscribe(listener),
    () => read(host),
    () => read(host),
  );
}

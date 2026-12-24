// What the names, pairs and levels of m5c-ui-io-names share (UI redesign
// 11.1, "Names, pairs and levels"): the names store, the counted level asker,
// the main pair keeper and the engine for Test. App.tsx provides it; a test
// render without it shows the numbered default names, no levels and no Test.

import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

import type { InputLevels } from '../model/input-levels';
import type { IoNamesStore, IoView } from '../model/io-names-store';
import type { PortNaming } from '../model/io-names';
import type { MainOutputKeeper } from '../model/main-output';

export interface IoHost {
  readonly names: IoNamesStore;
  readonly levels: InputLevels;
  readonly main: MainOutputKeeper;
  // engine.test_tone and its kin (Studio Setup's Test).
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  // The open input device's name (the input menu's header), null with none.
  deviceName(): string | null;
}

export const IoContext = createContext<IoHost | null>(null);

const NO_VIEW: IoView = Object.freeze({ loaded: true, inputId: null, outputId: null, inputCount: null, outputCount: null, inputNames: null, outputNames: null });
const none = () => () => undefined;

export function useIoView(): IoView {
  const io = useContext(IoContext);
  return useSyncExternalStore(io ? io.names.subscribe : none, io ? io.names.getSnapshot : () => NO_VIEW, io ? io.names.getSnapshot : () => NO_VIEW);
}

// The naming of the open input of `open` channels: the store's when it
// describes that input, else the numbered defaults.
export function useNaming(open: number | null): PortNaming {
  const view = useIoView();
  if (open === null || view.inputCount !== open) return { open, driver: null };
  return { open, driver: view.inputNames, side: view.inputs };
}

// Holds the input levels while `shown` (an open menu, Studio Setup's input rows, the input card).
export function useLevelsWhile(shown: boolean): void {
  const io = useContext(IoContext);
  useEffect(() => (shown && io ? io.levels.hold() : undefined), [shown, io]);
}

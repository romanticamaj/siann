// The engine's restart state and Retry over IPC (m5c-ui-feedback-window;
// architecture spec, "Process model"): `siann:engine:state` answers the
// window's own page with the supervisor's state, `siann:engine:retry` asks it
// to launch now. Another sender gets nothing and restarts nothing.

import type { EngineState } from './supervisor';

export interface EngineIpcOptions {
  readonly fromApp: (event: unknown) => boolean;
  readonly supervisor: { state(): EngineState | null; retryNow(): void };
}

export function engineIpcHandlers({ fromApp, supervisor }: EngineIpcOptions) {
  return {
    state(event: unknown): EngineState | null {
      return fromApp(event) ? supervisor.state() : null;
    },
    retry(event: unknown): void {
      if (fromApp(event)) supervisor.retryNow();
    },
  };
}

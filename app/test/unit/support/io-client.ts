// A client for the io models' tests (m5c-ui-io-names): requests recorded with
// their answers, a state whose connection count and capabilities a test
// changes, and its listeners called on each change.

import type { Capabilities } from '../../../src/renderer/model/capabilities';

export interface Sent {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export class IoClient {
  readonly sent: Sent[] = [];
  readonly #listeners = new Set<() => void>();
  state: { status: string; connections: number; capabilities: Capabilities | null };
  // The answer to a method: a value, or an Error to refuse it.
  answers: Record<string, unknown> = {};

  constructor(capabilities: Capabilities | null, connected = true) {
    this.state = { status: connected ? 'connected' : 'disconnected', connections: connected ? 1 : 0, capabilities };
  }

  request = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    this.sent.push({ method, params });
    const answer = this.answers[method];
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  };

  getState = () => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  set(change: Partial<IoClient['state']>): void {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  reconnect(): void {
    this.set({ status: 'disconnected' });
    this.set({ status: 'connected', connections: this.state.connections + 1 });
  }

  of(method: string): Sent[] {
    return this.sent.filter((s) => s.method === method);
  }
}

export const IO_CAPS: Capabilities = {
  methods: ['engine.capabilities', 'engine.status', 'engine.devices', 'engine.select_device', 'engine.set_main_output', 'engine.test_tone', 'engine.input_meters'],
  features: { mainOutput: true, testTone: true, inputMeters: true },
};

export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

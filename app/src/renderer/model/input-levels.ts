// Levels without arming (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
// levels", levels only while shown; architecture spec, "Frontend";
// protocol-engine-v0.md, engine.input_meters): the one counted asker. Studio
// Setup's input rows, an open input menu and the record-path input card each
// hold() it while they show; engine.input_meters {enabled: true} goes with
// the first holder and {enabled: false} with the last release. The engine
// counts per connection, so a reconnect while one still holds it asks again.
// Nothing is sent to an engine without the method and features.inputMeters; a
// refusal is swallowed (the bars stay idle).

import { capabilitySelector, type Capabilities } from './capabilities';

export interface InputLevelsClient {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  getState(): { readonly status: string; readonly connections: number; readonly capabilities: Capabilities | null };
  subscribe(listener: () => void): () => void;
}

// The meters of an input port's level: engine.input_meters publishes
// device_input:<n> as one mono entry per channel, so a stereo port's second
// bar reads its second channel's entry (pair), never its first one twice.
export function inputLevelRefs(first: number, channels: number): { readonly meter: string; readonly pair: string | null } {
  return { meter: `device_input:${first}`, pair: channels === 2 ? `device_input:${first + 1}` : null };
}

export function inputLevelsAvailable(capabilities: Capabilities | null): boolean {
  const can = capabilitySelector(capabilities);
  return can.has('engine.input_meters') && can.feature('inputMeters');
}

export class InputLevels {
  readonly #client: InputLevelsClient;
  #holders = 0;
  // The connection the engine was asked on (its count), null when not asked.
  #askedOn: number | null = null;

  constructor(options: { readonly client: InputLevelsClient }) {
    this.#client = options.client;
    this.#client.subscribe(() => this.#follow());
  }

  held(): boolean {
    return this.#holders > 0;
  }

  // Holds the levels while something shows them; the returned release counts once.
  hold(): () => void {
    this.#holders += 1;
    this.#follow();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#holders -= 1;
      this.#follow();
    };
  }

  #follow(): void {
    const state = this.#client.getState();
    const connected = state.status === 'connected';
    if (this.#holders > 0) {
      if (!connected || this.#askedOn === state.connections || !inputLevelsAvailable(state.capabilities)) return;
      this.#askedOn = state.connections;
      this.#send(true);
    } else if (this.#askedOn !== null) {
      const same = connected && this.#askedOn === state.connections;
      this.#askedOn = null;
      if (same) this.#send(false);
    }
  }

  #send(enabled: boolean): void {
    void this.#client.request('engine.input_meters', { enabled }).catch(() => undefined);
  }
}

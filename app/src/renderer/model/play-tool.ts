// The Play tool (m6a-ui-tools; UI redesign spec 3.2, "The Play tool"): a
// press on a clip plays from the frame under the pointer (transport.locate
// there, then transport.play), and the release, a cancelled pointer or the
// window losing focus sends transport.stop and then transport.locate back to
// where the project cursor was before the press. A press on empty space (no
// frame), without a device, while playing or recording, or while the previous
// press has not finished sends nothing. Each call waits for the one before
// it, so the engine sees them in order. Framework-free; the transport is the
// session client's methods (Timeline.tsx).

export interface PlayToolTransport {
  locate(frames: string): Promise<unknown>;
  play(): Promise<unknown>;
  stop(): Promise<unknown>;
  // The project cursor now (frames, a decimal string), or null without a playhead.
  cursor(): string | null;
  // The realtime playing flag.
  playing(): boolean;
  // A take is being recorded.
  recording?(): boolean;
  // A device runs and the engine lists transport.play, transport.stop and transport.locate.
  available(): boolean;
}

export class PlayToolController {
  readonly #transport: PlayToolTransport;
  // The press being played: where the cursor was, and the chain of its calls.
  #held: { readonly previous: string | null; readonly started: Promise<void> } | null = null;
  // A release still finishing: no press until it has.
  #finishing: Promise<void> | null = null;

  constructor(transport: PlayToolTransport) {
    this.#transport = transport;
  }

  // Whether a press is being played.
  active(): boolean {
    return this.#held !== null;
  }

  // A press at `frame` (null: no clip under the pointer). True when it plays.
  press(frame: bigint | null): boolean {
    if (frame === null || this.#held || this.#finishing) return false;
    const transport = this.#transport;
    if (!transport.available() || transport.playing() || transport.recording?.() === true) return false;
    const previous = transport.cursor();
    const at = (frame < 0n ? 0n : frame).toString();
    const started = (async () => {
      try {
        await transport.locate(at);
        await transport.play();
      } catch {
        // a refusal is the transport's toast; the release still stops
      }
    })();
    this.#held = { previous, started };
    return true;
  }

  // The release (also a cancelled pointer and the window losing focus):
  // stop, then the cursor back. Nothing when no press is held.
  release(): Promise<void> {
    const held = this.#held;
    if (!held) return this.#finishing ?? Promise.resolve();
    this.#held = null;
    const transport = this.#transport;
    const finishing = (async () => {
      await held.started;
      try {
        await transport.stop();
        if (held.previous !== null) await transport.locate(held.previous);
      } catch {
        // as above
      }
    })();
    this.#finishing = finishing;
    void finishing.finally(() => {
      if (this.#finishing === finishing) this.#finishing = null;
    });
    return finishing;
  }
}

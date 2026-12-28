// Reset when playback starts (m5c-ui-media-meter; UI redesign 11.1, "The
// Meter tab"): on the transport's stopped-to-playing edge, with the option
// on and meter.reset_loudness listed, the integrated loudness is reset
// (meter.reset_loudness) and the peaks are cleared, client-side. Being
// playing when the watch starts, or turning the option on while playing, is
// no edge.

export interface ResetOnPlayOptions {
  readonly source: { subscribe(listener: () => void): () => void; playing(): boolean };
  readonly enabled: () => boolean;
  readonly listed: () => boolean;
  readonly resetLoudness: () => void;
  readonly clearPeaks: () => void;
}

export function watchResetOnPlay(options: ResetOnPlayOptions): () => void {
  let was = options.source.playing();
  return options.source.subscribe(() => {
    const now = options.source.playing();
    const edge = now && !was;
    was = now;
    if (!edge || !options.enabled() || !options.listed()) return;
    options.resetLoudness();
    options.clearPeaks();
  });
}

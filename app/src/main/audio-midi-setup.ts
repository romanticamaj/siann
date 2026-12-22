// Audio MIDI Setup (m5c-ui-setup-complete; UI redesign 11.1; architecture
// spec, "Frontend"). CoreAudio has no control panel the engine shows, so on
// macOS Studio Setup's button asks the shell to open the system's Audio MIDI
// Setup, by its bundle id. Pure over an injected platform and opener; the
// handler answers only the window's own page (main.ts fromApp), as the
// microphone's do, and opens nothing off macOS.

export const AUDIO_MIDI_SETUP_BUNDLE = 'com.apple.audio.AudioMIDISetup';

export interface AudioMidiSetupDeps {
  readonly platform: NodeJS.Platform;
  // Opens the application of a bundle id (`open -b <id>`).
  readonly open: (bundle: string) => Promise<void>;
}

// The IPC handler; `trusted` is the sender check. Resolves to whether it opened.
export function audioMidiSetupHandler(deps: AudioMidiSetupDeps, trusted: (event: unknown) => boolean): (event: unknown) => Promise<boolean> {
  return async (event) => {
    if (!trusted(event) || deps.platform !== 'darwin') return false;
    try {
      await deps.open(AUDIO_MIDI_SETUP_BUNDLE);
      return true;
    } catch {
      return false;
    }
  };
}

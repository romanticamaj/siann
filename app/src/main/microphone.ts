// The microphone permission (m5c-ui-status-first-run; architecture spec,
// "Process model", Permissions). macOS asks the user once whether SIANN may
// use the microphone, with the bundle's usage text
// (mac.extendInfo.NSMicrophoneUsageDescription in electron-builder.json), and
// a refusal silences every input until it is turned on in System Settings.
// The shell reads and asks through Electron's systemPreferences, and opens the
// Privacy pane for the renderer; Windows and Linux have no such permission, so
// the answer there is granted without asking. Pure over an injected
// systemPreferences, shell and platform; every handler answers only the
// window's own page (main.ts fromApp), as the other handlers do.

export type MicrophoneStatus = 'granted' | 'denied' | 'restricted' | 'not-determined';

// The microphone's pane of System Settings › Privacy & Security.
export const MICROPHONE_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

export interface MicrophoneDeps {
  readonly platform: NodeJS.Platform;
  readonly systemPreferences: {
    getMediaAccessStatus(type: 'microphone'): string;
    askForMediaAccess(type: 'microphone'): Promise<boolean>;
  };
  readonly shell: { openExternal(url: string): Promise<void> };
}

const KNOWN: readonly MicrophoneStatus[] = ['granted', 'denied', 'restricted', 'not-determined'];

export function microphoneStatus(deps: MicrophoneDeps): MicrophoneStatus {
  if (deps.platform !== 'darwin') return 'granted';
  const status = deps.systemPreferences.getMediaAccessStatus('microphone');
  return (KNOWN as readonly string[]).includes(status) ? (status as MicrophoneStatus) : 'not-determined';
}

export interface MicrophoneHandlers {
  status(event: unknown): MicrophoneStatus | null;
  ask(event: unknown): Promise<MicrophoneStatus | null>;
  openSettings(event: unknown): Promise<void>;
}

// The IPC handlers; `trusted` is the sender check.
export function microphoneHandlers(deps: MicrophoneDeps, trusted: (event: unknown) => boolean): MicrophoneHandlers {
  // macOS asks once per run at most; the system remembers the answer.
  let asking: Promise<MicrophoneStatus> | null = null;
  return {
    status: (event) => (trusted(event) ? microphoneStatus(deps) : null),
    async ask(event) {
      if (!trusted(event)) return null;
      const now = microphoneStatus(deps);
      if (now !== 'not-determined') return now;
      asking ??= deps.systemPreferences
        .askForMediaAccess('microphone')
        .catch(() => false)
        .then(() => {
          const after = microphoneStatus(deps);
          return after === 'not-determined' ? 'denied' : after;
        });
      return asking;
    },
    async openSettings(event) {
      if (!trusted(event) || deps.platform !== 'darwin') return;
      await deps.shell.openExternal(MICROPHONE_SETTINGS_URL).catch(() => undefined);
    },
  };
}

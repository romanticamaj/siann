// The one Electron launcher of the e2e specs (m5-ui-i18n): it pins the system
// language the renderer sees, so a spec that reads English text passes on a
// machine whose OS is in Chinese. Two levers, both given:
//
// - Chromium's --lang=<tag>, which sets the app locale (and navigator.language)
//   on Windows and Linux; macOS ignores it and reports the OS languages.
// - SIANN_TEST_LANGS, which main.ts honours under SIANN_SHELL_TEST=1 only: the
//   preload hands it to the renderer as window.siannTest.languages, and
//   locale detection reads that before navigator.languages. This is what makes
//   the pin hold on every OS. A spec that tests detection itself passes
//   `hook: false`: only --lang is given, and the renderer reads
//   navigator.languages as it does outside the tests (Windows and Linux only).
//
// The window's viewport is pinned to 1440x900 (the redesign's reference size,
// m5-ui-shell) once the first window is up: Windows clamps a window to the
// screen's work area, and a CI runner's screen is smaller than that, which
// would turn the right zone into a closed drawer (UI redesign spec 2.4).
// `viewport: null` keeps the window as the shell made it.
//
// SIANN_E2E_DEVICE_SCALE=<factor> launches with Chromium's
// --force-device-scale-factor, to run the specs at a display scale other than
// the machine's (canvas backing stores are CSS px x devicePixelRatio).
//
// The kept audio device (m5c-ui-device-choice): a test engine runs on the fake
// device, and a first start would open its input (a loopback of the outputs)
// in every spec. So an app launched on the fake device whose user data holds no
// <userData>/audio-device.json gets one that keeps "fake" without an input;
// `audio` gives another choice, null none (the first start). A spec that needs
// the input from the start passes FAKE_INPUT: an engine.select_device of its own
// right after the launch races the window's, which selects the kept choice.
//
// Closing while recording (m5c-ui-feedback-window): the window holds its close
// and asks Stop and close or Keep recording, as long as the question is up. A
// spec that ends while a take runs would wait forever in app.close(), so the
// launcher's close answers Stop and close when the question shows, and does
// nothing more when the window closes first.
//
// Specs pass their own args (the main script included) and env as before.

import { _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface AudioChoice {
  readonly output: string;
  readonly input: string | null;
  // The remembered rate and buffer size per device (m5c-ui-setup-complete).
  readonly settings?: Readonly<Record<string, { readonly sampleRate?: number; readonly bufferFrames?: number }>>;
}

// The fake device with its input (a loopback of its outputs).
export const FAKE_INPUT: AudioChoice = { output: 'fake', input: 'fake' };

export function audioChoicePath(userData: string): string {
  return path.join(userData, 'audio-device.json');
}

function seedAudioChoice(env: Record<string, string>, audio: AudioChoice | null | undefined): void {
  const userData = env.SIANN_USER_DATA;
  if (!userData || audio === null || !/\bfake\b/.test(env.SIANN_ENGINE_TEST_ARGS ?? '')) return;
  const file = audioChoicePath(userData);
  if (audio === undefined && fs.existsSync(file)) return;
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 'siann.audio-device.v1', ...(audio ?? { output: 'fake', input: null }) }));
}

export const DEFAULT_LANGUAGES: readonly string[] = ['en-US'];
export const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;

export interface LaunchOptions {
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  // The system languages to report, first one decides (default en-US).
  readonly languages?: readonly string[];
  // false: report the languages through --lang alone, without SIANN_TEST_LANGS
  // (default true).
  readonly hook?: boolean;
  // The first window's viewport (default DEFAULT_VIEWPORT); null leaves it alone.
  readonly viewport?: { readonly width: number; readonly height: number } | null;
  // A packaged app's executable (packaged.spec.ts) instead of the electron
  // binary from node_modules; `args` then holds no main script.
  readonly executablePath?: string;
  // The kept audio device (above): undefined the specs' default, null none.
  readonly audio?: AudioChoice | null;
}

export async function launchElectron(options: LaunchOptions): Promise<ElectronApplication> {
  const languages = options.languages ?? DEFAULT_LANGUAGES;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.env ?? process.env)) if (value !== undefined) env[key] = value;
  if (options.hook === false) delete env.SIANN_TEST_LANGS;
  else env.SIANN_TEST_LANGS = languages.join(',');
  seedAudioChoice(env, options.audio);
  const factor = process.env.SIANN_E2E_DEVICE_SCALE;
  const scale = factor ? [`--force-device-scale-factor=${factor}`] : [];
  const app = await electron.launch({
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    args: [`--lang=${languages[0] ?? 'en-US'}`, ...scale, ...options.args],
    cwd: options.cwd,
    env,
  });
  const close = app.close.bind(app);
  app.close = async () => {
    const page = app.windows()[0];
    const closing = close();
    if (page && !page.isClosed()) {
      const answered = page.getByTestId('leave-dialog-stop').click({ timeout: 15_000 }).catch(() => undefined);
      await Promise.race([closing, answered]);
    }
    await closing;
  };
  const viewport = options.viewport === undefined ? DEFAULT_VIEWPORT : options.viewport;
  if (viewport) {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
  }
  return app;
}

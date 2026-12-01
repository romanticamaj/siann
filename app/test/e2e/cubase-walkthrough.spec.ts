// The Cubase user's walkthrough (m5b-cubase-walkthrough; UI redesign spec,
// "Usable release", criteria B to G; UR-12; 10.11, 27): one session per
// locale, driven by key presses and pointer gestures (support/walkthrough.ts),
// on the paced fake device whose outputs loop back to its inputs, the
// document asserted after every step through a second client that only reads.
//
// One serial describe per locale (en-US, zh-TW, zh-CN), one test per
// criterion on the same app and session: a failed criterion names itself and
// the rest of that locale is skipped. Controls are found by test id, role and
// data attributes, never by text (test/walkthrough-guard.test.js).
//
// Dev mode: SIANN_ENGINE_EXE and dist/src/main/main.js (the electron project,
// the app CI job on the three OSes). Packaged mode: SIANN_PACKAGED_EXE names a
// packaged or installed SIANN.exe, which starts its own engine (the packaged
// project, the package CI job and check-all's package step). Both need
// SIANN_TEST_PLUGIN_CLAP (criterion E inserts it): unset, the spec fails.

import { test } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { testPlugin, Walkthrough } from './support/walkthrough';

const LOCALES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['en', ['en-US']],
  ['zh-Hant', ['zh-TW']],
  ['zh-Hans', ['zh-CN']],
];

for (const [locale, languages] of LOCALES) {
  test.describe.serial(`Cubase walkthrough (${locale})`, () => {
    let scratch = '';
    let walk: Walkthrough;

    test.beforeAll(async () => {
      testPlugin();
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), `siann-walk-${locale}-`));
      walk = new Walkthrough({ scratch, languages });
      await walk.launch();
    });

    test.afterAll(async () => {
      await walk?.quit();
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    });

    test('B: project, import, save and reopen', async () => {
      test.setTimeout(120_000);
      await walk.b();
    });

    test('C: ruler, snap, zoom, edits, undo and redo, markers and cycle', async () => {
      test.setTimeout(180_000);
      await walk.c();
    });

    test('D: transport keys, cycle, metronome, count-in and record', async () => {
      test.setTimeout(120_000);
      await walk.d();
    });

    test('E: faders, pan, mute, solo, meters, insert, send, bus and master', async () => {
      test.setTimeout(120_000);
      await walk.e();
    });

    test('F: input, arm, monitor and record into a clip', async () => {
      test.setTimeout(120_000);
      await walk.f();
    });

    test('G: plan ghosts, audition, partial approval, merge and reject', async () => {
      test.setTimeout(120_000);
      await walk.g();
    });
  });
}

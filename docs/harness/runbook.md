# Milestone runbook

How to run one milestone of the native engine with the harness. One milestone per run; check the result before starting the next.

## Pieces

| Piece | Path | Role |
|---|---|---|
| Manifests | `.claude/milestones/<M>.json` | Features, waves, acceptance, exit criteria, human gates |
| Workflow | `.claude/workflows/siann-milestone.js` | Preflight → Plan (Fable spec check) → Build (Opus TDD + verifier + Fable spec review, fix loop) → Land → Exit |
| Agent rules | `docs/harness/agent-rules.md` | What every subagent must follow |
| Session handoff | `docs/harness/handoff.md` | Where the last session stopped, what is next, what waits on the maintainer |
| Local checks | `scripts/check-all.js` | One command for Node, native, desktop, headless (Linux, or WSL on Windows), app (Electron shell) and GCC checks; `--changed` runs what the branch's paths need, `--all` everything |
| Manifest tests | `test/milestones.test.js` | Keeps manifests and the workflow consistent |

## Checks: local, Mac and CI

| When | Command |
|---|---|
| Before every push (agents and you) | `node scripts/check-all.js --changed` |
| Milestone exit, or when the maintainer asks | `node scripts/check-all.js --all` |
| Which steps a branch needs, without running them | `node scripts/check-all.js --changed --plan` |

The path-to-step table is in `docs/harness/agent-rules.md` ("Checks") and in `stepsForPath` in `scripts/check-all.js`.

### UI fidelity gate

The UI is ported from the mockup, component by component, and compared with it (`docs/harness/agent-rules.md`, "UI fidelity"; UI redesign spec, section 10). The component port is finished for M5's parts (`m5-ui-port-cleanup`): the app links the mockup's stylesheets and then `shell.css`, which holds only what the mockup does not draw, and `app/test/fidelity/debt.json` is empty and stays empty (`test/ui-tokens.test.js` requires it). Three layers; only the first blocks, and the other two are a report (decided by the maintainer, 2026-11-17):

| Layer | Command | Needs |
|---|---|---|
| Tokens, shared stylesheets, the manifest | `node --test test/ui-tokens.test.js test/mockup-fidelity.test.js` (part of `npm test`) | Node only |
| Geometry, computed styles, pixels | `cd app && SIANN_FIDELITY=1 SIANN_FIDELITY_OUT=<dir> npx playwright test --project fidelity` | The app built (`npm run build`), `SIANN_ENGINE_EXE`, `SIANN_CLI_EXE`, Playwright's Chromium |
| The mockup against itself, before and after | `node scripts/fidelity-mockup-compare.js [--twice] [--base <ref>] [--base-from <dir>]` | The app built (for `compareMockupMeasurements`), Playwright's Chromium; no engine, no Electron |

`node scripts/check-all.js --only app` (and `--changed` when `app/` or the mockup's directory changed) runs the second after the app's own tests and prints where the report is: `app/test-results/fidelity/report.md`, with `report.json` and per region the mockup's, the app's and the diff PNG, for `en` and `zh-TW`. CI's app job runs it on Windows and Linux and uploads the directory as the artifact `fidelity-<os>`.

- The run forces device scale factor 1 (this PC runs at 150 %; the gate does not care). It needs no network: the mockup loads the app's stylesheets and fonts from the checkout.
- **A report, never a gate** (decided by the maintainer, 2026-11-17; UI redesign 10.9). The run never fails check-all or CI: check-all prints where the report is and notes a run that did not pass, and CI's step is `continue-on-error` and uploads `fidelity-<os>`. No gate in `app/test/fidelity/manifest.json` is `enforce`: a gate is `pending` (not built, skipped) or `report` (measured), and `test/mockup-fidelity.test.js` fails on any other mode. What blocks is the first row of the table above. For review, a UI pull request attaches side-by-side screenshots of the app and the mockup for the states it changes: the run writes them per locale as `<out>/<locale>/<region>.app.png` and `<region>.mockup.png` (and `app.png` and `mockup.png` for the whole window); the maintainer reviews by eye.
- Reading the report: start with "Computed-style differences, by how many parts show them" (one line there is often one fix), then "Parts, by visual impact". A part listed as pending was skipped on purpose: it is absent in the app and its space is empty (agent-rules, "UI fidelity"). No part is unowned since 2026-11-15.
- A change that must not move anything the mockup draws (the shared stylesheets' or the mockup script's literals becoming tokens, `m5-ui-tokens-spacing`) is proven with `scripts/fidelity-mockup-compare.js`: it checks the base commit (default: the merge-base with `origin/main`) out with `git worktree add --detach`, measures the mockup there and in this checkout with the gate's own collector (`mockup-fidelity.spec.ts` under `SIANN_FIDELITY_MOCKUP_ONLY=1` and `SIANN_FIDELITY_MOCKUP_ROOT=<checkout>`), compares every part's box, computed styles, the canvas masks and the window's and each region's image with no tolerance, writes `compare.md` and `compare.json` to `<temp>/siann-fidelity-mockup/` (or `--out`, never under `app/test-results`, which Playwright empties on every run) and exits 1 on any difference. `--twice` measures the base twice first (the measurement is deterministic); `--base-from <dir>` reuses the base a previous run wrote, for quick reruns while working.
- After changing `app/renderer/tokens.css`, run `node scripts/gen-ui-tokens.js` (the mirror for canvas code). Changing the tokens, `app/renderer/ui`, the mockup or the manifest's rules needs the maintainer.
- The baseline of 2026-11-14 (before any alignment work) is in `D:\siann-ui-proposal\fidelity\baseline\` on this PC.
- Retaking the mockup's PNGs (only when the maintainer has asked for a change of the mockup): a gate run writes the mockup's own screenshot per locale, `<out>/en/mockup.png` and `<out>/zh-TW/mockup.png`, at 1440x900 and scale 1 with the bundled fonts; those two files are `mockup.png` and `mockup-zh-TW.png` (checked pixel for pixel against the committed ones on 2026-11-15). Prove what moved by measuring the mockup before and after: every part's box and styles, and the pixels that differ. The repository holds no `@2x` copies; the ones of 2026-11-15 are in `D:\siann-ui-proposal\fidelity\2026-11-15-mockup\` on this PC, with the measurements before and after and the measuring scripts.
- The device and the build in the status bar are the mockup's in a gate run only: the spec hands the manifest's `environment` to the shell (`SIANN_FIDELITY_ENVIRONMENT`, read under `SIANN_SHELL_TEST=1` alone, since `m5-ui-alignment-chrome`).

### Local caches

`check-all` sets up two caches under one root outside every worktree: `SIANN_CACHE_DIR`, by default `<drive>:\siann-cache` on the repository's drive on Windows (`D:\siann-cache` here) and `~/.cache/siann` elsewhere.

- **Compiler cache.** `native/cmake/SiannCompilerCache.cmake` uses sccache (else ccache) as the compiler launcher when it finds one: `SIANN_SCCACHE`, then `PATH`, then winget's install folder. On Windows, `winget install Mozilla.sccache`. With MSVC it switches debug info to `/Z7` (`CMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded`), as sccache cannot cache `/Zi`. `check-all` points `SCCACHE_DIR` at `<root>\sccache` with a 20 GB limit; both only take effect when the sccache server starts, so run `sccache --stop-server` once after changing them. `sccache --show-stats` shows the hit rate. `SIANN_NO_COMPILER_CACHE=1` turns the cache off at the next configure. With MSVC each build directory has its own sccache entries, so a new worktree compiles everything once: a shared hit would give Ninja the header paths of another worktree, and a header changed here would rebuild nothing (found 2026-12-20, when it crashed the engine's tests). **Non-English Visual Studio:** Ninja tracks headers through cl's localized `/showIncludes` prefix, which sccache mangles when it is not ASCII; the configure then warns and builds without sccache rather than miss header changes. Install the English language pack (Visual Studio Installer → Modify → Language packs → English); `check-all` sets `VSLANG=1033`, and a fresh build directory picks sccache up.
- **Third-party sources.** `native/cmake/SiannDependencyCache.cmake` fetches JUCE, Catch2, dr_libs, r8brain, IXWebSocket and CLAP once into `<root>\fetchcontent\<name>-<hash of the pin>`; every build tree builds its own copy from there. A lock per dependency makes concurrent configures in several worktrees safe. Delete a directory to refetch it. Plain `cmake --preset` uses the cache too when `SIANN_DEPS_CACHE_DIR` is set in the environment.
- **WSL g++.** The gcc step runs its files in parallel, and through ccache when WSL has it (`sudo apt install ccache` in WSL; nothing installs it for you).
- **The headless host (m7-headless-host).** `node scripts/check-all.js --only headless` configures, builds and tests the `headless` preset (ALSA, JACK, ALSA sequencer MIDI, LV2 through lilv; no JUCE, no X11). On Linux it runs `cmake --preset headless`, `cmake --build --preset headless` and `ctest --preset headless` (needs `libasound2-dev`, `ninja-build`; `jackd2` for the JACK tests). On Windows it runs the same in WSL's Ubuntu once `sudo apt install cmake ninja-build g++ libasound2-dev jackd2` has run there, with the build tree in `~/.cache/siann/build/headless-<worktree>` and the dependency sources in `~/.cache/siann/fetchcontent` inside WSL (a build on `/mnt/d` is several times slower); without WSL it reports skipped and says what to install. By hand in WSL: `cd /mnt/d/projects/siann/native && cmake --preset headless -B ~/siann-build/headless && cmake --build ~/siann-build/headless && ctest --test-dir ~/siann-build/headless --output-on-failure`.
- **Long paths.** Worktrees under `.claude\worktrees` push Git checkouts past `MAX_PATH`. The shared source cache keeps dependency checkouts on a short path, and dr_libs is fetched without its test submodule. Also run `git config --global core.longpaths true` once on Windows.

### The Windows installer

`node scripts/check-all.js --only package` builds and checks the unsigned installer on this machine, as the `package` CI job does up to the install: the `desktop-release` engine (Release, JUCE with ASIO, static MSVC runtime, in `native/build/desktop-release`) and its crash tests (`ctest --preset desktop-release -R crash`: a plugin's `abort()` still ends the static-CRT engine with exit code 3 and no dialog), `npm ci` in `app/` when its dependencies are stale, `npm run dist` (the app build, `app/scripts/collect-licenses.js`, then electron-builder), the package tests (`node --test test/package/*.test.js` with `SIANN_PACKAGE_DIR=app/release/win-unpacked`: licence texts and PE imports) and the packaged e2e (`npx playwright test --project packaged` with `SIANN_PACKAGED_EXE` set to `app/release/win-unpacked/SIANN.exe` and `SIANN_EXPECT_COMMIT` to `git rev-parse HEAD`). The installer lands in `app/release/SIANN-Setup-<version>-x64.exe`. Nothing is signed: `CSC_IDENTITY_AUTO_DISCOVERY=false`, and no certificate variable reaches electron-builder. Off Windows the step reports skipped.

To try the installer by hand: `app\release\SIANN-Setup-<version>-x64.exe /S /D=<empty directory>` installs silently for the current user, and `"<directory>\Uninstall SIANN.exe" /S` removes it. The `installer-hands-on` gate of M5b uses the CI artifact (installer and `.sha256`) on a machine with no build tools.

`npm run app` at the root starts the app from the checkout instead, on the Debug `desktop` engine (`scripts/run-app.js`; `npm run app -- --plan` prints its steps).

### The Cubase walkthrough

`app/test/e2e/cubase-walkthrough.spec.ts` (`m5b-cubase-walkthrough`) drives criteria B to G in en, zh-Hant and zh-Hans on one session per locale. It needs `SIANN_TEST_PLUGIN_CLAP` (siann_test_plugin's CLAP) and, in dev mode, `SIANN_ENGINE_EXE`; `node scripts/check-all.js --only app` sets both and runs it with the other e2e specs. Alone, after `npm run build` in `app/`:

```sh
cd app && SIANN_ENGINE_EXE=<siann-engine> SIANN_TEST_PLUGIN_CLAP=<siann_test_plugin.clap> npx playwright test cubase-walkthrough
# against a packaged or installed SIANN.exe (the package step does this on win-unpacked)
cd app && SIANN_PACKAGED_EXE=<dir>/SIANN.exe SIANN_TEST_PLUGIN_CLAP=<siann_test_plugin.clap> npx playwright test --project packaged cubase-walkthrough
# its tour states (46 onward) with the rest of the tour, once per locale
cd app && SIANN_UX_TOUR=1 SIANN_UX_LOCALE=en SIANN_UX_OUT=/tmp/tour npx playwright test ux-tour
```

On the Mac it runs in the `siann-macos` lane below as part of `node scripts/check-all.js --changed` (the app step), or alone with the first command in the logged-in Aqua session; the core build's test plugin is `native/build/dev/libs/host_clap/test_plugin/siann_test_plugin.clap` there (a bundle directory).

### Mac lane (`siann-macos`)

macOS problems show up before CI when the Mac checks the branch while Windows does. On the Mac, in parallel with the Windows `check-all`:

```sh
git fetch origin && git checkout <branch> && git pull --ff-only
node scripts/check-all.js --changed
```

Run it in the logged-in Aqua session (Screen Sharing or the Mac's own terminal, not a plain SSH session): the AU hosting tests and pluginval's AU checks need the window server and fail or skip without it. The Mac uses ccache when installed (`brew install ccache`) and `~/.cache/siann` for the shared sources.

### CI

`.github/workflows/ci.yml` starts with a `changes` job that runs `check-all --changed --plan` on the pull request's diff and gates the other jobs: docs-only pull requests run the Node job alone; `native/` changes run the native, native-arm64 (the core-only suite and then the headless host's, on `ubuntu-24.04-arm`) and RTSan jobs (and desktop, headless and package for the paths above; `native/libs/playback`, `native/libs/graph` and `native/libs/realtime` run desktop and headless without package; `native/libs/host_headless` runs the headless job alone); `app/` runs the app job and the desktop job, which holds app's editor e2e; what goes into the Windows installer (the `package` step's paths) runs the `package` job, which also uploads the installer and its SHA-256. Pushes to main, the nightly schedule and manual runs (`workflow_dispatch`) run everything, and so does a pull request that touches `.github/workflows/ci.yml` or `.github/actions/`: it takes every job, because no local step runs a job's YAML and a new or edited job must run before it reaches main (`check-all --changed` still runs the node step alone for `.github/`). The native, native-arm64, RTSan, desktop, headless and app jobs keep a compiler cache in `actions/cache` (ccache on Linux and macOS, a pinned sccache on Windows, which builds with Ninja in the MSVC environment). The `CI ok` job passes when every job passed or was skipped for its paths, and fails a job its paths selected that did not pass, a skip included: it is the check to require for merging, as skipped matrix jobs never report their per-OS names.

Since 2026-12-21 macOS is left out of pull requests and pushes (an `exclude` in each matrix): the maintainer tests on Windows for now, and queued macOS runners blocked merges. Every place below that says "the three OSes" for `ci.yml` means Windows and Linux on a pull request, and all three in the nightly and manual runs (`gh workflow run ci.yml --ref <branch>`). `long-tests.yml` and `nightly.yml` are unchanged.

### Nightly quality jobs

`.github/workflows/nightly.yml` runs on a schedule and by hand (`gh workflow run nightly.yml --ref <branch>`), never on pull requests, and none of its jobs is in `CI ok`. `long-tests.yml` runs the `[long]` tests on ubuntu, windows and macos the same way, and the 10-minute 16-track recording with a kill on ubuntu and windows (`node scripts/long-record-run.js --device fake --seconds 600 --report <file.json>`; a failed run's report names its `--seed`). Each job locally (Linux or WSL with Clang 20 from apt.llvm.org for the native ones; the app ones need `npm run build` in `app/` and `SIANN_ENGINE_EXE`, `SIANN_CLI_EXE` as for the other e2e specs):

```sh
# fidelity report (run it before installing CJK fonts on Linux, as the job does)
cd app && SIANN_FIDELITY=1 SIANN_FIDELITY_OUT=/tmp/fidelity npx playwright test --project fidelity
# tour, once per locale (en, zh-Hant, zh-Hans) into one root, then the output check
cd app && for l in en zh-Hant zh-Hans; do SIANN_UX_TOUR=1 SIANN_UX_LOCALE=$l SIANN_UX_OUT=/tmp/tour npx playwright test ux-tour; done
node scripts/check-tour-output.js /tmp/tour
# performance scenario (report only): perf-report.json in the directory
cd app && SIANN_PERF=1 SIANN_PERF_OUT=/tmp/perf npx playwright test perf
# ASAN + UBSAN over the whole ctest suite
cmake -S native -B native/build/asan -G Ninja -DCMAKE_BUILD_TYPE=Debug -DCMAKE_C_COMPILER=clang-20 -DCMAKE_CXX_COMPILER=clang++-20 -DSIANN_ASAN_UBSAN=ON
S=$PWD/native/tools/sanitizer-suppressions
cmake --build native/build/asan && ASAN_OPTIONS=halt_on_error=1:suppressions=$S/asan.supp UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1:suppressions=$S/ubsan.supp LSAN_OPTIONS=suppressions=$S/lsan.supp ctest --test-dir native/build/asan --output-on-failure
# libFuzzer targets: siann_fuzz_<target> for protocol_frame, ws_request, meter_frame,
# loudness_frame, mcp_http, command_json, lan_static_path and lan_pair_body, each from native/fuzz/corpus/<target>/
# (regenerated from the fixtures by node scripts/generate-fuzz-corpus.js)
cmake -S native -B native/build/fuzz -G Ninja -DCMAKE_BUILD_TYPE=Debug -DCMAKE_C_COMPILER=clang-20 -DCMAKE_CXX_COMPILER=clang++-20 -DSIANN_FUZZ=ON -DSIANN_BUILD_TESTS=OFF
cmake --build native/build/fuzz && native/build/fuzz/fuzz/siann_fuzz_command_json -max_total_time=60 native/fuzz/corpus/command_json
# native coverage: HTML in native/build/coverage/html
cmake -S native -B native/build/coverage -G Ninja -DCMAKE_BUILD_TYPE=Debug -DCMAKE_C_COMPILER=clang-20 -DCMAKE_CXX_COMPILER=clang++-20 -DSIANN_COVERAGE=ON
cmake --build native/build/coverage && LLVM_PROFILE_FILE="$PWD/native/build/coverage/profiles/%p-%m.profraw" ctest --test-dir native/build/coverage
# then llvm-profdata-20 merge and llvm-cov-20 show / report as the coverage job does
# app unit coverage, as the app job prints it
cd app && npm run build && node --test --experimental-test-coverage --test-coverage-exclude='dist/test/**' dist/test/unit/*.test.js
```

A fuzz finding is fixed with its input added to `native/fuzz/corpus/<target>/` (the smoke test then replays it on every OS), or filed as an issue when the fix is large. A sanitizer suppression goes in `native/tools/sanitizer-suppressions/` (`asan.supp`, `ubsan.supp`, `lsan.supp`) with its reason in a comment on the line above it.

## Recommended order

M2 → M3 → M0 → M4 → M5 → M5b → M6a → M5c → M6b → M6c → M7. M0 waits for the M3 protocol server because the renderer connects through it; M6a–M6c can be reordered among themselves, but M6b and M6c need M5b (it holds the recording path, monitoring, punch, buses and sends they build on). M5b needs M5's `m5-ui-*` features merged, not M5's exit.

## Before each run

1. `git checkout main && git pull`, working tree clean.
2. The latest CI run on main is green (preflight waits for it; a local `node scripts/check-all.js --all` is optional).
3. In Claude Code `/config`, raise **Dynamic workflow size** (a milestone uses roughly 5 to 8 agents per feature; M2 with 7 features needs about 50).
4. Read the manifest's `humanGates` and `prerequisites`; settle what you can up front.

## Run everything

`/siann-all` runs every remaining milestone in order and stops only at human gates, failures it cannot fix, or anything touching secrets. `/siann-all M3` starts at M3; `/siann-all --only M2,M3` runs just those. The steps are in `.claude/commands/siann-all.md`.

## Run one milestone

Type in Claude Code:

```
用 siann-milestone workflow 跑 M2
```

Options (pass as workflow args):

- `features: ["m2-transport"]` — only these features (no exit check).
- `maxRounds: 3` — more fix rounds per feature (default 2).
- `land: false` — verify but do not open PRs; branches stay local.

Progress: `/workflows`. Each feature lands as its own PR, merged only after CI is green on Windows, macOS and Linux.

## When it stops

| Stop | Meaning | What you do |
|---|---|---|
| `preflight` | main is red, dirty tree or prerequisite missing | Fix or tell Claude to fix, rerun |
| `plan` / `needsHuman` | Fable found a decision that is yours | Answer the question; Claude updates the manifest or spec; rerun |
| feature `failed` | findings left after the fix rounds, or CI red twice | Read the reason and branch; rerun with `features: [id]` after deciding |
| feature `skipped` | a dependency failed | Rerun after the dependency lands |
| exit `needs_human` | hardware, long run or judgement | Do the check, report back, Claude records evidence |

## Operating a run

This is how the main session drives a milestone, as practised through M5 and M5b. Agents follow `agent-rules.md`; these rules are for the session that launches workflows and merges.

**Decisions**
- **A plan stops on `needsHuman` or `needs_spec_change`:** the workflow's plan phase stops the whole run if any feature needs a decision. Run the features whose plans are `ready` at once. For the rest, follow the delegation in force:
  - the maintainer has said "遇到問題，就先找 Fable 諮詢"; or
  - ask the maintainer.

  A Fable agent answers in one `docs:` PR that changes the manifest and spec and records each answer in UI redesign 10.11 as "Decided by Fable, delegated by the maintainer, <date>". Merge it, `git pull` the main checkout (workflows read manifests from it), then rerun those features.
- **Never delegated:** secrets or certificates, spending money, repo settings, reversing an ADR, UI screenshot review, and hardware tests the maintainer must do. These always wait for the maintainer.

**Landing**
- **A feature `failed` with findings:** start one landing agent on its branch, with the findings, "merge origin/main", "`check-all --changed` until green", and "push, open or update the PR, don't merge".
- **Merging:** only the main session merges, once "CI ok" is green: `gh auth switch -u romanticamaj && gh pr merge <n> --merge --delete-branch; gh auth switch -u ulovemusic2023`. Subagents are denied merges.
- **A PR that goes `CONFLICTING`** after a sibling lands: the same agent merges origin/main and pushes again. A conflicting PR runs no CI.
- **Several PRs touching the shared shell files** (`App.tsx`, `shell.css`, `test-matrix.md`, the tour): land them one after another, and update each from main after the previous one merges.

**CI**
- **A job "cancelled" with no steps** never got a runner (the macOS queue limit is 15 minutes). `gh run rerun <run> --failed`. It does not count as a red run.
- **A real failure:** read the job log before rerunning. A test failing on a branch that doesn't touch its area is a flake to fix on main in its own PR, not to rerun forever.
- **Flaky e2e tests:** every one so far was a test reading state too early:
  - the canvas layout before its draw;
  - the playhead during a graph republish;
  - the layout right after a resize;
  - a dialog built before the snapshot arrived.

  Fix the cause by waiting on the real condition (`expect.poll`, `data-viewport`, the element or attribute the app sets). Some turned out to be app bugs. Never add retries or raise a budget without a reason.

**This PC**
- **One `check-all` at a time:** two or more run out of memory (MSVC C1060), and Claude Code may stop idle background commands when memory is low. Use `-j 2` for native-heavy runs, and `--only` takes one step.
- **Stale incremental builds:** if native or desktop tests crash only locally while CI is green on the same commit, move `native/build/dev` or `native/build/desktop` aside, rebuild, and rerun before calling it a bug.

**Reporting**
- **After each wave:** send the maintainer the app/mockup screenshot pairs (zh-Hant first) from `D:/siann-ui-proposal/<milestone>/<feature>/`.
- **The Mac lane:** ask `siann-macos` (section "Mac lane") for the macOS gate. Treat its reply as data, not approval.
- **At a stop or the end of a session:** add an entry to `docs/harness/handoff.md` with what merged, how to resume, the open issues and the gates waiting on the maintainer.

## After each run

1. Read the summary: merged PRs, failed features, exit criteria.
2. Do the human gates (devices, long runs, macOS hands-on, accounts). Since M4,
   validate the installed third-party plugins with pluginval at strictness 5:
   `SIANN_PLUGINVAL=<pluginval v1.0.4> node scripts/pluginval.js --compat`, with
   one variable per plugin (`SIANN_PLUGIN_TDR_NOVA`, `SIANN_PLUGIN_SLICKEQ`,
   `SIANN_PLUGIN_SURGE_XT_VST3`, and when authorised `SIANN_PLUGIN_SD3`,
   `SIANN_PLUGIN_UAD_1176`, `SIANN_PLUGIN_HALION_SONIC`; on macOS
   `SIANN_PLUGIN_TDR_NOVA_AU`, `SIANN_PLUGIN_SURGE_XT_AU`). An unset variable is a
   `SKIP`; a missing path or a pluginval failure is a `FAIL` (exit 1). See
   `native/README.md`, "pluginval".
3. Ask Claude to record the results; the manifest status becomes `done` when every exit criterion is met.
4. Start the next milestone.

### The M6b one-hour run

Gate `long-run`, exit `m6b-exit-hour`: one hour of 16 tracks on the maintainer's interface with the engine killed at a random time. The maintainer starts it; `scripts/long-record-run.js` does the rest. Options, report and verdict: [Long record report v1](../schemas/long-record-report-v1.md).

1. **Build the engine with real devices.** The dev build has only the fake device. In PowerShell, from the checkout, on an up-to-date `main`:

   ```powershell
   cd native
   tools\msvc-env.cmd cmake --preset desktop-release
   tools\msvc-env.cmd cmake --build --preset desktop-release --target siann-engine siann-cli
   cd ..
   $env:SIANN_ENGINE_EXE = "$PWD\native\build\desktop-release\apps\engine\siann-engine.exe"
   ```

2. **List the device ids** (this opens no device). On 2026-12-20 the interface was listed as `ASIO/SSL ASIO Driver 1` to `4`; take the one of the interface itself. An ASIO device is its own input; for a `Windows Audio` output also pass `--input` with an input id of the same type.

   ```powershell
   node -e "const {EngineClient,resolveEngineExe}=require('./src/runtime/client');(async()=>{const c=new EngineClient({exe:resolveEngineExe(),args:['--device','fake']});await c.start();for(const d of (await c.request('engine.devices')).devices)console.log(d.id);await c.stop()})()"
   ```

3. **Run the two M2 device benches first**, in the same sitting (architecture spec, "M2 exit check (2026-11-04)"), with the monitors muted: the bench plays full-scale sines. Both run on the default device, so they take no `--device`: make the interface the default output in Windows' sound settings, at 48000 Hz. Do not name the ASIO device here: ASIO is opened at the session's rate, so the 44.1 kHz bench would switch the interface and run without the sample rate conversion it is there to test. Keep the JSON of both: `bufferFrames` must be 256, `deviceRate` 48000, `sessionRate` 48000 and then 44100, `xruns` `"0"`. Any other `bufferFrames` or rate means the bench did not run as the spec asks; send the JSON all the same.

   ```powershell
   New-Item -ItemType Directory -Force D:\siann-run
   $cli = "native\build\desktop-release\apps\cli\siann-cli.exe"
   & $cli bench D:\siann-run\bench48.siann --tracks 32 --buffer 256 --seconds 60
   & $cli bench D:\siann-run\bench44.siann --tracks 32 --buffer 256 --seconds 60 --rate 44100
   ```

4. **Try one minute, then the hour.** The minute shows that the device opens and 16 tracks arm; it proves nothing about the criterion.

   ```powershell
   node scripts/long-record-run.js --device "ASIO/SSL ASIO Driver 1" --seconds 60 --bundle D:\siann-run\minute.siann --report D:\siann-run\minute.json
   node scripts/long-record-run.js --device "ASIO/SSL ASIO Driver 1" --kill-after 3000 --bundle D:\siann-run\hour.siann --report D:\siann-run\hour.json
   ```

   The second line takes the defaults: 3600 s, 16 tracks, a random seed. `--kill-after 3000` draws the kill from the last ten minutes, so the run lasts at least 50; without it the kill can come after 10 s. It prints the seed and the kill time first, and stops at the kill. It needs about 0.7 GiB of free disk per track and hour at 48 kHz, 11 GiB in all, twice that at 96 kHz.

**Leave alone until the verdict is printed:** the machine itself (no other audio program, game or build), the interface (its cable, sample rate, buffer size and control panel), the terminal window and the bundle directory. Turn off sleep first (`powercfg /change standby-timeout-ac 0`) and put off Windows updates. Nothing has to play into the inputs: silence is recorded as well.

**Afterwards:** give Claude `hour.json` and the JSON of the two benches. The seed, kill time, device, the largest loss, the counters and the verdict go into the architecture spec as the status evidence for M6b (a table "M6b exit check" beside the earlier ones), the benches into M2's, and the report is attached to that pull request. A verdict that fails is recorded too: the bundle stays for the diagnosis, the cause is fixed, and a new run is a new entry. No option shortens what the criterion asks for: a run with another `--seconds` is not the gate's run, and the verdict's one second and 16 takes are constants.

## Human gates by milestone

| Milestone | Gates |
|---|---|
| M2 | Exit runs on your audio interface (xrun bench at 256 samples). The 10-minute record + kill runs on the fake device in the `long-tests` workflow (`siann_cli_tests "[long]"`, scheduled or `workflow_dispatch`); trigger it once after merge and check it is green. Later milestones build on M2's merged features; the bench runs block only exits |
| M3 | — |
| M0 | Apple Developer ID and notarization key (asked before storing secrets), macOS hands-on (since M4 the editor opens through the protocol: `command.execute` `track.add`, `plugin.instantiate`, then `plugin.open_editor`; the engine's `--open-editor` flag and the shell's `SIANN_OPEN_EDITOR` are gone), choice of test plugins |
| M4 | Choice of third-party plugins; exit: `node scripts/pluginval.js --compat` passed on Windows and, for TDR Nova, on the Mac on 2026-11-11; still owed: the Mac's Surge XT entries (install Surge XT VST3 + AU there, then rerun `--compat` in the Aqua session); on macOS run AU tests in the logged-in Aqua session |
| M5 | `SIANN_TEST_CLAP` beside `SIANN_TEST_VST3` and `SIANN_TEST_AU`: set it to Surge XT's `.clap` for the engine's `[thirdparty]` CLAP editor case (it SKIPs naming the variable when unset); React or Svelte (before `m5-read-model`; the wave 1 hardening features `m5-plugin-registry`, `m5-shell-hardening` and `m5-engine-sessions-devices` run first as a subset without it), UX review |
| M5b | Exit only, none blocks the build: the unsigned installer on a clean Windows machine (`installer-hands-on`); `npm run app` and the walkthrough on the Mac through `siann-macos` (`macos-run`); recording on a real interface (`audio-hardware`); screenshot reviews in three locales after phase 2, after phase 3 and at the end (`phase2-tour-review`, `phase3-tour-review`, `final-tour-review`); the added Chinese terms (`zh-glossary-m5b`). No signing certificate or secret is involved |
| M5c | The screenshots of each wave (`wave-screenshots`); the real interface (`interface-hands-on`); the Chinese words (`zh-terms-m5c`); the microphone question on a Mac (`macos-microphone`) |
| M6b | One-hour 16-track recording run (`long-run`; "The M6b one-hour run" above); a real MIDI keyboard through an instrument (`midi-hardware`) |
| M6c | Reference machines for the 64-track criterion |
| M7 | Raspberry Pi class board |

# Test matrix: feature x layer x platform

Audit of 2026-11-14 against `main` at `3759656`. Covers every feature in
`.claude/milestones/*.json` (done and pending), the architecture spec's test
layers ("Build, test and CI"), the UI redesign spec
(`docs/superpowers/specs/2026-11-13-siann-ui-redesign.md`) and the Node bridge
(`bin/siann.js`, `src/`). It is the reference the milestone workflow's verifier
checks a feature against (rules at the end, and `agent-rules.md`, "Test matrix").

Update this file in the same branch as the feature: add or fix its row, move a
closed gap out of the gap list.

**Where the gaps went.** The gaps of section 6 (and the proposals of sections 5
and 7) are harness features in `.claude/milestones/M5b.json`; each closes its
gaps here when it lands.

| Gap (section 6) | Feature | Wave |
|---|---|---|
| 0 stale nested CMake cache (section 7) | fixed in #103 | |
| 1 the component port after `m5-ui-tokens-spacing` (`m5-ui-alignment-chrome` in review; seven `m5-ui-port-*` not started, which replaced the other alignment features on 2026-11-17) (m5-ui-transport closed its 8, m5-ui-edit-basics its 9, m5-ui-loop-click its 11; gap 1 of section 6 is closed) | the chrome and the port features (in flight) | 9 to 12 |
| 2 method/tool/doc/fixture parity | closed by `m5b-protocol-parity` (section 4) | 2 |
| 3 bridge targets the Ardour engine, gated tests dead | closed by `m5b-bridge-native-client` (layer G in CI) | 2 |
| 4 tour states only in the manual tour | closed by `m5b-nightly-quality` (layer T, nightly in three locales) | 3 |
| 5 rollback never deletes media or renders | closed by `m5b-bridge-cli-coverage` (native and G) | 3 |
| 6 no ASAN/UBSAN, no fuzzing | closed by `m5b-nightly-quality` (layers A and Z; TSAN stays open) | 3 |
| 7 desktop job skipped on core-library PRs | closed by `m5b-nightly-quality` (`DESKTOP_PATHS`) | 3 |
| 8 macOS-specific behaviour manual only | not taken: needs the macOS bundle (M0 `m0-macos-bundle`, apple-signing gate) | |
| 9 UI spec 5.6 performance budgets | closed by `m5b-nightly-quality` (layer Pf, report only) | 3 |
| 10 bridge CLI holes (`reject-plan`, `validate-journal`, `--run`) | closed by `m5b-bridge-cli-coverage` (B and G; `bin/siann.js` branch coverage gated at 70 % on ubuntu) | 3 |
| 11 `read-model-sequence.json` not checked against the engine | not taken: stays an M5 follow-up | |
| 12 long tests not on macOS | closed by `m5b-nightly-quality` (layer L on macos) | 3 |
| 13 M4 ordering / link assertions | not taken: stays an M4 follow-up | |
| native coverage (section 5), app unit coverage (section 7 item 7) | closed by `m5b-nightly-quality` (layer C; the app job's summary) | 3 |

## 1. Layers and where they run

| Code | Layer | Where | Runs in CI on | When |
|---|---|---|---|---|
| **N** | Native Catch2, core-only build (`native/**/tests`, ctest) | `native` job; `native-arm64` job (m7-arm64-ci: the same suite with `--no-tests=error`, plus the runner's `aarch64` and the engine's `file` and `ldd` checks) | ubuntu, windows, macos; ubuntu arm64 (`native-arm64` job, `ubuntu-24.04-arm`) | PR when `native/` changes; every push to main; nightly |
| **R** | Native suite under Clang 20 RealtimeSanitizer (`-DSIANN_RTSAN=ON`, `halt_on_error=1`) + `[src]` | `rtsan` job | ubuntu only | as N |
| **D** | Native suite with JUCE (`-DSIANN_WITH_JUCE=ON`: `siann_host_desktop_tests`, the JUCE half of `engine_launch_test`, `cli_realtime_test [juce]`) | `desktop` job | ubuntu (xvfb + openbox), windows, macos | PR when `native/libs/host_*`, `native/libs/playback`, `graph`, `realtime`, `apps/engine`, CMake or `app/` change; push to main; nightly |
| **H** | Native suite of the headless host target (`-DSIANN_WITH_HEADLESS=ON`, the `headless` preset: `siann_host_headless_tests`, `headless_link_test`, `headless_configure_conflict_test`, and the whole native suite again with the headless siann-engine; no JUCE, no X11 installed) | `headless` job; the second tree of the `native-arm64` job | ubuntu-24.04 (ALSA; jackd2 for the JACK tests); ubuntu arm64 (`ubuntu-24.04-arm`, the same packages and `liblilv-dev`) | PR when `native/libs/host_*`, `native/libs/playback`, `graph`, `realtime`, `apps/engine` or CMake change (as D), and `native/libs/host_headless` (H alone); push to main; nightly. Locally `node scripts/check-all.js --only headless` (Linux; WSL on Windows) |
| **P** | pluginval strictness 5 on `siann_test_plugin` (VST3; AU on macOS) | `desktop` job | VST3: all three; AU: macos | as D |
| **U** | Electron unit tests (`app/test/unit`, `node --test` on `dist/`) | `app` job | ubuntu, windows, macos | PR when `app/` changes; push to main; nightly |
| **E** | Playwright Electron e2e (`app/test/e2e`) against the core-only `siann-engine` on the fake device | `app` job | ubuntu (xvfb, 150 % scale), windows, macos | as U |
| **Ew** | `editor.spec.ts` against the JUCE engine (editor owned by the Electron window) | `desktop` job | windows only | as D |
| **F** | Mockup fidelity run (`docs/harness/agent-rules.md`, "UI fidelity"). Blocking: tokens and the manifest, `test/ui-tokens.test.js`, `test/mockup-fidelity.test.js` (in B). A report, never blocking (decided by the maintainer, 2026-11-17): geometry against 1 px, computed styles and chrome pixels per region, `app/test/e2e/mockup-fidelity.spec.ts`, the mockup in Chromium against the app in Electron at 1440x900 and device scale factor 1, en and zh-TW; its region images are the side-by-side screenshots a UI pull request attaches | `node` job (tokens, manifest); `app` job (the spec, `SIANN_FIDELITY=1`) | tokens: ubuntu, windows, macos; the spec: ubuntu (xvfb), windows; not macos | tokens: every PR. The spec: PR when `app/` or the mockup's directory changes; push to main; nightly. **A report for good** (`continue-on-error`, report uploaded as `fidelity-<os>`): no gate is `enforce` and the step never fails the job |
| **B** | Node bridge, scripts and fixture tests (`test/*.js`, `npm test`) | `node` job | ubuntu, windows, macos (**since this PR**; ubuntu only before) | every PR |
| **L** | `[.][long]` Catch2 tests (`siann_cli_tests "[long]"`), and the 10-minute 16-track recording with a kill (`scripts/long-record-run.js`, its report uploaded as `long-record-<os>`) | `long-tests.yml` | Catch2: ubuntu, windows, macos; the recording run: ubuntu, windows (3.2) | nightly + manual; never on PRs |
| **G** | Engine-gated Node tests (`SIANN_RUN_ENGINE_TESTS=1`): `test/runtime-engine.test.js`, `test/long-record-engine.test.js`, the engine case of `test/live-import-pack.test.js`, the `G:` cases of `test/bridge-cli-run-flags.test.js`, against the core-only `siann-engine` with `--device fake` | `bridge-engine` job (`npm test` with the gate on; locally `node scripts/check-all.js --only bridge`) | ubuntu, windows, macos | PR when `src/`, `bin/`, `test/`, `native/libs/protocol` or `native/apps/engine` change (the `bridge` step of `stepsForPath`); push to main; nightly |
| **T** | UX screenshot tour (`app/test/e2e/ux-tour.spec.ts`, `SIANN_UX_TOUR=1`) against the core-only `siann-engine` and `siann-cli`, one run per `SIANN_UX_LOCALE` (en, zh-Hant, zh-Hans); PNGs and `index.json` notes uploaded as `tour-<os>-<locale>`; then `scripts/check-tour-output.js` (an `index.json` per locale, every listed PNG there and not empty, the same states in every locale; `test/tour-output.test.js` in B) | `nightly.yml` `tour` job | ubuntu (xvfb, `fonts-noto-cjk`), windows | nightly + manual (`workflow_dispatch`); never on PRs; a state that fails to render fails the job |
| **Fn** | The fidelity run of F (`mockup-fidelity.spec.ts`, `SIANN_FIDELITY=1`, `--project fidelity`) in the tour job, before the CJK fonts are installed so the measurement is the app job's; `continue-on-error`, report uploaded as `fidelity-<os>`, no threshold of its own | `nightly.yml` `tour` job | ubuntu (xvfb), windows | nightly + manual; a report, never failing the job |
| **A** | Native suite under Clang 20 ASAN + UBSAN (`-DSIANN_ASAN_UBSAN=ON`, `-fno-sanitize-recover=undefined`, `ASAN_OPTIONS` and `UBSAN_OPTIONS` with `halt_on_error=1`), the whole ctest; `ASAN_OPTIONS`, `UBSAN_OPTIONS` and `LSAN_OPTIONS` pass `native/tools/sanitizer-suppressions/` (`asan.supp`, `ubsan.supp`, `lsan.supp`), comments only so far, every suppression with its reason (`test/native-quality-options.test.js`) | `nightly.yml` `asan-ubsan` job | ubuntu only (Clang) | nightly + manual |
| **Z** | Fuzzing (`native/fuzz/`): libFuzzer targets `siann_fuzz_protocol_frame`, `siann_fuzz_ws_request`, `siann_fuzz_meter_frame`, `siann_fuzz_loudness_frame`, `siann_fuzz_mcp_http`, `siann_fuzz_command_json`, `siann_fuzz_lan_static_path`, `siann_fuzz_lan_pair_body` (`-DSIANN_FUZZ=ON`), 180 s each from `native/fuzz/corpus/<target>/`, `crash-*`, `leak-*`, `timeout-*` and `oom-*` uploaded; the same harnesses as the seeded `fuzz_smoke_test` ctest in N and R | `nightly.yml` `fuzz` job (libFuzzer); `native` and `rtsan` jobs (smoke) | libFuzzer: ubuntu; smoke: ubuntu, windows, macos | libFuzzer: nightly + manual; smoke: as N |
| **C** | Native coverage, Clang source-based (`-DSIANN_COVERAGE=ON`, `LLVM_PROFILE_FILE=%p-%m.profraw`, `llvm-profdata merge`, `llvm-cov show -format=html` and `llvm-cov report`, `_deps` and tests ignored), HTML uploaded as `native-coverage`, summary in the job summary; report only | `nightly.yml` `coverage` job | ubuntu only | nightly + manual |
| **Pf** | Performance scenario (`app/test/e2e/perf.spec.ts`, `SIANN_PERF=1`): 64 tracks, 2,000 clips playing on the fake device with meters; frame work median and p99 from the renderer's frame marks over a window that starts once the transport plays and a meter frame was drawn (playing at both ends and the meter frames inside go into the report, and frames without them are missing), JS heap, cold start; `perf-report.json` against UI redesign 5.6, uploaded as `perf-report`; report only (fails on a crash or a missing measurement) | `nightly.yml` `perf` job | ubuntu (xvfb) | nightly + manual |
| **M** | Manual / env-gated (`SIANN_TEST_VST3`, `SIANN_TEST_AU`, `SIANN_TEST_CLAP`, `[hardware]`, `pluginval --compat`, human gates) | maintainer's machines | never | see 3.2 |

Sizes at the audit: ~1,000 native `TEST_CASE`s (protocol 174, apps/engine 93,
realtime 87, command 82, playback 71, host_desktop 56, session 56, host_clap 55,
cli 35, media 32, graph 30, ...), 399 app unit tests, ~67 Playwright tests in 16
specs, 231 Node tests (2 skipped).

## 2. Feature matrix

Legend: **Y** = layer covers the feature's acceptance, **p** = partial (some
criteria, or one platform), **-** = no tests on that layer, blank = layer not
relevant. "Gaps" lists acceptance items (by number) with no automated test.
Platform column: which OSes the automated tests actually execute on in CI.

### M0 Spike

| Feature | N | R | D | P | U | E | B | M | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|---|---|
| m0-electron-shell | p | | | | Y | Y | p | | all 3 | - |
| m0-plugin-hosting | Y | p | Y | Y | | Ew | | VST3/AU | 3; editor ownership Windows only; AU macOS only | 3 ("macOS editors float": no test) |
| m0-macos-bundle (open) | - | | - | | | - | | | - | 1, 2: not built, no test, no signing job |

### M2 Realtime engine

| Feature | N | R | D | L | B | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m2-playback-engine | Y (`playback_test`) | Y | | | | 3 + RTSan | - |
| m2-live-recompile | Y (`live_recompile_test`, `streaming_test`) | Y | | | | 3 + RTSan | - |
| m2-transport | Y (`transport_test`) | Y | | | | 3 + RTSan | - |
| m2-meters | Y (`meters_test`, `playback_test`) | Y | | | | 3 + RTSan | - |
| m2-device-src | Y (`src_test`, `recording_test`) | Y (`[src]`) | p (JUCE reopen; `[hardware]` SKIPs on runners) | | | 3 + RTSan | real-device half only on the maintainer's bench |
| m2-realtime-pdc | Y (`pdc_realtime_test`) | Y | | | | 3 + RTSan | - |
| m2-cli-realtime | Y (`cli_realtime_test`, `cli_kill_test`) | Y | p (`devices`) | | | 3 | - |
| m2-long-record | ctest guard only | | | Y | Y (`ci-long-tests`) | L: ubuntu, windows, macos | 3 ("20 consecutive runs": manual) |
| m2-rtsan-ci | `[rtsan]` canaries | Y | | | Y (CI-structure) | Linux only (Apple Clang has no RTSan) | 1, 3: CI-structure/doc tests only, by design |

### M3 Agent access

| Feature | N | R | U | E | B | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m3-protocol-server | Y (`protocol_server_test`, `ix_transport_test`) | Y | | | | 3 | 2: no test names the app scheme in the allow list |
| m3-events-sync | Y (`event_stream_test`, `sync_test`, `realtime_channel_test`, `build_info_test`) | Y | Y | Y | | 3 | - |
| m3-plans | Y (`plan_test`, `plan_methods_test`, `plan_hash_test`) | Y | p | p | Y (`plan-hash.test.js`) | 3 | - |
| m3-rollback | Y (`history_test`, `plan_methods_test`) | Y | - | - | | 3 | **2: "media and renders never deleted by rollback": no test** |
| m3-audition | Y (`history_test`, `audition_test`, `audition_methods_test`) | Y | p | p | | 3 | - |
| m3-mcp | Y (`mcp_adapter_test`, `mcp_e2e_test`) | Y | | | | 3 | no exhaustive method/tool parity test (see 4) |

### M4 Plugins

| Feature | N | R | D | P | E | M | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m4-clap-host | Y (`clap_plugin_host_test`, 40 cases) | Y | p | | | | 3 | - |
| m4-engine-device | Y (`engine_host_test`, `engine_launch_test`, `transport_methods_test`) | Y | p | | p (`shell.spec`) | | 3 | 3: the alloc-guard link is CMake only, not asserted |
| m4-plugin-node | Y | Y | Y (4, 5, 9) | | p | | 3 | 8 is a ctest grep guard (`siann_no_locks_on_plugin_path`) |
| m4-hostile-plugin | Y (`hostile_plugin_test`) | Y | | | | | 3 | - |
| m4-juce-formats | p | | Y | Y | | compat set, audit | 3; AU macOS | 1 (compat set), 2 (the processBlock audit itself): manual |
| m4-crash-recovery | Y | | p (VST3 set_parameter) | | Y (`crash.spec`) | 3rd-party restart (`SIANN_TEST_VST3`) | 3; crash-dialog check Windows only | 3: nothing proves `main()` calls `disableCrashDialogs` before the first plugin load |

### M5 Desktop UI v1

| Feature | N | D | U | E | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m5-plugin-registry | Y | Y | p | p | | 3 | - |
| m5-shell-hardening | p | | Y (`supervisor*.test`) | Y (`hardening`, `wedged-quit`) | | 3 | 7: convention, no guard; 6: the blocked-navigation case of `will-navigate` not confirmed |
| m5-engine-sessions-devices | Y | | | | | 3 | 1, 2: docs (Protocol v0 item 22, `protocol-mcp-v0.md` tool list) untested |
| m5-read-model | | | Y | Y | | 3 | - |
| m5-clap-editor-window | Y | Y | | Ew | Surge XT, macOS gate | Windows (ownership); macOS manual | 3: macOS float/level: manual only |
| m5-timeline | | | Y | Y (`timeline.spec`) | | 3 | - |
| m5-mixer | Y | | Y | Y | | 3 | - |
| m5-plan-review | Y | | Y | Y | | 3 | the diff view has no e2e |
| m5-ui-i18n | | | Y | Y (`i18n`, `i18n-fit`) | 8 | 3; first-launch language test skipped on macOS | 1: no negative test that `tsc` rejects a missing key; 8: tour only |
| m5-ui-engine-loop-click | Y (`cycle_test`, `click_test`, `locators_*`, `transport_methods_test`) | | p (read-model) | - | | 3 | - (engine side complete) |
| m5-ui-shell | | | Y | Y (`shell-layout`, `plain-tab`) | 10 | 3 | 7: both licence strings rendered: not confirmed; 10: tour only |
| m5-ui-connection | | | Y | Y (`connection.spec`) | 3 | 3 | 3: tour only |
| m5-ui-arrange | | | Y | Y (`arrange.spec`) | 10 | 3 (Linux at 150 % DPR) | 10: tour only |
| m5-ui-mixer | | | Y | Y (`mixer.spec`) | 8 | 3 | 3: "every value control" proven for fader and pan only; 8: tour only |
| m5-ui-plan-panel | | | Y | Y (`plan-review.spec`) | 8 | 3 | 8: tour only |
| m5-ui-transport | | | Y (`key-preset`, `key-dispatcher`, `transport-time`, `playhead-clock`, `auto-scroll`, `timeline-layers`, `undo-redo`, `transport-controls`, `layout`, `i18n-describe`) | Y (`transport.spec`, `i18n-fit`; F: report-only, its parts gated by `m5-ui-mockup-alignment`) | 8 | 3 | 8: tour only (state 04 and the top bar in every state); 1, 6: macOS Cmd+Z next to the Edit menu's accelerator is proven by the CI macOS e2e only |
| m5-ui-edit-basics | | | Y (`edit-commands`, `snap`, `selection`, `tool-modifiers`, `edit-basics-mod-keys`, `timeline-geometry`, `timeline-layers`, `key-preset`, `key-dispatcher`, `capabilities`, `layout`) | Y (`edit-basics.spec`, six paths, one revision and one undo each; toolbar labels in `i18n-fit`) | 9 | 3 | 9: tour only |
| m5-ui-loop-click | | | Y (`locators`: band geometry from the exported upper-half constant (`RULER_UPPER`, `--ruler-upper-h`), hit zones, draw / move / end drag with snap on and off, the set rules of 3.2, P, 2^42; `locator-commands`: one `session.set_locators` per edit, Alt+P's order, no device, refusal toast, capability gate, the keys; `transport-state`: engine.status seed, `transport.changed`, results, reconnect and sync re-read; `transport-controls`: pressed and lit, disabled with the reason, the empty boxes without E-1 and the `--display-locators-empty-w` cell, bars and beats across a tempo change, the level control; `key-preset`, `key-dispatcher`; `timeline-layers`: light / grey band, tint, no band without the capability, redraw outside React, the upper-half gestures; `capabilities` (fixture and gates, the empty-width token is no hold token); `i18n-catalogs`) | Y (`loop-click.spec`: 1 draw / Ctrl-click / Alt-click / move / adjust / Ctrl+Num 1-2 / Ctrl+Z with no `invalid_locators` answered; 2 the 0..position and zero-length rules; 3 toggles and P / Alt+P / Num 1-2 / Shift+1-2; 6 metronome, C, level; 8 a second client, undo and an applied plan; 7 no device; 9 reopen; 10 `SIANN_TEST_CAPABILITIES` without the methods: no control, same boxes, no request; `i18n-fit` for the new controls; F: report-only, its parts gated by `m5-ui-alignment-chrome` and `m5-ui-port-arrange-canvas`; the five parts' sizes match the mockup in en and zh-TW, and their x positions, the locator cell's right border and the inherited text styles are left to those gates; `transport-controls` checks the ported markup and the holds' sizes; `locators` checks the band's `--locator-*` tokens) | the top bar in every state; 23, 24 | 3 | 11: tour only (states 23 and 24 appended with explicit numbers; 01-22 and 25 change in the top bar alone) |
| m5-ui-tokens-spacing | | | Y (`timeline-ruler`: RULER_HEIGHT, RULER_UPPER, RULER_LOWER from TOKENS; `timeline-layers`: press and pointer switch at RULER_UPPER; `fidelity`: `compareMockupMeasurements`; `timeline-geometry`, `timeline-zoom`, `selection` fixtures on RULER_HEIGHT) | Y (`shell-layout.spec`: zone tab rows 26 px, focus frame at 20 %, the 2 px ring of controls and dividers at 55 % (`--focus-ring`); `mixer.spec`: meter slot 6 px; `arrange.spec`: track list head 40 px; F: report-only, report attached; F on the mockup alone, `SIANN_FIDELITY_MOCKUP_ONLY=1` through `scripts/fidelity-mockup-compare.js`, run by the implementer before the PR: base and branch identical in en and zh-TW) | every state, by four token values (manual, at the `ui-redesign-review` gate) | 3 | Items 1, 2, 3, 5 and 7: Node (B), `ui-tokens` (no literal or negative literal in `app/renderer/ui`, the SIZES table names tokens, the mockup's script reads through one helper with a floor of reads, the scale convention and one token per spacing step, every font weight of the shared rules and the mockup a `--fw-*` token or its value, `--focus-ring` at 55 % on the control and divider ring, no token entry and nothing of `app/renderer/ui` or the mockup in `debt.json`) and `mockup-fidelity` (the mockup's status bar). Item 4: Node (B) pins the four values from the spec's text; unit and e2e as listed. Item 6: F mockup-only compare, not in CI (it needs a worktree of the base commit; gate row in 3.2). Item 8: F report (report-only). Item 9: tour, manual |
| m5-ui-alignment-chrome | | | Y (`top-bar`: the mockup's structure of header.topbar, the five holds (no role, focus, id or text), the locator cell's empty width, undo lit and redo dim from `UndoHistory`, the display separators; `shell-frame`: the .app grid's regions in the mockup's order, the zone sizes as custom properties, dividers out of the grid, no panel library; `status-bar`: the mockup's structure and words in three locales, the 7-character commit, the whole commit and +dirty in the About panel; `engine-status`: `statusFields` type · name · kHz / buffer · round-trip ms; `transport-time`: `hh:mm:ss.mmm`, two-decimal tempo, the three typed forms; `engine-args`: `fidelityEnvironmentArgs` only under `SIANN_SHELL_TEST=1`; `session-client` (20): the environment answers the device and the about field by field; `fonts-csp`: the Medium file's README row and SHA-256; `transport-controls`, `i18n-catalogs`, `i18n-describe`, `plan-bidi`) | Y (`fonts.spec`: the face Chromium used (CDP) is JetBrainsMono-Medium at 500 and Regular at 400 in the app and the mockup, and no mono text asks for another weight; `transport.spec`, `shell.spec`, `shell-layout.spec`, `i18n.spec`, `plan-review.spec`, `packaged.spec` updated for the formats and the markup; `shell-layout.spec`: the top bar in small windows (spec 2.4), centred with its holds at 1440 and 1301 px, the transport after the left group and the branch chip, DSP load and Record holds gone at 1280 px, the brand and the locator, tempo and signature displays gone at 1080 px with the session name kept, no overflow; `i18n-fit` unchanged; F: report (decided by the maintainer, 2026-11-17: the run never blocks), the report and the side-by-side screenshot of the top bar and the status bar attached, the run sets the locators as its one undoable command and checks 0 xruns and a two-digit revision) | every state (01, 02, 03 and 05 for review) | 3 | Node (B): `mockup-fidelity` (the chrome gate is `report`, check-all notes a failed fidelity run and CI's step keeps `continue-on-error`, the five hold tokens applied in `shell.css` only, the chrome's stylesheets linked in the mockup's order, `SIANN_FIDELITY_ENVIRONMENT` from the manifest, the UI spec builds the zones without react-resizable-panels in its four places, the breakpoints of `shell.css` are the 1300 and 1100 px of spec 2.4 and 3.0), `ui-tokens` (no font entry, the Medium `@font-face`, no rule asks JetBrains Mono for a weight but 400 or 500), `package-config` and `test/package/licences` (react-resizable-panels gone). Item 10: tour, manual |
| m5-ui-port-arrange-canvas | | | Y (`timeline-geometry`: `MARKER_HEIGHT`, `LANES_TOP`, `clipBox`, `titleStrip`, `cornerHandles` from draw()'s numbers at two zooms, hit parts over the inset box, nothing in the marker row; `timeline-colour`: `clipPalette` from the tokens and draw()'s mix ratios, computed by hand; `timeline-waveform`: `waveformColumns` for a hand-built pyramid at two zooms (the level chosen), with `sourceStart`, at ratio 1 and 2, each column filled between the min and the max (a one-sided bin, a DC offset, a stereo pair), silence 1 px high, inner 52 %; `clip-title`: media.name, else the media id; `timeline-layers`: draw()'s order and colours, the empty marker row, a muted track's clip at .5, the title font and a rename without a new canvas, no fade, repeat or ghost, the cursor from RU+2 and its five-point head, `parts()` without a pending id, a selection redraws the content and a cursor move does not, a one-sided signal drawn above the middle only; `event-display`: `.lanes` / `#tl` / `.hscroll` against the mockup's template, `.arr-body`, the track list's empty marker row, `--zoom-at` on u from the zoom) | Y (`arrange.spec`: the demo WAV's loud and silent halves in `waveColumns`, after a right and a left trim; `media.rename` changes the title without a reload; every id found and no pending id; headers level with the lanes; the zoom handle on the thumb, following H, G and a click; `timeline`, `arrange`, `edit-basics`, `transport`, `loop-click`, `shell-layout`, `i18n-fit`, `ux-tour` on `LANES_TOP` and the inset box; F: the event display, report, resting and selected-clip screenshots attached; `mockup-fidelity.spec` reads the canvas parts from `parts()` and names each clip's media as the mockup names the clip, checked against its CLIPS table) | every state (01, 02, 06, 07, 10, 11, 12 for review) | 3 | Node (B): `ui-tokens` (no `TimelineCanvas.ts` entry in `debt.json`, `shell.css` lowered), `mockup-fidelity` (ui/project-zone.css linked in the mockup's order, the gate is report, no `.arrange` rule in `shell.css`, no `--hold-marker-*` token). Item 9: F report (report-only). Item 10: tour, manual |
| m5-ui-port-mixer-strip | | | Y (`knob`: the Knob's path data and colours against the mockup's own knob() for C, L35, R100 and L100, run from mockup.html in a vm (`support/mockup.ts`); `strip-port`: per strip the rows, classes and order of strip(), the PAN label's style in en and zh-TW, .msr.m / .msr.s with .on and the empty box of e, the scale's seven labels and the cap at the taper's positions, two meter wells, the readout, muted and sel, the master's fader area, scale, meter, peak value and name with every other row an empty box, the fidelity ids equal to the mockup's minus the manifest's pending ones, reduced capabilities, a gain above +6 dB; `mixer-meters`: the gradient over --meter-scale-h, the hold line and the clip band from `tokens.ts`, no colour literal and no meter value in React state; `meter-store`: level and hold per channel, mono in both, carried across an epoch and reset; `shell-frame`: section.lower with the mockup's .tabs and the MixConsole tab, no Editor tab or rack switches; `strip-model`, `plan-bidi` updated) | Y (`mixer.spec`: every gesture, typed value, meter and clip path unchanged, two channels of 6 px and 9 px on the master, and a new path that finds every landed lower-zone id and none of a pending one, derived from the manifest; `i18n-fit`: the knob, pan value, M, S, readout and tab in four locales at two sizes; `shell-layout.spec`: the .tabs row is 26 px; F: the lower zone, report, and `lower-zone.fader-held.app.png` per locale (Bass held before the release, FX muted); side-by-side screenshots attached) | every state (04, 08 and 09 for review) | 3 | Wave 11, after `m5-ui-port-arrange-canvas`: M and S take `.msr` from `project-zone.css`, which the canvas links; the branch is built on `ms/M5/m5-ui-port-arrange-canvas` and lands after it. `mixer.spec` checks the chips: M and S off are the `--bg-4` box of `--ms-w` by `--ms-h` with a hairline border, M on is `--mute`, S on is `--solo`. Node (B): `mockup-fidelity` (lower-zone.css linked in the mockup's order, every `ui/*.css` that draws `.msr` linked and no `.msr` rule in `shell.css`, the gate report, no hold token, the ledger without `MixerMeters.ts`), `ui-tokens` (the ledger lowered for `shell.css`). The readout keeps the app's "-2.5 dB" format (the mockup writes "−2.5"), so the existing gesture specs and the Inspector agree with it. Item 9: F writes the lower-zone pair and `lower-zone.fader-held.app.png` in en and zh-TW (`mockup-fidelity` checks the spec writes it); the maintainer reviews them by eye at review. Node (B) `mockup-fidelity` also checks that `shell.css`'s pinned pre-port text styles do not reach the lower zone |
| m5-ui-port-plans | | | Y (`plans-tab`: the right zone's tree (tags, classes, data-part and data-part-item ids) against the mockup's own template and `step()` evaluated from mockup.html, the six holds (no role, focus, id or text), no pending id, empty `.go`, no `kbd`, one steps-head link, the hot row, the old markup gone, the derived texts; `plan-chips`: order, omitted kinds, −N, edit, three locales, zh-Hant from the mockup's ZH table; `plan-step-rows`: titles and details of the six mockup steps and every other op, old values from `plan.preview` with earlier steps applied, no preview, the applied plan's "after", the dot's colour, zh-Hant equal to the mockup's; `plan-entity-homes`: every diff row has a home (each naming step, else the cascade's step, else the other row; `track.remove`, `plugin.remove`, a stale ref the preview lacks); `plan-actions`: "Approve N of M" with every step ticked, the three `.acts` cells per state; `plan-card`: the default selection, history rows (one badge, detail lines, split, part-of, the note), "Earlier" and "N plans" with plurals; `plan-panel`: card and rows, the link, no ids while closed, the step disclosure with its entities, a cascaded clip under `track.remove` and the "Other changes" row for an entity no step names, the reason row, the refusal and stale rows, capabilities; `plan-bidi`, `i18n-catalogs`) | Y (`plan-review.spec`: every id of acceptance 4 in the window and no pending id, the hot row, a row selects, "Approve 5 of 5", "Applied · r" badge, Select all / none, the reason row (Escape, Enter), the step disclosure; `connection`, `i18n`, `shell-layout` (the right zone scrolls in `.p-scroll`), `shell` (the right zone takes `base.css`'s text styles, the zones not ported keep the pinned ones), `i18n-fit` (the tab, the hearing segments, the link, the action buttons, the badges, the reason field) updated; F: report, the fidelity session submits stale (approved), rejected (the mockup's note) and applied (4 steps) plans before the pending one, no click, the pointer on step 3; side-by-side screenshots of the right zone in en and zh-TW and app-only ones of an auditioned and an applied card) | 13-22, the right zone's frame in every state | 3 | Node (B): `mockup-fidelity` (the six hold tokens, per locale where they differ, applied in `shell.css`; `right-zone.css` linked in the mockup's order after `project-zone.css` and `lower-zone.css`, whose `.tab`, `.seg` and `.stepn` draw the tab row, the hearing switch and the step numbers; the replaced `shell.css` rules gone; the gate report), `ui-tokens` (the ledger lowered to 42 sizes). 8: the screenshots, by eye (maintainer) |
| m5-ui-port-inspector (open) | | | - | - (F: the left zone, report; side-by-side screenshot attached) | every state with the left zone | - | 1-8: not on main. Ports the left zone's markup (2026-11-17), after `m5-ui-port-arrange-canvas` (wave 11), whose `project-zone.css` draws M and S (`.msr`). Unit tests on the structure, the values and formats per locale and the empty state; e2e: volume, pan, mute and solo from the Inspector, one revision each, the strip and the header follow |
| m5-ui-port-track-list | | | Y (`track-list-port`: `.headers` holding `.corner` (`.add`, `.cnt`), the empty marker box and the headers; each header against the mockup's own th() run from mockup.html in a vm (`support/mockup.ts`): `.th` with `--c`, `.col`, `.idx`, `.body`, `.r1` (`.name`, `.msr.m`, `.msr.s`, three empty boxes) and `.r2` (`.db.num`, `.pan.num`, `.hmeter`); `sel`, `muted` (muted and implicitly muted), `.on` from mute and solo; the number, `formatDb` and `formatPan` against fdb/fpan for the mockup's seven tracks; the fidelity ids equal to the mockup's minus the manifest's pending ones, no `marker-head`, record, read, write or ghost id; reduced capabilities; rename renders the input; the count in en (plurals), zh-Hant and zh-Hans with `track-count` as `data-part` and `data-testid`; `header-meters`: a horizontal bar inside each measured `.hmeter` slot, the gradient stops from `tokens.ts`, no draw without a new frame or moved slots; `status-bar`: `about-track-count`; `event-display`, `capabilities`, `plan-bidi` updated) | Y (`arrange.spec`: add with `.add`, rename, select, mute and solo from the list, one revision each; the count follows a placed and a removed clip; every non-pending id of the track-list rule found and no pending one, derived from the manifest; the specs reading the diagnostics row use `about-track-count`; `i18n-fit`: the add label and the count in four locales; F: the track list, report; side-by-side screenshots attached) | every state (01, 02, 06 and 07 for review) | 3 | Node (B): `ui-tokens` (the ledger lowered for `shell.css`), `mockup-fidelity` (the gate is report). The gain keeps the app's "-2.5 dB" format (the mockup writes "−2.5"), as the strip's readout does. Item 7: F report (report-only). Item 8: tour, manual |
| m5-ui-port-toolbar | | | Y (`toolbar-port`: `div.arr-toolbar`'s children in the template's order against the mockup's own block and `tool()` evaluated from mockup.html, tools 1 and 3 as `.b` with the P table's icon and `kbd`, `.on` and `aria-pressed` on the active one, the seven empty boxes of tools 2 and 4 to 9 and, until `m5b-ui-ghosts` landed the pill, the pill's (no role, focus, id or text), the snap field (magnet, label, `<em>` Grid, chevron, `.on`), the grid type field for Bar, Beat and Adapt to Zoom, auto-scroll (the follow icon, the inline padding, `.on`), the labels in en and zh-TW equal to `L()`, the ids minus the pending ones, the edit-basics test ids kept, no media button or Delete clip button, `timeline-error` empty with no refusal, an engine without the commands keeping every box; `info-line-port`: one `span.f` per field in the template's order, the name in the track's colour (`trackColourVar`) with the clip's title (media.name, else the media id), each field its label and `b.num` per locale, the mockup's row for the mockup's clip, the fades' boxes empty at the end, nothing between the edges with no selection, the primary clip of several; `timeline-info-line`: `formatPosition` and `formatLength` (bar.beat.sixteenth.tick, the boundaries at 479, 480, 1920 and 7680 ticks), the mockup's row, `formatDb2` (two decimals, `formatDb`'s sign, rounding and `-inf`), `formatBbt` kept for the top bar and the tooltip; the Pool's tests (`pool`, `Mod+P` as `pool.open`) left with the Pool for `m5b-ui-media`'s row; `capabilities` (no Delete clip button at rest, the boxes kept), `i18n-catalogs` (the new words, the mockup's in en and zh-TW, the old keys gone)) | Y (`arrange.spec`: every id of acceptance 7 in the window and no pending one; tools by click and by 1 and 3, snap by click and J, each grid type from the field's menu, auto-scroll by click and F; the info line follows a move and a left trim in the new formats, empty with no selection; `edit-basics`, `timeline`, `connection`, `i18n`, `i18n-fit` (the tools, fields and info line fields in four locales at both sizes) updated through `support/toolbar.ts` (`chooseGrid`; placing goes through a Media tab row since `m5b-ui-media`, which replaced the Pool and its e2e); F: report, the fidelity session selects the mockup's clip with auto-scroll off; side-by-side screenshots of the project zone in en and zh-TW) | every state (the toolbar and the info line); 31 was the Pool open until `m5b-ui-media` made it the Media tab's state (UI redesign 10.11, 8) | 3 | Node (B): `mockup-fidelity` (the ten hold tokens, nine since `m5b-ui-ghosts` deleted the pill's, per locale where they differ, applied in `shell.css`; the replaced `shell.css` rules gone and no second rule for `.arr-toolbar`, `.seg`, `.b`, `.field`, `.spacer`, `.infoline` or `.f`; the pinned pre-port text styles no longer reach the project zone; the gate report), `ui-tokens` (the ledger lowered to 27 sizes). 10: the screenshots, by eye (maintainer). The empty box of the snap or the grid type field on an engine without the clip commands is the field's height only: their width is the label's, and no permanent `--<part>-empty-w` token is authorised for them |
| m5-ui-port-cleanup | | | Y (`port-cleanup`: every module of app/src/renderer reachable from index.tsx and every exported component rendered by the app, the whole window rendered with the zones' real components holding each `data-part` and `data-region` once; `i18n-catalogs`: every key of `en.ts` named by the renderer or one of four dynamic prefixes; `status-bar`, `plan-bidi`, `inspector-port`, `toolbar-port`: the hook classes gone and the computed class names looked up in literal tables) | Y (`shell.spec`: on the fidelity run's session, `support/fidelity-session.ts`, no id of a pending part in the window and every landed, non-dynamic id the mockup names; F: the whole window, report; side-by-side screenshot of the window attached) | the whole tour retaken once in en, zh-Hant and zh-Hans (manual, at the `ui-redesign-review` gate) | 3 | The component port is finished for M5's parts. Item 1: Node (B), `mockup-fidelity` (the app's links are the mockup's nine then `shell.css`; no selector of `shell.css` is one of `app/renderer/ui`'s outside a media or container query, with the parser's self-check; nothing pinned for unported zones; no comment inside a selector). Item 2: Node (B), `mockup-fidelity` (every class the renderer emits, the literal tables included, has a rule in `app/renderer/ui` or `shell.css`, and every class of `shell.css` is emitted; no computed class name), and unit as listed. Item 3: Node (B), `ui-tokens` (`debt.json` empty and this feature its gate, unconditionally; no literal in the renderer, `shell.css`'s negative ones included; the app-only tokens of 10.7 (4) declared, app-only, and every earlier token held to `test/fixtures/ui-tokens-before-cleanup.json`, a snapshot of origin/main's `tokens.css`; `--focus-ring` once; the focus widths as tokens). Item 4: e2e as listed; Node (B), `mockup-fidelity` (every rule owned, every `--hold-*` token a pending part's). Item 5: Node (B), `mockup-fidelity` (M5's seven gates report, none enforce; check-all and CI keep the report; the rules, the runbook and this matrix say the port is finished). Items 6 and 7: manual, attached to the pull request by the land agent and reviewed by the maintainer by eye |

### M5b Usable release (landed features)

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-bridge-native-client | Y (`plan_methods_test` plan.rollback {revision} after a reopen, both or neither param, not_a_plan, not on main, the stored plan rolled_back with plan.changed; `mcp_adapter_test` rollback_plan's argument) | | | Y (`ws-codec` RFC 6455 vectors; `runtime-client` against the in-process fake engine; `bridge-runner`, `bridge-cli`, `rollback-workflow`, `live-import-pack` against the fake engine (`test/helpers/fake-engine*.js`); G: `runtime-engine`, `live-import-pack` engine case against siann-engine) | 3 (B and G) | - |
| m5b-bridge-cli-coverage | Y (`plan_methods_test` "plan.rollback leaves the render, the media file and its peaks on disk": {plan} in the process and {revision} after a reopen) | | | Y (`import-pack-plan` rejectImportPackPlan units; `bridge-cli-reject`, `bridge-cli-journal`, `bridge-cli-run-flags` (the COVERED table against the option table, the fake engine's refusal and failed launch per --run), `bridge-cli-usage`, `bridge-runner` codes, `ci-workflow` coverage step, `test-matrix`; G: `bridge-cli-run-flags` the three --run against siann-engine and rollback keeping media/, renders/ and peaks/ byte for byte) | 3 (B and G); the coverage gate on ubuntu | - |
| m5b-engine-record | Y (`engine_record_test`, `record_methods_test`, `capture_bank_test`, `recording_test`, `takes_test` (and `[take-names]`: a take's media is named "<track name>_<NN>", 2026-12-27), `realtime_channel_test` input meters, `mcp_adapter_test` record tools and propose stop/locate while recording, `commands_test`/`document_test` `track.set_input`, `cycle_test`, `session_test` head guard, `engine_launch_test` kill-and-recover, wire loopback `track_recording` and a propose agent's stop over the wire) | Y | Y (the same engine tests with JUCE) | | 3 + RTSan | - (1: the real-device half (a JUCE input on hardware) only on the maintainer's bench; 9: no UI) |

Per acceptance item (`m5b-bridge-cli-coverage`): 1 `import-pack-plan` (pending,
defaults, approved, re-rejection refused, tampered without laundering), `bridge-cli-reject`
(the same through the CLI, usage errors and exit codes, approve-plan and
apply-plan refusing a rejected plan); 2 `bridge-cli-journal` (a valid journal,
one case per validator code, `journal_unreadable`, `journal_not_json`, usage),
`bridge-runner` "validateJournal refuses each invalid journal with its error
code"; 3 `bridge-cli-run-flags` (COVERED against `COMMANDS`, `[--run]` in
`--help`, the fake engine per flag, G: each --run against siann-engine); 4
`plan_methods_test` "plan.rollback leaves the render, the media file and its
peaks on disk" (seen failing with a temporary `remove_all` of `peaks/` in the
plan.rollback path), G: `bridge-cli-run-flags` "G: rollback --run against
siann-engine"; 5 `ci-workflow` (the ubuntu coverage step), `bridge-cli-usage`,
`test-matrix` (gaps 5 and 10 closed, the Node bridge rows). Tour states
changed: none.

Per acceptance item (`m5b-bridge-native-client`): 1 `runtime-client` (start,
envelope, `resolveEngineExe`, the source no longer names the Ardour runtime),
`bridge-runner` "runner.js no longer spawns the Ardour command runner",
`bridge-cli` "--engine-dir is an unknown option"; 2 `runtime-client` (refused
token, unknown method, error mapping, failed and cancelled jobs, the engine
exiting mid-request, stop with requests in flight; `client.js` branch coverage
above 57 %); 3 `bridge-runner` (the method sequence, the Node plan hash, the
v1 journal, the rate refusal, the render copied out, a render format,
`inputChannels` or `snapshotRetention` the engine cannot honour refused),
`import-pack-workflow` (the preview format refused when the command file is
built), `rollback-workflow` (a
second process rolls back by revision), G: `runtime-engine` "plan intake,
validate, approve, apply --run and rollback --run against siann-engine"; 4 G:
`runtime-engine`, `live-import-pack` "creates a native session"; 5
`ci-workflow` (the `bridge-engine` job), `check-all-changed` (the `bridge`
step); 6 `skill-docs` (the skills, and no doc still names the engine
checkout or an Ardour session), `test-matrix`, and the PR's list of changed mentions; 7
`plan_methods_test`, `mcp_adapter_test`.

Per acceptance item: 1 `engine_record_test` "engine.devices carries channel
counts ...", "an input reports the channels the device opened ...", "a device
that opens fewer inputs than asked records and meters through device-side
SRC", `record_methods_test` "engine.select_device passes inputId ..."; 2
`commands_test`, `document_test`, `engine_record_test` "arming needs an input
...", "the armed set follows a new head with no tick in between",
`record_methods_test` "record.changed reaches every subscribed connection ...";
3 `engine_record_test` "transport.record needs an armed track ...", "a
recorded impulse lands within one sample ..." (plain, stereo, SRC, latent
insert), "transport.locate while recording ends the take and commits it
first", `engine_launch_test` "a loopback recording over the wire ..."; 4
`record_methods_test`, `realtime_channel_test` "armed tracks' input meters
...", `engine_record_test` "an armed track's input meter is read while
stopped"; 5 `engine_record_test` "an early end is named ...", `recording_test`,
`takes_test`; 6 `engine_launch_test` "a take a kill interrupted ...",
`engine_record_test` "record.recover_take ..."; 7 `capture_bank_test` "The
cycle wrap is suspended ...", `engine_record_test` "a recording from the
right locator on, or without locators, is no loop", `cycle_test`; 8 `record_methods_test` "engine.capabilities lists ...",
`mcp_adapter_test`, the alloc guard linked into `siann_engine_host_tests` and
the realtime tests; 9 none (no UI).

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-monitoring | Y (`document_test`/`commands_test`/`history_test` `track.set_monitor`, `plan_hash_test` set_monitor fixture, `graph_test` `[monitor]` (the INT32_MAX coverage edge values, no input replayed after a switch back), `offline_test` `[monitor]` (bus and send routing, the offline render), `monitoring_test`, `engine_record_test` loopback offset per mode (plain and latent insert), round trip and stopped meter, `live_recompile_test` set_monitor transition, `record_methods_test`, `transport_methods_test` engine.status keys, `mcp_adapter_test`) | Y (`monitoring_test` and `live_recompile_test` with `siann_rt_alloc_guard`) | | Y (`plan-hash` fixture parity; app unit `capabilities`, `i18n-describe`) | 3 | - (no UI: the monitor buttons come with `m5b-ui-recording`; tour states changed: none) |

Per acceptance item (`m5b-engine-monitoring`): 1 `document_test` "A track's
monitor round-trips and is omitted while off"; `commands_test` "track.set_monitor
sets each mode and declares only the track", "track.set_monitor refuses another
value, a bad field and an unknown track"; `history_test` "track.set_monitor is
one revision each; undo restores the mode before it"; `plan_hash_test` "The
track_monitor_steps fixture prepares as track.set_monitor" and Node `plan-hash`
fixture parity over `fixtures/plan/plan-hash.json` (`track_monitor_steps`);
`graph_test` "MonitorInputNode passes the mapped input when open and its port 0
when closed", "MonitorInputNode's coverage check holds at the edge values up to
INT32_MAX", "A stopped context silences the clip player"; `offline_test` "An
offline render ignores a track's monitor mode and renders its clips";
`monitoring_test`
"Input monitoring reaches the output in the same callback, stopped and playing",
"Auto monitoring follows the bank's gate: stopped and armed, or capturing", "A
start through pushLocate keeps monitored input at full level and raises the
clips", "A stopped monitoring graph publishes its meters; a graph without one
stays idle"; `engine_record_test` "auto monitoring follows arming: the input
while stopped and armed", "a monitored track's meter shows its input while the
transport is stopped", "arming needs an input that covers the track's, and
follows the document" (a port near INT32_MAX); `mcp_adapter_test` "execute carries track.set_monitor;
list_commands names it and no tool is added"; app unit `i18n-describe` (the plan
card wording in en, zh-Hant and zh-Hans). 2 `graph_test` "Monitored input
bypasses compensation; the same track's clips stay aligned", "startEdges marks
the edges leaving a source, in compile and recompile"; `offline_test` "A
monitored track's bus input and send skip the compensation; the buses' own edges
keep it"; `monitoring_test` "The
monitored round trip is the device terms plus the monitored path", "Through
device-side SRC the monitored input arrives after exactly the reported terms";
`engine_record_test` "engine.status reports the monitored round trip, null
without an input"; `record_methods_test` "engine.status carries
monitorRoundTripFrames, null without an input"; `transport_methods_test` (the
engine.status keys). 3 `engine_record_test` "a take recorded while monitoring
lands within one sample in every mode" (GENERATE over off, auto and input) and
"a take recorded through a latent insert on the monitored path lands where it
was played" (the same GENERATE over off, auto and input; the monitored round trip
leaves the other track's insert out). 4 `live_recompile_test` "track.set_monitor
while playing goes through the structural transition without a step"; `graph_test`
"Flipping the monitor gate mid-run crossfades without a step", "Switching a
monitored strip back to its clips plays no input a second time"; `monitoring_test`
"Gate flips and a publish while monitoring allocate nothing on the audio thread"
(with `siann_rt_alloc_guard`); `record_methods_test` "engine.capabilities lists
track.set_monitor and features.monitoring"; app unit `capabilities`
(`capabilities-full.json`); tour states changed: none (no UI).

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-punch-count-in | Y (`recording_test` capture window, `capture_bank_test` and `monitoring_test` the gate's window, `count_in_test`, `transport_test` counted start, `punch_test`, `locators_session_test` checkpoint punch, `engine_host_test` punch across rebind, `engine_record_test` punch, pre-roll and count-in on the manual device, `transport_methods_test`, `mcp_adapter_test`, `engine_launch_test` wire case) | Y (`recording_test`, `monitoring_test`, `capture_bank_test`, `count_in_test` and `engine_record_test` with `siann_rt_alloc_guard`) | | Y (`protocol-parity` fixture; app unit `capabilities` over `capabilities-full.json`) | all 3 | - (real-device count-in and punch: the audio-hardware human gate at the milestone exit; no UI until `m5b-ui-recording`; tour states changed: none) |

Per acceptance item (`m5b-engine-punch-count-in`): 1 `recording_test` "a take
with a capture window keeps exactly the frames inside it, mid-block at both ends"
(with the alloc guard); `capture_bank_test` "the monitor gate follows the capture
window: the bank hands it the window"; `monitoring_test` "the monitor gate follows
the capture window to the frame"; `locators_session_test` "The punch flags
round-trip in the checkpoint with the cycle flag", "A checkpoint without punch
reads both flags false"; `engine_host_test` "session.open hands the opened
session's punch flags to the host; pre-roll and count-in are kept";
`engine_record_test` "a take recorded with punch in and out holds exactly the
frames between the locators" (generated input sample by sample, and the loopback
device's record offset), "auto monitoring switches at the punch frames",
"playback runs on after the punch-out and one revision is committed". 2
`punch_test` "pre-roll start frame from the tempo map, clamped at 0", "the
count-in's beats are spaced by the tempo at the held position"; `count_in_test`
"a count-in plays bars x 4 clicks with the playhead held, with the metronome off,
and the playhead starts at the expected frame within one sample" (97 BPM, a start
inside a callback, the alloc guard), "no click outside the count-in while the
metronome is off", "a pause during the count-in ends it with the transport
stopped"; `transport_test` "a start that carries a count-in and a start
position"; `engine_record_test` "pre-roll starts bars before the record position,
clamped at 0, and the take starts at the record position", "a one-bar count-in
then four bars gives a four-bar take that starts at the record position", "the
count-in click is not in the take and not in an offline render", "pre-roll and
count-in apply only from a stopped transport; a stop during the count-in trashes
the takes". 3 `engine_record_test` "punch without locators records as before",
"cycle on: the recording still runs through, no second take" (the range is the
locators entity; no second range exists in the model). 4 `transport_methods_test`
"transport.set_punch, set_preroll and set_count_in reach the port and return the
three states", "punch, pre-roll and count-in refuse bad params before the port",
"... without a port not_supported, a port's no_device passes through",
"transport.changed carries the three states and is published once per actual
change", "... a duplicate requestId is cached and a stale expectedRevision runs
nothing", "engine.capabilities lists set_punch, set_preroll and set_count_in with
features punch, preroll and countIn"; `mcp_adapter_test` "set_punch, set_preroll
and set_count_in wrap their methods one to one under propose" and the propose
tool list; `protocol_parity_test` and Node `protocol-parity` (the tables, the
three schema docs and `capabilities-full.json`); `engine_launch_test` "punch,
pre-roll and count-in set on the wire read back in engine.status". 5 none
(loop takes are `m6b-loop-takes`, below; no UI, tour states changed: none). Under
device-side SRC the count-in is exact in session frames and the punch switches
within one graph block (spec, "Click", "Latency model"); the exact cases run on
the non-SRC manual device.

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-protocol-parity | Y (`protocol_parity_test`, `mcp_adapter_test` `list_plans`, `preview_plan`, `undo`, `redo`) | Y (the same tests) | | Y (`protocol-parity`, `test-matrix`; app unit `capabilities`) | 3 + RTSan | - (tour states changed: none) |

Per acceptance item (`m5b-protocol-parity`): 1 `protocol_parity_test` "every
served method is an MCP tool or a kNotMcp entry ...", "the tool methods and
kNotMcp are disjoint ...", "every kNotMcp entry carries its reason",
"engine.capabilities lists kMethods in its order"; 2 `protocol-parity` (a) to
(h) and its self-test; 3 `protocol-parity` (a), (c) and (h), app unit
`capabilities`; 4 `mcp_adapter_test` "list_plans and preview_plan wrap ...",
"undo and redo are scope_denied under propose ...", "under the trusted scope
undo and redo move main's head ...", "tools/list returns the tools ...",
`protocol_parity_test` for the 19 exclusions; 5 `test-matrix` "section 4 of the
test matrix names the protocol parity tests", "gap 2 ... left the gap list",
"rule 2 of section 8 names the protocol parity tests".

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-master | Y (`document_test`, `commands_test`, `history_test`, `plan_test`, `plan_hash_test`, `master_session_test`, `master_methods_test`, `gesture_methods_test`, `mcp_adapter_test`, `playback_test`, `audition_test`, `click_test`, `offline_test`, `engine_host_test`) | Y (`playback_test` alloc guard with a master gesture) | | Y (`fixture-parity`, `read-model-fixtures`; app unit `read-model`, `capabilities`) | 3 | - (no UI: the master strip stays a meter until `m5b-ui-inserts-master`; tour states changed: none) |
| m5b-engine-buses-sends | Y (`document_test`, `commands_test`, `history_test`, `plan_test`, `plan_hash_test`, `buses_session_test`, `graph_test`, `offline_test`, `playback_test`, `plugin_instances_test`, `realtime_channel_test`, `buses_methods_test`, `gesture_methods_test`, `plugin_methods_test`, `mcp_adapter_test`, `engine_host_test`) | Y (`playback_test` alloc guard with a bus and a send gesture) | | Y (`fixture-parity`, `read-model-fixtures`, `plan-hash`; app unit `read-model`, `plan-diff`, `capabilities`) | 3 | - (no UI: buses reach the mixer in a later UI feature; tour states changed: none) |
| m5b-engine-markers (E-8, UR-9) | Y (`marker_test`, `document_test`, `commands_test`, `history_test`, `plan_test`, `plan_hash_test`, `marker_session_test`, `locators_session_test`, `master_session_test`, `buses_session_test`, `marker_methods_test`, `mcp_adapter_test`, `live_recompile_test`, `cli_test`) | | | Y (`fixture-parity`, `read-model-fixtures`, `plan-hash`; app unit `read-model`, `capabilities`) | 3 | - (no UI: the marker track row stays empty until `m5b-ui-markers`; tour states changed: none) |

Per acceptance item (`m5b-engine-master`): 1 `document_test` "The master
fixture gives the Node bridge's hashes ...", "A v2 document without the master
reads with its hash unchanged ...", "The master entity rejects 0 dB, a wrong id
or schema ...", "A master gain out of range is invalid_gain ...", "The master is
added, modified and removed like any entity"; `commands_test` "master.set_gain
sets the master and declares exactly master:master" (set and set back to 0 give
the original hash), "... refuses a gain out of range and malformed params";
`history_test` "master.set_gain is one revision each; undo and redo ...";
`plan_test` "A plan may set the master gain ...", "A master plan goes stale on a
master change and not on session.rename", "Rolling back a plan that set the
master back to 0 dB restores it"; `plan_hash_test` and the fixtures
`master_write_set` / `master_with_another_id`; `master_session_test` (checkpoint,
journal replay, journal record, a bundle after set and set back to 0);
`master_methods_test` (execute, session.changed to a second connection, fetch,
sync and its chunk boundary, plan.preview `before: null` / `after: null`);
`mcp_adapter_test` "execute and a plan carry master.set_gain ..."; app unit
`read-model` "(e) master:master parses ...". 2 `gesture_methods_test` "the
master target takes gain only ...", "a master gesture with no entity starts at
0 ...", "a master gesture that never moved ...", "the master target follows a
track fader's lease rules"; `playback_test` "A master gesture moves the sound
without a recompile ..."; `audition_test` "A master gesture ended while a
proposal is heard ..."; `engine_host_test` "a master gesture through the port
...". 3 `playback_test` "compileForPlayback has a master:master gain slot ...",
"Realtime at master -6 dB is sample-identical to renderOffline ..." (null test),
"A master.set_gain revision reaches the audio thread as a parameter set ...",
"The master meter reads the post-gain level ..."; `offline_test` "A render at
master -6 dB is the 0 dB render scaled ...", "A master at minus infinity renders
silence", "A document without the master renders bit-identically ...";
`click_test` "The click level is unchanged by a master gain of -6 dB". 4
`master_methods_test` "engine.capabilities lists master.set_gain and
features.masterGain", plan.preview and the second connection above;
`mcp_adapter_test`; app unit `capabilities`.

Per acceptance item (`m5b-engine-buses-sends`): 1 `document_test` "The buses
fixture gives the Node bridge's hashes ...", "Empty bus and send fields are
omitted ...", "validate() checks bus and send references, order and ranges", "A
cyclic bus output chain is routing_cycle"; `commands_test` "bus.add adds a stereo
bus ...", "The bus edits change one field ...", "bus.set_output refuses a route
that reaches the bus itself ...", "track.set_output routes a track ...",
"send.add and the send edits declare exactly their entities", "bus.remove removes
its sends and slots and routes its inputs to the master in one revision",
"track.remove cascades the track's sends", "commandCascades lists ...";
`history_test` "One undo of bus.remove restores ..."; `plan_test` "Plan entity
sets accept bus and send refs", "A bus plan goes stale when the bus changes",
"Rolling back a plan that added a bus restores the bus order ...";
`buses_methods_test` command.list cascades and routing_cycle. 2 `offline_test`
"PDC null: a latent track insert and a send to a bus with a latent insert", "PDC
null: a three-level bus chain ...", "A post-fader send follows the track's gain
and pan; a pre-fader send does not", "Track mute silences both kinds of send
...", "Solo with buses and sends follows the Channels and I/O rules";
`plugin_instances_test` "PDC nulls in realtime across a send and a three-level bus
chain with latent inserts"; `playback_test` "Realtime with buses and sends is
sample-identical ...", "Realtime through a three-level bus chain ...";
`graph_test` SendNode cases. 3 `gesture_methods_test` "bus:<id> takes gain and
send:<id> takes level ...", "a bus gesture commits one bus.set_gain ...", "bus
and send targets follow a track fader's lease rules"; `playback_test` "Bus gain
and send level gestures move the sound with no recompile ...", "No allocations on
the audio thread during bus and send gestures"; `engine_host_test` "bus and send
gestures through the port"; `playback_test` "A bus meter reaches the dispatcher
under bus:<id> ..." and `realtime_channel_test` "the meter legend lists every bus
as bus:<id> ..."; `document_test` (slot with both or neither owner),
`commands_test` "plugin.insert takes exactly one of trackId or busId";
`plugin_methods_test` "plugin.instantiate takes exactly one of trackId or busId
...". 4 `buses_session_test` "A v2 bundle opens with every recorded hash ...", "A
bundle with buses and sends replays to identical hashes"; `buses_methods_test`
"plan.preview shows buses and sends with before and after", "engine.capabilities
lists features.buses and features.sends ...", sync chunks; `fixture-parity`,
`read-model-fixtures`, `plan-hash`; app unit `read-model` "(f) bus and send refs
parse ...", "the buses model fixture syncs ...". 5 none (no UI).

Per acceptance item (`m5b-engine-markers`): 1 `marker_test` "The markers
fixture gives the Node bridge's hashes and round-trips under JCS", "validate()
checks marker ranges with invalid_marker", "validate() reports a stored
display-unsafe marker name as invalid_name", "Marker numbers are unique per kind
(marker_number_taken)", "Markers are added, modified and removed like any
entity", "Marker JSON rejects a wrong schema, unknown fields and wrong types";
`commands_test` "marker.add adds a position or cycle marker and declares exactly
marker:<id>", "marker.add without a number takes the lowest free one of its
kind", "marker.add refuses a taken number, a used id and bad values",
"marker.move keeps number and name, resizes only a cycle marker", "marker.rename
sets the name, empty included, ...", "marker.add and marker.rename refuse a
display-unsafe name with invalid_name", "marker.remove removes the marker ...",
"Marker commands pass the declared-effects check inside a transaction";
`history_test` "Each marker command is one revision; undo and redo restore the
exact entity and document hash", "A branch whose marker.add left the number out
conflicts when main took that number", "Rolling back a plan that removed a
marker whose number was taken since is rollback_conflict"; `plan_test` "A plan
with marker steps writes marker refs, applies and rolls back", "A marker plan
goes stale when its marker changes after submit, not on a rename", "A marker.add
plan whose number main took meanwhile is stale, not applied as another marker";
`marker_session_test` "Markers survive a checkpoint and reopen, and journal-only
replay" (journal lines of type `marker`); `marker_methods_test` "marker commands
through command.execute reach a second connection as session.changed", "Marker
errors pass through command.execute and change nothing"; `mcp_adapter_test`
"execute runs marker.add, submit_plan carries a marker step; list_commands names
them"; `live_recompile_test` "A marker revision during playback publishes no new
graph". 2 `marker_test` "v1, v2 and v3 fixtures read with every entity and
document hash unchanged", "A v1, v2 or v3 document that carries markers is
unknown_field", "A document without markers writes v4 without a markers
member"; `marker_session_test` "A literal v3 bundle opens with its recorded
hashes, has no markers and is written as v4" (session.json and journal.ndjson
written by siann-cli built from beefbbc3, embedded verbatim); `document_test`,
`locators_session_test`, `master_session_test` and `buses_session_test` assert
the written v4; `fixture-parity` "the markers model fixture matches its Node
generator and keeps every v3 hash". 3 `marker_methods_test` "plan.preview shows
a marker with before and after", "command.list and engine.capabilities list the
marker commands; features.markers is true", "session.sync lists markers after
the master; session.fetch returns marker:<id>", "A sync chunk boundary keeps
markers after every other entity"; `plan_hash_test` "A writeSet may name a
marker; the vector hashes as in Node"; `cli_test` "The command catalog is
listed"; `read-model-fixtures` "the marker steps add, move, rename and remove
marker:mk_cyc and hash with src/hash"; `plan-hash` "a marker ref is accepted in
the entity sets ..."; app unit `read-model` "(i) marker refs parse, sync as a
table and follow session.changed", "the markers model fixture syncs with its
document hash", `capabilities` "has(method) and feature(name) over the full and
the reduced capabilities". 4 none (no UI; no token, CSS, mockup or tour change,
and `marker-track` stays pending in the fidelity manifest).

| Feature | N | R | U | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-plan-metadata (E-7, E-14) | Y (`plan_hash_test`, `plan_test` `[metadata]`, `plan_methods_test` `[metadata]`, `mcp_adapter_test` `[metadata]` and DELETE, `agent_methods_test`, `transport_methods_test` engine.status keys) | Y | Y (`capabilities`, `session-client` (18b)) | Y (`plan-hash`, `read-model-fixtures`) | 3 | - (7: no UI, no tour state) |

Per acceptance item: 1 `plan_methods_test` "plan.submit refuses a title or
intent outside the limits with invalid_plan_metadata" (200 and 201 bytes, a
multi-byte title in bytes, LF, CR, tab, C0 and C1 controls, empty and non-string,
intent 2,000 and 2,001; nothing listed, no `plan.changed`), "plan.status,
plan.list and plan.changed carry title, intent and actor" (also the resubmission
that keeps the first title), `plan_test` "Submit stores the title, intent and
actor; a resubmission keeps the first", "Submit refuses a title or intent outside
the limits ...", `plan_hash_test` "A plan with and without title, intent and
actor has the same planHash", Node `plan-hash` "a plan hashed with and without a
title ..." over `fixtures/plan/plan-hash.json` (`titled_plan`, `plan_with_intent`,
`plan_with_actor`, `non_ascii_title` and the malformed-metadata invalid cases);
2 `plan_methods_test` "The actor of a UI submission comes from the auth frame,
never from the params" (default, sanitised, malformed client; `actor`, `kind`,
`name`, `owner` params are `invalid_params`), `mcp_adapter_test` "submit_plan
stores title, intent and the actor from clientInfo.name", "the MCP actor's name:
the default without clientInfo, sanitised otherwise", `plan_test` "A sub-plan
keeps its parent's title, intent and actor; approve and apply ignore them",
`plan_methods_test` "plan.changed and plan.status carry the rejection note; a
split keeps the parent's metadata"; 3 the same test (`plan.reject {note}` and
partial approval's "partially approved as ..."); 4 `agent_methods_test`
"engine.status lists no agent before initialize, then the MCP session's agent",
"a second client sees agent.changed on connect, action, idle, reconnect and
DELETE" (marker in the arguments never in the payload, the injected steady
clock), "past agentsRetained the oldest disconnected agent is forgotten",
`mcp_adapter_test` "DELETE /v0/mcp ends the session; without the header it is
400"; 5 `agent_methods_test` "engine.capabilities lists planMetadata, agents and
the agent limits", `mcp_adapter_test` "tools/list: submit_plan takes a title of
200 and an intent of 2000 at most", Node `read-model-fixtures` "the unmodelled
events ...", app `session-client` (18b) and `capabilities` (`capabilities-full.json`
with both features, `capabilities-reduced.json` without); 6 the tests above;
7 none (no UI).

Display-unsafe metadata (security fix after #121; `plan-v1.md`, "Metadata"):
`plan_test` "Submit refuses bidi formatting, line separators and invalid UTF-8
in a title or intent" (each of U+061C, U+200E, U+200F, U+202A to U+202E, U+2066
to U+2069, U+2028 and U+2029 in a title and an intent; six malformed UTF-8
sequences; CJK, Hebrew, Arabic and emoji with a ZWJ pass), `plan_methods_test`
"plan.submit refuses a title or intent outside the limits ..." (RLO, RLI, RLM,
ALM, LS, LRO and PS through the protocol), `mcp_adapter_test` "the MCP actor's
name ..." (bidi formatting and separators stripped, CJK and emoji kept), app
`plan-bidi` (the card's lead and rejection note, step text, stale reasons and
the audition banner render with `dir="auto"` and `unicode-bidi: isolate`). Node
has no mirror: `src/hash/plan-hash.js` checks only the metadata's shape.

| Feature | N | R | U | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-clip-fades (UR-6, the fade half of E-9) | Y (`document_test` `[fades]`, `session_test` pre-fade bundle, `commands_test` `[fades]`, `history_test` `[fades]`, `plan_hash_test`, `graph_test` `[fades]`, `offline_test` `[fades]`, `playback_test` `[fades]`, `cycle_test` `[fades]`, `live_recompile_test` `[fades]`, `plan_methods_test` `[fades]`, `mcp_adapter_test` `list_commands`) | Y (`cycle_test` alloc guard with faded clips) | Y (`read-model`, `capabilities`, `edit-commands` fades) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`) | 3 | - (no new method, so no MCP tool (rule 2): the command goes through `execute` and plans; 4: no UI, tour states changed: none) |

Per acceptance item (`m5b-engine-clip-fades`): 1 `document_test` "A clip
without fades keeps its literal pre-fade JSON and hash", "The fades fixture
round-trips with the Node bridge's hashes", "A malformed fade is rejected when
the clip is read", "validate reports invalid_fade ..."; `session_test` "A bundle
whose journal and checkpoint are literal pre-fade text opens ..."; `commands_test`
"clip.set_fade sets either side ...", "clip.set_fade refuses ...", "clip.trim
shortens fades that no longer fit ..."; `history_test` "clip.set_fade is one revision ...". 2
`graph_test` "ClipPlayerNode applies the fade formula ...", "A faded clip renders
the same for any block size"; `offline_test` "The offline render of a faded clip equals the
curve's formula within one LSB at 24 bit"; `playback_test` "Realtime output of
faded clips is sample-identical to renderOffline ..."; `cycle_test` "A locate
into the middle of a fade ...", "A cycle that starts inside a fade in and ends
inside a fade out ...", the alloc guard; `live_recompile_test` "A fade-only edit
replaces the track's stream ...". 3 `plan_methods_test` "engine.capabilities
lists clip.set_fade and features.clipFades ...", "plan.preview of a clip.set_fade
step ...", "command.execute of an over-long fade answers invalid_fade";
`mcp_adapter_test`; `plan_hash_test` and Node `plan-hash` over
`clip_set_fade_step`; Node `read-model-fixtures`; app unit `read-model`,
`capabilities`. 4 app unit `edit-commands` "split carries a faded clip's fades ...",
"duplicate and copy carry both fades ...". 5 none (no UI).

| Feature | N | R | U | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-track-notes (UR-17) | Y (`document_test` `[notes]`, `commands_test` `[notes]`, `history_test` `[notes]`, `plan_hash_test` `[notes]`, `session_test` `[notes]`, `track_notes_test`, `mcp_adapter_test` `[notes]`, `live_recompile_test` `[notes]`, `cli_test` catalog) | | Y (`read-model`, `capabilities`, `i18n-describe`, `plan-bidi`) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`) | 3 | - (no new method, so no MCP tool (rule 2): the command goes through `execute` and plans; 5: no UI, tour states changed: none) |

Per acceptance item (`m5b-engine-track-notes`): 1 `commands_test` "track.set_notes
stores the text and declares only the track", "... accepts 16,384 bytes and
refuses more as invalid_notes", "... refuses malformed UTF-8 as invalid_notes",
"... keeps tab, LF and CR and refuses other controls and bidi characters",
"... refuses malformed params and an unknown track", "A bad track.set_notes step
in a transaction names the step and applies nothing"; `history_test`
"track.set_notes is one revision; undo restores ...", "Undoing a track.remove
brings the track's notes back"; `live_recompile_test` "A notes edit during
playback does not recompile and sets no parameter"; app unit `i18n-describe`
"a set-notes and a clear-notes step name the track and never print the notes"
and `plan-bidi` "every name in a step sentence is its own isolate ..."; `track_notes_test`
"track.set_notes through command.execute is one revision, published as
track:<id> to a second connection", "plan.preview of track.set_notes ...",
"plan.propose of a track.set_notes step ..."; `mcp_adapter_test` "submit_plan
and execute carry track.set_notes ...". 2 `document_test` "The notes fixture
gives the Node bridge's hashes ...", "A track without notes serializes as before
...", "Track notes must be a string of 1 to 16,384 ...", "validate reports
invalid_notes ...", "Track notes refuse control and bidi formatting characters
..."; `session_test` "A literal bundle from before track notes
opens with its hashes ...". 3 `session_test` "Track notes survive a checkpoint
and reopen, and a journal replay without one"; Node `plan-hash` and
`plan_hash_test` over `track_notes_steps`; Node `read-model-fixtures` and
`fixture-parity` (the generators); app unit `read-model` "the notes model
fixture ...", "(g) track notes follow session.changed ...". 4
`track_notes_test` "engine.capabilities and command.list list
track.set_notes", "Bad notes answer invalid_notes ...", "A plan step with a
bidi character in its notes answers invalid_notes with the step index"; app unit
`capabilities`; `docs/schemas/protocol-engine-v0.md` "Track notes". 5 none (no
UI).

Display-safe names (follow-up to #123; `protocol-engine-v0.md`, "Names"):
`commands_test` "track.add and track.rename ...", "media.add and media.rename
...", "bus.add and bus.rename ...", "session.rename ...", "plugin.insert refuses a display-unsafe descriptor
name ..." (RLO, LRI, PDI, ALM, LRM, LS, LF, NEL and a malformed byte, each
`invalid_name`; Hebrew, CJK and emoji pass) and "A transaction stops at the
step whose name is unsafe"; `document_test` "Validation refuses display-unsafe
names as invalid_name" (root, track, media and bus) and "Opening a document with a
display-unsafe name is invalid_document" (a crafted v1 document with the
character in a track, the session, a plugin slot and a media name);
`session_create_test` "session.create refuses an unsafe given name and strips
one taken from the folder"; `media_import_test` "The media name drops control
and display-unsafe characters from the file name"; Node `display-name` (the
import-pack manifest refuses them in session, track and region names; the
DAW-pack intake strips them from names it derives from file names); app
`plan-bidi` (each name in step text, stale reasons, refusal lines and diff rows
is wrapped in U+2068 ... U+2069 in every locale; the track list, inspector,
mixer strip and session name isolate the name they show).

| Feature | N | R | U | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m5b-engine-load-loudness (E-13, UR-14) | Y (`loudness_test` (new `siann_dsp_tests`), `load_window_test`, `graph_driver_test` `[loudness]` `[load]`, `realtime_channel_test` `[loudness]`, `transport_methods_test` `[loudness]` `[load]`, `mcp_adapter_test` `[loudness]`, `engine_host_test` `[loudness]` `[load]`) | Y (`loudness_test`, `load_window_test`, `graph_driver_test` alloc guard under `ScopedRealtimeThread`; RTSan build) | Y (`capabilities`, `meter-frames` "a SLUD frame is not an SMTR frame") | Y (`protocol-fixtures` loudness frames) | 3 + RTSan | - (6: no UI, no tour state) |
| m5b-engine-agent-requests (UR-16; gate `agent-request-shape`) | Y (`agent_requests_test`, `mcp_adapter_test` `[requests]`, `plan_methods_test` `[metadata]` request link) | Y | Y (`capabilities`, `session-client` agent requests) | - | 3 | - (7: no UI, no tour state) |

Per acceptance item (`m5b-engine-load-loudness`): 1 `load_window_test` "LoadWindow
publishes the average and the peak of a full second of device frames", "LoadWindow
reports nothing before the first full window", "LoadWindow: unmeasured callbacks
contribute nothing", "LoadWindow: blocks of different sizes weigh by their period",
"LoadWindow: reset clears ...", "LoadWindow: record does not allocate on a realtime
thread"; `graph_driver_test` "The driver reports DSP load from the callback clock"
(alloc guard, restart on start); `transport_methods_test` "engine.status carries
load {average, peak} as numbers from the port"; `mcp_adapter_test` "engine_status
passes the DSP load through"; `engine_host_test` "engine.status load is the
driver's and 0 once the device is gone"; 2 `graph_driver_test` "The loudness meter
reads the master output before the click" (equal readings with the click on, equal
to a reference meter over the device output), "The master gain at -6 dB lowers the
loudness by 6 LU", "A locate and a transport stop do not restart the integrated
value; a reset request does"; `loudness_test` "reset restarts the integrated value
and leaves momentary and short-term"; `realtime_channel_test` "the publisher sends
SMTR then SLUD per tick with a subscriber"; `transport_methods_test`
"meter.reset_loudness calls the port once and answers {}", "meter.reset_loudness: a
duplicate requestId is cached ...", "meter.reset_loudness is not_supported without
a transport port ..."; `engine_host_test` "a -23 dBFS 1 kHz tone through the engine
reads -23 LUFS, and -6 dB of master gain 6 LU less", "a realtime client receives
loudness frames while the session plays", "engine.select_device keeps the
integrated value; meter.reset_loudness returns it to -inf"; `engine_launch_test` "a
client on the fake device plays ..." (the loudness frame over the wire); 3
`loudness_test` "EBU Tech 3341 case 1: ...", "EBU Tech 3341 case 2: ...", "EBU Tech
3341 gating cases 3 to 5 read -23.0 LUFS integrated" (each at 44.1, 48 and 96 kHz),
"the 48 kHz K-weighting equals the table of BS.1770-4 Annex 1", "silence reads minus
infinity on all three values", "silence after a signal: ...", "the readings do not
depend on the size of the process() calls"; `graph_driver_test` "The loudness meter
runs at the session rate behind device-side SRC"; `realtime_channel_test` "loudness
frames match the shared fixture byte for byte" (negative infinity as `00 00 80 ff`);
the engine-level reading in `engine_host_test` above; 4 `realtime_channel_test`
"with no subscriber the publisher never reads the loudness and sends no frame";
`graph_driver_test` "The loudness history survives a graph swap and a device
change", "Before the first start the loudness reads minus infinity"; `loudness_test`
"process, processSilence and reset do not allocate on a realtime thread"; 5
`transport_methods_test` "engine.capabilities lists meter.reset_loudness with
features load and loudness", `mcp_adapter_test` "meter.reset_loudness is no MCP tool
and the adapter lists its exclusion", app unit `capabilities` (`capabilities-full.json`
with the method and both features) and `meter-frames` "a SLUD frame is not an SMTR
frame and is ignored", Node `protocol-fixtures` (fixture, layout, doc rows); the
schema docs; 6 none (no UI).

Per acceptance item (`m5b-engine-agent-requests`): 1 `agent_requests_test` "agent.request from the UI returns
the pending request with the stamped context; a second client sees
agent.request_changed", "the text is 1 to 4,000 code points of display-safe
UTF-8; selection ids are checked; the 17th open request is agent_busy",
"agent.request to an unknown or disconnected agent is agent_not_connected",
"the request methods belong to one credential: scope_denied otherwise"; 2
"next_request returns the oldest pending request at once and marks it taken",
"next_request parks with an empty queue: a later request, the wait, a second
call and the clamp", "a retry of next_request with the same id returns the same
request; an empty poll is no action", "answer_request: a message, a decline, a
plan the agent submitted; the refusals", "plan.submit {request} links the plan
and answers the request; the head revision is unchanged", `plan_methods_test`
"a plan submitted with a request has the hash of the same plan without it",
`mcp_adapter_test` "tools/list: next_request and answer_request are propose
tools; submit_plan takes a request"; 3 "agent.cancel_request cancels an open
request; next_request does not deliver it", "DELETE, idle and session.open
expire the open requests", "agent.requests lists the open requests and the last
16 closed ones"; 4 "plan.submit {request} ..." (plan `validated`,
`session.inspect`'s head unchanged); 5 the gate's resolution in the manifest;
6 "engine.capabilities lists the request methods, features.agentRequests and
the request limits", app `capabilities` (`capabilities-full.json`) and
`session-client` "agent.request, agent.cancel_request and agent.requests go out
as typed calls; agent.request_changed reaches a listener"; 7 none (no UI).

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5b-ui-signature | | | Y (`signature`: `TIME_SIGNATURE`, `formatSignature`, the ruler, snap, `parsePosition`, the position and locator formats against it, the sources that import the metre and no second declaration or 4/4 literal; `top-bar`: the Sig cell's markup, value, tooltip, name and no control, the hold gone; `transport-controls`: the 4/4 sentence left the position display; `key-preset`: Shift+C unbound; `i18n-catalogs`) | Y (`transport.spec` "the Sig cell reads 4/4 ...": text, tooltip, Shift+C and a click send nothing and change no revision; `shell-layout.spec` "the top bar gives way at 1300 and 1100 px ...": shown at 1440 and 1280, hidden at 1080; `i18n-fit` the cell and its value at 1440x900 and 1024x700 in four locales) | report (gate `m5b-ui-signature`; `mockup-fidelity.test.js` checks the gate, the hold token's removal and the 1100 px rule) | the top bar in every state; appends none | 3 | - |

Per acceptance item (`m5b-ui-signature`): 1 none (a decision); 2 app unit
`signature` "musical-time holds the metre ...", "the bar maths agrees with the
signature ...", "the Sig cell and the bar maths import the metre ...", `top-bar`
"the Sig cell is the mockup's markup ..."; 3 `top-bar` (no role, tabindex,
button or handler; the tooltip), `transport-controls` "with no device the
rendered buttons ...", `key-preset` "Shift+C is unbound ...", e2e `transport`
"the Sig cell reads 4/4 ..."; 4 e2e `shell-layout` "the top bar gives way at
1300 and 1100 px ...", `mockup-fidelity.test.js` "the small-window breakpoints
..."; 5 `i18n-catalogs`, e2e `i18n-fit`; the tour (no new state); 6 `top-bar`
(structure against mockup.html line 237), e2e `transport` (the id in the
window), `mockup-fidelity.test.js` "the chrome's gate is report ..." (gate
`report`, no `--hold-display-signature-w`), the side-by-side screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5b-ui-plan-metadata | | | Y (`plan-store`: title, intent and actor kept, a rejected plan.changed with its note merged with no request, an event without a note re-reads, approved re-reads; `plan-name`: the title, the first step and "N steps", M5 wording without the feature, generic; `agents`: engine.status and agent.changed parsed, the shown agent, the row's words, a catalog entry per MCP tool of `protocol-mcp-v0.md` in three locales, cleared without an engine, nothing requested without the feature; `plans-tab`: the agent row, title and intent against mockup.html, the three empty boxes with reduced capabilities, an untitled plan, "No agent connected"; `plan-panel`, `plan-card`: history titles, the actor in the detail, the rejection note; `audition-banner`, `toast-arrivals`: the title; `plan-bidi`: isolates; `i18n-catalogs`) | Y (`plan-review.spec` "the agent row, the title and the intent ...": an MCP client named mix-assistant, agent.changed without a reload, toast, history row, reject note, banner, DELETE /v0/mcp; "with reduced capabilities ...": the ids absent, the empty boxes, the same boxes for right-tabs, .p-scroll and plan-summary; `i18n-fit` the row and the titled card in three locales at 1440 and at the right zone's minimum; `mockup-fidelity.spec` the three ids) | report (gate `m5b-ui-plan-metadata`; `mockup-fidelity.test.js` checks the gate, the hold tokens' removal, the calc rules and the unmasked history rows) | 13 to 22, 41 | all three | - |
| m5b-ui-project (UR-4) | | | Y (`projects`: the recent list and the launch choice; `app-menu`: the renderer's menu model and main's template; `key-preset`: Mod+N/O/S, `studio.setup` and `project.openRecent.*` unbound; `project-controller`: New, Open, Save, the refusals, no shell port; `saved-mark`; `session-client`: the session epoch; `studio-setup`: rows, select, restore, status fields, SRC, capability; `transport-controls`: the no-device way into Studio Setup; `top-bar`: the name and the mark; `start-view`; `renderer-sources`, `i18n-catalogs`, `i18n-no-literals`, `test/ui-tokens.test.js`) | Y (`project.spec`: start view, New by Ctrl+N (since `m5c-ui-start-projects` through the start view's form, no save dialog), relaunch on the last bundle, start view when it is gone (since `m5c-ui-start-projects` the gone bundle is listed as missing, never dropped), the native menu in en and zh-TW, Open Recent, one `session.save` per Ctrl+S, the lock refusal with the path, the saved mark across Save and a relaunch, criterion B's document hash round trip, `SIANN_SESSION_DIR`; `studio-setup.spec`: the fake device's channels, a selection and the status fields, the no-device tooltip and click, a refused open without a second select; `plain-tab.spec`: no start view, no New or Open; `i18n-fit` the new controls in four locales) | report (no part of `manifest.json` is this feature's; the top bar's session name changes in every state) | the top bar's title in every state; appends 29 (start view) and 30 (Studio Setup) | 3 | - (6: the restore after a refused open from a running device is unit only, section 3.2) |

Per acceptance item (`m5b-ui-plan-metadata`): 1 `plan-name`, `plans-tab`,
`plan-panel`, `audition-banner`, `toast-arrivals`, e2e `plan-review`; 2
`agents`, `plans-tab`, e2e `plan-review` (connected, idle, the tool's wording,
disconnected); 3 `plan-store` (no request), `plan-card`, e2e `plan-review`
(the note on the card); 4 `plans-tab` (reduced capabilities, an untitled plan),
`mockup-fidelity.test.js` (calc rules, no hold token), e2e `plan-review`
(reduced capabilities, the same boxes); 5 e2e `mockup-fidelity.spec` with
`support/fidelity-session.ts`; 6 `i18n-catalogs`, `agents` (the tool catalog),
the tour (13 to 22, 41); 7 `plans-tab` (structure against mockup.html lines
306, 311, 312), e2e `plan-review` and `mockup-fidelity.spec` (the ids in the
window), `mockup-fidelity.test.js` (gate `report`, history rows unmasked), the
side-by-side screenshots by eye.

Per acceptance item (`m5b-ui-project`): 1 app unit `key-preset` "New, Open and
Save are Cubase's keys ...", `app-menu` (the model in three locales, the
template's accelerators, `registerAccelerator: false`, `triggeredByAccelerator`),
`project-controller` "without a shell port ...", `renderer-sources`, e2e
`project` (c), `plain-tab`; 2 `project-controller`, `session-client` "the
session epoch ...", e2e `project` (a) and (d); 3 `projects` "launchSession ...",
e2e `project` (b) and (g); 4 `saved-mark`, `top-bar`, `status-bar` "the saved
revision is the saved mark's baseline ...", e2e `project` (c) and (e) (the status
bar's saved revision with the mark);
5 e2e `project` (f); 6 `studio-setup`, `transport-controls` "with no device and
Studio Setup ...", e2e `studio-setup`; 7 `i18n-catalogs`, e2e `i18n-fit`, the
tour (29 and 30, the top bar of every state).

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5b-ui-meter | | | Y (`loudness-frames`: SLUD decoded byte-exact from `fixtures/protocol/loudness-frames.json`, -Infinity included, wrong magic, version and length rejected, decodeMeterFrame still null for SLUD; `realtime-client`: SLUD reaches the LoudnessStore and its listener and is no meter frame, cleared on disconnect, a stale channel's frame dropped; `loudness-store`: plain object, -inf on clear, no React API; `i18n-format`: formatLufs and formatLoadPercent, the bar's width clamped; `engine-status`: load parsed, published on its own channel, a load-only poll notifies no snapshot listener, null without features.load; `top-bar`: DSP load against mockup.html line 242, the binding writes width, text and tooltip, the empty box with reduced capabilities; `strip-port`: the master's loudness row against line 201, the empty .panrow without the feature; `meter-tab`: the tab against line 303, the empty box, the panel's wells, peak value, readouts and reset (one meter.reset_loudness), no loudness value in React; `mixer-meters`: the loudness texts written from the frame callback, the tab's master channels, no frame while idle or hidden; `layout`: the meter tab kept, the view's fallback to plans; `i18n-catalogs`) | Y (`meter.spec`: the DSP load follows the poll, the master's LUFS-S while playing and -inf after stop, the Meter tab's panel and its reset on the wire, reduced capabilities (ids absent, empty boxes at the tokens' widths, neighbours unmoved), gone at 1280 px; `shell-layout.spec` the top bar at 1440, 1301, 1280 and 1080 px with the DSP load; `mixer.spec` and `transport.spec` zero commits while playing; `i18n-fit` the DSP load, the Meter tab, the loudness row and the panel in four locales) | report (gate `m5b-ui-meter`; `mockup-fidelity.test.js` checks the gate, the holds' removal and the two empty-width tokens; `ui-tokens.test.js` no literal) | every state (top bar), the MixConsole states (master strip); appends 40 | all three | - |

Per acceptance item (`m5b-ui-meter`): 1 app unit `engine-status`, `top-bar`,
e2e `meter.spec` (the DSP load follows the poll); 2 `loudness-frames`,
`realtime-client`, `loudness-store`, `i18n-format`, `strip-port`, `meter-tab`,
`mixer-meters`, e2e `meter.spec` (LUFS-S while playing and -inf after stop; the
Meter tab and its reset); 3 `meter-tab`, `mockup-fidelity.test.js` (shell.css
rules with existing tokens), `ui-tokens.test.js`; 4 `top-bar`, `meter-tab`,
`mockup-fidelity.test.js` (the empty-width tokens and the 1300 px rule), e2e
`meter.spec` (reduced capabilities; 1280 px), `shell-layout.spec`; 5
`i18n-catalogs`, e2e `i18n-fit`, `ux-tour` (state 40); 6 `top-bar`, `strip-port`,
`meter-tab` (structure against mockup.html lines 242, 201 and 303), e2e
`meter.spec` (the ids in the window), `mockup-fidelity.test.js` (gate `report`, no
hold token), the fidelity report and the side-by-side screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5b-ui-composer | | | Y (`composer-keys`: Enter and numpad Enter send, Shift+Enter breaks the line, nothing while composing or on keyCode 229, an empty or whitespace-only text never sends, the limit in code points (4,000 Chinese characters pass, 4,001 do not); `request-store`: seeded from agent.requests (open oldest first, then the last closed), agent.request_changed through every state, the shown set, a send and dismiss clear the closed one, a reconnect reloads, one select signal for a request answered with a plan and none for one already answered at load, the state words; `composer`: the box against mockup.html line 335 with the textarea inside the first span, disabled with its reason on the wrapper, the empty box without the feature, the request rows (state, cancel, the agent's message, a refusal line per code); `key-dispatcher`: from a text field Space, Delete, digits, Mod+Z and numpad Enter resolve to nothing, the focus keys to their commands; `plans-tab`: composer is no longer pending; `i18n-catalogs`) | Y (`composer.spec`: sent, taken, answered by a plan that shows as needing review with the head unchanged until Approve, declined with its message, cancelled from the row, answered with a message; the IME Enter and Escape; the keys from the box; `agent_busy` on the 17th; disabled with no agent and after DELETE /v0/mcp, the open request expired; reduced capabilities: no part, the same boxes; the box at the mockup's one-line height, growing with Shift+Enter to four lines, then capped and scrolling, and back to one line once sent; `i18n-fit` the box, send, state texts, cancel and dismiss in four locales; `mockup-fidelity.spec` the id) | report (gate `m5b-ui-composer`; `mockup-fidelity.test.js` checks the gate, the hold token's removal, the empty box's calc rule and the field's growth rule: one-line min-height, four-line max-height, `field-sizing: content`, `overflow-y: auto`) | every state on the Plans tab (01 to 04, 06 to 27, 31), 42 | all three | - |

Per acceptance item (`m5b-ui-composer`): 1 `composer-keys`, `key-dispatcher`,
`composer`, e2e `composer.spec` (send, Shift+Enter, IME, keys, `agent_busy`,
the selection in the request, the growth to four lines and the scrolling), `mockup-fidelity.test.js` (the field's growth rule); 2 `request-store`, `composer`, e2e
`composer.spec` (the states, cancel, dismiss, the message); 3 `composer`, e2e
`composer.spec` (no agent, DELETE /v0/mcp); 4 `composer`, e2e `composer.spec`
(reduced capabilities, the same boxes), `mockup-fidelity.test.js` (the calc
rule); 5 e2e `composer.spec` with the MCP client of `support/seed.ts`; 6
`i18n-catalogs`, e2e `i18n-fit`, the tour (42 and the states on the Plans tab);
7 `composer`, `plans-tab` (structure against mockup.html line 335), e2e
`composer.spec` and `mockup-fidelity.spec` (the id in the window),
`mockup-fidelity.test.js` (gate `report`, no `--hold-composer-h`), the
side-by-side screenshots by eye.

| Feature | U | E | F | B | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m5b-ui-ghosts (P2-1, P2-2) | Y (`plan-ghosts`: one test per kind of 4.2 (track.add with `track-ghost`, `lane-ghost`, `strip-ghost` and `ghost-2`, `ghost-3`; clip.place, clip.move, clip.trim, clip.remove, track.remove with its cascade (kept with the `track.remove` when entity-homes would home a clip to an earlier step that only shares its media), gain, pan, mute, solo, rename, locators), an unticked step contributes none, values from `before` with the ticked steps applied in order, the 1-based step number in the full plan, no ghost on a track that neither exists nor is added by a ticked step, no preview no ghosts; `plan-name`, `audition-banner` (the banner through the helper, the generic line); `review-store` (selection, ticks, preview, hot and pinned step, the toggle, the reviewable predicate, a reconnect); `timeline-ghosts` (the boxes, the arrow, the ghost lane, the locator band at two zooms; the 38 % and the hatch constants); `timeline-layers` (a ghost change redraws the content, a hovered step only the overlay, a playhead-only frame neither; the parts `clip-ghost-new`, `clip-ghost-move`, `lane-ghost`; a removed track's lane cross-hatched with its step, `lane-ghost-remove`; a reveal of a gain, pan, mute, solo or rename ghost scrolls the lanes to its track's row and never sideways); `track-list-port` (also the gain readout without units, both names in their own elements, a removed track's header dimmed with its step badge), `strip-port` (the rename as the name tag's one grid item), `knob`, `inspector-port` (also both values with the unit once, the Volume slider's ghost thumb at each ticked step's gain joined to the thumb before it and the Pan slider's violet tick, aria-hidden, none with the ghosts off, their shell.css rules in the strip's `.cap.ghost` look on the --ai tokens, the dashed ring on M and S, Agent changes from the plan's ticked steps on the track and its clips with the ghosts shown or hidden, an applied plan that changed only the track's clips), `toolbar-port`, `plans-tab` against th(), strip(), knob(), sec(), the toolbar block and step() evaluated from mockup.html; `key-preset`, `key-dispatcher` (Mod+Alt+G); `i18n-catalogs`) | Y (`ghosts.spec`: the ghost list against every kind and the ticked steps, each id in the window, hover and `.go` (keyboard, the MixConsole shown, the pin, no request), a click on a ghost cap and a ghost clip pins the row, the pill and Ctrl+Alt+G, no ghost or pill for an applied, rejected or stale plan, the request log, room for both values and names (the header's gain clears its pan, the Inspector's values inside their row and zone, the name tag on one line, the header's old name giving way first), the Inspector's sliders (the ghost thumb at -6.0 dB joined to the real thumb, the violet tick at L20, aria-hidden, on --ai, gone with the step unticked and with the ghosts off), Agent changes listing a track's clip steps with the ghosts toggled off, a removed track's header and lane, the content draws while playing, reduced motion; `i18n-fit` (pill, `.tog`, `.go`, ghost labels in four locales)) | report (`m5b-ui-ghosts`; side-by-side screenshots of the toolbar, track list, event display, MixConsole and Inspector in en and zh-TW) | Y (`mockup-fidelity`: the gate report, the two hold tokens gone, `ghost-2` owned by the `*ghost*` rule; `ui-tokens`) | 13 to 18 (ghosts and the pill), the toolbar and the Inspector's Agent changes in every state with a selected track; 26 ghosts in the event display, 27 ghosts on the MixConsole; the Pool's state renumbered from 26 to 31 | 3 | - (8: the screenshots, by eye (maintainer)) |
| m5b-ui-inserts-master (UR-10, E-11) | Y (`read-model`: the master gesture with the entity absent (start 0, the synthetic entity), kept across unrelated deltas, dropped by the commit that adds or removes `master:master`; `gesture-controller`: target `{ref: master:master, param: gain}`, one `gesture.end`; `strip-port`, `strip-model`: the master's `.ftrack` with `.unity` and `.cap` at the taper (0 dB at 75.0 %), its readout, the M5 meter without `features.masterGain`, the track strips' `.ins` with a `.slot` per `plugin_slot` in `inserts` order, `.slot.empty` filling to two, then one after two or more, bypass, `e` and Remove in a slot, no slot without plugins; `inspector-port`: `sec('Inserts')` with `.islot` and its `em` holding `e`, then one `.islot.empty`, the `calc()` box without plugins; `insert-rack`: rack rows, the insert index, the slot state from `engine.status plugins[]`; `plugin-picker`: approved installs by name and format, search, Approve after a confirmation naming the file, a refused approval's code and message, `plugin.instantiate` at the end of the chain, a failed job's code; `plan-ghosts`: master-gain, insert-add, insert-remove, insert-bypass, unticked steps, an insert on a proposed track; `layout`: `racks.inserts` parsed and toggled; `capabilities`: the engine's real `features.plugins`, the no-plugins and no-master fixtures; `engine-status`: `plugins[]` by slot) | Y (`mixer`: the master fader commits one `master.set_gain`, Shift fine, Ctrl-click 0.0 dB, undo, the peak value resets on click; `inserts` block A (`SIANN_TEST_PLUGIN_CLAP`, core engine, three OSes): approve in the picker, insert, bypass, remove, the undo of each, a rack of three that scrolls, the Inspector's list, the Inserts switch kept across a reload, `editor_failed` on the core engine; block B (`SIANN_DESKTOP_ENGINE_EXE` and `SIANN_TEST_PLUGIN_CLAP`, Windows): `e` opens and closes the editor; block C (no gate): the no-plugins and no-master fixtures; `ghosts`: the master's ghost cap and both values, the bypass ring and the dimmed removal on a real slot; `i18n-fit`: the switch, picker, slot buttons and Inspector section in the three locales) | report (`m5b-ui-inserts-master`; side-by-side screenshots of the MixConsole, the Inspector and the lower tab row in en and zh-TW; the picker and the reduced-capability states as app-only screenshots) | Y (`mockup-fidelity`: the gate report, `--hold-inspector-inserts-h` gone; `ui-tokens`; `protocol-parity` with the new fixtures) | 04, 07, 08, 09 retaken (the master fader, the racks); 34 appended (a rack with a plugin, the picker open; needs `SIANN_TEST_PLUGIN_CLAP`) | 3 (block B: Windows) | - (the screenshots, by eye (maintainer)) |
| m5b-ui-sends-buses (UR-10) | Y (`gesture-controller`: targets `{ref: bus:<id>, param: gain}` and `{ref: send:<id>, param: level}`, one `gesture.end` each; `read-model`: the gesture overlay on a bus and on a send, `select('bus:..')`, `select('send:..')`; `bus-commands`: `bus.add` with the lowest free "Bus N" and a fresh `bus_` id, `bus.remove`, `bus.rename` (empty or unchanged sends nothing), `bus.set_pan` / `_mute` / `_solo`, `track.set_output` and `bus.set_output` with null for the master, `send.add` defaults (post, 0 dB), `send.set_pre`, `send.set_enabled`, `send.remove`, `removalSummary` naming the sends' tracks and the routed tracks and buses; `routing`: the output choices of a track and of a bus, the capability predicates and the per-rack switch; `layout`: `racks.shown`, the migration from `racks.inserts`, a lit switch pressed turns it off; `edit-guard`: `bus.*`, `send.*`, `track.set_output` structural, gestures not; `plan-ghosts`: `bus-add` (ids `bus-ghost`, `bus-ghost-2`), `bus-remove` with its cascaded send slots, `send-add` (track in the snapshot, bus in the snapshot or a ticked `bus.add`, else none), `send-remove`, unticked steps; `i18n-describe`, `plan-step-rows`: the fourteen commands in three locales; `i18n-catalogs`: the new keys; `strip-port`, `strip-model`: `BusStrip` with `strip()`'s elements in order, tracks then buses then ghosts then master, the Routing rack's one `.slot` and empty box, the Sends rack's `.slot` per send and the two-slot rule, nothing of it under `capabilities-reduced.json`; `inspector-port`: `sec('Routing')` with two `.irow` and `.pick`, `sec('Sends')` with `.islot`, `.islot.empty` and the count, the capability matrix (In only, Out only, neither: the `calc()` box); `app-menu`, `key-preset`: `mixer.bus.add` and `mixer.bus.remove` unbound, in the Studio menu only with `features.buses`, Remove disabled without a selected bus, both disabled with the guard's reason in their label while a proposal is heard, Escape the lower zone's `edit.cancel`; `edit-guard-ui`: a bus strip's M, S, pan (kept, `aria-disabled` with the reason) and name, the output selectors and a send's buttons and empty slot held while a branch is heard, the bus fader and the send level not; `mixer-meters`: a strip on the meter key `bus:<id>`) | Y (`sends-buses`: add a bus from the menu command, a post-fader send, the track fader lowered and the `bus:<id>` meter falling, pre keeps it, a track routed to the bus, Ctrl+Z undoes each with one revision per step, A->B then B->A refused `routing_cycle` with the selector and revision unchanged, removing a bus with a send asks naming the track and one undo restores bus, send and output, the send level drag one revision with Shift and Ctrl-click, the bus pan one `bus.set_pan` at release, the rename by double-click, the data-part ids found, the reduced capabilities with none of it; the strip's send level keeping its room at rest, hovered and focused, a drag, Ctrl-click and a typed value on it, PRE by the keyboard, on and Remove one revision each; the bus fader one gain gesture on `bus:<id>`, bus M and S, Escape clearing the bus selection, the Inspector's Out row; an insert on a bus strip (`plugin.instantiate` with `busId`, `SIANN_TEST_PLUGIN_CLAP`); every bus, send and routing control and both menu items disabled with the reason while a proposal is heard, the bus fader and the send level going onto the branch; `ghosts`: a plan with `bus.add` and `send.add` shows the dashed strip and slot; `i18n-fit`: the switches, slots, selector and menu labels in three locales, the room the level keeps in a strip's slot, PRE / POST measured focused) | report (`m5b-ui-sends-buses`; side-by-side screenshots of the Inspector and the lower zone in en and zh-TW, the report's notes naming the Sends section drawn open where the mockup draws it shut; the fidelity run's app-only screenshots in en and zh-TW: `left-zone.sends`, `lower-zone.sends`, `send-menu`, `lower-zone.routing` with a selected bus strip, `lower-zone.output-menu` and `bus-remove-confirm`; `m5c-ui-sends` replaced `lower-zone.sends-hover`, `bus-picker` and `lower-zone.routing-refusal` with the two menus) | Y (`mockup-fidelity`: the gate report, `--hold-inspector-routing-h` gone; `ui-tokens`) | 04, 07, 08, 09 notes; 38 appended (a bus strip and a send slot) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-edit-more | Y (`glue-commands`: adjacent continuous pieces give clip.remove and clip.trim, the fade rule (fade in kept, the last fade out, `"0"` when the last has none), split then glue restores the entity, each refusal reason, Alt joins the run, the selection's runs, expectedRevision; `clipboard-commands`: copyClips, cutCommand, pasteCommand at the cursor and the origin (tracks and offsets kept, a gone track or media left out, null when none remains), repeatCommand (k spans, 0 or invalid null), repeatCountFromDrag; `nudge-commands`: position (the selection stops at 0), start (trim and move, clamped at sourceStart 0 and one frame), end (clamped to the media), one list; `snap`: SNAP_TYPES, Grid unchanged, Grid Relative keeps the offset (whole steps), Events and Magnetic Cursor within SNAP_MAGNET_PX at two zooms, never a dragged clip, off and ignore are the identity; `selection`: rubberBandSelection (edges inclusive, Shift adds), selectNone; `info-line-edit`: parsePosition, parseLength, parseDb round trips and garbage, infoLineEditCommand relative and absolute for start, length, offset and volume with their clamps, one list, null when unchanged; `key-preset`: the rows of 4, 5, Mod+X/C/V, Alt+V, Mod+K, the nudges and Mod+Shift+A, edit.glue unbound; `toolbar-port`: tools 4 and 5 against tool(), the holds of 2 and 6 to 9 only, the snap type in `<em>`, the snap type menu; `info-line-port`: the four editable fields keep `span.f > b.num`, end read-only; `layout`: `snap.type` persisted with its fallback; `timeline-geometry`: the repeat handle's hit part; `timeline-layers`: the repeat handle drawn on a selected clip; `edit-basics-mod-keys`: the new spec too; `i18n-catalogs`) | Y (`edit-more.spec`: one test per operation, each one revision and one undo restoring the document hash: glue after a split (the pre-split hash), a refused glue (toast, no revision), Alt-click glue, glue of a selection, erase, cut, copy and paste at the cursor, Alt+V, Ctrl+K with its count, the repeat handle, Ctrl+Left/Right, the four Alt nudges, the info line relative and Ctrl absolute on two clips, Events and Magnetic Cursor on a drag; the rubber band and Ctrl+Shift+A (no revision); tool-4 and tool-5 in the window; a reduced-capabilities fixture leaves a tool's box empty; `i18n-fit`: tools 4 and 5, the snap type menu and the repeat dialog in four locales) | report (`m5b-ui-edit-more`; side-by-side screenshots of the toolbar and the info line in en and zh-TW; from the app alone, in both locales, the fidelity run's `repeat-dialog.app.png` (Ctrl+K), `project-zone.snap-type-menu.app.png` and `project-zone.info-edit.app.png` (the info line's Start open as a text field), each with a note in `report.md`) | Y (`mockup-fidelity`: the gate report, the holds of tools 4 and 5 gone, `tool-2` as the pending example; `ui-tokens`) | the toolbar in every state; 32 (two pieces glued, the snap type menu open) | 3 | - (10: the screenshots, by eye (maintainer)) |
| m5b-ui-fades (UR-6) | Y (`fade-geometry`: fadeGain against the architecture spec's formulas (linear, sin(x pi / 2)), the clip's gain with the fade out mirrored and silent ends, fadePx, draw()'s 8 x 6 triangle at the fade's end, its hit box, the shaded area per curve, hitTest's fade handles before the edge and the body, a zero-length fade on the corner, the nearer handle where the fades meet, nothing with fades disabled, the scaled waveform columns; `timeline-layers` (the canvas calls): the --bg-0-a550 shade and the 1 px --select line on fadeCurvePoints at the real length on every clip with fades, the waveform's columns scaled by the gain at their frames, the triangles at fadeHandles() on the content layer for a selected clip and on the overlay for a hovered one, none with fadesEnabled off, a fade ghost's dashed --ai curve and the removed side's shade cross-hatched, solid while heard; `fade-commands`: one clip.set_fade with only the dragged side, snapped and unsnapped, clamped to the clip less the other side and to 0, null at the starting length, linear for a new side, the curve toggle and nothing on a side without a fade; `info-line-edit`: "<n> ms" rounded half up, parseMs, relative and absolute fade edits over a selection with the per-clip clamp, nothing when unchanged; `info-line-port`: the fade fields' `span.f` with label and `b.num` against mockup.html line 279 in en and zh-TW, editable, absent with no box on the reduced fixture, without the feature or without the command; `timeline-info-line`; `plan-ghosts`: the kind `fade` (before and after per side, after a ticked clip.trim by the engine's rule, on a placed or moved clip, set to 0, unticked, an unknown clip); `heard-ghosts`: solid; `i18n-describe`: the clip.set_fade wording in three locales; `i18n-catalogs`) | Y (`fades.spec`: hover and selection show both handles, a drag is one clip.set_fade on the wire and one revision on the grid, Ctrl unsnapped, clamped, a click sends nothing; the info line's ms fields and both ids, a typed value, the clamp, a double-click on the handle and in the shaded area, nothing on a side without a fade; a resize below the fades in one revision with the handles following and one undo; a plan's fade ghost with its step, unticked, the step's wording; nothing sent while the proposal is heard; capabilities without `features.clipFades` or without `clip.set_fade`: no fade part hit, no field or box, the corner resizes; `arrange.spec`: the ids; `i18n-fit`: the two fields in four locales) | report (`m5b-ui-fades`; the fidelity session seeds the mockup's 12 ms and 180 ms fades on the selected clip; side-by-side screenshots of the project zone in en and zh-TW) | Y (`mockup-fidelity`: the gate report, the holds gone, no empty-width token, the spec's rows; `ui-tokens`) | every state with a clip selected (10 to 21, and 25 and every state shot after it, where the Keys clip stays selected); 33 (a clip with fades, handles shown) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-editor-channel (UR-18) | Y (`layout`: the Channel zone's 96 px default, 80-160, collapsed by default, a drag below 80 collapsing, the keys' steps and edges, reset, the round trip through siann.layout.v1 and a stored layout without it loading it off, the give-way order lower, right, left, Channel with the stored layout untouched, collapsed with the left zone under 1100 px and `opened` remembering a show; the lower zone's MixConsole and Editor tabs with an unknown one falling back; `nextTab` wrapping over a zone's tabs (the right zone's as the engine has them) and staying in a one-tab zone; `zone-focus`: Return on the project zone with a clip selected is `editor` (no clip: enter; a control, the page, a dialog and the other zones as before); `key-preset`, `key-dispatcher`: Mod+Alt+C `zone.channel.toggle`, Mod+Alt+Right / Left `zone.tab.next` / `prev` in the window, H and G in the lower zone's scope, `editor.open` without a chord, Enter, Num Enter and the nudges unchanged, the Channel zone resolving the window's keys; `editor-model`: the primary clip, the range and the source in px, the first view showing the whole source, the hit test (ends, volume control, body, nothing on the ruler or outside), a range-end drag equal to the event display's `gestureCommand` trim for the same snapped frame (snapperFor), Ctrl and Cmd unsnapped, the start's clip.trim and clip.move, nothing under the drag threshold or unchanged, the volume control's one clip.set_gain with Shift fine, nothing while a proposal is heard or a command is unlisted, H and G about the range's centre; `editor-surface` (the canvas calls): the content layer redrawn on the snapshot, the zoom, the size and the peaks only, a hover or a drag preview the overlay only, idle with no frame pending, one column per device pixel at chooseLevel's level, PeaksCache.get with the media's hash and nothing else, one command.execute on release and none on a click, Magnetic Cursor snapping an end to the playhead in the preview and the command; `editor-tab`: the catalog's empty line in three locales, the two canvases with a clip; `channel-edit`: the truth table of e; `strip-port`: the buttons row M, S, e against strip(), e lit (.on, aria-pressed) for the Channel zone's track, no e on the master or a proposed track, the Channel strip without data-part-item and with prefixed test ids, the ids test with `strip-N-edit`; `inspector-port`: the last of `.i-btns` the mockup's `span.msr.e[inspector-edit]` with its margin, lit; `recording-port`; `top-bar`: four `.iconbtn` zone buttons, the first `zone-button-channel` with the mockup's zCh drawing, no hold left; `shell-frame`: the Editor tab after MixConsole with the wave icon, the Channel aside without data-region (six regions), `--left-zone-w` the two widths and `--channel-zone-w` its own, its separator 80-160, before the left zone; `frame-marks`: the two-layer surface marks its frames; `timeline-layers` (unchanged, after the LayeredSurface extraction); `i18n-catalogs`) | Y (`clip-editor.spec`: a double-click on a clip's body opens the Editor tab on that clip with no request but `/v0/peaks/<hash>` and no new protocol method; Return with the project zone focused and a clip selected opens it and keeps the focus, with none it enters the zone; double-clicks on a fade handle and in a fade's area switch the curve in one revision and keep the tab, on the volume control, a corner, the 4 px edge and the repeat handle they do not open it; several selected: the primary, the info line's; a range-end drag is one revision on the grid, one undo restores it, Ctrl unsnapped, with Magnetic Cursor on the project cursor; the volume control one revision and one undo; H and G with the lower zone focused zoom the editor and not the event display, nothing on the MixConsole tab; `channel-zone.spec`: off by default, the first zone button and Ctrl+Alt+C, 96 px at the window's left edge left of the Inspector, empty with no track, the MixConsole's strip count unchanged; the divider within 80-160, collapsing below, the keys, Home, End, Enter, kept across a reload; a fader gesture one revision with the MixConsole following, M likewise, the zone's meter canvas drawing while playing; F6 and Tab order channel, left, project, lower, right and the focus frame; collapsed at 1080 px with the left zone and the left zone giving way first; e on a strip and in the Inspector selecting, showing, lit, hiding; the master without e; Ctrl+Alt+Right / Left stepping the lower and the right zone's tabs and nothing in the left zone; `mixer.spec`, `shell.spec`: the ids `tab-editor`, `zone-button-channel`, `strip-N-edit`, `inspector-edit` in the window; `i18n-fit`: the Editor tab, the zone button, e, the editor's empty text and the Channel strip in four locales at both sizes) | report (`m5b-ui-editor-channel`; side-by-side screenshots of the top bar, the lower zone and the left zone in en and zh-TW; the Editor tab with a clip, the empty Editor tab, the Channel zone open and a lit e as the app's screenshots alone, which the fidelity run writes with a note each in report.md (`lower-zone.editor`, `lower-zone.editor-empty`, `channel`): the mockup does not draw them) | Y (`mockup-fidelity`: the gate report, `--hold-zone-button-channel-*` gone from tokens.css and shell.css, `.msr.e.on` the one `.msr` rule of shell.css on --bg-5, --tx-1 and --tx-3 and in no shared rule, layout.css unchanged; `ui-tokens`) | every state (the Channel zone button, the Editor tab and e in its notes); 44 (the Editor tab with a clip), 45 (the Channel zone open) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-audition (P2-3) | Y (`branch-snapshot`: proposal.changed fetches its refs at the branch revision once, a second one refetches the union at the new revision, a late answer of an older request is dropped, dropped on proposal.closed of its branch, on any status but connected and on every syncCount change, held again only from the next proposal.changed, never from session.inspect; `edit-guard` (the predicate, the table of structural ops, the one catalog key in three locales); `heard-ghosts` (solid from the branch with main's value as `replaced`, unchanged without a snapshot, a gesture's value a solid ghost of step 0); `audition-keys` (`Shift+A` window, `Mod+Enter` right zone only, neither in a text field, Enter and NumpadEnter kept, Ctrl+Shift+A not taken, `flipTarget`, `primaryAction`); `top-bar` (the chip against the template's line evaluated from mockup.html, `main r<head>`, the plan's name and title while heard, the generic word, no hold; before the first snapshot an empty session name and no chip with nothing in its place, UI redesign 10.11, 15); `edit-guard`, `edit-guard-ui` and `heard-ghosts` also hold the inserts of `m5b-ui-inserts-master` under the guard (bypass, Remove, the empty slot, the picker's choice; e stays) and its ghosts solid while heard; `plan-name` (`heardPlanName`); `plans-tab`, `plan-panel` (the primary's last child the mockup's `<kbd>⏎</kbd>` for Approve N of M, Apply and Merge, no other kbd); `shell-frame` (`data-hearing`); `strip-port` (the solid ghost cap, pan tick and M ring, the real cap marked `data-replaced`, no badge on step 0, none of it on dashed ghosts); `timeline-ghosts` (`ghostStroke`); `timeline-layers` (heard: no lane or clip hatch and no dashed outline on a ghost clip, the proposed lane, a removed lane, a removed clip and the locator band, the lanes' ghost body, a moved clip's original a faint `--ai-a300` outline instead of 38 %); `edit-guard-ui` (Split, M and S disabled with the reason, the fader and knob live); `i18n-catalogs`) | Y (`audition.spec`: frame (a fixed `::after` over the window with a computed 2 px `--ai` border, no pointer), banner, chip and both switches follow audition.changed from a second client; Shift+A both ways and nothing with no proposal (a watcher round-trip); Ctrl+Return merges from the right zone, applies a validated plan, does nothing from the project zone; solid ghosts with main's values as the outline in the hook, the canvas and the strip, dashed after a reload with the frame kept; the guard on Add Track, Split, M and S with the reason, T, Delete, Alt+X, Ctrl+D, M, S, a clip drag and a rename inert with main's head unchanged, a fader drag ending in proposal.changed on the branch as a solid un-numbered ghost; Merge and Discard (proposal.closed merged true and false, the card's state); a partial approval merging exactly its two ticked steps; the engine killed while heard: no frame, banner or solid ghost, the chip `main r<recovered>`, no fetch at the old branch revision; `shell-layout` (the chip shown at 1440 and 1301 px, gone at 1280 and 1080); `i18n-fit` (the chip on one line inside its group with its title, the Plans button in the window, the session's name whole beside the chip, the primary with its kbd, in four locales); `plan-review`, `i18n` (the primary's text with its kbd)) | report (`m5b-ui-audition`; side-by-side screenshots of the top bar in en and zh-TW; 17 and 28 app-only, the mockup has no hearing state) | Y (`mockup-fidelity`: the gate report, `--hold-branch-chip-w` and its rules gone, the 1300 px rule names the chip, the frame on `--space-half` and `--ai`, the proposed header and strip unhatched while heard, the session's name not shrinking beside the chip; `ui-tokens`) | the top bar in every state but 05 (the chip); the primary's kbd in 13 to 15, 17, 18, 20, 21, 26 and 27; 17 hearing the proposal (frame, chip, solid ghosts); 28 appended (the 6-step plan auditioned, solid clip and track ghosts, the Split tool disabled) | 3 | - (7: the screenshots, by eye (maintainer)). The violet frame, the solid ghost and the faint outline are app-only `shell.css` rules on existing tokens; offline the chip keeps the last `main r<head>` |
| m5b-ui-media (UR-5) | Y (`create-demo-audio`: `writeWav` writes the rate in the header (bytes 24 and 28) and rate x seconds frames, 48000 by default, `--sample-rate 44100` for both demo files, a bad value exits non-zero; `mockup-fidelity`: the gate report, no `--hold-tab-media-w`, `--tab-media-empty-w` in `:root` and the zh-TW / zh-CN block applied from `shell.css` only, `pixels.dynamic` names `plan-step-2-title` and not `plan-step-*-title`; `ui-tokens`) | | Y (`media-bridge`: the accepted extensions from `features.mediaImport.formats`, a drop split into accepted and refused before any request, the open dialog's options; `media-drop`: on track k the files go to k, k+1, ..., past the last track each further file a `track.add` named after the media and a `clip.place` in one command list, all at the snapped position, length the media's frames; `media-import`: one `media.import {path, clientImportId}` per file polled with `job.status`, progress per placeholder, the placements after every import of the drop ended, in drop order, each with the head the read model reached, `existing: true` placed with the returned `mediaId`, a failed job's placeholder removed and its toast with the code and the file name while the others are placed on their lanes, N files N `command.execute`; `media-tab`: the list (name or id, length, channels, rate, use count), the search, Import only with the bridge, rename by double-click (`media.rename`), Remove (`media.remove`) disabled with a reason for used media and absent without the command, rows draggable only with `clip.place`; the edit guard (UI redesign 4.5 C5): while a branch is heard Import, the drag, the rename and Remove are disabled with the reason; `media-import`: while blocked a drop and Import send no request and a toast gives the reason, and a drop whose imports end once a proposal is heard places nothing; `edit-guard`: `media.import`, `media.rename` and `media.remove` in the table; `capabilities`: the event display marked `data-drop-target="guarded"` while a branch is heard; `shell-frame`, `capabilities`: `tab-media` as the mockup's `span.tab` with the folder icon, the `tab-media-empty` box (no role, aria-hidden, no id) without `media.import`, no Import and no drop handlers without `window.siann`; `plan-step-rows`, `plans-tab`: `plan-step-N-title` around a title that names a clip, "Place <media> on <track>" and "Move <media> on <track>"; `clip-title`, `info-line-port`: a rename followed; `key-preset`, `key-dispatcher`, `app-menu`: `media.open` (Mod+P, window) and no `pool.open`; `i18n-catalogs`: the `media.*` strings in three catalogs and no `pool.*`; `layout`: right tabs plans and media, a stored `media` falling back to plans) | Y (`media.spec`: a drop of two files (CDP `Input.dispatchDragEvent`) with placeholders, two media, two clips on consecutive tracks at the snapped position titled with the file names, 2 media.add + 2 command.execute; the same file again `existing`; Import from the tab through a replaced `dialog.showOpenDialog`; a row dragged to the event display, one revision; a 44.1 kHz file into a 48 kHz session `converted`; rename followed by the clip title and the info line; Remove disabled for used media and removing an unused one; N undos remove the N clips; a .txt file refused with a toast and no request; a truncated WAV's `decode_failed` toast; Ctrl+P and the context menu open the tab; reduced capabilities: no `tab-media`, no drop target, the `--tab-media-empty-w` box keeping `rightHead` in place in en and zh-TW; every id in the window; the edit guard: while a proposal is heard Import, Remove and the row's drag are disabled with the reason, a drop of a file sends no `media.import` and raises the reason's toast, main's head unchanged; `plain-tab`: no Import and no request on a drop; `i18n-fit`: the tab, Import, Remove, the search field and the column heads in three locales) | report (`m5b-ui-media`; side-by-side screenshots of the right zone's tab row and the plan steps in en and zh-TW, the Media tab's states from the app alone) | 01, 02, 06, 10, 11, 12, 25 (clip titles); 31, the Media tab with imported files (the Pool's until this feature) | 3 | - (10: the screenshots, by eye (maintainer)) |
| m5b-ui-recording (UR-8) | Y (`record-store`: `engine.status` at connect, `record.changed`, the transport and `record.arm` results, arm and disarm, start and stop, an early end (`overflow`, `disk`, `device`) as a toast with its reason, `pendingTakes` from the auth reply and `session.sync`, Keep and Discard as `record.recover_take`, a change from another connection followed, the disabled reasons (no input, nothing armed, recording), the edit guard (while a proposal is heard starting Record, the input, the monitor and Keep send nothing and the keys decline; a stop, record enable and Discard go); `edit-guard`: `track.set_input` and `track.set_monitor` structural, `record.arm` not; `loop-click`: punch, pre-roll and count-in from `transport.changed` and `engine.status`, `transport.set_punch` / `set_preroll` / `set_count_in` params, bars clamped to 1..8; `recording-port`: `track-N-record` (`.msr.r > i`), `strip-N-record`, `inspector-record`, `inspector-monitor` (`.msr` with the `mon` icon and the mockup's class list, `.on` while not off, the mode in its tooltip), `transport-record` (`.tbtn.rec`), the In row (`.irow > span + .pick`) inside the Routing box, Record, the In selector, the monitor and Keep disabled with `guard.structural` while a branch is heard, record enable not; none of them without `features.recording` (the `msr-box` and `transport-hold-tbtn` boxes stay); `input-ports`: N channels give N mono ports and floor(N/2) stereo pairs, a choice is `track.set_input {port, channels}` or null, an input beyond the open one unavailable; `record-clip`: the growing clip from `startFrame` (null until the first frame) to the playhead, the waveform columns from `input:<trackId>` frames, gone once `clp_<takeId>` is in the document; `key-preset`, `key-dispatcher`: R, Num *, Mod+Shift+R, I, O; `power-save`: `powerSaveBlocker('prevent-app-suspension')` from start to stop, the window's close and the engine's loss, idempotent; `header-meters`, `mixer-meters`: an armed track reads `input:<trackId>`, a monitoring track (monitor `input`, or `auto` and armed) its `track:<trackId>` while stopped, strip and header well alike; `blocked-keys`: F12, F5, Ctrl/Cmd+Shift+I and plain Ctrl/Cmd+R taken, Ctrl/Cmd+Shift+R let through; `i18n-catalogs`, `i18n-no-literals`; `test/ui-tokens.test.js`, `test/mockup-fidelity.test.js`: the gate report, `--hold-transport-record-*` gone, the 1300 px rule keeps Record) | Y (`recording.spec`, real engine, the fake device with `inputId: fake`, its input the loopback of a seeded clip: arm from the header, the strip, the Inspector and R; the input selector sends `track.set_input`; a second client arms and the window follows; Record's disabled reasons; a recording after a one-bar count-in that starts at the record position and is at least four bars; punch at the locators exactly `[left, right)`; Ctrl/Cmd+Shift+R sent through `before-input-event` records, one `transport.record`; the monitored track's meter while the seeded clip plays, nothing with monitor off; the red clip while recording with no React commit per frame; Ctrl+Z removes the committed clip; the engine killed while recording and the pending take kept or discarded; while a proposal is heard Record, the In selector and the monitor disabled with the guard's reason, the button and Num * / Ctrl+Shift+R sending nothing, record enable still arming, all enabled again with main heard; no control without `features.recording`; `i18n-fit` the record options panel, Record and the In row; `shell-layout` Record kept at 1301, 1280 and 1080 px; `mockup-fidelity` the ids) | report (`m5b-ui-recording`; side-by-side screenshots of the top bar, the track list, the MixConsole and the Inspector in en and zh-TW; app-only screenshots, each with its note in `report.md`, in en and zh-TW from `mockup-fidelity.spec`: the record options panel (`record-options.app.png`), Record pressed with the red clip (`recording.app.png`), the lit monitor (`left-zone.monitor-on.app.png`), Record disabled with nothing armed (`top-bar.record-disabled.app.png`) and the pending takes dialog (`pending-takes.app.png`)) | | the top bar and the track headers in every state; appends 35 (an armed track, recording in progress) and 36 (punch and count-in on) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-notepad (UR-17) | Y (`notepad`: the shown text is the notes with CR LF and a lone CR as LF; dirty only when typing changed the shown text (focus then blur, or typed then reverted, gives no command, also for stored CR LF); a leave or a commit of a dirty draft gives one `track.set_notes` for the draft's track, not the selected one, `""` for an emptied text; no second command while one is in flight; discard; a refusal keeps the draft and its Refusal until the next commit or a discard; a change while dirty keeps the draft and sets changedElsewhere, while clean it replaces the text; blocked by the guard gives no command and keeps the draft; drafts per track id, dropped when the track leaves the document; `notepad-port`: closed it equals mockup.html's `sec('Notepad','')` (`div.sec.shut > div.sec-h > svg + text + span`, no `.sec-b`), open `.sec-b > textarea`, the head's role, tabindex and aria-expanded added only, no part and the `inspector-hold notepad shut` box without the command, read-only with `guard.structural` under the guard, the refusal line and the changed-elsewhere line from the catalogs, the `.inspector-hold.notepad` calc() rule; `layout`: `inspector.notepad` default false, parse, toggle, round trip, a non-boolean falls back; `edit-guard`: `track.set_notes` structural; `key-dispatcher`: from a TEXTAREA `KeyM` and Mod+Enter resolve to nothing, Escape, Tab and F6 to the focus commands; `inspector-port`: the hold count and the section; `i18n-catalogs`, `i18n-no-literals`, `i18n-describe` (`invalid_notes`); `test/mockup-fidelity.test.js`: the gate report, `inspector-notepad` no longer the pending example) | Y (`notepad.spec`, real engine: closed by default, opened by a click, Enter and Space on its head and kept over a relaunch; typed and left by a click on a track header: one revision, a second client reads the notes, one undo restores them; Ctrl/Cmd+Enter: one revision and the focus on the left zone's frame; Escape: no revision, the text back, the focus on the frame; `m` typed does not mute; U+202E refused as `invalid_notes` with the draft kept; a second connection's change followed while clean, the changed-elsewhere line while dirty and Escape showing the arrived text; an applied plan's `track.set_notes` and the selection followed; read-only with the guard's reason while a proposal is heard; reduced capabilities: no part, the empty box at the closed section's height; the id in the window; `mixer.spec` the id found; `i18n-fit` the open section with text, the refusal line and the changed-elsewhere line in four locales at 1440x900 and 1024x700) | report (`m5b-ui-notepad`; side-by-side screenshots of the left zone with the section closed in en and zh-TW; the open section is the app alone, `left-zone.notepad-open.app.png`, which the mockup does not draw) | | every state that shows the Inspector (the section's head); appends 43 (the Notepad open with text) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-markers (UR-9, E-8) | Y (`marker-geometry`: flagBox and its tint from draw()'s numbers (the 2 px bar at RULER + 2, MK - 5 high, the 14 % tint from x + 1 to the next position marker or the end of the last clip, none past it, the label "N  name" at x + 7, RULER + MK / 2) by hand at two zooms, cycleBox (the range, a bar at each end), markerColourVar a track-palette token by fnv1a32, stable, markerHit's flag, name, cycle-body, cycle-left, cycle-right and empty, nothing outside the row; `marker-commands`: Insert and Alt-click are one marker.add without a number (snapped), Ctrl-drag a cycle marker with length >= 1 and nothing at zero length, a move snapped and unsnapped, an edge resize with length (the left edge keeps the end, never below 1), rename, remove, a cycle marker's locators as one session.set_locators, the clamp to 0..2^42; `marker-navigation`: position markers 3 to 9 by number with cycle markers ignored, next and previous over both kinds in position order, null at the ends; `snap`: Events reaches position markers and both ends of a cycle marker, the dragged marker excluded, Grid unchanged; `plan-ghosts`: marker-add (flag or range), marker-move, marker-rename, marker-remove, the walk's old values, unticked and unknown markers; `plan-entity-homes`, `i18n-describe` (the four step texts in three locales), `plan-chips` ("edit"); `track-list-port`, `event-display`: the mockup's div.mk[marker-head] with the flag icon and "Markers" on the full fixture, the empty box on reduced ones; `timeline-layers`: the marker-track part only when enabled, the flags, tints, the cycle range and the ghosts drawn; `key-dispatcher`: Shift+3..9 and Num 3..9, Insert, Shift+N and Shift+B, the locators and N / B kept; `capabilities`: the gate false without features.markers and without the commands; `i18n-catalogs`) | Y (`markers.spec`: Insert, Alt-click and Ctrl-drag each one command.execute and one revision undone by one Ctrl+Z; a move (snapped, Ctrl unsnapped), an edge resize, select, rename in place and Delete, one revision and one undo each; Shift+3 and Num 3 to position marker 3 beside a cycle marker 3, Shift+1 / Shift+2 the locators, Shift+N / Shift+B, a double-click on a cycle marker sets the locators; Events snaps a clip to a position marker and to both ends of a cycle marker; markers back after save and reopen, a second connection's marker, an applied plan's marker, a pending plan's ghost flag and range with their steps; reduced capabilities (`capabilities-no-markers.json`, `capabilities-markers-no-commands.json`): no marker-head, marker-track or marker part, the 20 px row kept, nothing sent; `arrange.spec` the ids; `i18n-fit` the marker head and the rename field; `ux-tour` state 37) | report (`m5b-ui-markers`; the fidelity session seeds the mockup's three markers, 1 Intro at bar 1, 2 Verse 1 at bar 5, 3 Chorus at bar 9; side-by-side screenshots of the project zone in en and zh-TW) | Y (`mockup-fidelity`: the gate report, no `--hold-marker-` token; `ui-tokens`) | none of the earlier states; appends 37 (two position markers and a cycle marker) | 3 | - (the screenshots, by eye (maintainer)) |
| m5b-ui-keymap (UR-11) | Y (`key-audit`: every row of `support/cubase-reference.ts` (the transcription, test data) bound to its chord in the preset or carrying a reason, a `no-backend` reason naming a ticket or milestone, every preset chord that Cubase gives another command in `DIFFERENCES` and every difference real, the transcription against the keys section 7 of the research file writes per subsection; `key-preset`: every command with a numpad chord has an off-keypad chord in the same scope, the rows for `Num -/+`, `Ctrl+Num -/+`, their fallbacks and `Shift+T`, every off-keypad fallback listed in 3.6's table; `key-dispatcher`: on macOS meta gives Mod and alt Alt for rows of the Mac column, the Control key never matches a Mod row; `chord-label`: `formatChord` on Windows/Linux and macOS, numpad and punctuation names, Enter, Escape and the set-each chord, `formatModifier` for the tool modifiers; `wind-commands`: rewind and forward one bar, nudge one grid step, clamped at 0, through the tempo map; `tempo-entry`: the typed tempo parsed and formatted, one `session.set_tempo` with only the point in force replaced, nothing for an unchanged tempo, enabled while a proposal is heard (4.5 C5), absent without the command, `invalid_tempo` worded; `app-menu`: the seven menus in order with their command ids, every chord the preset's, none for the unbound commands, every item in `COMMAND_IDS`, run through the `CommandRegistry` in the scope of its key (the handler the key runs), capability-reduced fixtures drop their items, the guard disables the structural ones; the shell's template built from the model, the seven ids parsed and others refused, the text-field edit items, no accelerator registered, no role item (Quit, Close, Minimize, the menus before a model) registering or showing one; `key-literals`: no key literal in menu, tooltip, `kbd` or catalog code, and no catalog sentence (outside the command names) that names a key bare (Enter, Esc, Shift); `key-commands-list`: every command once with its keys, by category, search by name and key, read-only, in en, zh-Hant and zh-Hans; `i18n-catalogs`, `i18n-no-literals`) | Y (`keymap.spec`: `Num -/+` and `-`/`=` move the cursor, the Ctrl variants nudge it, `Shift+0` stops, `Shift+Enter` starts, `Ctrl+1`/`Ctrl+2` set the locators, `Shift+T` types a tempo with one revision and undo restores it, menu clicks run Edit > Glue and Project > Add Bus and Remove Bus, Help > Key Commands opens the list with the keys written for the runner's platform, the search narrows it, Escape closes it, Ctrl+M (Cubase's Open Markers) sent through the window does not minimize it and the live menu's role items have no accelerator; `i18n-fit`: every dialog and tab M5b added, the Key Commands list, the pending takes, the plugin and bus pickers, the Meter tab and panel and the "ask the agent" box included, at 1440x900 and 1024x700 in en, zh-Hant, zh-Hans and the pseudo-locale) | report (no part of the mockup: the menus and the Key Commands list are app-only, their screenshots attached alone; the fidelity run as a report for the states whose tooltips change) | Y (`ui-tokens`: the list's `shell.css` rules on existing tokens) | tooltips and menus in every state; appends 39 (the Key Commands list) | 3 | - (the screenshots, by eye (maintainer); the macOS Edit menu in a text field on `siann-macos`) |
| m5b-cubase-walkthrough (UR-12) | Y (`usable-release-criteria` (Node, `npm test`): the criteria table of the UI redesign spec's Usable release has rows A to I, every Proof cell names a backticked repository file that exists, and every `file` > "title" names a test or test step of that file, with a self-check on a synthetic table naming a missing test; `tour-output`: entries 46 and up carry `criterion` B to G, each of B to G has one, none below 46 carries it, 01 to 45 keep the committed file names (`test/fixtures/tour-states-01-45.json`); `check-all-changed`: the walkthrough spec, `support/walkthrough.ts` and `ux-tour.spec.ts` map to node, app and package; `ci-workflow`: the package job builds `siann-cli` and `siann_test_plugin_CLAP`, runs the walkthrough on the installed app and the tour per locale, uploads `tour-package-*`; the nightly tour builds the test plugin; `walkthrough-guard`: the spec and `support/walkthrough.ts` find no control by text (no text locator, accessible-name filter, catalog or translator, no text assertion against words), with a self-check; `create-demo-audio`: `writeWav` takes an amplitude, full scale for the hot signal of E) | Y (`cubase-walkthrough.spec`: one serial describe per locale (en-US, zh-TW, zh-CN), one test per criterion B to G on one app and one session, keys and pointer gestures only, the four app entry points of UI redesign 10.11, 27 (Project > Add Bus through `Menu`, the save and open dialogs answered in the main process, the OS drop through CDP, close and relaunch), the document asserted after every step through a read-only second client (`session.sync`, `session.fetch`, `session.inspect`, `engine.status`, `plugin.registry`, `plan.status`; any other method is refused before it is sent) and the read hooks; the html `lang` of each locale checked at every launch) | | Y (`usable-release-criteria`, `tour-output`) | appends 46 to 52 (`ux-tour.spec` "Cubase walkthrough tour": 46 B, 47 C, 48 D, 49 E, 50 F, 51 and 52 G, each with `criterion` in index.json); 01 to 45 unchanged | 3 (the app job); the installed build on Windows (the package job, three locales) | - (gates `phase3-tour-review` and `final-tour-review`, by eye (maintainer); `macos-run` on `siann-macos`; `audio-hardware`) |

Per acceptance item (`m5b-ui-keymap`): 1 `key-audit` (the reference table, the reasons, `DIFFERENCES`, the guard against the research file); 2 `key-preset` (numpad commands and their off-keypad chords; 3.6's table lists every fallback); 3 `key-preset` (the rows), `wind-commands`, `tempo-entry`, e2e `keymap.spec` (wind, nudge, stop, start, set locators, the tempo's one revision and its undo); 4 `key-dispatcher` (the macOS mapping), `chord-label`; 5 `app-menu` (the seven menus, chords from the preset, the handlers, Glue and Add Bus / Remove Bus), `key-literals`, e2e `keymap.spec` (menu clicks, Ctrl+M with no menu key); 6 `key-commands-list`, e2e `keymap.spec` (Help > Key Commands, search, Escape); 7 `i18n-catalogs`, `i18n-no-literals`, e2e `i18n-fit` (every M5b dialog and tab opened, Key Commands and the pending takes included); 8 `ux-tour` (state 39).

Per acceptance item (`m5b-ui-notepad`): 1 `notepad-port`, `layout`, e2e
`notepad.spec` (closed by default, the head's keys, kept over a relaunch); 2
`notepad`, `edit-guard`, `key-dispatcher`, e2e `notepad.spec` (leave, Ctrl/Cmd+Enter,
Escape, `m`, `invalid_notes`, the guard); 3 `notepad`, e2e `notepad.spec` (a second
connection, undo, an applied plan, the selection); 4 `notepad-port`, e2e
`notepad.spec` (reduced capabilities); 5 `i18n-catalogs`, `i18n-no-literals`, e2e
`i18n-fit`, `ux-tour` (state 43); 6 `notepad-port`, `inspector-port` (structure
against mockup.html's `sec('Notepad','')`), e2e `notepad.spec` and `mixer.spec` (the
id in the window), `mockup-fidelity.test.js` (gate `report`, the calc() box), the
fidelity report and the side-by-side screenshots by eye.

### M5b harness features (landed)

| Feature | N | U | E | B | Nightly | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m5b-nightly-quality | Y (`fuzz_smoke_test`: splitmix64 vectors, deterministic mutations, per target every committed seed, the empty input and about 2,000 seeded inputs, the server answering afterwards, the decoders' seeds decoding) | Y (`perf-report`: median, p99, the 5.6 budgets, `{value, budget, withinBudget}`, `assertComplete`, frames missing on a window not played at both ends or with fewer than 10 meter frames; `perf.spec`'s order: playing and a meter frame before the window; `frame-marks`: `siann.frame` per frame, only under the test hook, in the four draw paths) | `perf.spec` (Pf, `SIANN_PERF=1`) | Y (`ci-workflow` nightly jobs, the app job's coverage step, long-tests on macos; `ci-long-tests` macOS; `check-all-changed` playback, graph, realtime; `test-matrix`; `native-quality-options`; `tour-output`; `script-invocation` g++ reaches `native/fuzz`) | T, Fn, A, Z, C, Pf (`nightly.yml`), L on macos | smoke: 3; nightly: ubuntu (T and Fn also windows) | - |

Per acceptance item (`m5b-nightly-quality`): 1 `ci-workflow` "nightly tour:
ux-tour.spec.ts in en, zh-Hant and zh-Hans ...", "nightly tour: the fidelity
report on the same runners ...", "the nightly workflow runs on a schedule and
by hand only ...", `tour-output` and the dispatched run's `tour-<os>-<locale>`
and `fidelity-<os>` artifacts; 2 `native-quality-options` (SIANN_ASAN_UBSAN
beside SIANN_RTSAN, before the first target, Clang only and not with RTSan, the
suppression files with reasons) and `ci-workflow` "nightly asan-ubsan: ...";
its first local run (Clang 20.1.8, WSL) found two defects, fixed here:
`Sha256::update` passed a null pointer to `memcpy` for an empty span (UBSAN,
the RFC 6962 empty leaf in `merkle_test`), and `plan_test` "Plan entity sets
accept bus and send refs" read a revision through a reference the rollback had
moved (ASAN); 3 `fuzz_smoke_test` (ctest, three OSes), `native-quality-options`
(the targets of the CMake, one per harness function, and their corpora) and
`ci-workflow` "nightly fuzz: ..."; 4 `ci-workflow` "nightly coverage: ..." and
"the app job prints the unit test coverage ..."; 5 `check-all-changed`
"playback runs the desktop preset ...", "graph runs ...", "realtime runs ...",
"the package step keeps the native paths it had ..." and `ci-long-tests` "the
long tests run on ubuntu, windows and macos"; 6 app unit `perf-report` and
`frame-marks`, `perf.spec.ts` in the nightly run; 7 `ci-workflow` "no nightly
job blocks a pull request ..." and `test-matrix` (section 1 rows, 3.1, the gaps,
section 7, this row, the tour's 3.2 row). Tour states changed: none. The
branch's local runs (Clang 20.1.8, WSL, 2026-11-18): ASAN + UBSAN, all 1,174
ctest tests passed with the suppression files passed and empty; the six
libFuzzer targets for 180 s each found nothing; coverage 92.9 % of regions of
SIANN sources (tests, `_deps` and Catch2 ignored), after the coverage step's
executable list was fixed to skip a generated header carrying the x bit;
`perf.spec.ts` on Windows: median 0.5 ms and p99 4.5 ms of frame work, 20 MB of
heap, 400 ms cold start (from the supervisor's ready line, after fix round 1
moved the start there from the client's first connection), all within 5.6.

### M5c Interface redesign (landed features)

| Feature | N (ctest) | R | U (app unit) | B (Node) | OS | Gaps |
|---|---|---|---|---|---|---|
| m5c-engine-device-info (E1, E2, E8 of the audio setup review; spec Protocol v0 item 39) | Y (`fake_device_test`, `engine_host_test`, `transport_methods_test` and `mcp_adapter_test` `[device_info]` or `[devices]`, `engine_launch_test` `[devices]`; layer D: `juce_device_info_test`) | - (nothing on the audio thread) | Y (`capabilities`, `studio-setup`) | Y (`protocol-parity`) | 3 | - (no new method, so no MCP tool (rule 2); no UI, tour states changed: none; a device really plugged in or out is Windows' and macOS', by hand, 3.1 and 3.2) |
| m5c-engine-audition-ticked (UI redesign 11.3; spec Protocol v0 item 45, "Proposal audition (A/B)", decisions of 2026-12-21) | Y (`plan_test` `[preview]`, `audition_test` `[preview]`, `write_pass_test` `[preview]`, `audition_methods_test` `[preview]`, `mcp_adapter_test`, `engine_host_test` `[preview]`, `protocol_parity_test`) | Y (`audition_test` `[preview]` and `audition_methods_test` link `siann_rt_alloc_guard` around the switch) | - (no app change: the Audition button is `m5c-ui-plans`; the app reads an unknown `heard` as an unnamed proposal meanwhile) | Y (`protocol-parity`) | 3 | - (the button, the banner, their e2e and tour states arrive with `m5c-ui-plans`) |

Per acceptance item (`m5c-engine-audition-ticked`): 1 `plan_test` "previewDocument
is the head with the ticked steps applied and changes no plan" (hash, state,
fields, generation, list, no sub-plan), `audition_test` "A plan preview and hearing
main again leave the history, the journal and the plan as they were" (revisions,
head, document hash, branches, the journal's bytes, no revision id used),
`audition_methods_test` "audition.preview hears the ticked steps and leaves the
plan, the plans and the history as they were" (`plan.status` and `plan.list`
byte-equal, `session.inspect` unchanged, no `plan.changed` or `session.changed`, one
`audition.changed`); 2 `audition_test` "What a plan preview plays equals what
applying those steps on main plays, sample for sample" (a second session where the
steps are applied on main, the same device script, for a subset, a subset with a
clip and the whole plan, after an unrelated main commit since the base), `plan_test`
""previewing a step that needs an unticked one is audition_step_dependency with the
original index", "a preview of a plan that does not apply on the head answers the
command's own error", `audition_methods_test` "audition.preview refusals change nothing
and carry their data", "a plan preview ends with its connection, and with the plan's
approval or rejection", ""a plan preview ends with session.open", "a plan preview ends with
session.create", "a plan preview
ended by a commit outside a request publishes audition.changed main", `audition_test` "A
main commit while previewing keeps the preview on an unrelated entity and ends it on
a written one", "A gesture ended while a preview is heard commits onto main and the
preview follows it", "A gesture cancelled or refused while a preview is heard returns
the sound to the preview's value", `write_pass_test` "A Trim pass opened while a
plan preview is heard trims the preview's lane and commits on main",
`engine_host_test` "a gesture begun while a preview is heard starts from the
preview's value", `engine_host_test` "audition.preview reaches the live graph and
leaves the bundle as it was" (the host stopped while previewing; `journal.ndjson`
and `session.json` byte-equal; the reopened bundle hears main), "rebind ends a plan
preview"; 3 `audition_methods_test` "audition_plan is scope_denied under propose and
runs under trusted" (not cached; a propose agent's `audition {side: main}` ends a
preview; the MCP session's end ends the one it started), `mcp_adapter_test` "a
trusted tool under the default propose scope is scope_denied and runs nothing" and
"tools/list returns the tools with input schemas", `audition_methods_test`
"engine.capabilities lists audition.preview and features.auditionPreview with a
port", "without an audition port audition.preview is audition_unavailable",
`protocol_parity_test`, Node `protocol-parity` (docs, MCP table and
`capabilities-full.json`). No ADR forbids it: ADR-0005 and ADR-0006 govern what
reaches the document, and a preview reaches nothing.

Per acceptance item (`m5c-engine-device-info`): 1 `fake_device_test` "the fake
device reports its configured details while it is open", `engine_host_test` "the
running device's entry carries its details, read without a second instance", "the
open input's channel names are on the input's entry", "a device that is lost
reports no details", "the merged device list marks default outputs and default
inputs", `engine_launch_test` "engine.devices lists fake on every build, ...",
`juce_device_info_test` "the open device reports its details from its one
instance", "the listings mark the type's default output and default input"; 2
`engine_host_test` "device list notifications are one change once they stop for
250 ms", "device list notifications that keep coming are a change after one
second", "a host watches the device list only where a watch exists",
`transport_methods_test` "a device list change is one engine.devices_changed to
every subscribed connection", `juce_device_info_test` "the device list watcher
calls its handler on the message thread until it goes"; 3
`transport_methods_test` "engine.devices carries the default input and the open
device's details", "engine.devices lists the port's devices with the five fields"
(what an older client reads), "engine.capabilities says whether devices have
details and the list is watched", `protocol_parity_test`, Node `protocol-parity`
"the device details and the device list event are documented and in the fixture",
app unit `capabilities` and `studio-setup` "the devices parse with their channel
counts, null where unknown" (an older client ignores the new fields). That nothing
is added to the audio thread is a property of the diff (`audioDeviceIOCallbackWithContext`
and the realtime libraries are unchanged); the allocation-guard tests stay green.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-device-choice | | | Y (`device-groups`, `device-choice`, `studio-setup`, `audio-choice`, `record-store`, `engine-status`, `toasts`, `i18n-catalogs`) | Y (`studio-setup`, `i18n-fit`, `shell`: the preload surface) | - (the accepted mockup is the UX review's, not the fidelity gate's) | Y (30 retaken, 65 to 71 appended in a full run) | 3 | a real device is never opened: a Windows computer's list is answered by `support/device-route.ts`; the macOS microphone prompt is the gate `macos-microphone` |
| m5c-ui-status-first-run (UI redesign 11.1, `status-bar`, `first-run`, `setup-*`) | Y (`engine_launch_test` `[devices][test_device_list]`: the option's usage rules, the listed entries, one `engine.devices_changed` per rewrite, a listed id opens the fake device) | | Y (`engine-status`, `device-segment`: one test per state, no engine code in three catalogs; `device-list`; `device-segment` also: the kind's part of the lead and the whole line as the tooltip; `status-bar`: the `.devseg` button with its `.lead` and `.kind`, the hint as the xruns' tooltip; `studio-setup`: lost, failed, none, microphone banners, the chosen input kept after a refused microphone, live lists, Retry through `choose`, the start view's Use it opening the window before it chooses (`chooseInSetup`); `toasts`; `start-view`: the audio row and the ASIO line; `microphone`; `device-choice`: macOS asks first; `i18n-catalogs`); Node `mac-usage-text` | Y (`status-bar.spec`: running with No input, cannot open, none, the sentences at 4.5:1; `studio-setup.spec`: the list follows the file, the engine's own retry clears the failed banner, none and Rescan, lost over the routed socket, the start view's Use it opening Studio Setup with a busy ASIO driver's refusal and return, the ASIO line at 4.5:1; `i18n-fit`: the segment at both sizes with no exemption under 1100 px, and at 1024x700 without an input the tag, the figures, the xruns and the about line's licence and source whole and inside the bar, the kind left out and the whole line in the tooltip, in the four locales (the pseudo-locale without the figures, which it cuts from the start); with dropouts (the device route's xruns, never the engine's) and "No input", in the four locales at both sizes, nothing leaves the bar, no part runs under another, the tag, the count and the licence and source are whole, and the three catalogs at 1440x900 shorten nothing; `shell`: the preload surface) | - (the accepted mockup is the UX review's, not the fidelity gate's) | Y (the segment's seven states, no input and the converted rate at 1024x700 as well, Studio Setup lost, busy and none, the start view's audio row with and without ASIO, the macOS refusal, appended) | 3 | the macOS microphone prompt and the usage text in a bundle: the manual gate `macos-microphone` on a Mac before M5c's exit (the siann-macos session or the maintainer); no real device list changes in CI: `--test-device-list` stands in for it |
| m5c-ui-add-track (UI redesign 11.1, 5A) | | | Y (`ui-tokens`: the two new tokens and the shared rules; app unit `add-track-commands`: the first free input, the inputs of several tracks and their hint, one command list at the right index, the default and the numbered names, buses, the remembered choice, the duplicate; `track-menu`: the items, their keys and what is absent; `add-track-panel`, `track-menu-port`: the mockup's markup; `track-list-port`: the mono or stereo label; `layout`: the stored choice; `key-audit`, `key-preset`: F2 and Alt+F2; `i18n-catalogs`) | Y (`add-track.spec`, `arrange.spec`, `audition.spec`, `cubase-walkthrough.spec`, `i18n-fit.spec`) | - (the accepted mockup is the UX review's; a report against the old one) | Y (the panel, several stereo tracks, the menu and the header labels, appended) | 3 | move, colour: no engine command |
| m5c-ui-export (Export Audio Mixdown, Rename Project, Show in File Manager) | | | Y (`export-model`: the name rule, the proposed and the next free name, the two ranges, `render.start`'s params; `export-job`: the job polled on an injected scheduler, its states, a failure and a refusal, no command sent; `export-dialog` and `rename-dialog`: the markup against the accepted mockup's, and the keys, an input method's composition among them; `export-shell`: the shell's path from a name; `app-menu`, `key-preset`, `project-controller`, `edit-guard`, `i18n-catalogs`); Node `spec-docs`: the specs' sections once each, the name rule, the preload bridge in the architecture spec, the dialog rules in UI redesign 11.2 | Y (`export.spec`, real engine, with a composition in the rename field; `i18n-fit`) | report | Y (`ux-tour`: the export dialog, a refused name, an existing file, done, rename) | 3 OS | A render reports no progress and cannot be cancelled (UI redesign 11.1); the native menu is not in a screenshot |

Per acceptance item (`m5c-ui-device-choice`): 1 `device-groups` (the Windows,
ASIO, macOS and fake lists), `studio-setup` "the classes are setupHTML()'s, in
its order, and the parts without an engine feature are not there", "no text of
the dialog is a device id", "the footer holds figures and Done, and no control
of the second phase", e2e `studio-setup`; 2 `studio-setup` "a choice is one
engine.select_device; it opens, then runs, and is kept", "a refusal goes back to
the device that ran, names both, keeps nothing, and Retry asks again", "choosing
while recording asks first: cancel sends nothing, confirm sends the one
request", e2e `studio-setup` (a refusing fake device, a recording, and a routed
Windows list for the return); 3 `audio-choice`, `device-choice` "a kept output
that is missing: the default under the first start's rule, a notice with its
name, the kept choice untouched", e2e `studio-setup` (a restart, a missing
device, no device id in the project's files); 4 `device-choice` "the first start
on Windows and Linux opens an input of the default output's kind, once, and
keeps nothing", "macOS: nothing is sent at the first start; the input opens
once, when it is asked for", "a refused input leaves the output running: one
more selection without it, and it is said", `record-store` "a deferred input:
the first record enable opens it, then arms; a second click while it opens sends
nothing"; 5 `i18n-catalogs` "Studio Setup has its strings in the three catalogs,
in the mockup's words", e2e `i18n-fit`, `ui-tokens`, the tour's states 65 to 71 (a full run).
Every other spec on the fake device starts with a kept `fake` without an input
(`support/launch.ts`), so a first start's input changes none of them; one that
needs the input from the start keeps it (`FAKE_INPUT`).

Per acceptance item (`m5c-ui-add-track`): 1 `add-track-commands`, `add-track-panel`,
`layout`, e2e `add-track.spec` (T and Enter twice, Escape); 2 `add-track-commands`,
e2e `add-track.spec` (three stereo tracks, one revision, one undo); 3 `track-menu`,
`track-menu-port`, e2e `add-track.spec` (mouse, keyboard, reduced capabilities);
4 `i18n-catalogs`, `ui-tokens`, e2e `i18n-fit.spec` (the panel and the menu), `ux-tour.spec`.

Per acceptance item (`m5c-ui-export`): 1 `export-model`, `export-job`,
`export-dialog`, e2e `export.spec` (the WAV's frames for both ranges, the
file shown); 2 `export-model`, `export-dialog`, `export-shell`, e2e
`export.spec` (an existing file, a refused name, a missing media file, the
revision and the document hash unchanged); 3 `app-menu`, `key-preset`,
`rename-dialog`, e2e `export.spec` (rename and undo, the project shown) and
`project.spec` (the menus per locale); 4 `i18n-catalogs`, `ui-tokens`,
`mockup-fidelity`, e2e `i18n-fit`, `ux-tour`, and the side-by-side
screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-transport (UI redesign 11.1, 2A and 2B, the transport's decisions of 2026-12-22; `transport-a`) | | | Y (`record-line`: the line for all sixteen combinations with and without locators in en and zh-Hant, singular and plural, null with none on, the idle sentence, `optionsCount`; `transport-options`: the toggles, the collapsed button, a toggle absent without its method, the line in `.shell-banner`; `locator-entry`: `parseLocator`, `locatorPosition` (bar.beat.sixteenth.tick), `editLocator` (an untouched `Enter` sends nothing); `transport-options` also: the bars popover is `bars()`'s markup (`.frow` with the switch's `label` and a `span` of `input.input.mono` and `span.hint`, then `div.hint`), `.record-bars-pop` holds only what `.pop` does not draw and its `.frow`, `.input` and `.hint` are styled under it only, the module's classes scoped under `.transport`, the metronome's caret, a locator's cell in bar.beat with bar.beat.sixteenth.tick in its tooltip and name; `top-bar`, `transport-controls`: the locator cell drawn without locators (`–.–`, "not set") and the empty box only without `session.set_locators`, no time cell, `button.cell` position and tempo, `.loc`, `.cell.static`; `i18n-catalogs`); `top-bar-fit`: `tightStep` (the first step that fits, the last when none does), `fitTopBar` and `neededStep` on a bar whose layout is a table (the right padding is not room, half a pixel is rounding, a wider window takes the step back), `shell.css` reads `data-tight` with the parts of the widths' rules and never hides Record; `top-bar`: the session's `data-name`; Node `mockup-fidelity`: the breakpoints 1400 (the time format), 1360, 1300 and 1100, the columns at every width (`auto auto minmax(auto, 1fr)`), the session name's shrink before the chip's and its smallest width, the `data-tight` rules, the 2.4 wording; `ui-tokens`: one new token, `--session-name-min-w` (11.1, the top bar's order) | Y (`transport-options.spec`, real engine and fake device: the toggles, the popovers, the keys, the line, the collapsed button at 1360, Record's context menu, typed position, tempo and locators with one revision each and none for an untouched `Enter`, also off the tick grid; a session without locators: the cell drawn, the right one typed gives the range from 0, the left one alone refused with its reason; the bars popover's field 54 by 26 px, mono, 6 px before "bars", the hint 8 px under the row; the bars popover, the options panel and the metronome's level in `<body>`, nothing drawn over them and their text inside; the metronome's caret opening its level; `shell-layout.spec`: no overlap at 1440, 1401, 1361, 1360 and 1280 (and 1400 in the time format, where the time collapses the bar) with every option on, in Bars+Beats and in the time format, in en, zh-Hant, zh-Hans and the pseudo-locale, once per session name ("I18n", "Night Drive", "Summer Tour Live Session 2026"): the groups and the parts of each group clear of each other and inside the window, the name not under its smallest width and whole in its tooltip, no figure of the chip or the DSP load cut, no step early in the three real locales and the 1360 px step at 1440 px in the pseudo-locale; "the top bar gives way" with "Night Drive"; `transport.spec`; `i18n-fit`: the session name shortens before a proposal's in the chip, the right group holds its parts, the collapsed button in the pseudo-locale at 1440 px) | - (the accepted mockup is the UX review's, not the fidelity gate's; a report against the old one) | Y (the toggles lit with the line, the bars popover, a refused tempo, the bar at 1361 px with the session name shortened, at 1360 px with the options in one button and the line, the collapsed button at 1280 with its panel, appended) | 3 | - |

Per acceptance item (`m5c-ui-transport`): 1 `record-line` (every combination,
both locales), `transport-options` (the toggles' markup, the line's place),
e2e `transport-options.spec` (a click sends one method and lights the toggle,
the carets' popovers, I and O, the line follows the state); 2 `locator-entry`,
`tempo-entry`, `top-bar`, `transport-controls`, e2e `transport-options.spec`
(position, tempo and locators typed: one revision each, undo, Escape, a refused
value, the Sig cell no field); 3 `mockup-fidelity`, `transport-options` (the
collapsed button), e2e `shell-layout.spec` (boxes at 1440, 1401, 1361, 1360 and 1280
in en, zh-Hant, zh-Hans and the pseudo-locale, with three session names),
`top-bar-fit`, `transport-options.spec` (the collapsed button,
Record's context menu and menu key, Shift+P, Shift+T, `.`, C, I, O, Num *);
4 `i18n-catalogs`, `ui-tokens`, e2e `i18n-fit`, `ux-tour`, and the side-by-side
screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-record-path (UI redesign 11.1, "From plugged in to recording"; `record-path`) | | | Y (`record-cards`: the card of each case (no device, no input open with the device's name, nothing armed with the selected, the first or no audio track, a track without an input with its ports and its width first, inputUnavailable), Record's cards for record enable under no device and no input, null for recording, the guard, committing and disconnected; `record-store`: `chooseInputAndArm` (one `track.set_input`, then one `record.arm`; a refusal one toast and no arm; the guard sends nothing), the macOS first free input on a record enable, `setMonitor` (off, auto, input; nothing for the same mode; the waiting input first; the guard; its answer once the engine accepted or refused), `onBlocked` of R and Num *; `engine-status`: `monitorRoundTripFrames`; `monitor-latency`: frames to ms at the session rate, null while off; `layout`: `monitorNotice`; `record-card`, `recording-port`: the card's, the menu's, the notice's and the latency row's markup against `record-path`, the blocked button's ARIA, the listbox and menu keys, the long press on an injected clock, the notice once per run and never again and only for the mode its press requested (`NoticeRequest`), no action and no Adjust buffer without Studio Setup, the input card's options `aria-disabled` with the reason under the edit guard; `transport-controls`, `play-tool`: no engine code in the no-device tooltips; `i18n-catalogs`; Node `ui-tokens`: `--popover-w` and the module's rules) | Y (`record-path.spec`, real engine and fake device: three actions from a first start and again after a restart, the request count, no Studio Setup; Record without an input by mouse and keyboard; nothing armed; a track without an input; a track whose input is beyond the open input, with its own title and sentence, and a choice replacing it (g); the input card while a proposal is heard, its options `aria-disabled` with the edit guard's reason, a click, Enter and Space choosing and sending nothing, the listbox's keys and Escape still working, and a choice going through once main is heard again (h); on capabilities without `engine.devices` and `engine.select_device`, the no-input and no-device cards of Record and record enable as the reason alone, focused themselves and closed by Escape with the focus back, and the latency row without Adjust buffer (i); no device (`device-route` lost); monitor's menu, the notice kept after a restart, the latency against `engine.status`, its row on one line under the picker and one line high when hidden, its link to Studio Setup and another buffer size chosen there; `i18n-fit`: the four cards, the menu, the notice and the latency row at 1440x900 and 1024x700 in four locales) | - (the accepted mockup is the UX review's; a report against the old one) | Y (Record blocked without an input, nothing armed, the input card, the monitor menu, the notice, monitoring with the latency row, recording, Record without a device; appended) | 3 (`record-path.spec` a takes the macOS deferred input on darwin: R opens it and takes the first free port; 3.1) | - (the input card under the edit guard and the cards without Studio Setup, unit-tested only until 2026-12-27, are `record-path.spec` h and i) |

Per acceptance item (`m5c-ui-record-path`): 1 `record-cards`, `record-store`
(`chooseInputAndArm`, the macOS arm, `onBlocked`), `record-card`,
`recording-port`, `transport-controls`, `play-tool`, e2e `record-path.spec` (b,
c, d, e: mouse and keyboard; b and f: the card's and the notice's `.acts`
flush under the sentence); 2 e2e `record-path.spec` (a: three actions, the
requests counted, a restart; on macOS the first record enable opens the input
and takes the first free port); 3 `record-store` (`setMonitor`), `engine-status`,
`monitor-latency`, `layout`, `recording-port`, `record-card` (`NoticeRequest`),
e2e `record-path.spec` (f: the link opens Studio Setup and another buffer size
is chosen there); 4
`i18n-catalogs`, `ui-tokens`, e2e `i18n-fit`, `ux-tour`, and the side-by-side
screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-setup-complete (UI redesign 11.1, the second phase's list; `audio-setup-a`, `setup-options`, `setup-mac`) | | | Y (`device-settings`: the rate and buffer controls (figure, fixed with who sets it, a row up to six, a list past it), the round trip measured and estimated, `withSettings`, `afterOpen`, `withoutSent`; `audio-choice`: the record's `settings` read and written beside the choice, a malformed entry ignored, 32 at most, atomic; `audio-midi-setup`: the shell opens Audio MIDI Setup only on macOS and only for the window's page; `device-groups`: the running entry's details; `device-choice`: the kept device at other values selected again, a refused value sent once more without it and dropped, a rounded value dropped, the first start carrying values and writing nothing; `studio-setup`: `chooseRate`, `chooseBuffer`, the retry without values of a device choice, a refused value on the running device left to the host and named, the control panel and its follow-up, the footer against `setupHTML()`, the warning colour, the list past six, Windows audio read-only, the panel button and Audio MIDI Setup, the arrow keys; `i18n-catalogs`, `key-literals`) | Y (`studio-setup.spec`, real engine and fake device: the sizes and rates, a click sends one `engine.select_device` with both values, the warning colour, the values remembered and opened at a restart, a remembered 2048 dropped with the device open; a routed Windows computer: ASIO's control panel, Windows audio read-only (its text at 4.5:1 as drawn, with the select's opacity), exclusive mode's list, a size and a rate ASIO refuses with the device running on (the banner names the value, one request, the record unchanged); `i18n-fit`: the footer and the device line at both sizes in four locales, macOS's button among them, and the refused size's and rate's banners) | - (the accepted mockup is the UX review's, not the fidelity gate's) | Y (the choosers, a converted rate with a slow round trip, ASIO with its control panel, a size ASIO refuses, Windows audio read-only, exclusive mode's list, macOS with Audio MIDI Setup, appended) | 3 | a real driver's control panel and its rate change are never opened: the routed socket counts `engine.open_control_panel` and the unit tests feed the status change; Audio MIDI Setup itself opens only on a Mac (the shell's handler is unit tested with an injected opener) |

Per acceptance item (`m5c-ui-setup-complete`): 1 `device-settings`,
`studio-setup` "the footer is setupHTML()'s", "more than six sizes are a
list", "Windows audio: the rate and the size read-only, with who sets them",
e2e `studio-setup.spec` (the fake device's sizes and rates, and the routed
Windows computer, since no CI computer has ASIO or exclusive mode); 2
`studio-setup` "above 15 ms the round trip turns to the warning colour",
"the Control Panel: only with the running entry's panel and the engine's
capability", "macOS: the button is "Audio MIDI Setup…" and calls the
shell", `audio-midi-setup`,
e2e `studio-setup.spec` (the warning colour is `--warn-2`, the panel clicks
counted over the routed socket); 3 `audio-choice`, `device-choice`,
`studio-setup` (a device choice's refused values retried without them; a
value chosen for the running device refused with nothing more sent, the
record kept and the value named; "Retry after a choice refused with and
without its remembered values", "Retry on a start-up notice", "Retry of a
refused value the user chose"), e2e `studio-setup.spec`
(a restart opens the remembered values, a remembered 2048 is dropped with the
device open, a size and a rate the routed ASIO refuses leave it running and
are named in the banner); 4 `i18n-catalogs`, `key-literals`, `ui-tokens`, e2e
`i18n-fit` (the refused-value banners among the states), `ux-tour` (the
refused size among the states), e2e `studio-setup.spec` (an unselected size
and a read-only value at 4.5:1 as drawn, a disabled select's opacity
included, UI redesign 11.2), and the side-by-side screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-io-names (UI redesign 11.1, "Names, pairs and levels"; `audio-setup-a`, `track-io`, `record-path`'s level row) | | | Y (`audio-choice`: the record's `io` parsed from untrusted values (a malformed entry ignored, the choice and the settings kept), a name trimmed, 64 characters, control characters refused, an empty name removing it, 32 devices with the oldest dropped, a write keeping the rest, `keepAudioIo`; `io-names`: the rows from the channel count, the driver's names and the kept entry, the link and unlink name rules, the default pairs, `portName()` in every case and the three catalogs, the track's width first, no command built; `input-levels`: one `engine.input_meters` true for the first asker and false for the last, nothing without `features.inputMeters`, asked again after a reconnect, a refusal swallowed; `main-output`: the kept pair sent once after an open that differs, not when equal or without `features.mainOutput`, 1/2 sent to a device with no kept pair when `wanted` carried over from another, the fallback's mark, a choice kept for one device; `meter-store`: `device_input:<n>` live while stopped, silence on a new legend; `engine-status`: `outputChannels`, `mainOutput`; `device-groups`: the channel names; `level-bars`: bars and dB written to the DOM with no React commit, a bar taken off the loop left idle with no figure, a pair of mono `device_input:<n>` entries each bar its own channel (a signal on the second alone shows); `studio-setup-ports`, `input-menu`, `inspector-port`, `recording-port`, `add-track-panel`, `strip-port`, `record-card`, `record-cards`: the markup against `rowsHTML()`, `menuHTML()` and `track-io`, the states without an input, without Studio Setup, while recording, without each feature, a linked pair's and a stereo option's second bar on `device_input:<n+1>`; `strip-port`: a bus strip's empty box on In's row (`div.slot.hold`, hidden from assistive technology, no role, no text), none without the input slot; `io-names`: every name the module makes is one the shell keeps (control characters, 64 characters, a split name's stem shortened for L and R, `PORT_NAME_MAX` equal to the shell's); `i18n-catalogs`; Node `ui-tokens`: no literal in the new rules) | Y (`io-names.spec`, real engine, fake device with `--fake-outputs 4`: the rows with names and a level bar each (the fake device is silent: no e2e sees a bar leave zero on `device_input:<n>`; the bars' values are `level-bars`' unit tests, and only the Inspector's `input:<trackId>` row is checked non-idle), Test and the main mark; a rename, a link and the main pair 3/4 back after a restart, `engine.status` `mainOutput.first` 2; the revision and the document hash unchanged and no `command.execute`; the `engine.input_meters` requests of Studio Setup, the Inspector's, the add-track panel's and the slot's menus and the record-path card, none for the Inspector's row; the keyboard and the width order; no input open; Test's request and its block while recording; no React commit per frame with Studio Setup or a menu open (`io-names.spec` g); the Inspector's level bar at the picker's left edge idle and armed, its figure cleared on disarm and on another track (`io-names.spec` h); every level variant's gradient as wide as its bar (Studio Setup's rows, the main output's `.short`, the menu's, the Inspector's) and a linked pair's `data-pair` (`io-names.spec` i); a bus strip's Out on the tracks' Out row, the empty box on In's row, in en and zh-Hant (`io-names.spec` j); the record path's input card's option one row 24 px high with its 56 px level right of the name, in en and zh-Hant (`io-names.spec` k); `i18n-fit`: the port rows, every name field's default name whole (the pseudo-locale's shortened with an ellipsis) and in its tooltip, the Inspector's and the slot's menus, the slot and the unset In row at 1440x900 and 1024x700 in four locales, 4.5:1 for the driver's name, the channel count and number, the headings, the slots' In and Out label, the unset slot and the menu's hint, and 11 px Chinese in the slots and the hint) | - (the accepted mockup is the UX review's, not the fidelity gate's) | Y (Studio Setup with names and a linked pair, the Inspector's menu, no input open, the routing rack with In and Out, the add-track panel's menu, the record path's input card with its levels, the level row under In on an armed track; appended, 58 to 66) | 3 | a real interface's channel names and a real speaker pair are never seen: the fake device names its channels and the main pair is checked through `engine.status`; the routed six-input list (`device-route`) stands for an interface with more channels than the fake device's two |

Per acceptance item (`m5c-ui-io-names`): 1 `audio-choice`, `io-names`,
`main-output`, `engine-status`, `device-groups`, `studio-setup-ports`, e2e
`io-names.spec` (a, b: the restart, f); 2 `input-menu`, `inspector-port`,
`recording-port`, `add-track-panel`, `strip-port`, `record-card`,
`record-cards`, `level-bars`, `meter-store`, e2e `io-names.spec` (d, e, and g:
no commit per frame; j: a bus's Out on the tracks' row; k: the card's option on
one row); 3 `input-levels`, `io-names` (no command),
`studio-setup-ports` (a name calls the store, never `client.execute`), e2e
`io-names.spec` (b: the document unchanged, c); 4 `i18n-catalogs`, `ui-tokens`,
e2e `i18n-fit`, `ux-tour`, and the side-by-side screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-sends (UI redesign 3.4, 11.1; the mix-ai mockup's `sends-a` and dialogs) | | | Y (`bus-commands`: `addBusAndSendCommand`, one command.execute of `bus.add` and `send.add` post-fader at 0 dB with fresh ids, null for an unknown track; `routing`: the `loop` of a bus's output choices through a chain, none on a track, a missing bus or another loop ending the walk; `send-menu`: the add menu's items (the buses, then add-and-send last, alone with no bus, absent without `bus.add`), the send menu's items, roles, checks, hints and guard, what each item sends; `send-menu-port`: the three menus against the mockup's `#sd-menu`, the send menu and the output menu; `strip-port`: the send slot's dot, name and value, the pre mark, no PRE/Remove in the strip, the empty slot's menu and its aria-disabled reason, Add Bus before the master, the bus strip's `.bus`, the output selector a menu button; `inspector-port`: the Out row a menu button, the Inspector slot's value; `edit-guard-ui`: the empty slot and Add Bus held; `i18n-catalogs`) | Y (`sends-buses` (k): from an empty project the empty slot's menu at the slot, add-and-send one revision and one undo, the new name in its rename field, the keys of the menu; (l): the value at rest, by drag, typing and keys, the menu by right-click and Shift+F10, each item one revision, Delete; (b): the looping destination disabled with the reason, a second client's `routing_cycle`; (a), (c), (f), (g), (i) through the menus and Add Bus; the walkthrough; `i18n-fit`: the slot's name and value, the three menus and Add Bus in three locales) | report (`send-menu`, `lower-zone.output-menu`, `lower-zone.sends` in en and zh-TW beside the mix-ai mockup's `sends-a.png` and `dialogs.png`) | 38's note; five states appended (the add menu without a bus, the name being edited, the send menu, the output menu, Add Bus) | 3 | - (the screenshots, by eye (maintainer)) |

Per acceptance item (`m5c-ui-sends`): 1 `bus-commands` "addBusAndSendCommand",
`send-menu` "addSendItems", `strip-port` (the empty slot under full and
reduced capabilities), e2e `sends-buses` (k); 2 `send-menu`, `send-menu-port`,
`routing` (the loop), `strip-port` (the slot, Add Bus), `inspector-port`,
`edit-guard-ui`, e2e `sends-buses` (b), (f), (l), (e) (Add Bus); 3
`i18n-catalogs`, `ui-tokens` (no new token or shared rule), e2e `i18n-fit`
(the menus' hints and the loop reason at 11 px in Chinese among its checks),
`ux-tour` (the appended states, 67 to 71), the fidelity run's screenshots and the
side-by-side pairs by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-mixconsole (UI redesign 3.4, 11.1 "MixConsole strips"; the mix-ai mockup's `mixconsole-a`) | | | Y (`layout`: `racks.shown` a list of at most two, a third lit drops the earliest, a lit one pressed goes off, `visible` adds without toggling, the default `["inserts"]`, the parse of a string, `null`, `racks.inserts`, bad values, a list longer than two or with duplicates, the save and reload round trip; `mixer-racks`: `shownRacks` keeps the lit racks the engine can show in the order Routing, Inserts, Sends, none gives an empty list; `fader-scale`: seven signed labels at the taper's positions of 4.5 C7 with room, -40, then -6, then -24 leaving as the travel shrinks, +6, 0, -12 and -60 always kept, no two kept labels nearer than a label's height, and `shell.css`'s container query thresholds equal to the function's; `mixer-strip-port`: two `.ins` in the fixed order on a track strip, empty boxes on a bus strip's Sends, the master's and a ghost strip's racks (no role, no `data-part`), no rack row with none lit, a ghost's `data-part-of` on its Inserts box alone, `.sel` and the name tag a button with `aria-pressed` (no `aria-selected` on a group), Enter or Space on it by `stripKeyMode`, a press on the name tag or the blank area selecting with the modifier's mode and none on a control, slot, fader or knob, the master outside the scroller and last in DOM order, the gain step badge in the fader area, the switches as `.seg` with the visible label and `aria-pressed`; `insert-rack`: two positions unchanged; `strip-port`: the racks prop a list; Node `ui-tokens`: `--strip-rack-h` 40 px and new, `--insert-slot-h` 16 px, no other earlier token changed) | Y (`mixconsole.spec`, real engine, 24 tracks and two buses at 1440x900: (1) Sends beside Inserts on every strip with the rows aligned, Routing turning the earliest off, the layout after a reload; (2) the master's right edge at the mixer's at scroll 0, mid and end, strip 24 reachable, the master's meter drawing while playing and no track meter pixel inside the master's box, a revealed ghost strip and a new bus scrolled clear of the master; (3) a click on a strip's blank area and on its name tag selecting the track (the header's `.sel`, the Inspector's name, the Channel zone's strip), Ctrl-click toggling, Enter and Ctrl+Space on the focused name tag, the empty slot's frame reading on the selected strip, a fader drag, an M click and a slot click selecting nothing, a track click clearing the bus selection; (4) the signed labels, 10 px, `--tx-hint` at 4.5:1 or more on the strip, no two label boxes overlapping at 280 px with two racks and all seven at 372 px; (5) at the zone's minimum height with two racks the name tag and the automation row inside the zone; (6) the empty slot's `+` only on hover and focus; (7) with a plan under review and two racks the gain step badge beside the fader; (8) with two racks and 24 tracks zero React commits while playing and no meter frame while idle; (9) in zh-TW the pan label, the master's LUFS-S label and the peak values in `--tx-hint` at 4.5:1 or more on a strip, the selected strip and the master, and they and the name tags at 11 px or more (11.2); `inserts`, `sends-buses`, `mixer`: the old-rule assertions only (the 34 px row, the exclusive switch, the empty box, the one canvas); `i18n-fit`: the rack label and the three switches in en, zh-Hant, zh-Hans and the pseudo-locale at 1440x900 and 1024x700, the lower tab row not overflowing) | report (the lower zone in en and zh-TW at 372 px beside `mix-ai/shots/mixconsole-a.png`, and at the default 280 px) | Y (appended, 72 to 74: two racks lit; 24 strips scrolled with the master pinned; a strip clicked and selected) | 3 | the 64-track frame budget is the nightly perf scenario, dispatched on the branch and linked in the pull request (it reports and does not gate) |

Per acceptance item (`m5c-ui-mixconsole`): 1 `layout` (the two-rack list),
`mixer-racks`, `fader-scale`, `mixer-strip-port`, `strip-port` (the pan and
LUFS-S labels without the old mockup's inline colour and size), e2e
`mixconsole.spec` (1) to (6) and (9);
2 e2e `mixconsole.spec` (7) and (8), the unchanged fader, key, ghost and
automation specs (`mixer.spec`, `keymap.spec`, `ghosts.spec`, `automation.spec`),
`insert-rack`, the nightly 64-track scenario linked in the pull request; 3
`i18n-catalogs` (no new key: `racks.label` exists), `ui-tokens` (`--strip-rack-h`
new, `--insert-slot-h` 16 px, nothing else changed), e2e `i18n-fit`, `ux-tour`
(72 to 74), the fidelity run's screenshots and the side-by-side pairs by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-start-projects (UI redesign 11.1, 11.2; the arrange mockup's `start-a` and `transport-a` state 3) | | | Y (`projects`: the v2 record, a v1 file read with null times, a missing entry kept and reported, `launchSession` with a missing last bundle, `addRecent` stamping `openedAt` from an injected clock, `forgetRecent`, `newTarget` (the path the shell makes, exists, the first free "name 2", each refusal reason, Windows device names), the default folder order, and "nothing deleted": the only file written is `recent-projects.json`; `project-access`: a share or a device path is no project path, in the record, a dialog's answer and `newTarget`, with the disk never asked; a new project's folder is the default or one Browse… answered in this run; `opened` only for a path the shell issued, the kept folder only from a created new target; `recent-time`: `recentTime` with an injected now and time zone in three catalogs; `recent-list`: the filter, the first selection, Up and Down, Enter on a missing row, the count line; `new-project`: name and tempo validation, Create, the clash line, the requests of create; `project-controller`: create's request order and a refusal at each step, `closeProject`, forget, `openable`, `project.new` and `project.close`; `saved-mark`: `savedAt` (kept until an epoch names another session, told to the listeners through `stamp`) and the changes count; `saved-words`: the menu's first line in three catalogs; `start-view`: the structure against `start-a`'s markup, ARIA, the audio row, a missing row, absent columns; `project-menu` and `top-bar`: `button.session`, the dot, the tooltip, the items per capability and shell, the bar over the start view; `app-menu`: Close Project, recent entries without missing ones; `i18n-catalogs`; Node `ui-tokens`, `mockup-fidelity`) | Y (`start-projects.spec` (a) first launch and Enter, tempo 96; (b) an existing name, nothing overwritten, Use "name 2"; (c) times, a missing row, the filter, Enter opens; (d) Remove from list on a live and a missing row, nothing on disk changed; (e) Browse and the kept folder after a relaunch; (f) the project menu, Save, the words, Rename, Close Project and Enter reopening, the bar over the start view; (h) the menu's first line follows a Save that answers while the menu is open (the time alone changes); (g) through the real bridge a folder the shell did not issue, a share and an invented bundle are refused and the record does not change; `project.spec` and `plain-tab.spec` on the new start view (`record-path.spec` is unchanged: it only checks that the start view is hidden); `i18n-fit` the start view and the project menu in four locales at 1440x900 and 1024x700, the chord and the filter's placeholder at 4.5:1; `shell-layout.spec` the overlap test with the dot) | report (the start view and the project menu in en and zh-TW beside the arrange mockup's `start-a.png` and `transport-a-state3.png`; the mockup is Chinese only, 11.2) | 29's caption replaced; six states appended, 75 to 80 (the start view with recents and a missing row, the name clash, the filter with no match, the missing row's menu, the project menu on a changed session, the project menu after Save) | 3 | - (the screenshots, by eye (maintainer)) |

Per acceptance item (`m5c-ui-start-projects`): 1 `projects` (v2, missing kept,
`forgetRecent`, `newTarget`, "nothing deleted"), `recent-time`, `recent-list`,
`new-project`, `project-controller` (create, `closeProject`, forget,
`openable`), `start-view`, e2e `start-projects` (a) to (e), `project` (a), (b),
(e), (f); 2 `project-menu`, `top-bar`, `saved-mark`, `saved-words`,
`project-controller` (`project.close`), `app-menu`, e2e `start-projects` (f), (h),
`plain-tab`, `shell-layout`; 3 `i18n-catalogs`, Node `ui-tokens` and
`mockup-fidelity` (no new token or shared rule), e2e `i18n-fit`, `ux-tour` (75
to 80), the fidelity run's screenshots and the side-by-side pairs by eye. The
review at landing: `project-access` and e2e `start-projects` (g) (the paths
the shell takes from the window).

| m5c-ui-plans (UI redesign 4.3, 4.5, 11.1 "AI plans"; the mix-ai mockup's `plans-a`; architecture spec "Frontend") | | | Y (`plan-actions`: listen sends only `audition.preview {plan, steps?}`, stop `audition.hear {side: "main"}`, Apply N / M `plan.approve` (with `steps` for a proper subset) then `plan.apply`, undo `plan.rollback {plan}`, an approved and a branch-proposed plan's Apply and Reject, the disabled reasons, `actionMethods`; `plan-card`: the statuses, the merged split row, the groups, the rest sentence, no hash or revision in the card's data; `plans-tab` and `plan-panel`: the markup against `plans-a`, no hearing switch in the tab row, no hash, 8-hex or `r<N>` in the card's text, locked ticks, the needs-update notice and its redo button, the connect block without a key; `connection-settings`: the configuration's URL and header, the handler answers its own page with a boolean only; `renderer-sources`: no `mcpToken` under the renderer, preload's `copyAgentConnection`; `plan-store`, `edit-guard`: the preview's plan and steps, the guard while it is heard; `heard-ghosts`, `plan-ghosts`: a preview's solid ghosts without a branch snapshot; `audition-keys`, `key-audit`, `key-commands-list`: `plans.stepNext` / `plans.stepPrev` on Alt+Down / Alt+Up, Shift+A, Mod+Enter, Escape in the right zone; `plan-step-keys`: Space alone ticks, Space stays the window's transport key, the step moved to takes the focus on its tick (its target button when the tick cannot change); `plan-step-rows`: plans-a's short values for a placed and a moved clip; `composer`, `plans-tab`: the "About" tag inside the box before its input row (`.composer > span.ctx + div.in`) with the track's colour dot and "(the selected track)", the group heads' second span (the card's place, the history's count), the card's A/B rule stretching its halves; `i18n-catalogs`, `i18n-no-literals`) | Y (`plan-review`: untick two, B, `plan.status` validated with the same hash, no child plan, no branch, `heard: "preview"`, stop, Apply 6 / 6; a partial apply's line before the press and one history row after; Reject with a reason; Undo back to the document hash before the apply; the group heads' figure at the right; the A/B halves filling the block in A and in B; needs update with the redo request at the test agent's `next_request`, absent without an agent; no agent: the clipboard holds the address and the token, the renderer never; `audition`: frame, banner, Shift+A, Escape, locked ticks, a structural edit refused; `ghosts`, `keymap`: Alt+Down / Alt+Up, Space ticks and unticks the focused step and starts no playback; `composer`: a selected track's tag inside the box, removed, the next `agent.request` without the selection, a new selection brings it back; `i18n-fit`: the new controls in three locales and the pseudo-locale at 1440x900 and 1024x700, the card buttons' side padding and the 12 px under the needs-update notice, every step name of the fidelity session's plan whole beside its value, the composer's context tag and its remove control; the review of 2026-12-28: the steps head on one line in en, zh-Hant and zh-Hans in every state and by name in en while listening, the no-agent box's whole placeholder; with `plan-review.spec` Apply ending the button row enabled and disabled and the card's place counted by arrival, `composer.spec` the dimmed box and its sentence, `sends-buses.spec` (m) the send slot's name before its value, `start-projects.spec` (h) the "Will create" path breaking after a separator) | report (the Plans tab's states in en and zh-TW beside the mix-ai mockup's `shots/plans-a.png`; the old mockup's `hearing-switch` and `plan-*` parts reported as differing, 11.2) | `ux-tour` "AI plans tour (m5c-ui-plans)": waiting, listening to B, part ticked with its line, reject reason, needs update, history with undo, no agent, the composer's context tag for a selected track | 3 | Plans live in engine memory: history and Undo are empty after a restart (4.5 C8); the screenshots, by eye (maintainer) |

Per acceptance item (`m5c-ui-plans`): 1 `plan-card`, `plans-tab`, `plan-panel`,
`plan-actions`, `plan-selection` (no card after a decision, the Apply key's fresh press, the 600 ms settle on a controlled timer), `plan-panel` (the settling reason as tooltip and description; the header counts the steps heard), `i18n-catalogs` (the words around the card), e2e `plan-review` (reject, undo); 2 `plan-actions` (listen; Apply is the steps heard),
`plan-store`, e2e `plan-review` (untick, listen, stop, apply all; the partial
apply's line; the held Apply key and the card after a decision); 3 `plan-panel` (needs update, connect block; the redo request by hash and ref, no title and no name),
`connection-settings`, `renderer-sources`, e2e `plan-review` (needs update, no
agent); 4 `heard-ghosts`, `plan-ghosts`, `audition-keys`, `key-audit`,
`key-commands-list`, `plan-step-keys`, e2e `ghosts`, `keymap` (Alt+Down / Alt+Up and Space), `audition`; 5 `i18n-catalogs`,
`i18n-no-literals`, `ui-tokens`, `mockup-fidelity`, e2e `i18n-fit`, `ux-tour`,
and the side-by-side screenshots by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-toolbar-ruler (UI redesign 3.0, 3.2, 3.6, 11.1; the arrange mockup's `toolbar-a` and `ruler-markers`) | | | Y (`snap`: the grid values in the menu's order and their steps written by hand, with and without Triplets, every value snapping to its own lines on both sides of a tempo change in whole frames, Triplets ignored for Bar, Beat and Adapt to Zoom, Grid Relative with 1/16T across the change; `snap-state`: the field's text, the hint for each type, snap off, Triplets and Adapt to Zoom, the no-snap modifier's key; `layout`: the five note values, `snap.triplet` round-tripped, `snapTriplet`; `wind-commands`, `nudge-commands`: one grid step; `toolbar-port`: the toolbar's children against `toolbar-a`'s, the tools by gate with no empty box, the gaps, the keys in `sub`, `aria-disabled` with no title, the split Snap field, the grid and snap type menus against the mockup's, their sentences in `small`, Triplets disabled with its reason at its right; `tool-tooltip`: each tool's name, key and sentence from the preset, Range naming Delete Time and Draw a moved point in the three catalogs, the reason instead; `info-line-port`: the hint line with the tool and F9 / F10; `zoomer`: the zoom control against `.zoomer`, each button's command and key, Selection disabled without a selection, the slider's log2 scale; `ruler-menu`: the items, their gestures per platform, the position rounded down to the sixteenth, the disabled locator items with their reasons, what each item sends; `marker-menus`: the marker head, the Go to list and a marker's menu against `ruler-markers`, the disabled states with their reasons shown and the guard; `marker-commands`: `addCycleFromLocatorsCommand`; `marker-navigation`: `goToList`, `markerMenuItems`; `timeline-ruler`: bar, bar.beat, bar.beat.sixteenth, no label off the sixteenth, no tick count at any zoom or tempo; `locators`: `bandText` giving way word first, then positions; `timeline-layers`: the band's labels, their 4.5 to 1 contrast in both states, `contextAt` (the ruler's frame snapped as a locator click is, the marker row's empty space inert); `timeline-canvas-locale`: the band's Chinese word at 11 px; `track-list-port`, `event-display`: the marker head and the zoom control in place, no scroll-bar handle; `app-menu`, `key-commands-list`: `marker.addCycle`; `edit-guard-ui`: the guarded tools `aria-disabled` with the reason in the tooltip; `i18n-catalogs`) | Y (`toolbar-ruler.spec` (a) to (j): the grid menu with Triplets and the hint, a tool's tooltip and the hint line, the zoom control's buttons and slider sending nothing, the ruler's menu with one revision per locator or marker item, the marker head's + Marker, + Cycle and Go to, a marker's menu with rename and delete, a right-click on either snap half opening the type menu, the ruler's menu at the snapped frame, nothing on the marker row's empty space, the toolbar's and the marker head's colours; (k) what cannot be chosen `--tx-hint` at 4.5 to 1 with its reason shown, the menus' sentences in the UI font; `tools.spec`, `edit-more.spec`, `edit-basics.spec`, `arrange.spec`, `markers.spec`, `i18n.spec` follow the new parts; `i18n-fit`: the grid menu, the ruler's menu, the Go to list, a cycle marker's menu, a tool's tooltip, the zoom control and the hint line in four locales, the menus' hints, gestures and reasons at 11 px or more in Chinese; the toolbar inside the project zone with the proposal pill, the hint going first, and the zoom control whole, at both sizes; the marker head at the track list's default and smallest width) | report (`toolbar`, `info-line` and the ruler with the marker row in en and zh-TW beside `toolbar-a.png` and `ruler-markers.png`) | Y (eight states appended: the grid menu with the hint, a tool's tooltip with the hint line, the zoom control, the ruler's menu, the Go to list; then, with the locators at 5.1 and 9.1 and cycle on, the locator band's text with the markers, the Go to list with its Cycle markers section and a cycle marker's menu) | 3 | the Seconds ruler (phase 3) and "Right-click: menu" in the hint line (m5c-ui-clips-automation) are follow-ups; the screenshots, by eye (maintainer) |

Per acceptance item (`m5c-ui-toolbar-ruler`): 1 `snap` (every value across a
tempo change), `snap-state`, `toolbar-port`, `tool-tooltip`, `info-line-port`,
`zoomer`, `layout`, e2e `toolbar-ruler.spec` (a), (b), (c), `tools.spec`; 2
`ruler-menu`, `marker-menus`, `marker-navigation`, `marker-commands`,
`timeline-ruler` (no tick count), `locators` (`bandText`), e2e
`toolbar-ruler.spec` (d), (e), (f), (l) (a marker's menu over the right
zone's divider: no row covered, no stacking context above it); 3 `i18n-catalogs`, Node `mockup-fidelity`
(`.zoomer` and `.tooltip` in base.css on existing tokens, the rest scoped in
shell.css), `ui-tokens`, e2e `i18n-fit`, `ux-tour` (the appended states, 91 to 98), the
fidelity run's screenshots and the side-by-side pairs by eye.

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m5c-ui-media-meter (UI redesign 11.1 "Media tab, Meter tab and DSP panel", 11.2; the mix-ai mockup's `meter`, `media` and `dialogs`; architecture spec "Frontend") | | | Y (`media-drop`: `batchPlacementCommand`, N files one command list, a `track.add` per new lane and a `clip.place` per file, sequential positions, a vanished track falling back to `track.add`; `media-import`: a drop of three files one `command.execute` after the last job, a failed file skipped and the rest closing up, an existing file placed by its returned `mediaId`, list-only no execute, the guard, each failure code its catalog sentence and no bare code; `import-options`: the three options, the selected-track option disabled with its reason, an option whose command the engine does not list left out, Remember kept in an injected storage, the dialog skipped when remembered unless the option cannot apply, Enter imports and Escape cancels, `shell.css`'s rules under `.import-options` and `.chkrow` under its two roots; `media-tab`: the mockup's `.mtool`, `.mhead`, `.mrow` (`.wf`, `.nm`, `.chn`, use) and `.mfoot` (`.who` and three buttons), no rate column, "Unused", All / Unused with counts, the selection, the reason beside a disabled Remove, the rows' keys (Up, Down, Home, End, Enter and Space on a row not selected), the empty drop zone naming the formats, the importing row's bar, parts absent without their capability, the guard, `insertAtCursorCommand`; `meter-settings`: `siann.meter.v1` parsed and written, -14 by default, reset on play on, the timed hold, bad values falling back; `loudness-target`: the delta line's three sentences and the 0.5 LU tolerance at its two ends, the hint colour and the warning colour only above the target (`shell.css`), the bar's fill and the target line's place on -30 to 0; `meter-tab`: the mockup's `.mp`, `.bigmeter` with the signed scale, `.mv`, the target select, the checkbox, Reset, the gear menu, parts absent per capability, no loudness value through React; `peak-hold`: until reset keeps the line, the timed hold stays 1.5 s; `reset-on-play`: a stopped-to-playing edge sends `meter.reset_loudness` once and clears the peaks, only when on and listed; `dsp-panel`, `top-bar`: `button.dsp` with the same `data-part`, the panel's rows through refs, the warning above 80 %, `XrunLatch`, and its wiring `bindDspDropouts` (a rise while the panel is closed writes the error state, opening and closing the panel both acknowledge, a rise while it is open latches nothing; `DspLoad` sets the panel's state in one place, through it), Audio settings absent without Studio Setup; `key-preset`, `key-audit`, `key-commands-list`, `app-menu`: `media.insert` (Enter) and `media.rename` (F2) in the right zone, Import Audio Files… in the Project menu; `i18n-catalogs`) | Y (`media.spec`: waveforms drawn, select, the keyboard alone selecting a row (Space, the arrows), inserting it with Enter and reaching Remove, Enter inserts at the cursor in one revision, F2 renames, Remove; Import opens the dialog on the media list; a drop on the tab opens it and the selected-track option places three files in one revision, one undo removing the three clips while the media stay, and a kept choice skips the dialog ("each file on a new track" is not driven end to end: `media-import` and `import-options`); the two-file drop on the event display one revision; a file of another type and a truncated WAV explained in words; `meter.spec`: a well taller than `--meter-scale-h` at the test's one window size, the target -14 by default, its line, kept over a relaunch, Reset clearing the integrated value and a click clearing the peak, reset on play, the DSP panel's load, dropouts and device line, Audio settings opening Studio Setup, no React commit while playing, (i) the dropouts' error colour on the top bar: latched by a rise while the panel is closed, acknowledged by opening it and by closing it (Escape and the button) for a rise while it was open; `i18n-fit`: the new controls at 1440x900 and 1024x700 in four locales, a row's "Unused" and the search field's whole placeholder in the three catalogs; `shell-layout`: the overlap test unchanged) | report (the Media and Meter tabs and the dialogs in en and zh-TW beside the mix-ai mockup's `shots/media.png`, `meter.png` and `dialogs.png`, which are Chinese only, 11.2) | `ux-tour` "Media and meter tour (m5c-ui-media-meter)": the empty project's drop zone, the Media tab with rows and a selection, a used file that cannot be removed, the import options dialog, an explained failure (a damaged WAV's toast), the Meter tab over its target, the gear menu, the DSP panel (the importing row's bar is not shot: the tour has no way to hold a job at a known progress; `media-tab` covers its markup) | 3 | A truly single undo of an import needs an engine batch import (11.1, not in M5c); the screenshots, by eye (maintainer) |
| m5c-ui-inserts (UI redesign 3.4, 11.1 "Inserts and the plugin picker", 11.2; the mix-ai mockup's `inserts-a` and `inserts-states`) | | | Y (`plugin-recent`: untrusted storage, newest first, five at most, a record moves to the front, storage that throws, `recentOf` drops what the registry no longer lists; `plugin-picker` (the picker's controller, `plugin-actions` and the panel): the phases reading, none, list, checking and failed, Recently used then All plugins with an empty query and one flat list with a query, the active row stopping at the ends and reset by a search, choose on an allowed install (one instantiate, recorded, closed, the editor only with the methods and `capabilities.editor` not false), choose on a not-allowed install asks and sends nothing, cancel, confirm then approve then instantiate, no other path to `plugin.approve`, failure kept with its code, retry and back, replace as one `command.execute` of `plugin.remove` and `plugin.insert` with the old index, a `slt_` id, uid, name, path and `stateBlob: null`, a late answer dropped, `instantiate`'s slot id and capabilities, `openEditorQuiet`, `replace`; the markup against inserts-a (`div.menu.picker`, the mockup's class; no `<dialog>`, no close button, no category or vendor), the combobox and the options, `.need`, the four state panels and their roles, "Code plugin_load_failed", the question as the shared `dialog.dlg.ask` naming the path in `.code` with `.btn.quiet` Cancel and `.btn.primary` (no second primary rule in `shell.css`), the guard's reason; `insert-slot-port`: `pickerAt` (the slot's right edge and top), `slotWords` for every code, the menu items by capability, the loaded slot's menu and states 5 and 6 against the mockup, the strip slot of D6 (no `.slot-btn`), the dot's `aria-pressed` and ring, the missing slot's icon, word and description, the `state_missing` tooltip, the Inspector's `.islot` word, `samePath`, `allowState` (the allowed line from the registry's `approved` flag, in every slot of the install) and the allowed menu without the not-allowed sentence, the Chinese minimum of 11 px for the slot's word, `.islot-state` and the picker's small lines in `shell.css`; `strip-port`: the rack against strip()'s `.ins` with inserts-a's slot; `inspector-port`: the `.islot` word in place of the code; `edit-guard-ui`: the dot, the empty slot and the picker's rows held; `i18n-catalogs`: the new keys, no "Approve" or 核准 under `picker.*` and `inserts.*`) | Y (`inserts` block A (a) the picker at the slot by position (its left edge on the slot's right edge and its top on the slot's top, within 2 px), the keys, the question with the file's path before any approval, never skipped, (b) Recently used, (c) the dot, the menu, Replace in one revision and one undo, Delete, (d) a library that does not load: the failed panel with its code, no revision, still not allowed, (e) a missing and a not-allowed slot in words with their menus, Allow… and Remove this slot, the allowed line again after the menu is reopened and in the Channel zone's strip, (f) the rack of three, the Inserts switch, the plan's ring and dim; block B the editor opening after Enter and closing on a double-click; the walkthrough, `sends-buses` (h), `ux-tour` 34; `i18n-fit`: the picker's parts, the question, the failed panel, the slot's menu and the missing and not-allowed slots in four locales at 1440x900 and 1024x700, each slot's word whole inside its slot and the name at least one em wide in the shipped locales, Chinese text of the module at least 11 px) | report (the picker, the slot menu and the slot states in en and zh-TW beside the mix-ai mockup's `inserts-a.png` and `inserts-states.png`; reading, none found and being checked are unit renders only) | the picker at the slot with Recently used and All plugins, the first-use question, the failed panel, the loaded slot's menu, a missing slot and its menu, a not-allowed slot and its menu, appended, in en, zh-Hant and zh-Hans (`ux-tour-locale`, in `npm test`: the tour asserts catalog text through `translator(LOCALE)`, never an English literal) | 3; block B Windows | - (reading, none found and being checked cannot be held against the real engine, which scans the machine's standard folders too: unit renders; the screenshots, by eye (maintainer)) |
| m5c-ui-clips-automation (UI redesign 11.1, "The clip's menu", "The menu of empty space", "The info line", "Rows and the lane header", "A click adds a point, and W's menu"; the arrange mockup's `event-display-a` and `automation-a`) | - (no engine change) | - | Y (`clip-menu`: the clip menu's items, groups and keys from the preset, Glue and Show in Media without a key, the engine-wanting items absent, Split at Cursor, Glue and Loop Selection disabled with their reasons, the edit guard on every structural item, the head (title or "N clips"), the space menu's Paste disabled "Nothing copied", Import absent without the bridge, the tools as radios under "Tools", `menuOf` per context; `event-display`: both menus against `event-display-a`'s, `.mh`, `kbd`, `small`, `.chk`, the drag tooltip the shared `div.tooltip.drag-tooltip`; `info-line-port`: six `b.num.ed`, End plain, `span.tip`, the hint line's "Right-click: menu", the fade curve button and `FadeCurveMenuView`; `fade-commands`: `fadeCurveCommand` over the selected clips with that fade; `clip-title`: `mutedTitle`; `drag-words`: bars, beats and sixteenths, under a sixteenth, across a tempo change, `dragTip`'s first line the position alone (no tick delta); `automation-rows`: the default rows, the stored list's order and skipped keys, close, change, add, the parameter and add menus; `automation-lanes`: `scaleMarks`, `cursorValueText`; `lane-edit`: a segment click adds a point on the curve; `geometry`: 72 px rows and the 24 px add row; `layout`: `automationRows` round-tripped and per session; `automation-channel`: W's menu items and changes; `track-list-port`: the lane headers against `automation-a`'s `.lane-head` and `.lane-add`, the lane's own R, the value and point count, the armed write, the stored rows, the add row `aria-disabled` "Every parameter is shown" with nothing left, the arrow's `.aut` size, radius, colour and hover through the tokens with the mockup's values; `media-tab`: a reveal is a request taken once, `revealStep` (scroll, clear the search or the Unused filter, drop, wait); `clip-menu` also: `menuClip` (the clicked clip of a selection, not its primary one) and `SPACE_MENU_COMMANDS` (Paste and Paste at Origin are the commands whose keys they show); `timeline-layers`: `contextAt` (clip selected, lane space at the edit frame, a row), a segment click, the scale's marks, Object Selection adding a point on empty row space; `i18n-catalogs`) | Y (`clips-menu.spec` (1) to (7): a clip's menu with one revision and one undo per edit, Show in Media selecting the file, Split at Cursor's reason, the muted title, (2b) Unmute on a muted clip that is not the selection's primary one, the menu key and Shift+F10, the space menu's Paste at the project cursor as Ctrl+V pastes (not under the pointer), Move cursor here, Add marker here (read from the engine's document) and a tool, the info line's six values and the fade curve as one command list, the drag tooltip on the shared `.tooltip` (the position alone on its first line, the words in `small`, 11 px in Chinese), no menu on a row; clicks read the clips once the canvas has settled; `show-in-media.spec` (1) to (3): the clip's row, the last of 41, scrolled into view and selected, again after scrolling away, a search that hides it cleared, the Unused filter that hides it cleared and the footer naming the file; `automation.spec` (8) to (13): a lane header's parameter, value, R, close and add row, 72 px rows, the scale, the parameter menu in place; (12) the parameter and add menus drawn where they open and on top (each item's centre hits the item), Add `aria-disabled` with nothing left; (13) the arrow 16 by 14 px, 3 px radius, `--tx-3`, `--bg-4` and `--tx-1` on hover, in the number's column; Object Selection adding points; W's menu by right-click, Shift+F10, a long press and on the strip; the value at the cursor with zero React commits and no animation frame while stopped; `arrange.spec` the space menu; `i18n-fit` the menus, the info line and the lane headers at the default and the smallest width, `.l2`, the add row and the tip at 11 px or more in Chinese, the close button at 4.5 to 1) | report (`mockup-fidelity.spec`'s `clipsAutomationStates`, in en and zh-TW: `event-display`, `clip-menu` and `space-menu` beside `event-display-a.png` and its states 1 and 2; `automation-lanes`, `lane-param-menu`, `write-menu` and `lane-add-menu` beside `automation-a.png` and its states 1 to 3, as `<state>.side-by-side.png`; `fade-curve-menu.app.png` alone) | Y (nine states appended: a clip's menu, the info line, the fade curve menu, the space menu, a clip dragged, the lane headers, the parameter menu, the add menu with Pan's row closed, W's menu) | 3 | the side-by-side screenshots, by eye (maintainer); Rename stays absent (E-4) |
| m5c-ui-channel-inspector (UI redesign 2.1, 3.4, 11.1 "The Channel zone and the Inspector", 11.2; the mix-ai mockup's `channel-a`, the arrange mockup's `inspector-a`) | - (no engine change) | - | Y (`layout`: the Channel zone 148 px within 148-240, a stored 96 loaded as 148, the six section keys parsed field by field, `section` set explicitly, `sectionOnly`; `inspector-sections`: `sectionOpen`, `firstLine`, `summaryOf`, `projectSummary`; `channel-zone-port`: channel-a's `.cz` and its parts, the head, the three sections with every slot and the empty one, Routing's `.kv` rows (the label, `button.slot.route` with the name) against channel-a's markup, the send's value whole ("pre -12.0 dB"), the buttons without e, a section the engine lacks left out; `inspector-port`: every head one button with its summary, the stored state over the automatic rule, the Agent changes section only while something is pending, the Routing, Inserts and Sends sections, the head's `svg.ch` and `span.sum`, the Inspector send's value whole ("-6.0 dB", "pre 0.0 dB"), the empty state against `#inspEmpty`, no box for a missing part; `notepad-port`, `recording-port`, `insert-slot-port`, `strip-port`, `shell-frame`; `i18n-catalogs`: the new keys) | Y (`channel-zone.spec`: 148 px, the drag within 148-240, channel-a's order, Routing's `.kv` label column and the route slot's chevron, the send's value whole, the fader at most 240 px and at least 140 px in a short window with the sections scrolling and no scrollbar, the fader giving way to 140 px before the sections scroll, "+ Send" and "+ Insert" (`SIANN_TEST_PLUGIN_CLAP`); `inspector.spec`: the empty state, shut sections with summaries, a send opening Sends, a closed section kept over a relaunch, Ctrl-click, the "+" of a shut head, no Sends without buses; `i18n-fit`: the heads, summaries, empty state, the Inspector send's whole value inside its slot and the Channel zone in every locale; the other specs open Routing with `openSection`) | report (`channel-zone.side-by-side.png` beside `mix-ai/shots/channel-a.png`; `left-zone.sends.side-by-side.png`, a selected track with shut sections and Sends opened by itself, and `left-zone.empty.side-by-side.png`, nothing selected, beside `arrange/shots/inspector-a.png`; en and zh-TW) | Y (appended: "Channel zone and Inspector tour", six states) | 3 | - (the screenshots, by eye (maintainer)) |
| m5c-ui-feedback-window (UI redesign 2.1, 11.1 "Messages", "What is not asked", "Wording", "Contrast and size", 11.2; the mix-ai mockup's messages, banner and dialogs) | - (no engine change) | Y (the architecture spec: the restart state's IPC, the close question, About's Copy diagnostics (`siann:diagnostics:copy`) and their preload entries; `spec-docs`) | Y (`toasts`, `message-view`, `recent-list`: the four kinds, the error kept, the fold, the history and its unread count; `connection-banner`, `loss-report`, `supervisor`: the countdown, Retry, the loss sentence only when durable, the restart state; `undo-offer`, `removal-words`, `plan-applied`, `toast-arrivals`: Undo while the revision is the head, the revision id of the result, an applied plan's message with the plan card's Undo, View on the assistant's message; `i18n-describe`, `undo-redo`, `record-store`: a refusal's words first and its code small, nothing to undo a notice; `session-client`, `gesture-controller`: the loss witness counts an unanswered `gesture.end` and a gesture open at the loss; `ask-dialog`, `dialog-keys`, `close-question`, `window-close`, `missing-project`, `ask-unsafe`: the consequence, the verb, Enter never on an unsafe answer (Stop and close, the device change while recording, Allow, a pending take's Discard take), the close question's 5 s bound lifted once shown, the missing project's Remove from list with the mockup's margin and no class `start`; `repeat-dialog`, `repeat-preview`: where the copies go, the title naming the clip and the labelled row; `loss-report`, `session-client` (27) to (29), `record-store`: every request that commits a revision and every import counted at the loss, every protocol method the app names classified (commits, ends a recording or a write pass, a job, or neither) so that a new request fails until it is, `plugin.instantiate` committing, an accepted Keep a job until its job ends, takes being committed the recording's; `status-bar`, `diagnostics-text`, `diagnostics-copy`, `renderer-sources`: About in the mockup's markup (`div.kv2` of `span` and `b`, `b.num` for figures only, no `dl`), Version the app's and the engine's row with the commit's first 7 characters, the diagnostics a closed `details` with the whole commit, Copy diagnostics built from the panel's rows, never a token (scrubbed in the renderer, the engine's own taken out by the shell); `close-question`, `ask-unsafe`: the close question's body naming the track and the recorded time (`b.mono`) in three languages, Keep recording first; `timeline-layers`, `undo-offer`: a clip removed by the Erase tool, Cut or Delete reported once with its revision, the one done message with Undo; `source-link`: only the engine's source address or a path under it leaves the app, over https; `plan-store`: a plan first found by the list after `session.changed` arrives once; `i18n-wording`, `i18n-catalogs`, `han-font`, `status-bar`, `app-menu`: the wording table in three catalogs, Chinese at 11 px or more, About, the source link, Window > Language) | Y (`edit-basics`, `add-track`, `sends-buses`: removals not asked, Undo on the message; `connection`: the done message on reconnect, no revision; `recording`: a pending take's Discard asks first, Enter on Discard take does nothing; `edit-more`: Repeat's title names the clip, Erase and Ctrl+X each raise the one done message with Undo; `studio-setup`: the shared question; `status-bar`: About on the real engine (the app's version, the engine's short commit, figures alone in the monospaced face in en and zh-Hant, the source underlined, the diagnostics closed, Copy diagnostics on the clipboard without the engine's token or MCP key); `shell`, `shell-layout`, `packaged`, `fonts`: About and the source link; `hardening`: the source address alone is handed to the browser, another https address, http and a file denied and handed to nothing; `i18n`: Window > Language; `i18n-fit`: the four kinds with an action and a detail in every locale, Recent messages, About, the disconnect banner, the close question while recording (its body names Vox Lead and the recorded time in en and zh-Hant, Keep recording first; Enter on Stop and close does nothing, Escape keeps recording) and the missing project in every locale at both sizes (its buttons on one row, Cancel beside Locate folder…), Escape closing Recent messages, no message over the zoom control, the pending take's question, and a sample of contrast 4.5:1 and Chinese at 11 px over the whole window in en and zh-TW; `plan-review`: View, and Apply's done message whose Undo rolls the plan back; `transport`: nothing to undo is a notice without its code; `test/ui-tokens.test.js`: the shell.css rules that set the shared rules' dim or small text right, the shared .toast's shadow unrestated, the messages above the zoomer, the mockup's .banner, Repeat's shared .frow) | report (the status bar region; each state the whole window beside the accepted review's shot, `<state>.side-by-side.png`: `feedback-messages`, `feedback-banner` and `bus-remove-message` against mix-ai `feedback-a.png`, `about` against mix-ai `dialogs.png`, `repeat-dialog`, `close-question` and `missing-project` against arrange `dialogs.png`; en and zh-TW) | Y (appended: "Messages, disconnection and About tour": the four kinds raised by the window, Recent messages, the banner, About and its diagnostics opened, Window > Language, Repeat, the close question while recording and the missing project) | 3 | - (the screenshots, by eye (maintainer); the nightly tour run) |

Per acceptance item (`m5c-ui-channel-inspector`): 1 `layout` "the Channel zone: 148 px, 148-240, collapsed by default ...", `channel-zone-port` "the zone is channel-a's .cz: the head, the three sections, a spacer, pan, buttons, fader, readout, name tag", "no rack limit: five inserts give five slots and the empty one", "a section the engine cannot show is left out, and takes no space (11.2)", e2e `channel-zone.spec` "channel-a: head, Routing, Inserts, Sends, spacer, pan, buttons, fader, readout, name tag, at 148 px; the fader at most 240 px", "a short window: the sections scroll as one with no scrollbar, the fixed rows stay, the fader keeps 140 px ...", "the fader gives way before the sections scroll: between 240 and 140 px, and at 140 px whenever they scroll (11.1 (c))", `channel-zone-port` "Routing is channel-a's: a .kv row each, the label In or Out, then button.slot.route with the name", `send-menu` "the whole value: one decimal at every level and the unit; the short form has neither"; 2 `inspector-sections` "sectionOpen: a stored value wins; nothing stored is the automatic rule (f)", "summaryOf: routing, inserts, sends, automation, notepad and agent changes, a count never shortened", "projectSummary: the name, track and bus counts, the length from the last clip's end, the tempo and the rate", `layout` "a section head sets its section explicitly; Ctrl-click opens one and shuts the others, all recorded", `inspector-port` "every head is inspector-a's: one button with the chevron, the title and the summary; aria-expanded follows the section", "the open state: a stored value wins over the automatic rule, both ways, for every section", "reduced capabilities leave the controls out, and they take no space (11.2)", "nothing selected: inspector-a's empty state, the project's facts, Add Track with its key, the key rows from the preset", e2e `inspector.spec` "a track: shut sections with their summaries; a send opens Sends by itself; a closed section stays closed ...", "Ctrl-click (Cmd-click on macOS) opens that section only ...", "nothing selected: the empty state with the project's facts and the keys ..."; 3 `i18n-catalogs`, Node `ui-tokens` (`--channel-zone-w`, the one new token), `mockup-fidelity` "m5c-ui-channel-inspector: no .inspector-hold rule, no slot-button rule kept for it, the new rules under .channel-zone and .leftzone", e2e `i18n-fit.spec` "the Inspector's heads, summaries and empty state and the Channel zone fit in every locale at either window size", `ux-tour.spec` "Channel zone and Inspector tour (m5c-ui-channel-inspector)", the fidelity run's screenshots and the side-by-side pairs by eye.

Per acceptance item (`m5c-ui-media-meter`): 1 `media-drop`, `media-import`,
`import-options`, `media-tab`, `key-preset`, `key-audit`, `key-commands-list`,
`app-menu` (`media-tab` also for "Preview is absent": no preview control in
the markup), e2e `media.spec` (waveforms, footer actions, the dialog's media
list and selected-track options, one revision and one undo for three files,
the explained failures); 2 `meter-settings`, `loudness-target`, `meter-tab`,
`peak-hold`, `reset-on-play`, `dsp-panel`, `top-bar`, e2e `meter.spec` (the
height, the target kept over a relaunch, Reset, reset on play, the DSP panel,
the dropouts' latch (i), no React commit); 3 `i18n-catalogs`, `i18n-no-literals`, Node `ui-tokens`,
`mockup-fidelity` (no new token, no shared rule changed), e2e `i18n-fit`,
`ux-tour` (the appended states, 99 to 106), the fidelity run's screenshots and the
side-by-side pairs by eye.

Per acceptance item (`m5c-ui-inserts`): 1 `plugin-picker` (rows, keys, choose, editor,
the markup and the combobox), e2e `inserts.spec` (a) (the position), (b), block B, `insert-slot-port` (`pickerAt`); 2 `plugin-picker`
(phases, the question, confirm then approve, replace, the four panels),
`insert-slot-port` (`slotWords`, the slot's words and menus, `allowState`), e2e
`inserts.spec` (a) (the question, never skipped), (d), (e); 3 `i18n-catalogs`,
`insert-slot-port` (the Chinese minimum), Node `ui-tokens` (no literal, no new token),
e2e `i18n-fit`, `ux-tour` (the appended states, 107 to 112), the side-by-side screenshots by eye.

Per acceptance item (`m5c-ui-clips-automation`): 1 `clip-menu`, `tooltip-place` (the drag tooltip inside the event display), `event-display`,
`info-line-port`, `fade-commands`, `clip-title`, `drag-words`, `timeline-layers`
(`contextAt`), `media-tab` (the reveal), e2e `clips-menu.spec`, `show-in-media.spec`, `arrange.spec`; 2 `automation-rows`,
`automation-lanes`, `lane-edit`, `geometry`, `layout`, `track-list-port`,
`automation-channel`, `timeline-layers`, e2e `automation.spec` (8) to (13), the
frame budget by (11)'s zero commits and no stopped frame; 3 `i18n-catalogs`,
`ui-tokens` (`.lane-head` in project-zone.css on existing tokens, the rest
scoped in shell.css), e2e `i18n-fit`, `ux-tour` (the appended states, from 113), the
fidelity run's side-by-side screenshots in en and zh-TW (`clipsAutomationStates`).


| Feature | N (ctest) | R | U (app unit) | B (Node) | OS | Gaps |
|---|---|---|---|---|---|---|
| m5c-engine-device-config (E3, E4 of the audio setup review; spec Protocol v0 item 44) | Y (`fake_device_test`, `engine_host_test`, `engine_record_test`, `transport_methods_test` and `mcp_adapter_test` `[device_config]`, `engine_launch_test` `[devices][device_config]`; layer D: `juce_device_info_test` `[device_config]`) | p (the configured selection plays under the allocation guard in `engine_host_test`; the JUCE callback's gate is atomics only) | - (no UI in this feature; the capabilities fixtures carry the method and the two features) | Y (`protocol-parity`) | 3 | - (a real ASIO panel is the maintainer's, 3.2; `engine.open_control_panel` has no MCP tool, by `kNotMcp`; tour states changed: none) |

Per acceptance item (`m5c-engine-device-config`): 1 `engine_host_test` "a
selection with a rate and a buffer size opens the device with them and reports
them", "a selection without a rate or a size is the plain one, ...", "a rate or a
size the device refuses is answered and the device that ran before runs again", a
refusal with no earlier device that runs leaves deviceError ...", "a selection with
a rate or a size while the session has no graph changes nothing", "a refusal with no
device object before goes back to the earlier selection and retries nothing", "a device that
opens with another value than asked ...", "the selected rate and size are kept
across a lost device's reopen and session.open", `fake_device_test`
`[device_config]` (the refusing fake), `transport_methods_test` "engine.select_device
passes a rate and a buffer size to the port ...", "... refuses a rate or a size that
is no positive integer before the port", "a refused configuration is
engine.select_device's error code", `engine_launch_test` "select_device opens the
fake device at a rate and a size, ...", `juce_device_info_test` (an explicit rate is
asked once, no fallback); 2 `engine_record_test` "takes recorded at two buffer sizes
in one host land where they were played" (loopback at 128 and 512, the MIDI offset
and the monitoring figure), "a new buffer size while recording ends the take, ...";
3 `engine_host_test` and `transport_methods_test` "engine.devices ... separately",
`juce_device_info_test` (both kinds of type); 4 `engine_host_test`
"engine.open_control_panel is not_supported without a panel and no_device without a
device" (a build that shows no panel answers not_supported first, whatever runs), """engine.open_control_panel without a running device answers the deviceError
code when one is set", "a size changed in the control panel reopens the device at it and is
reported once", "after the control panel the device reopens at the driver's rate, an
explicit one included", `fake_device_test` "driverRate opens at the driver's own
rate, which the fake panel can change", "the audio callback runs on while the control panel holds the
control thread", `transport_methods_test` "engine.open_control_panel answers opened,
or the port's refusal", "engine.capabilities lists engine.open_control_panel with
features deviceConfig and deviceControlPanel", the idempotency case,
`mcp_adapter_test` `[device_config]`, `juce_device_info_test` (the panel's restart
answer, a driver's own restart gated and reported once), `protocol_parity_test`,
Node `protocol-parity` "the device rate, buffer size and control panel are
documented and in the fixture".

| Feature | N (ctest) | R | U (app unit) | B (Node) | OS | Gaps |
|---|---|---|---|---|---|---|
| m5c-engine-io (E5, E6, E7 of the audio setup review; spec Protocol v0 item 46) | Y (`fake_device_test` `[io]`, `graph_driver_test` `[driver][io]`, `realtime_channel_test`, `transport_methods_test` and `mcp_adapter_test` `[io]`, `engine_host_test` `[engine][host][io]`, `engine_record_test` `[engine][record][io]`, `engine_launch_test` `[engine][launch][io]`) | Y (the pair switch, the tone and the input meters run under the allocation guard in `graph_driver_test` and `engine_host_test`; the driver adds atomics and preallocated arrays only) | - (no UI in this feature; the six capabilities fixtures carry the three methods and features) | Y (`protocol-parity`) | 3 | - (no platform skip: every case runs on the fake and manual devices on the three OSes; real interfaces with more than two outputs are the maintainer's, in M5c's `interface-hands-on` gate, and against the shipped engine a pair other than the first two runs on `--device fake --fake-outputs N`; no MCP tool, by `kNotMcp`; tour states changed: none) |

Per acceptance item (`m5c-engine-io`): 1 `graph_driver_test` "the device inputs
are metered without arming while metering is on", `realtime_channel_test`
`[io]` (the `device_input:<n>` entries after the armed tracks', the same epoch, the
frames' values), `transport_methods_test` "input meters run while any connection
asks; a close counts as enabled false" (the last close, `enabled: false`,
`session.open` keeping the askers), `engine_record_test` "the host meters every open
input without arming, after the armed tracks' entries" (an armed track's meter
unchanged, under the allocation guard), "input meters stay on across a device
selection and rebind, and none without an input"; 2 `graph_driver_test` "the test tone sounds on its pair after the master and ends by
itself", "a second test tone restarts it on the new pair", "the test tone reaches no
recorder, and stopTestTone ends it within its fade" (its samples computed independently on the output buffers, at 48 and
44.1 kHz, with and without playback, the fades, a restart on a new pair, the
recorder and the capture bank never see it), `engine_host_test` "the test tone plays
on a pair the device has and is refused otherwise", `engine_record_test` "a test tone
is refused while recording and while its takes are committed", "a recording that
starts while a test tone sounds ends the tone with its fade-out", "a take recorded
right after a refused test tone holds no tone", "an offline render made while a test
tone sounds is bit-identical to one without", `transport_methods_test`
"engine.test_tone answers its pair and its length, or the port's refusal",
`engine_launch_test` `[io]`; 3 `fake_device_test` "a fake device with fewer outputs
than asked opens and reports the ones it has", `graph_driver_test` "the main output
pair carries the master and every other output is silent", "a main output pair the
device lacks falls back to the first two channels", "switching the main output while
playing fades the old pair out and the new one in" (four-channel fake, the other channels silent, direct and
SRC paths, click and count-in on the pair, the fallback, the switch's fade),
`engine_host_test` "the main output is the first two channels by default and any
pair the device has" (kept across a selection, a lost device's reopen and rebind),
"a main output pair the device lacks falls back to the first two and is reported
once", "setMainOutput needs a device and a pair at or above 0",
`transport_methods_test` "engine.set_main_output answers the effective and the
wanted pair", "engine.status and engine.select_device carry the outputs opened and
the main output pair"; 4 the allocation-guard checks above, `transport_methods_test`
"... take an integer first at or above 0 and nothing else", "the three methods are
not_supported without a port and on a port that does not serve them",
"engine.capabilities lists the three methods with features mainOutput, testTone and
inputMeters", `mcp_adapter_test` `[io]`, `protocol_parity_test`, Node
`protocol-parity` "the main output pair, the test tone and the input meters are
documented and in the fixtures".

Hostile input and the findings of the verification and the security review
(`m5c-engine-io`, 2026-12-22). A `first` near the top of int, at each layer:
`graph_driver_test` "a main output pair near the top of int falls back to the first
two channels" (set before the start and while the device runs, under the allocation
guard) and "the test tone refuses a pair near the top of int"; `engine_host_test` "a
main output pair above channel 255, up to the top of int, is refused and changes
nothing"; `transport_methods_test` "engine.set_main_output and engine.test_tone
refuse a first above 255, up to the top of int, before the port"; and
`engine_launch_test` "the engine serves the main output pair, the test tone and the
input meters on the fake device" (256, the top of int and 2^32 refused over the
socket, the wanted pair unchanged, the engine still serving). The bound itself:
`graph_driver_test` "a main output first outside 0 to 255 is stored as the first
two". The meters' reset: `graph_driver_test` "device input meters start from silence
when metering is switched on again" and "device input meters start from silence on a
newly started device", `engine_record_test` "the host's input meters start from
silence when switched on again and on a newly selected input". The tone on one
channel (`channels`): `graph_driver_test` "the test tone on one channel sounds there
only, the last of an odd count included" (three outputs, sample-exact against the
independent tone, under the allocation guard) and "a one-channel test tone after a
pair's fades the pair out and sounds alone", `engine_host_test` "the test tone plays
on one channel alone when asked, the last of the device included",
`transport_methods_test` "engine.test_tone takes channels 1 or 2 and answers it".
`--fake-outputs`: `engine_launch_test` "a fake device with more outputs plays the
master on a pair other than the first two" (five outputs: the listing and its names,
a pair on 2 and 3 and on 3 and 4 effective, 4 and 5 falling back, the tone on 3 and 4
and on 4 alone, kept across `engine.select_device`) and the option's usage errors in
"a fake callback time needs the fake device and sane bounds". Node `protocol-parity`
requires `channels` and the bound on `first` in the two sections. A tone that
sounds as a recording starts is stopped and its fade-out overlaps the take's first
frames at the device output (spec item 46, decided 2026-12-22): `engine_record_test`
"a recording that starts while a test tone sounds ends the tone with its fade-out"
measures that tail and that the master alone follows it.

### M6a Automation (landed features)

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6a-lanes | Y (`automation_lane_test`, `document_test`, `marker_test`, `automation_commands_test`, `commands_test`, `plan_test`, graph `automation_test`, `automation_render_test`, `automation_playback_test`, `automation_session_test`, the version cases of `locators_session_test`, `buses_session_test`, `marker_session_test`, `master_session_test`, `automation_methods_test`, `buses_methods_test`, `mcp_adapter_test`, `cli_test`) | Y (the `[automation][rt]` allocation case under RTSan) | Y (playback and graph link into the desktop engine) | Y (`fixture-parity` v5 lanes fixture, `protocol-parity`; app unit `capabilities`, `read-model`) | 3 | - (no UI: lanes are drawn by `m6a-ui-automation`; tour states changed: none) |

Per acceptance item (`m6a-lanes`), the one item "Breakpoint lanes compile to
preevaluated segments; built-in targets are sample-accurate; interpolation
domains as specified; offline and realtime renders agree": the document by
`automation_lane_test` against the Node generator's v5 fixture (round trip,
hashes of documents without lanes unchanged, v5 written and v1 to v4 read,
`automationLanes` in a v1 to v4 document `unknown_field`, every validation
code); the commands by `automation_commands_test` (one revision declaring
`automation_lane:<id>`, every refusal, undo and redo, the cascades of
`track.remove`, `bus.remove` and `send.remove`) and `plan_test` (plan steps,
staleness, rollback); the segments by graph `automation_test`
"compileSegments ..." and the evaluation, sample accurate against the closed
form (gain, pan mono and stereo, send level, minus infinity in amplitude, hold
before and after, read false and no points bit-identical, mute and solo, block
sizes 1 to 4096 and a mid-segment start bit-identical, a node behind
`FakeLatencyNode(64)`, a parameter set not heard under a lane); the offline
render by `automation_render_test` (every target against the closed form, a
latent insert, a document without lanes unchanged, block sizes) and the
realtime one by `automation_playback_test` (equal to `renderOffline` after the
fade-in, after a locate into a segment, a cycle across segments, an
`automation.set_points` revision while playing, no allocation on the audio
thread); save, reopen, replay and rollback by `automation_session_test`; the
protocol by `automation_methods_test` (session.changed, sync, fetch, preview,
capabilities), `buses_methods_test` (cascades), `mcp_adapter_test` (execute)
and `protocol-parity`.

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6a-write-passes | Y (command `write_pass_test`, `commands_test` and `cli_test` catalogs, `automation_session_test`, graph `automation_test` `[override]`, realtime `automation_capture_test`, playback `write_pass_test` and `write_pass_ends_test`, `automation_playback_test` (a lane revision swaps without a duck), `playback_test` (bus pan), protocol `automation_arm_test`, `gesture_methods_test`, `automation_methods_test`, `protocol_parity_test`, `mcp_adapter_test`, engine `engine_host_test` `[automation]` and `engine_write_pass_test`) | Y (`automation_capture_test` and playback `write_pass_test` link `siann_rt_alloc_guard`) | Y (playback, graph and realtime link into the desktop engine) | Y (`automation-fixtures` against `scripts/generate-automation-fixtures.js`, `protocol-parity`; app unit `capabilities`) | 3 | - (no UI: arming and the R/W buttons are `m6a-ui-automation`'s, and the app calls neither method until then, so no app client test (rule 2); tour states changed: none) |

Per acceptance item (`m6a-write-passes`): 1 (targets, arm state as session
state, the lane id, `read`) by command `write_pass_test` ("creates the lane",
"read false becomes true", the derived id), playback `write_pass_test` (every
target, the derived id reused by a second pass) and `automation_arm_test`
(engine state: no revision) and `engine_write_pass_test` (a session the real host
opens has nothing armed); 2 (capture) by realtime
`automation_capture_test` (first block then on change, arrival latency, close,
stop, locate and wrap, a stop before a locate, a small outbox and the dropped
count per value, final values and end markers that find it full, nothing while
stopped, no allocation, the epoch rule, values and commands in the order sent, a
lane table that sets parameters in its block); 3 (the command) by command `write_pass_test` (one revision,
`command.list`, plan step and preview, undo, guards, every code, the derived id
against a constant, thinning against `fixtures/automation/thinning-v1.json`,
hold points against `fixtures/automation/hold-points-v1.json`, and idempotence),
Node `automation-fixtures` (the committed fixtures equal the generator's output) and `automation_session_test` (journal replay); 4 (passes)
by playback `write_pass_test` (Write, Touch, Latch, Trim with Touch; track gain
and pan, bus gain, send level, master gain; tail value; no other revision; no
block, no commit; stopped transport; locate and wrap; override heard and held;
no duck, also with a latent insert; a latency change; auditioned branch; Trim
fallback) and `write_pass_ends_test` (hold and step; Trim over a cycle, moved,
re-taken, edited and with Latch; passes ending together, behind an unacknowledged
swap and behind a structural edit; Latch stopped and then located, and located
while rolling; a removed track and send; values around a disarm, a re-arm, a
restart and another client's edit; a recompile and a lost device); 5 (the
protocol) by `automation_arm_test`, `gesture_methods_test` (`writing`, bus pan),
`protocol_parity_test`, `mcp_adapter_test` (`kNotMcp`), `protocol-parity` and
the app's `capabilities-full.json`; 6 (end to end) by `engine_write_pass_test`
(paced fake device, real protocol, one `pass_ended`, undo and redo, an applied
plan, journal replay) and, for the passes running at `session.open` and shutdown,
by `engine_write_pass_test` and `engine_host_test` `[automation]`.

| Feature | N | R | U | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6a-engine-clip-mute (the mute half of E-9) | Y (`document_test` `[mute]`, `session_test` `[mute]`, `commands_test` `[mute]` and catalog, `history_test` `[mute]`, `plan_hash_test` `[mute]`, `offline_test` `[mute]`, `playback_test` `[mute]`, `live_recompile_test` `[mute]`, `cycle_test` `[mute]`, `plan_methods_test` `[mute]`, `mcp_adapter_test` `[mute]`, `cli_test` catalog) | Y (`cycle_test` alloc guard with a muted clip) | Y (`read-model`, `capabilities`, `edit-commands` mute) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`) | 3 | - (no new method, so no MCP tool (rule 2): the command goes through `execute` and plans; 3: no UI (drawing and the tool are `m6a-ui-tools`'), tour states changed: none) |

Per acceptance item (`m6a-engine-clip-mute`): 1 `document_test` "A clip that
is not muted keeps its literal pre-mute JSON and hash", "The mute fixture
round-trips with the Node bridge's hashes" (`fixtures/model/session-document-v4-mute.json`,
Node `fixture-parity`), "muted false or a non-boolean muted is rejected when
the clip is read", "A v1 to v5 document may carry a muted clip ..."; `session_test`
"A bundle whose journal and checkpoint are literal pre-mute text opens with its
recorded hash". 2 `commands_test` "clip.set_mute sets and clears the flag and
declares exactly clip:<id>", "clip.set_mute refuses an unknown clip, a missing
or non-boolean muted and an extra field", "commandNames lists clip.set_mute" and
the catalog (`cli_test` 45 commands); `history_test` "clip.set_mute is one
revision; undo and redo restore the hashes"; `plan_hash_test` and Node
`plan-hash` over `clip_set_mute_step`; `plan_methods_test` "engine.capabilities
lists clip.set_mute and features.clipMute; command.list lists it", "plan.preview
of a clip.set_mute step shows the clip without muted before and with muted true
after", "command.execute of clip.set_mute with a non-boolean muted answers
invalid_params and commits nothing"; app unit `capabilities`. 3 `offline_test`
"A muted clip renders as the document without that clip, sample for sample",
"A track whose only clip is muted renders exact zeros over the unchanged
documentEnd", "Mute then unmute renders bit-identically to the original", "A
muted clip whose media is not loaded does not raise media_missing";
`playback_test` "Realtime output with a muted clip is sample-identical to
renderOffline after the fade-in"; `live_recompile_test` "Muting a clip during
playback replaces the track's stream without a stop; unmuting restores it";
`cycle_test` "No audio-thread allocation across cycle wraps with a muted clip"
(`siann_rt_alloc_guard`). 4 `session_test` "A muted clip survives save and
reopen, replays to the same hash and rolls back"; `history_test` (the plan
rollback); `mcp_adapter_test` "execute carries clip.set_mute and list_commands
names it"; Node `read-model-fixtures` and app unit `read-model` (the mute
steps); app unit `edit-commands` "split carries a muted clip's mute ...",
"duplicate, copy and paste carry a muted clip's mute ...".

| Feature | N | U | E | F | B | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m6a-ui-tools (tools 2, 6, 7, 9) | | Y (`range-selection`: rangeFromDrag snapped as an edit, Ctrl unsnapped, the lanes between the two pointers in track order, zero length null, pruneRange; `range-commands`: splitRangeCommand, cropCommand, deleteTimeCommand, cutTimeCommand, insertSilenceCommand, each against a clip inside, crossing the left edge, crossing the right edge, over both edges, outside, on another track, with fades, muted, in the music domain and with nothing to change (null), the result applied by `support/apply.ts`; `mute-commands`: clipMuteCommand mute, unmute, toggle, muteToolClick, muteToolDrag (the first clip's new state, clips already there left out, null); `zoom-tool`: zoomToolClick in and Alt out about the pointer, zoomToolDrag to the dragged frames, under the threshold a click, no request; `play-tool`: locate then play on a press, stop then locate back on release, nothing on empty space, without a device, while playing or recording, a second press ignored, cancel is a release; `tool-cycle`: nextTool, previousTool in toolbar order, wrapping, skipping absent and disabled tools; `toolbar-port`: tools 2, 6, 7, 9 against tool(), only `hold-tool-8` left, tool 7's empty box without clip mute, Play disabled with the reason, Mute with the guard; `key-preset`, `key-audit`, `key-commands-list`, `blocked-keys`, `key-dispatcher`, `edit-guard`, `app-menu`, `capabilities`, `timeline-dimming`, `timeline-layers` (a muted clip at CLIP_DIMMED_ALPHA, the range drawn with the rubber band's tokens), `i18n-catalogs`) | Y (`tools.spec`: each range operation one revision and one undo, the Zoom tool with no request, the Mute tool click and drag and Shift+M, Shift+U, Alt+M each one revision and one undo, the muted clip dimmed, the Play tool held and released with a device and disabled without, F9 and F10 wrapping, 1 back to select, no tool key from a text field, the reduced fixture without clip mute; `i18n-fit`: the four buttons) | report (`m6a-ui-tools`; side-by-side screenshots of the toolbar in en and zh-TW, and of the project zone with a range and a muted clip from the app alone) | Y (`mockup-fidelity`: the gate report, only `--hold-tool-8-w` left, `tool-8` as the pending example; `ui-tokens`; `tour-output`: a state after the walkthrough names its feature) | the toolbar in every state; after the walkthrough: a range, the Edit menu's range items, a muted clip, the Zoom tool, the Play tool without a device | 3 | - (the screenshots, by eye (maintainer); the Play tool's held playback needs a device and runs on the fake device of the e2e) |

Per acceptance item (`m6a-ui-tools`): 1 `range-selection`, `range-commands`,
`key-preset`, `app-menu`, e2e `tools.spec` (one test per operation); 2
`zoom-tool`, e2e `tools.spec` (the request log); 3 `mute-commands`,
`timeline-layers`, `toolbar-port`, `capabilities`, e2e `tools.spec` (click,
drag over three, the three keys, the dim read from the canvas hook, the
reduced fixture); 4 `play-tool`, `toolbar-port`, e2e `tools.spec` (held and
released, no device); 5 `tool-cycle`, `key-dispatcher`, e2e `tools.spec`; 6
`i18n-catalogs`, e2e `i18n-fit`, `ux-tour`, `tour-output`; 7 `toolbar-port`
(structure against mockup.html's tool()), e2e `tools.spec` (the ids in the
window), `mockup-fidelity.test.js` (gate `report`, the hold tokens gone), the
side-by-side screenshots by eye.

| Feature | N | U | E | F | B | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m6a-ui-automation (R, W, the Automation section, the lanes, tool 8) | | Y (`automation-channel`: a channel's targets, R's state and its one command list, W's, the arm request, the gates, the derived lane id against `fixtures/automation-lane-ids.json`, the controller's choice, guard and toasts; `arm-store`: read at connect and after each sync, `automation.armed`, a stale answer dropped, an ended pass that wrote nothing; `automation-lanes`: the rows, the lane tops with rows, the taper and the linear scales, the value at a frame, the drawn curve and its bound, the hit test; `lane-edit`: add, move as a group between the neighbours, a segment, removal, the one command, each applied by `support/apply.ts`; `lane-precision`; `gesture-controller` and `read-model`: the pass's value kept until `automation.pass_ended`, a bus's pan; `layout`: the open lanes and the section; `track-list-port`, `strip-port`, `inspector-port`, `toolbar-port` against the mockup's markup, and the reduced capabilities; `timeline-layers`: the two tools' gestures on a row, the guard, the 45 % of a lane that does not read; `edit-guard`, `edit-guard-ui`, `tool-cycle`, `key-preset`, `key-audit`, `i18n-catalogs`) | Y (`automation.spec`: the seven cases below; `i18n-fit`, `tools.spec`, `sends-buses.spec`) | report (`m6a-ui-automation`; side-by-side screenshots of the track list, the strips, the Inspector and the toolbar in en and zh-TW, R lit on both sides from the session's reading lanes; from the app alone: W lit, the Automation section open, open lanes and the Draw tool dragging a point) | Y (`mockup-fidelity`: the gate report, no `--hold-*` token left; `automation-lane-ids`: the fixture equals its generator; `ui-tokens`; `tour-output`) | after m6a-ui-tools' last state: R and W lit, the Automation section open, open lanes with points, the Draw tool | 3 | - (the screenshots, by eye (maintainer); a write pass needs a device and runs on the fake device of the e2e; lanes of buses and the master, ghosts of lane steps and a fader that moves with its lane are not in M6a: `docs/harness/follow-ups.md`) |

Per acceptance item (`m6a-ui-automation`): 1 `automation-channel`, `arm-store`,
`gesture-controller`, `strip-port`, `track-list-port`, `inspector-port`, e2e
`automation.spec` (2), (3), (5) and (6); 2 `automation-lanes`, `lane-edit`,
`timeline-layers`, `layout`, `key-preset`, e2e `automation.spec` (4) and (5); 3
`capabilities`, the four port tests, e2e `automation.spec` (7) (the reduced
fixtures and the neighbours' boxes); 4 `i18n-catalogs`, e2e `i18n-fit`,
`ux-tour`, `tour-output`; 5 `lane-precision`, `track-list-port`, e2e
`automation.spec` (4); 6 the port tests (structure against mockup.html), e2e
`automation.spec` (1) (the ids in the window), `mockup-fidelity.test.js` (gate
`report`, the hold tokens gone), the side-by-side screenshots by eye.

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6a-precision | Y (`automation_lane_test` `[precision]`, `automation_commands_test` `[precision]`, graph `plugin_node_test` `[precision]`, `commands_test` and `buses_methods_test` (the `plugin.remove` cascade), `clap_plugin_host_test` "a parameter event's value is heard from its own sample", playback `plugin_instances_test` `[precision]`, `plugin_methods_test` `[precision]`, `mcp_adapter_test` `[precision]` and "list_commands passes the cascades through") | Y (the `[precision][rt]` allocation case of `plugin_node_test`, `siann_rt_alloc_guard`) | Y (`juce_plugin_host_test` "plugin host: a parameter event reaches a VST3 at its block's first sample" on the three OSes, `juce_plugin_host_mac_test` "plugin host: a parameter event reaches an AU at its block's first sample" on macOS; `engine_launch_test` "a VST3 lane rendered by render.start lands block-accurately"; `siann_no_locks_on_plugin_path` with `au_parameters_mac.mm`) | Y (`precision-docs` Node test, `protocol-parity`; app unit `capabilities`) | 3 (AU on macOS only, 3.1) | - (no UI: the lane header's tooltip is `m6a-ui-automation`'s; tour states changed: none) |

Per acceptance item (`m6a-precision`): 1 graph `plugin_node_test`
`[precision]` (the events a recording fake instance receives, sample-accurate
and not, block sizes 64, 256 and 1024, a start off the block grid, an arrival
latency, two points in one block, the bound), `clap_plugin_host_test` "a
parameter event's value is heard from its own sample", and playback
`plugin_instances_test` `[precision]` (the CLAP test plugin's gain measured on
a step lane offline at 64, 256 and 1024, realtime on a `ManualAudioDevice` at
64 and 256 equal to offline, and the bound);
`automation_lane_test` and `automation_commands_test` `[precision]` (the
`plugin_slot` target, its codes and the cascades). 2 `juce_plugin_host_test`
"plugin host: a parameter event reaches a VST3 at its block's first sample"
and `juce_plugin_host_mac_test` "... reaches an AU ..." (desktop preset; AU on
macOS, 3.1), `engine_launch_test` "a VST3 lane rendered by render.start lands
block-accurately" (at the first block start at or after the point), `siann_no_locks_on_plugin_path`, the `[precision][rt]` allocation case.
3 `plugin_methods_test` `[precision]` (`features.automation.precision`),
`mcp_adapter_test` `[precision]` (`describe_capabilities`), `protocol_parity_test`
and Node `protocol-parity`, app unit `capabilities` (fixture). 4 Node
`precision-docs` (the table in `protocol-plugins-v0.md` against
`native/libs/host_api/include/siann/host/precision.hpp`).

### M6b Recording (landed features)

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6b-writer-stall | Y (`recording_test` `[flush]`, `capture_bank_test` `[ring]`, `capture_ring_test`, `wav_writer_test` `[flush]`, `durable_file_test` `[replace]`, `cli_realtime_test` `[overflow]`, `cli_kill_test` `[overflow]`) | Y (`recording_test` `[flush]` with `siann_rt_alloc_guard`) | | | 3 | - (no new method, so no MCP tool (rule 2); that a real flush does not hold a real write up is not asserted, because the time depends on the disk; tour states changed: none). That the CLI's ready file is replaced without a flush has no test of its own: `[replace]` covers the function only |
| m6b-overflow-continue | Y (`engine_record_test` `[overflow]`, `monitoring_test` "auto monitoring keeps passing the input across an overflow ...", `record_methods_test` "record.changed lists both takes ...", `engine_launch_test` "a kill while a continuation take records ...") | Y (`monitoring_test`, `engine_record_test` with `siann_rt_alloc_guard`) | | | 3 | - (no new method, so no MCP tool (rule 2); the app's toast for a continued recording is tested in `m6b-ui-loop-record`'s row; 3: no UI, tour states changed: none) |
| m6b-clip-lane (`Clip.lane`, `clip.set_lane`) | Y (`[lane]` in `document_test`, `commands_test`, `history_test`, `plan_hash_test`, `offline_test`, `playback_test`, `live_recompile_test`, `session_test`, `plan_methods_test`, `mcp_adapter_test`; `cli_test` catalog) | Y (`live_recompile_test`: no recompile, no underrun) | Y (`read-model`, `capabilities`, `edit-commands`, `range-commands` lane) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`) | 3 | - (no new method, so no MCP tool (rule 2): the command goes through `execute` and plans; 3: no UI, tour states changed: none) |
| m6b-rf64 | Y (`wav_writer_test` `[rf64]`, `wav_reader_test` `[rf64]`, `recording_test` `[rf64]`, `engine_record_test` `[rf64]`, `takes_test` `[recovery]`) | Y (the same) | | Y (`wav-take-fixtures`, `dawproject-export`) | 3, and L (`cli_long_rf64_test`, nightly) | - (section 6, gap 17; no new method, so no MCP tool (rule 2); no UI, tour states changed: none) |
| m6b-commit-off-thread (`committing`, `record.recover_take` as a job) | Y (`takes_test` `[prepare]`, `peaks_test` PeakBuilder, `engine_record_test` `[commit]`, `record_methods_test` `[commit]`, `engine_launch_test` `[commit]`, `cli_realtime_test`, `cli_kill_test`) | - (nothing on the audio thread changes; `engine_record_test` runs with `siann_rt_alloc_guard`) | Y (`record-store` Keep follows the job; e2e `recording.spec` pending takes) | | 3, and L (`cli_long_rf64_test` commits the 4 GiB take, nightly) | - (no new method, and `record.recover_take` has no MCP tool (Protocol MCP v0), rule 2; the app reads `committing` since `m6b-ui-loop-record`: Record and the In selector of the track wait for the commit; tour states changed: none) |
| m6b-midi-model (instrument tracks, `MidiClip`, `midi_clip.*`, `track.set_midi_input`, format v6) | Y (`[midi]` in `midi_clip_test`, `midi_commands_test`, `history_test`, `plan_hash_test`, `midi_session_test`, `midi_methods_test`, `mcp_adapter_test`, `offline_test`, `playback_test`; `commands_test` and `cli_test` catalogs) | - (a MIDI clip makes no sound until m6b-midi-graph) | Y (`read-model`, `capabilities`, `track-list-port`, `strip-port`, `timeline-layers` MIDI) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`) | 3 | - (no new method, so no MCP tool (rule 2): the commands go through `execute` and plans; 3: no MIDI UI and no part of the mockup; e2e `read-model.spec` opens the session; tour states changed: none) |
| m6b-loop-takes (`loop`, `pass`, `features.loopRecording`) | Y (`[loop]` in `takes_test`, `capture_bank_test`, `monitoring_test`, `cycle_test`, `write_pass_test`, `engine_record_test`, `record_methods_test`, `engine_launch_test`; `mcp_adapter_test`) | Y (`capture_bank_test`, `monitoring_test`, `engine_record_test` with `siann_rt_alloc_guard`) | - (the app's reading of `loop` and `pass` is in `m6b-ui-loop-record`'s row) | Y (`protocol-parity`) | 3 | - (no new method, so no MCP tool (rule 2); no UI, tour states changed: none) |
| m6b-ui-loop-record | - (no engine change) | - | Y (`record-store`, `record-clip`, `recording-port`, `timeline-geometry`, `i18n-describe`; e2e `recording.spec`, `i18n-fit.spec`) | Y (`record-error-codes`, `protocol-parity` with `capabilities-no-loop-recording.json`) | 3 | - (no new method, so no MCP tool (rule 2); F: no part gained, the mockup shows no recording; tour states added, `feature: 'm6b-ui-loop-record'`: a later pass, saving the takes, the takes with the heard one on top, a recording that went on after an overflow) |
| m6b-hour-run (`scripts/long-record-run.js`, `siann.long_record_report.v1`) | - (no native change) | - | - | Y (`long-record-verdict`, `long-record-run`, `runtime-client` kill, `ci-long-tests`), G (`long-record-engine`) | 3, and L on ubuntu and windows | - (the hour itself is the maintainer's, 3.2; no new method, so no MCP tool (rule 2); no UI, tour states changed: none) |
| m6b-midi-graph (MIDI clips play an instrument, `features.midiPlayback`, `midiEventsDropped`) | Y (`[midi]` in graph `midi_source_test`, engine `plugin_graph_test` and `offline_test`, `clap_plugin_host_test`, playback `midi_playback_test`, realtime `midi_notes_test`, `midi_methods_test`, `transport_methods_test`, `mcp_adapter_test`, engine `engine_plugins_test`) | Y (graph, playback and realtime tests with `siann_rt_alloc_guard`) | Y (`juce_plugin_host_test`: VST3 on all three; `juce_plugin_host_mac_test`: AU) | Y (`midi-fixtures` against `scripts/generate-midi-fixtures.js`, `protocol-parity`; app unit `capabilities`) | 3; AU macOS only (3.1) | - (no new method, so no MCP tool (rule 2); JUCE's growth of the VST3 input list is read, not measured (ADR-0018, Amendment 4); no MIDI UI and no part of the mockup; tour states changed: none) |
| m6b-midi-input (`engine.midi_inputs`, `engine.select_midi_inputs`, `midiInbox`, thru, `features.midiInput`) | Y (`[midi]` in `fake_midi_device_test`, realtime `midi_inbox_test` and `midi_input_test`, graph `midi_input_node_test`, playback `midi_thru_test`, `midi_input_methods_test`, `transport_methods_test`, `mcp_adapter_test`, `engine_midi_input_test`, `engine_launch_test`) | Y (realtime, graph, playback and engine host tests with `siann_rt_alloc_guard`; SiannNoLocks) | Y (`juce_midi_device_test`: the forwarder alone and a device on a MIDI system of the test's own; the list and the `not_found` refusal on this machine's own MIDI system, with or without devices) | Y (`midi-input-fixtures` against `scripts/generate-midi-input-fixtures.js`, `protocol-parity`; app unit `capabilities`) | 3 | - (a real keyboard is the maintainer's, 3.2; opening a real `juce::MidiInput` runs nowhere else; no UI and no part of the mockup; tour states changed: none) |
| m6b-midi-record (MIDI takes, `kind`, `features.midiRecording`, `siann.midi_take.v1`, `--test-midi-script`) | Y (`[midi]` in realtime `midi_record_test`, session `midi_takes_test`, `engine_record_test`, `record_methods_test`, `mcp_adapter_test`, `engine_launch_test`; `[midi][record][monitor]` in `engine_midi_input_test`) | Y (`midi_record_test`, `engine_record_test` and `engine_midi_input_test` with `siann_rt_alloc_guard`) | - (no device of its own: the fake MIDI input and a scripted one) | Y (`protocol-parity`; app unit `capabilities`) | 3 | - (no new method, so no MCP tool (rule 2); no UI, tour states changed: none) |
| m6b-ui-take-lanes | - (no engine change) | - | Y (`take-lanes`, `timeline-take-rows`, `timeline-geometry`, `glue-commands`, `track-list-port`, `capabilities`, `layout`, `key-preset`, `key-audit`, `key-commands-list`, `i18n-catalogs`; e2e `take-lanes.spec`, `i18n-fit.spec`) | Y (`protocol-parity` with `capabilities-no-clip-lanes.json`, `ui-tokens`, `mockup-fidelity`) | 3 | - (no new method, so no MCP tool (rule 2); F: the arrange mockup's `takes-a` carries no `data-part` ids (UI redesign 11.2), so the structure tests and the side-by-side screenshots against `takes-a.png` and `takes-a-state1.png` stand for it; tour states added, `feature: 'm6b-ui-take-lanes'`: lanes open, lanes closed with the title menu, after Takes to tracks) |
| take audition (`audition.take`, the take lanes' listen button; follow-up 1 of m6b-ui-take-lanes; UI redesign 3.5 (f); spec Protocol v0 item 47, decision of 2026-12-27) | Y (`take_test` `[take]`: the document choosing the lane would commit, the chosen lane is the head itself, unknown track and lane without a take are `not_found`; `audition_test` `[take]`: the switch is a duck-and-swap and the output is the offline reference of the take's document, no revision, branch, undo entry or plan, one side heard at a time, a main commit ends it and a branch commit does not, refusals and the budget; `audition_methods_test` `[take]`: result, `session.inspect` `take`, `audition.changed`, `invalid_params`, `not_found`, `audition_unavailable`, ended by a commit, `audition.hear` main, the owner's connection and MCP session, capabilities; `mcp_adapter_test` tool list and scope; `protocol_parity_test`) | Y (`audition_test` `[take]` with `siann_rt_alloc_guard`: no allocation on the audio thread across the switch) | Y (`take-audition`, `plan-store`, `track-list-port`, `status-bar`, `key-literals`, `i18n-catalogs`; e2e `take-lanes.spec` "a lane's listen button plays its take without choosing it ...", `i18n-fit.spec`) | Y (`protocol-parity` with the capability fixtures, `ui-tokens`, `mockup-fidelity`) | 3 | - (MCP tool `audition_take`, scope `propose`, mutates nothing; no Node bridge client change: `src/runtime` drives no audition; that the take is the one heard at the device is asserted on the engine's block output in `audition_test`, the e2e asserts the engine's state, not sound; Escape stops it with the project or the lower zone focused, not from the left or right zone; tour state added to the Take lanes tour: a take listened to) |

Per acceptance item (`m6b-writer-stall`): 1 `recording_test` "drain keeps
appending and rewriting the header while a flush is held", "a failed flush ends
the take as disk", "stop reports the final checkpoint after an in-flight flush";
`wav_writer_test` "writeHeader names the appended frames for a reader without a
sync", "sync from another thread while the writer appends keeps every frame"
(also under A, nightly). 2 `recording_test` "the checkpoint period is 500 ms on
an injected clock". 3 `capture_bank_test` "the default ring holds five seconds
at every session rate", `capture_ring_test` "the capture bank's ring holds five
seconds at the session rate" and "an explicit capture ring wins over the session
rate". 4 `cli_realtime_test` "record ends the take on an overflow, reports it
and commits a contiguous take", "record scales the default ring with
--fake-speed up to the cap", "The fake device options need --device fake". 5
`durable_file_test` `[replace]`, `cli_realtime_test` "record --fake-input
counter ..." (`overflows` in the ready file), `cli_kill_test` "The kill tests'
wait names an overflow that ended the recording" (and L, whose kill test uses
the same wait). 6 the architecture spec, the follow-ups and this row.

Per acceptance item (`m6b-rf64`): 1 `wav_writer_test` "A take's header is the
fixture's: RIFF below the limit, RF64 past it", "The switch is at the byte: a RIFF
size equal to the limit still fits" and Node `wav-take-fixtures` (the fixtures are
the output of `scripts/create-wav-take-fixtures.js`, read at literal offsets). 2
`wav_writer_test` "The bext time reference is in the file before the first frame",
"Without a clock the origination date and time are the local ones"; `recording_test`
"The time reference is the take's timeline position, set before the first frame", "A
recorded file carries its time reference and clock, and turns RF64 at the limit";
`engine_record_test` "a committed take's bext TimeReference is its clip's position"
(a continuation take's: "an overflow ends the take and the recording goes on in a new
take"), `cli_realtime_test` "record --seconds records exactly ..." (0 for a take that
starts at 0).
3 `wav_writer_test` "Repair fixes the sizes of a take cut below the limit and keeps
bext", "Repair keeps an RF64 take RF64 and takes its frames from the file", "Repair
writes ds64 for a take killed past the limit before its header switched", "Repair
fixes a take in the layout of M2 and leaves it in that layout", "Repair refuses a
take cut inside its header and leaves it alone". 4 `wav_reader_test` "WavFileReader
and decodeWav read an RF64 take's frames from ds64", "A take past the size limit
streams its last frames"; L `cli_long_rf64_test` "A take past 4 GiB becomes RF64,
repairs, streams its last frames and is committed". 5 Node `dawproject-export` "readWavInfo takes
the length of an RF64 take from its ds64 chunk", "siann export dawproject
--copy-media copies an RF64 take byte for byte". 6 the architecture spec and this
row.

Per acceptance item (`m6b-overflow-continue`; `engine_record_test` unless another
file is named): 1 "an overflow ends the take and the recording goes on in a new
take", "after 8 continuation takes a track captures nothing more and the others
record on", "when no track captures any more the recording ends", and
`cli_realtime_test` `[overflow]` (unchanged: `siann-cli record` ends at the
overflow). 2 the first of those (counter input, the gap, the second track). 3
"ending a recording with a continuation take commits one revision that one undo
removes", "a continuation take that captured nothing moves to trash". 4
`record_methods_test` "record.changed lists both takes of a track after an
overflow", `protocol-engine-v0.md`, `protocol-events-v1.md`. 5 "shutdown while a
continuation take records leaves both takes pending and each recovers",
`engine_launch_test` "a kill while a continuation take records leaves both takes
pending" (with "the recording fault options are usage errors ..." for the test-only
options it uses). 6 "an early end is named ...", "a disk failure beside an overflow
still ends the whole recording", "a lost device after an overflow keeps how each take
ended", "a punch-out ends the recording at its frame after an overflow", the stop and
locate cases, `monitoring_test` "auto monitoring keeps passing the input across an
overflow and the restart of the take", "an auto-monitored track keeps its input while
it has takes left, then plays its clips". 7 the architecture spec, the follow-ups and
this row.

Per acceptance item (`m6b-commit-off-thread`): 1 the architecture spec, "Recording".
2 `takes_test` "The streamed hash equals sha256 of the bytes and holds one buffer",
"takes.cpp reads no take into memory", "prepareTake hashes a take where it is, writes
its peaks and commits nothing". 3 `engine_record_test` "while the commit is held the
host answers and edits commit; released, the takes are one revision", "the host's own
worker thread prepares the takes of a recording", "a preparation that fails leaves
every take pending and ends the commit", "session.open while the commit is prepared
commits into the old session first"; `record_methods_test` "record.changed carries
committing, and the commit is published when it ends". 4 `engine_record_test` "the
head guard and the refusal of a new recording last until the commit",
`record_methods_test` "while a recording commits, a new one and its tracks' removal
are refused over the wire". 5 `engine_record_test` "shutdown while the commit is
prepared leaves every take pending and each recovers", `takes_test` "commitPrepared
commits prepared takes as one revision; a failed commit moves every file back",
`engine_launch_test` "a kill while a recording's commit is held leaves its takes
pending" (with the test-only `--test-hold-commit`, whose gate "the recording fault
options are usage errors ..." covers). 6 `record_methods_test` "record.recover_take
accept is a job that holds no request up", "accepting a take committed before answers
a done job with its revision", "session.open and the server's stop cancel an accept;
its take stays pending", "record.recover_take commits or trashes, and a repeat answers
the same"; app unit `record-store` "Keep follows the job ...", "a Keep whose job fails
keeps the take listed ..."; e2e `recording.spec` "after the engine dies while
recording, the pending takes are listed with Keep and Discard". 7 `record_methods_test`
"the first peaks request for a committed take is answered from the cache",
`engine_record_test` "a committed recording has its peak pyramid", `peaks_test`
"PeakBuilder fed in uneven pieces equals computePeaks". 8 `siann_cli_tests`
(`[record]`, the kill tests), the schemas, follow-ups item 7 and this row.

Per acceptance item (`m6b-clip-lane`): 1 `document_test` "The lane fixture
round-trips with the Node bridge's hashes"
(`fixtures/model/session-document-v5-clip-lane.json`, Node `fixture-parity`), "A
clip on lane 0 writes no lane and keeps its literal hash", "A stored lane of 0,
out of range or not an integer is rejected when the clip is read", "A v1 to v5
document may carry a lane; take lanes add no format". 2 `commands_test` "clip.set_lane
sets the lane and declares exactly clip:<id>", "clip.place takes an optional
lane", "clip.set_lane and clip.place refuse a lane that is not an integer from 0
to 255", "Every other clip command keeps the lane" and the catalog (`cli_test`);
`history_test` "clip.set_lane is one revision; undo, redo and rollback restore
the hashes"; `plan_hash_test` and Node `plan-hash` over `clip_set_lane_step`;
`plan_methods_test` "plan.preview of a clip.set_lane step ...", "command.execute
of a bad lane ...". 3 (the offline half is in siann-engine, where the offline
renderer's tests live) `offline_test` "Lanes change no sample of the offline
render and overlapping clips still sum"; `live_recompile_test` "A lane edit during
playback does not recompile and changes no sample"; `playback_test` "A session
with lanes plays bit-identically to the same session without". 4 `session_test`
"A lane survives save and reopen, replays to the same hash, undoes and rolls
back". 5 `plan_methods_test` "engine.capabilities lists clip.set_lane and
features.clipLanes; command.list lists it", "session.fetch carries a clip's lane";
`mcp_adapter_test` "execute carries clip.set_lane and list_commands names it";
`protocol_parity_test` and Node `protocol-parity`; Node `read-model-fixtures` and
app unit `read-model` (the lane steps); app unit `capabilities`.

Per acceptance item (`m6b-midi-model`): 1 `midi_clip_test` "An audio track's
JSON still says kind audio and keeps its literal hash", "The v5 lanes fixture
reads and is written as v6 with every hash kept"; `midi_commands_test` "track.add
takes an optional kind". 2 `midi_commands_test` "The kinds do not mix: refused
commands commit nothing", "track.set_midi_input sets, replaces and clears the
input". 3 `midi_commands_test` (each `midi_clip.*` command, every refusal, the
65,536th and the 65,537th event) and the catalog (`commands_test`, `cli_test`);
`history_test` "Every MIDI command is one revision; undo, redo and rollback
restore the hashes" and "A rollback that meets a track of another kind names the
track"; `plan_hash_test` and Node `plan-hash` over `midi_clip_steps`;
`midi_methods_test` "plan.preview of MIDI steps ...". 4 `midi_clip_test` against
`fixtures/model/session-document-v6-midi.json` (Node `fixture-parity`): round
trip, hashes, a v1 to v5 document that carries any of the three refused, every
validation code and every non-canonical encoding; `midi_session_test` (save and
reopen, replay without the checkpoint, undo, rollback, a v5 bundle);
`midi_commands_test` "track.remove removes the track's MIDI clips ...". 5
`midi_methods_test` (execute, sync, fetch, `command.list`, capabilities),
`mcp_adapter_test` "execute carries the MIDI commands ...", `protocol_parity_test`
and Node `protocol-parity`; Node `read-model-fixtures` and app unit `read-model`
(the MIDI steps); app unit `capabilities`. 6 app unit `read-model` "a session with
an instrument track and MIDI clips syncs", `track-list-port` and
`strip-port` (header and strip), `timeline-layers` (no clip is drawn); e2e
`read-model.spec` "a session with an instrument track and a MIDI clip ...". That
such a session compiles and renders silence for the track is `offline_test` and
`playback_test` `[midi]`.

Per acceptance item (`m6b-loop-takes`; `engine_record_test` unless another test is
named): 1 "a loop recording commits a clip per pass on its own lane ...", "a
recording from the right locator on, or without locators, is no loop", "a change of
cycle or of the locators during a loop recording applies when it ends", "a loop
recording started while cycling takes over the wrap ...", and the cycle with
punch-out cases of `m5b-engine-punch-count-in`, unchanged. 2 `capture_bank_test`
"A loop recording wraps at the right locator and its take is one contiguous run of
the input" (blocks of 64, 256 and 1024, and through SRC), "A loop recording wraps at
its own range until the loop is cleared". 3 `cycle_test` "A loop recording nulls
against its range laid end to end ..."; `write_pass_test` "The wrap of a loop
recording ends the write pass at the right locator". 4 `takes_test` "The passes of a
loop take are cut by the formula", "Passes past 256 share the last lane", "A loop
take commits a clip per pass in one revision that one undo removes", "The heard pass
is decided per track ..."; "a loop recording commits a clip per pass ...". 5 "an
impulse in the range comes back in every complete pass where it was played" (with and
without punch in). 6 "punched in, every complete pass of a loop recording is exactly
the range" (also ranges shorter than the record offset and than a block), "pre-roll
and the count-in of a loop recording run once". 7 `takes_test` "The take manifest
carries the loop ...", "A loop take whose writer died ..."; "a loop recording a
shutdown interrupts is recovered as its passes"; `engine_launch_test` "a kill in the
third pass of a loop recording ...". 8 "a continuation take in a loop recording
carries its pass and is cut by its own start" (an overflow at each of six blocks
around a wrap); `takes_test` "The two parts of one pass ...". 9 `monitoring_test`
"auto monitoring passes the input across the wraps of a loop recording". 10
`record_methods_test` "the record state carries the loop and each take's pass ...",
"engine.capabilities reports features.loopRecording ..."; `mcp_adapter_test`; Node
`protocol-parity` "loop recording is documented and in the fixtures".

Per acceptance item (`m6b-ui-loop-record`; e2e is `recording.spec`): 1 no part and no
control is added: `mockup-fidelity` and `ui-tokens` (root) unchanged. 2 `record-clip`
"in a loop recording the clip is the running pass ...", "a take that went on after an
overflow begins at its own start ...", "a take that starts before the timeline is
drawn from 0", "while the recording commits an ended take keeps the place of its last
pass ...", "the waveform starts again with each pass ...", "the feed restarts the
waveform at the wrap it sees ..."; e2e "a loop recording: the red clip is the running
pass; ...". 3 `timeline-geometry` "a track's unmuted clips are drawn over its muted
ones and hit first ..."; the same e2e (one clip per pass, the click, one undo). 4
`recording-port` "while a recording commits Record and the In selector ..."; e2e
"while a recording commits ..." (the engine's `--test-hold-commit`); stopped with
Record, whose result comes before `record.changed`: `record-store` "a result that says
the recording ended waits for the state with its takes ...", e2e "a recording stopped
with Record keeps its red clip ..."; a sync that covers the commit's end:
`record-store` "a sync ends committing ...", "a gap over the record.changed that ends
a commit ...", e2e "a project created while a recording commits ...". 5 `record-store`
"the gaps of a loop recording count the passes ...", "an overflow nothing follows is
an early end ..."; e2e "a recording that goes on after an overflow is one toast ..."
(`--record-ring-frames`, `--test-writer-stall-millis`). 6 Node `record-error-codes`
(the codes of "Recording" in protocol-engine-v0 against `errors.ts` and the three
catalogs), `i18n-describe`. 7 e2e "against capabilities without
features.loopRecording the app is M5b's ..."; `record-store`. 8 `i18n-fit.spec`
"Record, the In row while a recording commits and the toast ..."; `ux-tour.spec`
"Loop recording tour".

Per acceptance item (`m6b-ui-take-lanes`): the e2e `take-lanes.spec` runs after a
three-pass loop recording. 1 `take-lanes.spec` "after a three-pass loop recording the
lanes open once, each pass in its own row; a click chooses it, the button closes and
opens them, the title menu and Up and Down change the take ..."; `track-list-port` "the
header of a track with lanes carries takes-a's button ...", "the take lanes follow
takes-a's markup ... with the listen button before Use", "closed, no row is in the DOM ...";
`take-lanes` "Up and Down with one take clip selected ...", "Up and Down without a take
clip selected ...", "a take clip's title names its take ...", "when the lanes open by
themselves the message counts the rows and names the heard take ..."; `layout` "the take
lanes open once after a loop recording ..."; `take-lanes.spec` "a take control below the
view that takes the focus scrolls the lanes, and the headers stay beside their rows". 2 `timeline-geometry` "open take rows and their
foot row sit under the track's lane ...", "open, each clip on a lane has a rect in its
own row ..."; `timeline-take-rows` "the take rows are filled before the locator tint and
the grid, so both run through them; the foot row alone is plain", "a clip in a take row
is drawn without a title strip or a title, its waveform over the whole 36 px ...";
`take-lanes` "one row per lane in use, in lane order ...", "sparse lanes
give only the rows in use ..."; `take-lanes.spec` "after a three-pass loop recording the
lanes open once, each pass in its own row ...". 3 `take-lanes` "choosing a muted take
clip unmutes it and mutes each unmuted clip of the track that overlaps it ...",
"choosing a lane chooses each of its take clips ..."; `take-lanes.spec` "... each choice
one revision and one undo". 4 `take-lanes` "Keep the chosen one removes the muted take
clips ...", "Takes to tracks adds a track per lane above 0 ..."; `take-lanes.spec` "Keep
the chosen one and Takes to tracks are one revision and one undo each, and the media
stays in the session". 5 `glue-commands` "glueCheck refuses two pieces on different
lanes", "the Glue tool joins a clip with the next clip on its own lane ...", "edit.glue
on a selection builds its runs per lane and never joins across lanes". 6
`take-lanes.spec` "against capabilities without features.clipLanes no take control is in
the DOM ..." (`capabilities-no-clip-lanes.json`); `capabilities` "the take lanes' gates
..."; `track-list-port` "without features.clipLanes, or without clip.set_mute, nothing of
the take lanes is rendered ..."; `take-lanes` "the gates: features.clipLanes with
clip.set_mute ...". 7 `ui-tokens` and `mockup-fidelity` (root, no token and no literal
added), `i18n-catalogs`; `i18n-fit.spec` "the take lanes' controls fit in every locale at
either window size"; `ux-tour.spec` "Take lanes tour ..."; the screenshots in the pull
request (manual, the maintainer, gate `take-lanes-ui`).

Per acceptance item (`m6b-hour-run`): 1 `long-record-run` (a fake recording engine on
a virtual clock): "the run sets 16 tracks up, records, edits, kills and recovers, in
that order", "an edit is committed every 10 s ...", "the status is pinged every 100 ms
...", "the report holds the machine, the device, the kill and each take", "an overflow
leaves 17 takes ...", "--no-kill fails takes that end before the stop ...", "a recording that ends by itself, or an engine that dies ...",
the options and the exit codes, and the WAV check on `fixtures/wav`; `runtime-client`
"kill ends the engine at once ...". 2 `long-record-verdict` (0.9 s, 1.0 s and 1.1 s
lost, 15 and 17 takes, a missing revision, an unreadable take, several faults; without
a kill a short take and one the stop did not end; the
published splitmix64 vectors). 3 `long-record-engine` (G) "a seeded kill of a 16-track
recording loses at most a second ...", "without a kill the recording commits 16 clips
of the recorded length". 4 `ci-long-tests` "the long-tests workflow runs the 16-track
recording run and uploads its report", and the nightly run itself. 5 the runbook, "The
M6b one-hour run", and its row in 3.2 (manual, the maintainer); `ci-long-tests` "the
runbook runs the two M2 device benches on the default device ...".

Per acceptance item (`m6b-midi-graph`): 1 `midi_source_test` "MidiSourceNode gives
every event at its offset, as the reference does" (blocks of 64, 256 and 1024 against
`fixtures/midi/playback.json`), "The next graph ends what a muted or removed clip left
sounding", "A block that does not continue the last one ends the sounding notes
first"; `offline_test` "flattenMidi gives a track's events at the reference's
samples"; `midi-fixtures` (the fixture is what its generator writes). 2
`clap_plugin_host_test` "an instrument gets each note-on at its offset" (a port of the
MIDI dialect and one of the CLAP dialect alone), `juce_plugin_host_test` "a VST3
instrument gets each note-on at its offset", `juce_plugin_host_mac_test` "an AU
instrument gets each note-on at its offset" (macOS only), and in each "a note-off
during a restore reaches the instrument after it"; `plugin_graph_test` "An instrument
track's first slot gets its MIDI clips, the others none", "An instrument track without
an instrument is silent and counts no error". 3 `midi_playback_test` "an instrument
track is compensated like an audio track". 4 `midi_playback_test` "the offline render
equals the live graph bit for bit". 5 `midi_notes_test` "No note hangs after a stop, a
locate, a cycle wrap or a graph swap", "A stopped graph with MIDI processes one more
block, an audio graph none"; `midi_playback_test` "editing a sounding clip ends its
note". 6 every block of `midi_source_test` and `midi_notes_test` and of the shared
instrument check under `siann_rt_alloc_guard`, `siann_no_locks_on_plugin_path` (with
`midi_source.cpp` and `held_notes.hpp`), `midi_source_test` "A block with too many
events loses the rest, counted, and no note-off", `midi_notes_test` "The driver counts
the MIDI events full blocks lost since the device started", and the MIDI output cases
of `m4-clap-host` and `m4-juce-formats`, unchanged. 7 `midi_methods_test`
"engine.capabilities lists the MIDI commands and features.midiClips and midiPlayback",
`transport_methods_test` (the keys of `engine.status`), `mcp_adapter_test`
"describe_capabilities carries features.midiPlayback", `engine_plugins_test` "an
instrument plugin plays the MIDI clips of its track" (from `midi_clip.place` to the
plugin, and `midiEventsDropped`), `protocol-parity`, app unit `capabilities`.

Per acceptance item (`m6b-midi-input`): 1 `fake_midi_device_test` "FakeMidiDevice
delivers its scripted events ...", "losing the fake device calls the lost handler
once"; `juce_midi_device_test` (desktop) "the JUCE callback turns a message's
timestamp into steady-clock nanos and pushes it", "a JuceMidiDevice opens, delivers,
closes and says once that it is gone"; `midi_inbox_test` "a device callback only
pushes ..."; SiannNoLocks over `midi_inbox.hpp`, `midi_inbox.cpp` and
`midi_input_node.cpp`. 2 `midi_input_methods_test` (every case), `mcp_adapter_test`
(`list_midi_inputs`, `select_midi_inputs` and their scopes), `engine_midi_input_test`
"the host lists its MIDI inputs ...", "an unknown MIDI input is not_found ...", "open
MIDI inputs outlive session.open"; `engine_launch_test` "a launch with --midi-device fake lists the
scripted input ..." and the usage errors; `protocol_parity_test`, Node
`protocol-parity`, app unit `capabilities`. 3 `midi_input_test` "an event's host time
becomes its sample offset ..." (blocks of 64, 256 and 1024 against
`fixtures/midi/input-offsets.json`; `midi-input-fixtures`: the fixture is what its generator
writes), "an event older than the block lands at offset 0 and is counted late", "an
event at or after the callback's time waits ...", "through device-side SRC ...", "each
open device has its own preallocated inbox". 4 `midi_thru_test` (`thru:` cases: the
impulses' offsets, the channel filter, the merge with the clips, the three monitor
modes), `midi_input_node_test`, `engine_midi_input_test` "a MIDI input's keys reach the
instrument track of its port". 5 `midi_input_test` `[overflow]`, "closing or losing a
device ends all its channels ..."; `midi_thru_test` "thru: a full inbox, a closed and a
lost device leave no note sounding ..."; `engine_midi_input_test` "engine.status counts
a MIDI input's drops and late events", "a lost MIDI input is closed ...". 6 the
`[rt]`, `[graph]` and `[playback]` cases under `siann_rt_alloc_guard`, every
`engine_midi_input_test` case (its pump checks `rt::allocationViolations()`), and
SiannNoLocks as in 1. 7 manual: the row in 3.2.

Per acceptance item (`m6b-midi-record`): 1 `engine_record_test` "record.arm takes an
instrument track on an open MIDI input, no audio input needed", "at most 16
instrument tracks are armed ...", "a MIDI take records beside the audio takes and
every take commits in one revision", "every end of a recording ends its MIDI takes"
(stop, record, locate, punch-out, device), "a lost MIDI input records nothing more
...", "an armed instrument track whose MIDI input closes while stopped stays armed
...", "disarming an instrument track whose MIDI input closed disarms it", "a MIDI take whose file cannot be written ends the recording as disk", "while
recording, a track's MIDI input cannot change nor the track go". 2 `midi_record_test`
(stamps, channel filter, nothing while stopped, the window, a full outbox, loop
stamps, the monitor gate, "a MIDI slot's gate window starts where it is told, not
where the capture window does", loop passes) under `siann_rt_alloc_guard`;
`engine_record_test` "a full MIDI outbox drops and counts ..."; `engine_midi_input_test`
"auto thru of an armed instrument track carries on across a record start" (a held
note survives, new keys pass in the first rolling callbacks), "... stays open through
a count-in and the record start" and "... stays open through a pre-roll and the record
start" (a triad held from stop is never cut, in any callback up to past R plus the
MIDI record offset; a key struck in the count-in or the pre-roll sounds; the take
holds only the key struck after R), "... does not wait for a punch-in" (the same from
stop up to and over the punch) and "... opens when record is pressed while playing
before a punch-in" (silent while the armed track only plays, audible from the press),
all under `siann_rt_alloc_guard`. 3 `midi_record_test`
"the MIDI record offset ..."; `engine_record_test` "a key struck as frame p is heard
lands at the tick of p" (punch-in, pre-roll, count-in, device-side SRC). 4
`midi_takes_test` (`midiClips`: relative events, note-offs at the end, orphans
dropped, splits past 65,536 events; `commitTake`, undo, trash; `[hostile]`: positions,
offsets, ends, sample rates and loops out of range and more than 65,536 passes are
`invalid_take`, stamps outside the take are left out, a take file with a hostile
position record stays pending for a reject). 5 `midi_takes_test`
loop cases; `engine_record_test` "a MIDI loop recording commits a clip per pass ...".
6 `midi_record_test` (the file format, a torn tail); `midi_takes_test` "a take a kill
interrupted ..."; `engine_launch_test` "a MIDI take a kill interrupted is recovered
..." and the `--test-midi-script` usage errors. 7 `record_methods_test` `[midi]`,
`mcp_adapter_test`, `protocol-parity` "MIDI recording is documented and in the
fixtures", app unit `capabilities`.

### M6c (landed features)

| Feature | N | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|
| m6c-groups-vca (`Vca`, `Group`, `vca.*`, `group.*`, derived gain, format v7) | Y (`vca_group_test`, `group_vca_commands_test`, `vca_group_session_test`, `group_vca_methods_test`, graph `vca_fader_test`, `[vca]` in `offline_test` and `playback_test`; `commands_test`, `buses_methods_test`, `mcp_adapter_test` cascades) | Y (`vca_fader_test` with `siann_rt_alloc_guard`; `playback_test` `[vca]`: no recompile on a VCA's gain, mute or name) | - (nothing of it is JUCE-specific; the suite runs in the desktop build as well) | Y (`plan-hash`, `read-model-fixtures`, `fixture-parity`; layer U, the app's unit tests: `read-model`, `edit-guard`, `capabilities`) | 3 | - (no new method, so no MCP tool (rule 2): the commands go through `execute` and plans; 3: no UI and no part of the mockup; tour states changed: none) |
| m6c-engine-master-channel (`Master.mute`, `Master.inserts`, `PluginSlot.master`, `master.set_mute`, `features.masterMute`, `features.masterInserts`) | Y (`[master]` in model `master_channel_test`, command `master_channel_commands_test`, session `master_session_test`, engine `plugin_graph_test`, playback `click_test`, `live_recompile_test` and `plugin_instances_test`, protocol `master_methods_test`, `plugin_methods_test` and `mcp_adapter_test`; the catalogs in `commands_test` (`[command]`, the list of names) and `cli_test` (the count)) | Y (`live_recompile_test` with `siann_rt_alloc_guard`: the mute is a parameter set, no recompile) | - (the fake plugin host stands for a real one; the null test runs against the same plugin on a bus) | Y (`fixture-parity` with `session-document-v6-master-channel.json` from `scripts/generate-model-fixtures.js`, `protocol-parity` with the capabilities fixtures) | 3 | - (no new method, so no MCP tool (rule 2): the command and `plugin.insert {master: true}` go through `execute` and plans; no UI, the strip's parts are `m6c-ui-master-channel`'s; tour states changed: none) |
| m6c-sidechain (`PluginSlot.sidechain`, `plugin.set_sidechain`, the feeds relation and `routing_cycle`, `PluginInstance::processWithKey` and `sidechainChannels`, `features.sidechain`) | Y (model `sidechain_test`, command `sidechain_commands_test`, host_clap `clap_plugin_host_test` `[sidechain]`, graph `plugin_node_test` `[sidechain]` and `graph_test` `[sidechain]` (a monitored strip's keyed insert), engine `plugin_graph_test` `[sidechain]`, playback `sidechain_playback_test`, protocol `plugin_methods_test` `[sidechain]` and `mcp_adapter_test` `[sidechain]`, engine launch `engine_launch_test` `[sidechain]`) | Y (the same suite under RTSan; what runs on a realtime-marked thread there: `plugin_node_test` `[sidechain][rt]` and `clap_plugin_host_test` `[sidechain]`, both also counted by `siann_rt_alloc_guard`, and the graph driver's callback in `sidechain_playback_test`) | Y (`juce_plugin_host_test` `[sidechain]` on the three OSes, VST3: the key by port, a mono bus's mean, the bus enabled only while the slot is keyed, a plugin that refuses the bus, the bus changed during playback; `juce_plugin_host_mac_test` "plugin host: the key reaches an AU's sidechain bus by port" on macOS) | Y (`fixture-parity` with `session-document-v7-sidechain.json` from `scripts/generate-model-fixtures.js`, `protocol-parity`; layer U, the app's unit tests: `read-model`, the v7 sidechain fixture syncs and the slot types its source, and the capabilities fixtures carry `features.sidechain`) | 3 (AU on macOS only, 3.1) | - (no new method, so no MCP tool (rule 2): the command goes through `execute` and plans; 3: no UI and no part of the mockup; tour states changed: none) |
| m6c-bounce (`render.bounce`, MCP tool `bounce`, `features.bounce`, `DriverState::offline`, `PreparedGraph::nodeOutput`) | Y (graph `tap_test`, realtime `offline_driver_test`, playback `bounce_test` `[bounce]`, protocol `bounce_methods_test` `[bounce]`, `protocol_parity_test`, `mcp_adapter_test` `[bounce]`, engine `engine_plugins_test`, `engine_host_test` and `engine_record_test` `[bounce]` in `siann_engine_host_tests`) | Y (`offline_driver_test` with `siann_rt_alloc_guard`: the offline block loop allocates nothing; `bounce_test`: the bounce's mix equals the manual device's realtime output) | - (the CLAP test plugin stands for a hosted one) | Y (`protocol-parity` with the capabilities fixtures) | 3 | - (no app client: Export stays on `render.start` in M6c (rule 2); no UI; tour states changed: none) |

| Feature | N | D | U | E | F | M (tour) | Platforms | Gaps |
|---|---|---|---|---|---|---|---|---|
| m6c-ui-master-channel (UI redesign 3.0, 3.4 "The Channel zone has a subject", 10.11 decision 28; the old mockup's master, `mockup.html` lines 199-208) | - (no engine change; the engine side is m6c-engine-master-channel) | - | Y (`master-strip-port`: the master's rows against the mockup's master, the Inserts rack on the master's slots, M and e lit, `toggleMasterMute`, the empty boxes without `features.masterMute` or `features.masterInserts`; `channel-edit`: the subject, `editMaster`, `masterLit`; `channel-zone-port`: the master's column; `plugin-actions-master`: `chain`, `instantiate`, `replace` and the picker on `{master: true}`; `strip-port`, `mixer-strip-port`: the master's ids; `i18n-describe`: `master.set_mute` and a slot on the master in three locales; `plan-entity-homes`, `plan-ghosts`, `edit-guard`, `capabilities`: the two reduced fixtures) | Y (`master-channel.spec`: (a) M one revision and one undo, another connection, an applied plan; (b) the rack with `SIANN_TEST_PLUGIN_CLAP`, the editor with `SIANN_DESKTOP_ENGINE_EXE` on Windows; (c) e and the Channel zone; (d) the reduced fixtures; `mixer.spec`: the four ids; `channel-zone.spec`: the master's e unlit beside a track's; `i18n-fit.spec`: M, e, the slots and the zone on the master in three locales) | report (`m6c-ui-master-channel`; the side-by-side pairs of the lower zone in en and zh-TW, the master's rack holding the mockup's loaded "Limiter" slot and the "+" on both sides: the session loads the test plugin on the master under that name, with a note; from the app alone, with a note each: M lit `lower-zone.master-mute.app.png`, e lit `lower-zone.master-edit.app.png`, the Channel zone on the master `channel-master.app.png` and `channel-zone.master.app.png`, the zone beside the mix-ai review's channel-a in `channel-zone.master.side-by-side.png`) | Y (appended: "Master channel tour", five states; 04 and the MixConsole tour's captions retaken) | 3 (the editor test: Windows) | - (the screenshots, by eye (maintainer)); the master's M and slot ghosts are follow-ups |

Per acceptance item (`m6c-sidechain`): 1 (the null test) `plugin_graph_test`
"PDC null test: a sidechain from the document lines up with the main input" and
its variants (the latent insert on the key's track, a bus source, the keyed slot
on a bus and on the master, an instance without the sidechain capability, an
instance that has the capability and reports no sidechain channels: "A slot whose
instance reports no sidechain channels gets no key port, edge or latency"), and
what the key carries: "Soloing the keyed channel silences its key unless the
source is soloed too" and "The key follows the source's gain, pan and VCA";
`sidechain_playback_test` `[pdc]` (the same variants through the graph driver,
each with an unkeyed 64-frame instance of the test plugin on the main path (with
a track or a bus as the key's source, and in front of a keyed track, bus or master
slot) or on the key's track, so the key and the main input arrive at different
latencies), and
`plugin.set_sidechain` during playback and the source's mute. Monitoring:
`graph_test` "A monitored strip's keyed insert: the key edge keeps its
compensation and the main edge's wait counts" and `sidechain_playback_test` "A
monitored track's keyed insert adds the main edge's wait to the monitoring path".
2 (the command)
`sidechain_commands_test` (one revision on the slot, undo and redo, a plan step,
`not_found` and `invalid_params`, `routing_cycle` from the four commands with the
hash unchanged, `track.remove` and `bus.remove` cascades restored by one undo,
`command.list`); `sidechain_test` (the field, its hash, the feeds relation and
`validate()`, an empty id). 3 (the port) `clap_plugin_host_test` `[sidechain]` and
`juce_plugin_host_test` `[sidechain]` (key equal to main is silence after the
latency, no key keeps the main signal, a mono main view does not shift the key,
a mono port takes the mean of the key's left and right, no allocation; for a
VST3 also: the bus is enabled only while the slot is keyed, so a plugin that
listens to an active bus still hears its main input unkeyed, a plugin that
refuses the bus reports no capability and gets no key, and the bus changes
during playback without allocating on the audio thread);
`sidechain_playback_test` "The table enables an instance's sidechain bus while its
slot is keyed, and only then" and "A keyed slot whose instance refuses its
sidechain bus gets no key port" (the instance table and a render's instance set,
with a test double of a bus on demand); `plugin_node_test` `[sidechain]`.
4 `plugin_methods_test`
`[sidechain]` (`engine.capabilities`, the `plugins[]` row, execute),
`mcp_adapter_test` `[sidechain]`, `engine_launch_test` `[sidechain]` (a keyed CLAP
slot through `render.start` nulls), `sidechain_test` (a document without the field
hashes as before), `fixture-parity`, `protocol-parity`, app `read-model`.

Per acceptance item (`m6c-bounce`): "render.bounce job produces content-addressed outputs" `bounce_methods_test` ("render.bounce walks queued, running with progress, done; outputs are media named by their hash", "Equal outputs share one media entity, and a repeat bounce commits nothing", "render.bounce refuses malformed and unknown targets, a missing port and a busy engine with no job", "A failing bounce commits nothing and leaves no file it created", "session.open during a bounce cancels it before the session changes; nothing commits": files named by their sha256 under `media/` with peaks, nothing in `renders/`, one revision with one `media.add` per new content, undo and journal replay, equal outputs share one entity, the refusals and the failures leave no file), `engine_plugins_test` `[bounce]` ("render.bounce with a CLAP plugin on a track and on the master equals render.start's file, and the device runs again with the transport stopped"). "stems per track or bus" `bounce_test` (a track stem and a bus stem equal the `renderOffline` of the document reduced to that channel; stems line up under a latent insert and sum to the mix without master processing; a muted or solo-silenced stem is silent, a mono track's stem is stereo), `tap_test` (a tap's output and latency). "offline equals realtime null test" `bounce_test` (the mix equals `engine::renderOffline` from frame 0 for buses, sends, a VCA, master gain and mute, fades, clip mute, latent inserts and automation, and equals the manual device's realtime output after the fade-in; a track monitoring its input, or on auto armed while stopped, bounces its clips into the mix and its stem, also behind another track's latent insert), `offline_driver_test` (no rise, click or SRC in an offline block; held publishes and parameters). Graph ownership, Bounce, item 1 (a running transport is ducked and stopped): `bounce_test` ("A bounce while playing ducks the output to silence over the fade before the device stops", "A bounce while stopped does not wait for a fade"). Item 2 (the device is the bounce's while it runs): `bounce_methods_test` (`engine.open_control_panel` among the methods that answer `bounce_active`), `engine_host_test` `[bounce]` ("while a bounce runs the host's tick reports no device loss and reopens nothing", "a driver that restarts itself during a bounce is reopened at its new size after it", "a control panel asked for before a bounce is shown after it, and the host agrees with the driver"). Item 4 (refused before anything stops): `engine_host_test` `[bounce]` ("render.bounce is audition_active on the host while a proposal or a plan preview is heard, before anything stops"), `engine_record_test` `[bounce]` ("render.bounce is recording on the host while a recording runs or its takes commit, before anything stops"), `bounce_test` `[gesture]` ("A bounce is gesture_open while a gesture or an armed lane's write entry holds a parameter, before anything stops"). Item 5 (a head whose graph cannot be built): `bounce_test` `[media_missing]` ("A bounce while a commit with missing media waits to compile fails with media_missing and gives the device and the playhead back", "A bounce after the tick's compile failed does not render the older graph as the head's": the real compile's `EngineError`, the file put back, a fader edit after the failure), `engine_plugins_test` `[bounce][media_missing]` ("render.bounce of a head with missing media ends failed with media_missing, commits nothing and leaves the device running": the real host behind the server, against `render.start`'s file once the media is back).

Per acceptance item (`m6c-groups-vca`): "VCA effects on derived gain are not
touched entities" `group_vca_commands_test` (a VCA command declares the VCA
alone, no member's entity hash moves), `group_vca_methods_test` (no member in
`session.changed`), `read-model-fixtures` `groups` (the steps' changed ids);
derived gain `vca_fader_test`, `offline_test` `[vca]`, `playback_test` `[vca]`.
"group edits are one revision" `group_vca_commands_test` (`group.adjust_gain`,
`group.set_mute`, `group.set_solo`: one revision, one undo restores every
member; an empty group is one revision with an empty diff, undone),
`vca_group_session_test` (journal replay and rollback; the journal records of
`vca.set_gain`, `vca.set_mute` and `vca.rename` carry the VCA alone, and an
empty group's edit is one journaled revision with an empty diff that replays).
Out of scope, pinned: a lane target `vca:<id>` is `invalid_lane_target`
(`automation_lane_test`, `group_vca_commands_test`); `group.add` refuses
`vcaId: null` (`group_vca_commands_test`).

Per acceptance item (`m6c-engine-master-channel`): 2 (the mute)
`master_channel_commands_test` (one revision, undo and redo, a plan step and its
rollback), `plugin_graph_test` "A muted master renders all-zero frames ...",
`live_recompile_test` "A master.set_mute revision during playback is a parameter
set and only the master meter falls silent", `click_test` "The click is
unchanged by a muted master". 3 (master slots) `master_channel_commands_test`
(`plugin.insert` and `plugin.remove` on the master), `plugin_methods_test`
`[master]` (`plugin.instantiate {master: true}`, the registry refusals,
`plugin.set_bypass`, `plugin.remove`, and `plugin.open_editor`,
`plugin.set_parameter` and `plugin.close_editor` on a live master slot through
a port that refuses an unknown slot), `plugin_instances_test` `[master]`,
`plugin_graph_test` "The master's inserts run in order, stereo, before the
master gain and mute" and the two `[master][pdc]` null tests (against the same
plugin on a bus, alone and behind a latent track insert). 4
`master_methods_test` (`engine.capabilities`), `master_channel_test` (a
document without the fields hashes as before; a slot's `master` needs v3),
`master_session_test`, `fixture-parity`, `protocol-parity`, `mcp_adapter_test`
`[master]`.

Per acceptance item (`m6c-ui-master-channel`): 1 `master-strip-port` "the Inserts rack is the track strips' rack on the master's slots: a .slot per slot in its order, then the empty ...", "M is lit by master:master's mute and shows the committed value; e is lit by its prop", "a press of M is one command.execute of master.set_mute, the committed value flipped, at the current revision", `plugin-actions-master` "instantiate() on the master sends plugin.instantiate {master: true, index, descriptor} at the end of its chain", "replace() of a master slot resolves its owner and sends plugin.remove and plugin.insert {master: true} at its index", "the picker opens on the master with no track, at the slot after its chain, and inserts there", `edit-guard` "the table of structural ops", e2e `master-channel.spec` "(a) M: one revision per press, one undo restores it; another connection and an applied plan light it", "the empty slot opens the picker on the master; insert, bypass and Remove are one revision each, on master:master's inserts"; 2 `channel-edit` "the master's e with the zone hidden, or showing a track: the zone shows the master; the selection stays", "the master's e is lit while the zone is shown on the master", "a track's e while the zone shows the master: the zone moves to that track and stays shown", `channel-zone-port` "the master as the subject: channel-a's column with the head, the Inserts section, M R W, the fader, the readout, the name tag", e2e `master-channel.spec` "(c) e shows the Channel zone on the master without touching the track selection; again it hides it; a track's e or a selection takes the zone back"; 3 `master-strip-port` "without features.masterMute or master.set_mute: no M, an empty box in its place; e stays", "without features.masterInserts the master's Inserts box is empty while the rack shows; without plugins there is no rack row; e stays", `capabilities` "has(method) and feature(name) over the full and the reduced capabilities", e2e `master-channel.spec` "(d) reduced capabilities: without features.masterMute no M, its box empty; without features.masterInserts no rack, its box --strip-rack-h high; the rest unmoved"; 4 `i18n-describe` "English wording for every op the engine accepts, and a generic line for an unknown one", "Chinese step descriptions use the glossary terms", `i18n-catalogs`, e2e `i18n-fit.spec` "the master's M, e and insert slots and the Channel zone on the master fit in every locale at either window size", `ux-tour.spec` "Master channel tour (m6c-ui-master-channel)"; 5 `master-strip-port` "the master has the mockup's rows: the rack, the loudness row, M and e in the buttons row, the fader area, the readout, R and W, the name", `strip-port` "the ids are the mockup's minus the pending parts', and no pending id is anywhere", Node `mockup-fidelity` "the tools M5b leaves out, the master's mute, rack and e, and the strips' e have the owners of 2026-11-18", e2e `mixer.spec` "the lower zone carries the mockup's ids of every landed part and none of a pending one", the fidelity run's report and the side-by-side pairs by eye, Node `mockup-fidelity` "the fidelity session loads the mockup's Limiter on the master, and its note says what the slot is", "the fidelity run writes the master's M lit, its e lit and the Channel zone on the master, in every locale".

### M7 Embedded (landed features)

| Feature | N | B | Platforms | Gaps |
|---|---|---|---|---|
| m7-arm64-ci (`native-arm64` job, "Native core (ubuntu arm64)") | Y (the whole core-only ctest suite on `ubuntu-24.04-arm`, natively, with `--no-tests=error`; the job fails unless `uname -m` is `aarch64` and `file` reports the built `siann-engine` as aarch64; headless by configuration: the job configures without `SIANN_WITH_JUCE` and installs no desktop package, which the B tests assert on the YAML, since JUCE links statically and no `ldd` output could show it; `ldd` listing no libX11 or libxcb is a secondary check) | Y (`test/ci-workflow.test.js`: "a native-arm64 job builds and tests the core on a Linux arm64 runner", "the arm64 job is headless: core-only, no JUCE, no X11", "the arm64 job runs the whole ctest suite", "the arm64 job proves it ran on arm64 and linked nothing graphical", "the native, RTSan, desktop and app jobs build through the compiler cache" (its cache keyed `native-arm64`), "no nightly job blocks a pull request: ci.yml has none of them and ci-ok needs what it did" (ci-ok's `needs`), "the spec and the test matrix describe the arm64 job", "a pull request that changes ci.yml or .github/actions takes every job", "CI ok fails a job its paths selected that did not pass, a skip included", "the land step confirms that a job the pull request adds or changes ran and passed", "the arm64 job is tracked until the headless host builds in it", "the headless host is looked for in the source tree, not in a build directory", "the arm64 tracking check: the headless host landing closes the gap, and must build on arm64" and "the m7-arm64-ci row of the test matrix names tests that exist") | N: ubuntu arm64 only, by definition (rule 4: the feature is the Linux arm64 job; x64 Linux, Windows and macOS run the same suite in `native`); B: ubuntu, windows, macos | Since m7-headless-host the job also builds the embedded target: a second tree, `native/build/arm64-headless`, configured with `-DSIANN_WITH_HEADLESS=ON` after installing `libasound2-dev`, `liblilv-dev` and `jackd2`, built whole and run through its whole ctest suite with `--no-tests=error` (the row below; section 6's gap 18 is closed). The tracking test requires those steps for as long as `siann-host-headless` is in the source tree (build directories, `build*` and `out`, are not read); the packages alone do not pass. The B tests read the YAML only: the acceptance's evidence is the `native-arm64` run of the feature's own pull request, ran and passed, not skipped, linked in it by the land step (a pull request that changes `ci.yml` takes every job, section 3.3, and `CI ok` fails a selected job that did not pass). Before that run, the local proxy for aarch64's unsigned plain `char`: the core-only tree configured with `-DSIANN_WERROR=ON -DCMAKE_CXX_FLAGS=-funsigned-char` under GCC 13 (Ubuntu 24.04, as on the runner) on x64, built and run through the whole ctest suite (2026-12-28, at fix round 2: built clean, 1908 of 1909 ctest cases passed; the other, "DELETE, idle and session.open expire the open requests", fails about once in 60 runs on that host alone, an AMD Zen 5 whose `RDSEED` returns zeros to `std::random_device`, so two agent ids collide; not a `char` issue) |

| Feature | N | H | R | D | B | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m7-headless-host (`siann-host-headless`: `AlsaAudioDevice`, `JackAudioDevice`, `AlsaMidiDevices`, `Lv2PluginHost`; the `headless` preset; `features.automation.precision.lv2`) | Y (the core build: `engine_plugins_test` "a core build has no VST3, AU or LV2 host") | Y (`alsa_audio_device_test` on a scripted PCM: the stop contract, xrun recovery, a lost PCM, S16/S32 conversion, what open() reports, no allocation on the audio path; `alsa_pcm_integration_test` through alsa-lib's null and file PCMs (`ALSA_CONFIG_PATH`): played and captured audio sample for sample, the stop contract, the listing; `jack_audio_device_test` against a dummy jackd of its own: the stop contract, loopback, the server going away, and `HeadlessAudioDevice` opening `JACK/<server>` on JACK and listing `JACK/default` only when the default server (`JACK_DEFAULT_SERVER`) answers; `alsa_midi_device_test` decoding (and the sequencer, gated, 3.1); `lv2_plugin_host_test` with siann_test_plugin's LV2 build: a scan that runs no plugin code, `scanPath`, latency reported and heard, state and `bad_state`, `getState` holding `process()` out (a block during a save passes dry), parameters, block-accurate parameter events, an instrument's MIDI at its offsets, owed note-offs, sysex counting and overflow, no allocation, `plugin_load_failed` for 32 channels and an unknown required feature, `editor_failed`; what a load may run (one lilv world per bundle): a second bundle that redeclares an approved plugin's URI with another `lv2:binary`, at a newer, the same or an older version and read before or after, changes neither what is listed nor which binary runs, a binary outside its bundle (a relative or absolute reference, a linked file or directory) is `plugin_load_failed` with no code run, a bundle the path rule refuses is skipped by the scan and never read or run, `LV2_PATH`'s bundles are listed; `setState` answers `bad_state` for a control value that is not finite and clamps one to the port's range; `plugin_registry_test`: an LV2 install keyed by `{path, uid}`, approved, probed, restored and resolved on its own; `headless_link_test` (no X11, xcb, Wayland, GTK or JUCE library in siann-engine's or the tests' dependencies, no `juce::` symbol), `headless_configure_conflict_test`, `clap_plugin_host_test`'s gui case checking that the CLAP test plugin has no gui extension (3.1); engine: `engine_plugins_test` (formats `["clap","lv2"]`, precision `lv2: "block"`, `plugin.instantiate` of the LV2 test plugin the registry scanned, two plugins of one LV2 bundle approved, loaded and withdrawn independently and kept in the registry file, an unapproved bundle in a `--plugin-dir` that redeclares an approved plugin loading no code of its own, `no_plugin_host` for vst3 and au), `engine_headless_device_test` (`ALSA/null` listed and run; on a dummy jackd, `JACK/default` listed when the default server answers and `JACK/<server>` run through the hardware device), `engine_launch_test` (no device, `engine.devices`)) | - (the headless suite runs under GCC; RTSan's job builds the core) | - | Y (`check-all-changed`, `ci-workflow`, `headless-preset`, `precision-docs`) | ubuntu x64 (the `headless` job) and ubuntu arm64 (the `native-arm64` job's second tree, the same suite on aarch64) | the sequencer test needs `/dev/snd/seq`, which hosted runners lack (3.1); the arm64 board run is M7's later feature; no new method, so no MCP tool (rule 2); no UI; tour states changed: none |

Per acceptance item (`m7-headless-host`): "No JUCE and no X11 in the headless
build" `headless_link_test` (and the job installs no X11 package,
`ci-workflow` "the headless job builds and tests the headless host on ubuntu with
no X11 installed"; `headless-preset`); "ALSA device implements AudioDevice with
the stop contract" `alsa_audio_device_test` (the cases of `fake_device_test`'s
contract: no callback after `stop()`, a slow callback finished first, a second
`stop()` a no-op, a restart, the lost report after the last callback, off the
realtime thread) and `alsa_pcm_integration_test` on alsa-lib's null PCM; "LV2
through lilv implements PluginHost" `lv2_plugin_host_test` (the shared
`hosting_checks.hpp` checks of CLAP, VST3 and AU) and `engine_plugins_test`.
"The headless host's targets and tests build and run in the native-arm64 CI job"
the steps "Headless host packages", "Configure the headless host", "Build the
headless host" and "Test the headless host" of `native-arm64`, held by
`ci-workflow` "the arm64 job is tracked until the headless host builds in it";
the evidence is that job's run on the feature's pull request.

| Feature | N | B | U | E | Z | Platforms | Gaps |
|---|---|---|---|---|---|---|---|
| m7-lan-mode (the LAN listener: TLS through Mbed TLS 4.1.2 (ADR-0020), pairing, client tokens, per-client scopes, the four `lan.*` methods, the served UI; `siann-engine --lan`; the renderer's plain-tab fallback and pairing screen; `docs/schemas/protocol-lan-v0.md`) | Y (`siann_protocol_tests`: `tls_transport_test` (8 TLS connections at once, the fingerprint, https and wss, plain http answered by no HTTP, a silent peer; the request limits: a `Content-Length` over 1 KiB is 413 from the head with no body sent, a body read for `POST /v0/pair` only, a head over 8 KiB is 431, a malformed head 400), `lan_certificate_test` (names, ECDSA P-256 and the SANs, 397 days, reuse, replacement under 30 days or on new names, `lan_state_unusable`; the key's mode on POSIX, 3.1), `lan_listener_test` (the UI and MCP tokens refused on the LAN listener, 401 over HTTP, no `/v0/mcp` there, a LAN token refused on loopback, `lan_bind_failed`, nothing changed without LAN mode; on port 443 `Host` and `Origin` with `:443` and without it, and no name without the port on another port; before authentication `[preauth]`: an unauthenticated socket closed after 10 s on either path, a late auth frame unanswered, the deadline passing between a token's acceptance and its registration, the ninth unauthenticated socket refused while authenticated ones do not count, slots given back without a pump and before a close completes, neither limit on loopback, both from `LanOptions`), and the server reporting an authenticated command or realtime socket to its transport, and only then `[admission]`), `lan_durability_test` (security review, finding 1, with a `clients.json` writer that fails on demand and the fixture's clocks: a revocation stands, is not durable and is retried by the pump once a second, by a later `lan.revoke`, by the next pairing and by `stop()`; `lan.revoke` answers `{durable}` and still closes the sockets and voids the code; an expiry that cannot be written; `POST /v0/pair` is 500 `lan_state_unusable` and keeps the code; launch fails closed), `lan_admission_test` (finding 2, the budget alone: connections, the reserve below them, one address's share, a place back on authentication or close only), `tls_admission_test` (findings 2 and 3 over real sockets with an injected clock, waiting on the listener's events and never on time: a connection past the address share, the reserve or the listener closed at accept; the handshake, the request and an unread response all holding a place; a WebSocket holding one until `authenticated`; the handshake, request and write deadlines; 400, 413, 431, a refused upgrade and 404 written under the response deadline; a handler that throws giving its place back; `listenTls` refusing limits and deadlines it cannot hold; `stop()` waiting for no deadline), `lan_pairing_test` (the code format, single use, expiry at 300 s, the fifth wrong attempt, the rate limit with `Retry-After`, one answer for every failure, `bad_request`, 405, the bootstrap code, the client limit; a code made by a LAN client void once that client is revoked or expired, the UI's and another client's code untouched), `lan_clients_test` (hashes only on disk, the three authenticated paths, revocation closing sockets, 90 days, `--lan-forget-clients`, a restart; a request queued behind `lan.revoke` or sent after the token expired is `invalid_token` and changes nothing, a revoked socket loses its authentication and events before its close completes, a revoke between authentication and registration leaves no command or realtime socket), `lan_scopes_test` (table-driven over `kMethods`, the host-path and MCP-only methods, operate's own plans only, no recording for operate, a repeated `requestId` of another credential), `lan_methods_test` (each method's params, results and errors, `not_supported` without `--lan`, idempotency per credential, no `lan.*` for an MCP credential, propose or trusted), `lan_static_test` (the path parser, content types, headers, traversal and links, 405, 421 and 403), `protocol_parity_test` (the scope rows, `kNotMcp`); `engine_launch_test` `[lan]`: `host_not_loopback`, the usage errors, the ready line with and without `--lan`, the bootstrap code paired over TLS and gone once a client holds approve, a `--lan-state` that names the bundle in another case (Windows and macOS, 3.1) or reaches it through a link (3.1), `..` after a missing name refused and a state outside the bundle used as resolved) | Y (`protocol-parity`: the code's LAN scope table against the doc's and the renderer's, and the `lan.*` methods in capabilities, `kNotMcp`, the MCP doc and the fixtures; `no-key-material`: no tracked PEM private key or certificate; `package-config` and `package/licences`: the Mbed TLS and TF-PSA-Crypto notices; `native-quality-options`, `ci-workflow`: the two fuzz targets) | Y (`lan-endpoint`: the endpoint and token fallback, the wss and https URLs, the token store, the pairing request and its refusals, the pairing screen in three catalogs; `lan-scopes`: the renderer's copy of the scope table, a LAN connection's capabilities without what its scope denies, `Capable` and the session client; `lan-bundle`: `dist/lan` with no CSP meta element; `renderer-sources`, `i18n-catalogs`, `i18n-no-literals`; Node `ui-tokens`) | Y (`lan.spec` in the `chromium` project with `ignoreHTTPSErrors` on a real `siann-engine --lan --ui-dir dist/lan`: the pairing screen, a refused code, the bootstrap code, the connected shell over wss, a reload, a revoke back to the pairing screen (the modal again, in the window, the code field focused), the screen as a modal inside the window with the code field focused and Escape ignored, Tab and Shift+Tab kept inside it, the screen at 390x844 with mobile emulation and at 320x568 in the three locales (laid out at the device width, every control in the window and tappable); `lan-endpoint` for the `Retry-After` wait, the code field marked for `pairing_failed` only, `aria-describedby`, the busy state and the fingerprint line; a new code (operate), and with that tab open a `read_only` second context showing the same session (the session name and the track headers, with a track the loopback UI added) without the transport bar, refused `transport.play` while the operate tab's play starts the transport (`engine.status` playing); the pairing screen's fit in en, zh-Hant and zh-Hans) | Y (`siann_fuzz_lan_static_path`, `siann_fuzz_lan_pair_body`: seeded in `fuzz_smoke_test`, nightly in `nightly.yml`) | ubuntu, windows, macos; N also ubuntu arm64; Z on ubuntu | the certificate in a real browser on another device (3.2, the maintainer); the key's mode POSIX only (3.1); a link out of `--ui-dir` skips where the OS refuses a symbolic link (3.1); the `--lan-state` link case skips where the OS makes no directory link and the case-only one runs on Windows and macOS (3.1) |

Per acceptance item (`m7-lan-mode`): "pins" the existing suite on IXWebSocket
v13.0.0 and `tls_transport_test` "8 TLS connections at once to one listener
each exchange a message"; "opt-in" `engine_launch_test` `[lan]`; "certificate
and TLS listener" `lan_certificate_test` and `tls_transport_test`; "two
listeners" `lan_listener_test`; "pairing" `lan_pairing_test`; "client tokens"
`lan_clients_test`; "scopes" `lan_scopes_test`, `protocol_parity_test` and
Node `protocol-parity`; "client methods" `lan_methods_test` (an MCP credential,
propose and trusted: no MCP tool reaches a `lan.*` method, so the
`scope_denied` of the scope check is held there and by `kNotMcp`), the parity
tests, `capabilities-full.json` and `features.lan`; "served UI"
`lan_static_test` and the two fuzz targets; "the renderer in a plain tab"
`lan-endpoint`, `lan-bundle` and `ui-tokens` (no new token or CSS); "a browser"
`lan.spec`; "no key material and the licence notices" `no-key-material`,
`package-config` and `package/licences`; "docs" this row, the spec's M7
amendments and the doc's status, and the manual row in 3.2.

### The rest of M6b, M6c, M7, with the counts of M5b and M6a

No code, so no tests. What matters now is whether each acceptance item says how
it will be tested. Share of acceptance items that name a test (unit, e2e,
ctest, ...): M5b 67/133 (the nine UI features that own mockup parts each gained an item for those parts, layer F: since 2026-11-17 "ported from the mockup's markup, side-by-side screenshot attached", with the fidelity run as a report; the four test-gap features appended later are not in this count; `m5b-engine-record`, `m5b-engine-master` and `m5b-engine-clip-fades` (1/4 before its plan, 4/4 since) moved to the table above), M6a 1/3 before `m6a-precision`'s plan, 4/6 since (its one item became four, each naming its layer, 4/4, in the table above; `m6a-engine-clip-mute`, appended on 2026-11-18, 4/4 since its plan, is in the table above too), M6b 0/3 before its plan of 2026-12-20 and, since it, 13 features (`m6b-clip-lane`, 5/5, `m6b-rf64`, `m6b-overflow-continue`, `m6b-commit-off-thread`, `m6b-midi-model`, `m6b-loop-takes`, `m6b-hour-run`, `m6b-midi-graph` and `m6b-ui-loop-record` are in the table above) whose items each name a layer, save those that only record a decision, a gate or a doc update, M6c 2/3, M7 1/3 before the plan of `m7-lan-mode` on 2026-12-29 and, since it, that feature's 13 items each name a layer (its row in "M7 Embedded (landed features)"). Weakest in M5b:
none is at 0/4 any more (`m5b-engine-buses-sends`, `m5b-engine-punch-count-in` and `m5b-ui-edit-more`, 10/10 since its plan, and `m5b-engine-markers`, 4/4, moved to the table above).

Added on 2026-11-15, with the maintainer's decision that no part of the mockup
is unowned (UI redesign 10.5); not in the counts above:

| Feature | Wave | After | Owns (layer F) | Tests its acceptance names |
|---|---|---|---|---|
| `m5b-engine-plan-metadata` (E-7, E-14; landed, see the table above) | 1 | | | protocol and MCP tests: limits, actor, note in status and changed, `agent.changed`; hash unchanged by a title (native and `src/hash/plan-hash.js`) |
| `m5b-ui-signature` (landed, see the table above) | 1 | | `display-signature` | unit: the cell and the bar maths read one constant |
| `m5b-engine-load-loudness` (E-13; landed, see the table above) | 2 | | | conformance: BS.1770 / EBU Tech 3341 signals at three rates; realtime allocation guard |
| `m5b-engine-agent-requests` (landed, see the table above) | 2 | `m5b-engine-plan-metadata` | | protocol tests: states, scopes, bounds (4,000 characters, 16 open per agent, `agent_busy`), the `next_request` long poll, a second client; gate `agent-request-shape` (resolved) |
| `m5b-ui-plan-metadata` (landed, see the table above) | 2 | `m5b-engine-plan-metadata` | `agent-row`, `plan-title`, `plan-intent` | e2e with a reduced capabilities fixture; the fidelity session's plan carries its title; unmasks the history rows (`plan-history-1` to `plan-history-3` leave `pixels.dynamic`) |
| `m5b-engine-track-notes` (UR-17; landed, see the table above) | 3 | | | command tests: validation, undo, replay |
| `m5b-ui-meter` (landed, see the table above) | 3 | `m5b-engine-load-loudness` | `dsp-load`, `strip-master-loudness`, `tab-meter` | e2e with a reduced capabilities fixture |
| `m5b-ui-composer` (landed, see the table above) | 3 | `m5b-engine-agent-requests`, `m5b-ui-plan-metadata` | `composer` | e2e with an MCP client: sent, taken, answered by a plan, declined, cancelled, answered with a message; `agent_busy` shown |
| `m5b-ui-notepad` (landed, see the table above) | 4 | `m5b-engine-track-notes` | `inspector-notepad` | e2e with a reduced capabilities fixture; one revision per commit |
| `m5b-ui-editor-channel` (landed, see the table above) | 5 | `m5b-ui-edit-more`, `m5b-ui-fades` | `tab-editor`, `zone-button-channel`, `strip-N-edit`, `inspector-edit` | one revision and one undo per edit in the editor |
| `m6a-ui-automation` (M6a; landed, see the table above) | 3 | `m6a-lanes`, `m6a-write-passes` | `*-read`, `*-write`, `strip-*-automation`, `inspector-automation` | e2e with a reduced capabilities fixture |

`m5b-ui-keymap` (landed, see the table above) waited for `m5b-ui-signature`, `m5b-ui-meter`,
`m5b-ui-composer`, `m5b-ui-notepad` and `m5b-ui-editor-channel`, and the
walkthrough's tour states start at 46. M6b's one-hour 16-track criterion cannot run on
hosted runners: its owner is the maintainer (rule 6; the row in 3.2), and
`m6b-hour-run` runs the same script there for 20 seconds and 10 minutes. M7's arm64
board run still needs a named owner.

### Node bridge (`bin/siann.js`)

| Subcommand / module | Tests (`test/`) | Line % | Gaps |
|---|---|---|---|
| `run <cmd> --runner`, `--help`, usage errors | `bridge-cli` (fake runner), `bridge-cli-usage` (every subcommand's missing arguments, unknown commands and options, `--help` after a command) | `bin/siann.js` 100 % / branch 96 % (37 % at the audit; gated at 70 % on ubuntu) | |
| `plan intake` | `intake-plan`, `skill-docs` | `intake-plan.js` 94 % | |
| `workflow import-pack` | `import-pack-workflow`, `import-pack-plan`, `bridge-cli-run-flags` (`--run` against the fake engine; `--plan --run` refused; G against siann-engine) | `import-pack-plan.js` 93 % | |
| `workflow validate-plan`, `approve-plan`, `apply-plan` | `import-pack-plan` (one CLI test), `bridge-cli-reject` (both refuse a rejected plan), `bridge-cli-run-flags` (`apply-plan --run` against the fake engine; G against siann-engine) | | |
| `workflow reject-plan` | `bridge-cli-reject`, `import-pack-plan` (rejectImportPackPlan units) | | |
| `rollback` | `rollback-workflow`, `bridge-cli-run-flags` (`--run` against the fake engine; G: `--run` against siann-engine keeps media/, renders/ and peaks/ byte for byte) | `rollback.js` 100 % / branch 100 % | |
| `export dawproject` | `dawproject-export`, `smoke-dawproject` | `dawproject.js` 95 % | |
| `live import-pack` | `live-import-pack` (fake runtime) | `live-import-pack.js` 93 % / branch 37 % | real run: G only |
| `validate-journal` | `bridge-cli-journal`, `bridge-runner` (validateJournal codes) | | |
| JCS / Merkle / plan hash | `jcs`, `merkle`, `plan-hash`, `fixture-parity` | 100 / 98 / 94 % | |
| runtime client | `ws-codec`, `runtime-client` (in-process fake engine), `runtime-engine` (G) | | |
| command runner | `bridge-runner` (fake engine), `bridge-cli` and `rollback-workflow` (fake engine process), G | | |
| rollback keeps media and renders | native: `plan_methods_test` "plan.rollback leaves the render, the media file and its peaks on disk"; G: `bridge-cli-run-flags` "G: rollback --run against siann-engine" | | |

There is **no MCP server in Node**: MCP is served by the native engine
(`native/libs/protocol/src/mcp_adapter.cpp`, `POST /v0/mcp`). The Node bridge
speaks the native protocol since `m5b-bridge-native-client`:
`src/runtime/client.js` starts `siann-engine` and talks to its WebSocket with
the codec in `src/runtime/ws.js`; `src/bridge/runner.js` maps command files
onto session.create, media.import, plans, session.save and render.start.

Renderer session client, re-authentication after a `session_mismatch` (fix,
2026-12-27): app unit `session-client` (23) a mismatch answered before
`session.opened` still counts the epoch, (24) a `session.create` or
`session.open` whose answer is lost to the re-authentication resolves from the
engine's cached answer (same `requestId`, `expectedRevision: "r0"`), (25) a
miss or another session's answer rejects as `disconnected`. Timing windows:
unit only, no e2e reproduces them.

## 3. Platforms and what never runs

"The three OSes" in `ci.yml` rows: Windows and Linux on a pull request or push, macOS too in the nightly and manual runs (since 2026-12-21; runbook, "CI").

### 3.1 Platform-gated tests

- **Windows only**: editor ownership through `GWLP_HWNDPARENT` (JUCE and CLAP:
  `juce_plugin_host_test`, `engine_launch_test`, `editor.spec.ts` in the desktop
  job, `inserts.spec.ts`'s editor test and `master-channel.spec.ts`'s editor
  test on the master's slot); `disableCrashDialogs` (elsewhere
  `SUCCEED()`).
- **macOS only**: AU hosting (`juce_plugin_host_mac_test.mm`, pluginval on the
  `.component`; since m6a-precision also an AU's lane values through
  `AudioUnitSetParameter`, "a parameter event reaches an AU at its block's
  first sample", since m6b-midi-graph an AU instrument, "an AU instrument gets each
  note-on at its offset", and since m6c-sidechain an AU's sidechain bus, "plugin
  host: the key reaches an AU's sidechain bus by port": Audio Units exist on
  macOS only, and the VST3 cases of the same check run on the three OSes),
  "the engine activates itself while an editor is open", AU sysex.
  `i18n.spec.ts`'s `navigator.languages` test is **skipped** on macOS.
- **Windows and macOS only**: the system's notification that the device list
  changed (`engine.devices_changed`, m5c-engine-device-info). JUCE's ALSA backend
  sends none, so on Linux `features.deviceListEvents` is false, which
  `juce_device_info_test` and `engine_launch_test` assert per OS. The path from a
  notification to the event is tested on all three with a device type of the
  test's own, and since m5c-ui-status-first-run with the test-only launch option
  `--test-device-list` (`engine_launch_test` `[test_device_list]`, the app's
  `studio-setup.spec`), whose file stands in for the system's list on every OS.
- **macOS only** (m5c-ui-status-first-run): the microphone permission. The
  shell's `microphone.ts` is unit-tested on every OS with injected
  `systemPreferences` and platform; Windows and Linux answer `granted` and never
  ask. The system's question and a refusal on a real Mac are the manual gate
  `macos-microphone` (3.2), run before M5c's exit by the siann-macos session or
  the maintainer; the tour shows the refusal through a stubbed bridge under
  `SIANN_SHELL_TEST`.
- **Per OS, no skip** (m5c-ui-record-path): `record-path.spec.ts` runs every
  test on the three OSes. Test a branches on macOS, where a first start's input
  waits for the first record enable (`device-choice.ts`): the track is added
  without an input and R opens the input, gives it the first free port and
  arms it (one `engine.select_device` and one `track.set_input` more, no card);
  elsewhere the input is open from the start. Test d is the same on every OS
  (with a kept choice the input opens at once on macOS too). The macOS branch
  runs in CI's macOS jobs only (nightly and manual).
- **Linux only**: RTSan (the whole suite); the nightly ASAN + UBSAN suite (A), the
  libFuzzer targets (Z; the seeded smoke test runs on all three), native coverage
  (C), the UX tour in three locales (T) and the performance scenario (Pf): Clang's
  sanitizers, libFuzzer and llvm-cov on one OS cover the platform-independent core,
  and the tour and the scenario are reference renderings, not per-OS behaviour.
  Display-dependent JUCE tests run under xvfb + openbox; e2e runs at 1.5 device
  pixel ratio there only.
- **Linux only** (m7-headless-host, layer H): the headless host target. ALSA, the
  ALSA sequencer and LV2 through lilv are Linux's; `SIANN_WITH_HEADLESS` refuses to
  configure elsewhere (`headless_configure_conflict_test` checks the JUCE refusal,
  `headless-preset` both). In the `headless` job nothing skips except the
  sequencer case below: the ALSA tests use alsa-lib's own null and file PCMs and
  the LV2 tests the in-tree test plugin. The CLAP test plugin is built without X11
  there on purpose (`SIANN_TEST_PLUGIN_HEADLESS`), so `clap_plugin_host_test` "clap
  host: the test plugin offers the gui extension for the platform API" checks that
  it has no gui extension (`checkNoGuiExtension`) instead of skipping; its SKIP
  stays for a core Linux build where `find_package(X11)` fails. `check-all.js --only headless` runs it on
  Linux and, on Windows, in WSL; without WSL (or without cmake, ninja, g++ and
  libasound2-dev there) and on macOS the step reports skipped with that reason.
- **`/dev/snd/seq` only** (m7-headless-host): `alsa_midi_device_test` "The ALSA
  sequencer device takes a source's events, then reports the source gone" SKIPs
  with "no ALSA sequencer (/dev/snd/seq)": hosted runners and WSL have no sound
  modules. The decoding test beside it runs everywhere; a machine with the
  sequencer (a Linux desktop, the M7 board) runs the device case.
- **jackd on PATH** (m7-headless-host): `jack_audio_device_test`'s three server
  cases and `engine_headless_device_test`'s JACK case SKIP with "jackd is not
  installed" where it is missing; the `headless` job installs jackd2, so they run
  there. The no-library and no-server case never skips.
- **Linux arm64 only**: the `native-arm64` job (m7-arm64-ci), the core-only
  suite on `ubuntu-24.04-arm` and then, in a second tree, the headless host's
  (layer H; m7-headless-host); arm64 is the embedded target (spec, "Embedded
  Linux"), and the same suites run on x64 in the `native` and `headless` jobs.
- **POSIX only** (`m7-lan-mode`, `lan_certificate_test` "POSIX: the key is mode 0600 and a readable state directory is lan_state_insecure"): the LAN key file's mode 0600 and the
  launch error `lan_state_insecure` for a key or state directory that group or
  others can read. Windows has no mode bits: there the directory's own access
  control applies and the engine sets none in v0, which the Windows run states
  with a reason where it skips; everything else of the feature runs on every OS.
  `lan_static_test`'s link out of `--ui-dir` needs a symbolic link: on Windows
  without the symlink privilege (no Developer Mode) the case SKIPs with the OS's
  reason, and the parser's refusal of every other path still runs there.
  `engine_launch_test` "a --lan-state reached through a link into the bundle is
  a usage error" needs a directory link: a symbolic link, or on Windows a
  junction (`mklink /J`, which needs no privilege); where the OS makes neither
  the case SKIPs with that reason. "a --lan-state that names the bundle in
  another case is a usage error" runs on Windows and macOS, whose file systems
  fold case; on Linux the two names are different directories and the case
  SKIPs saying so.
- **Never**: macOS universal binary,
  TSAN builds (spec "Realtime safety" layer; not yet built).

### 3.2 Env-gated and manual tests (never in CI)

| Test | Gate | Who runs it, when |
|---|---|---|
| `cli_long_rf64_test` "A take past 4 GiB becomes RF64, repairs, streams its last frames and is committed" | `[.][long]` (layer L): hidden because it writes about 4.4 GiB to the temporary directory | **nightly in CI** on the three OSes (`long-tests.yml`); a change to the take writer, its repair or the WAV reader dispatches the workflow on its branch. Locally `siann_cli_tests "[long][rf64]"` |
| `long-record-engine.test.js` (a 16-track recording of 20 s, killed and stopped) | `SIANN_RUN_ENGINE_TESTS=1` (layer G) | **In CI**: the `bridge-engine` job on the three OSes; locally `node scripts/check-all.js --only bridge` |
| `scripts/long-record-run.js --device fake --seconds 600` (16 tracks, 10 minutes at real time, a kill seeded by the run) | layer L: hidden from pull requests because it takes 10 minutes and about 1.8 GiB of temporary disk | **nightly in CI** on ubuntu and windows (`long-tests.yml`, job `long-record`); a change to the take writer, recovery or the script dispatches the workflow on its branch. Not on macOS: the 20-second run covers the same path there, and `[long]` covers 10 minutes of the writer |
| `scripts/long-record-run.js` for one hour on the maintainer's interface (`m6b-exit-hour`) | real hardware and a human gate (`long-run`) | **owner: the maintainer**, once for M6b's exit, with the two M2 device benches just before it (runbook, "The M6b one-hour run"); the report's verdict is recorded in the architecture spec |
| `juce_plugin_host_test` "the maintainer's VST3 ...", `engine_launch_test` third-party VST3 crash/restart | `SIANN_TEST_VST3` | maintainer, at M0/M4 exits and before a JUCE pin move |
| "the maintainer's AU ..." | `SIANN_TEST_AU` (macOS) | maintainer on the Mac, at M0/M4 exits |
| "the maintainer's CLAP opens its editor" (Surge XT) | `SIANN_TEST_CLAP` | maintainer, at M5 exit |
| `juce_device_test` `[hardware]` cases | an output device (SKIP on runners) | maintainer's bench, M2 exit |
| `node scripts/pluginval.js --compat` | one env var per plugin in `scripts/compat-plugins.json` | maintainer, M4 exit, before a JUCE pin move |
| `ux-tour.spec.ts` (every "Tour states changed" criterion) | `SIANN_UX_TOUR=1` (and `testIgnore`) | **nightly in CI, three locales** (layer T: the `tour` job of `nightly.yml` runs it for en, zh-Hant and zh-Hans on windows and ubuntu and uploads `tour-<os>-<locale>`); the feature's build agent still attaches the states it changed (or dispatches the workflow on its branch), and the maintainer reviews at the `ux-review` gate |
| `perf.spec.ts` (Pf; UI redesign 5.6) | `SIANN_PERF=1` (and `testIgnore`) | **nightly in CI** (the `perf` job of `nightly.yml`, ubuntu, `perf-report.json` uploaded); report only. Locally the runbook's command ("Nightly quality jobs"); a change to the timeline or meter draw paths dispatches the workflow on its branch |
| `mockup-fidelity.spec.ts` (F) | `SIANN_FIDELITY=1` (and its own Playwright project, `fidelity`) | **In CI** on ubuntu and windows (the `app` job sets the variable), as a report that never fails the job (decided by the maintainer, 2026-11-17), so it is run and uploaded on every such PR, not left to a manual test; listed here because the plain `npm test` of `app/` skips it. Locally: `node scripts/check-all.js --only app`, or the command in the runbook. macOS does not run it: the reference rendering is compared on two OSes and the Mac lane would add font rasterisation without adding a layout engine |
| `mockup-fidelity.spec.ts` "the mockup's measurement (<locale>)" (F on the mockup alone) | `SIANN_FIDELITY_MOCKUP_ONLY=1` with `SIANN_FIDELITY=1` and `SIANN_FIDELITY_MOCKUP_ROOT` (set by `scripts/fidelity-mockup-compare.js`); with the flag set the spec's app gate test skips, without it this test skips | **Not in CI**: it measures a worktree of the base commit, which the CI checkout does not have. The implementer of a change to `tokens.css`, `app/renderer/ui/*.css` or the mockup's script runs `node scripts/fidelity-mockup-compare.js` before the PR (first `m5-ui-tokens-spacing`) and attaches the result; the reviewer checks it at review |
| `studio-setup` "a refusal goes back to the device that ran ..." (U, and E over a routed socket) | the fake device cannot refuse an open after one succeeded: `--fake-open-failures N` counts from the launch's open, so the e2e (`studio-setup.spec`) answers the device methods itself (`support/device-route.ts`) for the return, and drives the real engine only with no device running, where nothing is sent back | the unit test and the routed e2e run on every OS; a hardware device held by another program is the maintainer's, at M5c's `interface-hands-on` gate |
| `inserts.spec.ts` block A (the picker at the slot, its keys and Recently used; the first-use question and approval; insert, bypass, Replace, remove and their undo; a library that does not load (a `broken.clap` text file in a second `--plugin-dir` in the scratch folder); missing and not-allowed slots in words) | `SIANN_TEST_PLUGIN_CLAP` alone: siann_test_plugin's CLAP from the core build (the desktop build's where that build exists), its directory passed as `--plugin-dir` through `SIANN_ENGINE_TEST_ARGS`; skipped without it | **In CI** on the three OSes: `check-all.js`'s app step and CI's app job build `siann_test_plugin_CLAP` in the core build and export the variable; locally `node scripts/check-all.js --only app` |
| `cubase-walkthrough.spec.ts` (I, B to G in three locales) | `SIANN_TEST_PLUGIN_CLAP` required (the spec throws naming it when unset: E inserts the test plugin, its directory is the engine's `--plugin-dir`); `SIANN_PACKAGED_EXE` selects the packaged mode (the installed or unpacked `SIANN.exe`, `SIANN_ENGINE_EXE` removed, as `packaged.spec.ts`), else the dev mode (`SIANN_ENGINE_EXE`, `dist/src/main/main.js`) | **In CI**: the app job on the three OSes (dev mode), the package job against the installed app on Windows; locally `node scripts/check-all.js --only app` (dev) and `--only package` (against `win-unpacked`), on the Mac in the `siann-macos` lane (runbook, "The Cubase walkthrough") |
| `ux-tour.spec.ts` "Cubase walkthrough tour" (states 46 onward) | `SIANN_UX_TOUR=1`, as the first test, and `SIANN_TEST_PLUGIN_CLAP` | nightly with the rest of the tour, and the package job once per locale against the `desktop-release` engine (`tour-package-en`, `-zh-Hant`, `-zh-Hans`) |
| `channel-zone.spec.ts` "\"+ Insert\" opens the plugin picker at the slot" | `SIANN_TEST_PLUGIN_CLAP` alone, as `inserts.spec.ts` block A: the picker lists siann_test_plugin's CLAP, its directory passed as `--plugin-dir` through `SIANN_ENGINE_TEST_ARGS`; skipped without it. The spec's other tests need no plugin and run ungated | **In CI** on the three OSes: the app job exports the variable, as for `inserts.spec.ts`; locally `node scripts/check-all.js --only app` |
| `sends-buses.spec.ts` (h) (an insert on a bus strip is one `plugin.instantiate` with its `busId`) | `SIANN_TEST_PLUGIN_CLAP` alone, as `inserts.spec.ts` block A: siann_test_plugin's CLAP, its directory passed as `--plugin-dir` through `SIANN_ENGINE_TEST_ARGS`; skipped without it. The spec's other tests need no plugin and run ungated | **In CI** on the three OSes: the app job exports the variable, as for `inserts.spec.ts`; locally `node scripts/check-all.js --only app` (the core build's CLAP, or the desktop build's where it exists) |
| `master-channel.spec.ts` (b) (the master's rack: the picker at the empty slot, insert, bypass and Remove, one revision each, on `master:master`'s `inserts`; on Windows with `SIANN_DESKTOP_ENGINE_EXE` also Enter opens the plugin's editor on a master slot) | `SIANN_TEST_PLUGIN_CLAP` alone, as `inserts.spec.ts` block A: siann_test_plugin's CLAP, its directory passed as `--plugin-dir` through `SIANN_ENGINE_TEST_ARGS`; skipped without it (the editor test also needs `SIANN_DESKTOP_ENGINE_EXE`, Windows only, as block B). The spec's other tests need no plugin and run ungated | **In CI** on the three OSes: the app job exports the variable, as for `inserts.spec.ts`; the editor test in the desktop job on Windows; locally `node scripts/check-all.js --only app` |
| `i18n-fit.spec.ts` "the rack switch, the slots, the Inspector's Inserts section and the picker fit in every locale at either window size" (since `m5c-ui-inserts`: the picker's head, placeholder, group heads, a row with `.need`, the footer hints, the question, the failed panel, the slot's menu and the missing and not-allowed slots and their menus) | `SIANN_TEST_PLUGIN_CLAP`, as `inserts.spec.ts` block A (the picker lists the test plugin); skipped without it | **In CI** on the three OSes, as `inserts.spec.ts` block A; locally `node scripts/check-all.js --only app` |
| `editor.spec.ts` (the plugin editor and the CLAP editor owned by the Electron window; layer Ew) | `SIANN_DESKTOP_ENGINE_EXE` with `SIANN_TEST_PLUGIN` (VST3) or `SIANN_TEST_PLUGIN_CLAP`, Windows only (3.1: `GWLP_HWNDPARENT`); skipped without them | the desktop job on Windows ("Editor owned by the Electron window"), and `check-all.js --app` when the desktop preset is built |
| `crash.spec.ts` (a plugin crash during playback restarts the engine) | `SIANN_HOSTILE_PLUGIN_CLAP`: the built `siann_hostile_plugin.clap` (a bundle directory on macOS); skipped without it | **In CI** on the three OSes: the app job builds `siann_hostile_plugin_CLAP` and exports the variable; locally `node scripts/check-all.js --only app` (the dev build's) |
| `inserts.spec.ts` block B (Enter in the picker inserts and opens the CLAP editor; a double-click on the slot closes it) | `SIANN_DESKTOP_ENGINE_EXE` and `SIANN_TEST_PLUGIN_CLAP`, Windows only (the core engine answers `editor_failed`; editor ownership as `editor.spec.ts`) | the desktop job on Windows, and `check-all.js --app` when the desktop preset is built |
| `bridge-cli-run-flags.test.js` `G:` cases (each `--run` subcommand, and rollback keeping media, renders and peaks, against siann-engine) | `SIANN_RUN_ENGINE_TESTS=1` (layer G) | **In CI**: the `bridge-engine` job on the three OSes; locally `node scripts/check-all.js --only bridge`. Gated because they need a built `siann-engine`, which the `node` job does not build; their ungated halves (the fake engine) run in `npm test` |
| a real device plugged in and out is one `engine.devices_changed` (m5c-engine-device-info) | real hardware on Windows and macOS: no runner can plug one (3.1) | maintainer, in M5c's `interface-hands-on` gate, after wave 4 |
| a real ASIO driver's control panel opens from `engine.open_control_panel`, and a buffer size changed in it is reported (m5c-engine-device-config) | an ASIO driver and a human at its modal window on Windows: no runner has one (3.1); the tests use a fake panel and JUCE's callbacks driven by hand | maintainer, in M5c's `interface-hands-on` gate, after wave 4 |
| `engine.open_control_panel` in a core-only build, on macOS and on Linux (m5c-engine-device-config) | not a skip: those builds answer `not_supported` and say `features.deviceControlPanel` false, which `engine_launch_test` checks on every OS | in CI on the three OSes |
| a real MIDI keyboard plays an instrument plugin through an instrument track with `monitor` input (m6b-midi-input; `auto` needs an armed track, which m6b-midi-record brings) | real hardware and a human gate (`midi-hardware`) | **owner: the maintainer**, once on Windows after m6b-midi-input lands; the result is recorded |
| `[.][hostile-crash-child]` | hidden helper | run by its parent test; fine |
| the macOS microphone question at the first record enable, a refusal with Open System Settings, and the usage text in the app's Info.plist (m5c-ui-status-first-run) | a Mac and a human at the system's dialog (`macos-microphone`) | the siann-macos session or the maintainer, on a Mac before M5c's exit |
| a browser on another device accepts the engine's self-signed certificate once, after comparing the fingerprint, then pairs and controls the engine; Safari is one of the browsers tried (`m7-lan-mode`, item 13) | a real browser's certificate exception on a real network: no runner may add a certificate to a trust store, and the e2e uses the test runner's `ignoreHTTPSErrors` instead | **owner: the maintainer**, at M7's exit on the board (human gate `board`) |
| M2 device bench, M0 macOS bundle signing, M4 JUCE `processBlock` audit, DAWproject into Cubase (L4) | human gates | maintainer, per milestone exit / release |

### 3.3 Path gating in pull requests

A pull request runs only the jobs its paths need (`stepsForPath` in
`scripts/check-all.js`). Consequences: a change in `native/libs/playback`,
`native/libs/graph` or `native/libs/realtime` runs N, R **and D** (the JUCE
build) since `m5b-nightly-quality` (gap 7 closed), not the installer's job; a
change in another core library (`model`, `session`, `command`, ...) runs N and
R only; a change in `native/libs/host_headless` runs H alone, and every path that
runs D runs H too (m7-headless-host); a change in `native/` never runs the app e2e against the new engine
until main. A pull request that changes `.github/workflows/ci.yml` or
`.github/actions/` takes every job (since m7-arm64-ci): no local step runs a
job's YAML, so a new or edited job runs on its own pull request, not first on
main; check-all keeps `.github/` at the node step. The nightly schedule of `ci.yml` (18:30 UTC) runs everything;
`nightly.yml` (00:45 UTC) runs the layers no pull request runs (T, Fn, A, Z, C,
Pf), and `long-tests.yml` (03:17 UTC) layer L.

## 4. Parity: protocol method x MCP tool x clients

Closed by `m5b-protocol-parity` (gap 2). The engine serves 68 methods
(`kMethods`, `protocol_server.cpp`, in `engine.capabilities` order; m5c-engine-audition-ticked
added `audition.preview`, the tool `audition_plan`; take audition added `audition.take`,
the tool `audition_take`); 43 are MCP
tools (`kTools`, `mcp_adapter.cpp`) and the other 25 have a reasoned entry in
`kNotMcp` beside the tool table (`engine.about`, `engine.open_control_panel`,
`engine.set_main_output`, `engine.test_tone`, `engine.input_meters`, the five
`gesture.*`, six `plugin.*`, `session.sync`, `session.fetch`, `record.recover_take`,
`meter.reset_loudness`, the two `automation.*`, and the user's side of agent requests: `agent.request`,
`agent.cancel_request`, `agent.requests`). Every method
has a native test. What the parity tests assert:

- `protocol_parity_test` (N, ctest on the three OSes, the gcc and RTSan jobs):
  `kMethods` is exactly the union of the tool table's methods and `kNotMcp`, the
  two are disjoint, no table repeats a name, every `kNotMcp` entry has a
  non-empty reason, and `engine.capabilities` `methods` over a served request
  equals `kMethods` in order. A method added with neither a tool nor an
  exclusion fails here.
- `test/protocol-parity.test.js` (B, `npm test`, no build) reads `kMethods`,
  `kTools` and `kNotMcp` from the C++ sources (and fails loudly when the parser
  finds none of the known entries) and asserts: (a) every method has a heading
  or a table row whose cell starts with the backticked method in a
  `docs/schemas/protocol-*.md`, where the two MCP mapping tables of
  `protocol-mcp-v0.md` (the tool table and "Methods without a tool") do not
  count: a tool row carries no params, result or errors (the core methods are
  in `protocol-core-v0.md`); (b) every dotted name those docs use in a
  heading or a `Method` column is a method or an event (the headings of
  `protocol-events-v1.md` between "Event envelope" and "Methods"); (c)
  `app/test/unit/fixtures/capabilities-full.json` lists exactly `kMethods`; (d)
  `capabilities-reduced.json` is a subset of it; (e) the tool table of
  `protocol-mcp-v0.md` equals `kTools` row by row in `tools/list` order, with
  method and scope; (f) the native union, disjointness and reason checks; (g)
  the doc's "Methods without a tool" table lists `kNotMcp` in order; (h)
  `plan.list` and `plan.preview` (acceptance item 3), and `engine.capabilities`
  and `render.start` (the methods behind `describe_capabilities` and `render`,
  whose other headings only add a plugin detail), each have a contract: a
  section whose body gives params, result and errors, or a row of their own in
  a Method, Params, Result, Errors table with those cells filled. A failure
  names the method and the place. A table-driven self-test plants an extra and
  a missing entry for every check and asserts the check names it.
- `render.bounce` (m6c-bounce) is the tool `bounce` (trusted); its native tests are
  `bounce_methods_test` and `mcp_adapter_test` ("bounce is scope_denied under propose and queues
  render.bounce under trusted"), and `capabilities-full.json` lists it. No app client:
  Export stays on `render.start` in M6c.
- `mcp_adapter_test` covers each tool: `list_plans` and `preview_plan` (propose)
  answer what `plan.list` and `plan.preview` answer, errors included; `undo` and
  `redo` are `scope_denied` under propose and move main's head under trusted;
  `next_request` and `answer_request` are covered by their own feature's tests.
  App unit `capabilities` reads the full fixture with `transport.set_cycle` and
  `transport.set_click`.

Not covered by the parity tests:

- MCP tools tested only in the adapter test, not end to end: `execute`,
  `list_commands`, `reject_plan`, `discard_proposal`, `list_plans`,
  `preview_plan`, `undo`, `redo`, transport and device tools.
- App: `plan.submit`, `plan.rollback`, `render.start`, `job.status`,
  `session.create`, `media.import`, `meter.reset_loudness`,
  devices and plugins have no app client yet (expected in M5b); `record.*` and
  `transport.set_punch`/`set_preroll`/`set_count_in` have one since m5b-ui-recording
  (`model/record.ts`, `model/loop-click.ts`, `record-store.test`, `loop-click.test`). `transport.play`/`stop`/`locate`
  and `session.undo`/`redo` have one since m5-ui-transport
  (`model/transport.ts`, `undo-redo.test`), `transport.set_cycle`/`set_click`
  since m5-ui-loop-click (`model/loop-click.ts`, `locator-commands.test`), and
  `agent.request`/`cancel_request` since m5b-engine-agent-requests
  (`model/session-client.ts`).
- Shared fixtures used by all three languages: `jcs`, `hash`, `peaks`,
  `meter-frames`. `plan/plan-hash.json` has no app test (the app hashes plans
  for display); `protocol/read-model-sequence.json` is generated in Node and
  consumed by the app but **never checked against the native engine's output**;
  `time/*.json` has no app test though `musical-time.ts` converts positions.
- The `features` of the capabilities fixtures are not compared with the engine's.

## 5. Coverage measured

Taken on Windows, Node 22, 2026-11-14.

| Area | How | Lines | Branches | Functions | Least covered |
|---|---|---|---|---|---|
| Node bridge (`src/`, `bin/`) | `node --test --experimental-test-coverage --test-coverage-include='src/**' --test-coverage-include='bin/**' test/*.test.js` | 96.5 % | 87.0 % | 97.7 % | Retaken with `m5b-bridge-cli-coverage` (2026-11-18, Windows, Node 24): `bin/siann.js` 100/96, `import-pack-plan.js` 93/82, `live-import-pack.js` 100/46 (branch), `import-pack.js` 95/85, `runner.js` 97/87, `client.js` 96/85, `ws.js` 97/93, `rollback.js` 100/100. CI's node job on ubuntu fails below 70 % branch coverage of `bin/**` (`--test-coverage-include='bin/**' --test-coverage-branches=70`). Before, with `m5b-bridge-native-client` (2026-11-15; the audit's figures were 89.2 / 70.9 / 96.0 with `client.js` 84/57): `bin/siann.js` 80/42, `import-pack-plan.js` 81/72, `live-import-pack.js` 100/46 (branch), `import-pack.js` 94/75 (branch), `runner.js` 94/79, `client.js` 95/84, `ws.js` 97/93, `rollback.js` 100/100 |
| Node, incl. `scripts/` | same, no include filter | 86.5 % | 78.0 % | 91.2 % | `scripts/check-all.js` 53 % (the build steps), `create-daw-manifest.js` 73 % |
| App, unit tests only | `npm run build` then `node --test --experimental-test-coverage --test-coverage-exclude='dist/test/**' dist/test/unit/*.test.js` | 89.7 % of loaded files | 88.2 % | 79.7 % | `PlanPanel` 33 %, `TrackListDivider` 32 %, `ValueControl` 37 %, `Mixer` 42 %, `TrackList` 49 %, `Timeline` 51 %, `StepList` 72 %, `plans/diff` 79 %, `keys/commands` 80 %. Never loaded by a unit test: `main.ts`, `preload.ts`, `App.tsx`, `Shell.tsx`, `TopBar.tsx`, `index.tsx` (covered by e2e only) |
| App e2e | not measured | | | | proposal: `NODE_V8_COVERAGE` for the main process and Playwright's `page.coverage` (Chromium) for the renderer, merged with c8-style tooling in the app job |
| Native | nightly (layer C): the `coverage` job of `nightly.yml`, Clang `-DSIANN_COVERAGE=ON`, ctest with `LLVM_PROFILE_FILE=%p-%m.profraw`, `llvm-profdata merge`, `llvm-cov report --ignore-filename-regex='(_deps|/tests?|/catch2)/\|/tests?)/'`. The figures of the newest run are in that run's job summary, the per-line HTML in its `native-coverage` artifact (since `m5b-nightly-quality`) | see the run | see the run | see the run | report only, no minimum |
| App, unit tests, per pull request | the `app` job's "Unit test coverage" step prints the command above into each run's job summary, per OS (since `m5b-nightly-quality`) | see the run | | | report only, no minimum |

The low React-component numbers are expected: those components are exercised by
Playwright, which is not measured. The `bin/siann.js` branch figure, 42 % before
`m5b-bridge-cli-coverage`, was the error paths of each subcommand (usage errors,
`--run`); their tests brought it to 96 %.

## 6. Gaps ranked by risk

| # | Gap | Risk | Proposed test | Owner |
|---|---|---|---|---|
| 8 | macOS-specific behaviour manual only (editor float/level, `m0-macos-bundle`, AU third-party); the engine helper bundle's Info.plist with its microphone usage text and the `com.apple.security.device.audio-input` entitlement do not exist yet (m5c-ui-status-first-run puts the usage text in `app/electron-builder.json` only) | Medium | an XCTest-free check in the desktop job: window level of an open editor via `CGWindowListCopyWindowInfo`; bundle `Info.plist` assertions (the usage text, the entitlement) once m0-macos-bundle is built | M0 / M5 exit |
| 11 | `read-model-sequence.json` never checked against the engine | Low-medium | native test that replays the sequence's commands and compares the emitted events | M5 follow-up |
| 13 | m4-crash-recovery 3, m4-engine-device 3: ordering / link not asserted | Low | ctest: `siann-engine --print-error-mode` (test-only flag) before any plugin; CMake check that `siann_engine_*_tests` link `siann_rt_alloc_guard` | M4 follow-up |
| 14 | No TSAN build | Low-medium: data races in the command/protocol thread handoff | a nightly `-fsanitize=thread` job over the protocol and realtime suites | M7 hardening |
| 15 | The media decoders (the WAV and FLAC readers of `native/libs/media`) are not fuzzed: gap 6 named them, `m5b-nightly-quality` fuzzes the protocol input and command JSON | Low: a hostile media file reaches them only through an import the user asked for | a libFuzzer target and a seeded smoke case over `media::` decoding beside `native/fuzz/`, seeded from `fixtures/` WAV and FLAC files | M7 hardening |
| 17 | A DAWproject export of a file above 2 GiB: the exporter reads each file whole and its zip writer has no ZIP64, so only small RF64 files are copied | Low: such a take is hours long | stream the media into the zip with ZIP64 records | M7 hardening |

## 7. CI changes

Since: the `headless` job (m7-headless-host, layer H) builds the headless preset's
configuration on ubuntu-24.04 with `libasound2-dev`, `jackd2` and `ninja-build`
and no X11 package, gated by the changes job's `headless` output (the `headless`
step of `stepsForPath`), and `ci-ok` needs it.

Done in this PR:

- The `node` job runs `npm test` on ubuntu, windows and macos (`fail-fast: false`),
  pinned by `test/ci-workflow.test.js` "the Node job runs npm test on Windows,
  macOS and Linux".
- Its first run found a real bug that the ubuntu-only job hid:
  `test/stale-build-cache.test.js` "stale nested caches of a moved dependency
  source are removed" fails on windows-latest and macos-latest. The cause is
  `_siann_normalized_path` in `native/cmake/SiannStaleBuildCache.cmake`. It
  applies `file(REAL_PATH)` only to paths that exist, so a cache home inside
  the build tree that does not exist yet keeps its unresolved spelling.
  Meanwhile the existing binary directory is resolved: `/var` becomes
  `/private/var` on macOS, and the 8.3 short name `RUNNER~1` is expanded on
  Windows runners. The home then looks outside the build tree, and a valid
  nested cache is deleted. The fix is to resolve the longest existing ancestor
  and append the rest. That is a `native/cmake` change, outside this
  docs-and-CI pull request, so it is left to a separate fix (gap 0).

The audit's proposals, all done since:

1. Nightly `ux-tour` job with screenshot artifacts (gap 4): done by `m5b-nightly-quality` (layer T, three locales).
2. Nightly sanitizer job (ASAN+UBSAN) and a fuzz smoke (gap 6): done by `m5b-nightly-quality` (layers A and Z; TSAN is gap 14).
3. Nightly native coverage job with llvm-cov, report-only (section 5): done by `m5b-nightly-quality` (layer C).
4. Engine-gated Node job against the native `siann-engine`: done by
   `m5b-bridge-native-client` (the `bridge-engine` job, layer G; gap 3 closed).
5. `long-tests.yml` on macos-latest (gap 12): done by `m5b-nightly-quality`.
6. Desktop job on core-library PRs (gap 7): done by `m5b-nightly-quality` (`DESKTOP_PATHS`).
7. App unit coverage printed in the app job (`--experimental-test-coverage`), no minimum: done by `m5b-nightly-quality`.

Since then:

- m7-arm64-ci: the `native-arm64` job ("Native core (ubuntu arm64)") on GitHub's
  hosted `ubuntu-24.04-arm` runner, gated on the `native` output like `native`,
  with its own compiler cache (`name: native-arm64`) and in ci-ok's `needs`. No
  emulation and no cross toolchain; the spec's CI matrix entry "Linux arm64
  headless build" is no longer in 3.1's "Never". The `changes` job takes every
  job for a pull request that changes `ci.yml` or `.github/actions/`, so a
  workflow change runs the jobs it touches before main. `CI ok` fails a job its paths
  selected that did not pass, a skip included.
- m7-headless-host: the `headless` job (layer H) on ubuntu-24.04, and the
  headless host built and tested on aarch64 too, in a second tree of the
  `native-arm64` job (gap 18 closed).

## 8. How to keep it complete

1. **Every acceptance item names its test layer** (unit, e2e, ctest, Node,
   manual with owner) in the manifest, and the PR's acceptance checklist names
   the test. An item with no automated test says why and who runs it.
2. **Every new protocol method** gets: a native protocol test (params, errors,
   idempotency, `expectedRevision`), an entry in `engine.capabilities`, a row
   in its `docs/schemas/protocol-*.md`, an MCP tool with an adapter test **or**
   an explicit, reasoned exclusion (an entry in `kNotMcp` and a row of
   `protocol-mcp-v0.md`, "Methods without a tool"), the app's
   `capabilities-full.json` entry, and an app client unit test when the app
   calls it, and a Node bridge test (fake engine, plus layer G) when the bridge
   calls it. The parity tests enforce the capabilities entry, the doc row, the
   tool-or-exclusion choice and the fixture entry, not the native protocol test,
   a new tool's adapter test or the client tests:
   `protocol_parity_test` (ctest) and `test/protocol-parity.test.js` (`npm test`,
   section 4).
3. **Every UI feature** gets unit tests for its pure logic, a Playwright e2e for
   each user path against the real engine, the i18n fit check covering its new
   controls, and the tour states it changes (the tour runs nightly in three
   locales, layer T; the build agent still attaches the states it changed).
4. **Cross-platform by default**: new tests run on ubuntu, windows and macos
   unless the behaviour is platform-specific; a platform skip
   (`#if`, `test.skip(process.platform ...)`, `SKIP`) carries a reason, and the
   other platforms' behaviour has its own test or a row in 3.1.
5. **Shared fixtures are consumed by every language that implements the
   logic** (Node generator, native, app). A new fixture set lists its
   consumers here.
6. **Env-gated and manual tests are listed in 3.2** with the variable, who runs
   them and when. A new gate without a row is a review finding.
7. **Realtime code** is covered by the RTSan job (Linux) and the allocation
   guard (all OSes); a new audio-thread path links `siann_rt_alloc_guard` in its test.
8. **This file changes with the feature**: the verifier checks the feature's
   row (section 2) and fails the round when the row is missing or claims a test
   that does not exist.
9. **Every UI feature is ported from the mockup and reviewed by eye, and the
   fidelity run (F) is its report** (decided by the maintainer, 2026-11-17): its
   parts are owned by a rule of `app/test/fidelity/manifest.json`, its row in
   section 2 says so, and the pull request that lands it sets its gate from
   `pending` to `report` and attaches the side-by-side screenshots (app and
   mockup) of the states it changes with the report. No gate is `enforce` and
   no geometry or pixel result blocks. A part skipped as pending is named in
   the report, never silently dropped; a colour or size literal outside
   `app/renderer/tokens.css` fails `test/ui-tokens.test.js` on every OS, and
   that does block.

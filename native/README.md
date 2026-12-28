# SIANN native engine

C++20 code for the native SIANN engine described in the
[native DAW architecture](../docs/superpowers/specs/2026-10-14-siann-native-daw-architecture.md)
and accepted by [ADR-0016](../docs/adr/0016-build-native-cpp-daw-engine.md).

The core builds with no JUCE. Third-party code is fetched and pinned by commit
in `cmake/SiannThirdParty.cmake`: dr_libs (WAV and FLAC decoding, public domain / MIT-0)
and r8brain-free-src (offline resampling, MIT), and IXWebSocket v11.4.6
(commit `2efe037c9cc96fd536774f17bdb5215161ee5087`, BSD-3-Clause per its
`LICENSE.txt`; HTTP and WebSocket for `siann-protocol`, built without zlib and
TLS because the server binds `127.0.0.1` only; TLS arrives with LAN mode), and the
CLAP SDK 1.2.10 (commit `195b42a004144fab0b3cf95e9c067187d15365b7`, MIT per its
`LICENSE`; headers only, for `siann-host-clap`). Tests use Catch2, also pinned.

## Modules

| Module | Target | Contents |
|---|---|---|
| `libs/hash` (`siann-hash`) | `siann::hash` | SHA-256, strict I-JSON parser for hashed data, RFC 8785 JCS, RFC 6962 Merkle tree and the SIANN document hash |
| `libs/time` (`siann-time`) | `siann::time` | `AudioTime`, `MusicTime`, `Position`, step `TempoMap`, exact tick and sample conversion through superclocks |
| `libs/midi` (`siann-midi`) | `siann::midi` | MIDI 1.0 messages, event lists in MusicTime ticks, Standard MIDI File read and write (formats 0 and 1, tempo and meter) |
| `libs/model` (`siann-model`) | `siann::model` | Immutable session document (root, media, track, clip) with structural sharing, strict JSON load and save, validation, entity and document hashes, diff |
| `libs/command` (`siann-command`) | `siann::command` | Command catalog (pure document transforms with declared effects checked against the diff), transactions, revision history with undo, redo and rollback of plan revisions (an inverse revision when the plan's entities are unchanged since, `rollback_conflict` otherwise; files are never deleted), plans (`siann.plan.v1`: read and write sets with entity hashes at the base revision, per-entity staleness, approval, partial approval into a sub-plan, apply as one plan revision, rollback of an applied plan, `planHash` shared with Node) |
| `libs/io` (`siann-io`) | `siann::io` | Durable file primitives: append with flush, atomic replace, directory flush |
| `libs/media` (`siann-media`) | `siann::media` | WAV and FLAC decoding (dr_wav, dr_flac), streaming WAV reader, write-through WAV recorder with crash repair, 32-bit float WAV encoding, offline sample-rate conversion (r8brain) |
| `libs/session` (`siann-session`) | `siann::session` | Session bundle, journal records with checksums (write-ahead log), checkpoints, crash recovery, the `media.import` job, recorded takes (manifest, commit, recovery, discard), the session's in-memory plan store (an applied plan is journaled as one plan revision) |
| `libs/host_api` (`siann-host-api`) | `siann::host_api` | Buffer views, block events, and the draft `AudioDevice`, `MidiDevices`, `MidiDevice`, `PluginHost` and `MediaReader` interfaces (no implementation) |
| `libs/host_common` (`siann-host-common`) | `siann::host_common` | What every plugin host shares with no format in it: `PluginError`, the `SIANNPS1` state envelope, and the hosting tests' common checks |
| `libs/host_clap` (`siann-host-clap`) | `siann::host_clap` | CLAP plugins behind `PluginHost`, in every preset and with no JUCE: loading and scanning (`.clap` modules, macOS bundles, `CLAP_PATH`), sample-accurate parameter events, latency through restarts, state in the common envelope, `runMainThreadCallbacks` for what plugins ask of the main thread; `siann_test_plugin` as a hand-written CLAP, and `siann_hostile_plugin` beside it (allocates, throws, flaps latency, sleeps, calls back, crashes, each behind an off-by-default parameter; tests load it from `SIANN_HOSTILE_PLUGIN_CLAP`), against which a plugin that throws fails only its own instance. Editors wait for a window from the desktop target |
| `libs/graph` (`siann-graph`) | `siann::graph` | Graph builder and compiler with per-edge plugin delay compensation, allocation-free processing, a realtime outbox for node latency changes, recompile with state migration (shared node instances and unchanged delay lines, affected edges marked), clip player, track fader, bus and `FakeLatency` (runtime latency changes) nodes |
| `libs/engine` (`siann-engine`) | `siann::engine` | Media loading with hash checks, document-to-graph compilation, latency-aligned offline render of a document or of any compiled graph (`renderGraph`) |
| `libs/rt` (`siann-rt`) | `siann::rt` | Lock-free SPSC and MPSC queues, realtime thread marker, allocation guard for tests |
| `libs/host_fake` (`siann-host-fake`) | `siann::host_fake` | Software audio device for tests: realtime thread, stop contract, unplug, stall, loopback, a fixed device rate; scripted MIDI inputs |
| `libs/realtime` (`siann-realtime`) | `siann::realtime` | Graph driver (ownership states, duck-and-swap, retirement on acknowledgement, watchdog, latency changes answered by a recompile that ramps only the affected paths), realtime PDC null and offline/realtime parity tests, parameter channel and control dispatcher, transport (`transport.hpp`: play, stop and locate through the butler handshake with a ready timeout, on the driver's `transportInbox`), disk streaming (butler, two-slot rings, streaming player), recorder (input capture, write-through), device-side SRC (r8brain streaming resampler, one-block FIFO, resampling state and latency report) |
| `libs/playback` (`siann-playback`) | `siann::playback` | Playback assembly above `siann-engine` and `siann-realtime`: session document to streaming graph (streaming player and track fader per track, master bus) with the entity-to-slot map, playback engine owning the driver, dispatcher and butler, fader gestures committed as one revision; in-memory `MediaReader` for FLAC |
| `libs/protocol` (`siann-protocol`) | `siann::protocol` | Protocol server v0 (spec "siann-protocol"): per-launch token handshake in the first message, Origin allow list with the app scheme `siann://app`, request envelope with `sessionId` and idempotency `requestId`, one response per request with stable error codes, bounded inbox to the command thread, idempotency cache; the transport is a thin adapter interface with one IXWebSocket implementation (`127.0.0.1`, `GET /v0/health` with a bearer token); events v1 (`docs/schemas/protocol-events-v1.md`): one event sequence per session with bounded per-connection outboxes (drops show as seq gaps), `session.changed` with changed IDs, chunked `session.sync` pinned at one revision, `session.fetch`, `session.undo`/`redo`, binary latest-wins meter frames on `/v1/realtime` (`MeterPublisher` reads the `ControlDispatcher`), and the build's source URL and commit in the auth reply and `engine.about` (`cmake/SiannBuildInfo.cmake`, ADR-0017) |
| `libs/host_desktop` (`siann-host-desktop`) | `siann::host_desktop` | JUCE 9 audio devices (WASAPI, ASIO, CoreAudio, ALSA) behind `AudioDevice`, opening at the device's own rate when it cannot run at the session's; VST3 and AU plugins and their editors behind `PluginHost`, and the main thread's message loop; built with `SIANN_WITH_JUCE=ON` (preset `desktop`), AGPLv3 per ADR-0017 |
| `libs/host_headless` (`siann-host-headless`) | `siann::host_headless` | The headless host target (m7-headless-host), Linux only, no JUCE and no X11: ALSA PCMs (`AlsaAudioDevice`, alsa-lib linked) and JACK (`JackAudioDevice`, libjack opened at run time) behind `AudioDevice` with the stop contract, ALSA sequencer MIDI inputs behind `MidiDevices`, LV2 plugins through lilv behind `PluginHost` (no editors; block-accurate parameters; `siann_test_plugin` as a hand-written LV2 in two bundles); lilv, serd, sord, sratom, zix and the LV2 headers (ISC) pinned in `cmake/SiannLv2.cmake` and built as static C libraries; built with `SIANN_WITH_HEADLESS=ON` (preset `headless`), never beside `SIANN_WITH_JUCE` |

`siann-hash` sits below `siann-model` and `siann-command`. It must pass the same
fixtures as the Node bridge (`src/hash/`): `fixtures/jcs/cases.json`,
`fixtures/hash/rfc6962.json` and `fixtures/hash/document.json`. `siann-time`
must match `fixtures/time/conversions.json`, generated with BigInt arithmetic by
`scripts/generate-time-fixtures.js`. `siann-model` must reproduce the entity and
document hashes in `fixtures/model/session-document-v1.json`, which the Node
bridge's hash code computes.

## siann-cli

`apps/cli` builds `siann-cli`, the headless command line for M1. Every command
prints one JSON object (`{"ok":true,...}` or `{"ok":false,"error":{...}}`); exit
code 0 is success, 1 a command failure, 2 a usage error.

```sh
siann-cli create Song.siann --name "Demo"
siann-cli import Song.siann kick.wav --media-id med_kick
siann-cli plan Song.siann @plan.json        # a JSON array of commands, one revision
siann-cli exec Song.siann @command.json     # one command
siann-cli undo Song.siann
siann-cli render Song.siann mix.wav
siann-cli verify Song.siann                 # replays the journal, checks the checkpoint
siann-cli info Song.siann
siann-cli commands
```

`--actor` and `--time` set the revision envelope; `--time` defaults to the
current UTC time.

Realtime commands (M2). `--device fake` is a paced software device with
loopback and runs anywhere; real devices (`devices`, a device id
`"<type>/<name>"`, or the default output) need the desktop build and report
`no_audio_backend` otherwise.

```sh
siann-cli devices
siann-cli play Song.siann --seconds 10 --device fake
siann-cli record Song.siann --track trk_vox --seconds 30   # without --seconds: until Ctrl+C
siann-cli recover Song.siann take_123        # commit a take left pending by a crash
siann-cli bench Bench.siann --tracks 32 --buffer 256 --seconds 60
```

`bench` generates the bundle when it does not exist and reports `callbacks`,
`xruns` (deadline misses: callbacks longer than their buffer period),
`maxCallbackMicros`, and disk `underruns` and SRC `srcUnderruns` separately.

## siann-engine

`apps/engine` builds `siann-engine`, the engine process the Electron shell
(`app/`) spawns and supervises (spec, "Process model" and Protocol v0 item 17).
It is built by the core-only configuration too.

```sh
siann-engine --session Song.siann [--host 127.0.0.1] [--port 0] [--mcp-trusted]
            [--owner-window <handle>]
            [--device <id>] [--device-backoff <initialMs>:<maxMs>:<resetAfterMs>]
            [--midi-device <fake|system>]
            [--fake-callback-nanos N] [--fake-open-failures N]
```

The engine loads the session into a playback graph and runs the graph driver on a
device. `--device` takes what `siann-cli play` takes: `fake` (paced, every build),
`<type>/<name>` of a `SIANN_WITH_JUCE` build, or nothing for that build's default
output device. A core-only build without `--device fake` has no device.
`--midi-device fake` offers one scripted MIDI input instead of the system's.
`--fake-callback-nanos N` needs `--device fake` and makes every callback last N ns
on the driver's clock, a known deadline miss (or none); `--fake-open-failures N` makes
the fake device refuse its first N opens. A device that cannot open never fails the
launch: the engine writes one line to stderr and serves, `engine.status` shows why,
and the transport methods answer `no_device`. The engine then opens the device again
on its own, also after losing it, under `--device-backoff`: the shell passes its
restart backoff, and the default is the same (250 ms doubling to 10 s, reset after a
30 s run). A session whose media cannot be loaded is served the same way, without a
graph and without a retry.

The main thread is the command and control thread: it ticks at most every 10 ms
between passes of its message loop (requests, the playback engine, the meter
publisher). Clients drive it with `transport.play`, `transport.stop` and
`transport.locate {frames}`, read `engine.status`, and see the playhead in the
binary frames of `/v1/realtime`.

Plugins are inserted with `plugin.instantiate`, their editors opened with
`plugin.open_editor` and their parameters set live with `plugin.set_parameter`
(docs/schemas/protocol-plugins-v0.md). Every build hosts
CLAP; a `SIANN_WITH_JUCE` build also hosts VST3 (and AU on macOS) and runs the
JUCE message loop on the main thread, where an editor opens owned on Windows by
the window whose decimal handle `--owner-window` gives (the Electron shell passes
its window). A core-only build ignores `--owner-window` and answers
`no_plugin_host` for VST3 and AU. A CLAP editor answers `editor_failed` until
the desktop target supplies it a window.

`--session` opens the bundle, or creates a new empty session there (named after
the bundle) when the directory does not exist. Once the protocol server is
listening, the engine writes exactly one line to stdout and nothing else for the
rest of its life (diagnostics go to stderr):

```json
{"about":{...},"mcpToken":"<64 hex>","pid":1234,"port":53817,"schema":"siann.engine.ready.v0","sessionId":"ses_<hex>","token":"<64 hex>"}
```

`token` authenticates the WebSocket (`{type: "auth", token}`) and plain HTTP;
`mcpToken` authenticates `POST /v0/mcp` with the scope `--mcp-trusted` selects
(`propose` otherwise). Tokens are never on the command line or in the
environment. The engine exits 0 when its stdin reaches EOF (the launcher holds the
pipe) and on SIGTERM / CTRL_BREAK; a bad launch exits 1 with one
`{"ok":false,"error":{code, message}}` line on stderr. `siann_engine_launch_tests`
runs the real executable as a child with piped stdio.

## Build and test

Windows (Visual Studio 2022 or Build Tools with the C++ workload; the helper
puts MSVC, CMake and Ninja on PATH):

```bat
cd native
tools\msvc-env.cmd cmake --preset dev
tools\msvc-env.cmd cmake --build --preset dev
tools\msvc-env.cmd ctest --preset dev
```

macOS and Linux (CMake 3.25 or newer, Ninja, a C++20 compiler):

```sh
cd native
cmake --preset dev
cmake --build --preset dev
ctest --preset dev
```

The `dev` preset treats warnings as errors. The `desktop` preset adds the JUCE
host target (`SIANN_WITH_JUCE=ON`); its device tests run against the machine's
real audio hardware, output silence only, and skip when there is no device. CI builds and tests on Windows,
macOS and Linux (`.github/workflows/ci.yml`).

The desktop preset also builds `siann_test_plugin` and hosts it from its build
location. Two variables add a third-party plugin to the hosting tests; unset they
skip, and pointing at a missing file fails:

| Variable | Value |
|---|---|
| `SIANN_TEST_VST3` | A `.vst3` bundle, for example `C:\Program Files\Common Files\VST3\TDR Nova.vst3` |
| `SIANN_TEST_AU` | A `.component` bundle (macOS), for example `/Library/Audio/Plug-Ins/Components/TDR Nova.component`. Run it in the logged-in (Aqua) session, from Terminal or a `gui/<uid>` agent: from a background or SSH shell only the root registrar answers, which lists Apple's AUs and not the ones in `/Library/Audio/Plug-Ins/Components`, so the AU is "not found" |

The hosting tests open editor windows, so on Linux run them with a display
(`xvfb-run -a ctest ...`). `ctest -R "plugin host"` selects them.

### pluginval (strictness 5)

`scripts/pluginval.js` runs [pluginval](https://github.com/Tracktion/pluginval)
v1.0.4 at strictness level 5 (`--strictness-level` changes it). pluginval is GPL
and runs as its own process, never linked. CI's desktop job downloads the pinned
release, checks its hash and validates `siann_test_plugin.vst3`, and on macOS the
AU, copied to the runner's `~/Library/Audio/Plug-Ins/Components`. On a maintainer
machine, with pluginval from its release page:

```sh
SIANN_PLUGINVAL=/path/to/pluginval node scripts/pluginval.js build/desktop/.../siann_test_plugin.vst3
SIANN_PLUGINVAL=/path/to/pluginval node scripts/pluginval.js --compat
```

`--compat` validates the third-party set chosen at M4's human gate
(`scripts/compat-plugins.json`), each through one variable holding its path:

| Variable | Plugin | Runs |
|---|---|---|
| `SIANN_PLUGIN_TDR_NOVA` | TDR Nova (VST3) | every run |
| `SIANN_PLUGIN_SLICKEQ` | TDR VOS SlickEQ (VST3) | every run |
| `SIANN_PLUGIN_SURGE_XT_VST3` | Surge XT (VST3) | every run |
| `SIANN_PLUGIN_SD3` | Superior Drummer 3, or EZdrummer 3 (VST3) | when authorised |
| `SIANN_PLUGIN_UAD_1176` | UAD 1176 (VST3) | when authorised |
| `SIANN_PLUGIN_HALION_SONIC` | HALion Sonic (VST3) | when authorised |
| `SIANN_PLUGIN_TDR_NOVA_AU` | TDR Nova (AU, macOS) | every run |
| `SIANN_PLUGIN_SURGE_XT_AU` | Surge XT (AU, macOS) | every run |

An unset variable prints `SKIP` (nothing asks for a login); a path that does not
exist, or a pluginval failure, prints `FAIL` and the script exits 1. Without
pluginval (`--pluginval` or `SIANN_PLUGINVAL`) it exits 2. `--json` prints
`{ok, plugins: [{id, path, result}]}`, `--output-dir` keeps pluginval's logs.
pluginval checks no CLAP: Surge XT's CLAP stays with the hosting tests.

### Headless host (Linux or WSL)

The `headless` preset (m7-headless-host) builds the headless host target
(`SIANN_WITH_HEADLESS=ON`): siann-engine opens ALSA PCMs (`--device ALSA/<pcm>`)
and JACK servers (`--device JACK/<server>`), reads ALSA sequencer MIDI and hosts
CLAP and LV2 plugins, with no JUCE and no X11. It configures on Linux only and
never with `SIANN_WITH_JUCE`. On Ubuntu or WSL:

```sh
sudo apt-get install -y libasound2-dev jackd2 ninja-build
cd native
cmake --preset headless
cmake --build --preset headless
ctest --preset headless
```

The ALSA tests need no sound card: they write their own ALSA configuration
(`ALSA_CONFIG_PATH`) with alsa-lib's `null` PCM and `file` PCMs. The JACK tests
start a dummy `jackd` of their own and skip without one; the sequencer test skips
without `/dev/snd/seq`. `headless_link_test` fails on any X11, xcb, Wayland, GTK or
JUCE library among siann-engine's run-time dependencies. `node scripts/check-all.js
--only headless` runs the three commands, in WSL on Windows.

### RealtimeSanitizer (Linux or WSL, Clang 20+)

The `rtsan` preset builds everything with `-fsanitize=realtime`
(`SIANN_RTSAN=ON`). Each audio callback runs in `siann::rt::ScopedRealtimeThread`,
which is the sanitizer's realtime context in this build, so any allocation,
lock, sleep or blocking call on the audio path stops the test with a
`RealtimeSanitizer` report. The `siann_rtsan_canary_*` tests check that the
sanitizer is live. Install Clang 20 from apt.llvm.org (Ubuntu or WSL), then:

```sh
wget https://apt.llvm.org/llvm.sh && sudo bash llvm.sh 20
sudo apt-get install -y libclang-rt-20-dev ninja-build
cd native
cmake --preset rtsan -DCMAKE_CXX_COMPILER=clang++-20
cmake --build --preset rtsan
ctest --preset rtsan                      # sets RTSAN_OPTIONS=halt_on_error=1
build/rtsan/libs/realtime/siann_realtime_tests "[src]"
```

A test that breaks the rules on purpose opens
`siann::rt::ScopedRealtimeSanitizerDisabler` and says why in a comment;
production code never does. Configuring with another compiler fails.

## Rules

- Hashed data never goes through a general JSON library: it is parsed with
  `siann::json::parse` and serialized with `siann::jcs::canonicalize`.
- Fixture expectations come from external sources (RFC 8785, RFC 6962 /
  Certificate Transparency, FIPS 180-4) or from a separate generator
  (`scripts/generate-hash-fixtures.js`), never from the implementation under
  test.
